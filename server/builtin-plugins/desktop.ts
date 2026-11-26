import { randomUUID } from 'node:crypto'
import type { Context } from 'cordis'
import { ui, type Feature, type FeatureRuntime } from '../features.ts'
import { Schema } from '../schema.ts'

const Config = Schema.object({
  tray: Schema.boolean().default(true).description('在桌面客户端的系统托盘提供打开窗口和退出操作。'),
  closeToTray: Schema.boolean().default(true).description('托盘可用时，关闭主窗口会将它隐藏到托盘。'),
  openAtLogin: Schema.boolean().default(false).description('登录系统时启动桌面客户端。适用于已打包的 Windows 和 macOS 客户端。'),
})

const loginLabels = {
  enabled: '已启用',
  disabled: '未启用',
  'requires-approval': '需要在系统设置中允许',
  unsupported: '当前平台或运行方式不可用',
  error: '系统未能应用登录启动设置',
} as const

export default function createFeature({ desktopHost }: FeatureRuntime): Feature {
  return {
    id: 'desktop', name: '桌面集成', description: '管理桌面客户端的托盘、窗口关闭和登录启动行为。', component: {
      Config, inject: ['mas.ui'], async apply(ctx: Context, config: ReturnType<typeof Config>) {
        const owner = randomUUID()
        if (desktopHost) {
          await ctx.effect(async () => {
            await desktopHost.apply(owner, config)
            return async () => {
              try { await desktopHost.release(owner) }
              catch (error) { ctx.logger('desktop').warn(error) }
            }
          })
          ctx.on('internal/update', async (next: ReturnType<typeof Config>) => {
            await desktopHost.apply(owner, next)
          })
        }
        ui(ctx).panel(ctx, 'desktop', [
          { type: 'metrics', title: '桌面客户端', query: 'desktop.status' },
        ], {
          'desktop.status': async () => {
            if (!desktopHost) return [{ label: '运行方式', value: '独立 Web 后端', detail: '桌面设置在由 Electron 启动的后端中生效。' }]
            const status = await desktopHost.status()
            return [
              { label: '运行方式', value: `桌面客户端（${status.platform}）` },
              { label: '系统托盘', value: status.tray ? '可用' : status.trayError ? '桌面环境未提供托盘' : '未启用' },
              { label: '关闭窗口', value: status.closeToTray ? '隐藏到托盘' : '关闭窗口' },
              { label: '登录启动', value: loginLabels[status.login] },
            ]
          },
        })
      },
    },
  }
}
