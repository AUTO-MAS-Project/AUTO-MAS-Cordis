import { adapterFeature } from '../adapters.ts'
import { okww } from '../game-plugins/okww.ts'

export default function createFeature() {
  return adapterFeature(okww)
}
