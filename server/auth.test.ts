import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { WebSocket } from 'ws'
import { createApp } from './app.ts'
import { WebAuth } from './auth.ts'
import { Store } from './storage.ts'

const request = (cookie?: string, authorization?: string) => ({ headers: { cookie, authorization }, socket: { remoteAddress: '127.0.0.1' } })
const cookieValue = (cookie: string) => cookie.split(';')[0]

async function withStore(callback: (store: Store) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'auto-masc-auth-'))
  const store = new Store(root)
  try { await callback(store) } finally { store.close(); await rm(root, { recursive: true, force: true }) }
}

test('password setup uses only a verifier and enabling revokes anonymous access', async () => {
  await withStore(async store => {
    const password = 'test-only-password-long'
    let changes = 0
    const auth = new WebAuth(store, { changed: () => { changes++ } })
    assert.deepEqual(auth.status(request()), { required: false, authenticated: true, methods: { password: false, token: false } })
    assert.throws(() => auth.setEnabled(true), /密码/)
    await auth.configure({ username: 'author', password })
    assert.deepEqual(auth.configuration(), { username: 'author', configured: true })
    assert.doesNotMatch(JSON.stringify(store.list('auth')), new RegExp(password, 'u'))
    auth.setEnabled(true)
    assert.deepEqual(auth.status(request()), { required: true, authenticated: false, methods: { password: true, token: false } })
    const login = await auth.login(request(), { username: 'author', password })
    assert.equal(login.status, 200)
    if (login.status !== 200) return
    assert.match(login.cookie, /HttpOnly; SameSite=Strict/u)
    assert.ok(auth.authenticated(request(cookieValue(login.cookie))))
    await auth.configure({ username: 'author', password: '' })
    assert.ok(auth.authenticated(request(cookieValue(login.cookie))))
    await auth.configure({ username: 'second' })
    assert.equal(auth.authenticated(request(cookieValue(login.cookie))), false)
    assert.equal((await auth.login(request(), { username: 'second', password })).status, 200)
    assert.equal(changes, 2)
  })
})

test('legacy token authentication remains available with expiring revocable sessions', async () => {
  await withStore(async store => {
    let now = Date.now()
    const auth = new WebAuth(store, { token: 'synthetic-token', secure: true, now: () => now })
    assert.ok(auth.authenticated(request(undefined, 'Bearer synthetic-token')))
    const first = await auth.login(request(), { token: 'synthetic-token' })
    assert.equal(first.status, 200)
    if (first.status !== 200) return
    const header = cookieValue(first.cookie)
    assert.match(first.cookie, /Max-Age=43200.+Secure/u)
    assert.equal(auth.sessionExpiry(request(header)), now + 43_200_000)
    assert.match(auth.logout(request(header)), /Max-Age=0/u)
    assert.equal(auth.authenticated(request(header)), false)
    const second = await auth.login(request(), { token: 'synthetic-token' })
    assert.equal(second.status, 200)
    if (second.status !== 200) return
    assert.notEqual(first.cookie, second.cookie)
    now += 43_200_001
    assert.equal(auth.authenticated(request(cookieValue(second.cookie))), false)
  })
})

test('browser login throttles invalid attempts while bearer authentication stays available', async () => {
  await withStore(async store => {
    let now = Date.now()
    const auth = new WebAuth(store, { token: 'synthetic-token', now: () => now })
    for (let retry = 0; retry < 8; retry++) assert.equal((await auth.login(request(), { token: 'incorrect' })).status, 401)
    assert.equal((await auth.login(request(), { token: 'synthetic-token' })).status, 429)
    assert.equal(auth.authenticated(request(undefined, 'Bearer synthetic-token')), true)
    now += 60_001
    assert.equal((await auth.login(request(), { token: 'synthetic-token' })).status, 200)
  })
})

test('enabling password auth revokes token-cookie sessions and keeps explicit trusted bearer access', async () => {
  await withStore(async store => {
    const auth = new WebAuth(store, { token: 'synthetic-token' })
    const login = await auth.login(request(), { token: 'synthetic-token' })
    assert.equal(login.status, 200)
    if (login.status !== 200) return
    await auth.configure({ username: 'user', password: 'sample-password-okay' })
    auth.setEnabled(true)
    assert.equal(auth.authenticated(request(cookieValue(login.cookie))), false)
    assert.equal(auth.status(request()).methods.token, false)
    assert.equal((await auth.login(request(), { token: 'synthetic-token' })).status, 401)
    assert.ok(auth.authenticated(request(undefined, 'Bearer synthetic-token')))
  })
})

test('configuring and enabling the console plugin closes anonymous sockets and applies across restarts', { timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'auto-masc-auth-http-'))
  const password = 'session-test-password'
  let app = await createApp({ dataDir: root })
  let socket: WebSocket | undefined
  async function listen() {
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const address = app.server.address()
    assert(address && typeof address !== 'string')
    return `http://127.0.0.1:${address.port}`
  }
  const post = (url: string, data: unknown, cookie?: string) => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(data),
  })
  try {
    let origin = await listen()
    let actions = origin + '/api/ui/v1/actions'
    const status = await fetch(origin + '/api/auth').then(response => response.json())
    assert.deepEqual(status, { required: false, authenticated: true, methods: { password: false, token: false } })
    assert.equal((await post(actions, { id: 'plugins.toggle', input: { id: 'auth', enabled: true } })).status, 400)
    assert.equal((await post(actions, { id: 'plugins.save', input: { id: 'auth', config: { username: 'owner', password } } })).status, 200)
    socket = new WebSocket(origin.replace('http:', 'ws:') + '/api/ui/v1/events')
    await once(socket, 'open')
    const closed = once(socket, 'close')
    assert.equal((await post(actions, { id: 'plugins.toggle', input: { id: 'auth', enabled: true } })).status, 200)
    assert.equal((await closed)[0], 4001)
    assert.equal((await fetch(origin + '/api/ui/v1/pages')).status, 401)

    const login = await post(origin + '/api/auth', { username: 'owner', password })
    assert.equal(login.status, 200)
    const cookie = cookieValue(login.headers.get('set-cookie')!)
    assert.equal((await fetch(origin + '/api/ui/v1/pages', { headers: { cookie } })).status, 200)
    assert.equal((await post(origin + '/api/auth/logout', {}, cookie)).status, 200)
    assert.equal((await fetch(origin + '/api/ui/v1/pages', { headers: { cookie } })).status, 401)

    await app.close()
    app = await createApp({ dataDir: root })
    origin = await listen()
    actions = origin + '/api/ui/v1/actions'
    assert.equal((await post(actions, { id: 'plugins.toggle', input: { id: 'auth', enabled: false } })).status, 401)
    assert.equal((await post(origin + '/api/auth', { username: 'owner', password })).status, 200)
  } finally {
    socket?.terminate()
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})
