import type { Feature, FeatureRuntime } from '../features.ts'

export default function createFeature({ database }: FeatureRuntime): Feature {
  return { id: 'storage', name: '配置存储', description: '本地 SQLite 与事务', required: true, component: { provide: ['mas.store'], apply(ctx) {
    ctx.provide('mas.store', database)
  } } }
}
