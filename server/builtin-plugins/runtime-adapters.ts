import { adapterFeature, runtimeAdapters } from '../adapters.ts'
import type { Feature, FeatureRuntime } from '../features.ts'
import { registerMaaChoices } from '../maa/form-options.ts'

export default function createFeature(_runtime: FeatureRuntime, id: string): Feature {
  const adapter = runtimeAdapters.find(adapter => adapter.id === id)
  if (!adapter) throw new Error(`Unknown runtime adapter: ${id}`)
  return adapterFeature(adapter, id === 'maafw' ? { icon: new URL('./icons/maafw.png', import.meta.url), apply(ctx) { registerMaaChoices(ctx, id) } } : undefined)
}
