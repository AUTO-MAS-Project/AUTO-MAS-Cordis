import type { Context } from 'cordis'
import { columns, field, text, ui } from '../features.ts'
import type { Component, Field, Input, Page } from '../ui.ts'
import type { CommunitySignIn } from './index.ts'
import { signLabels, type CommunityProvider } from './provider.ts'

const root = '/community'
const accountBase = `${root}/accounts`
const activityBase = `${root}/activity`
const title = '游戏社区'
const idOf = (input: Input) => text(input, 'id', '账号 ID')
const accountHref = (id: string) => `${accountBase}/${encodeURIComponent(id)}`
const activityHref = (id: string) => `${activityBase}/${encodeURIComponent(id)}`

type AccountRow = ReturnType<CommunitySignIn['list']>[number]

const sign = { id: 'community.run', label: '签到', visibleWhen: { key: 'canSign', equals: true } }
const refreshActivity = { id: 'community.activity.refresh', label: '刷新游戏信息', visibleWhen: { key: 'enabled', equals: true } }
const signColumns = columns(['name', '账号'], ['game', '游戏'], ['provider', '渠道'], ['enabled', '启用'],
  ['dailyAt', '每日签到时间'], ['status', '最近签到'], ['message', '结果'])
const activityColumns = columns(['name', '账号'], ['game', '游戏'], ['provider', '渠道'], ['activityStatus', '更新状态'],
  ['activityTime', '数据采集时间'], ['activitySummary', '数据摘要'])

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

function editor(profile: CommunityProvider, existing?: AccountRow): Component {
  return {
    type: 'form', title: '社区账号配置', action: 'community.save', submitLabel: '保存账号',
    successHref: existing ? accountHref(existing.id) : root,
    fixed: { profileId: profile.id, ...(existing ? { id: existing.id } : {}) },
    fields: credentialFields(profile, existing),
    initial: existing ? {
      name: existing.name,
      ...(profile.roleRequired ? { roleUid: existing.roleUid } : {}),
      ...(profile.serverRequired ? { server: existing.server } : {}),
    } : undefined,
  }
}

function profileChoices(profiles: readonly CommunityProvider[]): Component[] {
  const groups = new Map<string, CommunityProvider[]>()
  for (const profile of profiles) {
    const entries = groups.get(profile.platform) ?? []
    entries.push(profile)
    groups.set(profile.platform, entries)
  }
  return [...groups].map(([platform, entries]) => ({
    type: 'choices', title: platform,
    items: entries.map(profile => ({
      label: profile.title, href: `${accountBase}/new/${encodeURIComponent(profile.id)}`,
      ...(profile.activity ? { tag: '支持游戏信息' } : {}),
    })),
  }))
}

export function communityPages(ctx: Context, community: CommunitySignIn) {
  const registry = ui(ctx)
  const account = (id?: string) => id ? community.list().find(row => row.id === id) : undefined
  const profile = (id?: string) => id ? community.profiles().find(entry => entry.id === id) : undefined
  const accounts = (input: Input) => {
    const id = text(input, 'id', '账号 ID', false)
    const known = new Set(community.profiles().map(profile => profile.id))
    return community.list().filter(row => !id || row.id === id)
      .map(row => ({ ...row, canSign: row.enabled && known.has(row.profileId) }))
  }

  registry.scope(ctx, {
    id: 'community', path: root, title, icon: 'community',
    description: '管理账号、每日签到计划和签到记录。',
    links: [{ label: '游戏信息', href: activityBase }, { label: '添加账号', href: `${accountBase}/new`, primary: true }],
    components: [{
      type: 'table', title: '社区账号', query: 'community.accounts', columns: signColumns,
      rowActions: [sign, { label: '管理', href: `${accountBase}/{id}` }],
    }],
  }, {
    'community.list': () => community.list(),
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
    'community.save': input => community.save({
      id: text(input, 'id', '账号 ID', false) || undefined,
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
    if (path === activityBase) {
      return {
        id: 'community-activity', path, nav: false, parent: root, title: '游戏信息', icon: 'community',
        description: '查看各账号最近一次获取的游戏数据。',
        links: [{ label: '账号与签到', href: root }],
        components: [{
          type: 'table', title: '可查询游戏信息的账号', query: 'community.activity-list', columns: activityColumns,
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

    if (path === `${accountBase}/new`) {
      const choices = profileChoices(community.profiles())
      return {
        id: 'community-new', path, nav: false, parent: root, title: '添加社区账号', icon: 'community',
        description: '选择社区渠道和游戏。',
        components: choices.length ? choices : [{ type: 'text', title: '添加社区账号', text: '暂无可用的社区渠道。' }],
      }
    }
    const create = /^\/community\/accounts\/new\/([^/]+)$/.exec(path)
    if (create) {
      const provider = profile(decode(create[1]))
      if (!provider) return
      return {
        id: 'community-account-new', path, nav: false, parent: `${accountBase}/new`, title: `添加${provider.title}账号`, icon: 'community',
        description: provider.platform, components: [editor(provider)],
      }
    }

    const match = /^\/community\/accounts\/([^/]+)(?:\/(edit|schedule|remove))?$/.exec(path)
    const entry = match && account(decode(match[1]))
    if (!match || !entry) return
    const provider = profile(entry.profileId)
    const parent = accountHref(entry.id)
    const descriptor = { path, nav: false, icon: 'community', description: `${entry.game} · ${entry.provider}` } satisfies Partial<Page>
    switch (match[2]) {
      case 'edit': return provider && {
        ...descriptor, id: 'community-account-edit', parent, title: '编辑社区账号', components: [editor(provider, entry)],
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
          type: 'form', title: '确认删除', action: 'community.remove', submitLabel: '删除账号', successHref: root,
          fixed: { id: entry.id }, fields: [field('confirmed', '确认删除此账号及其签到和游戏信息记录', { kind: 'boolean' })],
        }],
      }
      default: return {
        ...descriptor, id: 'community-account', parent: root, title: entry.name, links: [
          ...(provider ? [{ label: '编辑账号', href: `${parent}/edit`, primary: true }] : []),
          { label: '每日签到计划', href: `${parent}/schedule` },
          ...(entry.canReadActivity ? [{ label: '游戏信息', href: activityHref(entry.id) }] : []),
          { label: '删除账号', href: `${parent}/remove` },
        ],
        components: [{
          type: 'table', title: '签到状态', query: 'community.accounts', queryInput: { id: entry.id },
          columns: [...signColumns.slice(1), ...columns(['time', '签到时间']),
            ...(entry.roleUid ? columns(['roleUid', '角色 UID']) : []), ...(entry.server ? columns(['server', '区服']) : [])],
          rowActions: [sign, { id: 'community.toggle', label: '切换启用' }],
        }],
      }
    }
  })
}
