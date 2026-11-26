import { createMarketFeature } from '../market.ts'
import type { FeatureRuntime } from '../features.ts'

export default function createFeature({ dataDir }: FeatureRuntime) {
  return createMarketFeature(dataDir)
}
