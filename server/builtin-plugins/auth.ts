import { authConfig } from '../auth.ts'
import type { Feature, FeatureRuntime } from '../features.ts'

export default function createFeature({ auth }: FeatureRuntime): Feature {
  return { id: 'auth', name: '控制台认证', description: '使用账号和密码保护 Web 控制台', component: {
    Config: authConfig, inject: ['mas.storage-core'], provide: ['mas.auth'],
    apply(ctx) {
      ctx.provide('mas.auth', auth)
    },
  } }
}
