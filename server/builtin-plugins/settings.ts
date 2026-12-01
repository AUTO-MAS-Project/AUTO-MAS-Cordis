import { ui } from '../features.ts'
import { SettingsService } from '../settings.ts'
import type { Feature, FeatureRuntime } from '../features.ts'

export default function createFeature({ publish, listener, dataDir, auth, database }: FeatureRuntime): Feature {
  return { id: 'settings', name: '设置', description: '集中管理外观与语言、服务与访问和通知', component: { inject: ['mas.ui'], provide: ['mas.settings'], apply(ctx) {
    const registry = ui(ctx)
    const settings = new SettingsService(ctx, registry, publish)
    settings.section(ctx, 'appearance', { title: '外观与语言', order: -10, components: [] })
    settings.section(ctx, 'access', { title: '服务与访问', order: 0, components: [
      { type: 'metrics', title: 'Runtime 连接信息', query: 'settings.runtime' },
      { type: 'choices', title: '认证设置', items: [{ label: '配置控制台认证', href: '/plugins?plugin=auth' }] },
    ] })
    settings.section(ctx, 'notifications', { title: '通知', order: 10, aliases: ['/notifications'], components: [] })
    registry.scope(ctx, undefined, {
      'settings.desktop-language': () => database.get('webui', 'desktop-language')?.locale ?? 'zh-CN',
      'settings.runtime': () => {
        const binding = listener?.()
        const localAddress = binding?.address === '0.0.0.0' ? '127.0.0.1' : binding?.address === '::' ? '::1' : binding?.address
        const host = localAddress?.includes(':') ? `[${localAddress}]` : localAddress
        const { methods } = auth.status({ headers: {}, socket: {} })
        return [
          { label: '监听地址', value: binding?.address, detail: binding?.source },
          { label: '监听端口', value: binding?.port },
          { label: '本机访问地址', value: binding && host ? `http://${host}:${binding.port}` : undefined },
          { label: '数据目录', value: dataDir },
          { label: '控制台认证', value: methods.password ? '账号密码' : methods.token ? '访问令牌' : '未启用' },
        ]
      },
    }, {
      'settings.desktop-language.save': ({ locale }) => {
        if (locale !== 'en' && locale !== 'zh-CN') throw new Error('请选择支持的界面语言')
        database.put('webui', { id: 'desktop-language', locale })
      },
    })
    ctx.provide('mas.settings', settings)
  } } }
}
