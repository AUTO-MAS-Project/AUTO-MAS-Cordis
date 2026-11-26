import { adapterFeature } from '../adapters.ts'
import { hsr } from '../game-plugins/hsr.ts'

export default function createFeature() {
  return adapterFeature(hsr)
}
