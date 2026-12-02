import type { FeatureRuntime } from '../features.ts'
import { postgresDriver } from '../storage-remote/postgres.ts'
import { driverFeature } from '../storage-remote/shared.ts'

export const driver = postgresDriver

export default function createFeature(runtime: FeatureRuntime) {
  return driverFeature('storage-postgres', 'PostgreSQL', driver, runtime)
}
