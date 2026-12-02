import { adapterFeature } from '../adapters.ts'
import { createPublishedNodes } from '../blockly.ts'
import { store, type FeatureRuntime } from '../features.ts'
import { nodeModule } from '../node-module.ts'

export default function createFeature({ dataDir }: FeatureRuntime) {
  return adapterFeature(nodeModule, { inject: ['mas.storage-core'], provide: ['mas.published-nodes'], apply(ctx) {
    ctx.provide('mas.published-nodes', createPublishedNodes(store(ctx), dataDir))
  } })
}
