import type { Context } from 'cordis'
import type { AccessPrincipal, AccessRequirement, AccessService } from './access.ts'
import type { Run, Script } from './execution.ts'
import { manualScriptQueue, startManualRun } from './manual-run.ts'
import type { Scheduler } from './scheduler.ts'
import type { ScriptManager } from './script-manager.ts'
import type { Store } from './storage.ts'
import type { Component, Input, Page, UiRegistry } from './ui.ts'

const root = '/my-hosted'
const scriptIdPattern = /^[\w-]+$/u
const detailPattern = /^\/my-hosted\/([\w-]+)$/u
const statuses: Record<Run['status'], string> = {
  running: '运行中', success: '已完成', error: '失败', cancelled: '已取消',
}

function scriptRequirement(input: Input): AccessRequirement | undefined {
  const { scriptId } = input
  if (typeof scriptId === 'string' && scriptIdPattern.test(scriptId)) return { scriptId }
}

export function registerHostedAccess(ctx: Context) {
  const ui = ctx.get('mas.ui') as UiRegistry
  const store = ctx.get('mas.storage-core') as Store
  const scripts = ctx.get('mas.scripts') as ScriptManager
  const access = ctx.get('mas.access') as AccessService
  const scheduler = () => {
    const engine = ctx.get('mas.scheduler') as Scheduler | undefined
    return engine?.supportsGuardedManualStart ? engine : undefined
  }
  const hasBusinessEditor = typeof scripts.hostedAccountFields === 'function' && typeof scripts.hostedAccountValues === 'function'
    && typeof scripts.saveHostedAccount === 'function'
  const canRun = (actor: AccessPrincipal | undefined, scriptId: string) => !!actor && access.allows(actor, { scriptId })
    && (actor.role === 'admin' || (!!actor.userId && access.canRun(actor.userId, scriptId)))
  const current = (actor?: AccessPrincipal, isCurrent?: () => boolean) => actor?.role !== 'user' || isCurrent?.() !== false

  function requireScript(input: Input, actor: AccessPrincipal | undefined, isCurrent?: () => boolean): Script {
    const rule = scriptRequirement(input)
    if (!actor || !rule?.scriptId || !current(actor, isCurrent) || !access.allows(actor, rule)) throw new Error('无法访问此托管')
    const script = scripts.get(rule.scriptId)
    if (!script) throw new Error('无法访问此托管')
    return script
  }

  const page: Page = { id: 'my-hosted', path: root, title: '我的托管', icon: 'scripts', components: [{
    type: 'table', title: '可用托管', query: 'hosted-access.list',
    columns: [{ key: 'name', label: '托管名称' }, { key: 'availability', label: '调度状态' }],
    rowActions: [{ href: `${root}/{id}`, label: '查看托管' }],
  }] }

  ui.scope(ctx, page, {
    'hosted-access.list': (_input, actor) => {
      if (!actor || !access.allows(actor, {})) return []
      const allowed = actor.role === 'admin' ? scripts.list()
        : actor.userId ? access.listHostedGrants(actor.userId).flatMap(({ scriptId }) => scripts.get(scriptId) ?? []) : []
      return allowed.filter(script => scriptIdPattern.test(script.id)).map(script => ({
        id: script.id, name: script.name, availability: script.enabled === false ? '已停用' : '已启用',
      }))
    },
    'hosted-access.history': (input, actor) => {
      const script = requireScript(input, actor)
      return store.recentRuns<Run>(script.id).map(({ id, status, started, finished }) => ({
        id, status: Object.hasOwn(statuses, status) ? statuses[status] : '未知', started, finished,
      }))
    },
  }, {
    'hosted-access.save-account': async (input, actor, isCurrent) => {
      const script = requireScript(input, actor, isCurrent)
      if (!hasBusinessEditor) throw new Error('当前托管服务版本不支持业务参数编辑')
      const { scriptId, accountId, ...values } = input
      if (typeof accountId !== 'string' || !scriptIdPattern.test(accountId)) throw new Error('请选择此托管的账号')
      try {
        await scripts.saveHostedAccount(script.id, accountId, values, () => { requireScript(input, actor, isCurrent) })
      } catch {
        throw new Error('无法保存业务参数，请核对设置后重试')
      }
    },
    'hosted-access.run': async (input, actor, isCurrent) => {
      const script = requireScript(input, actor, isCurrent)
      if (Object.keys(input).some(key => key !== 'scriptId')) throw new Error('立即运行使用已保存的托管配置')
      const mayStart = () => current(actor, isCurrent) && canRun(actor, script.id)
      if (!mayStart()) throw new Error('当前账号没有立即运行此托管的权限')
      const engine = scheduler()
      if (!engine) throw new Error('调度中心未启用或版本不支持此操作')
      const queue = { ...manualScriptQueue(script), executionTarget: script.executionTarget }
      try {
        await startManualRun(ctx, engine, queue, {}, mayStart)
      } catch {
        if (!mayStart()) throw new Error('当前账号没有立即运行此托管的权限')
        throw new Error('无法启动托管，请稍后重试或联系管理员检查配置')
      }
    },
  }, {
    page: {},
    queries: { 'hosted-access.list': {}, 'hosted-access.history': scriptRequirement },
    actions: { 'hosted-access.save-account': scriptRequirement, 'hosted-access.run': scriptRequirement },
  })

  ui.pageRoutes(ctx, (path, actor) => {
    const scriptId = detailPattern.exec(path)?.[1]
    if (!scriptId || !actor || !access.allows(actor, { scriptId })) return
    const script = scripts.get(scriptId)
    if (!script) return
    const components: Component[] = []
    if (script.enabled !== false && canRun(actor, scriptId) && scheduler()) components.push({
      type: 'form', title: '立即运行', action: 'hosted-access.run', fixed: { scriptId },
      fields: [], submitLabel: '立即运行',
    })
    const fields = hasBusinessEditor ? scripts.hostedAccountFields(script) : []
    if (fields.length) for (const account of scripts.listAccounts(scriptId)) {
      components.push({
        type: 'form', title: `业务参数 · ${account.name}`, action: 'hosted-access.save-account', fields,
        fixed: { scriptId, accountId: account.id },
        initial: scripts.hostedAccountValues(fields, account),
        submitLabel: '保存业务参数',
      })
    }
    if (!components.some(component => component.action === 'hosted-access.save-account')) components.push({
      type: 'text', title: '业务参数', text: '此托管暂无可在此处编辑的业务参数。',
    })
    components.push({
      type: 'table', title: '运行记录', query: 'hosted-access.history', queryInput: { scriptId },
      columns: [{ key: 'status', label: '状态' }, { key: 'started', label: '开始时间' }, { key: 'finished', label: '结束时间' }],
    })
    return { id: 'my-hosted-detail', path, nav: false, parent: root, title: script.name, components }
  }, { match(path) {
    const scriptId = detailPattern.exec(path)?.[1]
    return scriptId ? { scriptId } : undefined
  } })
}
