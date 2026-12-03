import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context } from 'cordis'
import { Inject } from 'cordis'
import { builtinPackageName, builtinPackageNames, builtinSources, defaultPluginIds } from './builtin-sources.ts'
import type { Feature, FeatureRuntime } from './features.ts'
import { describeRelease, releaseCollection, selectedRelease, type PackageRelease, type ReleaseSelection } from './plugin-releases.ts'
import type { createHmrFeature } from './plugin-hmr.ts'
import type { UiRegistry } from './ui.ts'
import { isSchema, prepareConfigSchema } from './schema.ts'

type Factory = (runtime: FeatureRuntime, id: string) => Feature
const runtimes = new Map<string, FeatureRuntime>()

export function getFeatureRuntime(key: string): FeatureRuntime {
  const runtime = runtimes.get(key)
  if (!runtime) throw new Error('The built-in plugin host has already closed')
  return runtime
}

export function prepareBuiltinConfig(component: Feature['component']) {
  if (isSchema(component.Config)) prepareConfigSchema(component.Config)
  return component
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

export function createBuiltinLoader(runtime: FeatureRuntime, options: { hot: boolean; preferSource: boolean }, warn: (message: string) => void) {
  const key = options.hot ? randomUUID() : undefined
  if (key) runtimes.set(key, runtime)
  const compiled = import.meta.url.endsWith('.js')
  const usingSource = !compiled && options.preferSource
  const vendorRoot = fileURLToPath(new URL('../packages/', import.meta.url))
  const require = createRequire(import.meta.url)
  const compatibilityBundle = compiled && (require('../package.json') as { compatibilityPlugins?: boolean }).compatibilityPlugins === true
  const selected = new Map<string, PackageRelease>()
  const previous = new Map<string, PackageRelease>()
  const bundled = new Map<string, PackageRelease>()
  const ids = [...Object.keys(builtinSources), 'hmr']
  for (const id of ids) {
    if (compiled) {
      const staged = join(vendorRoot, id)
      let root = existsSync(staged) ? staged : undefined
      if (!root) {
        const names = defaultPluginIds.has(id) || compatibilityBundle ? builtinPackageNames(id)
          : id === 'desktop' && runtime.desktopHost ? [builtinPackageName(id)] : []
        for (const name of names) {
          try { root = dirname(dirname(require.resolve(name))); break }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error }
        }
      }
      if (root) try { bundled.set(id, describeRelease(root, id)) }
      catch (error) {
        warn(`随包插件 ${id} 不可用。${(error as Error).message}`)
      }
    }
    if (usingSource || process.env.MAS_IGNORE_PLUGIN_RELEASES === '1') continue
    const requested = runtime.database.get<ReleaseSelection>(releaseCollection, id)
    if (!requested) continue
    if (requested.previous) {
      try { previous.set(id, selectedRelease(runtime.dataDir, { id, ...requested.previous })) }
      catch (error) { warn(`插件 ${id} 的上一版本不可用。${(error as Error).message}`) }
    }
    try { selected.set(id, selectedRelease(runtime.dataDir, requested)) }
    catch (error) { warn(`插件 ${id}@${requested.version} 无法加载。${(error as Error).message}`) }
  }
  const entries = new Map((compiled ? [] : Object.entries(builtinSources)).map(([id, path]) => {
    const entry = pathToFileURL(realpathSync.native(fileURLToPath(new URL(path, import.meta.url)))).href
    if (!key) return [id, entry]
    // Cordis discovers a reloadable component through its module export. The
    // wrapper gives each app's component a stable entry into that module graph.
    const source = `import createFeature from ${JSON.stringify(entry)};
      import { getFeatureRuntime, prepareBuiltinConfig } from ${JSON.stringify(import.meta.url)};
      export const feature = createFeature(getFeatureRuntime(${JSON.stringify(key)}), ${JSON.stringify(id)});
      export default prepareBuiltinConfig(feature.component);`
    return [id, `data:text/javascript,${encodeURIComponent(source)}`]
  }))
  function active(id: string) { return selected.get(id) ?? previous.get(id) ?? bundled.get(id) }
  function withStorageSupport(feature: Feature) {
    const { id, component } = feature
    const dependencies = Inject.resolve(component.inject)
    if (id === 'storage') {
      const provided = Array.isArray(component.provide) ? component.provide : [component.provide]
      return provided.includes('mas.storage-core') && provided.includes('mas.database')
    }
    if (id === 'execution') return Object.hasOwn(dependencies, 'mas.database')
    return runtime.storageStatus.backend === 'sqlite' || !Object.hasOwn(dependencies, 'mas.store')
  }

  function rejectStaged(id: string) {
    if (!selected.has(id) && !previous.has(id)) return false
    const reject = selected.has(id) ? selected : previous
    const failed = reject.get(id)!
    reject.delete(id)
    warn(`插件 ${id}@${failed.version} 加载失败，正在尝试上一版本。`)
    return true
  }
  if (compiled) for (const id of defaultPluginIds) if (!active(id)) throw new Error(`缺少默认插件 ${builtinPackageName(id)}`)
  async function importFactory(release: PackageRelease) {
    const module = await import(pathToFileURL(release.entry).href)
    const factory = release.id === 'hmr' ? module.createHmrFeature : module.default
    if (typeof factory !== 'function') throw new Error('插件包未导出组件工厂')
    return factory
  }

  async function loadRelease(id: string) {
    const release = active(id)
    if (!release) return undefined
    try {
      return { release, factory: await importFactory(release) }
    } catch (error) {
      if (!rejectStaged(id)) {
        if (defaultPluginIds.has(id)) throw error
        warn(`插件 ${id}@${release.version} 导入失败。${(error as Error).message}`)
        return undefined
      }
      return await loadRelease(id)
    }
  }
  const sourceVersion = (id: string): string | undefined => {
    try { return JSON.parse(readFileSync(join(vendorRoot, 'plugins', id, 'package.json'), 'utf8')).version }
    catch { return undefined }
  }
  return {
    usingSource,
    ids: Object.keys(builtinSources).filter(id => !compiled || active(id)),
    bundledByDefault(id: string) { return !compiled || bundled.has(id) },
    optionalBundled: () => [...bundled.values()].filter(release => !defaultPluginIds.has(release.id) && release.id !== 'desktop'),
    rejectStaged,
    version(id: string) { return active(id)?.version ?? sourceVersion(id) },
    release(id: string) { return active(id) },
    bundledVersion(id: string) { return bundled.get(id)?.version ?? sourceVersion(id) },
    webRoot: () => {
      const release = active('webui')
      return release ? join(release.root, 'dist', 'web') : undefined
    },
    async hmrFeature(fallback: typeof createHmrFeature, ...args: Parameters<typeof createHmrFeature>) {
      for (;;) {
        try { return ((await loadRelease('hmr'))?.factory ?? fallback)(...args) }
        catch (error) {
          if (rejectStaged('hmr')) continue
          warn(`已使用宿主热重载组件。${(error as Error).message}`)
          return fallback(...args)
        }
      }
    },
    async load(id: string): Promise<Feature | undefined> {
      const loaded = await loadRelease(id)
      if (loaded) {
        try {
          const feature = (loaded.factory as Factory)(runtime, id)
          if (defaultPluginIds.has(id) && !withStorageSupport(feature)) {
            throw new Error('此版本不支持当前运行时的存储接口')
          }
          return clientFeature(feature, loaded.release)
        }
        catch (error) {
          if (rejectStaged(id)) return this.load(id)
          if (defaultPluginIds.has(id)) throw error
          warn(`插件 ${id} 的组件声明不可用。${(error as Error).message}`)
          return undefined
        }
      }
      const entry = entries.get(id)
      if (!entry && !defaultPluginIds.has(id)) return undefined
      if (!entry) throw new Error(`未知内置插件: ${id}`)
      const module = await import(entry)
      return key ? module.feature : (module.default as Factory)(runtime, id)
    },
    async inspectRelease(release: PackageRelease): Promise<Feature> {
      const factory = await importFactory(release) as Factory
      const feature = factory(runtime, release.id)
      if (feature?.id !== release.id || !feature.component) throw new Error('插件包的组件声明与登记 ID 不匹配')
      return feature
    },
    dispose() { if (key) runtimes.delete(key) },
  }
}
