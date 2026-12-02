import { notifications } from '../integrations.ts'
import type { Context } from 'cordis'
import type { Feature, FeatureRuntime } from '../features.ts'

export default function createFeature({ dataDir }: FeatureRuntime): Feature {
  return { id: 'notifications', name: 'Webhook 通知', description: '通过 HTTP(S) 推送任务与社区通知',
    component: { inject: ['mas.ui', 'mas.storage-core', 'mas.notifications'], apply: (ctx: Context) => notifications(ctx, dataDir) } }
}
