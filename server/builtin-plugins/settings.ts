import { ui } from '../features.ts'
import { SettingsService } from '../settings.ts'
import type { Feature, FeatureRuntime } from '../features.ts'

export default function createFeature({ publish, listener, dataDir, auth, orm, storageStatus }: FeatureRuntime): Feature {
  return { id: 'settings', name: '设置', description: '集中管理外观与语言、服务与访问和通知', component: { inject: ['mas.ui'], provide: ['mas.settings'], apply(ctx) {
    const registry = ui(ctx)
    const settings = new SettingsService(ctx, registry, publish)
    settings.section(ctx, 'appearance', { title: '外观与语言', order: -10, components: [] })
    settings.section(ctx, 'access', { title: '服务与访问', order: 0, components: [
      { type: 'metrics', title: 'Runtime 连接信息', query: 'settings.runtime' },
      { type: 'metrics', title: '数据库与迁移', query: 'settings.storage' },
      { type: 'choices', title: '认证设置', items: [{ label: '配置控制台认证', href: '/plugins?plugin=auth' }] },
    ] })
    settings.section(ctx, 'notifications', { title: '通知', order: 10, aliases: ['/notifications'], components: [] })
    registry.scope(ctx, undefined, {
      'settings.desktop-language': async () => (await orm.get('webui', 'desktop-language'))?.locale ?? 'zh-CN',
      'settings.storage': () => {
        const names = { sqlite: 'SQLite', mysql: 'MySQL', postgres: 'PostgreSQL', mongodb: 'MongoDB' }
        const state = { ready: '已连接', switched: '迁移完成', failed: '迁移失败',
          'needs-confirmation': '等待覆盖确认', migrating: '正在迁移' }
        return [
          { label: '当前数据库', value: names[storageStatus.backend], detail: storageStatus.profile },
          { label: '状态', value: state[storageStatus.phase], detail: storageStatus.message },
          ...(storageStatus.target ? [{ label: '配置目标', value: storageStatus.target }] : []),
          ...(storageStatus.lastSwitch ? [{ label: '上次切换', value: storageStatus.lastSwitch.at,
            detail: `${storageStatus.lastSwitch.from.profile} → ${storageStatus.lastSwitch.to.profile}` },
          { label: '上次源数据版本', value: storageStatus.lastSwitch.from.generation },
          { label: '上次生效数据版本', value: storageStatus.lastSwitch.to.generation }] : []),
          ...(storageStatus.targetGenerations?.length ? [{ label: '目标已有数据版本', value: storageStatus.targetGenerations.join('、') }] : []),
          ...(storageStatus.confirmOverwrite ? [{ label: '覆盖确认值', value: storageStatus.confirmOverwrite,
            detail: '核对目标后填入 storage.yml 的 confirmOverwrite 并重启' }] : []),
        ]
      },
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
      'settings.desktop-language.save': async ({ locale }) => {
        if (locale !== 'en' && locale !== 'zh-CN') throw new Error('请选择支持的界面语言')
        await orm.put('webui', { id: 'desktop-language', locale })
      },
    })
    ctx.provide('mas.settings', settings)
  } } }
}
