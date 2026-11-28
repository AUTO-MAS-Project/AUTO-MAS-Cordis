import { adapterFeature } from '../adapters.ts'
import type { FeatureRuntime } from '../features.ts'
import { registerNativeConfiguration } from '../game-plugins/native-config.ts'
import { whimbox, whimboxNativeConfiguration } from '../game-plugins/whimbox.ts'

export default function createFeature({ dataDir }: FeatureRuntime) {
  return adapterFeature(whimbox, { icon: new URL('./icons/whimbox.png', import.meta.url),
    apply: ctx => registerNativeConfiguration(ctx, dataDir, whimbox.id, whimboxNativeConfiguration) })
}
