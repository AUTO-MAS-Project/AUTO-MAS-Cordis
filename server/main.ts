import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.ts'
import { processDesktopHost } from './desktop-host.ts'
import { desktopStartup } from './desktop-startup.ts'

const host = process.env.MAS_HOST || '127.0.0.1'
const port = Number(process.env.MAS_PORT ?? 5141)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid MAS_PORT')
const token = process.env.MAS_TOKEN
delete process.env.MAS_TOKEN
delete process.env.ELECTRON_RUN_AS_NODE
const hmr = !process.versions.electron && process.argv.includes('--hmr')
const sourceSetup = import.meta.url.endsWith('.ts')
const desktopHost = processDesktopHost()
const startup = desktopHost ? desktopStartup(token) : undefined
const startupAbort = new AbortController()
let app: Awaited<ReturnType<typeof createApp>> | undefined

const announceListening = () => {
  const address = (startup?.server ?? app?.server)?.address()
  if (!address || typeof address === 'string') return
  process.send?.({ type: 'mas-listening', port: address.port, ...(desktopHost && { protocol: 1 }) })
}

for (const signal of ['SIGINT', 'SIGTERM', 'disconnect'] as const) process.once(signal, () => {
  startupAbort.abort()
  if (app) void app.close().catch(error => { console.error(error); process.exitCode = 1 })
  else startup?.server.close()
})

if (startup) {
  startup.server.once('error', error => {
    console.error(error)
    process.exitCode = 1
    startupAbort.abort()
    if (app) void app.close()
    else startup.server.close()
  })
  startup.server.listen(port, host, announceListening)
}

try {
  app = await createApp({
    dataDir: resolve(process.env.MAS_DATA_DIR || resolve(homedir(), '.cordis-mas')),
    webDir: process.env.MAS_WEB_DIR,
    webOrigin: process.env.MAS_WEB_ORIGIN,
    token,
    desktopHost,
    primaryServer: startup?.server,
    startupSignal: startupAbort.signal,
    storageProgress: startup?.update,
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
  if (startupAbort.signal.aborted) await app.close()
  else if (!startup) {
    app.server.once('error', error => {
      console.error(error)
      process.exitCode = 1
      void app?.close()
    })
    app.server.listen(port, host, announceListening)
  }
} catch (error) {
  if (!startupAbort.signal.aborted) {
    if (!startup) throw error
    console.error(error instanceof Error ? error.message : 'Runtime 启动失败')
    startup.fail()
  }
}
