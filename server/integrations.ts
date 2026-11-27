import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { type Context } from 'cordis'
import { type Run } from './execution.ts'
import { Store, type Row } from './storage.ts'
import type { SettingsService } from './settings.ts'
import { type Component, type Input, UiRegistry } from './ui.ts'

const exec = promisify(execFile)
type Target = Row & { name: string; url: string; enabled: boolean; failureOnly?: boolean }

function configured(input: Input, name: string): string {
  const value = input[name]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少配置: ${name}`)
  return value.trim()
}

export function notifications(ctx: Context) {
  const ui = ctx.get('mas.ui') as UiRegistry
  const store = ctx.get('mas.store') as Store
  const abort = new AbortController()
  const deliveries = new Set<Promise<void>>()
  ctx.effect(() => async () => { abort.abort(); await Promise.allSettled(deliveries) })

  async function deliver(target: Target, payload: unknown) {
    try {
      const response = await fetch(target.url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      })
      await response.body?.cancel()
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      store.put('notification-results', { id: target.id, status: '已送达', time: new Date().toISOString() })
    } catch (error) {
      if (!abort.signal.aborted) store.put('notification-results', { id: target.id, status: '发送失败', time: new Date().toISOString(), error: String(error) })
    }
  }

  ctx.on('mas/run-finished', (run: Run) => {
    for (const target of store.list<Target>('notifications')) {
      if (!target.enabled || (target.failureOnly && run.status !== 'error')) continue
      const delivery = deliver(target, { type: 'run.finished', id: run.id, name: run.name, status: run.status, finished: run.finished })
      deliveries.add(delivery)
      void delivery.finally(() => deliveries.delete(delivery))
    }
  })
  const components: Component[] = [
    { type: 'table', title: 'Webhook 通知', query: 'notifications.list', columns: [
      { key: 'name', label: '名称' }, { key: 'enabled', label: '启用', toggle: 'notifications.toggle' }, { key: 'status', label: '最新发送' },
    ], rowActions: [{ id: 'notifications.test', label: '测试' }, { id: 'notifications.toggle', label: '切换启用' }] },
    { type: 'form', title: '新增 Webhook', action: 'notifications.add', initial: { name: '新 Webhook' }, fields: [
      { key: 'name', label: '名称', required: true }, { key: 'url', label: 'Webhook URL', kind: 'password', required: true },
      { key: 'failureOnly', label: '仅失败时发送', kind: 'boolean' },
    ] },
  ]
  ctx.inject(['mas.settings'], nested => {
    const settings = nested.get('mas.settings') as SettingsService
    settings.section(nested, 'notifications', { title: '通知设置', description: '配置任务运行结果的通知方式', aliases: ['/notifications'], pluginId: 'notifications', components })
  })
  ui.panel(ctx, 'notifications', components, { 'notifications.list': () => store.list<Target>('notifications').map(target => ({
    id: target.id, name: target.name, enabled: Boolean(target.enabled), status: store.get('notification-results', target.id)?.status,
  })) }, {
    'notifications.add': input => {
      const url = new URL(configured(input, 'url'))
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('请输入有效的 HTTP(S) Webhook')
      const id = randomUUID()
      store.put<Target>('notifications', { id, name: configured(input, 'name'), url: url.href, enabled: true, failureOnly: input.failureOnly === true })
      return { id }
    },
    'notifications.test': async input => {
      const target = store.get<Target>('notifications', configured(input, 'id'))
      if (!target) throw new Error('Webhook 不存在')
      const delivery = deliver(target, { type: 'notification.test' })
      deliveries.add(delivery)
      try { await delivery } finally { deliveries.delete(delivery) }
      const status = store.get('notification-results', target.id)?.status
      if (status !== '已送达') throw new Error('Webhook 发送失败')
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
