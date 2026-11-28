import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { create } from 'tar'
import { builtinSources } from '../server/builtin-sources.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = join(root, 'release', 'npm')
const readManifest = async path => JSON.parse(await readFile(join(path, 'package.json'), 'utf8'))
const manifest = []

async function pack(path, pkg) {
  const filename = `${pkg.name.slice(1).replaceAll('/', '-')}-${pkg.version}.tgz`
  const file = join(output, filename)
  await create({ cwd: path, file, gzip: true, prefix: 'package', portable: true, mtime: new Date(0) }, ['package.json', 'dist'])
  const contents = await readFile(file)
  manifest.push({ name: pkg.name, version: pkg.version, file: filename, bytes: contents.byteLength,
    integrity: `sha512-${createHash('sha512').update(contents).digest('base64')}` })
}

await mkdir(output, { recursive: true })
const versions = new Map()
for (const id of [...Object.keys(builtinSources), 'hmr']) {
  const path = join(root, 'packages', 'plugins', id)
  const pkg = await readManifest(path)
  await pack(path, pkg)
  versions.set(pkg.name, pkg.version)
}

const runtimeRoot = join(root, 'packages', 'runtime')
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
