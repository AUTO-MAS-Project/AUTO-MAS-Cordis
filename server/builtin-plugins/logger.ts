import { ui, type Feature, type FeatureRuntime } from '../features.ts'
import { SystemLogs } from '../system-logs.ts'

declare module 'cordis' {
  interface Context {
    'mas.logs': SystemLogs
  }
}

export default function createFeature({ publishLogs }: FeatureRuntime): Feature {
  return { id: 'logger', name: '系统日志', description: '在 WebUI 实时查看 Cordis Loader、热重载与插件日志',
    component: { inject: ['mas.ui'], provide: ['mas.logs'], apply(ctx) {
      const logs = new SystemLogs(publishLogs)
      logs.attach(ctx)
      ctx.provide('mas.logs', logs)
      ui(ctx).scope(ctx, {
        id: 'logger', path: '/logs', view: 'builtin:logger', icon: 'logger',
        title: '系统日志', description: '查看 Cordis 后端和插件的实时日志。', components: [],
      }, { 'logger.entries': input => logs.read(input) })
    } },
  }
}
