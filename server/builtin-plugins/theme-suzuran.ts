import { fileURLToPath } from 'node:url'
import type { Feature } from '../features.ts'

const root = fileURLToPath(new URL('../themes/suzuran/', import.meta.url))

export default function createFeature(): Feature {
  return { id: 'theme-suzuran', name: '铃兰黄', description: '暖黄色配色、磨砂面板、铃兰背景和工作区图标', component: {
    inject: ['mas.theme'],
    apply(ctx) {
      ctx.get('mas.theme')!.register(ctx, 'theme.json', { root })
    },
  } }
}
