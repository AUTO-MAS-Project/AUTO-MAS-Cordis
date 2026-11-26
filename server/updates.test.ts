import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fetchRelease, stageAsset } from './updates.ts'

test('update check chooses this platform and staging verifies the published digest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-updates-'))
  try {
    const content = 'release contents'
    const sha256 = createHash('sha256').update(content).digest('hex')
    const url = 'https://releases.example/test.exe'
    const asset = { platform: 'win32', arch: 'x64', name: 'test.exe', url, sha256, size: content.length }
    const stub = async (address: string | URL | Request) => new Response(String(address) === url ? content : JSON.stringify({ version: '1.0.0', assets: [asset] }))
    assert.equal((await fetchRelease('https://releases.example/latest.json', '0.1.0', 'win32', 'x64', stub)).asset?.name, asset.name)
    assert.equal((await fetchRelease('https://releases.example/latest.json', '1.0.0', 'win32', 'x64', stub)).available, false)
    assert.equal((await fetchRelease('https://releases.example/latest.json', '0.1.0', 'linux', 'arm64', stub)).asset, null)
    await assert.rejects(stageAsset(root, { ...asset, sha256: '0'.repeat(64) }, stub), /SHA-256/)
    const file = await stageAsset(root, asset, stub)
    assert.equal(await readFile(file, 'utf8'), content)
    await assert.rejects(stageAsset(root, { ...asset, name: '../update.exe' }, stub), /文件名/)
  } finally { await rm(root, { recursive: true, force: true }) }
})
