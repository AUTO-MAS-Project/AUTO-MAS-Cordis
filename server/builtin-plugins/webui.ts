import type { AddressInfo } from 'node:net'
import { webUiListeningFormat } from '../lifecycle-logs.ts'
import { registerPaths } from '../paths.ts'
import { UiRegistry } from '../ui.ts'
import type { Feature, FeatureRuntime } from '../features.ts'

declare module 'cordis' {
  interface Events {
    'mas/web-listening'(address: Readonly<AddressInfo>): void
  }
}

export default function createFeature({ dataDir, publish }: FeatureRuntime): Feature {
  return { id: 'webui', name: 'Web 控制台', description: '同源 API、声明式配置和插件页面', required: true, component: { provide: ['mas.ui'], apply(ctx) {
    ctx.provide('mas.ui', new UiRegistry(publish))
    ctx.inject(['mas.ui'], nested => registerPaths(nested, dataDir))
    ctx.on('mas/web-listening', ({ address, family, port }) => {
      const host = family === 'IPv6' ? `[${address}]` : address
      ctx.logger('webui').info(webUiListeningFormat, host, port)
    })
  } } }
}
