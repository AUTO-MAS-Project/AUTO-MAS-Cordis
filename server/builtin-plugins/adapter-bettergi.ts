import { adapterFeature } from '../adapters.ts'
import { bettergi } from '../game-plugins/bettergi.ts'

export default function createFeature() {
  return adapterFeature(bettergi, { icon: new URL('./icons/bettergi.png', import.meta.url) })
}
