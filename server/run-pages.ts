import { randomUUID } from 'node:crypto'
import type { Context } from 'cordis'
import { optionalText, textList } from './adapters.ts'
import { Runner, type Account, type Script } from './execution.ts'
import { queueDailyTimes, Scheduler, type Queue, type QueueIssue, type QueueResult, type RunScope } from './scheduler.ts'
import { Store, type Row } from './storage.ts'
import { UiRegistry, type Component, type Field, type Page } from './ui.ts'

const choices = (items: [string, string][]) => items.map(([value, label]) => ({ value, label }))
const timings = choices([['manual', '手动'], ['daily', '每周指定时段'], ['interval', '按间隔'], ['startup', '服务启动时']])
const resultStatuses: Record<string, string> = { success: '成功', error: '失败', cancelled: '已取消', skipped: '跳过', blocked: '待处理' }
const resultStages: Record<string, string> = { preflight: '预检', start: '启动任务', 'prepare-game': '准备游戏', emulator: '模拟器', game: '游戏',
  'start-script': '启动脚本', 'complete-script': '完成脚本', 'finish-task': '任务收尾', 'script-update': '更新脚本' }
const queueFields: Field[] = [
  { key: 'name', label: '队列名称', required: true },
  { key: 'scriptIds', label: '托管（按执行顺序）', kind: 'multiselect', source: 'queues.scripts', required: true },
  { key: 'mode', label: '触发方式', kind: 'select', options: timings, default: 'manual' },
  { key: 'time', label: '运行时刻（HH:MM）', hint: '填写多个时刻时用逗号分隔，例如 09:00，21:00。', visibleWhen: { key: 'mode', equals: 'daily' } },
  { key: 'weekdays', label: '指定星期', kind: 'multiselect', ordered: false, options: choices([['1', '周一'], ['2', '周二'], ['3', '周三'], ['4', '周四'], ['5', '周五'], ['6', '周六'], ['0', '周日']]), visibleWhen: { key: 'mode', equals: 'daily' } },
  { key: 'intervalMinutes', label: '运行间隔（分钟）', kind: 'number', default: 60, visibleWhen: { key: 'mode', equals: 'interval' } },
  { key: 'anchor', label: '间隔计时起点', kind: 'select', default: 'start', options: choices([['start', '上次开始'], ['finish', '上次结束']]), visibleWhen: { key: 'mode', equals: 'interval' } },
  { key: 'enabled', label: '启用调度', kind: 'boolean', default: true },
]

export function runPages(ctx: Context, engine: Scheduler) {
  const ui = ctx.get('mas.ui') as UiRegistry
  const data = ctx.get('mas.store') as Store
  const runner = ctx.get('mas.runner') as Runner
  const getScript = (id: string) => data.get<Script>('scripts', id)
  const getQueue = (id: string) => data.get<Queue>('queues', id)
  function editLink(script: Script, issue?: QueueIssue) {
    const detail = `/scripts/${script.id}`
    if (!issue) return detail
    if (issue.kind === 'adapter' && !runner.adapters().includes(script.adapter)) {
      return script.adapter === 'legacy' ? `${detail}/reconfigure` : `/plugins?plugin=${encodeURIComponent(script.adapter)}`
    }
    if (issue.kind === 'emulator' || issue.kind === 'game') {
      const collection = issue.kind === 'emulator' ? 'emulators' : 'games'
      if (issue.targetId && data.get(collection, issue.targetId)) return `/${collection}/${encodeURIComponent(issue.targetId)}/edit`
    }
    return `${detail}/edit`
  }
  const runnable = (script: Script | undefined): script is Script => !!script && !engine.configurationIssues(script).length

  function runSelection(input: Record<string, unknown>): { queue: Queue; scope: RunScope } {
    const id = optionalText(input.targetId ?? input.id)
    const script = input.kind === 'script' ? getScript(id) : undefined
    const queue = script ? { id: `manual:${script.id}`, name: script.name, mode: 'manual' as const, scriptIds: [script.id] }
      : input.kind === undefined || input.kind === 'queue' ? getQueue(id) : undefined
    if (!queue) throw new Error('执行目标不存在')
    const scriptIds = input.scriptIds === undefined ? undefined : textList(input.scriptIds)
    const accounts = new Map<string, string[]>()
    for (const scriptId of queue.scriptIds) {
      const value = input[`accounts.${scriptId}`]
      if (value !== undefined) accounts.set(scriptId, textList(value))
    }
    return { queue, scope: { startAt: optionalText(input.startAt), scriptIds, accounts } }
  }

  const columns = [{ key: 'name', label: '托管' }, { key: 'status', label: '状态' }, { key: 'started', label: '开始时间' }, { key: 'error', label: '结果详情' }]
  ui.scope(ctx, { id: 'queues', path: '/scheduler', view: 'builtin:scheduler', title: '调度中心', icon: 'queues', themeIcon: 'scheduler', description: '选择本次运行的范围，查看任务进度和日志。',
    links: [{ label: '新建任务', href: '/queues/new-run', primary: true }, { label: '调度队列', href: '/queues/manage' }, { label: '工作流', href: '/scheduler/workflows' }], components: [
      { type: 'table', title: '运行中的任务', query: 'runs.active', columns, rowActions: [{ href: '/history/run/{id}', label: '查看' }, { id: 'runs.stop', label: '停止' }] },
      { type: 'logs', title: '实时日志', query: 'runs.logs' },
    ] }, {
    'queues.list': () => data.list<Queue>('queues').map(queue => ({ id: queue.id, name: queue.name, enabled: queue.enabled,
      mode: timings.find(option => option.value === queue.mode)?.label ?? queue.mode,
      time: queue.mode === 'daily' ? queueDailyTimes(queue).join('，') : queue.time, running: engine.running(queue.id) })),
    'runs.active': () => runner.summary().filter(run => run.status === 'running'),
    'scheduler.targets': () => {
      const accounts = data.list<Account>('accounts')
      return {
        running: engine.activeIds(),
        queues: data.list<Queue>('queues').map(({ id, name, mode, enabled, scriptIds }) => ({ id, name, mode, enabled, scriptIds })),
        scripts: data.list<Script>('scripts').map(({ id, name, adapter, enabled }) => ({
          id, name, adapter, enabled, accounts: accounts.filter(account => account.scriptId === id)
            .map(({ id, name, enabled }) => ({ id, name, enabled })),
        })),
      }
    },
    'scheduler.run-state': input => {
      const { queue } = runSelection(input)
      const progress = engine.progress(queue.id)
      return { ...progress, rows: progress.rows.map(row => ({
        ...row, name: getScript(row.scriptId)?.name ?? row.scriptId,
        accountName: row.accountId ? data.get<Account>('accounts', row.accountId)?.name : undefined,
      })) }
    },
    'queues.scripts': () => data.list<Script>('scripts').map(script => ({ label: script.name, value: script.id })),
    'queues.preflight': input => {
      const { queue, scope } = runSelection(input)
      return engine.preflight(queue, scope)
    },
    'queues.results': input => {
      const result = data.get<Row & { results?: QueueResult[] }>('queue-results', optionalText(input.id))
      const rows = Array.isArray(result?.results) ? result.results : []
      return rows.map(({ scriptId, accountId, status, id, stage, error }) => ({
        id, name: getScript(scriptId)?.name ?? scriptId, accountName: accountId ? data.get<Account>('accounts', accountId)?.name : undefined,
        status: resultStatuses[status] ?? status, stage: stage && (resultStages[stage] ?? stage), error, hasRun: typeof id === 'string',
      }))
    },
  }, {
    'queues.run': input => {
      const queue = getQueue(optionalText(input.id))
      if (!queue) throw new Error('队列不存在')
      return engine.start(queue)
    },
    'queues.stop': input => engine.stop(optionalText(input.id)),
    'queues.toggle': input => {
      const queue = getQueue(optionalText(input.id))
      if (!queue) throw new Error('队列不存在')
      return data.put('queues', { ...queue, enabled: queue.enabled === false })
    },
    'queues.save': input => {
      const id = optionalText(input.id) || randomUUID()
      const existing = input.id ? getQueue(id) : undefined
      if (input.id && !existing) throw new Error('队列不存在')
      const name = optionalText(input.name)
      if (!name) throw new Error('请填写队列名称')
      const scriptIds = [...new Set(textList(input.scriptIds))]
      if (!scriptIds.length || scriptIds.some(id => !getScript(id))) throw new Error('请选择有效托管')
      const mode = (optionalText(input.mode) || 'manual') as Queue['mode']
      if (!timings.some(option => option.value === mode)) throw new Error('未知触发方式')
      const rawTimes = input.times ?? input.time
      const times = mode === 'daily' ? [...new Set(typeof rawTimes === 'string' ? rawTimes.trim().split(/[\s,，、]+/u).filter(Boolean) : textList(rawTimes))] : []
      if (mode === 'daily' && (!times.length || times.some(time => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)))) throw new Error('时间必须为 HH:MM')
      const time = mode === 'daily' ? times[0] : optionalText(input.time)
      const intervalMinutes = Number(input.intervalMinutes || 60)
      if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 10080) throw new Error('间隔必须介于 1 至 10080 分钟')
      const weekdays = textList(input.weekdays).map(Number)
      if (weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw new Error('星期范围无效')
      return data.put<Queue>('queues', { ...existing, id, name, mode, time, times: times.length > 1 ? times : undefined, intervalMinutes, weekdays,
        anchor: input.anchor === 'finish' ? 'finish' : 'start', scriptIds, enabled: input.enabled === undefined ? existing?.enabled ?? true : input.enabled !== false })
    },
    'runs.start': input => {
      const { queue, scope } = runSelection(input)
      return engine.start(queue, scope)
    },
  })

  ui.pageRoutes(ctx, path => {
    if (path === '/queues/manage') return { id: 'queue-manager', path, nav: false, parent: '/scheduler', title: '调度队列', description: '管理可反复运行的队列与触发规则。',
      links: [{ label: '新建队列', href: '/queues/new', primary: true }], components: [{ type: 'table', title: '队列列表', query: 'queues.list',
        columns: [{ key: 'name', label: '队列名称' }, { key: 'mode', label: '触发方式' }, { key: 'time', label: '时刻' }, { key: 'enabled', label: '启用' }],
        rowActions: [{ label: '编辑', href: '/queues/{id}/edit' }, { label: '运行', href: '/queues/new-run/queue/{id}', visibleWhen: { key: 'running', equals: false } }, { id: 'queues.stop', label: '停止队列', visibleWhen: { key: 'running', equals: true } }],
      }] }
    const edit = /^\/queues\/([\w-]+)\/edit$/.exec(path)
    if (path === '/queues/new' || edit) {
      const queue = edit ? getQueue(edit[1]) : undefined
      if (edit && !queue) return undefined
      return { id: 'queue-editor', path, nav: false, parent: '/queues/manage', title: queue ? '编辑调度队列' : '新建调度队列',
        components: [{ type: 'form', title: '队列配置', action: 'queues.save', fields: queueFields, fixed: queue ? { id: queue.id } : {},
          initial: queue ? { name: queue.name, mode: queue.mode, time: queue.mode === 'daily' ? queueDailyTimes(queue).join('，') : queue.time,
            scriptIds: queue.scriptIds, weekdays: queue.weekdays?.map(String), intervalMinutes: queue.intervalMinutes, anchor: queue.anchor, enabled: queue.enabled ?? true } : { name: '新调度队列' },
          submitLabel: '保存队列', successHref: '/queues/manage',
        }],
      }
    }
    if (path === '/queues/new-run') return {
      id: 'run-target', path, nav: false, parent: '/scheduler', title: '新建任务', description: '先选择要运行的托管或队列，再确定本次账号范围。',
      components: [
        { type: 'choices', title: '按队列运行', items: data.list<Queue>('queues').map(queue => ({ label: queue.name, href: `/queues/new-run/queue/${queue.id}`, tag: `${queue.scriptIds.length} 个托管` })) },
        { type: 'choices', title: '按托管运行', items: data.list<Script>('scripts').filter(runnable).map(script => ({ label: script.name, href: `/queues/new-run/script/${script.id}` })) },
      ],
    }
    const target = /^\/queues\/new-run\/(script|queue)\/([\w-]+)$/.exec(path)
    if (!target) return undefined
    const [, kind, id] = target
    const script = kind === 'script' ? getScript(id) : undefined
    const queue = kind === 'queue' ? getQueue(id) : undefined
    if (!queue && !script) return undefined
    const scripts = queue ? queue.scriptIds.map(getScript).filter(item => item !== undefined) : script ? [script] : []
    const fields: Field[] = []
    const initial: Record<string, string[]> = {}
    const readyScripts: Script[] = []
    const blocked: NonNullable<Component['items']> = []
    const savedAccounts = data.list<Account>('accounts')
    for (const item of scripts) {
      const accounts = savedAccounts.filter(account => account.scriptId === item.id)
      const available = accounts.filter(account => account.enabled !== false)
      const issues = engine.configurationIssues(item)
      const accountIssue = accounts.length && !available.length ? '当前没有启用的账号。请在托管详情中启用参与调度的账号。' : ''
      if (issues.length || accountIssue) {
        const description = [...issues.map(issue => issue.message), accountIssue].filter(Boolean).join(' ')
        blocked.push({ label: item.name, href: editLink(item, issues[0]), description })
        continue
      }
      readyScripts.push(item)
      if (accounts.length) {
        const key = `accounts.${item.id}`
        fields.push({ key, label: queue ? `${item.name} · 账号` : '本次执行的账号', kind: 'multiselect', ordered: false, options: available.map(account => ({ value: account.id, label: account.name })),
          hint: '清空会跳过此托管。' })
        initial[key] = available.map(account => account.id)
      }
    }
    if (queue && readyScripts.length) {
      const options = readyScripts.map(item => ({ value: item.id, label: item.name }))
      fields.unshift({ key: 'startAt', label: '从指定托管开始', kind: 'select', options },
        { key: 'scriptIds', label: '本次执行的托管', kind: 'multiselect', ordered: false, options, required: true, hint: '实际顺序沿用队列。' })
      initial.scriptIds = readyScripts.map(item => item.id)
    }
    if (queue && scripts.length < queue.scriptIds.length) {
      blocked.push({ label: '失效的队列项目', href: `/queues/${id}/edit`, description: `有 ${queue.scriptIds.length - scripts.length} 个托管已不存在。请编辑队列并重新选择托管。` })
    }
    const components: Component[] = readyScripts.length
      ? [{ type: 'form', title: '本次执行范围', action: 'runs.start', fields, initial, fixed: { kind, targetId: id }, submitLabel: '开始执行', successHref: '/scheduler' }]
      : [{ type: 'text', title: queue ? '当前队列没有可用托管' : '当前托管无法执行',
        text: blocked.length ? '请处理下列配置，再确认执行范围。' : '请编辑队列并添加可执行托管。' }]
    if (blocked.length) components.push({ type: 'choices', title: '待处理的托管', items: blocked })
    if (readyScripts.length) components.push({ type: 'table', title: '已保存配置预检', query: 'queues.preflight',
      queryInput: { kind, targetId: id, scriptIds: readyScripts.map(item => item.id) }, columns: [
        { key: 'name', label: '托管' }, { key: 'accountName', label: '账号' }, { key: 'statusLabel', label: '预检' }, { key: 'reason', label: '检查详情' },
      ], rowActions: [{ label: '查看托管', href: '/scripts/{scriptId}', visibleWhen: { key: 'status', equals: 'blocked' } }] })
    if (queue && data.get('queue-results', queue.id)) components.push({ type: 'table', title: '最近一次队列结果', query: 'queues.results',
      queryInput: { id: queue.id }, columns: [
        { key: 'name', label: '托管' }, { key: 'accountName', label: '账号' }, { key: 'status', label: '状态' },
        { key: 'stage', label: '失败阶段' }, { key: 'error', label: '详情' },
      ], rowActions: [{ label: '查看运行', href: '/history/run/{id}', visibleWhen: { key: 'hasRun', equals: true } }] })
    return { id: 'run-scope', path, nav: false, parent: '/queues/new-run', title: '确认执行范围', description: queue?.name ?? script?.name,
      links: queue && !queue.scriptIds.length ? [{ label: '编辑队列', href: `/queues/${id}/edit` }] : undefined, components,
    } satisfies Page
  })
}
