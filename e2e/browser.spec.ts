import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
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

test('settings groups notifications and legacy utility links open their plugin panels', async ({ page }) => {
  await page.goto(`${address}/devices`)
  await expect(page).toHaveURL(`${address}/plugins?plugin=devices`)
  await expect(page.getByRole('heading', { name: 'devices', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '插件工具' })).toBeVisible()
  const nav = page.getByRole('navigation', { name: '控制台页面' })
  for (const title of ['设备', '通知', '插件市场', '应用更新', 'MaaFramework']) {
    await expect(nav.getByRole('link', { name: title, exact: true })).toHaveCount(0)
  }
  await expect(nav.getByRole('link', { name: '社区签到' })).toBeVisible()
  await nav.getByRole('link', { name: '设置', exact: true }).click()
  await page.getByRole('link', { name: '通知' }).click()
  await expect(page).toHaveURL(`${address}/settings/notifications`)
  await expect(page.getByRole('region', { name: 'Webhook 通知', exact: true })).toBeVisible()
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
