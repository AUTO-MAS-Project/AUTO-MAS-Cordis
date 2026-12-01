import type { Server } from 'node:http'
import type { Store } from './storage.ts'
import type { Input } from './ui.ts'

type Binding = { id: 'browser-access'; enabled: boolean; host: string; port: number; origin: string }
const defaults: Binding = { id: 'browser-access', enabled: false, host: '127.0.0.1', port: 5142, origin: '' }
const requiresAuthentication = '请先启用控制台认证和权限服务'
const proxyHosts = new Set(['127.0.0.1', '::1'])

function parseBinding(input: Input): Binding {
  const { enabled, host, port, origin } = input
  if (typeof enabled !== 'boolean') throw new Error('请选择是否开放浏览器访问')
  if (typeof host !== 'string' || !proxyHosts.has(host.trim())) throw new Error('HTTPS 反向代理监听地址应为 127.0.0.1 或 ::1')
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('请输入 1 至 65535 的监听端口')
  const url = typeof origin === 'string' && origin.trim() ? URL.parse(origin.trim()) : null
  if ((enabled || origin) && (!url || url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)) {
    throw new Error('请输入 HTTPS 访问地址，地址应只包含域名或 IP 和可选端口')
  }
  return { id: defaults.id, enabled, host: host.trim(), port, origin: url?.origin ?? '' }
}

export class BrowserAccessListener {
  private active?: { binding: Binding; server: Server }
  private readonly draining = new Set<Server>()
  private operation: Promise<void> = Promise.resolve()
  private closed = false
  private error?: string
  private readonly store: Store
  private readonly readiness: () => boolean | string
  private readonly create: (origin: string) => Server
  private readonly stopSockets: (server: Server) => void

  constructor(
    store: Store, readiness: () => boolean | string, create: (origin: string) => Server, stopSockets: (server: Server) => void,
  ) {
    this.store = store
    this.readiness = readiness
    this.create = create
    this.stopSockets = stopSockets
  }

  status() {
    const binding = this.store.get<Binding>('webui', defaults.id) ?? defaults
    return { ...binding, listening: !!this.active, error: this.error }
  }

  async configure(input: Input) {
    const binding = parseBinding(input)
    if (binding.enabled) {
      const blocker = this.blocker()
      if (blocker) throw new Error(blocker)
    }
    this.store.put('webui', binding)
    await this.reconcile()
    return this.status()
  }

  reconcile() {
    const update = this.operation.then(() => this.update())
    this.operation = update.catch(() => {})
    return update
  }

  private blocker() {
    const readiness = this.readiness()
    return readiness === true ? undefined : readiness || requiresAuthentication
  }

  private async update() {
    if (this.closed) return this.stop()
    let binding: Binding
    try { binding = parseBinding(this.status()) }
    catch {
      this.stop()
      this.error = '已保存的浏览器监听配置无效'
      return
    }
    this.error = binding.enabled ? this.blocker() : undefined
    if (!binding.enabled || this.error) {
      this.stop()
      return
    }
    const previous = this.active?.binding
    if (previous?.host === binding.host && previous.port === binding.port && previous.origin === binding.origin) return
    this.stop()

    const server = this.create(binding.origin)
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(binding.port, binding.host, () => {
          server.off('error', reject)
          resolve()
        })
      })
    } catch (error) {
      this.error = (error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? '浏览器监听端口已被占用' : '无法启动浏览器监听'
      return
    }
    this.active = { binding, server }
    if (this.blocker() || this.closed) this.stop()
  }

  private stop() {
    if (!this.active) return
    const { server } = this.active
    this.active = undefined
    this.draining.add(server)
    this.stopSockets(server)
    server.close(() => { this.draining.delete(server) })
    server.closeIdleConnections()
  }

  async close() {
    this.closed = true
    await this.reconcile()
    for (const server of this.draining) server.closeAllConnections()
  }
}
