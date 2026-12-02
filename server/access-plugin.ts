import type { Context } from 'cordis'
import { AccessService } from './access.ts'
import { registerAccessPages } from './access-pages.ts'
import type { WebAuth } from './auth.ts'
import { store, ui } from './features.ts'
import { registerHostedAccess } from './hosted-access.ts'

export function registerAccess(ctx: Context, changed: () => void, lifecycleChanged: () => void) {
  ctx.inject(['mas.auth', 'mas.storage-core'], scope => {
    const auth = scope.get('mas.auth') as WebAuth
    const access = new AccessService(store(scope), auth, changed)
    scope.provide('mas.access', access)
    scope.effect(() => {
      lifecycleChanged()
      return () => {
        access.dispose()
        lifecycleChanged()
      }
    })
  })
  ctx.inject(['mas.auth', 'mas.access', 'mas.ui', 'mas.storage-core'], scope => {
    if (ui(scope).supportsDelegatedAccess) registerAccessPages(scope)
  })
  ctx.inject(['mas.access', 'mas.ui', 'mas.storage-core', 'mas.scripts'], scope => {
    if (ui(scope).supportsDelegatedAccess) registerHostedAccess(scope)
  })
  ctx.inject(['mas.ui'], scope => {
    scope.effect(() => {
      lifecycleChanged()
      return lifecycleChanged
    })
  })
}
