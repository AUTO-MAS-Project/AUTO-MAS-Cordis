import { adapterFeature } from '../adapters.ts'
import { maa, maaProfiles } from '../game-plugins/maa.ts'
import { scopedProfileOptions } from '../game-plugins/profile-options.ts'

export default function createFeature() {
  return adapterFeature(maa, { icon: new URL('./icons/maa.png', import.meta.url), apply(ctx) {
    scopedProfileOptions(ctx, maa.id, 'maa.tasks', input => maaProfiles(input, 'tasks'))
    scopedProfileOptions(ctx, maa.id, 'maa.profiles', input => maaProfiles(input, 'profiles'))
  } })
}
