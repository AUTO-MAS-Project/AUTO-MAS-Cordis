import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createApp } from '../server/app.ts'

const run = promisify(execFile)
const launcher = file => fileURLToPath(new URL(file, import.meta.url))
const text = file => readFile(file, 'utf8')
const json = async file => JSON.parse(await text(file))

async function temporary(t) {
  const parent = await realpath(tmpdir())
  const directory = await mkdtemp(join(parent, 'mas-scaffold-'))
  t.after(async () => {
    const path = await realpath(directory)
    if (dirname(path) === parent && basename(path).startsWith('mas-scaffold-')) await rm(path, { recursive: true, force: true })
  })
  return directory
}

test('generates a market-compatible plugin and registers it with the local host on request', async t => {
  const dataDir = await temporary(t)
  const token = 'scaffold-test-token'
  const app = await createApp({ dataDir, token })
  try {
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const bound = app.server.address()
    assert(bound && typeof bound === 'object')
    const origin = `http://127.0.0.1:${bound.port}`
    const args = [launcher('create-plugin.mjs'), '@team/example', '--data-dir', dataDir, '--register', origin]
    const options = { env: { ...process.env, MAS_TOKEN: token } }
    const { stdout } = await run(process.execPath, args, options)
    const id = 'local:dev/plugin-team--example/index.mjs'
    assert(stdout.includes(id))
    const modulePath = join(dataDir, 'plugins', 'dev', 'plugin-team--example')
    const metadata = await json(join(modulePath, 'package.json'))
    assert.equal(metadata.name, '@team/cordis-mas-plugin-example')
    assert.equal(metadata.exports, './index.mjs')
    assert(metadata.keywords.includes('cordis-mas-plugin'))
    const entry = await text(join(modulePath, 'index.mjs'))
    await assert.rejects(run(process.execPath, args, options), /目标已存在/u)
    assert.equal(await text(join(modulePath, 'index.mjs')), entry)

    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    const call = async (route, id, input) => {
      const response = await fetch(`${origin}/api/ui/v1/${route}`, { method: 'POST', headers, body: JSON.stringify({ id, input }) })
      const result = await response.json()
      assert(response.ok, JSON.stringify(result))
      return result.data
    }
    const installed = (await call('query', 'plugins.list')).find(plugin => plugin.id === id)
    assert.equal(installed.enabled, false)
    await call('actions', 'plugins.toggle', { id, enabled: true })
    const pageResponse = await fetch(`${origin}/api/ui/v1/page?path=/plugin-team--example`, { headers })
    assert(pageResponse.ok)
    const { page } = await pageResponse.json()
    assert.match(page.viewModule, /\/views\/plugin-team--example\/.*\/index\.mjs$/u)
    const browserModule = await fetch(origin + page.viewModule, { headers })
    assert(browserModule.ok)
    assert.match(await browserModule.text(), /export async function mount/u)
    assert.deepEqual(await call('query', 'plugin-team--example.count'), { count: 0 })
    assert.deepEqual(await call('actions', 'plugin-team--example.increment'), { count: 1 })
  } finally {
    await app.close()
  }
})

test('generates a separate Git workspace whose launcher and plugin sources use isolated data', async t => {
  const root = await temporary(t)
  const host = join(root, 'masc-source')
  await mkdir(join(host, 'scripts'), { recursive: true })
  await mkdir(join(host, 'server'), { recursive: true })
  const probe = 'console.log(JSON.stringify({cwd:process.cwd(), data:process.env.MAS_DATA_DIR, argv:process.argv.slice(2)}))\n'
  await writeFile(join(host, 'scripts', 'dev.mjs'), probe)
  await writeFile(join(host, 'server', 'main.ts'), probe)
  const workspace = join(root, 'testing workspace')
  await run(process.execPath, [launcher('create-workspace.mjs'), workspace, '--host', host])
  const gitRoot = (await run('git', ['rev-parse', '--show-toplevel'], { cwd: workspace })).stdout.trim()
  assert.equal(await realpath(gitRoot), await realpath(workspace))
  assert.equal((await json(join(workspace, 'package.json'))).scripts['plugin:new'], 'node scripts/create-plugin.mjs')
  const env = { ...process.env, MASC_HOST_DIR: host, MAS_DATA_DIR: join(root, 'unrelated'), MAS_WEB_DIR: 'unused' }
  await run(process.execPath, [join(workspace, 'scripts', 'create-plugin.mjs'), 'hello'], { cwd: workspace, env })
  const relativePlugin = '.mas-data/plugins/dev/plugin-hello/index.mjs'
  assert.match(await text(join(workspace, relativePlugin)), /mas\.ui/u)
  await writeFile(join(workspace, '.mas-data', 'mas.db'), '')
  await run('git', ['check-ignore', '.masc-host.json', '.mas-data/mas.db'], { cwd: workspace })
  await assert.rejects(run('git', ['check-ignore', relativePlugin], { cwd: workspace }), { code: 1 })
  const { stdout } = await run(process.execPath, [join(workspace, 'scripts', 'run.mjs'), 'dev', '--port', '5217'], { cwd: workspace, env })
  assert.deepEqual(JSON.parse(stdout), { cwd: host, data: join(workspace, '.mas-data'), argv: ['--port', '5217'] })
  await assert.rejects(run(process.execPath, [launcher('create-workspace.mjs'), workspace, '--host', host]), /目标已存在/u)
})
