import { adapterFeature } from '../adapters.ts'
import { zenless, zenlessInstances } from '../game-plugins/zenless.ts'
import { scopedProfileOptions } from '../game-plugins/profile-options.ts'

export default function createFeature() {
  return adapterFeature(zenless, { icon: new URL('./icons/zenless.png', import.meta.url), apply(ctx) {
    scopedProfileOptions(ctx, zenless.id, 'zenless.instances', zenlessInstances)
  } })
}
