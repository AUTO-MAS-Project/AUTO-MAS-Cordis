import { readFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { isIP } from 'node:net'
import { join } from 'node:path'
import type { Context } from 'cordis'
import type { WebAuth } from './auth.ts'
import { writeStorageFile } from './storage-config.ts'
import type { SettingsService } from './settings.ts'
import type { Input, UiRegistry } from './ui.ts'

type ListenerBinding = { host: string; port: number; additionalPorts: number; webOrigin?: string }
const defaults: ListenerBinding = { host: '127.0.0.1', port: 5141, additionalPorts: 9 }

export function isLoopback(host: string) {
  return host === 'localhost' || host === '::1' || isIP(host) === 4 && host.startsWith('127.')
}

export function listenerOrigin(address: string, port: number) {
  const host = address === '0.0.0.0' ? '127.0.0.1' : address === '::' ? '::1' : address
  return new URL(`http://${isIP(host) === 6 ? `[${host}]` : host}:${port}`).origin
}

export function httpsOrigin(value: unknown) {
  const url = typeof value === 'string' && URL.parse(value)
  if (url && url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) return url
}

function parse(input: Input): ListenerBinding {
  const { host, port, additionalPorts, webOrigin } = input
  if (typeof host !== 'string' || host !== 'localhost' && (!isIP(host) || host.includes('%'))) throw new Error('监听地址须为 IPv4、IPv6 或 localhost')
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error('起始端口须为 0 至 65535 的整数')
  if (typeof additionalPorts !== 'number' || !Number.isInteger(additionalPorts) || additionalPorts < 0 ||
    additionalPorts > (port === 0 ? 0 : 65535 - port)) throw new Error('备用端口范围无效。自动选端口时，后续尝试数量须为 0')
  if (webOrigin !== undefined && webOrigin !== '' && !httpsOrigin(webOrigin)) throw new Error('HTTPS 访问地址须为 HTTPS 源地址')
  return { host, port, additionalPorts, webOrigin: webOrigin === '' ? '' : httpsOrigin(webOrigin)?.origin }
}

export async function loadListenerSettings(dataDir: string, env: NodeJS.ProcessEnv = {}) {
  const path = join(dataDir, 'listener.json')
  const source = await readFile(path, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  let saved = defaults
  if (source !== undefined) {
    try { saved = parse(JSON.parse(source)) }
    catch (error) { throw new Error('listener.json 无法读取，请检查全局监听配置', { cause: error }) }
  }
  const port = env.MAS_PORT ? Number(env.MAS_PORT) : saved.port
  const overrides = !!(env.MAS_HOST || env.MAS_PORT || env.MAS_PORT_RANGE || env.MAS_WEB_ORIGIN !== undefined)
  const active = parse({ host: env.MAS_HOST || saved.host, port,
    additionalPorts: env.MAS_PORT_RANGE ? Number(env.MAS_PORT_RANGE) : env.MAS_PORT ? 0 : saved.additionalPorts,
    webOrigin: env.MAS_WEB_ORIGIN ?? saved.webOrigin })
  let writes = Promise.resolve()
  return {
    active, overrides,
    source: overrides ? '启动环境变量' : source === undefined ? 'Runtime 默认值' : '全局设置',
    snapshot: () => saved,
    save(input: Input) {
      const next = parse(input)
      const pending = writes.then(async () => {
        await writeStorageFile(path, JSON.stringify(next, null, 2) + '\n')
        saved = next
      })
      writes = pending.catch(() => {})
      return pending
    },
  }
}

export type ListenerSettings = Awaited<ReturnType<typeof loadListenerSettings>>

export async function listenRuntime(server: Server, { host, port, additionalPorts }: ListenerBinding, signal?: AbortSignal) {
  for (let candidate = port; candidate <= port + additionalPorts; candidate++) {
    signal?.throwIfAborted()
    try {
      await new Promise<void>((resolve, reject) => {
        const fail = (error: Error) => { server.off('listening', ready); reject(error) }
        const ready = () => { server.off('error', fail); resolve() }
        server.once('error', fail)
        server.once('listening', ready)
        try { server.listen({ host, port: candidate, exclusive: true }) }
        catch (error) { server.off('error', fail); server.off('listening', ready); reject(error) }
      })
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
    }
  }
  const range = additionalPorts ? `${port}–${port + additionalPorts}` : String(port)
  throw Object.assign(new Error(`监听地址 ${host} 的端口 ${range} 已被占用`), { code: 'EADDRINUSE' })
}

export function registerListenerSettings(ctx: Context, config: ListenerSettings, auth: WebAuth, inheritedOrigin?: string) {
  const settings = ctx.get('mas.settings') as SettingsService
  const ui = ctx.get('mas.ui') as UiRegistry
  const initial = { ...config.snapshot(), webOrigin: config.snapshot().webOrigin ?? inheritedOrigin ?? '' }
  settings.section(ctx, 'access', { title: '服务与访问', components: [
    { type: 'form', title: 'Runtime 监听配置', action: 'settings.listener.save', initial, submitLabel: '保存监听配置', fields: [
      { key: 'host', label: '监听地址', required: true, hint: '127.0.0.1 仅本机可访问，0.0.0.0 监听所有 IPv4 网卡。' },
      { key: 'port', label: '起始端口', kind: 'number', required: true, hint: '填 0 由系统分配空闲端口。' },
      { key: 'additionalPorts', label: '后续尝试端口数', kind: 'number', required: true, hint: '例如 3 表示起始端口被占用时，依次尝试后面 3 个端口。' },
      { key: 'webOrigin', label: 'HTTPS 反代地址', hint: '留空关闭 HTTPS 反代地址。使用固定端口的反代可将后续尝试端口数设为 0。' },
    ] },
  ] })
  ui.scope(ctx, undefined, {}, {
    'settings.listener.save': async input => {
      const next = parse({ ...input, webOrigin: input.webOrigin ?? '' })
      if (!isLoopback(next.host) && !auth.isEnabled() && !auth.hasApiToken()) throw new Error('监听非回环地址前，请启用控制台认证或配置 MAS_TOKEN')
      if (next.webOrigin && !auth.isEnabled()) throw new Error('配置 HTTPS 反代前，请启用控制台认证')
      await config.save(next)
      Object.assign(initial, next)
      return { message: config.overrides ? '已保存。重启 Runtime 后生效，启动环境变量仍优先。' : '已保存，重启 Runtime 后生效。' }
    },
  })
}
