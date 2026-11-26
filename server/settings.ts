import type { Context } from 'cordis'
import type { Component, Page, UiRegistry } from './ui.ts'

interface SectionContribution {
  title: string
  description?: string
  aliases?: string[]
  pluginId?: string
  components: Component[]
}

export class SettingsService {
  private readonly sections = new Map<string, Set<SectionContribution>>()

  constructor(ctx: Context, ui: UiRegistry) {
    const service = this
    ui.scope(ctx, {
      id: 'settings', path: '/settings', title: '设置', icon: 'settings', description: '管理已启用插件提供的设置',
      get components() { return service.overview() },
    })
    ui.pageRoutes(ctx, path => this.resolve(path))
  }

  /** Contributes components for this scope. Set pluginId to move the owner's panel into this section. */
  section(ctx: Context, id: string, contribution: SectionContribution) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error('设置分组 ID 格式无效')
    ctx.effect(() => {
      const sections = this.sections.get(id) ?? new Set<SectionContribution>()
      const registered = { ...contribution }
      sections.add(registered)
      this.sections.set(id, sections)
      return () => {
        sections.delete(registered)
        if (!sections.size) this.sections.delete(id)
      }
    })
  }

  /** Returns the active placement for a plugin panel, when one exists. */
  locationFor(pluginId: string): string | undefined {
    for (const [id, sections] of this.sections) {
      if ([...sections].some(section => section.pluginId === pluginId)) return `/settings/${id}`
    }
  }

  private overview(): Component[] {
    const items = [...this.sections.keys()].sort().flatMap(id => {
      const first = this.sections.get(id)?.values().next().value
      return first ? [{ label: first.title, description: first.description, href: `/settings/${id}` }] : []
    })
    return [{ type: 'choices', title: '设置分类', items }]
  }

  private resolve(path: string): Page | undefined {
    for (const [id, contributions] of this.sections) {
      const canonical = `/settings/${id}`
      const sections = [...contributions]
      if (path !== canonical && !sections.some(section => section.aliases?.includes(path))) continue
      const { title, description } = sections[0]
      return {
        id: `settings-${id}`, path: canonical, parent: '/settings', nav: false, title, description,
        components: sections.flatMap(section => section.components),
      }
    }
  }
}
