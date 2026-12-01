import { fork, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const host = '127.0.0.1'
const args = process.argv.slice(2)
const workspaceFlag = '--plugin-workspace'
const viteCli = fileURLToPath(new URL('./bin/vite.js', import.meta.resolve('vite/package.json')))
const backend = fork(fileURLToPath(new URL('../server/main.ts', import.meta.url)), ['--hmr', ...args.filter(arg => arg === workspaceFlag)], {
  env: { ...process.env, MAS_HOST: host, MAS_PORT: process.env.MAS_PORT ?? '0', MAS_HEADLESS: '0' },
  execArgv: ['--expose-internals', '--experimental-transform-types', '--disable-warning=ExperimentalWarning'],
  stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
})
let frontend
let closing = false

function stop(code) {
  if (closing) return
  closing = true
  process.exitCode = code
  if (backend.connected) backend.disconnect()
  frontend?.kill()
}

function failed(error) {
  console.error(error)
  stop(1)
}

backend.once('error', failed)
backend.once('exit', code => stop(code ?? 1))
backend.on('message', message => {
  if (closing || frontend || message?.type !== 'mas-listening') return
  frontend = spawn(process.execPath, [viteCli, '--host', host, '--clearScreen', 'false', ...args.filter(arg => arg !== workspaceFlag)], {
    env: { ...process.env, CORDIS_MAS_WEB_BACKEND: `http://${host}:${message.port}` },
    stdio: 'inherit',
  })
  frontend.once('error', failed)
  frontend.once('exit', code => stop(code ?? 1))
})

process.once('SIGINT', () => stop(130))
process.once('SIGTERM', () => stop(143))
