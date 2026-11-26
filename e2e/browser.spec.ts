import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { createApp } from '../server/app.ts'

let app: Awaited<ReturnType<typeof createApp>>
let dataDir: string
let address: string

test.beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'mas-browser-'))
  app = await createApp({ dataDir })
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  const bound = app.server.address()
  if (!bound || typeof bound === 'string') throw new Error('HTTP address is unavailable')
  address = `http://127.0.0.1:${bound.port}`
})

test.afterAll(async () => {
  await app?.close()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
})

test('settings opens the first panel and keeps tab changes in browser history', async ({ page }) => {
  await page.goto(`${address}/devices`)
  await expect(page).toHaveURL(`${address}/plugins?plugin=devices`)
  await expect(page.getByRole('heading', { name: 'devices', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '插件工具' })).toBeVisible()
  const nav = page.getByRole('navigation', { name: '控制台页面' })
  for (const title of ['设备', '通知', '插件市场', '应用更新', 'MaaFramework']) {
    await expect(nav.getByRole('link', { name: title, exact: true })).toHaveCount(0)
  }
  await expect(nav.getByRole('link', { name: '游戏社区' })).toBeVisible()
  await nav.getByRole('link', { name: '设置', exact: true }).click()
  await expect(page).toHaveURL(`${address}/settings`)
  const heading = page.getByRole('heading', { name: '设置', exact: true })
  const tabs = page.getByRole('tablist', { name: '设置分类' })
  const appearance = tabs.getByRole('tab', { name: '外观', exact: true })
  const notifications = tabs.getByRole('tab', { name: '通知设置', exact: true })
  const appearancePanel = page.getByRole('tabpanel', { name: '外观', exact: true })
  const notificationPanel = page.getByRole('tabpanel', { name: '通知设置', exact: true })
  await expect(heading).toBeVisible()
  await expect(appearance).toHaveAttribute('aria-selected', 'true')
  await expect(appearancePanel.getByRole('region', { name: '主题与显示模式' })).toBeVisible()
  const headingBox = (await heading.boundingBox())!
  const tabsBox = (await tabs.boundingBox())!
  const panelBox = (await appearancePanel.boundingBox())!
  expect(headingBox.y + headingBox.height).toBeLessThanOrEqual(tabsBox.y)
  expect(tabsBox.y + tabsBox.height).toBeLessThanOrEqual(panelBox.y)

  await notifications.click()
  await expect(page).toHaveURL(`${address}/settings?tab=notifications`)
  await expect(heading).toBeVisible()
  await expect(notifications).toHaveAttribute('aria-selected', 'true')
  await expect(notificationPanel.getByRole('region', { name: 'Webhook 通知' })).toBeVisible()
  await expect(appearancePanel).not.toBeVisible()

  await page.goBack()
  await expect(page).toHaveURL(`${address}/settings`)
  await expect(appearancePanel).toBeVisible()
  await page.goForward()
  await expect(page).toHaveURL(`${address}/settings?tab=notifications`)
  await expect(notificationPanel).toBeVisible()
  await page.reload()
  await expect(notificationPanel.getByRole('region', { name: 'Webhook 通知' })).toBeVisible()

  await notifications.focus()
  await page.keyboard.press('ArrowLeft')
  await expect(appearance).toBeFocused()
  await page.keyboard.press('Space')
  await expect(page).toHaveURL(`${address}/settings?tab=appearance`)
  await expect(appearancePanel).toBeVisible()

  await page.setViewportSize({ width: 390, height: 850 })
  await notifications.click()
  await expect(notificationPanel).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('legacy settings routes open their matching tabs', async ({ page }) => {
  for (const [path, tab, name] of [
    ['/notifications', 'notifications', '通知设置'],
    ['/settings/notifications', 'notifications', '通知设置'],
    ['/settings/appearance', 'appearance', '外观'],
  ]) {
    await page.goto(`${address}${path}`)
    await expect(page).toHaveURL(`${address}/settings?tab=${tab}`)
    await expect(page.getByRole('tablist', { name: '设置分类' }).getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('tabpanel', { name, exact: true })).toBeVisible()
  }
})

test('settings tabs follow plugin contributions and fall back when an active tab is removed', async ({ page }) => {
  const source = 'settings-browser-fixture.mjs'
  await writeFile(join(dataDir, 'plugins', source), `
    export default { inject: ['mas.settings'], apply(ctx) {
      ctx.get('mas.settings').section(ctx, 'browser-fixture', {
        title: '扩展测试设置',
        components: [{ type: 'text', title: '插件测试配置', text: '来自 Cordis 插件的设置内容' }],
      })
    } }
  `)
  const action = async (id: string, input: Record<string, unknown>) => {
    const response = await page.request.post(`${address}/api/ui/v1/actions`, { data: { id, input } })
    const body = await response.json()
    expect(response.ok(), JSON.stringify(body)).toBeTruthy()
    return body.data as { id: string }
  }
  await page.goto(`${address}/settings`)
  const tabs = page.getByRole('tablist', { name: '设置分类' })
  const contributed = tabs.getByRole('tab', { name: '扩展测试设置', exact: true })
  await expect(tabs.getByRole('tab', { name: '外观', exact: true })).toBeVisible()
  await expect(contributed).toHaveCount(0)
  const plugin = await action('plugins.install', { name: '浏览器设置测试插件', source, trusted: true })
  await action('plugins.toggle', { id: plugin.id, enabled: true })
  await contributed.click()
  await expect(page).toHaveURL(`${address}/settings?tab=browser-fixture`)
  await expect(page.getByRole('tabpanel', { name: '扩展测试设置' })).toContainText('来自 Cordis 插件的设置内容')

  await action('plugins.toggle', { id: plugin.id, enabled: false })
  await expect(contributed).toHaveCount(0)
  await expect(page).toHaveURL(`${address}/settings`)
  await expect(page.getByRole('tabpanel', { name: '外观', exact: true })).toBeVisible()
})

test('configure a script and run only the selected account from a regular browser', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(address)
  await expect(page.getByRole('heading', { name: '概览', exact: true })).toBeVisible()
  await page.getByRole('link', { name: '托管管理' }).click()
  await expect(page).toHaveURL(`${address}/scripts`)
  await expect(page.getByRole('region', { name: '托管配置' })).toHaveCount(0)
  await page.getByRole('link', { name: '新建托管' }).click()
  await page.getByRole('link', { name: /^通用脚本/ }).click()
  await expect(page.getByRole('heading', { name: '配置通用脚本' })).toBeVisible()
  const form = page.getByRole('region', { name: '托管配置' })
  await form.getByLabel('托管名称', { exact: true }).fill('浏览器脚本')
  await form.getByLabel('可执行文件', { exact: true }).fill(process.execPath)
  await form.getByLabel('启动参数（JSON 数组）', { exact: true }).fill(JSON.stringify(['-e', 'console.log("web-only complete", process.argv[1] ?? "default")']))
  await form.getByRole('button', { name: '创建托管' }).click()
  await expect(page.getByRole('heading', { name: '浏览器脚本', exact: true })).toBeVisible()
  const detailsUrl = page.url()
  await expect(page.getByRole('region', { name: '账号列表' }).getByText('默认账号')).toBeVisible()
  await page.getByRole('link', { name: '编辑托管' }).click()
  await page.reload()
  await expect(form.getByLabel('托管名称', { exact: true })).toHaveValue('浏览器脚本')
  await expect(form.getByLabel('可执行文件', { exact: true })).toHaveValue(process.execPath)
  await page.goBack()
  await expect(page).toHaveURL(detailsUrl)

  await page.getByRole('link', { name: '添加账号' }).click()
  const account = page.getByRole('region', { name: '账号配置' })
  await account.getByLabel('账号备注', { exact: true }).fill('测试账号')
  await account.getByLabel('账号额外参数', { exact: true }).fill('["selected"]')
  await account.getByRole('button', { name: '添加账号' }).click()
  await expect(page).toHaveURL(detailsUrl)
  await expect(page.getByRole('region', { name: '账号列表' }).getByText('测试账号')).toBeVisible()

  await page.getByRole('navigation', { name: '控制台页面' }).getByRole('link', { name: '托管管理', exact: true }).click()
  const scripts = page.getByRole('region', { name: '托管列表' })
  await expect(scripts.getByRole('heading', { name: '浏览器脚本' })).toBeVisible()
  await expect(scripts.getByText('2 个账号')).toBeVisible()
  await scripts.getByRole('textbox', { name: '筛选托管' }).fill('找不到的专项')
  await expect(scripts.getByText('没有符合条件的托管。')).toBeVisible()

  await page.getByRole('navigation').getByRole('link', { name: '调度中心' }).click()
  await page.getByRole('link', { name: '新建任务' }).click()
  await page.getByRole('region', { name: '按托管运行' }).getByRole('link', { name: '浏览器脚本' }).click()
  const scope = page.getByRole('region', { name: '本次执行范围' })
  await scope.locator('.el-select').click()
  await page.getByRole('option', { name: '默认账号', exact: true }).click()
  await page.keyboard.press('Escape')
  await scope.getByRole('button', { name: '开始执行' }).click()
  await expect(page).toHaveURL(`${address}/scheduler`)
  await page.getByRole('link', { name: '运行历史' }).click()
  const history = page.getByRole('region', { name: '历史记录' })
  await expect(history.getByRole('row', { name: /浏览器脚本 · 测试账号 成功/ })).toBeVisible()
  await expect(history.getByRole('row', { name: /浏览器脚本 · 默认账号/ })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '任务日志' }).locator('code')).toContainText('web-only complete selected')
  await history.getByRole('row', { name: /浏览器脚本 · 测试账号 成功/ }).getByRole('link', { name: '查看详情' }).click()
  const timeline = page.getByRole('region', { name: '运行步骤' })
  await expect(timeline.getByRole('row', { name: /启动脚本 完成/ })).toBeVisible()
  await expect(timeline.getByRole('row', { name: /结束任务 完成/ })).toBeVisible()
})

test('manage accounts inline from the compact script accordion', async ({ page }) => {
  const call = async <T>(kind: 'actions' | 'query', id: string, input: Record<string, unknown>) => {
    const response = await page.request.post(`${address}/api/ui/v1/${kind}`, { data: { id, input } })
    const body = await response.json()
    expect(response.ok(), JSON.stringify(body)).toBeTruthy()
    return body.data as T
  }
  const firstName = '巡检托管甲组'
  const secondName = '巡检托管乙组'
  const first = await call<{ id: string }>('actions', 'scripts.create', { name: firstName, adapter: 'maa', task: 'daily' })
  const second = await call<{ id: string }>('actions', 'scripts.create', { name: secondName, command: process.execPath })
  const remark = '晨间巡检特有备注'
  const otherRemark = '晚间巡检独立备注'
  const login = 'test-private-login-92871'
  const account = await call<{ id: string }>('actions', 'accounts.create', { scriptId: first.id, name: remark, loginAccount: login })
  await call('actions', 'accounts.create', { scriptId: second.id, name: otherRemark })

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${address}/scripts`)
  const list = page.getByRole('region', { name: '托管列表' })
  const firstGroup = list.getByRole('article').filter({ has: page.getByRole('heading', { name: firstName, exact: true }) })
  const secondGroup = list.getByRole('article').filter({ has: page.getByRole('heading', { name: secondName, exact: true }) })
  const search = list.getByRole('textbox', { name: '筛选托管' })
  const expandAll = list.getByRole('button', { name: '一键展开', exact: true })
  const collapseAll = list.getByRole('button', { name: '一键收起', exact: true })
  const firstAccount = firstGroup.getByRole('listitem').filter({ hasText: remark })
  const secondAccount = secondGroup.getByRole('listitem').filter({ hasText: otherRemark })
  const firstLogo = firstGroup.locator('.script-adapter-icon img')
  await expect(firstLogo).toBeVisible()
  await expect(firstLogo).toHaveAttribute('src', /\/api\/ui\/v1\/views\/adapter-maa-icon\/[^/]+\/maa\.png$/u)
  await expect.poll(() => firstLogo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  const firstIconUrl = await firstLogo.evaluate((image: HTMLImageElement) => image.src)
  await expect(secondGroup.locator('.script-adapter-icon svg')).toBeVisible()
  await expect(page.getByRole('link', { name: '新建托管', exact: true })).toBeVisible()
  await expect(search).toBeVisible()
  await expandAll.click()
  await expect(firstAccount).toBeVisible()
  await expect(secondAccount).toBeVisible()
  await expect(list).not.toContainText(login)

  await collapseAll.click()
  await expect(firstAccount).not.toBeVisible()
  await expect(secondAccount).not.toBeVisible()
  const firstBox = (await firstGroup.boundingBox())!
  const secondBox = (await secondGroup.boundingBox())!
  expect(firstBox.x).toBe(secondBox.x)
  expect(firstBox.width).toBe(secondBox.width)
  const [top, bottom] = [firstBox, secondBox].sort((left, right) => left.y - right.y)
  expect(top.y + top.height).toBeLessThanOrEqual(bottom.y)

  await firstGroup.getByRole('button', { name: `展开 ${firstName} 的账号` }).click()
  await expect(firstAccount).toBeVisible()
  await expect(secondAccount).not.toBeVisible()
  await firstGroup.getByRole('button', { name: `收起 ${firstName} 的账号` }).click()
  await search.fill(login)
  await expect(list.getByText('没有符合条件的托管。')).toBeVisible()
  await search.fill(remark)
  await expect(firstAccount).toBeVisible()
  await expect(secondGroup).toHaveCount(0)
  await expect(firstGroup.getByText('默认账号', { exact: true })).not.toBeVisible()
  await expect(firstGroup.getByRole('link', { name: '添加账号', exact: true })).toHaveAttribute('href', `/scripts/${first.id}/accounts/new`)
  await expect(firstGroup.getByRole('link', { name: '打开', exact: true })).toHaveAttribute('href', `/scripts/${first.id}`)

  const participation = firstAccount.getByRole('switch', { name: `参与调度 ${remark}`, exact: true })
  await expect(participation).toHaveAttribute('aria-checked', 'true')
  await firstAccount.locator('.el-switch').click()
  await expect(participation).toHaveAttribute('aria-checked', 'false')
  await expect.poll(async () => {
    const savedAccounts = await call<{ id: string; enabled: boolean }[]>('query', 'accounts.list', { scriptId: first.id })
    return savedAccounts.find(item => item.id === account.id)?.enabled
  }).toBe(false)

  await page.setViewportSize({ width: 390, height: 850 })
  await search.clear()
  await expandAll.click()
  await expect(firstAccount).toBeVisible()
  await expect(secondAccount).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  const editor = `/scripts/${first.id}/accounts/${account.id}/edit`
  await firstAccount.getByRole('link', { name: '编辑', exact: true }).click()
  await expect(page).toHaveURL(`${address}${editor}`)
  await expect(page.getByRole('region', { name: '账号配置' }).getByLabel('账号备注', { exact: true })).toHaveValue(remark)

  await page.goBack()
  await expect(page).toHaveURL(`${address}/scripts`)
  await expect(firstLogo).toBeVisible()
  try {
    await call('actions', 'plugins.toggle', { id: 'maa', enabled: false })
    await expect(firstLogo).toHaveCount(0)
    await expect(firstGroup.locator('.script-adapter-icon svg')).toBeVisible()
    const retiredIcon = await page.request.get(firstIconUrl)
    expect(retiredIcon.status()).toBe(404)
  } finally {
    await call('actions', 'plugins.toggle', { id: 'maa', enabled: true })
  }
})

test('a plan index previews task order and opens a schema-driven editor', async ({ page }) => {
  await page.goto(`${address}/plans`)
  await page.getByRole('link', { name: '新建计划' }).click()
  const editor = page.getByRole('region', { name: '计划配置' })
  await editor.getByLabel('名称', { exact: true }).fill('浏览器任务计划')
  await editor.getByLabel('任务（每行一项）', { exact: true }).fill('开始唤醒\n领取任务奖励')
  await editor.getByRole('button', { name: '保存计划' }).click()
  await expect(page).toHaveURL(`${address}/plans`)
  const taskPlan = page.getByRole('region', { name: '已保存计划' }).getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: '浏览器任务计划' }) })
  await taskPlan.getByText('2 项任务 · 查看执行顺序').click()
  await expect(taskPlan.locator('ol > li')).toHaveText(['开始唤醒', '领取任务奖励'])
  await taskPlan.getByRole('link', { name: '编辑', exact: true }).click()
  await expect(editor.getByLabel('任务（每行一项）', { exact: true })).toHaveValue('开始唤醒\n领取任务奖励')
})

test('configure a scheduled queue using the fields for its timing mode', async ({ page }) => {
  await page.goto(address)
  const response = await page.request.post(`${address}/api/ui/v1/actions`, { data: {
    id: 'scripts.create', input: { name: '队列脚本', command: process.execPath },
  } })
  expect(response.ok()).toBeTruthy()
  await page.getByRole('link', { name: '调度中心' }).click()
  await page.getByRole('link', { name: '调度队列' }).click()
  await page.getByRole('link', { name: '新建队列' }).click()
  const form = page.getByRole('region', { name: '队列配置' })
  await form.getByLabel('队列名称', { exact: true }).fill('浏览器调度队列')
  await form.locator('.el-select').first().click()
  await page.getByRole('option', { name: '队列脚本', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(form.getByLabel('运行时刻（HH:MM）')).toHaveCount(0)
  await form.locator('.el-select').nth(1).click()
  await page.getByRole('option', { name: '每周指定时段', exact: true }).click()
  await form.getByLabel('运行时刻（HH:MM）').fill('19:30')
  await expect(form.getByLabel('运行间隔（分钟）')).toHaveCount(0)
  await form.getByRole('button', { name: '保存队列' }).click()
  await expect(page).toHaveURL(`${address}/queues/manage`)
  await expect(page.getByRole('region', { name: '队列列表' }).getByText('浏览器调度队列')).toBeVisible()
})

for (const width of [390, 768]) {
  test(`navigation and layout fit a ${width}px viewport`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 })
    await page.goto(address)
    await expect(page.getByRole('heading', { name: '概览', exact: true })).toBeVisible()
    const menu = page.getByRole('button', { name: '打开导航' })
    if (await menu.isVisible()) await menu.click()
    await page.getByRole('link', { name: '调度中心' }).click()
    await expect(page.getByRole('heading', { name: '调度中心', exact: true })).toBeVisible()
    await page.getByRole('link', { name: '新建任务' }).click()
    await expect(page.getByRole('heading', { name: '新建任务', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

test('legacy scheduler links resolve to the canonical page', async ({ page }) => {
  await page.goto(`${address}/#queues`)
  await expect(page).toHaveURL(`${address}/scheduler`)
  await expect(page.getByRole('heading', { name: '调度中心', exact: true })).toBeVisible()
})

test('disabled scripts have no broken run links', async ({ page }) => {
  const response = await page.request.post(`${address}/api/ui/v1/actions`, { data: {
    id: 'scripts.create', input: { name: '停用的测试脚本', command: process.execPath, enabled: false },
  } })
  expect(response.ok()).toBeTruthy()
  await page.goto(`${address}/scripts`)
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: '停用的测试脚本', exact: true }) })
  await expect(card.getByText('已停用')).toBeVisible()
  await expect(card.getByRole('link', { name: '运行', exact: true })).toHaveCount(0)
  await card.getByRole('link', { name: '打开', exact: true }).click()
  await expect(page.getByRole('heading', { name: '停用的测试脚本' })).toBeVisible()
  await expect(page.getByRole('link', { name: '新建运行', exact: true })).toHaveCount(0)
})
