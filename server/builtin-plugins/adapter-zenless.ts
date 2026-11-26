import { adapterFeature } from '../adapters.ts'
import { zenless } from '../game-plugins/zenless.ts'

export default function createFeature() {
  return adapterFeature(zenless)
}
