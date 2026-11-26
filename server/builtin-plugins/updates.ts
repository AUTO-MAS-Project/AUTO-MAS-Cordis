import { createUpdatesFeature } from '../updates.ts'
import type { FeatureRuntime } from '../features.ts'

export default function createFeature({ dataDir, version }: FeatureRuntime) {
  return createUpdatesFeature(dataDir, version)
}
