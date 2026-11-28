import type { Feature, FeatureRuntime } from '../features.ts'
import type { Emulators } from '../targets.ts'

export default function createFeature(_runtime: FeatureRuntime, id: string): Feature {
  const kind = id === 'emulator-ldplayer' ? 'ldplayer' : 'modavd'
  const name = kind === 'ldplayer' ? '雷电模拟器' : 'ModAVD'
  return { id, name, description: `通过原生管理程序接入${name}的安装目录和多开实例`, component: {
    inject: ['mas.emulators'],
    apply(ctx) { ctx.effect(() => (ctx.get('mas.emulators') as Emulators).register(kind)) },
  } }
}
