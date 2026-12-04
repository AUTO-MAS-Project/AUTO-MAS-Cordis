import type { Context } from 'cordis'
import type { AccessService } from './access.ts'
import { primaryAccountId, type WebAuth } from './auth.ts'
import type { Script } from './execution.ts'
import { columns, field, store, text, ui } from './features.ts'
import type { Component, Input } from './ui.ts'

const accessPath = '/access'
const accountPath = `${accessPath}/users`
const password = field('password', '密码', { kind: 'password', required: true })

function readPassword(input: Input) {
  if (typeof input.password !== 'string' || !input.password) throw new Error('请输入密码')
  return input.password
}

function readBoolean(input: Input, key: string) {
  const value = input[key]
  if (typeof value !== 'boolean') throw new Error('请选择有效的开关状态')
  return value
}

function accountWidgets(userId: string): Component[] {
  const fixed = { userId }
  return [
    { type: 'form', title: '重置登录密码', action: 'access.account.reset-password', fixed,
      submitLabel: '重置密码', fields: [password] },
    { type: 'table', title: '已授权托管', query: 'access.hosted.list', queryInput: fixed,
      columns: columns(['name', '托管'], ['runNowLabel', '立即运行权限']), rowActions: [
        { id: 'access.hosted.enable-run', label: '允许立即运行', visibleWhen: { key: 'canEnableRun', equals: true } },
        { id: 'access.hosted.disable-run', label: '取消立即运行', visibleWhen: { key: 'runNow', equals: true } },
        { id: 'access.hosted.revoke', label: '回收托管授权' },
      ] },
    { type: 'form', title: '授权托管', action: 'access.hosted.grant', fixed, submitLabel: '添加托管授权', fields: [
      field('scriptId', '托管', { kind: 'select', source: 'access.hosted.options', required: true }),
      field('runNow', '允许立即运行', { kind: 'boolean', default: false }),
    ] },
    { type: 'table', title: '已放行页面', query: 'access.routes.list', queryInput: fixed,
      columns: columns(['title', '页面'], ['path', '地址']), rowActions: [{ id: 'access.routes.revoke', label: '回收页面授权' }] },
    { type: 'form', title: '放行页面', action: 'access.routes.grant', fixed, submitLabel: '放行页面', fields: [
      field('routeId', '可授权页面', { kind: 'select', source: 'access.routes.options', required: true,
        hint: '页面数据按账号已有的授权范围显示，管理操作仍需对应权限。' }),
    ] },
  ]
}

export function registerAccessPages(ctx: Context) {
  const registry = ui(ctx)
  const auth = ctx.get('mas.auth') as WebAuth
  const access = ctx.get('mas.access') as AccessService
  const database = store(ctx)

  function account(id: string) {
    if (id !== primaryAccountId) return auth.account(id)
  }

  function requireAccount(input: Input, key = 'userId') {
    const userId = text(input, key, '账号')
    if (!account(userId)) throw new Error('普通账号不存在')
    return userId
  }

  function grantHosted(input: Input, runNow: boolean) {
    const userId = requireAccount(input)
    const scriptId = text(input, 'scriptId', '托管')
    if (!database.get<Script>('scripts', scriptId)) throw new Error('托管不存在')
    return access.setHostedGrant(userId, scriptId, { runNow })
  }

  function setRunPermission(input: Input, runNow: boolean) {
    const userId = requireAccount(input)
    const scriptId = text(input, 'scriptId', '托管')
    if (!access.listHostedGrants(userId).some(grant => grant.scriptId === scriptId)) throw new Error('托管授权已被回收')
    if (runNow && !database.get<Script>('scripts', scriptId)) throw new Error('托管不存在')
    return access.setHostedGrant(userId, scriptId, { runNow })
  }

  registry.scope(ctx, {
    id: 'access', path: accessPath, title: '账号与权限', icon: 'settings',
    description: '创建普通账号，按账号分配托管及页面访问权限。',
    components: [
      { type: 'table', title: '普通账号', query: 'access.accounts', columns: [
        { key: 'username', label: '用户名' }, { key: 'enabled', label: '启用', toggle: 'access.account.toggle' },
      ], rowActions: [{ label: '管理权限', href: `${accountPath}/{id}` }] },
      { type: 'form', title: '创建普通账号', action: 'access.account.create', submitLabel: '创建账号',
        successHref: `${accountPath}/{id}`, fields: [field('username', '用户名', { required: true }), password] },
    ],
  }, {
    'access.accounts': () => auth.listAccounts().filter(({ id }) => id !== primaryAccountId)
      .map(({ id, username, enabled }) => ({ id, username, enabled })),
    'access.hosted.options': () => database.list<Script>('scripts').map(({ id, name }) => ({ value: id, label: name })),
    'access.hosted.list': input => {
      const userId = requireAccount(input)
      return access.listHostedGrants(userId).map(({ scriptId, runNow }) => {
        const script = database.get<Script>('scripts', scriptId)
        return { userId, scriptId, runNow, canEnableRun: !!script && !runNow,
          name: script?.name ?? `已删除的托管（${scriptId}）`, runNowLabel: runNow ? '允许' : '不允许' }
      })
    },
    'access.routes.options': () => registry.delegatedRoutes().map(({ id, title, path }) => ({ value: id, label: `${title} · ${path}` })),
    'access.routes.list': input => {
      const userId = requireAccount(input)
      const routes = new Map(registry.delegatedRoutes().map(route => [route.id, route]))
      return access.listRouteGrants(userId).map(routeId => {
        const route = routes.get(routeId)
        return { userId, routeId, title: route?.title ?? `当前不可用（${routeId}）`, path: route?.path }
      })
    },
  }, {
    'access.account.create': input => auth.createAccount({ username: text(input, 'username', '用户名'), password: readPassword(input) }),
    'access.account.toggle': input => auth.setAccountEnabled(requireAccount(input, 'id'), readBoolean(input, 'value')),
    'access.account.reset-password': input => auth.resetAccountPassword(requireAccount(input), readPassword(input)),
    'access.hosted.grant': input => grantHosted(input, input.runNow === undefined ? false : readBoolean(input, 'runNow')),
    'access.hosted.enable-run': input => setRunPermission(input, true),
    'access.hosted.disable-run': input => setRunPermission(input, false),
    'access.hosted.revoke': input => access.setHostedGrant(requireAccount(input), text(input, 'scriptId', '托管'), null),
    'access.routes.grant': input => {
      const userId = requireAccount(input)
      const routeId = text(input, 'routeId', '页面')
      if (!registry.delegatedRoutes().some(route => route.id === routeId)) throw new Error('页面当前不可授权')
      return access.setRouteGrant(userId, routeId, true)
    },
    'access.routes.revoke': input => access.setRouteGrant(requireAccount(input), text(input, 'routeId', '页面'), false),
  })

  registry.pageRoutes(ctx, path => {
    const match = /^\/access\/users\/([\w-]+)$/u.exec(path)
    const user = match && account(match[1])
    if (!user) return
    return { id: 'access-user', path, nav: false, parent: accessPath, icon: 'settings', title: user.username,
      description: '管理登录密码、托管授权和页面访问权限。', components: accountWidgets(user.id) }
  })
}
