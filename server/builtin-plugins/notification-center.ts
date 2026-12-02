import type { Context } from 'cordis'
import { NotificationService } from '../notifications/service.ts'
import { store, ui, type Feature, type FeatureRuntime } from '../features.ts'
import type { Component } from '../ui.ts'
import type { SettingsService } from '../settings.ts'

export default function createFeature({ publish }: FeatureRuntime): Feature {
  return { id: 'notification-center', name: '通知中心', description: '分发任务运行及游戏社区签到通知', component: {
    inject: ['mas.storage-core'], provide: ['mas.notifications'], apply(ctx: Context) {
      const service = new NotificationService(store(ctx), publish)
      ctx.provide('mas.notifications', service)
      ctx.on('mas/run-finished', run => {
        void service.dispatch({ id: run.id, type: 'task', title: `托管任务：${run.name}`,
          text: `${run.name}\n运行结果：${run.status}${run.finished ? `\n结束时间：${run.finished}` : ''}`,
          failed: run.status === 'error', time: run.finished ?? run.started,
          payload: { type: 'run.finished', id: run.id, name: run.name, status: run.status, finished: run.finished },
        })
      })
      ctx.on('mas/community-signed', notification => { void service.dispatch(notification) })
      ctx.inject(['mas.ui'], scope => {
        const components: Component[] = [{ type: 'table', title: '通知渠道', query: 'notification-center.channels', columns: [
          { key: 'name', label: '渠道' }, { key: 'status', label: '最近发送' }, { key: 'time', label: '发送时间' }, { key: 'error', label: '结果详情' },
        ] }]
        ui(scope).panel(scope, 'notification-center', components, { 'notification-center.channels': () => service.list() })
        scope.inject(['mas.settings'], nested => {
          const settings = nested.get('mas.settings') as SettingsService
          settings.section(nested, 'notifications', { title: '通知', pluginId: 'notification-center', components })
        })
      })
    },
  } }
}
