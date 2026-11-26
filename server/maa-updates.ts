import type { Context } from 'cordis'
import { runProcess, type Adapter, type Script } from './execution.ts'
import type { Feature } from './features.ts'
import { maaLaunch } from './game-plugins/maa.ts'
import type { RunOptions } from './run-lifecycle.ts'
import { Schema } from './schema.ts'
import type { Input } from './ui.ts'

const Config = Schema.object({
  before: Schema.boolean().default(false).description('明日方舟托管开始前运行 MaaCore 和资源更新。'),
  after: Schema.boolean().default(false).description('明日方舟托管结束后运行 MaaCore 和资源更新。取消的运行会跳过更新。'),
  failurePolicy: Schema.union([
    Schema.const('warn').description('记录警告并继续'),
    Schema.const('fail').description('将本次运行标记为失败'),
  ]).default('warn').role('radio').description('MAA 更新失败或超时时的处理方式。'),
  timeoutSeconds: Schema.natural().min(1).max(1800).default(300).description('每次 MAA 更新的超时秒数。'),
})

export function createMaaUpdateFeature(execute: Adapter = runProcess): Feature {
  return {
    id: 'maa-updates', name: 'MAA 更新', description: '在明日方舟托管前后运行官方 MaaCore 和资源更新。',
    component: { Config, apply(ctx: Context, config: ReturnType<typeof Config>) {
      if (!config.before && !config.after) return

      const plugin = new AbortController()
      ctx.effect(() => () => plugin.abort(new Error('MAA 更新插件已停用')))
      ctx.on('mas/script-resource-keys', (script: Readonly<Script>, keys: Set<string>) => {
        if (script.adapter === 'maa') keys.add('maa:shared-runtime')
      })

      async function update(script: Readonly<Script>, options: RunOptions, timing: '运行前' | '运行后') {
        const timeout = AbortSignal.timeout(config.timeoutSeconds * 1000)
        const signal = AbortSignal.any([options.signal, plugin.signal, timeout])
        const log = (line: string) => options.log(`[MAA 更新] ${line}`)
        options.report?.('script-update', 'started', `${timing}更新 MaaCore 和资源`)
        log('开始更新 MaaCore 和资源')
        try {
          signal.throwIfAborted()
          const { command, env } = maaLaunch(script.adapterConfig as Input ?? {}, script.accountConfig as Input ?? {})
          // Official update targets the installation. Device profiles only apply to task runs.
          await execute({ ...script, command, env, args: ['update', '--batch'] }, { signal, log })
          signal.throwIfAborted()
          log('更新检查完成')
          options.report?.('script-update', 'completed', `${timing}更新检查完成`)
        } catch (error) {
          if (options.signal.aborted) {
            options.report?.('script-update', 'cancelled', `${timing}更新已取消`)
            options.signal.throwIfAborted()
          }
          if (plugin.signal.aborted) {
            log('插件已停用，已取消更新')
            options.report?.('script-update', 'cancelled', `${timing}更新因插件停用而取消`)
            return
          }
          const detail = timeout.aborted ? `更新超时（${config.timeoutSeconds} 秒）` : error instanceof Error ? error.message : String(error)
          const message = `更新失败：${detail}`
          log(message)
          options.report?.('script-update', 'failed', `${timing}${message}`)
          if (config.failurePolicy === 'fail') throw new Error(`MAA ${message}`, { cause: error })
        }
      }

      if (config.before) ctx.on('mas/before-script', (script, options) => {
        if (script.adapter === 'maa') return update(script, options, '运行前')
      })
      if (config.after) ctx.on('mas/after-script', (script, options, outcome) => {
        if (script.adapter !== 'maa') return
        if (outcome === 'cancelled' || options.signal.aborted) {
          options.report?.('script-update', 'skipped', '运行已取消，跳过运行后更新')
          return
        }
        return update(script, options, '运行后')
      })
    } },
  }
}
