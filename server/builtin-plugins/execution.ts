import type { Context } from 'cordis'
import type { DesktopSession } from '../desktop-session.ts'
import { Runner } from '../execution.ts'
import { store, text, ui } from '../features.ts'
import type { RunStage, RunStageStatus } from '../run-lifecycle.ts'
import { Schema } from '../schema.ts'
import type { ScriptManager } from '../script-manager.ts'
import type { Games } from '../targets.ts'
import type { Feature, FeatureRuntime } from '../features.ts'

const phaseNames: Record<RunStage, string> = {
  'prepare-game': '准备模拟器和游戏', 'start-script': '启动脚本', 'complete-script': '完成脚本', 'finish-task': '结束任务',
  emulator: '模拟器', game: '游戏', 'script-update': '脚本更新',
}
const phaseStatuses: Record<RunStageStatus, string> = {
  started: '开始', completed: '完成', failed: '失败', skipped: '跳过', delegated: '上游托管', cancelled: '已取消',
}
const executionConfig = Schema.object({
  logLineLimit: Schema.natural().min(100).max(20000).step(100).default(4000).description('单个任务在运行记录中保留的最大日志行数。'),
  defaultTimeoutSeconds: Schema.natural().min(1).max(86400).default(3600).description('托管未指定超时时使用的默认秒数。'),
})

export default function createFeature({ publish, isReloading, orm, historyQueries }: FeatureRuntime): Feature {
  return { id: 'execution', name: '任务执行', description: '执行器注册、资源互斥与统一运行阶段', required: true, component: { Config: executionConfig, inject: ['mas.database', 'mas.storage-core', 'mas.scripts', 'mas.games'], provide: ['mas.runner'], async apply(ctx: Context, config: ReturnType<typeof executionConfig>) {
    const scripts = ctx.get('mas.scripts') as ScriptManager
    const games = ctx.get('mas.games') as Games
    const desktop = () => {
      const target = ctx.get('mas.desktop-session') as DesktopSession | undefined
      if (!target) throw new Error('请先启用 Windows 桌面分身插件')
      return target
    }
    const logEventFailure = (error: unknown) => ctx.logger('execution').warn(error)
    const executor = new Runner(store(ctx), publish, run => { void ctx.parallel('mas/run-finished', run).catch(logEventFailure) }, config, {
      startsPaused: isReloading,
      snapshot: script => scripts.prepareRun(script),
      resourceKeys(script) {
        const keys = new Set(games.resourceKeys(script))
        ctx.emit('mas/script-resource-keys', structuredClone(script), keys)
        return [...keys]
      },
      async prepare(script, options) {
        if (script.executionTarget === 'desktop-session') {
          desktop().ready(script)
          return { script, close: async () => {} }
        }
        const leases: (() => Promise<void>)[] = []
        const release = async () => {
          for (const close of leases.splice(0).reverse()) {
            try { await close() } catch (error) { options.log(`主机资源释放失败：${String(error)}`) }
          }
        }
        try {
          await ctx.serial('mas/before-targets', structuredClone(script), options, leases)
          const targets = await games.prepare(script, options)
          return { ...targets, async close() {
            try { await targets.close() } finally { await release() }
          } }
        } catch (error) {
          await release()
          throw error
        }
      },
      execute(script, options, adapter) {
        if (script.executionTarget !== 'desktop-session') return adapter(script, options)
        const session = desktop()
        return adapter(script, { ...options, launchProcess: (input, config) => session.launchProcess(input, config) })
      },
      before: (script, options) => ctx.serial('mas/before-script', structuredClone(script), options),
      after: (script, options, outcome) => ctx.serial('mas/after-script', structuredClone(script), options, outcome),
      stage: event => { void ctx.parallel('mas/run-stage', event).catch(logEventFailure) },
    }, { database: orm, history: historyQueries })
    await executor.recoverInterrupted()
    ctx.provide('mas.runner', executor)
    ctx.effect(() => () => executor.close())
    ctx.inject(['mas.ui'], nested => {
      ui(nested).scope(nested, undefined, {
        'runs.logs': async input => {
          const id = text(input, 'id', '任务 ID', false)
          return (id ? await executor.getAsync(id) : (await executor.listAsync())[0])?.logs ?? []
        },
        'runs.timeline': async input => {
          const run = await executor.getAsync(text(input, 'id', '任务 ID'))
          return run?.stages?.map(event => ({ ...event, stageLabel: phaseNames[event.stage], statusLabel: phaseStatuses[event.status] })) ?? []
        },
        'runs.output': async input => {
          const output = (await executor.getAsync(text(input, 'id', '任务 ID')))?.output
          return output === undefined ? [] : JSON.stringify(output, null, 2).split('\n')
        },
      }, { 'runs.stop': input => executor.stop(text(input, 'id', '任务 ID')) })
    })
  } } }
}
