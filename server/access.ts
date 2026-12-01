import { primaryAccountId, type AuthIdentity, type WebAuth } from './auth.ts'
import type { Row, Store } from './storage.ts'

export type AccessPrincipal = { role: 'admin' | 'user'; userId?: string; username?: string }
export type AccessRequirement = { routeId?: string; scriptId?: string }
export type HostedGrant = { scriptId: string; runNow: boolean }

type Grants = Row & { hosted: HostedGrant[]; routes: string[] }
const collection = 'access-grants'

function checkId(id: string) {
  if (typeof id !== 'string' || !id.trim() || id !== id.trim()) throw new Error('授权标识无效')
}

export class AccessService {
  private disposed = false
  private readonly store: Store
  private readonly auth: WebAuth
  private readonly changed: () => void

  constructor(store: Store, auth: WebAuth, changed: () => void = () => {}) {
    this.store = store
    this.auth = auth
    this.changed = changed
  }

  principal(identity?: AuthIdentity): AccessPrincipal | undefined {
    if (this.disposed || !identity) return
    if (identity.kind === 'trusted') return { role: 'admin' }
    if (!this.auth.isEnabled()) return
    const account = this.auth.account(identity.userId)
    if (account?.enabled && account.username === identity.username) {
      return { role: account.id === primaryAccountId ? 'admin' : 'user', userId: account.id, username: account.username }
    }
  }

  allows(principal: AccessPrincipal | undefined, requirement?: AccessRequirement): boolean {
    if (this.disposed || !principal) return false
    if (principal.role === 'admin') {
      return principal.userId === undefined || (principal.userId === primaryAccountId && this.activeAccount(principal.userId, principal.username))
    }
    const { userId, username } = principal
    if (!requirement || !userId || userId === primaryAccountId || !this.activeAccount(userId, username)) return false
    const grants = this.store.get<Grants>(collection, userId)
    return (requirement.routeId === undefined || !!grants?.routes.includes(requirement.routeId)) &&
      (requirement.scriptId === undefined || !!grants?.hosted.some(grant => grant.scriptId === requirement.scriptId))
  }

  canRun(userId: string, scriptId: string): boolean {
    if (this.disposed || userId === primaryAccountId || !this.activeAccount(userId)) return false
    return this.listHostedGrants(userId).some(grant => grant.scriptId === scriptId && grant.runNow === true)
  }

  listHostedGrants(userId: string): HostedGrant[] {
    return this.disposed ? [] : this.store.get<Grants>(collection, userId)?.hosted ?? []
  }

  listRouteGrants(userId: string): string[] {
    return this.disposed ? [] : this.store.get<Grants>(collection, userId)?.routes ?? []
  }

  setHostedGrant(userId: string, scriptId: string, grant: { runNow: boolean } | null): void {
    checkId(scriptId)
    if (grant !== null && typeof grant?.runNow !== 'boolean') throw new Error('立即运行权限必须是布尔值')
    const data = this.editableGrants(userId)
    const i = data.hosted.findIndex(item => item.scriptId === scriptId)
    if (grant === null) {
      if (i === -1) return
      data.hosted.splice(i, 1)
    } else if (i === -1) {
      data.hosted.push({ scriptId, runNow: grant.runNow })
    } else {
      if (data.hosted[i].runNow === grant.runNow) return
      data.hosted[i].runNow = grant.runNow
    }
    this.save(data)
  }

  setRouteGrant(userId: string, routeId: string, allowed: boolean): void {
    checkId(routeId)
    if (typeof allowed !== 'boolean') throw new Error('页面访问权限必须是布尔值')
    const data = this.editableGrants(userId)
    const i = data.routes.indexOf(routeId)
    if (allowed === (i !== -1)) return
    if (allowed) data.routes.push(routeId)
    else data.routes.splice(i, 1)
    this.save(data)
  }

  dispose() { this.disposed = true }

  private activeAccount(id: string, username?: string): boolean {
    if (!this.auth.isEnabled()) return false
    const account = this.auth.account(id)
    return !!account?.enabled && (username === undefined || account.username === username)
  }

  private editableGrants(userId: string): Grants {
    if (this.disposed) throw new Error('访问权限服务已停用')
    if (userId === primaryAccountId || !this.auth.account(userId)) throw new Error('普通用户不存在')
    return this.store.get<Grants>(collection, userId) ?? { id: userId, hosted: [], routes: [] }
  }

  private save(data: Grants) {
    if (data.hosted.length || data.routes.length) this.store.put(collection, data)
    else this.store.remove(collection, data.id)
    this.changed()
  }
}
