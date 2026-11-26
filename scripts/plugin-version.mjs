import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'

try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { archive: { type: 'string' }, url: { type: 'string' } } })
  const [id, version] = positionals
  if (!id || !version || positionals.length !== 2 || (version === 'bundled' && values.archive)) {
    throw new Error('用法：yarn plugin:version <插件 ID> <版本号 | bundled> [--archive <.tgz>] [--url <WebUI 地址>]')
  }
  const server = new URL(values.url ?? process.env.MASC_WEBUI_URL ?? 'http://127.0.0.1:5141')
  if (server.username || server.password || server.pathname !== '/' || server.search || server.hash ||
      (server.protocol !== 'https:' && !(server.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(server.hostname)))) {
    throw new Error('请输入本机 WebUI 地址或 HTTPS 地址')
  }
  const token = process.env.MAS_TOKEN
  const reset = version === 'bundled'
  const response = await fetch(new URL('/api/ui/v1/actions', server), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120_000),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ id: reset ? 'plugins.release-reset' : 'plugins.release-use', input: { id, version, confirmed: true,
      ...(values.archive ? { archive: (await readFile(values.archive)).toString('base64') } : {}),
    } }),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`)
  console.log(`已选择 ${id} ${result.data.version ?? version}，重启后端后生效。`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
