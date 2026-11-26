import { adapterFeature } from '../adapters.ts'
import { nodeModule } from '../node-module.ts'

export default function createFeature() {
  return adapterFeature(nodeModule)
}
