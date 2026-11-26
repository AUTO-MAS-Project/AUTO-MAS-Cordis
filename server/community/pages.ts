import type { Context } from 'cordis'
import { columns, field, text, ui } from '../features.ts'
import type { Component, Field, Input, Page } from '../ui.ts'
import type { CommunitySignIn } from './index.ts'
import { signLabels, type CommunityProvider } from './provider.ts'

const root = '/community'
const accountBase = `${root}/accounts`
const activityBase = `${root}/activity`
const userBase = `${root}/users`
const credentialsPath = `${root}/credentials`
const title = '游戏社区'
const idOf = (input: Input) => text(input, 'id', '账号 ID')
const accountHref = (id: string) => `${accountBase}/${encodeURIComponent(id)}`
const activityHref = (id: string) => `${activityBase}/${encodeURIComponent(id)}`
const userHref = (id: string) => `${userBase}/${encodeURIComponent(id)}`

type AccountRow = ReturnType<CommunitySignIn['list']>[number]
type UserRow = ReturnType<CommunitySignIn['users']>[number]

const sign = { id: 'community.run', label: '签到', visibleWhen: { key: 'canSign', equals: true } }
const refreshActivity = { id: 'community.activity.refresh', label: '刷新游戏信息', visibleWhen: { key: 'enabled', equals: true } }
const signColumns = columns(['name', '账号'], ['game', '游戏'], ['provider', '渠道'], ['enabled', '启用'],
  ['dailyAt', '每日签到时间'], ['status', '最近签到'], ['message', '结果'])
const activityColumns = columns(['name', '账号'], ['game', '游戏'], ['provider', '渠道'], ['activityStatus', '更新状态'],
  ['activityTime', '数据采集时间'], ['activitySummary', '数据摘要'])
const credentialActions = [sign, { label: '管理', href: `${accountBase}/{id}` }]
const officialLogin = new Map([
  ['米游社', 'https://www.miyoushe.com/'],
  ['森空岛', 'https://www.skland.com/'],
  ['云原神', 'https://ys.mihoyo.com/cloud/'],
])

function loginLinks(profile: CommunityProvider): Page['links'] {
  const href = officialLogin.get(profile.platform)
  return href ? [{ label: `打开${profile.platform}官方登录`, href, external: true }] : []
}

function decode(segment: string) {
  try { return decodeURIComponent(segment) } catch { return undefined }
}

function credentialFields(profile: CommunityProvider, existing?: AccountRow): Field[] {
  return [
    field('name', '账号称呼', { required: true }),
    ...(profile.roleRequired ? [field('roleUid', '角色 UID', { required: true })] : []),
    ...(profile.serverRequired ? [field('server', '区服', { required: true, hint: profile.serverHint ?? '填写社区渠道使用的区服标识。' })] : []),
    field('credential', '社区凭据', {
      kind: 'password', required: !existing,
      hint: [profile.credentialHint, existing ? '留空可保留已保存的凭据。' : undefined].filter(Boolean).join(' '),
    }),
  ]
}

function editor(profile: CommunityProvider, options: { existing?: AccountRow; user?: UserRow; users?: UserRow[] } = {}): Component {
  const { existing, user, users } = options
  return {
    type: 'form', title: '社区账号配置', action: 'community.save', submitLabel: '保存账号',
    successHref: existing ? accountHref(existing.id) : user ? userHref(user.id) : credentialsPath,
    fixed: { profileId: profile.id, ...(user ? { userId: user.id } : {}), ...(existing ? { id: existing.id } : {}) },
    fields: [
      ...(existing && users && users.length > 1 ? [field('userId', '所属用户', {
        kind: 'select', required: true, options: users.map(user => ({ label: user.name, value: user.id })),
      })] : []),
      ...credentialFields(profile, existing),
    ],
    initial: existing ? {
      name: existing.name,
      userId: existing.userId,
      ...(profile.roleRequired ? { roleUid: existing.roleUid } : {}),
      ...(profile.serverRequired ? { server: existing.server } : {}),
    } : undefined,
  }
}

function profileChoices(profiles: readonly CommunityProvider[], base: string): Component[] {
  const groups = new Map<string, CommunityProvider[]>()
  for (const profile of profiles) {
    const entries = groups.get(profile.platform) ?? []
    entries.push(profile)
    groups.set(profile.platform, entries)
  }
  return [...groups].map(([platform, entries]) => ({
    type: 'choices', title: platform,
    items: entries.map(profile => ({
      label: profile.title, href: `${base}/${encodeURIComponent(profile.id)}`,
      ...(profile.activity ? { tag: '支持游戏信息' } : {}),
    })),
  }))
}

function userForm(user?: UserRow): Component {
  return {
    type: 'form', title: '社区用户配置', action: 'community.user.save', submitLabel: '保存用户',
    successHref: user ? userHref(user.id) : `${userBase}/{id}`,
    fixed: user ? { id: user.id } : undefined, initial: user ? { name: user.name } : undefined,
    fields: [field('name', '用户称呼', { required: true })],
  }
}

export function communityPages(ctx: Context, community: CommunitySignIn) {
  const registry = ui(ctx)
  const account = (id?: string) => id ? community.list().find(row => row.id === id) : undefined
  const profile = (id?: string) => id ? community.profiles().find(entry => entry.id === id) : undefined
  const accounts = (input: Input) => {
    const id = text(input, 'id', '账号 ID', false)
    const userId = text(input, 'userId', '用户 ID', false)
    const known = new Set(community.profiles().map(profile => profile.id))
    return community.list().filter(row => (!id || row.id === id) && (!userId || row.userId === userId))
      .map(row => ({ ...row, canSign: row.enabled && known.has(row.profileId) }))
  }
  const createCredential = (path: string, base: string, parent: string, user?: UserRow): Page | undefined => {
    if (path === base) return {
      id: 'community-new', path, nav: false, parent, title: '添加社区账号', icon: 'community',
      description: '选择渠道和游戏，然后打开官网登录或导入已有凭据。',
      components: profileChoices(community.profiles(), base),
    }
    if (!path.startsWith(`${base}/`)) return
    const item = profile(decode(path.slice(base.length + 1)))
    if (!item) return
    return {
      id: 'community-account-new', path, nav: false, parent: base, title: `添加${item.title}账号`, icon: 'community',
      description: `${item.platform} · 官网登录后，请回到这里粘贴已取得的授权凭据。官方会话留在官网窗口。`,
      links: loginLinks(item), components: [editor(item, { user })],
    }
  }

  registry.scope(ctx, {
    id: 'community', path: root, title, icon: 'community',
    description: '按用户管理多个社区凭据、签到计划和游戏信息。',
    links: [{ label: '游戏信息', href: activityBase }, { label: '全部凭据', href: credentialsPath },
      { label: '添加用户', href: `${userBase}/new`, primary: true }],
    components: [{
      type: 'table', title: '社区用户', query: 'community.users',
      columns: columns(['name', '用户'], ['providerSummary', '社区渠道'], ['credentialCount', '凭据数量']),
      rowActions: [{ label: '管理凭据', href: `${userBase}/{id}` }],
    }],
  }, {
    'community.list': () => community.list(),
    'community.users': () => community.users().map(user => ({ ...user, providerSummary: user.providers.join('、') })),
    'community.accounts': accounts,
    'community.activity-list': input => {
      const id = text(input, 'id', '账号 ID', false)
      const rows = community.list().filter(row => row.canReadActivity && (!id || row.id === id))
      return id ? rows.map(row => {
        const record = community.activity(row.id)
        return { ...row, lastAttemptTime: record?.time, activityNote: record?.message }
      }) : rows
    },
    'community.activity-metrics': input => community.activity(idOf(input))?.metrics ?? [],
  }, {
    'community.user.save': input => community.saveUser({
      id: text(input, 'id', '用户 ID', false) || undefined,
      name: text(input, 'name', '用户称呼'),
    }),
    'community.user.remove': input => {
      if (input.confirmed !== true) throw new Error('请确认删除社区用户')
      community.removeUser(text(input, 'id', '用户 ID'))
    },
    'community.save': input => community.save({
      id: text(input, 'id', '账号 ID', false) || undefined,
      userId: text(input, 'userId', '用户 ID', false) || undefined,
      profileId: text(input, 'profileId', '社区渠道', false) || undefined,
      name: text(input, 'name', '账号称呼'),
      credential: text(input, 'credential', '社区凭据', false) || undefined,
      roleUid: text(input, 'roleUid', '角色 UID', false) || undefined,
      server: text(input, 'server', '区服', false) || undefined,
    }),
    'community.run': async input => {
      const result = await community.run(idOf(input))
      return {
        status: signLabels[result.status], time: result.time, summary: result.message, gainSeconds: result.gainSeconds,
        message: result.status === 'failed' || result.status === 'verification' ? '已记录签到结果' : result.message,
      }
    },
    'community.toggle': input => community.toggle(idOf(input)),
    'community.schedule': input => community.schedule(idOf(input), input.daily === true ? text(input, 'time', '签到时间') : undefined),
    'community.remove': input => {
      if (input.confirmed !== true) throw new Error('请确认删除社区账号')
      community.remove(idOf(input))
    },
    'community.activity.refresh': async input => {
      const result = await community.refreshActivity(idOf(input))
      return { status: result.status, time: result.time, message: result.status === 'success' ? '游戏信息已更新' : '已记录游戏信息更新结果' }
    },
  })

  registry.pageRoutes(ctx, path => {
    if (path === credentialsPath) return {
      id: 'community-credentials', path, nav: false, parent: root, title: '全部凭据', icon: 'community',
      links: [{ label: '游戏信息', href: activityBase }, { label: '添加账号', href: `${accountBase}/new`, primary: true }],
      components: [{
        type: 'table', title: '社区账号', query: 'community.accounts',
        columns: [...columns(['userName', '所属用户']), ...signColumns], rowActions: credentialActions,
      }],
    }

    if (path === `${userBase}/new`) return {
      id: 'community-user-new', path, nav: false, parent: root, title: '添加社区用户', icon: 'community',
      components: [userForm()],
    }
    const userMatch = /^\/community\/users\/([^/]+)(?:\/(.*))?$/.exec(path)
    if (userMatch) {
      const id = decode(userMatch[1])
      const user = id && community.user(id)
      if (!user) return
      const parent = userHref(user.id)
      const base = `${parent}/credentials`
      switch (userMatch[2]) {
        case undefined: return {
          id: 'community-user', path, nav: false, parent: root, title: user.name, icon: 'community',
          links: [{ label: '添加凭据', href: base, primary: true }, { label: '编辑用户', href: `${parent}/edit` },
            ...(user.credentialCount ? [] : [{ label: '删除用户', href: `${parent}/remove` }])],
          components: [{
            type: 'table', title: '社区凭据', query: 'community.accounts', queryInput: { userId: user.id },
            columns: signColumns, rowActions: credentialActions,
          }],
        }
        case 'edit': return {
          id: 'community-user-edit', path, nav: false, parent, title: '编辑社区用户', icon: 'community',
          components: [userForm(user)],
        }
        case 'remove': return user.credentialCount ? undefined : {
          id: 'community-user-remove', path, nav: false, parent, title: '删除社区用户', icon: 'community',
          components: [{
            type: 'form', title: '确认删除', action: 'community.user.remove', submitLabel: '删除用户', successHref: root,
            fixed: { id: user.id }, fields: [field('confirmed', `确认删除用户「${user.name}」`, { kind: 'boolean' })],
          }],
        }
        default: return createCredential(path, base, parent, user)
      }
    }

    if (path === activityBase) {
      return {
        id: 'community-activity', path, nav: false, parent: root, title: '游戏信息', icon: 'community',
        description: '查看各账号最近一次获取的游戏数据。',
        links: [{ label: '账号与签到', href: root }],
        components: [{
          type: 'table', title: '可查询游戏信息的账号', query: 'community.activity-list',
          columns: [...columns(['userName', '所属用户']), ...activityColumns],
          rowActions: [{ label: '查看数据', href: `${activityBase}/{id}` }, refreshActivity],
        }],
      }
    }
    const activity = /^\/community\/activity\/([^/]+)$/.exec(path)
    if (activity) {
      const entry = account(decode(activity[1]))
      if (!entry?.canReadActivity) return
      return {
        id: 'community-activity-detail', path, nav: false, parent: activityBase, title: `${entry.name} · 游戏信息`, icon: 'community',
        description: `${entry.game} · ${entry.provider}`,
        links: [{ label: '账号与签到', href: accountHref(entry.id) }],
        components: [
          { type: 'metrics', title: '游戏数据', query: 'community.activity-metrics', queryInput: { id: entry.id } },
          { type: 'table', title: '更新记录', query: 'community.activity-list', queryInput: { id: entry.id },
            columns: columns(['activityStatus', '更新状态'], ['lastAttemptTime', '最近尝试'],
              ['activityTime', '当前数据采集时间'], ['activityNote', '结果']), rowActions: [refreshActivity] },
        ],
      }
    }

    const credentialPage = createCredential(path, `${accountBase}/new`, credentialsPath)
    if (credentialPage) return credentialPage

    const match = /^\/community\/accounts\/([^/]+)(?:\/(edit|schedule|remove))?$/.exec(path)
    const entry = match && account(decode(match[1]))
    if (!match || !entry) return
    const provider = profile(entry.profileId)
    const parent = accountHref(entry.id)
    const ownerPage = userHref(entry.userId)
    const descriptor = { path, nav: false, icon: 'community', description: `${entry.game} · ${entry.provider}` } satisfies Partial<Page>
    switch (match[2]) {
      case 'edit': return provider && {
        ...descriptor, id: 'community-account-edit', parent, title: '编辑社区账号',
        links: loginLinks(provider), components: [editor(provider, { existing: entry, users: community.users() })],
      }
      case 'schedule': return {
        ...descriptor, id: 'community-account-schedule', parent, title: '每日签到计划', components: [{
          type: 'form', title: '自动签到', action: 'community.schedule', submitLabel: '保存计划', successHref: parent,
          fixed: { id: entry.id }, initial: { daily: Boolean(entry.dailyAt), time: entry.dailyAt },
          fields: [
            field('daily', '启用每日自动签到', { kind: 'boolean' }),
            field('time', '签到时间（北京时间，HH:MM）', {
              required: true, visibleWhen: { key: 'daily', equals: true },
              hint: '每日自动尝试一次。后端在设定时间后启动时会补跑。',
            }),
          ],
        }],
      }
      case 'remove': return {
        ...descriptor, id: 'community-account-remove', parent, title: '删除社区账号', components: [{
          type: 'form', title: '确认删除', action: 'community.remove', submitLabel: '删除账号', successHref: ownerPage,
          fixed: { id: entry.id }, fields: [field('confirmed', '确认删除此账号及其签到和游戏信息记录', { kind: 'boolean' })],
        }],
      }
      default: return {
        ...descriptor, id: 'community-account', parent: ownerPage, title: entry.name, links: [
          ...(provider ? [{ label: '编辑账号', href: `${parent}/edit`, primary: true }] : []),
          { label: '每日签到计划', href: `${parent}/schedule` },
          ...(entry.canReadActivity ? [{ label: '游戏信息', href: activityHref(entry.id) }] : []),
          { label: '删除账号', href: `${parent}/remove` },
        ],
        components: [{
          type: 'table', title: '签到状态', query: 'community.accounts', queryInput: { id: entry.id },
          columns: [...columns(['userName', '所属用户']), ...signColumns.slice(1), ...columns(['time', '签到时间']),
            ...(entry.roleUid ? columns(['roleUid', '角色 UID']) : []), ...(entry.server ? columns(['server', '区服']) : [])],
          rowActions: [sign, { id: 'community.toggle', label: '切换启用' }],
        }],
      }
    }
  })
}
