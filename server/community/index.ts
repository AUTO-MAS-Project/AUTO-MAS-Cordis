import { randomUUID } from 'node:crypto'
import type { Feature } from '../features.ts'
import type { Row, Store } from '../storage.ts'
import { cloudGenshinProvider } from './cloud-genshin.ts'
import { miyousheProviders } from './miyoushe.ts'
import { communityPages } from './pages.ts'
import { ProviderError, signLabels, type CommunityMetric, type CommunityProvider, type CommunitySignResult } from './provider.ts'
import { sklandProviders } from './skland.ts'
import { CredentialVault, type EncryptedCredential } from './vault.ts'

const accountTable = 'community-accounts'
const userTable = 'community-users'
const resultTable = 'community-results'
const activityTable = 'community-activity'
const activityLabels = { success: '已获取', failed: '查询失败', verification: '需要验证', unavailable: '暂不可用' }
const availableProfiles: readonly CommunityProvider[] = [cloudGenshinProvider, ...miyousheProviders, ...sklandProviders]
const profilesById = new Map(availableProfiles.map(profile => [profile.id, profile]))
const shanghai = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
type CommunityUser = Row & { name: string }
type Account = Row & { name: string; userId: string; enabled: boolean; credential: EncryptedCredential; profileId?: string; roleUid?: string; server?: string;
  dailyAt?: string; lastScheduledDay?: string }
type Result = Row & CommunitySignResult & { day: string; time: string }
export type ActivityRecord = Row & { status: keyof typeof activityLabels; time: string; snapshotTime?: string; message?: string; metrics: CommunityMetric[] }
type AccountChange = { id?: string; name: string; userId?: string; credential?: string; enabled?: boolean; profileId?: string; roleUid?: string; server?: string }

function profileFor(id = cloudGenshinProvider.id) {
  const profile = profilesById.get(id)
  if (!profile) throw new Error('该游戏社区暂不支持')
  return profile
}

function providerClock(now: Date) {
  const parts = Object.fromEntries(shanghai.formatToParts(now).map(({ type, value }) => [type, value]))
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` }
}

export class CommunitySignIn {
  private readonly vault: CredentialVault
  private readonly store: Store
  private readonly request: typeof fetch
  private readonly clock: () => Date
  private readonly pause?: (signal: AbortSignal) => Promise<void>
  private readonly abort = new AbortController()
  private readonly updating = new Set<string>()
  private readonly running = new Map<string, Promise<Result>>()
  private readonly reading = new Map<string, Promise<ActivityRecord>>()
  private sweeping?: Promise<boolean>

  constructor(dataDir: string, store: Store, request: typeof fetch = fetch, clock = () => new Date(), pause?: (signal: AbortSignal) => Promise<void>) {
    this.vault = new CredentialVault(dataDir)
    this.store = store
    this.request = request
    this.clock = clock
    this.pause = pause
    const legacy = store.list<Account>(accountTable).filter(account => !account.userId)
    if (legacy.length) store.transaction(() => {
      for (const account of legacy) {
        if (!store.get(userTable, account.id)) store.put<CommunityUser>(userTable, { id: account.id, name: account.name })
        store.put<Account>(accountTable, { ...account, userId: account.id })
      }
    })
  }

  private account(id: string): Account {
    const entry = this.store.get<Account>(accountTable, id)
    if (!entry) throw new Error('社区账号不存在')
    return entry
  }

  private mutable(id: string) {
    if (this.abort.signal.aborted) throw new Error('游戏社区已停用')
    if (this.running.has(id) || this.updating.has(id) || this.reading.has(id)) throw new Error('该社区账号正在处理，请稍后重试')
  }

  private expose(account: Account) {
    const latest = this.store.get<Result>(resultTable, account.id)
    const activity = this.store.get<ActivityRecord>(activityTable, account.id)
    const profile = profilesById.get(account.profileId ?? cloudGenshinProvider.id)
    return {
      id: account.id, name: account.name, userId: account.userId, userName: this.store.get<CommunityUser>(userTable, account.userId)?.name,
      profileId: account.profileId ?? cloudGenshinProvider.id, game: profile?.title ?? '未知游戏',
      provider: profile?.platform ?? '暂不可用', roleUid: account.roleUid, server: account.server, enabled: account.enabled,
      dailyAt: account.dailyAt, status: latest && signLabels[latest.status], time: latest?.time, message: latest?.message,
      canReadActivity: !!profile?.activity, activityStatus: activity ? activityLabels[activity.status] : undefined,
      activityTime: activity?.snapshotTime, activitySummary: activity?.metrics.map(metric => `${metric.label} ${metric.value}`).join(' · '),
    }
  }

  profiles() { return availableProfiles }

  users() {
    const users = this.store.list<CommunityUser>(userTable)
    const summaries = new Map(users.map(({ id, name }) => [id, { id, name, credentialCount: 0, providers: new Set<string>() }]))
    for (const account of this.store.list<Account>(accountTable)) {
      const summary = summaries.get(account.userId)
      if (!summary) continue
      summary.credentialCount++
      const provider = profilesById.get(account.profileId ?? cloudGenshinProvider.id)
      if (provider) summary.providers.add(provider.platform)
    }
    return [...summaries.values()].map(summary => ({ ...summary, providers: [...summary.providers] }))
  }

  user(id: string) {
    return this.users().find(user => user.id === id)
  }

  saveUser(input: { id?: string; name: string }) {
    this.abort.signal.throwIfAborted()
    const name = input.name.trim()
    if (!name || name.length > 100) throw new Error('请输入不超过 100 个字符的用户称呼')
    if (input.id !== undefined && !this.store.get(userTable, input.id)) throw new Error('社区用户不存在')
    const id = input.id ?? randomUUID()
    this.store.put<CommunityUser>(userTable, { id, name })
    return this.user(id)!
  }

  removeUser(id: string) {
    this.abort.signal.throwIfAborted()
    const user = this.user(id)
    if (!user) throw new Error('社区用户不存在')
    if (user.credentialCount) throw new Error('请先移动或删除该用户的社区凭据')
    this.store.remove(userTable, id)
  }

  list() {
    return this.store.list<Account>(accountTable).map(account => this.expose(account))
  }

  async save(input: AccountChange) {
    const name = input.name.trim()
    if (!name || name.length > 100) throw new Error('请输入不超过 100 个字符的称呼')
    const existing = input.id ? this.account(input.id) : undefined
    const id = existing?.id ?? randomUUID()
    const owner = input.userId ?? existing?.userId
    if (owner !== undefined && !this.store.get(userTable, owner)) throw new Error('社区用户不存在')
    const userId = owner ?? id
    this.mutable(id)
    this.updating.add(id)
    try {
      const previousProfile = existing?.profileId ?? cloudGenshinProvider.id
      const profile = profileFor(input.profileId ?? previousProfile)
      const changingProfile = !!existing && profile.id !== previousProfile
      const roleUid = input.roleUid?.trim() ?? (changingProfile ? undefined : existing?.roleUid)
      const server = input.server?.trim() ?? (changingProfile ? undefined : existing?.server)
      if ((profile.roleRequired || roleUid) && !/^\d{1,32}$/u.test(roleUid ?? '')) throw new Error('请输入有效的游戏角色 UID')
      if ((profile.serverRequired || server) && !/^[\w-]{1,40}$/u.test(server ?? '')) throw new Error('请输入有效的服务器标识')
      profile.validateRole?.({ roleUid, server })
      const replacement = input.credential ? profile.validateCredential(input.credential) : undefined
      if (changingProfile && !replacement) throw new Error('更换游戏时请填写相应的社区凭据')
      const credential = replacement ? await this.vault.seal(id, replacement) : existing?.credential
      if (!credential) throw new Error('请输入已授权的社区凭据')
      const changedTarget = !!replacement || changingProfile || (roleUid || undefined) !== existing?.roleUid || (server || undefined) !== existing?.server
      this.abort.signal.throwIfAborted()
      return this.store.transaction(() => {
        if (owner !== undefined) {
          if (!this.store.get(userTable, userId)) throw new Error('社区用户不存在')
        } else {
          this.store.put<CommunityUser>(userTable, { id: userId, name })
        }
        if (changedTarget) {
          this.store.remove(resultTable, id)
          this.store.remove(activityTable, id)
        }
        const account = this.store.put<Account>(accountTable, { ...existing, id, userId, name, profileId: profile.id, roleUid: roleUid || undefined,
          server: server || undefined, enabled: input.enabled ?? existing?.enabled ?? true, credential,
          lastScheduledDay: changedTarget ? undefined : existing?.lastScheduledDay })
        return this.expose(account)
      })
    } finally {
      this.updating.delete(id)
    }
  }

  toggle(id: string) {
    this.mutable(id)
    const account = this.account(id)
    return this.expose(this.store.put<Account>(accountTable, { ...account, enabled: !account.enabled }))
  }

  schedule(id: string, time?: string) {
    if (time !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('请输入 24 小时制时间，例如 09:15')
    this.mutable(id)
    const account = this.account(id)
    return this.expose(this.store.put<Account>(accountTable, { ...account, dailyAt: time }))
  }

  remove(id: string) {
    this.mutable(id)
    this.account(id)
    this.store.transaction(() => {
      this.store.remove(accountTable, id)
      this.store.remove(resultTable, id)
      this.store.remove(activityTable, id)
    })
  }

  private async target(account: Account) {
    const credential = await this.vault.reveal(account.id, account.credential).catch(() => undefined)
    this.abort.signal.throwIfAborted()
    if (!credential) throw new ProviderError('无法读取社区凭据，请重新配置', 'unavailable')
    return { credential, roleUid: account.roleUid, server: account.server }
  }

  private providerContext() {
    return { request: this.request, signal: this.abort.signal, now: this.clock(), pause: this.pause }
  }

  private async sign(account: Account, day: string): Promise<Result> {
    let outcome: CommunitySignResult
    try {
      const profile = profileFor(account.profileId)
      outcome = await profile.sign(await this.target(account), this.providerContext())
    } catch (error) {
      const known = error instanceof ProviderError
      outcome = { status: known && error.status === 'verification' ? 'verification' : 'failed',
        message: known ? error.message : '社区签到失败，请检查账号配置和网络' }
    }
    this.abort.signal.throwIfAborted()
    return this.store.put<Result>(resultTable, { id: account.id, day, time: this.clock().toISOString(), ...outcome })
  }

  activity(id: string) {
    this.account(id)
    return this.store.get<ActivityRecord>(activityTable, id)
  }

  async refreshActivity(id: string) {
    const pending = this.reading.get(id)
    if (pending) return pending
    this.mutable(id)
    const account = this.account(id)
    if (!account.enabled) throw new Error('该社区账号已停用')
    const profile = profileFor(account.profileId)
    if (!profile.activity) throw new Error('该游戏的社区接口暂不提供游戏内信息')
    const action = this.readActivity(account, profile.activity)
    this.reading.set(id, action)
    try { return await action } finally { this.reading.delete(id) }
  }

  private async readActivity(account: Account, read: NonNullable<CommunityProvider['activity']>): Promise<ActivityRecord> {
    const previous = this.activity(account.id)
    let result: Pick<ActivityRecord, 'status' | 'snapshotTime' | 'metrics' | 'message'>
    try {
      const metrics = await read(await this.target(account), this.providerContext())
      if (!metrics.length) throw new ProviderError('上游没有返回该角色的游戏内信息', 'unavailable')
      result = { status: 'success', snapshotTime: this.clock().toISOString(), metrics }
    } catch (error) {
      result = { status: error instanceof ProviderError ? error.status : 'failed', snapshotTime: previous?.snapshotTime,
        metrics: previous?.metrics ?? [], message: error instanceof ProviderError ? error.message : '刷新游戏内信息失败，请检查账号配置和网络' }
    }
    this.abort.signal.throwIfAborted()
    return this.store.put<ActivityRecord>(activityTable, { ...result, id: account.id, time: this.clock().toISOString() })
  }

  async run(id: string): Promise<Result> {
    const pending = this.running.get(id)
    if (pending) return pending
    this.mutable(id)
    const account = this.account(id)
    if (!account.enabled) throw new Error('该社区账号已停用')
    const { day } = providerClock(this.clock())
    const latest = this.store.get<Result>(resultTable, id)
    if (latest?.day === day && ['success', 'already'].includes(latest.status)) {
      return { ...latest, status: 'already', message: '该账号当天已完成签到' }
    }
    const action = this.sign(account, day)
    this.running.set(id, action)
    try {
      return await action
    } finally {
      this.running.delete(id)
    }
  }

  private async scheduleDue(): Promise<boolean> {
    let changed = false
    for (const { id } of this.store.list<Account>(accountTable)) {
      if (this.abort.signal.aborted) break
      const account = this.store.get<Account>(accountTable, id)
      const { day, time } = providerClock(this.clock())
      if (!account?.enabled || !account.dailyAt || time < account.dailyAt || account.lastScheduledDay === day
        || this.running.has(id) || this.updating.has(id) || this.reading.has(id)) continue
      this.store.put<Account>(accountTable, { ...account, lastScheduledDay: day })
      changed = true
      await this.run(id)
    }
    return changed
  }

  async tickSchedule() {
    if (this.abort.signal.aborted) return false
    if (this.sweeping) return this.sweeping
    const sweep = this.scheduleDue()
    this.sweeping = sweep
    try {
      return await sweep
    } finally {
      this.sweeping = undefined
    }
  }

  async close() {
    this.abort.abort(new Error('游戏社区已停用'))
    await Promise.allSettled([...this.running.values(), ...this.reading.values(), this.sweeping])
  }
}

export function createCommunityFeature(dataDir: string, publish: () => void = () => {}): Feature {
  return {
    id: 'community', name: '游戏社区', description: '多游戏签到、体力与日常进度',
    component: { inject: ['mas.ui', 'mas.store'], apply(ctx) {
      const community = new CommunitySignIn(dataDir, ctx.get('mas.store') as Store)
      ctx.effect(() => {
        let stopped = false
        const tick = () => void community.tickSchedule().then(changed => {
          if (changed && !stopped) publish()
        }).catch(() => {
          if (!stopped) ctx.logger.warn('无法完成社区签到调度')
        })
        const timer = setInterval(tick, 30000)
        timer.unref()
        tick()
        return async () => { stopped = true; clearInterval(timer); await community.close() }
      })
      communityPages(ctx, community)
    } },
  }
}
