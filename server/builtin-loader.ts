import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { builtinSources } from './builtin-sources.ts'
import type { Feature, FeatureRuntime } from './features.ts'

type Factory = (runtime: FeatureRuntime, id: string) => Feature
const runtimes = new Map<string, FeatureRuntime>()

export function getFeatureRuntime(key: string): FeatureRuntime {
  const runtime = runtimes.get(key)
  if (!runtime) throw new Error('The built-in plugin host has already closed')
  return runtime
}

export function createBuiltinLoader(runtime: FeatureRuntime, hot: boolean) {
  const key = hot ? randomUUID() : undefined
  if (key) runtimes.set(key, runtime)
  const entries = new Map(Object.entries(builtinSources).map(([id, path]) => {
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
  return {
    ids: entries.keys(),
    async load(id: string): Promise<Feature> {
      const entry = entries.get(id)
      if (!entry) throw new Error(`未知内置插件: ${id}`)
      const module = await import(entry)
      return key ? module.feature : (module.default as Factory)(runtime, id)
    },
    dispose() { if (key) runtimes.delete(key) },
  }
}
