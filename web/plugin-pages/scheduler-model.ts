export type Account = { id: string; name: string; enabled?: boolean }
export type Script = { id: string; name: string; adapter?: string; enabled?: boolean; accounts: Account[] }
export type Queue = { id: string; name: string; scriptIds: string[] }
export type Targets = { queues: Queue[]; scripts: Script[]; running: string[] }
export type Target = { kind: 'queue' | 'script'; targetId: string }
export type Scope = { startAt?: string; scripts: Record<string, boolean>; accounts: Record<string, string[]> }
export type RunStatus = 'running' | 'success' | 'error' | 'cancelled' | 'skipped' | 'blocked' | 'pending'
export type TaskResult = {
  scriptId: string
  accountId?: string
  name: string
  accountName?: string
  status: RunStatus
  id?: string
  stage?: string
  error?: string
}
export type RunState = { running: boolean; stopping?: boolean; started?: string; finished?: string; rows: TaskResult[] }
export type PreflightRow = Pick<TaskResult, 'scriptId' | 'accountId' | 'name' | 'accountName'> & {
  status: 'ready' | 'blocked' | 'skipped'
  statusLabel: string
  reason: string
}
export type TimelineRow = { sequence: number; stageLabel: string; statusLabel: string; status: string; at: string; message?: string }
type DisplayStatus = RunStatus | 'idle' | 'disabled'

export const statusLabel: Record<DisplayStatus, string> = {
  pending: '待执行', running: '执行中', success: '成功', error: '失败', cancelled: '已取消',
  skipped: '跳过', blocked: '预检未通过', idle: '尚无结果', disabled: '已停用',
}

export const stageLabel: Record<string, string> = {
  preflight: '配置预检', start: '开始执行', 'prepare-game': '准备游戏', emulator: '模拟器', game: '游戏',
  'script-update': '更新脚本', 'start-script': '启动脚本', 'complete-script': '脚本执行', 'finish-task': '任务收尾',
}

export const emptyScope = (): Scope => ({ scripts: {}, accounts: {} })
export const emptyState = (): RunState => ({ running: false, rows: [] })
export const targetKey = (target: Target) => `${target.kind}:${target.targetId}`
export const engineKey = (target: Target) => target.kind === 'script' ? `manual:${target.targetId}` : target.targetId

export function accountsInScope(scope: Scope, script: Script) {
  return script.accounts.filter(account => account.enabled !== false && (scope.accounts[script.id]?.includes(account.id) ?? true))
}

export function scriptsInScope(scope: Scope, scripts: Script[]) {
  const start = scope.startAt ? scripts.findIndex(script => script.id === scope.startAt) : 0
  return scripts.slice(Math.max(0, start)).filter(script => script.enabled !== false && scope.scripts[script.id] !== false)
}

export function scopeSize(scope: Scope, scripts: Script[]) {
  return scriptsInScope(scope, scripts).reduce((count, script) => count + (script.accounts.length ? accountsInScope(scope, script).length : 1), 0)
}

export function selectionInput(target: Target, scope: Scope, scripts: Script[]) {
  const selected = scriptsInScope(scope, scripts)
  const accounts = selected.flatMap(script => {
    if (!script.accounts.length || !Object.hasOwn(scope.accounts, script.id)) return []
    return [[`accounts.${script.id}`, accountsInScope(scope, script).map(account => account.id)] as const]
  })
  return { ...target, scriptIds: selected.map(script => script.id), ...Object.fromEntries(accounts) }
}

export function resultGroups(scripts: Script[], results: TaskResult[]) {
  const items = new Map(scripts.map(script => [script.id, { ...script, rows: [] as TaskResult[] }]))
  for (const result of results) {
    if (!items.has(result.scriptId)) items.set(result.scriptId, {
      id: result.scriptId, name: result.name, accounts: [], rows: [],
    })
    items.get(result.scriptId)?.rows.push(result)
  }
  return [...items.values()].map(({ rows, ...script }) => {
    const accounts = new Map<string | undefined, { name: string; enabled?: boolean; result?: TaskResult }>(
      script.accounts.map(account => [account.id, account]),
    )
    const groupIssue = script.accounts.length ? rows.find(row => !row.accountId && !row.id) : undefined
    for (const row of rows) {
      if (row === groupIssue) continue
      const account = accounts.get(row.accountId)
      accounts.set(row.accountId, { name: account?.name ?? row.accountName ?? '托管默认配置', enabled: account?.enabled, result: row })
    }
    if (!accounts.size) accounts.set(undefined, { name: '托管默认配置' })
    const priority: RunStatus[] = ['running', 'error', 'blocked', 'cancelled', 'pending', 'success', 'skipped']
    const status = priority.find(status => rows.some(row => row.status === status)) ?? (script.enabled === false ? 'disabled' : 'idle')
    return { ...script, status, accounts: [...accounts], groupIssue }
  })
}
