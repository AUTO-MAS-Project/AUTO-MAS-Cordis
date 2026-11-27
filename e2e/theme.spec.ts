import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { createApp } from '../server/app.ts'
import type { ThemeSnapshot } from '../server/theme.ts'

async function start(token?: string) {
  const temp = await realpath(tmpdir())
  const dataDir = await mkdtemp(join(temp, 'mas-theme-browser-'))
  const app = await createApp({ dataDir, token })
  const close = async () => {
    await app.close()
    const path = await realpath(dataDir)
    assert.equal(dirname(path), temp)
    assert.match(basename(path), /^mas-theme-browser-/u)
    await rm(path, { recursive: true, force: true })
  }
  try {
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const bound = app.server.address()
    if (!bound || typeof bound === 'string') throw new Error('HTTP address is unavailable')
    return { origin: `http://127.0.0.1:${bound.port}`, dataDir, close }
  } catch (error) {
    await close()
    throw error
  }
}

async function action<T>(page: Page, origin: string, id: string, input: unknown, token?: string) {
  const response = await page.request.post(`${origin}/api/ui/v1/actions`, { data: { id, input },
    headers: token ? { authorization: `Bearer ${token}` } : undefined })
  const result = await response.json()
  expect(response.ok(), JSON.stringify(result)).toBeTruthy()
  return result.data as T
}

async function choose(page: Page, form: Locator, label: string, text: string) {
  const field = form.locator('.el-form-item').filter({ has: page.getByText(label, { exact: true }) })
  await field.locator('.el-select').click()
  await page.getByRole('option', { name: text, exact: true }).click()
}

const primary = (page: Page) => page.locator('html').evaluate(root => getComputedStyle(root).getPropertyValue('--mas-primary').trim())
const backdrop = (card: Locator) => card.evaluate(node => getComputedStyle(node, '::before').backdropFilter)

test('铃兰黄 is discoverable and applies its wallpaper and three card layers', async ({ page }) => {
  const { origin, close } = await start()
  try {
    await page.goto(`${origin}/plugins`)
    await page.getByRole('textbox', { name: '搜索插件' }).fill('铃兰黄')
    await expect(page.getByRole('button', { name: /^主题/u })).toBeVisible()
    await page.getByRole('button', { name: /theme-suzuran.*铃兰黄/u }).click()
    await expect(page.getByRole('heading', { name: 'theme-suzuran', exact: true })).toBeVisible()
    await expect(page.getByText('mas.theme', { exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: '打开功能页' })).toHaveAttribute('href', '/settings')

    const script = await action<{ id: string }>(page, origin, 'scripts.create', { name: '虚化层级验证', command: process.execPath })
    const snapshot = await action<ThemeSnapshot>(page, origin, 'theme.appearance.save', { themeId: 'suzuran', mode: 'light' })
    const wallpaper = snapshot.themes.find(theme => theme.id === 'suzuran')!.assets['background.workspace']
    const wallpaperResponse = page.waitForResponse(origin + wallpaper)
    await page.goto(`${origin}/scheduler`)
    const response = await wallpaperResponse
    expect(response.ok()).toBeTruthy()
    expect(response.headers()['content-type']).toBe('image/webp')
    await expect(page.locator('.main-shell')).toHaveCSS('background-image', /\/themes\/suzuran\/.*workspace\.webp/u)
    await page.getByLabel('运行目标').selectOption(`script:${script.id}`)
    const panel = page.locator('.tasks-panel')
    const card = page.locator('.workbench-toolbar')
    const inset = page.locator('.task-group').first()
    await expect.poll(() => backdrop(panel)).toBe('blur(14px)')
    await expect.poll(() => backdrop(card)).toBe('blur(9px)')
    await expect.poll(() => backdrop(inset)).toBe('blur(5px)')
    await expect.poll(() => card.evaluate(node => getComputedStyle(node, '::before').backgroundColor)).toMatch(/0\.82\)$/u)

    await action(page, origin, 'theme.appearance.save', { themeId: 'default', mode: 'light' })
    await expect(page.locator('.main-shell')).not.toHaveCSS('background-image', /workspace\.webp/u)
    for (const element of [panel, card, inset]) await expect.poll(() => backdrop(element)).toBe('none')
  } finally { await close() }
})

test('preview stays in one tab and saving a theme updates a running workbench', async ({ page, context }) => {
  const { origin, close } = await start()
  try {
    const settings = await context.newPage()
    const script = await action<{ id: string }>(page, origin, 'scripts.create', {
      name: '主题切换验证', command: process.execPath,
      args: JSON.stringify(['-e', 'console.log("theme test task is running"); setInterval(() => {}, 1000)']),
    })
    await page.goto(`${origin}/scheduler`)
    const workbench = page.getByRole('region', { name: '调度工作台' })
    await workbench.getByLabel('运行目标').selectOption(`script:${script.id}`)
    await workbench.getByRole('button', { name: '开始执行' }).click()
    await expect(workbench.getByLabel('任务日志')).toContainText('theme test task is running')
    const before = await primary(page)
    await workbench.evaluate(node => node.setAttribute('data-test-live-instance', 'same'))

    await settings.goto(`${origin}/settings`)
    const tabs = settings.getByRole('tablist', { name: '设置分类' })
    await expect(tabs.getByRole('tab', { name: '外观' })).toHaveAttribute('aria-selected', 'true')
    const form = settings.getByRole('region', { name: '主题与显示模式' })
    await choose(settings, form, '主题', '铃兰黄')
    await choose(settings, form, '显示模式', '深色')
    await form.getByRole('button', { name: '预览', exact: true }).click()
    await expect.poll(() => primary(settings)).toBe('#f0cd73')
    await expect(settings.locator('html')).toHaveAttribute('data-mas-mode', 'dark')
    expect(await primary(page)).toEqual(before)
    await form.getByRole('button', { name: '取消预览' }).click()
    await expect.poll(() => primary(settings)).toBe(before)

    await choose(settings, form, '主题', '铃兰黄')
    await form.getByRole('button', { name: '预览', exact: true }).click()
    await expect.poll(() => primary(settings)).toBe('#8a610b')
    await tabs.getByRole('tab', { name: '通知设置' }).click()
    await expect(settings).toHaveURL(`${origin}/settings?tab=notifications`)
    await expect.poll(() => primary(settings)).toBe(before)
    await tabs.getByRole('tab', { name: '外观' }).click()
    await expect(settings).toHaveURL(`${origin}/settings?tab=appearance`)

    await choose(settings, form, '主题', '铃兰黄')
    await choose(settings, form, '显示模式', '深色')
    await form.getByRole('button', { name: '保存外观' }).click()
    await expect.poll(() => primary(page)).toBe('#f0cd73')
    await expect(workbench).toHaveAttribute('data-test-live-instance', 'same')
    await expect(workbench.getByRole('button', { name: '停止执行' })).toBeVisible()
    await expect(workbench.getByLabel('任务日志')).toContainText('theme test task is running')
    const navigation = page.getByRole('navigation', { name: '控制台页面' })
    const icon = navigation.getByRole('link', { name: '调度中心', exact: true }).locator('img')
    await expect(icon).toHaveAttribute('src', /\/api\/ui\/v1\/themes\/suzuran\//u)
    await expect.poll(() => icon.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await expect(page.locator('link[rel=icon]')).toHaveAttribute('href', /\/themes\/suzuran\/.*favicon\.png/u)
    await page.getByRole('button', { name: '收起侧栏' }).click()
    await expect(icon).toBeVisible()

    await settings.reload()
    await expect.poll(() => primary(settings)).toBe('#f0cd73')
    await choose(settings, form, '显示模式', '跟随系统')
    await settings.emulateMedia({ colorScheme: 'light' })
    await form.getByRole('button', { name: '保存外观' }).click()
    await expect.poll(() => primary(settings)).toBe('#8a610b')
    await settings.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(() => primary(settings)).toBe('#f0cd73')

    await page.setViewportSize({ width: 390, height: 850 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await action(page, origin, 'plugins.toggle', { id: 'theme-suzuran', enabled: false })
    await expect.poll(() => primary(settings)).not.toBe('#f0cd73')
    await expect(page.locator('link[rel=icon]')).toHaveAttribute('href', /masc-avatar\.jpg$/u)
    await workbench.getByRole('button', { name: '停止执行' }).click()
    await expect(workbench.getByRole('button', { name: '开始执行' })).toBeEnabled()
  } finally { await close() }
})

test('protect themed assets, use built-in branding on login and fall back on image errors', async ({ page }) => {
  const token = 'test-theme-access-token'
  const { origin, close } = await start(token)
  try {
    const config = await action<ThemeSnapshot>(page, origin, 'theme.appearance.save', { themeId: 'suzuran', mode: 'dark' }, token)
    const assets = config.themes.find(theme => theme.id === 'suzuran')!.assets
    const path = assets['nav.scheduler']
    expect((await page.request.get(origin + path)).status()).toBe(401)
    await page.goto(`${origin}/scheduler`)
    await expect(page.getByRole('heading', { name: '登录控制台' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-mas-mode', 'light')
    await expect(page.locator('link[rel=icon]')).toHaveAttribute('href', /masc-avatar\.jpg$/u)
    await page.route(origin + path, route => route.abort())
    await page.getByLabel('访问令牌').fill(token)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect.poll(() => primary(page)).toBe('#f0cd73')
    const schedulerLink = page.getByRole('navigation').getByRole('link', { name: '调度中心', exact: true })
    await expect(schedulerLink.locator('svg.nav-icon')).toBeVisible()
    const image = await page.request.get(origin + path)
    expect(image.ok()).toBeTruthy()
    expect(image.headers()['content-type']).toBe('image/png')
    expect((await page.request.get(origin + path.replace('scheduler.png', 'theme.json'))).status()).toBe(404)
    await page.getByRole('button', { name: '退出登录' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-mas-mode', 'light')
    await expect(page.locator('link[rel=icon]')).toHaveAttribute('href', /masc-avatar\.jpg$/u)
  } finally { await close() }
})

test('a third-party theme can override a detail icon and use a light primary color', async ({ page }) => {
  const { origin, dataDir, close } = await start()
  try {
    const plugins = join(dataDir, 'plugins')
    await copyFile(new URL('../server/themes/suzuran/plans.png', import.meta.url), join(plugins, 'plan-editor.png'))
    await writeFile(join(plugins, 'theme-test.mjs'), `
      import { fileURLToPath } from 'node:url'
      export default { inject: ['mas.theme'], apply(ctx) {
        ctx.get('mas.theme').register(ctx, {
          schemaVersion: 1, id: 'test-theme', label: '自定义测试主题',
          palettes: { light: { primary: '#ffff00' } },
          assets: { 'page.plan-editor': 'plan-editor.png' },
        }, { root: fileURLToPath(new URL('.', import.meta.url)) })
      } }
    `)
    const plugin = await action<{ id: string }>(page, origin, 'plugins.install', {
      name: '自定义测试主题', source: 'theme-test.mjs', trusted: true,
    })
    await action(page, origin, 'plugins.toggle', { id: plugin.id, enabled: true })
    await action(page, origin, 'theme.appearance.save', { themeId: 'test-theme', mode: 'light' })
    await page.goto(`${origin}/plans/new`)
    await expect(page.getByRole('heading', { name: '新建计划', exact: true })).toBeVisible()
    await expect(page.locator('.page-icon img')).toHaveAttribute('src', /\/themes\/test-theme\/.*plan-editor\.png/u)
    await expect(page.getByRole('button', { name: '保存计划' })).toHaveCSS('color', 'rgb(0, 0, 0)')
  } finally { await close() }
})
