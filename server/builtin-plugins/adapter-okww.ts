import { adapterFeature } from '../adapters.ts'
import type { FeatureRuntime } from '../features.ts'
import { registerNativeConfiguration } from '../game-plugins/native-config.ts'
import { okww, okwwNativeConfiguration } from '../game-plugins/okww.ts'

export default function createFeature({ dataDir }: FeatureRuntime) {
  return adapterFeature(okww, { icon: new URL('./icons/okww.png', import.meta.url),
    apply: ctx => registerNativeConfiguration(ctx, dataDir, okww.id, okwwNativeConfiguration) })
}
