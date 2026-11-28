import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { Schema } from './schema.ts'
import type { Row, Store } from './storage.ts'

type RequestAuth = Pick<IncomingMessage, 'headers'> & { socket: { remoteAddress?: string } }
type Credentials = Row & { username: string; salt: string; verifier: string; scheme: 'scrypt-v1' }
type Attempt = { count: number; until: number }
type LoginResult = { status: 200; cookie: string } | { status: 401 } | { status: 429; retryAfter: number }

export type AuthStatus = { required: boolean; authenticated: boolean; methods: { password: boolean; token: boolean } }

const SESSION_SECONDS = 12 * 60 * 60
const SESSION_LIMIT = 512
const ATTEMPT_WINDOW = 60_000
const ADDRESS_ATTEMPTS = 8
const GLOBAL_ATTEMPTS = 80
const MAX_PASSWORD_BYTES = 1024
const dummySalt = randomBytes(16)
const dummyVerifier = randomBytes(32)

export const authConfig = Schema.object({
  username: Schema.string().max(128).required().description('用户名'),
  password: Schema.string().role('secret').description('至少 8 个字符。修改时留空会保留当前密码。'),
}).description('登录凭据')

function digest(value: string) {
  return createHash('sha256').update(value).digest()
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, result) => {
      if (error) reject(error)
      else resolve(result)
    })
  })
}

function strings(input: unknown) {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
}

function sessionKey(request: RequestAuth) {
  const value = request.headers.cookie?.split(';').map(item => item.trim()).find(item => item.startsWith('mas_session='))?.slice(12)
  return value && /^[\w-]{43}$/u.test(value) ? digest(value).toString('hex') : undefined
}

export class WebAuth {
  private credentials?: Credentials
  private enabled = false
  private generation = 0
  private readonly tokenDigest?: Buffer
  private readonly sessions = new Map<string, number>()
  private readonly attempts = new Map<string, Attempt>()
  private globalAttempts: Attempt = { count: 0, until: 0 }
  private verifying = 0

  constructor(privateStore: Store, options: { token?: string; secure?: boolean; changed?: () => void; now?: () => number } = {}) {
    this.store = privateStore
    this.secure = !!options.secure
    this.changed = options.changed ?? (() => {})
    this.now = options.now ?? Date.now
    this.tokenDigest = options.token ? digest(options.token) : undefined
    const saved = this.store.get<Credentials>('auth', 'credentials')
    if (saved?.scheme === 'scrypt-v1' && typeof saved.username === 'string' && !!saved.username &&
      typeof saved.salt === 'string' && /^[0-9a-f]{32}$/u.test(saved.salt) &&
      typeof saved.verifier === 'string' && /^[0-9a-f]{64}$/u.test(saved.verifier)) this.credentials = saved
  }

  private readonly store: Store
  private readonly secure: boolean
  private readonly changed: () => void
  private readonly now: () => number

  configuration() {
    return { username: this.credentials?.username ?? '', configured: !!this.credentials }
  }

  assertConfigured() {
    if (!this.credentials) throw new Error('启用控制台认证前，请先保存用户名和密码')
  }

  async prepareCredentials(input: unknown): Promise<Credentials> {
    const { username: draftName, password } = strings(input)
    const username = typeof draftName === 'string' ? draftName.trim() : ''
    if (!username || username.length > 128 || /[\x00-\x1f\x7f]/u.test(username)) {
      throw new Error('请输入不超过 128 个字符的有效用户名')
    }
    const previous = this.credentials
    const changePassword = password !== undefined && password !== ''
    if (!previous || changePassword) {
      if (typeof password !== 'string' || Array.from(password).length < 8 || Buffer.byteLength(password) > MAX_PASSWORD_BYTES) {
        throw new Error('密码至少需要 8 个字符，且不能超过 1024 字节')
      }
    }
    if (!changePassword && previous?.username === username) return previous
    const salt = changePassword ? randomBytes(16) : Buffer.from(previous!.salt, 'hex')
    const verifier = changePassword ? (await derive(password as string, salt)).toString('hex') : previous!.verifier
    return { id: 'credentials', username, scheme: 'scrypt-v1', salt: salt.toString('hex'), verifier }
  }

  writePreparedCredentials(credentials: Credentials) {
    return this.store.put<Credentials>('auth', credentials)
  }

  async configure(input: unknown) {
    const credentials = await this.prepareCredentials(input)
    if (credentials === this.credentials) return this.configuration()
    this.credentials = this.writePreparedCredentials(credentials)
    if (this.enabled) this.invalidate()
    return this.configuration()
  }

  setEnabled(enabled: boolean) {
    if (enabled) this.assertConfigured()
    if (this.enabled === enabled) return
    this.enabled = enabled
    this.invalidate()
  }

  private invalidate() {
    this.generation++
    this.sessions.clear()
    this.attempts.clear()
    this.globalAttempts = { count: 0, until: 0 }
    this.changed()
  }

  private bearer(request: RequestAuth) {
    const bearer = request.headers.authorization?.match(/^Bearer (.+)$/iu)?.[1]
    return !!bearer && this.validToken(bearer)
  }

  private validToken(candidate: string) {
    return !!this.tokenDigest && timingSafeEqual(digest(candidate), this.tokenDigest)
  }

  private expiry(request: RequestAuth) {
    const key = sessionKey(request)
    const expiry = key ? this.sessions.get(key) : undefined
    if (!key || expiry === undefined) return undefined
    if (expiry <= this.now()) { this.sessions.delete(key); return undefined }
    return expiry
  }

  sessionExpiry(request: RequestAuth) {
    if (this.bearer(request)) return undefined
    return this.expiry(request)
  }

  authenticated(request: RequestAuth) {
    return (!this.enabled && !this.tokenDigest) || this.bearer(request) || this.expiry(request) !== undefined
  }

  status(request: RequestAuth): AuthStatus {
    return { required: this.enabled || !!this.tokenDigest, authenticated: this.authenticated(request),
      methods: { password: this.enabled, token: !this.enabled && !!this.tokenDigest } }
  }

  private cookie(value: string, time: number) {
    return `mas_session=${value}; Path=/; Max-Age=${time}; HttpOnly; SameSite=Strict${this.secure ? '; Secure' : ''}`
  }

  private throttle(address: string): number | undefined {
    const now = this.now()
    for (const [key, attempt] of this.attempts) if (attempt.until <= now) this.attempts.delete(key)
    if (this.globalAttempts.until <= now) this.globalAttempts = { count: 0, until: now + ATTEMPT_WINDOW }
    const attempt = this.attempts.get(address) ?? { count: 0, until: now + ATTEMPT_WINDOW }
    if (this.verifying >= 4) return 1
    if (attempt.count >= ADDRESS_ATTEMPTS) return Math.ceil((attempt.until - now) / 1000)
    if (this.globalAttempts.count >= GLOBAL_ATTEMPTS) return Math.ceil((this.globalAttempts.until - now) / 1000)
    this.attempts.set(address, { ...attempt, count: attempt.count + 1 })
    this.globalAttempts.count++
  }

  async login(request: RequestAuth, input: unknown): Promise<LoginResult> {
    const { username, password, token } = strings(input)
    const address = request.socket.remoteAddress ?? 'unknown'
    const retryAfter = this.throttle(address)
    if (retryAfter) return { status: 429, retryAfter }
    const generation = this.generation
    let accepted = false
    if (this.enabled && typeof password === 'string' && Buffer.byteLength(password) <= MAX_PASSWORD_BYTES) {
      this.verifying++
      try {
        const credentials = this.credentials
        const salt = credentials ? Buffer.from(credentials.salt, 'hex') : dummySalt
        const expected = credentials ? Buffer.from(credentials.verifier, 'hex') : dummyVerifier
        const tested = await derive(password, salt)
        accepted = timingSafeEqual(tested, expected) && !!credentials && typeof username === 'string' && username.trim() === credentials.username
      } finally { this.verifying-- }
    } else if (!this.enabled && typeof token === 'string' && token.length <= 8192) {
      accepted = this.validToken(token)
    }
    if (!accepted || generation !== this.generation) return { status: 401 }
    this.attempts.delete(address)
    const replaced = sessionKey(request)
    if (replaced) this.sessions.delete(replaced)
    for (const [key, expiry] of this.sessions) if (expiry <= this.now()) this.sessions.delete(key)
    if (this.sessions.size >= SESSION_LIMIT) this.sessions.delete(this.sessions.keys().next().value!)
    const session = randomBytes(32).toString('base64url')
    this.sessions.set(digest(session).toString('hex'), this.now() + SESSION_SECONDS * 1000)
    return { status: 200, cookie: this.cookie(session, SESSION_SECONDS) }
  }

  logout(request: RequestAuth) {
    const key = sessionKey(request)
    if (key && this.sessions.delete(key)) this.changed()
    return this.cookie('', 0)
  }
}
