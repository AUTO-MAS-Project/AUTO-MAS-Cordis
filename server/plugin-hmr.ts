import { realpathSync, watch } from 'node:fs'
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type Hmr from '@cordisjs/hmr'
import type { Component, Fiber, Logger } from 'cordis'
import type { Feature } from './features.ts'
import { hmrLogMessages } from './lifecycle-logs.ts'
import { isSchema, prepareConfigSchema } from './schema.ts'

export function externalComponent(exports: Record<string, unknown>) {
  const component = (exports.default ?? exports) as Component & { schema?: unknown }
  const schema = component.Config ?? exports.Config ?? exports.schema ?? component.schema
  if (!isSchema(schema)) return { component }
  prepareConfigSchema(schema)
  if (!component.Config && typeof component === 'object') return { component: { ...component, Config: schema }, schema }
  if (!component.Config && typeof component === 'function') {
    Object.defineProperty(component, 'Config', { value: schema, configurable: true })
  }
  return { component, schema }
}

export function reloadablePluginUrl(url: string): string {
  // Cordis matches registered components by their exported object identity.
  // The wrapper owns that identity when a plugin exports Config separately.
  const source = `import * as entry from ${JSON.stringify(url)};
    import { externalComponent } from ${JSON.stringify(import.meta.url)};
    const entrypoint = externalComponent(entry);
    export default entrypoint.component;
    export const Config = entrypoint.schema;`
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const moduleExtensions = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'])
const generatedDirectories = new Set(['node_modules', 'dist', 'build', 'coverage', 'release', 'test-results', 'playwright-report'])

export function isPluginModuleEntry(path: string): boolean {
  return moduleExtensions.has(extname(path).toLowerCase()) && !/\.d\.[cm]?ts$/iu.test(path)
}

export function isDevelopmentModule(path: string): boolean {
  return !path.split(/[/\\]/u).some(part => part.startsWith('.')) &&
    (isPluginModuleEntry(path) || extname(path).toLowerCase() === '.json')
}

export function isBuiltinDevelopmentModule(path: string): boolean {
  return isDevelopmentModule(path) && !path.split(/[/\\]/u).slice(0, -1).some(part => generatedDirectories.has(part.toLowerCase()))
}

function isWorkspaceDevelopmentModule(path: string): boolean {
  return isDevelopmentModule(path) && !path.split(/[/\\]/u).some(part => part.toLowerCase() === 'node_modules')
}

function inside(root: string, path: string): boolean {
  const tail = relative(root, path)
  return tail !== '..' && !tail.startsWith(`..${sep}`) && !isAbsolute(tail)
}

type WatchRoot = { path: string; accepts: (relativePath: string) => boolean }
type ReloadHooks = {
  acquire: () => (() => void) | undefined
  settled: (fibers: Fiber[]) => Promise<void>
}

export function createHmrFeature(sourceRoot: string, pluginRoot: string, hooks: ReloadHooks): Feature {
  return { id: 'hmr', name: '插件热重载', description: '监听插件模块及其依赖，并在任务空闲时应用变更。', component: {
    provide: ['hmr'],
    async apply(ctx) {
      const { default: Hmr } = await import('@cordisjs/hmr')
      await ctx.use(Hmr, { base: sourceRoot, watch: { enabled: false, files: [], debounce: 150 } })
      await ctx.inject(['hmr'], scope => {
        scope.effect(() => watchPluginModules([
          { path: sourceRoot, accepts: isBuiltinDevelopmentModule }, { path: pluginRoot, accepts: isDevelopmentModule },
        ], scope.hmr, hooks, scope.logger('hmr')))
      })
    },
  } }
}

export function watchWorkspacePluginModules(root: string, hmr: Hmr, hooks: ReloadHooks, logger: Logger) {
  return watchPluginModules([{ path: root, accepts: isWorkspaceDevelopmentModule }], hmr, hooks, logger)
}

function watchPluginModules(roots: WatchRoot[], hmr: Hmr, options: ReloadHooks, logger: Logger) {
  const pending = new Set<string>()
  const retained = new Set<string>()
  const canonicalRoots = roots.map(({ path, accepts }) => ({ path: realpathSync.native(path), accepts }))
  let timer: ReturnType<typeof setTimeout> | undefined
  let reloading: Promise<void> | undefined
  let closed = false
  let notice = false

  function schedule(ms: number) {
    clearTimeout(timer)
    if (closed) return
    timer = setTimeout(flush, ms)
    timer.unref()
  }

  function flush() {
    if (closed || reloading || !pending.size) return
    const release = options.acquire()
    if (!release) {
      if (!notice) logger.info(hmrLogMessages.deferred)
      notice = true
      schedule(500)
      return
    }
    notice = false
    const files = [...new Set([...retained, ...pending])]
    pending.clear()
    retained.clear()
    reloading = (async () => {
      try {
        const result = await hmr.reconcile(() => files)
        for (const unit of result.aborted) {
          const paths = unit.urls.filter(url => url.startsWith('file:')).map(url => fileURLToPath(url))
          for (const file of files) {
            const root = basename(file) === 'package.json' ? dirname(file) : file
            if (paths.some(path => inside(root, path))) retained.add(file)
          }
        }
        if (result.aborted.length) logger.warn(hmrLogMessages.aborted)
        if (result.skipped.length) logger.warn(hmrLogMessages.skipped)
        await options.settled(result.settled)
        if (result.settled.length) logger.info(hmrLogMessages.reconciled, result.settled.length)
      } catch {
        for (const path of files) retained.add(path)
        logger.warn(hmrLogMessages.failed)
      } finally {
        release()
        reloading = undefined
        if (pending.size) schedule(150)
      }
    })()
  }

  const watchers: ReturnType<typeof watch>[] = []
  try {
    for (const { path: canonical, accepts } of canonicalRoots) {
      const watcher = watch(canonical, { recursive: true, persistent: false }, (_event, filename) => {
        if (!filename || !accepts(filename)) return
        const path = resolve(canonical, filename)
        if (!inside(canonical, path)) return
        try {
          let real: string
          try { real = realpathSync.native(path) } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
            real = resolve(realpathSync.native(dirname(path)), basename(path))
          }
          if (!inside(canonical, real) || !accepts(relative(canonical, real))) return
          pending.add(real)
          // A manifest can change how Node loads a file while leaving its URL unchanged.
          if (basename(real) === 'package.json') pending.add(dirname(real))
        } catch { return }
        schedule(150)
      })
      watcher.on('error', () => logger.warn(hmrLogMessages.watcherError))
      watchers.push(watcher)
    }
  } catch (error) {
    for (const watcher of watchers) watcher.close()
    throw error
  }
  logger.info(hmrLogMessages.watching)
  return async () => {
    closed = true
    for (const watcher of watchers) watcher.close()
    clearTimeout(timer)
    await reloading
  }
}
