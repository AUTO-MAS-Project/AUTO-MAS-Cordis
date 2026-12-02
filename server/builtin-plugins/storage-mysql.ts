import type { FeatureRuntime } from '../features.ts'
import { mysqlDriver } from '../storage-remote/mysql.ts'
import { driverFeature } from '../storage-remote/shared.ts'

export const driver = mysqlDriver

export default function createFeature(runtime: FeatureRuntime) {
  return driverFeature('storage-mysql', 'MySQL', driver, runtime)
}
