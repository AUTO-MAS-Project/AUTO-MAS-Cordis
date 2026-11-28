import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { builtinSources } from '../server/builtin-sources.ts'
import { npmPackageArchive } from './npm-package-archive.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = join(root, 'release', 'npm')
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const readManifest = path => readJson(join(path, 'package.json'))
const manifest = []
const mismatches = []
const runtimeRoot = join(root, 'packages', 'runtime')
const setupLock = new Map((await readJson(join(runtimeRoot, 'dist', 'setup-lock.json'))).map(plugin => [plugin.id, plugin]))

async function pack(path, pkg, expected) {
  const filename = `${pkg.name.slice(1).replaceAll('/', '-')}-${pkg.version}.tgz`
  const file = join(output, filename)
  const { archive, integrity, bytes } = await npmPackageArchive(path)
  if (expected && (expected.name !== pkg.name || expected.version !== pkg.version || expected.integrity !== integrity)) {
    mismatches.push(`${pkg.name}@${pkg.version}`)
    return
  }
  await writeFile(file, archive)
  manifest.push({ name: pkg.name, version: pkg.version, file: filename, bytes, integrity })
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
const stage = join(root, 'dist', 'npm-runtime')
await mkdir(stage, { recursive: true })
await writeFile(join(stage, 'package.json'), `${JSON.stringify(runtime, null, 2)}\n`)
await cp(join(runtimeRoot, 'dist'), join(stage, 'dist'), { recursive: true })
await pack(stage, runtime)
await writeFile(join(output, 'index.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Packed ${manifest.length} npm release archives in ${output}`)
