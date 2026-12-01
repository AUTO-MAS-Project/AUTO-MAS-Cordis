import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.ts'
import { processDesktopHost } from './desktop-host.ts'

const host = process.env.MAS_HOST || '127.0.0.1'
const port = Number(process.env.MAS_PORT ?? 5141)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid MAS_PORT')
const token = process.env.MAS_TOKEN
delete process.env.MAS_TOKEN
delete process.env.ELECTRON_RUN_AS_NODE
const hmr = !process.versions.electron && process.argv.includes('--hmr')
const sourceSetup = import.meta.url.endsWith('.ts')
const desktopHost = processDesktopHost()
const app = await createApp({
  dataDir: resolve(process.env.MAS_DATA_DIR || resolve(homedir(), '.cordis-mas')),
  webDir: process.env.MAS_WEB_DIR,
  token,
  desktopHost,
  listenerSource: desktopHost ? 'Desktop 管理' : process.env.MAS_HOST || process.env.MAS_PORT ? '启动环境变量' : 'Runtime 默认值',
  sourceSetup,
  workspaceRoot: sourceSetup && process.argv.includes('--plugin-workspace')
    ? fileURLToPath(new URL('../external/', import.meta.url)) : undefined,
  hmr,
  hmrCapable: !process.versions.electron && process.execArgv.includes('--expose-internals'),
  loaderLogs: !process.versions.electron,
  logWebAddress: true,
  headless: process.env.MAS_HEADLESS === '1',
  remote: !['localhost', '127.0.0.1', '::1'].includes(host),
})
app.server.listen(port, host, () => {
  const address = app.server.address()
  if (!address || typeof address === 'string') return
  process.send?.({ type: 'mas-listening', port: address.port, ...(desktopHost && { protocol: 1 }) })
})
app.server.once('error', error => {
  console.error(error)
  process.exitCode = 1
  void app.close()
})
for (const signal of ['SIGINT', 'SIGTERM', 'disconnect'] as const) process.once(signal, () => {
  void app.close().catch(error => { console.error(error); process.exitCode = 1 })
})
