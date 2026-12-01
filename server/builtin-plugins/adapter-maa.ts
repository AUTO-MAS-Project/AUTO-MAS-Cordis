import { adapterFeature } from '../adapters.ts'
import { maa, maaProfiles, maaTaskSettings } from '../game-plugins/maa.ts'
import { scopedProfileOptions } from '../game-plugins/profile-options.ts'
import type { ScriptManager } from '../script-manager.ts'
import type { UiRegistry } from '../ui.ts'

export default function createFeature() {
  return adapterFeature(maa, { icon: new URL('./icons/maa.png', import.meta.url), apply(ctx) {
    scopedProfileOptions(ctx, maa.id, 'maa.profiles', maaProfiles)
    ctx.inject(['mas.ui', 'mas.scripts'], scope => {
      const scripts = scope.get('mas.scripts') as ScriptManager
      const ui = scope.get('mas.ui') as UiRegistry
      ui.scope(scope, undefined, { 'maa.task.settings': input => {
        const script = typeof input.scriptId === 'string' && scripts.get(input.scriptId)
        if (!script || script.adapter !== maa.id) throw new Error('未找到对应的 MAA 托管')
        const account = typeof input.accountId === 'string' ? scripts.getAccount(input.accountId) : undefined
        if (input.accountId && account?.scriptId !== script.id) throw new Error('账号不属于该托管')
        return maaTaskSettings(script, account)
      } })
    })
  } })
}
