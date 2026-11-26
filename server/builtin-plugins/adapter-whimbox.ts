import { adapterFeature } from '../adapters.ts'
import { whimbox } from '../game-plugins/whimbox.ts'

export default function createFeature() {
  return adapterFeature(whimbox, { icon: new URL('./icons/whimbox.png', import.meta.url) })
}
