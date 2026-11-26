import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { Header, type HeaderData } from 'tar'
import { installMarketPlugin, searchMarket } from './market.ts'

const name = '@fixture/cordis-mas-demo'
const version = '1.2.3'
const tarball = 'https://registry.npmjs.org/@fixture/cordis-mas-demo/-/cordis-mas-demo-1.2.3.tgz'
const manifest = { name, version, keywords: ['cordis-mas-plugin'], type: 'module', main: './plugin.mjs', scripts: { postinstall: 'exit 9' } }
const plugin = 'throw new Error("the market must not execute this code")\n'

function archive(extras: { path: string; content?: string; type?: HeaderData['type']; linkpath?: string }[] = []) {
  const records = [
    { path: 'package/package.json', content: JSON.stringify(manifest) }, { path: 'package/plugin.mjs', content: plugin }, ...extras,
  ]
  return gzipSync(Buffer.concat([...records.flatMap(({ path, content = '', type = 'File', linkpath }) => {
    const data = Buffer.from(content)
    const header = Buffer.alloc(512)
    new Header({ path, type, linkpath, mode: 0o7777, size: data.length }).encode(header)
    return [header, data, Buffer.alloc((512 - data.length % 512) % 512)]
  }), Buffer.alloc(1024)]))
}

function registry(body: Buffer, dist: Record<string, unknown> = {}): typeof fetch {
  const integrity = 'sha512-' + createHash('sha512').update(body).digest('base64')
  return async (input, options) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://registry.npmjs.org')
    assert.equal(options?.redirect, 'error')
    if (url.href === tarball) return new Response(new Uint8Array(body))
    assert.equal(decodeURIComponent(url.pathname), `/${name}/${version}`)
    return Response.json({ ...manifest, dist: { tarball, integrity, ...dist } })
  }
}

test('searches only the public npm registry and filters by the marketplace keyword', async () => {
  const result = await searchMarket('demo', async (input, options) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://registry.npmjs.org')
    assert.equal(url.pathname, '/-/v1/search')
    assert.equal(url.searchParams.get('text'), 'keywords:cordis-mas-plugin demo')
    assert.equal(options?.redirect, 'error')
    return Response.json({ objects: [{ package: manifest }, { package: { ...manifest, keywords: [] } }] })
  })
  assert.deepEqual(result.map(item => [item.name, item.version]), [[name, version]])
})

test('stages a verified archive and registers only its compatible entry point', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-market-'))
  try {
    const received: [string, string][] = []
    const register = async (label: string, entry: string) => { received.push([label, entry]) }
    const request = registry(archive())
    const first = await installMarketPlugin(root, name, version, register, request)
    assert.match(first.source, /^market\/[0-9a-f]+\/plugin\.mjs$/)
    assert.equal(await readFile(join(root, 'plugins', first.source), 'utf8'), plugin)
    const second = await installMarketPlugin(root, name, version, register, request)
    assert.equal(second.source, first.source)
    assert.deepEqual(received, [[`${name}@${version}`, first.source], [`${name}@${version}`, first.source]])
    assert.deepEqual(await readdir(join(root, 'plugins', 'market')), [first.source.split('/')[1]])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('rejects mutable versions, foreign downloads, invalid integrity and unsafe archive entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-market-unsafe-'))
  const register = async () => assert.fail('An invalid archive must never be registered')
  try {
    const body = archive()
    await assert.rejects(installMarketPlugin(root, name, '^1.2.3', register, async () => assert.fail('Rejected before fetching')), /版本/)
    await assert.rejects(installMarketPlugin(root, name, version, register, registry(body, { tarball: 'https://example.invalid/p.tgz' })), /地址/)
    await assert.rejects(installMarketPlugin(root, name, version, register, registry(body, { integrity: 'sha512-' + Buffer.alloc(64).toString('base64') })), /完整性/)
    for (const candidate of [
      { path: 'package/../escaped.mjs' }, { path: 'package/CON.txt' }, { path: 'package/plugin.MJS' },
      { path: 'package/link', type: 'SymbolicLink' as const, linkpath: '../outside' },
    ]) {
      await assert.rejects(installMarketPlugin(root, name, version, register, registry(archive([candidate]))), /归档/)
    }
    assert.deepEqual(await readdir(root), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
