import type { Context } from 'cordis'
import type { BrowserAccessListener } from './browser-access.ts'
import { ui } from './features.ts'
import type { SettingsService } from './settings.ts'

export function registerBrowserAccessSettings(ctx: Context, listener: BrowserAccessListener) {
  const settings = ctx.get('mas.settings') as SettingsService
  const initial = listener.status()
  settings.section(ctx, 'access', { title: '服务与访问', components: [
    { type: 'metrics', title: '浏览器访问状态', query: 'settings.browser-access.status' },
    { type: 'form', title: '浏览器访问', action: 'settings.browser-access.save', initial, submitLabel: '应用监听配置', fields: [
      { key: 'enabled', label: '开放浏览器访问', kind: 'boolean', hint: '管理员和普通用户使用控制台账号登录。' },
      { key: 'host', label: '监听 IP 地址', kind: 'select', required: true, options: [
        { label: 'IPv4 本机 127.0.0.1', value: '127.0.0.1' }, { label: 'IPv6 本机 ::1', value: '::1' },
      ] },
      { key: 'port', label: '监听端口', kind: 'number', required: true },
      { key: 'origin', label: '浏览器访问地址', hint: '保留 Host 并转发 WebSocket 的 HTTPS 反向代理地址。' },
    ] },
  ] })
  ui(ctx).scope(ctx, undefined, {
    'settings.browser-access.status': () => {
      const status = listener.status()
      return [
        { label: '浏览器监听', value: status.listening ? '运行中' : status.enabled ? '未启动' : '已关闭', detail: status.error },
        { label: '浏览器访问地址', value: status.listening ? status.origin : undefined },
      ]
    },
  }, {
    'settings.browser-access.save': async input => {
      Object.assign(initial, await listener.configure(input))
      return { message: initial.error ?? (initial.listening ? '浏览器监听已开启' : '浏览器监听已关闭') }
    },
  })
}
