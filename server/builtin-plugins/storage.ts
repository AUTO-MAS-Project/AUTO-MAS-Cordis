import type { Feature, FeatureRuntime } from '../features.ts'

export default function createFeature({ database, orm, storageStatus, storageDrivers }: FeatureRuntime): Feature {
  const legacy = storageStatus.backend === 'sqlite' ? ['mas.store'] : []
  return { id: 'storage', name: '配置存储', description: '跨数据库的模型、查询与事务', required: true,
    component: { provide: ['mas.database', 'mas.storage-drivers', 'mas.storage-core', ...legacy], apply(ctx) {
    ctx.provide('mas.database', orm)
    ctx.provide('mas.storage-drivers', storageDrivers)
    ctx.provide('mas.storage-core', database)
    if (legacy.length) ctx.provide('mas.store', database)
  } } }
}
