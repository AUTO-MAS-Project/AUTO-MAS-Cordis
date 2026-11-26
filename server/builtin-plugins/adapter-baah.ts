import { adapterFeature } from '../adapters.ts'
import { baah } from '../game-plugins/baah.ts'

export default function createFeature() {
  return adapterFeature(baah, { icon: new URL('./icons/baah.png', import.meta.url) })
}
