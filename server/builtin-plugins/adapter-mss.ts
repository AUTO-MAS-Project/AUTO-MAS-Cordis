import { adapterFeature } from '../adapters.ts'
import { mss } from '../game-plugins/mss.ts'

export default function createFeature() {
  return adapterFeature(mss, { icon: new URL('./icons/mss.png', import.meta.url) })
}
