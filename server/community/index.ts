import { randomUUID } from 'node:crypto'
import type { Feature } from '../features.ts'
import type { Row, Store } from '../storage.ts'
import { cloudGenshinProvider } from './cloud-genshin.ts'
import { createMiyousheQrLogin, pollMiyousheQrLogin, type MiyousheQrChallenge } from './miyoushe-qr.ts'
import { discoverMiyousheRoles, miyousheProviders } from './miyoushe.ts'
import { communityPages } from './pages.ts'
import { ProviderError, signLabels, type CommunityMetric, type CommunityProvider, type CommunitySignResult } from './provider.ts'
import { renderQrSvgDataUrl } from './qrcode.ts'
import { createSklandQrLogin, pollSklandQrLogin, type SklandQrChallenge } from './skland-qr.ts'
import { discoverSklandRoles, sklandProviders } from './skland.ts'
import { CredentialVault, type EncryptedCredential } from './vault.ts'

const accountTable = 'community-accounts'
const userTable = 'community-users'
const credentialTable = 'community-credentials'
const resultTable = 'community-results'
const activityTable = 'community-activity'
const activityLabels = { success: '已获取', failed: '查询失败', verification: '需要验证', unavailable: '暂不可用' }
const availableChannels = [
  { id: 'cloud-genshin', title: '云原神', credentialHint: cloudGenshinProvider.credentialHint, profiles: [cloudGenshinProvider] },
  { id: 'miyoushe', title: '米游社', credentialHint: miyousheProviders[0].credentialHint, profiles: miyousheProviders },
  { id: 'skland', title: '森空岛', credentialHint: '提供已授权森空岛会话的 cred、signToken、dId（JSON）。', profiles: sklandProviders },
] as const
type Channel = typeof availableChannels[number]
const channelsById = new Map<string, Channel>(availableChannels.map(channel => [channel.id, channel]))
const channelsByProfile = new Map(availableChannels.flatMap(channel => channel.profiles.map(profile => [profile.id, channel] as const)))
const availableProfiles = availableChannels.flatMap(channel => channel.profiles)
const profilesById = new Map(availableProfiles.map(profile => [profile.id, profile]))
const shanghai = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
type CommunityUser = Row & { name: string }
type Credential = Row & { name: string; userId: string; channelId: string; credential: EncryptedCredential; implicit?: boolean }
type AccountFields = { name: string; enabled: boolean; profileId?: string; roleUid?: string; server?: string;
  dailyAt?: string; lastScheduledDay?: string }
type Account = Row & AccountFields & { userId: string; credentialId: string }
type LegacyAccount = Row & AccountFields & { userId?: string; credentialId?: string; credential?: EncryptedCredential }
type Result = Row & CommunitySignResult & { day: string; time: string }
export type ActivityRecord = Row & { status: keyof typeof activityLabels; time: string; snapshotTime?: string; message?: string; metrics: CommunityMetric[] }
type CredentialChange = { id?: string; userId?: string; channelId?: string; name: string; credential?: string }
type AccountChange = { id?: string; name: string; userId?: string; credentialId?: string; credential?: string; enabled?: boolean;
  profileId?: string; roleUid?: string; server?: string }
type QrChannelId = 'miyoushe' | 'skland'
type QrSession = {
  id: string
  channelId: QrChannelId
  credentialId?: string
  userId?: string
  name: string
  expiresAt: number
  challenge: MiyousheQrChallenge | SklandQrChallenge
  polling?: Promise<QrPollOutcome>
}
export type QrStartResult = { sessionId: string; channelId: QrChannelId; channel: string; qrImage: string; expiresAt: string }
export type QrPollOutcome =
  | { status: 'waiting' | 'scanned' | 'expired' | 'canceled'; message?: string }
  | { status: 'confirmed'; credentialId: string; credentialName: string; message: string }
const qrChannels = new Set<string>(['miyoushe', 'skland'])
const qrSessionTtlMs = 5 * 60 * 1000
const maxQrSessions = 16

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
  private readonly credentialUpdates = new Set<string>()
  private readonly running = new Map<string, Promise<Result>>()
  private readonly reading = new Map<string, Promise<ActivityRecord>>()
  private readonly qrSessions = new Map<string, QrSession>()
  private sweeping?: Promise<boolean>

  constructor(dataDir: string, store: Store, request: typeof fetch = fetch, clock = () => new Date(), pause?: (signal: AbortSignal) => Promise<void>) {
    this.vault = new CredentialVault(dataDir)
    this.store = store
    this.request = request
    this.clock = clock
    this.pause = pause
    const legacy = store.list<LegacyAccount>(accountTable).filter(account => !account.userId || !account.credentialId || account.credential)
    if (legacy.length) store.transaction(() => {
      for (const { credential, ...account } of legacy) {
        const userId = account.userId || account.id
        const credentialId = account.credentialId || account.id
        if (!store.get(userTable, userId)) store.put<CommunityUser>(userTable, { id: userId, name: account.name })
        if (credential && !store.get(credentialTable, credentialId)) {
          const profileId = account.profileId ?? cloudGenshinProvider.id
          const channelId = channelsByProfile.get(profileId)?.id ?? profileId
          // The previous vault encrypted this ciphertext with the game entry ID as its associated data.
          store.put<Credential>(credentialTable, { id: account.id, name: account.name, userId, channelId, credential })
          store.put<Account>(accountTable, { ...account, userId, credentialId: account.id })
        } else {
          store.put<Account>(accountTable, { ...account, userId, credentialId })
        }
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
    const credentialId = this.store.get<Account>(accountTable, id)?.credentialId
    if (this.roleBusy(id) || (credentialId && this.credentialUpdates.has(credentialId))) {
      throw new Error('该游戏角色或关联凭据正在处理，请稍后重试')
    }
  }

  private roleBusy(id: string) {
    return this.running.has(id) || this.updating.has(id) || this.reading.has(id)
  }

  private credentialRecord(id: string) {
    const credential = this.store.get<Credential>(credentialTable, id)
    if (!credential) throw new Error('社区凭据不存在')
    return credential
  }

  private rolesForCredential(id: string) {
    return this.store.list<Account>(accountTable).filter(account => account.credentialId === id)
  }

  private ensureCredentialAvailable(id: string) {
    if (this.credentialUpdates.has(id)) throw new Error('该社区凭据正在处理，请稍后重试')
  }

  private mutableCredential(id: string) {
    this.abort.signal.throwIfAborted()
    this.ensureCredentialAvailable(id)
    const attached = this.rolesForCredential(id)
    if (attached.some(account => this.roleBusy(account.id))) throw new Error('关联游戏角色正在处理，请稍后重试')
    return attached
  }

  private exposeCredential(credential: Credential, roleCount: number) {
    return {
      id: credential.id, userId: credential.userId, userName: this.store.get<CommunityUser>(userTable, credential.userId)?.name,
      name: credential.name, channelId: credential.channelId, channel: channelsById.get(credential.channelId)?.title ?? '暂不可用', roleCount,
    }
  }

  private expose(account: Account) {
    const latest = this.store.get<Result>(resultTable, account.id)
    const activity = this.store.get<ActivityRecord>(activityTable, account.id)
    const profile = profilesById.get(account.profileId ?? cloudGenshinProvider.id)
    const serverLabel = account.server
      ? (profile?.serverOptions?.find(option => option.value === account.server)?.label ?? account.server)
      : undefined
    return {
      id: account.id, name: account.name, userId: account.userId, userName: this.store.get<CommunityUser>(userTable, account.userId)?.name,
      credentialId: account.credentialId, credentialName: this.store.get<Credential>(credentialTable, account.credentialId)?.name,
      profileId: account.profileId ?? cloudGenshinProvider.id, game: profile?.title ?? '未知游戏',
      provider: profile?.platform ?? '暂不可用', roleUid: account.roleUid, server: account.server, serverLabel, enabled: Boolean(account.enabled),
      dailyAt: account.dailyAt, status: latest && signLabels[latest.status], time: latest?.time, message: latest?.message,
      canReadActivity: !!profile?.activity, activityStatus: activity ? activityLabels[activity.status] : undefined,
      activityTime: activity?.snapshotTime, activitySummary: activity?.metrics.map(metric => `${metric.label} ${metric.value}`).join(' · '),
    }
  }

  profiles() { return availableProfiles }

  channels() { return availableChannels }

  supportsQrLogin(channelId?: string): channelId is QrChannelId {
    return typeof channelId === 'string' && qrChannels.has(channelId)
  }

  private pruneQrSessions(nowMs = this.clock().getTime()) {
    for (const [id, session] of this.qrSessions) {
      if (session.expiresAt <= nowMs) this.qrSessions.delete(id)
    }
    while (this.qrSessions.size >= maxQrSessions) {
      const oldest = this.qrSessions.keys().next().value
      if (!oldest) break
      this.qrSessions.delete(oldest)
    }
  }

  async startQrLogin(input: { id?: string; userId?: string; channelId?: string; name?: string }): Promise<QrStartResult> {
    this.abort.signal.throwIfAborted()
    const existing = input.id !== undefined ? this.credentialRecord(input.id) : undefined
    const channelId = existing?.channelId ?? input.channelId
    if (!this.supportsQrLogin(channelId)) throw new Error('该社区渠道暂不支持扫码登录')
    const channel = channelsById.get(channelId)!
    const userId = existing?.userId ?? input.userId
    if (userId !== undefined && !this.store.get(userTable, userId)) throw new Error('社区用户不存在')
    const name = (input.name ?? existing?.name ?? channel.title).trim()
    if (!name || name.length > 100) throw new Error('请输入不超过 100 个字符的凭据备注')
    if (existing) this.mutableCredential(existing.id)

    const context = this.providerContext()
    const challenge = channelId === 'miyoushe'
      ? await createMiyousheQrLogin(context)
      : await createSklandQrLogin(context)
    this.abort.signal.throwIfAborted()
    const qrImage = renderQrSvgDataUrl(challenge.qrUrl)
    const nowMs = this.clock().getTime()
    this.pruneQrSessions(nowMs)
    const sessionId = randomUUID()
    const expiresAt = nowMs + qrSessionTtlMs
    this.qrSessions.set(sessionId, {
      id: sessionId, channelId, credentialId: existing?.id, userId, name, expiresAt, challenge,
    })
    return { sessionId, channelId, channel: channel.title, qrImage, expiresAt: new Date(expiresAt).toISOString() }
  }

  async pollQrLogin(sessionId: string): Promise<QrPollOutcome> {
    this.abort.signal.throwIfAborted()
    const session = this.qrSessions.get(sessionId)
    if (!session) return { status: 'expired', message: '扫码会话已失效，请重新生成二维码' }
    if (session.polling) return session.polling
    if (this.clock().getTime() > session.expiresAt) {
      this.qrSessions.delete(sessionId)
      return { status: 'expired', message: '二维码已过期，请重新生成' }
    }
    const task = (async (): Promise<QrPollOutcome> => {
      const context = this.providerContext()
      const outcome = session.channelId === 'miyoushe'
        ? await pollMiyousheQrLogin(context, session.challenge as MiyousheQrChallenge)
        : await pollSklandQrLogin(context, session.challenge as SklandQrChallenge)
      this.abort.signal.throwIfAborted()
      if (!this.qrSessions.has(sessionId)) return { status: 'canceled', message: '扫码会话已取消' }
      if (outcome.status !== 'confirmed') {
        if (outcome.status === 'expired' || outcome.status === 'canceled') this.qrSessions.delete(sessionId)
        return { status: outcome.status, ...(outcome.message ? { message: outcome.message } : {}) }
      }
      this.qrSessions.delete(sessionId)
      const saved = await this.saveCredential({
        id: session.credentialId,
        userId: session.userId,
        channelId: session.channelId,
        name: session.name,
        credential: outcome.credential,
      })
      return { status: 'confirmed', credentialId: saved.id, credentialName: saved.name, message: '扫码登录成功，凭据已加密保存' }
    })()
    session.polling = task
    try {
      return await task
    } finally {
      if (this.qrSessions.get(sessionId) === session) session.polling = undefined
    }
  }

  cancelQrLogin(sessionId: string) {
    this.qrSessions.delete(sessionId)
  }

  async syncCredentialRoles(credentialId: string) {
    this.abort.signal.throwIfAborted()
    const record = this.credentialRecord(credentialId)
    if (!this.supportsQrLogin(record.channelId)) throw new Error('该社区渠道暂不支持自动同步绑定角色')
    this.ensureCredentialAvailable(record.id)
    const secret = await this.vault.reveal(record.id, record.credential).catch(() => undefined)
    this.abort.signal.throwIfAborted()
    if (!secret) throw new Error('无法读取社区凭据，请重新配置')
    const context = this.providerContext()
    const { roles: discovered, updatedCredential } = record.channelId === 'miyoushe'
      ? await discoverMiyousheRoles(secret, context)
      : await discoverSklandRoles(secret, context)
    this.abort.signal.throwIfAborted()
    if (updatedCredential && updatedCredential !== secret) {
      await this.saveCredential({ id: record.id, name: record.name, credential: updatedCredential }).catch(() => undefined)
    }
    let added = 0
    let skipped = 0
    for (const role of discovered) {
      const duplicate = this.rolesForCredential(record.id).some(existing =>
        (existing.profileId ?? cloudGenshinProvider.id) === role.profileId
        && existing.roleUid === role.roleUid && existing.server === role.server)
      if (duplicate) {
        skipped++
        continue
      }
      await this.save({
        credentialId: record.id,
        profileId: role.profileId,
        roleUid: role.roleUid,
        server: role.server,
        name: role.name,
      })
      added++
    }
    const message = discovered.length === 0
      ? '未在官方接口查询到该凭据下已绑定的游戏角色'
      : added > 0
        ? `已同步 ${added} 个新角色${skipped ? `，跳过 ${skipped} 个已有角色` : ''}`
        : `已存在全部 ${skipped} 个绑定角色，无需重复添加`
    return { discovered: discovered.length, added, skipped, message }
  }

  credentials(userId?: string) {
    const counts = new Map<string, number>()
    for (const { credentialId } of this.store.list<Account>(accountTable)) counts.set(credentialId, (counts.get(credentialId) ?? 0) + 1)
    return this.store.list<Credential>(credentialTable)
      .filter(credential => userId === undefined || credential.userId === userId)
      .map(credential => this.exposeCredential(credential, counts.get(credential.id) ?? 0))
  }

  credential(id: string) {
    const credential = this.store.get<Credential>(credentialTable, id)
    return credential && this.exposeCredential(credential, this.rolesForCredential(id).length)
  }

  async saveCredential(input: CredentialChange) {
    const name = input.name.trim()
    if (!name || name.length > 100) throw new Error('请输入不超过 100 个字符的凭据备注')
    const existing = input.id !== undefined ? this.credentialRecord(input.id) : undefined
    const id = existing?.id ?? randomUUID()
    const owner = input.userId ?? existing?.userId
    const userId = owner ?? id
    const channel = channelsById.get(input.channelId ?? existing?.channelId ?? '')
    if (!channel) throw new Error('请选择支持的社区渠道')
    if (owner !== undefined && !this.store.get(userTable, owner)) throw new Error('社区用户不存在')
    const attached = this.mutableCredential(id)
    const channelChanged = existing !== undefined && channel.id !== existing.channelId
    if (existing && attached.length && (channelChanged || userId !== existing.userId)) {
      throw new Error('请先移除或重新关联该凭据下的游戏角色')
    }
    this.credentialUpdates.add(id)
    try {
      const replacement = input.credential ? channel.profiles[0].validateCredential(input.credential) : undefined
      if (channelChanged && !replacement) throw new Error('更换社区渠道时请填写相应的凭据')
      const credential = replacement ? await this.vault.seal(id, replacement) : existing?.credential
      if (!credential) throw new Error('请输入已授权的社区凭据')
      this.abort.signal.throwIfAborted()
      return this.store.transaction(() => {
        if (owner === undefined) this.store.put<CommunityUser>(userTable, { id: userId, name })
        else if (!this.store.get(userTable, owner)) throw new Error('社区用户不存在')
        return this.exposeCredential(this.store.put<Credential>(credentialTable, { id, userId, channelId: channel.id, name, credential }), attached.length)
      })
    } finally {
      this.credentialUpdates.delete(id)
    }
  }

  removeCredential(id: string) {
    this.credentialRecord(id)
    if (this.mutableCredential(id).length) throw new Error('请先移除或重新关联该凭据下的游戏角色')
    this.store.remove(credentialTable, id)
  }

  users() {
    const users = this.store.list<CommunityUser>(userTable)
    const summaries = new Map(users.map(({ id, name }) => [id, { id, name, credentialCount: 0, providers: new Set<string>() }]))
    for (const credential of this.store.list<Credential>(credentialTable)) {
      const summary = summaries.get(credential.userId)
      if (!summary) continue
      summary.credentialCount++
      const channel = channelsById.get(credential.channelId)
      if (channel) summary.providers.add(channel.title)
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

  private removeUnusedImplicitCredential(id: string) {
    const credential = this.store.get<Credential>(credentialTable, id)
    if (credential?.implicit && this.rolesForCredential(id).length === 0) this.store.remove(credentialTable, id)
  }

  async save(input: AccountChange) {
    const name = input.name.trim()
    if (!name || name.length > 100) throw new Error('请输入不超过 100 个字符的称呼')
    const existing = input.id !== undefined ? this.account(input.id) : undefined
    const id = existing?.id ?? randomUUID()
    const selected = input.credentialId !== undefined ? this.credentialRecord(input.credentialId) : undefined
    const owner = input.userId ?? selected?.userId ?? existing?.userId
    if (owner !== undefined && !this.store.get(userTable, owner)) throw new Error('社区用户不存在')
    const userId = owner ?? id
    this.mutable(id)
    if (selected) this.ensureCredentialAvailable(selected.id)
    this.updating.add(id)
    let lockingCredential: string | undefined
    try {
      const previousProfile = existing?.profileId ?? cloudGenshinProvider.id
      const selectedChannel = selected && channelsById.get(selected.channelId)
      const selectedProfile = selectedChannel?.profiles.length === 1 ? selectedChannel.profiles[0].id : undefined
      const profile = profileFor(input.profileId ?? (existing ? previousProfile : selectedProfile))
      const channel = channelsByProfile.get(profile.id)!
      const changingProfile = !!existing && profile.id !== previousProfile
      const isCloud = channel.id === 'cloud-genshin'
      const roleUid = isCloud ? undefined : (input.roleUid?.trim() ?? (changingProfile ? undefined : existing?.roleUid)) || undefined
      const server = isCloud ? undefined : (input.server?.trim() ?? (changingProfile ? undefined : existing?.server)) || undefined
      if ((profile.roleRequired || roleUid) && !/^\d{1,32}$/u.test(roleUid ?? '')) throw new Error('请输入有效的游戏角色 UID')
      if ((profile.serverRequired || server) && !/^[\w-]{1,40}$/u.test(server ?? '')) throw new Error('请输入有效的服务器标识')
      profile.validateRole?.({ roleUid, server })
      if (selected && input.credential) throw new Error('已有凭据请在社区凭据页面更新')

      const previous = existing && this.store.get<Credential>(credentialTable, existing.credentialId)
      const replacement = input.credential ? profile.validateCredential(input.credential) : undefined
      let credential = selected ?? previous
      let credentialChange: Credential | undefined
      if (replacement) {
        const reusable = previous?.implicit && this.rolesForCredential(previous.id).every(role => role.id === id) ? previous : undefined
        const credentialId = reusable?.id ?? (existing ? randomUUID() : id)
        if (reusable) {
          lockingCredential = reusable.id
          this.credentialUpdates.add(lockingCredential)
        }
        const sealed = await this.vault.seal(credentialId, replacement)
        credential = credentialChange = { id: credentialId, userId, name: reusable?.name ?? name, channelId: channel.id, credential: sealed, implicit: true }
      }
      if (!credential) throw new Error('请选择或填写已授权的社区凭据')
      if (credential.channelId !== channel.id) throw new Error('所选凭据不支持该游戏的社区渠道')
      if (credential.userId !== userId) {
        if (selected || this.rolesForCredential(credential.id).some(role => role.id !== id)) {
          throw new Error('请选择目标用户自己的同渠道社区凭据')
        }
        credentialChange = { ...credential, userId }
      }
      const credentialId = credential.id
      const changedTarget = changingProfile || roleUid !== existing?.roleUid || server !== existing?.server
      this.abort.signal.throwIfAborted()
      return this.store.transaction(() => {
        if (owner !== undefined) {
          if (!this.store.get(userTable, userId)) throw new Error('社区用户不存在')
        } else {
          this.store.put<CommunityUser>(userTable, { id: userId, name })
        }
        const duplicate = this.rolesForCredential(credentialId).some(role => role.id !== id && (role.profileId ?? cloudGenshinProvider.id) === profile.id
          && (isCloud || role.roleUid === roleUid && role.server === server))
        if (duplicate) throw new Error('该凭据已添加同一个游戏角色')
        if (credentialChange) this.store.put<Credential>(credentialTable, credentialChange)
        if (changedTarget) {
          this.store.remove(resultTable, id)
          this.store.remove(activityTable, id)
        }
        const account = this.store.put<Account>(accountTable, { ...existing, id, userId, credentialId, name, profileId: profile.id, roleUid,
          server, enabled: input.enabled ?? existing?.enabled ?? true,
          lastScheduledDay: changedTarget ? undefined : existing?.lastScheduledDay })
        return this.expose(account)
      })
    } finally {
      if (lockingCredential) this.credentialUpdates.delete(lockingCredential)
      this.updating.delete(id)
    }
  }

  toggle(id: string, enabled?: boolean) {
    this.mutable(id)
    const account = this.account(id)
    return this.expose(this.store.put<Account>(accountTable, { ...account, enabled: enabled ?? !account.enabled }))
  }

  schedule(id: string, time?: string) {
    if (time !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('请输入 24 小时制时间，例如 09:15')
    this.mutable(id)
    const account = this.account(id)
    return this.expose(this.store.put<Account>(accountTable, { ...account, dailyAt: time }))
  }

  remove(id: string) {
    this.mutable(id)
    const account = this.account(id)
    this.store.transaction(() => {
      this.store.remove(accountTable, id)
      this.store.remove(resultTable, id)
      this.store.remove(activityTable, id)
      this.removeUnusedImplicitCredential(account.credentialId)
    })
  }

  private async target(account: Account) {
    const record = this.store.get<Credential>(credentialTable, account.credentialId)
    const profileId = account.profileId ?? cloudGenshinProvider.id
    if (!record || record.userId !== account.userId || channelsByProfile.get(profileId)?.id !== record.channelId) {
      throw new ProviderError('该游戏角色尚未关联有效的社区凭据', 'unavailable')
    }
    const credential = await this.vault.reveal(record.id, record.credential).catch(() => undefined)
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
        || this.roleBusy(id) || this.credentialUpdates.has(account.credentialId)) continue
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
    const qrPolls = [...this.qrSessions.values()].map(session => session.polling).filter(Boolean)
    this.qrSessions.clear()
    await Promise.allSettled([...this.running.values(), ...this.reading.values(), this.sweeping, ...qrPolls])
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
      communityPages(ctx, community, publish)
    } },
  }
}
