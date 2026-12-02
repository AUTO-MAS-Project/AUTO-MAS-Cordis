import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { type Context } from 'cordis'
import { Store, type Row } from './storage.ts'
import type { SettingsService } from './settings.ts'
import { type Component, type Input, UiRegistry } from './ui.ts'
import { deliveryError, NotificationError, type NotificationService } from './notifications/service.ts'
import { CredentialVault, type EncryptedCredential } from './community/vault.ts'

const exec = promisify(execFile)
type Target = Row & { name: string; url?: string; secret?: EncryptedCredential; enabled: boolean; failureOnly?: boolean; community?: boolean }
const webhookKey = (id: string) => `notification-webhook:${id}`

function configured(input: Input, name: string): string {
  const value = input[name]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少配置: ${name}`)
  return value.trim()
}

export async function notifications(ctx: Context, dataDir: string) {
  const ui = ctx.get('mas.ui') as UiRegistry
  const store = ctx.get('mas.storage-core') as Store
  const notifications = ctx.get('mas.notifications') as NotificationService
  const vault = new CredentialVault(dataDir, 'plugin')
  const legacy = store.list<Target>('notifications').filter(target => target.url)
  if (legacy.length) {
    const encrypted = await Promise.all(legacy.map(async target => ({ target, secret: target.secret ?? await vault.seal(webhookKey(target.id), target.url!) })))
    store.transaction(() => {
      for (const { target, secret } of encrypted) {
        const current = store.get<Target>('notifications', target.id)
        if (!current || current.url !== target.url) continue
        const { url, ...rest } = current
        store.put<Target>('notifications', { ...rest, secret })
      }
    })
  }

  async function deliver(target: Target, payload: unknown, signal: AbortSignal) {
    try {
      if (!target.secret) throw new NotificationError('Webhook 地址未配置')
      const address = await vault.reveal(webhookKey(target.id), target.secret).catch(() => {
        throw new NotificationError('Webhook 地址无法读取，请重新配置')
      })
      const response = await fetch(address, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      })
      await response.body?.cancel()
      if (!response.ok) throw new NotificationError(`Webhook 返回 HTTP ${response.status}`)
      if (!signal.aborted) store.put('notification-results', { id: target.id, status: '已送达', time: new Date().toISOString() })
    } catch (error) {
      if (!signal.aborted) store.put('notification-results', { id: target.id, status: '发送失败', time: new Date().toISOString(), error: deliveryError(error) })
      throw error
    }
  }

  notifications.register(ctx, { id: 'notifications', label: 'Webhook 通知', events: ['task', 'community'], async send(message, signal, targetId) {
    const targets = store.list<Target>('notifications').filter(target => message.type === 'test'
      ? target.id === targetId : target.enabled && (!target.failureOnly || message.failed)
        && (message.type !== 'community' || target.community))
    if (!targets.length) return 'skipped'
    const outcomes = await Promise.allSettled(targets.map(target => deliver(target, message.payload ?? message, signal)))
    const failed = outcomes.filter(outcome => outcome.status === 'rejected').length
    if (failed) throw new NotificationError(`${failed} 个 Webhook 发送失败`)
    return 'sent'
  } })
  const components: Component[] = [
    { type: 'table', title: 'Webhook 通知', query: 'notifications.list', columns: [
      { key: 'name', label: '名称' }, { key: 'enabled', label: '启用', toggle: 'notifications.toggle' },
      { key: 'community', label: '签到汇总', toggle: 'notifications.community' }, { key: 'status', label: '最新发送' },
    ], rowActions: [{ id: 'notifications.test', label: '测试' }, { id: 'notifications.toggle', label: '切换启用' }] },
    { type: 'form', title: '新增 Webhook', action: 'notifications.add', initial: { name: '新 Webhook' }, fields: [
      { key: 'name', label: '名称', required: true }, { key: 'url', label: 'Webhook URL', kind: 'password', required: true },
      { key: 'failureOnly', label: '仅失败时发送', kind: 'boolean' },
      { key: 'community', label: '同时发送游戏社区签到汇总', kind: 'boolean' },
    ] },
  ]
  ctx.inject(['mas.settings'], nested => {
    const settings = nested.get('mas.settings') as SettingsService
    settings.section(nested, 'notifications', { title: '通知设置', description: '配置任务运行结果的通知方式', aliases: ['/notifications'], pluginId: 'notifications', components })
  })
  ui.panel(ctx, 'notifications', components, { 'notifications.list': () => store.list<Target>('notifications').map(target => ({
    id: target.id, name: target.name, enabled: Boolean(target.enabled), community: target.community === true,
    status: store.get('notification-results', target.id)?.status,
  })) }, {
    'notifications.add': async input => {
      const url = new URL(configured(input, 'url'))
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('请输入有效的 HTTP(S) Webhook')
      const id = randomUUID()
      const secret = await vault.seal(webhookKey(id), url.href)
      store.put<Target>('notifications', { id, name: configured(input, 'name'), secret, enabled: true,
        failureOnly: input.failureOnly === true, community: input.community === true })
      return { id }
    },
    'notifications.test': async input => {
      const target = store.get<Target>('notifications', configured(input, 'id'))
      if (!target) throw new Error('Webhook 不存在')
      await notifications.test('notifications', target.id)
    },
    'notifications.toggle': input => {
      const target = store.get<Target>('notifications', configured(input, 'id'))
      if (!target) throw new Error('Webhook 不存在')
      const { value } = input
      if (value !== undefined && typeof value !== 'boolean') throw new Error('启用状态必须为布尔值')
      const enabled = value ?? !target.enabled
      store.put('notifications', { ...target, enabled })
      return { enabled }
    },
    'notifications.community': input => {
      const target = store.get<Target>('notifications', configured(input, 'id'))
      if (!target) throw new Error('Webhook 不存在')
      if (typeof input.value !== 'boolean') throw new Error('启用状态必须为布尔值')
      return { enabled: store.put<Target>('notifications', { ...target, community: input.value }).community }
    },
  })
}

export function devices(ctx: Context) {
  const ui = ctx.get('mas.ui') as UiRegistry
  ui.panel(ctx, 'devices', [
    { type: 'metrics', title: '控制器能力', query: 'devices.capabilities' },
    { type: 'table', title: '已连接设备', query: 'devices.adb', columns: [{ key: 'id', label: '设备序列号' }, { key: 'status', label: '状态' }, { key: 'details', label: '详情' }] },
    { type: 'form', title: '扫描 ADB 设备', action: 'devices.scan', result: true, fields: [{ key: 'adb', label: 'ADB 路径（留空使用 PATH）' }] },
  ], {
    'devices.capabilities': () => [
      { label: '主机', value: process.platform }, { label: 'ADB', value: '可配置' },
      { label: 'Win32', value: process.platform === 'win32' ? '支持' : '仅 Windows' },
    ],
    'devices.adb': () => latest,
  }, {
    'devices.scan': async input => {
      const adb = typeof input.adb === 'string' && input.adb.trim() || 'adb'
      const { stdout } = await exec(adb, ['devices', '-l'], { timeout: 10000, windowsHide: true })
      latest = stdout.split(/\r?\n/).flatMap(line => {
        const match = line.match(/^(\S+)\s+(device|offline|unauthorized|recovery|sideload|bootloader)\b\s*(.*)$/)
        return match ? [{ id: match[1], status: match[2], details: match[3] }] : []
      })
      return { count: latest.length }
    },
  })
  let latest: Row[] = []
}
