import type { Context } from 'cordis'
import { runner, store } from '../features.ts'
import { runPages } from '../run-pages.ts'
import { Scheduler } from '../scheduler.ts'
import { Schema } from '../schema.ts'
import type { ScriptManager } from '../script-manager.ts'
import type { Feature, FeatureRuntime } from '../features.ts'

const schedulerConfig = Schema.intersect([
  Schema.object({
    checkIntervalMs: Schema.natural().min(250).max(5000).step(250).default(1000).role('slider').description('检查调度的时间间隔（毫秒）。'),
    startupQueues: Schema.union([Schema.const('enabled').description('运行启用的启动队列'), Schema.const('skip').description('仅处理后续定时触发')])
      .default('enabled').role('radio').description('加载调度插件时的启动队列策略。'),
  }).description('调度设置'),
  Schema.object({
    excludedStartupQueues: Schema.array(Schema.string().required()).default([]).description('启动时跳过这些队列。填写队列名称或 ID。'),
  }).description('启动例外'),
])

export default function createFeature({ consumeSchedulerStartup, publish }: FeatureRuntime): Feature {
  return { id: 'scheduler', name: '调度中心', description: '一次性任务、范围选择和定时调度', component: { Config: schedulerConfig, inject: ['mas.ui', 'mas.store', 'mas.runner', 'mas.adapters', 'mas.scripts'], provide: ['mas.scheduler'], apply(ctx: Context, config: ReturnType<typeof schedulerConfig>) {
    const engine = new Scheduler(store(ctx), runner(ctx), { ...config, changed: publish,
      startupQueues: consumeSchedulerStartup() ? config.startupQueues : 'skip', scripts: ctx.get('mas.scripts') as ScriptManager })
    ctx.provide('mas.scheduler', engine)
    ctx.effect(() => {
      const timer = setInterval(() => engine.tick(), config.checkIntervalMs)
      timer.unref()
      return async () => { clearInterval(timer); await engine.close() }
    })
    runPages(ctx, engine)
  } } }
}
