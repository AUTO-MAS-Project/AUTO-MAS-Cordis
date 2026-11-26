import { adapterFeature } from '../adapters.ts'
import { oknte } from '../game-plugins/oknte.ts'

export default function createFeature() {
  return adapterFeature(oknte, { icon: new URL('./icons/oknte.png', import.meta.url) })
}
