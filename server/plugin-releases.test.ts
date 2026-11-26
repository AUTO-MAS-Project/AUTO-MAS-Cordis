import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { create as createTar } from 'tar'
import { createApp } from './app.ts'

type PluginDetail = {
  id: string
  name: string
  version?: string
  pendingVersion?: string
  config?: Record<string, unknown>
}

const version = '0.1.1'
const fixtureTitle = '本地归档首页'

async function fixture(t: TestContext) {
  const temp = await realpath(tmpdir())
  const dataDir = await mkdtemp(join(temp, 'masc-release-test-'))
  let app: Awaited<ReturnType<typeof createApp>> | undefined
  let api = ''
  t.after(async () => {
    try { await app?.close() } finally {
      const path = await realpath(dataDir)
      assert.equal(dirname(path), temp)
      assert.match(basename(path), /^masc-release-test-/u)
      await rm(path, { recursive: true, force: true })
    }
  })

  async function restart(ignore = false) {
    await app?.close()
    app = undefined
    const previous = process.env.MAS_IGNORE_PLUGIN_RELEASES
    if (ignore) process.env.MAS_IGNORE_PLUGIN_RELEASES = '1'
    else delete process.env.MAS_IGNORE_PLUGIN_RELEASES
    try { app = await createApp({ dataDir }) }
    finally {
      if (previous === undefined) delete process.env.MAS_IGNORE_PLUGIN_RELEASES
      else process.env.MAS_IGNORE_PLUGIN_RELEASES = previous
    }
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const address = app.server.address()
    assert(address && typeof address === 'object')
    api = `http://127.0.0.1:${address.port}/api/ui/v1`
  }

  async function request<T>(kind: 'query' | 'actions', id: string, input: unknown = {}, status = 200) {
    const response = await fetch(`${api}/${kind}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, input }),
    })
    const result = await response.json() as { data?: T; error?: string }
    assert.equal(response.status, status, JSON.stringify(result))
    return result
  }

  async function archive(overrides: { name?: string; abi?: number } = {}) {
    const folder = await mkdtemp(join(dataDir, 'archive-'))
    const pkg = join(folder, 'package')
    await mkdir(join(pkg, 'dist'), { recursive: true })
    await writeFile(join(pkg, 'package.json'), JSON.stringify({
      name: overrides.name ?? '@auto-masc/home', version, type: 'module', main: './dist/index.js',
      keywords: ['cordis-mas-plugin'], autoMasc: { id: 'home', abi: overrides.abi ?? 1 },
    }))
    await writeFile(join(pkg, 'dist', 'index.js'), `
      import Schema from 'schemastery';
      const Config = Schema.object({ title: Schema.string().default(${JSON.stringify(fixtureTitle)}) });
      export default function createFeature() {
        return { id: 'home', name: ${JSON.stringify(fixtureTitle)}, description: 'Fixture home package',
          component: { Config, inject: ['mas.ui'], apply(ctx, config) {
            ctx.get('mas.ui').scope(ctx, { id: 'dashboard', title: config.title, path: '/', components: [] });
          } } };
      }
    `)
    const path = join(folder, 'fixture.tgz')
    await createTar({ cwd: folder, file: path, gzip: true, portable: true }, ['package'])
    return (await readFile(path)).toString('base64')
  }

  await restart()
  return {
    restart, archive, request,
    async detail(id = 'home') { return (await request<PluginDetail>('query', 'plugins.detail', { id })).data! },
    async homeTitle() {
      const response = await fetch(`${api}/page?path=/`)
      assert.equal(response.status, 200)
      return ((await response.json()) as { page: { title: string } }).page.title
    },
  }
}

test('a staged home package becomes active only on restart and can roll back with data intact', async t => {
  const host = await fixture(t)
  const bundled = await host.detail()
  const bundledTitle = await host.homeTitle()
  assert(bundled.version)
  assert.notEqual(bundled.version, version)
  const script = (await host.request<{ id: string }>('actions', 'scripts.create', {
    name: '版本切换后应保留', command: process.execPath,
  })).data!
  const archive = await host.archive()
  const stage = () => host.request<{ version: string; restartRequired: boolean }>('actions', 'plugins.release-use', {
    id: 'home', version, archive, confirmed: true,
  })
  const staged = (await stage()).data!
  assert.equal(staged.version, version)
  assert.equal(staged.restartRequired, true)
  assert.equal((await host.detail()).version, bundled.version)
  assert.equal((await host.detail()).pendingVersion, version)
  assert.equal(await host.homeTitle(), bundledTitle)

  await host.restart(true)
  assert.equal((await host.detail()).version, bundled.version)
  assert.equal((await host.detail()).pendingVersion, version)
  assert.equal(await host.homeTitle(), bundledTitle)
  await host.restart()
  assert.equal((await host.detail()).version, version)
  assert.equal((await host.detail()).pendingVersion, undefined)
  assert.equal(await host.homeTitle(), fixtureTitle)

  const savedTitle = '保留的插件设置'
  await host.request('actions', 'plugins.save', { id: 'home', config: { title: savedTitle } })
  assert.equal(await host.homeTitle(), savedTitle)
  const reset = await host.request('actions', 'plugins.release-reset', { id: 'home' })
  assert.deepEqual(reset.data, { id: 'home', version: bundled.version, restartRequired: true })
  assert.equal((await host.detail()).version, version)
  assert.equal((await host.detail()).pendingVersion, bundled.version)
  assert.equal(await host.homeTitle(), savedTitle)

  await host.restart()
  assert.equal((await host.detail()).version, bundled.version)
  assert.equal((await host.detail()).pendingVersion, undefined)
  assert.equal(await host.homeTitle(), bundledTitle)
  const scripts = (await host.request<{ id: string }[]>('query', 'scripts.list')).data!
  assert.deepEqual(scripts.map(item => item.id), [script.id])

  await stage()
  await host.restart()
  assert.equal((await host.detail()).version, version)
  assert.equal((await host.detail()).config?.title, savedTitle)
  assert.equal(await host.homeTitle(), savedTitle)
})

test('the release API rejects an unconfirmed or incompatible built-in archive', async t => {
  const host = await fixture(t)
  const bundled = await host.detail()
  const baselineTitle = await host.homeTitle()
  const stage = async (archive: string, confirmed: boolean) => (await host.request('actions', 'plugins.release-use', {
    id: 'home', version, archive, confirmed,
  }, 400)).error!
  assert.match(await stage(await host.archive(), false), /确认/u)
  assert.match(await stage(await host.archive({ name: '@auto-masc/plans' }), true), /名称/u)
  assert.match(await stage(await host.archive({ abi: 2 }), true), /ABI/u)
  await host.restart()
  assert.equal((await host.detail()).version, bundled.version)
  assert.equal((await host.detail()).pendingVersion, undefined)
  assert.equal(await host.homeTitle(), baselineTitle)
})
