import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isPluginModuleEntry } from './plugin-hmr.ts'

const sourcePrefix = 'workspace:'
export type PluginLoadKind = 'installed' | 'workspace' | 'development'

export function workspaceSource(folder: string) {
  return sourcePrefix + folder
}

export function workspaceFolder(source: string) {
  if (source.startsWith(sourcePrefix)) return source.slice(sourcePrefix.length)
}

export function workspacePluginId(root: string, folder: string) {
  const fingerprint = createHash('sha256').update(root).digest('hex')
  return `local:workspace:${fingerprint}/${folder}`
}

export function pathInWorkspace(root: string, path: string) {
  const tail = relative(root, path)
  if (tail && tail !== '..' && !tail.startsWith(`..${sep}`) && !isAbsolute(tail)) return tail
}

function rootExport(value: unknown, depth = 0): string | undefined {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth >= 8) return
  const exports = value as Record<string, unknown>
  if (Object.hasOwn(exports, '.')) return rootExport(exports['.'], depth + 1)
  for (const [condition, target] of Object.entries(exports)) {
    if (condition !== 'mas-development' && condition !== 'node' && condition !== 'import' && condition !== 'default') continue
    const entry = rootExport(target, depth + 1)
    if (entry) return entry
  }
}

export async function readWorkspacePlugin(root: string, folder: string) {
  if (!folder || folder.startsWith('.') || folder.endsWith('.') || folder !== folder.trim() || /[<>:"/\\|?*\x00-\x1f]/u.test(folder)) return
  try {
    const path = join(root, folder)
    if (!(await lstat(path)).isDirectory()) return
    const directory = await realpath(path)
    const canonicalFolder = pathInWorkspace(root, directory)
    if (!canonicalFolder || canonicalFolder.includes(sep)) return
    const manifestPath = join(directory, 'package.json')
    const manifestInfo = await lstat(manifestPath)
    if (!manifestInfo.isFile() || manifestInfo.size > 512 * 1024) return
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown> | null
    if (typeof manifest?.name !== 'string' || !manifest.name.trim()) return
    const declaredEntry = rootExport(manifest.exports) ?? (typeof manifest.main === 'string' ? manifest.main : undefined)
    const entrypoints = declaredEntry === undefined ? ['index.ts', 'index.mts', 'index.js', 'index.mjs'] : [declaredEntry]
    for (const entrypoint of entrypoints) {
      if (isAbsolute(entrypoint) || /^[a-z]:/iu.test(entrypoint)) continue
      const entry = await realpath(resolve(directory, entrypoint)).catch(() => undefined)
      if (!entry || !pathInWorkspace(directory, entry) || !isPluginModuleEntry(entry) || !(await stat(entry)).isFile()) continue
      return { folder: canonicalFolder, name: manifest.name, directory, entry }
    }
  } catch {
    return
  }
}

export async function listWorkspacePlugins(root: string) {
  const folders = await readdir(root, { withFileTypes: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  const plugins = await Promise.all(folders.filter(entry => entry.isDirectory()).map(entry => readWorkspacePlugin(root, entry.name)))
  return plugins.filter(plugin => plugin !== undefined).sort((a, b) => a.folder.localeCompare(b.folder))
}
