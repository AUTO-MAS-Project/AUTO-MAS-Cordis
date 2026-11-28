import { adapterFeature } from '../adapters.ts'
import { mss } from '../game-plugins/mss.ts'
import { registerMaaChoices } from '../maa/form-options.ts'

export default function createFeature() {
  return adapterFeature(mss, { icon: new URL('./icons/mss.png', import.meta.url), apply(ctx) { registerMaaChoices(ctx, mss.id) } })
}
