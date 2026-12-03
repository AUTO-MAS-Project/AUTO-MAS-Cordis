import { createMarketFeature } from '../market.ts'
import type { FeatureRuntime } from '../features.ts'

export default function createFeature(runtime: FeatureRuntime) {
  return createMarketFeature(runtime)
}
