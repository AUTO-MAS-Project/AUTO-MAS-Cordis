import { adapterFeature } from '../adapters.ts'
import { bettergi, betterGiGroups, betterGiProfiles } from '../game-plugins/bettergi.ts'
import { scopedProfileOptions } from '../game-plugins/profile-options.ts'

export default function createFeature() {
  return adapterFeature(bettergi, { icon: new URL('./icons/bettergi.png', import.meta.url), apply(ctx) {
    scopedProfileOptions(ctx, bettergi.id, 'bettergi.profiles', betterGiProfiles)
    scopedProfileOptions(ctx, bettergi.id, 'bettergi.groups', betterGiGroups)
  } })
}
