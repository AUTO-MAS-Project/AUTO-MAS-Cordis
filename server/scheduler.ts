import { forAccount, Runner, targetsFor, type Account, type Script } from './execution.ts'
import { localTimePattern, queueItems, queueTriggers, runsOnWeekday, type DailySlot, type Queue, type QueueItem } from './queue-config.ts'
import type { ScriptManager } from './script-manager.ts'
import { Store, type Row } from './storage.ts'

export type { Queue } from './queue-config.ts'

export type RunScope = {
  startAtItemId?: string; itemIds?: string[]; accountsByItem?: Map<string, string[]>
  startAt?: string; scriptIds?: string[]; accounts?: Map<string, string[]>
}
export type QueueRunTrigger = 'manual' | 'startup' | 'daily' | 'interval'
type DispatchContext = { now: Date; triggers: QueueRunTrigger[]; reserve?: () => void }

export type QueueIssue = { kind: 'script' | 'adapter' | 'emulator' | 'game'; message: string; targetId?: string }
type PlannedScript = { item: QueueItem; name: string; targets: Script[]; issue?: string; skipped?: string }
type PreflightStatus = 'ready' | 'blocked' | 'skipped'
type PreflightRow = { itemId: string; scriptId: string; name: string; status: PreflightStatus; statusLabel: string; reason: string; accountId?: string; accountName?: string }
export type QueueResult = { itemId?: string; scriptId: string; status: string; id?: string; error?: string; stage?: string; accountId?: string }
type QueueProgress = { started: string; finished?: string; triggers?: QueueRunTrigger[]; results: QueueResult[] }
type ScheduleState = Row & { startupDay?: string; dailySlots?: string[]; intervalStarted?: number; intervalResetAt?: number; started?: number; slot?: string }

const minute = 60_000
const timedGrace = 10 * minute
const localDay = (now: Date) => `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`
const wallTime = (now: Date) => Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds())

function dueDailySlots(slots: DailySlot[], now: Date, previous: Date | undefined, consumed: string[]): string[] {
  const current = wallTime(now)
  const floor = Math.floor(current / minute) * minute
  const elapsed = previous ? now.getTime() - previous.getTime() : Number.POSITIVE_INFINITY
  const since = previous && elapsed >= 0 ? Math.min(wallTime(previous), floor - 1) : floor - 1
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  const days = [new Date(today - 24 * 60 * minute), new Date(today)]
  return [...new Set(days.flatMap(day => slots.flatMap(slot => {
    if (!slot.enabled || !localTimePattern.test(slot.time) || !runsOnWeekday(slot.weekdays, day.getUTCDay())) return []
    const [hours, minutes] = slot.time.split(':').map(Number)
    const planned = day.getTime() + (hours * 60 + minutes) * minute
    const key = `${day.getUTCFullYear()}-${day.getUTCMonth() + 1}-${day.getUTCDate()}:${slot.time}`
    return planned > since && planned <= current && Math.min(current - planned, elapsed) <= timedGrace && !consumed.includes(key) ? [key] : []
  })))]
}

class QueuePreflightError extends Error {
  readonly blocked: PreflightRow[]

  constructor(blocked: PreflightRow[]) {
    const details = blocked.map(row => `${row.name}${row.accountName ? ` · ${row.accountName}` : ''}：${row.reason}`).join('；')
    super(details ? `队列执行预检未通过：${details}` : '队列没有可执行的托管')
    this.blocked = blocked
  }
}

export class Scheduler {
  readonly supportsGuardedManualStart = true
  private store: Store
  private runner: Runner
  private scripts?: ScriptManager
  private readonly validateTarget?: (script: Script) => void
  private readonly deferStartup?: (queue: Queue, resume: () => void, fail: (reason: string) => void) => (() => void) | undefined
  private readonly pendingStartups = new Map<string, () => void>()
  private active = new Map<string, { done: Promise<void>; controller: AbortController; progress: QueueProgress }>()
  private closing = false
  private startup: boolean
  private startupExclusions: Set<string>
  private previousTick?: Date
  private readonly changed: () => void

  constructor(store: Store, runner: Runner, options: { startupQueues?: 'enabled' | 'skip'; excludedStartupQueues?: string[]; scripts?: ScriptManager; changed?: () => void;
    validateTarget?: (script: Script) => void; deferStartup?: Scheduler['deferStartup'] } = {}) {
    this.store = store
    this.runner = runner
    this.scripts = options.scripts
    this.validateTarget = options.validateTarget
    this.deferStartup = options.deferStartup
    this.startup = options.startupQueues !== 'skip'
    this.startupExclusions = new Set(options.excludedStartupQueues)
    this.changed = options.changed ?? (() => {})
  }

  configurationIssues(script: Script): QueueIssue[] {
    const issues: QueueIssue[] = []
    const registered = this.runner.adapters().includes(script.adapter)
    if (!registered) issues.push({ kind: 'adapter', message: script.adapter === 'legacy'
      ? '从旧 MAS 导入，尚未配置执行插件。' : `执行插件 ${script.adapter} 未加载。请检查插件状态。` })
    if (script.enabled === false) issues.push({ kind: 'script', message: '托管已停用。请在配置中开启「允许调度执行」。' })
    return issues.concat((this.scripts?.configurationIssues(script) ?? []).filter(issue => registered || issue.kind !== 'adapter'))
  }

  private plan(queue: Queue, scope: RunScope, now: Date): PlannedScript[] {
    const items = queueItems(queue)
    const start = scope.startAtItemId ? items.findIndex(item => item.id === scope.startAtItemId)
      : scope.startAt ? items.findIndex(item => item.scriptId === scope.startAt) : 0
    if (start < 0) throw new Error('运行起点已经不存在')
    if (scope.itemIds?.some(id => !items.some(item => item.id === id))) throw new Error('所选项目不属于当前队列')
    if (scope.scriptIds?.some(id => !items.some(item => item.scriptId === id))) throw new Error('所选托管不属于当前队列')
    return items.slice(start).filter(item => (!scope.itemIds || scope.itemIds.includes(item.id)) &&
      (!scope.scriptIds || scope.scriptIds.includes(item.scriptId))).map(item => {
      const { scriptId } = item
      const script = this.scripts ? this.scripts.get(scriptId) : this.store.get<Script>('scripts', scriptId)
      const entry = { item, name: script?.name ?? scriptId, targets: [] as Script[] }
      if (!runsOnWeekday(item.weekdays, now.getDay())) return { ...entry, skipped: '此队列项今天不执行。' }
      if (!script) return { ...entry, issue: '托管已不存在，请编辑队列。' }
      const selected = scope.accountsByItem?.get(item.id) ?? scope.accounts?.get(scriptId)
      if (selected && !selected.length) return { ...entry, skipped: '本次未选择账号。' }
      const issues = this.configurationIssues(script)
      if (script.enabled === false && !scope.scriptIds && !scope.itemIds) return { ...entry, skipped: issues.map(issue => issue.message).join(' ') }
      if (issues.length) return { ...entry, issue: issues.map(issue => issue.message).join(' ') }
      try {
        entry.targets = this.selectedAccounts(script, selected).map(target => queue.executionTarget
          ? { ...target, executionTarget: queue.executionTarget } : target)
      } catch (error) {
        return { ...entry, issue: error instanceof Error ? error.message : '无法读取账号范围。' }
      }
      return entry.targets.length ? entry : { ...entry, issue: '没有启用的账号。' }
    })
  }

  private selectedAccounts(script: Script, selected?: string[]): Script[] {
    if (this.scripts) return this.scripts.targetsFor(script, selected)
    if (!selected) return targetsFor(this.store, script)
    const available = this.store.list<Account>('accounts').filter(account => account.scriptId === script.id && account.enabled !== false)
    if (selected.some(id => !available.some(account => account.id === id))) throw new Error(`托管 ${script.name} 的账号范围已经失效`)
    return available.filter(account => selected.includes(account.id)).map(account => forAccount(this.store, script, account))
  }

  private row(entry: PlannedScript, status: PreflightStatus, reason = '', target?: Script): PreflightRow {
    const accountId = typeof target?.accountId === 'string' ? target.accountId : undefined
    const accountName = accountId ? this.store.get<Account>('accounts', accountId)?.name : undefined
    return { itemId: entry.item.id, scriptId: entry.item.scriptId, name: entry.name, accountId, accountName, status, reason,
      statusLabel: { ready: '通过', blocked: '待处理', skipped: '跳过' }[status] }
  }

  private async inspect(plan: PlannedScript[], signal?: AbortSignal): Promise<PreflightRow[]> {
    const rows: PreflightRow[] = []
    for (const entry of plan) {
      if (entry.issue || entry.skipped) {
        rows.push(entry.issue ? this.row(entry, 'blocked', entry.issue) : this.row(entry, 'skipped', entry.skipped))
        continue
      }
      for (const target of entry.targets) {
        signal?.throwIfAborted()
        try {
          this.validateTarget?.(target)
          await this.scripts?.validateRun(target, signal)
          rows.push(this.row(entry, 'ready', '', target))
        } catch (error) {
          signal?.throwIfAborted()
          rows.push(this.row(entry, 'blocked', error instanceof Error ? error.message : '执行配置检查失败。', target))
        }
      }
    }
    return rows
  }

  preflight(queue: Queue, scope: RunScope = {}, now = new Date()): Promise<PreflightRow[]> {
    return this.inspect(this.plan(queue, scope, now))
  }

  run(queue: Queue, scope: RunScope = {}): { id: string } {
    this.dispatch(queue, scope)
    return { id: queue.id }
  }

  async start(queue: Queue, scope: RunScope = {}, mayStart?: () => boolean): Promise<{ id: string }> {
    if (mayStart?.() === false) throw new Error('当前账号没有立即运行此托管的权限')
    await this.dispatch(queue, scope, undefined, mayStart)
    return { id: queue.id }
  }

  private dispatch(queue: Queue, scope: RunScope, { now, triggers, reserve }: DispatchContext = { now: new Date(), triggers: ['manual'] },
    mayStart?: () => boolean): Promise<void> {
    if (this.closing) throw new Error('调度正在退出')
    if (this.runner.startsPaused) throw new Error('插件正在热重载，请稍后运行队列')
    if (this.active.has(queue.id)) throw new Error('队列已在运行')
    const plan = this.plan(queue, scope, now)
    const invalid = plan.filter(entry => entry.issue).map(entry => this.row(entry, 'blocked', entry.issue))
    if (invalid.length) throw new QueuePreflightError(invalid)
    const tasks: Array<{ script: Script; result: QueueResult }> = []
    const results: QueueResult[] = []
    for (const { item, targets, skipped } of plan) {
      if (skipped) results.push({ itemId: item.id, scriptId: item.scriptId, status: 'skipped', error: skipped })
      for (const script of targets) {
        const accountId = typeof script.accountId === 'string' ? script.accountId : undefined
        const result = { itemId: item.id, scriptId: script.id, status: 'pending', accountId }
        results.push(result)
        tasks.push({ script, result })
      }
    }
    if (!tasks.length && (triggers.includes('manual') || !plan.some(entry => entry.skipped))) {
      throw new QueuePreflightError(plan.map(entry => this.row(entry, 'blocked', entry.skipped ?? '队列没有可执行的托管。')))
    }
    reserve?.()
    const started = now.toISOString()
    const progress: QueueProgress = { started, triggers, results }
    const controller = new AbortController()
    const checked = Promise.resolve().then(async () => {
      const blocked = (await this.inspect(plan, controller.signal)).filter(row => row.status === 'blocked')
      if (mayStart?.() === false) {
        controller.abort()
        throw new Error('当前账号没有立即运行此托管的权限')
      }
      if (blocked.length) throw new QueuePreflightError(blocked)
    })
    const execute = checked.then(async () => {
      for (const { script, result } of tasks) {
        if (this.closing || controller.signal.aborted || mayStart?.() === false) break
        try {
          const task = this.runner.start(script)
          Object.assign(result, { id: task.run.id, status: 'running' })
          const stop = () => { try { this.runner.stop(task.run.id) } catch { /* task has already finished */ } }
          controller.signal.addEventListener('abort', stop, { once: true })
          let run
          try { run = await task.done } finally { controller.signal.removeEventListener('abort', stop) }
          const failedStage = run.stages?.find(stage => stage.status === 'failed' || stage.status === 'cancelled')
          Object.assign(result, { status: run.status, error: run.error, stage: failedStage?.stage })
        } catch (error) {
          Object.assign(result, { status: 'skipped', error: error instanceof Error ? error.message : String(error), stage: 'start' })
        }
      }
      this.recordProgress(queue.id, progress)
    }, error => {
      if (error instanceof QueuePreflightError) this.recordBlocked(queue, started, triggers, error)
      else if (controller.signal.aborted) this.recordProgress(queue.id, progress)
      else throw error
    }).finally(() => {
      this.active.delete(queue.id)
      this.changed()
    })
    this.active.set(queue.id, { done: execute, controller, progress })
    this.changed()
    void execute.catch(error => console.error('Queue failed:', error))
    return checked
  }

  private recordProgress(id: string, progress: QueueProgress) {
    for (const result of progress.results) {
      if (result.status === 'pending') result.status = 'cancelled'
    }
    this.store.put('queue-results', { id, ...progress, finished: new Date().toISOString() })
  }

  progress(id: string) {
    const active = this.active.get(id)
    const result = active?.progress ?? this.store.get<Row & QueueProgress>('queue-results', id)
    return { running: !!active, stopping: active?.controller.signal.aborted ?? false, started: result?.started, finished: result?.finished, triggers: result?.triggers,
      rows: Array.isArray(result?.results) ? result.results.map(row => {
        const stages = row.status === 'running' && row.id ? this.runner.get(row.id)?.stages : undefined
        return { ...row, stage: stages?.at(-1)?.stage ?? row.stage }
      }) : [] }
  }

  private recordBlocked(queue: Queue, started: string, triggers: QueueRunTrigger[], error: QueuePreflightError) {
    this.store.put('queue-results', { id: queue.id, started, finished: new Date().toISOString(), triggers, results: error.blocked.map(row => ({
      itemId: row.itemId, scriptId: row.scriptId, accountId: row.accountId, status: 'blocked', stage: 'preflight', error: row.reason,
    })) })
  }

  busy(): boolean { return this.active.size > 0 }

  activeIds(): string[] { return [...this.active.keys()] }

  running(id: string): boolean { return this.active.has(id) }

  stop(id: string): void {
    const queue = this.active.get(id)
    if (!queue) throw new Error('队列当前未在运行')
    queue.controller.abort()
    this.changed()
  }

  private intervalDueAt(queue: Queue, state: ScheduleState): number | undefined {
    const { interval } = queueTriggers(queue)
    if (!interval.enabled) return undefined
    const previousStart = state.intervalStarted ?? (queue.mode === 'interval' ? state.started : undefined) ?? 0
    const lastFinish = interval.anchor === 'finish' ? this.store.get('queue-results', queue.id)?.finished : undefined
    const anchor = Math.max(typeof lastFinish === 'string' ? Date.parse(lastFinish) || previousStart : previousStart, state.intervalResetAt ?? 0)
    return anchor ? anchor + interval.minutes * minute : 0
  }

  nextInterval(queue: Queue, now = new Date()): string | undefined {
    if (queue.enabled === false) return undefined
    const next = this.intervalDueAt(queue, this.store.get<ScheduleState>('schedule', queue.id) ?? { id: queue.id })
    return next === undefined ? undefined : new Date(Math.max(now.getTime(), next)).toISOString()
  }

  resetInterval(queue: Queue, now = new Date()): void {
    if (this.running(queue.id)) throw new Error('请在队列运行结束后重置计时')
    if (!queueTriggers(queue).interval.enabled) throw new Error('队列未启用间隔触发')
    this.store.put('schedule', { ...this.store.get<ScheduleState>('schedule', queue.id), id: queue.id, intervalResetAt: now.getTime() })
    this.changed()
  }

  private waitForStartup(queue: Queue, context: DispatchContext) {
    const recordFailure = (reason: string) => {
      if (this.closing || this.running(queue.id)) return
      this.store.put('queue-results', { id: queue.id, started: context.now.toISOString(), finished: new Date().toISOString(),
        triggers: context.triggers, results: queueItems(queue).map(item => ({ itemId: item.id, scriptId: item.scriptId,
          status: 'blocked', stage: 'preflight', error: reason })) })
      this.changed()
    }
    const fail = (reason: string) => { if (this.pendingStartups.delete(queue.id)) recordFailure(reason) }
    const resume = () => {
      if (!this.pendingStartups.delete(queue.id) || this.closing || this.running(queue.id)) return
      const current = this.store.get<Queue>('queues', queue.id)
      if (!current || current.enabled === false || current.executionTarget !== 'desktop-session' || queueTriggers(current).startup === 'never') return
      const now = new Date()
      try { this.dispatch(current, {}, { now, triggers: context.triggers }) }
      catch (error) { recordFailure(error instanceof Error ? error.message : String(error)) }
    }
    const cancel = this.deferStartup?.(queue, resume, fail)
    if (!cancel) return false
    this.pendingStartups.set(queue.id, cancel)
    try { context.reserve?.() }
    catch (error) { cancel(); throw error }
    return true
  }

  tick(now = new Date()): void {
    if (this.closing || this.runner.startsPaused) return
    const previous = this.previousTick
    this.previousTick = new Date(now)
    const today = localDay(now)
    const yesterday = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
    const startup = this.startup
    this.startup = false
    for (const queue of this.store.list<Queue>('queues')) {
      if (queue.enabled === false || this.active.has(queue.id) || this.pendingStartups.has(queue.id)) continue
      try {
        const settings = queueTriggers(queue)
        const state = this.store.get<ScheduleState>('schedule', queue.id) ?? { id: queue.id }
        const previousSlots = state.dailySlots ?? (state.slot && queue.mode === 'daily' ? [state.slot] : [])
        const dailySlots = settings.daily.enabled ? dueDailySlots(settings.daily.slots, now, previous, previousSlots) : []
        const nextInterval = this.intervalDueAt(queue, state)
        const triggers: QueueRunTrigger[] = []
        if (startup && settings.startup !== 'never' && (settings.startup === 'always' || state.startupDay !== today) &&
          !this.startupExclusions.has(queue.id) && !this.startupExclusions.has(queue.name)) triggers.push('startup')
        if (dailySlots.length) triggers.push('daily')
        if (nextInterval !== undefined && nextInterval <= now.getTime()) triggers.push('interval')
        if (!triggers.length) continue
        const reserve = () => this.store.put('schedule', { ...state,
          ...(triggers.includes('startup') ? { startupDay: today } : {}),
          ...(triggers.includes('interval') ? { intervalStarted: now.getTime() } : {}),
          ...(dailySlots.length ? { dailySlots: [...previousSlots.filter(slot => slot.startsWith(`${today}:`) || slot.startsWith(`${yesterday}:`)), ...dailySlots] } : {}),
        })
        try {
          if (triggers.includes('startup') && queue.executionTarget === 'desktop-session' && this.waitForStartup(queue, { now, triggers, reserve })) continue
          this.dispatch(queue, {}, { now, triggers, reserve })
        } catch (error) {
          if (!(error instanceof QueuePreflightError)) throw error
          this.store.transaction(() => {
            reserve()
            this.recordBlocked(queue, now.toISOString(), triggers, error)
          })
          this.changed()
        }
      } catch (error) {
        console.error('Schedule skipped:', error)
      }
    }
  }

  async close(): Promise<void> {
    this.closing = true
    for (const cancel of this.pendingStartups.values()) cancel()
    this.pendingStartups.clear()
    const queues = [...this.active.values()]
    for (const queue of queues) queue.controller.abort()
    await Promise.allSettled(queues.map(queue => queue.done))
  }
}
