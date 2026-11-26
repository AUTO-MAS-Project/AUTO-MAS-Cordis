import { randomUUID } from 'node:crypto'
import type { Feature } from '../features.ts'
import type { Row, Store } from '../storage.ts'
import type { UiRegistry } from '../ui.ts'
import { signInCloudGenshin, validateComboToken, type CloudResult } from './cloud-genshin.ts'
import { CredentialVault, type EncryptedCredential } from './vault.ts'

const accountTable = 'community-accounts'
const resultTable = 'community-results'
const labels = { success: '成功', already: '已签到', failed: '失败', verification: '需要验证' }
const shanghai = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
type Account = Row & { name: string; enabled: boolean; credential: EncryptedCredential; dailyAt?: string; lastScheduledDay?: string }
type Result = Row & CloudResult & { day: string; time: string }
type AccountChange = { id?: string; name: string; credential?: string; enabled?: boolean }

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
  private sweeping?: Promise<boolean>

  constructor(dataDir: string, store: Store, request: typeof fetch = fetch, clock = () => new Date(), pause?: (signal: AbortSignal) => Promise<void>) {
    this.vault = new CredentialVault(dataDir)
    this.store = store
    this.request = request
    this.clock = clock
    this.pause = pause
  }

  private account(id: string): Account {
    const entry = this.store.get<Account>(accountTable, id)
    if (!entry) throw new Error('社区账号不存在')
    return entry
  }

  private mutable(id: string) {
    if (this.abort.signal.aborted) throw new Error('社区签到已停用')
    if (this.running.has(id) || this.updating.has(id)) throw new Error('该社区账号正在处理，请稍后重试')
  }

  private expose(account: Account) {
    const latest = this.store.get<Result>(resultTable, account.id)
    return {
      id: account.id, name: account.name, provider: '云原神', enabled: account.enabled,
      dailyAt: account.dailyAt, status: latest && labels[latest.status], time: latest?.time, message: latest?.message,
    }
  }

  list() {
    return this.store.list<Account>(accountTable).map(account => this.expose(account))
  }

  async save(input: AccountChange) {
    const name = input.name.trim()
    if (!name || name.length > 100) throw new Error('请输入不超过 100 个字符的称呼')
    const existing = input.id ? this.account(input.id) : undefined
    const id = existing?.id ?? randomUUID()
    this.mutable(id)
    this.updating.add(id)
    try {
      const replacement = input.credential ? validateComboToken(input.credential) : undefined
      const credential = replacement ? await this.vault.seal(id, replacement) : existing?.credential
      if (!credential) throw new Error('请输入云原神 combo token')
      this.abort.signal.throwIfAborted()
      return this.store.transaction(() => {
        if (replacement) this.store.remove(resultTable, id)
        const account = this.store.put<Account>(accountTable, { ...existing, id, name, enabled: input.enabled ?? existing?.enabled ?? true, credential })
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
    })
  }

  private async sign(account: Account, day: string): Promise<Result> {
    const credential = await this.vault.reveal(account.id, account.credential).catch(() => undefined)
    this.abort.signal.throwIfAborted()
    const outcome: CloudResult = credential ? await signInCloudGenshin(credential, this.abort.signal, this.request, this.pause)
      : { status: 'failed', message: '无法读取社区凭据，请重新配置' }
    this.abort.signal.throwIfAborted()
    return this.store.put<Result>(resultTable, { id: account.id, day, time: this.clock().toISOString(), ...outcome })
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
        || this.running.has(id) || this.updating.has(id)) continue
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
    this.abort.abort(new Error('社区签到已停用'))
    await Promise.allSettled([...this.running.values(), this.sweeping])
  }
}

export function createCommunityFeature(dataDir: string, publish: () => void = () => {}): Feature {
  return {
    id: 'community', name: '社区签到', description: '云原神每日签到与奖励记录',
    component: { inject: ['mas.ui', 'mas.store'], apply(ctx) {
      const ui = ctx.get('mas.ui') as UiRegistry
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
      const run = { id: 'community.run', label: '签到', result: true }
      const requiredId = (input: Record<string, unknown>) => {
        if (typeof input.id !== 'string' || !input.id.trim()) throw new Error('请输入账号 ID')
        return input.id.trim()
      }
      ui.scope(ctx, { id: 'community', title: '社区签到', icon: 'notifications', description: '管理云原神账号和签到结果', components: [
        { type: 'table', title: '云原神账号', query: 'community.list', rowActions: [run, { id: 'community.toggle', label: '切换启用' }], columns: [
          { key: 'name', label: '称呼' }, { key: 'enabled', label: '启用' }, { key: 'dailyAt', label: '每日签到时间' }, { key: 'status', label: '最近签到' },
          { key: 'time', label: '时间' }, { key: 'message', label: '结果' }, { key: 'id', label: '账号 ID' },
        ] },
        { type: 'form', title: '保存云原神账号', action: 'community.save', fields: [
          { key: 'id', label: '账号 ID（新增时留空）' }, { key: 'name', label: '称呼', required: true },
          { key: 'credential', label: '云原神 combo token', kind: 'password', hint: '输入由官方客户端签名的完整凭据。编辑时留空保留原值。' },
        ] },
        { type: 'form', title: '每日签到计划', action: 'community.schedule', fields: [
          { key: 'id', label: '账号 ID', required: true },
          { key: 'daily', label: '启用每日自动签到', kind: 'boolean' },
          { key: 'time', label: '签到时间（北京时间，HH:MM）', required: true, visibleWhen: { key: 'daily', equals: true },
            hint: '当日自动尝试一次。后端在设定时间后启动时会补跑。' },
        ] },
        { type: 'form', title: '删除签到账号', action: 'community.remove', fields: [
          { key: 'id', label: '账号 ID', required: true }, { key: 'confirmed', label: '确认删除账号与签到状态', kind: 'boolean' },
        ] },
      ] }, { 'community.list': () => community.list() }, {
        'community.save': input => community.save({
          id: typeof input.id === 'string' ? input.id.trim() : undefined,
          name: typeof input.name === 'string' ? input.name : '',
          credential: typeof input.credential === 'string' ? input.credential.trim() : undefined,
        }),
        'community.run': async input => {
          const result = await community.run(requiredId(input))
          return { status: labels[result.status], time: result.time, summary: result.message, gainSeconds: result.gainSeconds,
            message: result.status === 'failed' || result.status === 'verification' ? '已记录签到结果' : result.message }
        },
        'community.toggle': input => community.toggle(requiredId(input)),
        'community.schedule': input => community.schedule(requiredId(input), input.daily === true ? (typeof input.time === 'string' ? input.time.trim() : '') : undefined),
        'community.remove': input => {
          if (input.confirmed !== true) throw new Error('请确认删除社区签到账号')
          community.remove(requiredId(input))
        },
      })
    } },
  }
}
