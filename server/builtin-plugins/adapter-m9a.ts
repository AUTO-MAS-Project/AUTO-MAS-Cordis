import { adapterFeature } from '../adapters.ts'
import { m9a, m9aAccountTask } from '../game-plugins/m9a.ts'
import { registerMaaChoices } from '../maa/form-options.ts'

export default function createFeature() {
  return adapterFeature(m9a, { icon: new URL('./icons/m9a.png', import.meta.url), apply(ctx) { registerMaaChoices(ctx, m9a.id, m9aAccountTask) } })
}
