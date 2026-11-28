import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseDocument } from 'yaml'
import { npmPackageArchive } from './npm-package-archive.mjs'
import published from './published-plugin-integrity.json' with { type: 'json' }

// These exact versions were published with the 0.5.0 runtime. Keep the digest
// from npm even if a local build produces different bytes for a published name.
export async function writeSetupRelease(root, plugins, destinations) {
  const immutable = new Map(published.map(plugin => [`${plugin.name}@${plugin.version}`, plugin.integrity]))
  const lock = await Promise.all(plugins.map(async ({ id, name, version, directory }) => ({
    id, name, version, integrity: immutable.get(`${name}@${version}`) ?? (await npmPackageArchive(directory)).integrity,
  })))
  const byName = new Map(lock.map(plugin => [plugin.name, plugin]))
  const document = parseDocument(await readFile(join(root, 'auto-mas.yml'), 'utf8'), { uniqueKeys: true })
  if (document.errors.length) throw new Error(`Invalid setup profile: ${document.errors[0].message}`)
  const { format, plugins: requested } = document.toJS({ maxAliasCount: 0 }) ?? {}
  if (format !== 1 || !Array.isArray(requested) || !requested.length) throw new Error('Invalid default setup profile')
  const included = new Set()
  for (const [index, entry] of requested.entries()) {
    const plugin = byName.get(entry?.name)
    if (!plugin || included.has(plugin.id)) throw new Error(`Unknown or duplicate setup profile plugin: ${entry?.name}`)
    included.add(plugin.id)
    document.setIn(['plugins', index, 'version'], plugin.version)
    document.setIn(['plugins', index, 'integrity'], plugin.integrity)
  }
  const yaml = document.toString()
  const integrity = `${JSON.stringify(lock, null, 2)}\n`
  for (const destination of destinations) {
    await writeFile(join(destination, 'auto-mas.yml'), yaml)
    await writeFile(join(destination, 'setup-lock.json'), integrity)
  }
}
