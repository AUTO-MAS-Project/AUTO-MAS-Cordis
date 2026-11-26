import { ui } from '../features.ts'
import { SettingsService } from '../settings.ts'
import type { Feature } from '../features.ts'

export default function createFeature(): Feature {
  return { id: 'settings', name: '设置', description: '为插件提供统一的设置页面', component: { inject: ['mas.ui'], provide: ['mas.settings'], apply(ctx) {
    ctx.provide('mas.settings', new SettingsService(ctx, ui(ctx)))
  } } }
}
