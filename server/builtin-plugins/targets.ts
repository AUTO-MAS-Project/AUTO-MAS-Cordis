import { targetFeatures } from '../targets.ts'
import type { Feature, FeatureRuntime } from '../features.ts'

export default function createFeature(_runtime: FeatureRuntime, id: string): Feature {
  const feature = targetFeatures().find(feature => feature.id === id)
  if (!feature) throw new Error(`Unknown target plugin: ${id}`)
  return feature
}
