import { adapterFeature } from '../adapters.ts'
import { maa } from '../game-plugins/maa.ts'

export default function createFeature() {
  return adapterFeature(maa)
}
