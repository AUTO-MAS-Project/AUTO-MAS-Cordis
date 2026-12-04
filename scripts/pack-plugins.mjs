import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { builtinSources } from '../server/builtin-sources.ts'
import { npmPackageArchive } from './npm-package-archive.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = join(root, 'release', 'npm')
const { values } = parseArgs({ options: { 'published-archives': { type: 'string' } } })
const publishedArchives = values['published-archives']
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const readManifest = path => readJson(join(path, 'package.json'))
const manifest = []
const mismatches = []
const runtimeRoot = join(root, 'packages', 'runtime')
const setupLock = new Map((await readJson(join(runtimeRoot, 'dist', 'setup-lock.json'))).map(plugin => [plugin.id, plugin]))

async function pack(path, pkg, expected) {
  const filename = `${pkg.name.slice(1).replaceAll('/', '-')}-${pkg.version}.tgz`
  const file = join(output, filename)
  let { archive, integrity } = await npmPackageArchive(path)
  if (expected && expected.name === pkg.name && expected.version === pkg.version && expected.integrity !== integrity && publishedArchives) {
    const published = await readFile(join(publishedArchives, filename)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (published) {
      const digest = `sha512-${createHash('sha512').update(published).digest('base64')}`
      if (digest !== expected.integrity) throw new Error(`Published archive digest disagrees with the release lock: ${filename}`)
      archive = published
      integrity = digest
    }
  }
  if (expected && (expected.name !== pkg.name || expected.version !== pkg.version || expected.integrity !== integrity)) {
    mismatches.push(`${pkg.name}@${pkg.version}`)
    return
  }
  await writeFile(file, archive)
  manifest.push({ name: pkg.name, version: pkg.version, file: filename, bytes: archive.length, integrity })
}

await mkdir(output, { recursive: true })
const versions = new Map()
for (const id of [...Object.keys(builtinSources), 'hmr']) {
  const path = join(root, 'packages', 'plugins', id)
  const pkg = await readManifest(path)
  const expected = setupLock.get(id)
  if (!expected) throw new Error(`Setup lock is missing ${id}; rebuild the packages`)
  await pack(path, pkg, expected)
  versions.set(pkg.name, pkg.version)
}
if (mismatches.length) throw new Error(`Archive contents differ from the release lock. Bump changed published versions and rebuild:\n${mismatches.join('\n')}`)

const runtime = await readManifest(runtimeRoot)
if (process.env.MAS_COMPAT_PLUGIN_BUNDLE === '1') {
  for (const name of versions.keys()) runtime.dependencies[name] ??= 'workspace:*'
}
for (const [name, version] of Object.entries(runtime.dependencies)) {
  if (!version.startsWith('workspace:')) continue
  if (!versions.has(name)) throw new Error(`Runtime references an unbuilt workspace: ${name}`)
  runtime.dependencies[name] = versions.get(name)
}
const tempRoot = await realpath(tmpdir())
const stage = await realpath(await mkdtemp(join(tempRoot, 'masc-npm-runtime-')))
if (dirname(stage) !== tempRoot) throw new Error(`Unexpected runtime staging directory: ${stage}`)
try {
  await writeFile(join(stage, 'package.json'), `${JSON.stringify(runtime, null, 2)}\n`)
  await cp(join(runtimeRoot, 'dist'), join(stage, 'dist'), { recursive: true })
  await pack(stage, runtime)
} finally {
  await rm(stage, { recursive: true, force: true })
}
await writeFile(join(output, 'index.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Packed ${manifest.length} npm release archives in ${output}`)
