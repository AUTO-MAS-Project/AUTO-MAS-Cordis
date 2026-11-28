import { adapterFeature } from '../adapters.ts'
import { field, ui } from '../features.ts'
import { baah, baahProfiles, createBaahRecommended } from '../game-plugins/baah.ts'
import { scopedProfileOptions } from '../game-plugins/profile-options.ts'
import { windowsOnly } from '../game-plugins/native.ts'

export default function createFeature() {
  return adapterFeature(baah, { icon: new URL('./icons/baah.png', import.meta.url), apply(ctx) {
    scopedProfileOptions(ctx, baah.id, 'baah.profiles', baahProfiles)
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
