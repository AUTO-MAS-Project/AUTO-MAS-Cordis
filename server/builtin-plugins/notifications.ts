import { notifications } from '../integrations.ts'
import type { Feature } from '../features.ts'

export default function createFeature(): Feature {
  return { id: 'notifications', name: 'Webhook 通知', packageName: '@auto-masc/notification-webhook', description: '任务结果推送', component: { inject: ['mas.ui', 'mas.store'], apply: notifications } }
}
