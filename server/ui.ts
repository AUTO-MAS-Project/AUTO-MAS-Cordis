import { type Context } from 'cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describeSchema, parseConfig, type SchemaNode, type Schema } from './schema.ts'

export type Input = Record<string, unknown>
type Handler = (input: Input) => unknown | Promise<unknown>
type Registration = [Map<string, unknown>, string, unknown]
export type Field = { key: string; label: string; kind?: string; directory?: boolean; required?: boolean; ordered?: boolean; default?: unknown; source?: string; hint?: string; visibleWhen?: { key: string; equals: string | number | boolean }; options?: { label: string; value: string }[] }
export type Component = {
  type: 'metrics' | 'table' | 'form' | 'logs' | 'text' | 'choices' | 'plugin-manager' | 'schema-form'; title: string
  query?: string; action?: string; text?: string; fields?: Field[]; download?: string; downloadAvailableQuery?: string; binaryDownload?: boolean; result?: boolean
  queryInput?: Input; initial?: Input; fixed?: Input; submitLabel?: string; successHref?: string
  schema?: SchemaNode; initialValue?: unknown
  items?: { label: string; href: string; description?: string; tag?: string }[]
  columns?: { key: string; label: string }[]; rowActions?: { id?: string; href?: string; label: string; result?: boolean; visibleWhen?: Field['visibleWhen'] }[]
}
export type Page = { id: string; title: string; icon?: string; description?: string; path?: string; nav?: boolean; parent?: string; links?: { label: string; href: string; primary?: boolean }[]; components: Component[] }

export { DownloadFile } from './download.ts'

export class UiRegistry {
  pages = new Map<string, Page>()
  queries = new Map<string, Handler>()
  actions = new Map<string, Handler>()
  downloads = new Map<string, () => unknown>()
  panels = new Map<string, Component[]>()
  routes = new Map<string, (request: IncomingMessage, response: ServerResponse, data?: Input) => Promise<void>>()
  private resolvers = new Set<(path: string) => Page | undefined>()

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

  download(ctx: Context, id: string, handler: () => unknown) {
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
