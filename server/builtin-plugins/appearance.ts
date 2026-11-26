import { ui, type Feature } from '../features.ts'
import type { SettingsService } from '../settings.ts'
import type { Component } from '../ui.ts'

export default function createFeature(): Feature {
  return { id: 'appearance', name: '外观', description: '预览和选择 WebUI 主题与显示模式',
    component: { inject: ['mas.ui', 'mas.theme'], apply(ctx) {
      const themes = ctx.get('mas.theme')!
      const components: Component[] = [{
        type: 'form', title: '主题与显示模式', action: 'theme.appearance.save', preview: 'theme', submitLabel: '保存外观',
        get initial() { return themes.snapshot().preference },
        fields: [
          { key: 'themeId', label: '主题', kind: 'select', source: 'theme.options', required: true },
          { key: 'mode', label: '显示模式', kind: 'select', required: true, options: [
            { value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }, { value: 'system', label: '跟随系统' },
          ] },
        ],
      }]
      ui(ctx).panel(ctx, 'appearance', components, {
        'theme.options': () => themes.snapshot().themes.map(({ id, label }) => ({ value: id, label })),
      }, {
        'theme.appearance.save': input => themes.select(input),
      })
      ctx.inject(['mas.settings'], scope => {
        const settings = scope.get('mas.settings') as SettingsService
        settings.section(scope, 'appearance', { title: '外观', pluginId: 'appearance', order: -10, components })
      })
    } },
  }
}
