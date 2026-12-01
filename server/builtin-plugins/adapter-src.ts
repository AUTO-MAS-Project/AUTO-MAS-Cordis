import { adapterFeature } from '../adapters.ts'
import { text, ui, type FeatureRuntime } from '../features.ts'
import { registerNativeConfiguration } from '../game-plugins/native-config.ts'
import { src, srcNativeConfiguration, srcNativePreview } from '../game-plugins/src.ts'
import { updateSrcSettings } from '../game-plugins/src-settings.ts'
import type { ScriptManager } from '../script-manager.ts'
import type { Input } from '../ui.ts'

export default function createFeature({ dataDir }: FeatureRuntime) {
  return adapterFeature(src, { apply(ctx) {
    registerNativeConfiguration(ctx, dataDir, src.id, srcNativeConfiguration, updateSrcSettings)
    ctx.inject(['mas.ui', 'mas.scripts'], scope => {
      const scripts = scope.get('mas.scripts') as ScriptManager
      ui(scope).scope(scope, undefined, { 'src.native.preview': input => {
        const script = scripts.get(text(input, 'scriptId', '托管 ID'))
        if (!script || script.adapter !== src.id) throw new Error('未找到对应 SRC 托管')
        return srcNativePreview(script.adapterConfig as Input ?? {})
      } })
    })
  } })
}
