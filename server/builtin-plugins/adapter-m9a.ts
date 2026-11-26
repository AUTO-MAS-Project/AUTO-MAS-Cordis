import { adapterFeature } from '../adapters.ts'
import { m9a } from '../game-plugins/m9a.ts'

export default function createFeature() {
  return adapterFeature(m9a, { icon: new URL('./icons/m9a.png', import.meta.url) })
}
