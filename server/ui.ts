import { type Context } from 'cordis'
import { randomUUID } from 'node:crypto'
import { realpathSync, watch } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { describeSchema, parseConfig, type SchemaNode, type Schema } from './schema.ts'

export type Input = Record<string, unknown>
type Handler = (input: Input) => unknown | Promise<unknown>
type Registration = [Map<string, unknown>, string, unknown]
export type Field = { key: string; label: string; kind?: string; directory?: boolean; required?: boolean; ordered?: boolean; default?: unknown; source?: string; sourceBy?: string; sourceInputs?: string[]; hint?: string; visibleWhen?: { key: string; equals: string | number | boolean }; options?: { label: string; value: string }[] }
/** A toggle action receives the row ID and the requested boolean value as `{ id, value }`. */
export type TableColumn = { key: string; label: string; toggle?: string }
export type Component = {
  type: 'metrics' | 'table' | 'form' | 'logs' | 'text' | 'choices' | 'plugin-manager' | 'schema-form' | 'plugin-config'; title: string
  query?: string; action?: string; text?: string; fields?: Field[]; download?: string; downloadAvailableQuery?: string; binaryDownload?: boolean; result?: boolean
  queryInput?: Input; initial?: Input; fixed?: Input; submitLabel?: string; successHref?: string
  preview?: 'theme'
  schema?: SchemaNode; initialValue?: unknown
  items?: { label: string; href: string; description?: string; tag?: string }[]
  columns?: TableColumn[]; rowActions?: { id?: string; href?: string; label: string; result?: boolean; visibleWhen?: Field['visibleWhen'] }[]
}
export type PageTab = { id: string; label: string; href: string }
export type Page = { id: string; title: string; icon?: string; themeIcon?: string; description?: string; path?: string; nav?: boolean; parent?: string; view?: string; links?: { label: string; href: string; primary?: boolean; external?: boolean }[]; tabs?: PageTab[]; activeTab?: string; components: Component[] }

export const viewAssetPrefix = '/api/ui/v1/views/'
const typeScriptModules = new Set(['.ts', '.mts'])
const clientModules = new Set(['.js', '.mjs', ...typeScriptModules])
const assets = new Map(Object.entries({
  ...Object.fromEntries([...clientModules].map(extension => [extension, 'text/javascript; charset=utf-8'])),
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.cur': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2',
}))
const assetSegment = /^[\w-][\w.-]*$/
const viewId = /^(?:builtin:)?[\w-][\w.-]*$/u
type ClientView = { root: string; entry: string; revision: string }

export { DownloadFile } from './download.ts'

export class UiRegistry {
  pages = new Map<string, Page>()
  queries = new Map<string, Handler>()
  actions = new Map<string, Handler>()
  downloads = new Map<string, (params: URLSearchParams) => unknown>()
  panels = new Map<string, Component[]>()
  routes = new Map<string, (request: IncomingMessage, response: ServerResponse, data?: Input) => Promise<void>>()
  private resolvers = new Set<(path: string) => Page | undefined>()
  private clients = new Map<string, ClientView>()
  private images = new Map<string, ClientView>()
  private readonly changed: () => void

  constructor(changed: () => void = () => {}) {
    this.changed = changed
  }

  /** Register the browser bundle for a page's view id for this Cordis scope. */
  client(ctx: Context, id: string, options: { root: string; entry: string }) {
    if (!viewId.test(id) || !isAbsolute(options.root) || !options.entry.split('/').every(part => assetSegment.test(part))
      || !clientModules.has(extname(options.entry)) || /\.d\.m?ts$/u.test(options.entry)) throw new Error('页面客户端注册无效')
    ctx.effect(() => {
      if (this.clients.has(id) || this.images.has(id)) throw new Error(`重复注册页面客户端: ${id}`)
      this.clients.set(id, { ...options, root: realpathSync(options.root), revision: randomUUID() })
      return () => { this.clients.delete(id) }
    })
    ctx.inject(['hmr'], scope => {
      const client = this.clients.get(id)
      if (!client) return
      scope.effect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined
        let watcher: ReturnType<typeof watch> | undefined
        const warn = () => scope.logger('webui').warn('无法监听页面模块 %s 的资源', id)
        try {
          watcher = watch(client.root, { recursive: true, persistent: false }, (_, file) => {
            if (file && !assets.has(extname(file))) return
            clearTimeout(timer)
            timer = setTimeout(() => {
              client.revision = randomUUID()
              this.changed()
            }, 150)
          })
          watcher.on('error', warn)
        } catch { warn() }
        return () => {
          clearTimeout(timer)
          watcher?.close()
        }
      })
    })
  }

  /** Publish one image owned by a plugin for the lifetime of its scope. */
  image(ctx: Context, id: string, file: string) {
    const entry = basename(file)
    if (!viewId.test(id) || !isAbsolute(file) || !assetSegment.test(entry) || !assets.get(extname(entry))?.startsWith('image/')) {
      throw new Error('插件图标声明无效')
    }
    const revision = randomUUID()
    ctx.effect(() => {
      if (this.images.has(id) || this.clients.has(id)) throw new Error(`重复注册插件图标: ${id}`)
      this.images.set(id, { entry, root: realpathSync(dirname(file)), revision })
      return () => { this.images.delete(id) }
    })
    return `${viewAssetPrefix}${id}/${revision}/${entry}`
  }

  describePage(page: Page) {
    const client = page.view && this.clients.get(page.view)
    return { ...page, viewModule: client ? `${viewAssetPrefix}${page.view}/${client.revision}/${client.entry}` : undefined }
  }

  async viewAsset(pathname: string) {
    const [id, revision, ...parts] = pathname.slice(viewAssetPrefix.length).split('/')
    const image = this.images.get(id)
    if (image && (parts.length !== 1 || parts[0] !== image.entry)) return
    const client = image ?? this.clients.get(id)
    if (!client || client.revision !== revision || !parts.length || !parts.every(part => assetSegment.test(part))) return
    const entry = parts.at(-1)!
    const extension = extname(entry)
    const type = assets.get(extension)
    if (!type || /\.d\.m?ts$/u.test(entry)) return
    const path = await realpath(resolve(client.root, ...parts)).catch(() => undefined)
    if (!path) return
    const inside = relative(client.root, path)
    if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return
    const info = await stat(path).catch(() => undefined)
    if (!info?.isFile()) return
    if (typeScriptModules.has(extension)) {
      const source = await readFile(path, 'utf8')
      const body = Buffer.from(stripTypeScriptTypes(source, { mode: 'transform' }))
      return { path, type, size: body.length, body }
    }
    return { path, type, size: info.size }
  }

  schemaForm<C extends Schema>(ctx: Context, action: string, schema: C, onSubmit: (config: ReturnType<C>, context: Input) => unknown): SchemaNode {
    this.scope(ctx, undefined, {}, { [action]: input => onSubmit(parseConfig(schema, input.config) as ReturnType<C>, input) })
    return describeSchema(schema)
  }

  resolve(path: string): Page | undefined {
    for (const page of this.pages.values()) {
      if ((page.path ?? `/${page.id}`) === path || `/${page.id}` === path) return page
    }
    for (const resolve of this.resolvers) {
      const page = resolve(path)
      if (page) return page
    }
  }

  pageRoutes(ctx: Context, resolve: (path: string) => Page | undefined) {
    ctx.effect(() => {
      this.resolvers.add(resolve)
      return () => { this.resolvers.delete(resolve) }
    })
  }

  route(ctx: Context, path: string, handler: (request: IncomingMessage, response: ServerResponse, data?: Input) => Promise<void>) {
    ctx.effect(() => {
      if (this.routes.has(path)) throw new Error(`重复注册路由: ${path}`)
      this.routes.set(path, handler)
      return () => { this.routes.delete(path) }
    })
  }

  download(ctx: Context, id: string, handler: (params: URLSearchParams) => unknown) {
    ctx.effect(() => {
      if (this.downloads.has(id)) throw new Error(`重复注册下载: ${id}`)
      this.downloads.set(id, handler)
      return () => { this.downloads.delete(id) }
    })
  }

  panel(ctx: Context, pluginId: string, components: Component[], queries: Record<string, Handler> = {}, actions: Record<string, Handler> = {}) {
    this.register(ctx, [[this.panels, pluginId, components]], queries, actions)
  }

  scope(ctx: Context, page: Page | undefined, queries: Record<string, Handler> = {}, actions: Record<string, Handler> = {}) {
    this.register(ctx, page ? [[this.pages, page.id, page]] : [], queries, actions)
  }

  private register(ctx: Context, entries: Registration[], queries: Record<string, Handler>, actions: Record<string, Handler>) {
    ctx.effect(() => {
      const pending = [...entries]
      for (const [id, value] of Object.entries(queries)) pending.push([this.queries, id, value])
      for (const [id, value] of Object.entries(actions)) pending.push([this.actions, id, value])
      for (const [map, id] of pending) if (map.has(id)) throw new Error(`重复注册页面或操作: ${id}`)
      for (const [map, id, value] of pending) map.set(id, value)
      return () => { for (const [map, id] of pending) map.delete(id) }
    })
  }
}
