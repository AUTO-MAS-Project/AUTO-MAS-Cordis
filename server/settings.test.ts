import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from './app.ts'
import type { Component, Page } from './ui.ts'

test('settings contributions and plugin panels follow their owners', async () => {
  const root = await mkdtemp(join(tmpdir(), 'masc-settings-'))
  let app: Awaited<ReturnType<typeof createApp>> | undefined
  try {
    app = await createApp({ dataDir: root })
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const address = app.server.address()
    assert(address && typeof address === 'object')
    const api = `http://127.0.0.1:${address.port}/api/ui/v1`
    const requestPage = (path: string) => fetch(`${api}/page?${new URLSearchParams({ path })}`)
    const page = async (path: string): Promise<Page> => {
      const response = await requestPage(path)
      assert.equal(response.status, 200)
      return (await response.json()).page
    }
    const call = async <T>(kind: 'query' | 'actions', id: string, input?: unknown): Promise<T> => {
      const response = await fetch(`${api}/${kind}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, input }),
      })
      const result = await response.json()
      assert.equal(response.status, 200, JSON.stringify(result))
      return result.data
    }

    const settings = await page('/settings')
    assert(settings.components.some(component => component.items?.some(item => item.href === '/settings/notifications')))
    assert.equal((await page('/notifications')).path, '/settings/notifications')
    assert((await page('/settings/notifications')).components.some(component => component.action === 'notifications.add'))
    await call('actions', 'plugins.toggle', { id: 'settings', enabled: false })
    assert.equal((await requestPage('/settings')).status, 404)
    assert.deepEqual(await call('query', 'notifications.list'), [])
    const fallback = await call<{ panels: Component[] }>('query', 'plugins.detail', { id: 'notifications' })
    assert(fallback.panels.some(component => component.action === 'notifications.add'))
    await call('actions', 'plugins.toggle', { id: 'settings', enabled: true })
    assert.equal((await page('/notifications')).path, '/settings/notifications')
    const placed = await call<{ href: string; panels: Component[] }>('query', 'plugins.detail', { id: 'notifications' })
    assert.equal(placed.href, '/settings/notifications')
    assert.equal(placed.panels.length, 0)

    const navigation = (await (await fetch(`${api}/pages`)).json()).pages as Page[]
    for (const id of ['dashboard', 'scripts', 'queues', 'plans', 'history', 'plugins', 'settings', 'community']) {
      assert(navigation.some(entry => entry.id === id && entry.nav !== false), id)
    }
    for (const [id, name] of [
      ['devices', 'devices.capabilities'], ['maafw-projects', 'maafw.inspect'], ['market', 'market.search'],
      ['updates', 'updates.check'], ['data-management', 'backup.restore'],
    ]) {
      assert(!navigation.some(entry => entry.id === id && entry.nav !== false), id)
      const plugin = await call<{ panels: Component[] }>('query', 'plugins.detail', { id })
      assert(plugin.panels.some(component => component.query === name || component.action === name), id)
    }

    await writeFile(join(root, 'plugins', 'settings-example.mjs'), `
      export default { inject: ['mas.settings'], apply(ctx) {
        const settings = ctx.get('mas.settings')
        settings.section(ctx, 'notifications', { title: '通知设置', components: [{ type: 'text', title: '扩展通知', text: '已注册' }] })
      } }
    `)
    const extension = await call<{ id: string }>('actions', 'plugins.install', {
      name: 'Settings fixture', source: 'settings-example.mjs', trusted: true,
    })
    await call('actions', 'plugins.toggle', { id: extension.id, enabled: true })
    assert((await page('/settings/notifications')).components.some(component => component.title === '扩展通知'))
    await call('actions', 'plugins.toggle', { id: 'notifications', enabled: false })
    const remaining = await page('/settings/notifications')
    assert(remaining.components.some(component => component.title === '扩展通知'))
    assert(!remaining.components.some(component => component.action === 'notifications.add'))
    await call('actions', 'plugins.toggle', { id: extension.id, enabled: false })
    assert.equal((await requestPage('/settings/notifications')).status, 404)

    await call('actions', 'plugins.toggle', { id: 'devices', enabled: false })
    const devices = await call<{ panels?: Component[] }>('query', 'plugins.detail', { id: 'devices' })
    assert.equal(devices.panels?.length ?? 0, 0)
  } finally {
    await app?.close()
    await rm(root, { recursive: true, force: true })
  }
})
