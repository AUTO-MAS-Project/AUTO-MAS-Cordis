import type { FeatureRuntime } from '../features.ts'
import { mongodbDriver } from '../storage-remote/mongodb.ts'
import { driverFeature } from '../storage-remote/shared.ts'

export const driver = mongodbDriver

export default function createFeature(runtime: FeatureRuntime) {
  return driverFeature('storage-mongodb', 'MongoDB', driver, runtime)
}
