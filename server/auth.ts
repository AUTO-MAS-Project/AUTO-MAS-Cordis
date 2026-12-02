import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { MasDatabase } from './database.ts'
import { Schema } from './schema.ts'
import type { Row, Store } from './storage.ts'

type RequestAuth = Pick<IncomingMessage, 'headers'> & { socket: { remoteAddress?: string } }
type Credentials = Row & { username: string; salt: string; verifier: string; scheme: 'scrypt-v1' }
type UserCredentials = Credentials & { enabled: boolean }
type Attempt = { count: number; until: number }
type LoginAttempt = { key: string; credentials?: Credentials } | { retryAfter: number }
type Session = { entry: AuthEntry; expiry: number; userId?: string }
type LoginResult = { status: 200; cookie: string; identity: AuthIdentity } | { status: 401 } | { status: 429; retryAfter: number }
type AuthOptions = { token?: string; secure?: boolean; changed?: () => void; now?: () => number }
type AuthStorage = { database: MasDatabase; credentials?: Credentials; users: Map<string, UserCredentials> }

export type AuthEntry = 'default' | 'browser'
export type AuthIdentity = { kind: 'trusted' } | { kind: 'account'; userId: string; username: string }
export type AuthAccount = { id: string; username: string; enabled: boolean }
export type AuthStatus = { required: boolean; authenticated: boolean; methods: { password: boolean; token: boolean } }

export const primaryAccountId = 'credentials'
const userCollection = 'auth-users'
const cookieNames = { default: 'mas_session', browser: 'mas_browser_session' }
const SESSION_SECONDS = 12 * 60 * 60
const SESSION_LIMIT = 512
const ATTEMPT_WINDOW = 60_000
const LOCAL_ATTEMPTS = 8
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

function normalizedUsername(value: unknown) {
  const username = typeof value === 'string' ? value.trim() : ''
  if (username && username.length <= 128 && !/[\x00-\x1f\x7f]/u.test(username)) return username
}

function checkedUsername(value: unknown) {
  const username = normalizedUsername(value)
  if (!username) throw new Error('请输入不超过 128 个字符的有效用户名')
  return username
}

async function passwordCredentials(password: unknown) {
  if (typeof password !== 'string' || Array.from(password).length < 8 || Buffer.byteLength(password) > MAX_PASSWORD_BYTES) {
    throw new Error('密码至少需要 8 个字符，且不能超过 1024 字节')
  }
  const salt = randomBytes(16)
  return { salt: salt.toString('hex'), verifier: (await derive(password, salt)).toString('hex') }
}

function validCredentials(saved: Credentials | undefined): saved is Credentials {
  return saved?.scheme === 'scrypt-v1' && typeof saved.username === 'string' && !!saved.username &&
    typeof saved.salt === 'string' && /^[0-9a-f]{32}$/u.test(saved.salt) &&
    typeof saved.verifier === 'string' && /^[0-9a-f]{64}$/u.test(saved.verifier)
}

function publicAccount({ id, username, enabled }: UserCredentials): AuthAccount {
  return { id, username, enabled }
}

function sessionKey(request: RequestAuth, entry: AuthEntry) {
  const prefix = `${cookieNames[entry]}=`
  const value = request.headers.cookie?.split(';').map(item => item.trim()).find(item => item.startsWith(prefix))?.slice(prefix.length)
  return value && /^[\w-]{43}$/u.test(value) ? digest(value).toString('hex') : undefined
}

export class WebAuth {
  private credentials?: Credentials
  private enabled = false
  private generation = 0
  private readonly tokenDigest?: Buffer
  private readonly sessions = new Map<string, Session>()
  private readonly accountRevisions = new Map<string, number>()
  private readonly attempts = new Map<string, Attempt>()
  private globalAttempts: Attempt = { count: 0, until: 0 }
  private verifying = 0

  static async load(store: Store, database: MasDatabase, options: AuthOptions = {}) {
    const [credentials, users] = await Promise.all([
      database.get<Credentials>('auth', primaryAccountId), database.list<UserCredentials>(userCollection),
    ])
    return new WebAuth(store, options, { database, credentials, users: new Map(users.map(user => [user.id, user])) })
  }

  constructor(privateStore: Store, options: AuthOptions = {}, storage?: AuthStorage) {
    this.store = privateStore
    this.secure = !!options.secure
    this.changed = options.changed ?? (() => {})
    this.now = options.now ?? Date.now
    this.tokenDigest = options.token ? digest(options.token) : undefined
    this.storage = storage
    const saved = storage ? storage.credentials : this.store.get<Credentials>('auth', primaryAccountId)
    if (validCredentials(saved)) this.credentials = saved
  }

  private readonly store: Store
  private readonly storage?: AuthStorage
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
    const username = checkedUsername(draftName)
    if (this.userByName(username)) throw new Error('此用户名已存在')
    const previous = this.credentials
    const changePassword = password !== undefined && password !== ''
    if (!changePassword && previous?.username === username) return previous
    const { salt, verifier } = !previous || changePassword ? await passwordCredentials(password) : previous
    return { id: primaryAccountId, username, scheme: 'scrypt-v1', salt, verifier }
  }

  writePreparedCredentials(credentials: Credentials) {
    if (this.userByName(credentials.username)) throw new Error('此用户名已存在')
    return this.store.put<Credentials>('auth', credentials)
  }

  async configure(input: unknown) {
    const previous = this.credentials
    const credentials = await this.prepareCredentials(input)
    if (previous !== this.credentials) throw new Error('管理员凭据已发生变化，请重新保存')
    if (credentials === previous) return this.configuration()
    const database = this.storage?.database
    this.credentials = database ? await database.transaction(async tx => {
      const current = await tx.get<Credentials>('auth', primaryAccountId)
      if ((validCredentials(current) ? current?.verifier : undefined) !== previous?.verifier ||
          (validCredentials(current) ? current?.username : undefined) !== previous?.username) {
        throw new Error('管理员凭据已发生变化，请重新保存')
      }
      if ((await tx.list<UserCredentials>(userCollection, { where: { username: credentials.username } }))
        .some(user => user.id !== primaryAccountId)) throw new Error('此用户名已存在')
      return tx.put('auth', credentials)
    }) : this.writePreparedCredentials(credentials)
    if (this.enabled) this.invalidate()
    return this.configuration()
  }

  isEnabled() { return this.enabled }

  private userByName(username: string): UserCredentials | undefined {
    const users = this.storage?.users.values() ?? this.store.list<UserCredentials>(userCollection)
    return Array.from(users).find(user => user.id !== primaryAccountId && user.username === username)
  }

  private userCredentials(id: string): UserCredentials | undefined {
    if (id === primaryAccountId) return
    const user = this.storage ? this.storage.users.get(id) : this.store.get<UserCredentials>(userCollection, id)
    if (user && validCredentials(user) && typeof user.enabled === 'boolean') return user
  }

  account(id: string): AuthAccount | undefined {
    if (id === primaryAccountId) {
      return this.credentials && { id, username: this.credentials.username, enabled: true }
    }
    const user = this.userCredentials(id)
    return user && publicAccount(user)
  }

  listAccounts(): AuthAccount[] {
    return (this.storage ? [...this.storage.users.values()] : this.store.list<UserCredentials>(userCollection))
      .filter(user => user.id !== primaryAccountId && validCredentials(user) && typeof user.enabled === 'boolean')
      .map(publicAccount)
  }

  async createAccount(input: { username?: unknown; password?: unknown }): Promise<AuthAccount> {
    const username = checkedUsername(input.username)
    const { salt, verifier } = await passwordCredentials(input.password)
    const user: UserCredentials = { id: randomUUID(), username, enabled: true, scheme: 'scrypt-v1', salt, verifier }
    if (this.storage) {
      const saved = await this.storage.database.transaction(async tx => {
        const admin = await tx.get<Credentials>('auth', primaryAccountId)
        const duplicates = await tx.list<UserCredentials>(userCollection, { where: { username } })
        if (admin?.username === username || duplicates.some(row => row.id !== primaryAccountId)) throw new Error('此用户名已存在')
        return tx.put(userCollection, user)
      })
      this.storage.users.set(saved.id, saved)
      return publicAccount(saved)
    }
    const savedAdmin = this.store.get<Credentials>('auth', primaryAccountId)
    if (this.credentials?.username === username || savedAdmin?.username === username || this.userByName(username)) {
      throw new Error('此用户名已存在')
    }
    return publicAccount(this.store.put(userCollection, user))
  }

  async resetAccountPassword(id: string, password: unknown): Promise<AuthAccount> {
    const previous = this.userCredentials(id)
    if (!previous) throw new Error('用户不存在')
    const update = await passwordCredentials(password)
    if (this.storage) return this.changeAccount(id, user => {
      if (user.salt !== previous.salt || user.verifier !== previous.verifier) throw new Error('用户凭据已发生变化，请重试')
      return { ...user, ...update }
    })
    const user = this.userCredentials(id)
    if (!user || user.salt !== previous.salt || user.verifier !== previous.verifier) {
      throw new Error('用户凭据已发生变化，请重试')
    }
    const saved = this.store.put(userCollection, { ...user, ...update })
    this.invalidateAccount(id)
    return publicAccount(saved)
  }

  setAccountEnabled(id: string, enabled: boolean): AuthAccount | Promise<AuthAccount> {
    if (typeof enabled !== 'boolean') throw new Error('用户启用状态必须是布尔值')
    if (this.storage) return this.changeAccount(id, user => user.enabled === enabled ? user : { ...user, enabled })
    const user = this.userCredentials(id)
    if (!user) throw new Error('用户不存在')
    if (user.enabled === enabled) return publicAccount(user)
    const saved = this.store.put(userCollection, { ...user, enabled })
    this.invalidateAccount(id)
    return publicAccount(saved)
  }

  private async changeAccount(id: string, change: (user: UserCredentials) => UserCredentials) {
    if (id === primaryAccountId) throw new Error('用户不存在')
    const { database, users } = this.storage!
    const { saved, changed } = await database.transaction(async tx => {
      const user = await tx.get<UserCredentials>(userCollection, id)
      if (!user || !validCredentials(user) || typeof user.enabled !== 'boolean') throw new Error('用户不存在')
      const saved = change(user)
      if (saved !== user) await tx.put(userCollection, saved)
      return { saved, changed: saved !== user }
    })
    users.set(id, saved)
    if (changed) this.invalidateAccount(id)
    return publicAccount(saved)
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

  private invalidateAccount(id: string) {
    this.accountRevisions.set(id, (this.accountRevisions.get(id) ?? 0) + 1)
    for (const [key, session] of this.sessions) if (session.userId === id) this.sessions.delete(key)
    this.changed()
  }

  private bearer(request: RequestAuth) {
    const bearer = request.headers.authorization?.match(/^Bearer (.+)$/iu)?.[1]
    return !!bearer && this.validToken(bearer)
  }

  private validToken(candidate: string) {
    return !!this.tokenDigest && timingSafeEqual(digest(candidate), this.tokenDigest)
  }

  private session(request: RequestAuth, entry: AuthEntry): Session | undefined {
    const key = sessionKey(request, entry)
    const session = key ? this.sessions.get(key) : undefined
    if (!key || !session || session.entry !== entry) return
    if (session.expiry <= this.now()) { this.sessions.delete(key); return }
    return session
  }

  sessionExpiry(request: RequestAuth, entry: AuthEntry = 'default') {
    if (entry === 'default' && this.bearer(request)) return undefined
    return this.session(request, entry)?.expiry
  }

  identity(request: RequestAuth, entry: AuthEntry = 'default'): AuthIdentity | undefined {
    if (entry === 'browser' && !this.enabled) return
    if (entry === 'default' && ((!this.enabled && !this.tokenDigest) || this.bearer(request))) return { kind: 'trusted' }
    const session = this.session(request, entry)
    if (!session) return
    const { userId } = session
    if (userId === undefined) return entry === 'default' ? { kind: 'trusted' } : undefined
    if (entry === 'default' && userId !== primaryAccountId) return
    const account = this.account(userId)
    if (account?.enabled) return { kind: 'account', userId, username: account.username }
  }

  authenticated(request: RequestAuth, entry: AuthEntry = 'default') {
    return this.identity(request, entry) !== undefined
  }

  status(request: RequestAuth, entry: AuthEntry = 'default'): AuthStatus {
    const token = entry === 'default' && !!this.tokenDigest
    return { required: entry === 'browser' || this.enabled || token, authenticated: this.authenticated(request, entry),
      methods: { password: this.enabled, token: !this.enabled && token } }
  }

  private cookie(entry: AuthEntry, value: string, time: number) {
    return `${cookieNames[entry]}=${value}; Path=/; Max-Age=${time}; HttpOnly; SameSite=Strict${entry === 'browser' || this.secure ? '; Secure' : ''}`
  }

  private beginAttempt(request: RequestAuth, entry: AuthEntry, username?: string): LoginAttempt {
    if (this.verifying >= 4) return { retryAfter: 1 }
    const now = this.now()
    for (const [key, attempt] of this.attempts) if (attempt.until <= now) this.attempts.delete(key)
    if (this.globalAttempts.until <= now) this.globalAttempts = { count: 0, until: now + ATTEMPT_WINDOW }
    if (this.globalAttempts.count >= GLOBAL_ATTEMPTS) return { retryAfter: Math.ceil((this.globalAttempts.until - now) / 1000) }
    const key = entry === 'default' ? `address:${request.socket.remoteAddress ?? 'unknown'}`
      : username ? `browser:account:${username}` : 'browser:invalid'
    const attempt = this.attempts.get(key) ?? { count: 0, until: now + ATTEMPT_WINDOW }
    if (attempt.count >= LOCAL_ATTEMPTS) return { retryAfter: Math.ceil((attempt.until - now) / 1000) }
    this.attempts.set(key, { ...attempt, count: attempt.count + 1 })
    this.globalAttempts.count++
    const primary = this.enabled && username && this.credentials?.username === username ? this.credentials : undefined
    const user = this.enabled && entry === 'browser' && username && !primary ? this.userByName(username) : undefined
    return { key, credentials: primary ?? (user?.enabled === true && validCredentials(user) ? user : undefined) }
  }

  private async verifyPassword(credentials: Credentials | undefined, password: string) {
    const revision = credentials && this.accountRevisions.get(credentials.id)
    const salt = credentials ? Buffer.from(credentials.salt, 'hex') : dummySalt
    const expected = credentials ? Buffer.from(credentials.verifier, 'hex') : dummyVerifier
    this.verifying++
    try {
      const tested = await derive(password, salt)
      if (timingSafeEqual(tested, expected) && credentials) return { credentials, revision }
    } finally { this.verifying-- }
  }

  async login(request: RequestAuth, input: unknown, entry: AuthEntry = 'default'): Promise<LoginResult> {
    const { username, password, token } = strings(input)
    const attempt = this.beginAttempt(request, entry, normalizedUsername(username))
    if ('retryAfter' in attempt) return { status: 429, retryAfter: attempt.retryAfter }
    const generation = this.generation
    let identity: AuthIdentity | undefined
    if (this.enabled && typeof password === 'string' && Buffer.byteLength(password) <= MAX_PASSWORD_BYTES) {
      const verified = await this.verifyPassword(attempt.credentials, password)
      if (verified && verified.revision === this.accountRevisions.get(verified.credentials.id)) {
        identity = { kind: 'account', userId: verified.credentials.id, username: verified.credentials.username }
      }
    } else if (entry === 'default' && !this.enabled && typeof token === 'string' && token.length <= 8192 && this.validToken(token)) {
      identity = { kind: 'trusted' }
    }
    if (!identity || generation !== this.generation) return { status: 401 }
    this.attempts.delete(attempt.key)
    const replaced = sessionKey(request, entry)
    let revoked = !!replaced && this.sessions.get(replaced)?.entry === entry && this.sessions.delete(replaced)
    for (const [key, existing] of this.sessions) if (existing.expiry <= this.now()) this.sessions.delete(key)
    if (this.sessions.size >= SESSION_LIMIT) revoked = this.sessions.delete(this.sessions.keys().next().value!) || revoked
    const session = randomBytes(32).toString('base64url')
    this.sessions.set(digest(session).toString('hex'), { entry, expiry: this.now() + SESSION_SECONDS * 1000,
      userId: identity.kind === 'account' ? identity.userId : undefined })
    if (revoked) this.changed()
    return { status: 200, cookie: this.cookie(entry, session, SESSION_SECONDS), identity }
  }

  logout(request: RequestAuth, entry: AuthEntry = 'default') {
    const key = sessionKey(request, entry)
    if (key && this.sessions.get(key)?.entry === entry && this.sessions.delete(key)) this.changed()
    return this.cookie(entry, '', 0)
  }
}
