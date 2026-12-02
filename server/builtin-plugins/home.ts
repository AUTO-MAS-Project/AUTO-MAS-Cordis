import { runner, runColumns, store, ui } from '../features.ts'
import type { Feature } from '../features.ts'

export default function createFeature(): Feature {
  return { id: 'home', name: '首页', description: '汇总托管、队列与当前任务', component: { inject: ['mas.ui', 'mas.storage-core', 'mas.runner'], apply(ctx) {
    const data = store(ctx)
    const executor = runner(ctx)
    ui(ctx).scope(ctx, { id: 'dashboard', path: '/', title: '概览', icon: 'dashboard', themeIcon: 'home', description: '查看自动化运行状态和最近任务', links: [{ label: '查看任务队列', href: '/scheduler', primary: true }], components: [
      { type: 'metrics', title: '运行概览', query: 'dashboard.summary' },
      { type: 'table', title: '最近运行', query: 'dashboard.recent', columns: runColumns },
    ] }, {
      'dashboard.summary': () => [
        { label: '托管脚本', value: data.list('scripts').length, detail: '已保存的脚本托管' },
        { label: '调度队列', value: data.list('queues').length, detail: '手动、定时与循环' },
        { label: '运行中', value: executor.list().filter(run => run.status === 'running').length, detail: '当前活动任务' },
        { label: '成功记录', value: executor.list().filter(run => run.status === 'success').length, detail: '最近 200 次运行' },
      ],
      'dashboard.recent': () => executor.summary().slice(0, 8),
    })
  } } }
}
