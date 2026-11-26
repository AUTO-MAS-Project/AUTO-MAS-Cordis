import { forAccount, Runner, targetsFor, type Account, type Script } from './execution.ts'
import type { ScriptManager } from './script-manager.ts'
import { Store, type Row } from './storage.ts'

export type Queue = Row & {
  name: string
  scriptIds: string[]
  mode: 'manual' | 'daily' | 'interval' | 'startup'
  time?: string
  times?: string[]
  intervalMinutes?: number
  enabled?: boolean
  weekdays?: number[]
  anchor?: 'start' | 'finish'
}

export function queueDailyTimes(queue: Pick<Queue, 'time' | 'times'>): string[] {
  if (Array.isArray(queue.times) && queue.times.length) return queue.times
  return typeof queue.time === 'string' && queue.time ? [queue.time] : []
}

export type RunScope = { startAt?: string; scriptIds?: string[]; accounts?: Map<string, string[]> }

export type QueueIssue = { kind: 'script' | 'adapter' | 'emulator' | 'game'; message: string; targetId?: string }
type PlannedScript = { id: string; name: string; targets: Script[]; issue?: string; skipped?: string }
type PreflightStatus = 'ready' | 'blocked' | 'skipped'
type PreflightRow = { scriptId: string; name: string; status: PreflightStatus; statusLabel: string; reason: string; accountId?: string; accountName?: string }
export type QueueResult = { scriptId: string; status: string; id?: string; error?: string; stage?: string; accountId?: string }
type QueueProgress = { started: string; finished?: string; results: QueueResult[] }

class QueuePreflightError extends Error {
  readonly blocked: PreflightRow[]

  constructor(blocked: PreflightRow[]) {
    const details = blocked.map(row => `${row.name}${row.accountName ? ` · ${row.accountName}` : ''}：${row.reason}`).join('；')
    super(details ? `队列执行预检未通过：${details}` : '队列没有可执行的托管')
    this.blocked = blocked
  }
}

export class Scheduler {
  private store: Store
  private runner: Runner
  private scripts?: ScriptManager
  private active = new Map<string, { done: Promise<void>; controller: AbortController; progress: QueueProgress }>()
  private closing = false
  private startup: boolean
  private startupExclusions: Set<string>
  private readonly changed: () => void

  constructor(store: Store, runner: Runner, options: { startupQueues?: 'enabled' | 'skip'; excludedStartupQueues?: string[]; scripts?: ScriptManager; changed?: () => void } = {}) {
    this.store = store
    this.runner = runner
    this.scripts = options.scripts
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

  private plan(queue: Queue, scope: RunScope): PlannedScript[] {
    const start = scope.startAt ? queue.scriptIds.indexOf(scope.startAt) : 0
    if (start < 0) throw new Error('运行起点已经不存在')
    if (scope.scriptIds?.some(id => !queue.scriptIds.includes(id))) throw new Error('所选托管不属于当前队列')
    return queue.scriptIds.slice(start).filter(id => !scope.scriptIds || scope.scriptIds.includes(id)).map(id => {
      const script = this.scripts ? this.scripts.get(id) : this.store.get<Script>('scripts', id)
      const entry = { id, name: script?.name ?? id, targets: [] as Script[] }
      if (!script) return { ...entry, issue: '托管已不存在，请编辑队列。' }
      const selected = scope.accounts?.get(id)
      if (selected && !selected.length) return { ...entry, skipped: '本次未选择账号。' }
      const issues = this.configurationIssues(script)
      if (script.enabled === false && !scope.scriptIds) return { ...entry, skipped: issues.map(issue => issue.message).join(' ') }
      if (issues.length) return { ...entry, issue: issues.map(issue => issue.message).join(' ') }
      try {
        entry.targets = this.selectedAccounts(script, selected)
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
    return { scriptId: entry.id, name: entry.name, accountId, accountName, status, reason,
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

  preflight(queue: Queue, scope: RunScope = {}): Promise<PreflightRow[]> {
    return this.inspect(this.plan(queue, scope))
  }

  run(queue: Queue, scope: RunScope = {}): { id: string } {
    this.dispatch(queue, scope)
    return { id: queue.id }
  }

  async start(queue: Queue, scope: RunScope = {}): Promise<{ id: string }> {
    await this.dispatch(queue, scope)
    return { id: queue.id }
  }

  private dispatch(queue: Queue, scope: RunScope): Promise<void> {
    if (this.closing) throw new Error('调度正在退出')
    if (this.runner.startsPaused) throw new Error('插件正在热重载，请稍后运行队列')
    if (this.active.has(queue.id)) throw new Error('队列已在运行')
    const plan = this.plan(queue, scope)
    const invalid = plan.filter(entry => entry.issue).map(entry => this.row(entry, 'blocked', entry.issue))
    if (invalid.length) throw new QueuePreflightError(invalid)
    const tasks = plan.flatMap(entry => entry.targets.map(script => ({
      script, result: { scriptId: script.id, status: 'pending', accountId: typeof script.accountId === 'string' ? script.accountId : undefined } satisfies QueueResult,
    })))
    if (!tasks.length) throw new QueuePreflightError(plan.map(entry => this.row(entry, 'blocked', entry.skipped ?? '队列没有可执行的托管。')))
    const started = new Date().toISOString()
    const progress: QueueProgress = { started, results: tasks.map(task => task.result) }
    const controller = new AbortController()
    const checked = Promise.resolve().then(async () => {
      const blocked = (await this.inspect(plan, controller.signal)).filter(row => row.status === 'blocked')
      if (blocked.length) throw new QueuePreflightError(blocked)
    })
    const execute = checked.then(async () => {
      for (const { script, result } of tasks) {
        if (this.closing || controller.signal.aborted) break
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
      if (error instanceof QueuePreflightError) this.recordBlocked(queue, started, error)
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
    return { running: !!active, stopping: active?.controller.signal.aborted ?? false, started: result?.started, finished: result?.finished,
      rows: Array.isArray(result?.results) ? result.results.map(row => {
        const stages = row.status === 'running' && row.id ? this.runner.get(row.id)?.stages : undefined
        return { ...row, stage: stages?.at(-1)?.stage ?? row.stage }
      }) : [] }
  }

  private recordBlocked(queue: Queue, started: string, error: QueuePreflightError) {
    this.store.put('queue-results', { id: queue.id, started, finished: new Date().toISOString(), results: error.blocked.map(row => ({
      scriptId: row.scriptId, accountId: row.accountId, status: 'blocked', stage: 'preflight', error: row.reason,
    })) })
  }

  busy(): boolean { return this.active.size > 0 }

  activeIds(): string[] { return [...this.active.keys()] }

  running(id: string): boolean { return this.active.has(id) }

  stop(id: string): void {
    const queue = this.active.get(id)
    if (!queue) throw new Error('队列当前未在运行')
    queue.controller.abort()
  }

  tick(now = new Date()): void {
    if (this.closing || this.runner.startsPaused) return
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
    const localDay = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`
    for (const queue of this.store.list<Queue>('queues')) {
      if (queue.enabled === false || queue.mode === 'manual' || this.active.has(queue.id)) continue
      const previous = this.store.get('schedule', queue.id)
      const slot = `${localDay}:${hhmm}`
      const previousSlots = Array.isArray(previous?.dailySlots) ? previous.dailySlots : [previous?.slot]
      const dailySlots = previousSlots.filter((value): value is string => typeof value === 'string' && value.startsWith(`${localDay}:`))
      const daily = queue.mode === 'daily' && queueDailyTimes(queue).includes(hhmm) && !dailySlots.includes(slot) &&
        (!queue.weekdays?.length || queue.weekdays.includes(now.getDay()))
      const result = queue.anchor === 'finish' ? this.store.get('queue-results', queue.id) : undefined
      const anchor = result?.finished ? Date.parse(String(result.finished)) : Number(previous?.started ?? 0)
      const interval = queue.mode === 'interval' && now.getTime() - anchor >= (queue.intervalMinutes ?? 60) * 60000
      if (!daily && !interval && !(this.startup && queue.mode === 'startup' && !this.startupExclusions.has(queue.id) && !this.startupExclusions.has(queue.name))) continue
      const attempt = { id: queue.id, started: now.getTime(), slot, ...(daily ? { dailySlots: [...dailySlots, slot] } : {}) }
      try {
        this.run(queue)
        this.store.put('schedule', attempt)
      } catch (error) {
        if (error instanceof QueuePreflightError) {
          this.recordBlocked(queue, now.toISOString(), error)
          this.changed()
          this.store.put('schedule', attempt)
        }
        console.error('Schedule skipped:', error)
      }
    }
    this.startup = false
  }

  async close(): Promise<void> {
    this.closing = true
    const queues = [...this.active.values()]
    for (const queue of queues) queue.controller.abort()
    await Promise.allSettled(queues.map(queue => queue.done))
  }
}
