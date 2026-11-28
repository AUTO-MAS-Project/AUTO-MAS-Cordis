import { adapterFeature } from '../adapters.ts'
import type { FeatureRuntime } from '../features.ts'
import { registerNativeConfiguration } from '../game-plugins/native-config.ts'
import { oknte, oknteNativeConfiguration } from '../game-plugins/oknte.ts'

export default function createFeature({ dataDir }: FeatureRuntime) {
  return adapterFeature(oknte, { icon: new URL('./icons/oknte.png', import.meta.url),
    apply: ctx => registerNativeConfiguration(ctx, dataDir, oknte.id, oknteNativeConfiguration) })
}
