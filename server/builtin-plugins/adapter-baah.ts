import { adapterFeature } from '../adapters.ts'
import { join } from 'node:path'
import { field, runner, text, ui } from '../features.ts'
import { baah, baahPipelines, baahProfiles, createBaahRecommended, saveBaahPipeline } from '../game-plugins/baah.ts'
import { scopedProfileOptions } from '../game-plugins/profile-options.ts'
import { assertWindowsProgramIdle, prepareExecutable, windowsOnly } from '../game-plugins/native.ts'
import type { ScriptManager } from '../script-manager.ts'
import type { Input } from '../ui.ts'

export default function createFeature() {
  return adapterFeature(baah, { icon: new URL('./icons/baah.png', import.meta.url), apply(ctx) {
    scopedProfileOptions(ctx, baah.id, 'baah.profiles', baahProfiles)
    ctx.inject(['mas.ui', 'mas.scripts', 'mas.runner'], scope => {
      const scripts = scope.get('mas.scripts') as ScriptManager
      const configFor = (input: Input) => {
        const script = scripts.get(text(input, 'scriptId', '托管 ID'))
        if (!script || script.adapter !== baah.id) throw new Error('未找到对应 BAAH 托管')
        return script.adapterConfig as Input ?? {}
      }
      ui(scope).scope(scope, undefined, {
        'baah.pipelines': input => baahPipelines(configFor(input), input.profile),
      }, {
        async 'baah.pipelines.select'(input) {
          const unavailable = windowsOnly()
          if (unavailable) throw new Error(unavailable)
          const config = configFor(input)
          const { command, installRoot } = await prepareExecutable(config, 'BAAH.exe', ['baah.exe'])
          const release = runner(scope).claimInstallation(installRoot)
          try {
            await assertWindowsProgramIdle(command, AbortSignal.timeout(10_000))
            await assertWindowsProgramIdle(join(installRoot, 'jsoneditor.exe'), AbortSignal.timeout(10_000))
            const file = await saveBaahPipeline(config, text(input, 'profile', 'BAAH 配置'), text(input, 'pipeline', '任务流程'))
            return { message: `已保存 BAAH 配置 ${file}` }
          } finally { release() }
        },
      })
    })
    ctx.inject(['mas.ui'], scope => ui(scope).panel(scope, baah.id, [
      { type: 'form', title: '生成 BAAH 推荐配置', action: 'baah.recommended', result: true, submitLabel: '生成推荐配置',
        fields: [field('command', 'BAAH.exe', { required: true, kind: 'hostpath' })] },
    ], {}, { async 'baah.recommended'(input) {
      const unavailable = windowsOnly()
      if (unavailable) throw new Error(unavailable)
      return { name: await createBaahRecommended(input) }
    } }))
  } })
}
