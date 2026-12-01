import { createCommunityFeature } from '../community/index.ts'
import type { FeatureRuntime } from '../features.ts'

export default function createFeature({ dataDir, publish, consumeCommunityStartup }: FeatureRuntime) {
  return createCommunityFeature(dataDir, publish, consumeCommunityStartup)
}
