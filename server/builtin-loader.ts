import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context } from 'cordis'
import { builtinPackageName, builtinSources } from './builtin-sources.ts'
import type { Feature, FeatureRuntime } from './features.ts'
import { describeRelease, releaseCollection, selectedRelease, type PackageRelease, type ReleaseSelection } from './plugin-releases.ts'
import type { createHmrFeature } from './plugin-hmr.ts'
import type { UiRegistry } from './ui.ts'

type Factory = (runtime: FeatureRuntime, id: string) => Feature
const runtimes = new Map<string, FeatureRuntime>()

export function getFeatureRuntime(key: string): FeatureRuntime {
  const runtime = runtimes.get(key)
  if (!runtime) throw new Error('The built-in plugin host has already closed')
  return runtime
}

function clientFeature(feature: Feature, packaged: PackageRelease): Feature {
  const component = feature.component
  if (!packaged.views.length) return feature
  if (typeof component !== 'object') throw new Error(`Client feature ${packaged.name} must export a Cordis object component`)
  return { ...feature, component: { ...component, async apply(ctx: Context, config: unknown) {
    await component.apply(ctx, config)
    await ctx.inject(['mas.ui'], scope => {
      const ui = scope.get('mas.ui') as UiRegistry
      for (const view of packaged.views) ui.client(scope, `builtin:${view}`, { root: join(packaged.root, 'dist', 'client'), entry: 'index.js' })
    })
  } } }
}

export function createBuiltinLoader(runtime: FeatureRuntime, hot: boolean, warn: (message: string) => void) {
  const key = hot ? randomUUID() : undefined
  if (key) runtimes.set(key, runtime)
  const compiled = import.meta.url.endsWith('.js')
  const vendorRoot = fileURLToPath(new URL('../packages/', import.meta.url))
  const require = createRequire(import.meta.url)
  const selected = new Map<string, PackageRelease>()
  const bundled = new Map<string, PackageRelease>()
  const ids = [...Object.keys(builtinSources), 'hmr']
  for (const id of ids) {
    if (compiled) {
      const staged = join(vendorRoot, id)
      bundled.set(id, describeRelease(existsSync(staged) ? staged : dirname(dirname(require.resolve(builtinPackageName(id)))), id))
    }
    if (process.env.MAS_IGNORE_PLUGIN_RELEASES === '1') continue
    const requested = runtime.database.get<ReleaseSelection>(releaseCollection, id)
    if (!requested) continue
    try { selected.set(id, selectedRelease(runtime.dataDir, requested)) }
    catch (error) { warn(`插件 ${id}@${requested.version} 无法加载，使用随发行版提供的版本。${(error as Error).message}`) }
  }
  const entries = new Map(Object.entries(builtinSources).filter(([id]) => !bundled.has(id)).map(([id, path]) => {
    const entry = pathToFileURL(realpathSync.native(fileURLToPath(new URL(path, import.meta.url)))).href
    if (!key) return [id, entry]
    // Cordis discovers a reloadable component through its module export. The
    // wrapper gives each app's component a stable entry into that module graph.
    const source = `import createFeature from ${JSON.stringify(entry)};
      import { getFeatureRuntime } from ${JSON.stringify(import.meta.url)};
      export const feature = createFeature(getFeatureRuntime(${JSON.stringify(key)}), ${JSON.stringify(id)});
      export default feature.component;`
    return [id, `data:text/javascript,${encodeURIComponent(source)}`]
  }))
  function active(id: string) { return selected.get(id) ?? bundled.get(id) }
  async function loadRelease(id: string) {
    const release = active(id)
    if (!release) return undefined
    try {
      const module = await import(pathToFileURL(release.entry).href)
      const factory = id === 'hmr' ? module.createHmrFeature : module.default
      if (typeof factory !== 'function') throw new Error('插件包未导出组件工厂')
      return { release, factory }
    } catch (error) {
      if (!selected.delete(id)) throw error
      warn(`插件 ${id}@${release.version} 导入失败，正在加载随发行版提供的版本。`)
      return await loadRelease(id)
    }
  }
  const sourceVersion = (id: string): string | undefined => {
    try { return JSON.parse(readFileSync(join(vendorRoot, 'plugins', id, 'package.json'), 'utf8')).version }
    catch { return undefined }
  }
  return {
    ids: Object.keys(builtinSources),
    version(id: string) { return active(id)?.version ?? sourceVersion(id) },
    bundledVersion(id: string) { return bundled.get(id)?.version ?? sourceVersion(id) },
    webRoot: () => {
      const release = active('webui')
      return release ? join(release.root, 'dist', 'web') : undefined
    },
    async hmrFactory(fallback: typeof createHmrFeature): Promise<typeof createHmrFeature> {
      return (await loadRelease('hmr'))?.factory ?? fallback
    },
    async load(id: string): Promise<Feature> {
      const loaded = await loadRelease(id)
      if (loaded) return clientFeature((loaded.factory as Factory)(runtime, id), loaded.release)
      const entry = entries.get(id)
      if (!entry) throw new Error(`未知内置插件: ${id}`)
      const module = await import(entry)
      return key ? module.feature : (module.default as Factory)(runtime, id)
    },
    dispose() { if (key) runtimes.delete(key) },
  }
}
