import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type APIRequestContext } from '@playwright/test'
import { createApp } from '../server/app.ts'
import { Store } from '../server/storage.ts'

let app: Awaited<ReturnType<typeof createApp>>
let dataDir: string
let address: string
let maaReleaseFile: string
const maaScriptId = 'maa-live-output-fixture'
const maaLogin = 'private-maa-login-selector'

async function seedMaaFixture() {
  const cwd = join(dataDir, 'maa-cli-fixture')
  maaReleaseFile = join(cwd, 'finish')
  await mkdir(join(cwd, 'tasks'), { recursive: true })
  await writeFile(join(cwd, 'tasks', 'daily.json'), JSON.stringify({ tasks: [{ type: 'StartUp' }] }))
  await writeFile(join(cwd, 'run'), `
    const { existsSync, readFileSync } = require('node:fs');
    const task = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    console.error('WARN fixture resource warning');
    if (process.env.MAA_LOG === 'info') {
      console.error('INFO fixture task started for ' + task.tasks[0].params.account_name);
    }
    const deadline = setTimeout(() => process.exit(1), 15000);
    const wait = setInterval(() => {
      if (!existsSync(${JSON.stringify(maaReleaseFile)})) return;
      clearTimeout(deadline);
      clearInterval(wait);
      console.log('fixture task finished');
    }, 50);
  `)
  const store = new Store(dataDir)
  try {
    store.put('scripts', {
      id: maaScriptId, name: 'MAA 日志托管', adapter: 'maa', cwd,
      adapterConfig: { command: process.execPath, configRoot: cwd, task: 'daily' },
    })
    store.put('accounts', {
      id: 'maa-live-output-account', scriptId: maaScriptId, name: '日志验证账号', loginAccount: maaLogin, enabled: true,
    })
  } finally {
    store.close()
  }
}

test.beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'mas-scheduler-browser-'))
  await seedMaaFixture()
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

async function create(request: APIRequestContext, id: string, input: Record<string, unknown>) {
  const response = await request.post(`${address}/api/ui/v1/actions`, { data: { id, input } })
  const body = await response.json()
  expect(response.ok(), JSON.stringify(body)).toBeTruthy()
  return body.data as { id: string }
}

test('scope a saved queue and inspect live account logs and persisted stages', async ({ page }) => {
  const first = await create(page.request, 'scripts.create', {
    name: '工坊托管', command: process.execPath,
    args: JSON.stringify(['-e', 'console.log("workbench live", process.argv[1]); setTimeout(() => console.log("workbench done"), 2800)']),
  })
  const second = await create(page.request, 'scripts.create', {
    name: '辅助托管', command: process.execPath, args: JSON.stringify(['-e', 'console.log("should be excluded")']),
  })
  await create(page.request, 'accounts.create', {
    scriptId: first.id, name: '工坊备注', loginAccount: 'login-only-8421', args: '["selected account"]',
  })
  const queue = await create(page.request, 'queues.save', { name: '工坊队列', scriptIds: [first.id, second.id] })

  await page.setViewportSize({ width: 1320, height: 900 })
  await page.goto(`${address}/scheduler`)
  const workbench = page.getByRole('region', { name: '调度工作台' })
  await expect(workbench.getByLabel('运行目标')).toHaveValue(`queue:${queue.id}`)
  const tasks = workbench.getByRole('region', { name: '任务总览' })
  await expect(tasks.getByText('工坊备注')).toBeVisible()
  await expect(workbench.getByText('login-only-8421', { exact: true })).toHaveCount(0)

  await workbench.getByRole('button', { name: /本次执行范围/ }).click()
  const dialog = page.getByRole('dialog', { name: '本次执行范围' })
  await dialog.getByRole('checkbox', { name: '辅助托管', exact: true }).uncheck()
  await dialog.getByRole('checkbox', { name: '默认账号', exact: true }).first().uncheck()
  await dialog.getByRole('button', { name: '预检配置' }).click()
  await expect(dialog.getByLabel('配置预检结果').getByText('工坊托管 · 工坊备注')).toBeVisible()
  await dialog.getByRole('button', { name: '应用范围' }).click()
  await expect(workbench.getByRole('button', { name: /本次执行范围/ })).toContainText('1 / 3')
  await workbench.getByRole('button', { name: '开始执行' }).click()
  const output = workbench.getByRole('region', { name: '运行输出' })
  await expect(output.getByLabel('任务日志')).toContainText('workbench live selected account')
  await expect(workbench.getByRole('button', { name: '停止执行' })).toBeVisible()
  await expect(tasks.getByRole('button', { name: /工坊备注 成功/ })).toBeVisible()
  await expect(output.getByLabel('任务日志')).toContainText('workbench done')
  await expect(tasks.getByText('辅助托管')).toBeVisible()
  await expect(output.getByLabel('选择运行记录').getByRole('option')).toHaveCount(2)

  await page.reload()
  await expect(tasks.getByRole('button', { name: /工坊备注 成功/ })).toBeVisible()
  await workbench.getByRole('button', { name: '运行阶段' }).click()
  await expect(output.getByLabel('执行阶段')).toContainText('结束任务')
  await expect(output.getByRole('link', { name: '查看详情' })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 850 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('stop the selected queue without starting its remaining tasks', async ({ page }) => {
  const script = await create(page.request, 'scripts.create', {
    name: '可停止托管', command: process.execPath,
    args: JSON.stringify(['-e', 'console.log("stoppable fixture"); setInterval(() => {}, 1000)']),
  })
  const second = await create(page.request, 'accounts.create', {
    scriptId: script.id, name: '等待中的账号',
  })
  const queue = await create(page.request, 'queues.save', { name: '停止测试队列', scriptIds: [script.id] })
  await page.goto(`${address}/scheduler`)
  const workbench = page.getByRole('region', { name: '调度工作台' })
  await workbench.getByLabel('运行目标').selectOption(`queue:${queue.id}`)
  await workbench.getByRole('button', { name: '开始执行' }).click()
  await expect(workbench.getByLabel('任务日志')).toContainText('stoppable fixture')
  const tasks = workbench.getByRole('region', { name: '任务总览' })
  await expect(tasks.getByText('待执行', { exact: true })).toBeVisible()
  await workbench.getByRole('button', { name: '停止执行' }).click()
  await expect(workbench.getByRole('button', { name: '开始执行' })).toBeEnabled()
  const response = await page.request.post(`${address}/api/ui/v1/query`, { data: {
    id: 'scheduler.run-state', input: { kind: 'queue', targetId: queue.id },
  } })
  expect(response.ok()).toBeTruthy()
  const { data } = await response.json()
  expect(data.rows).toEqual(expect.arrayContaining([expect.objectContaining({ accountId: second.id, status: 'cancelled' })]))
  expect(data.rows.find((row: { accountId: string }) => row.accountId === second.id)).not.toHaveProperty('id')
  await expect(workbench.getByLabel('选择运行记录').getByRole('option')).toHaveCount(2)
})

test('show MAA info logs during execution and hide the login selector', async ({ page }) => {
  const previousLevel = process.env.MAA_LOG
  process.env.MAA_LOG = 'warn'
  try {
    await page.goto(`${address}/scheduler`)
    const workbench = page.getByRole('region', { name: '调度工作台' })
    await workbench.getByLabel('运行目标').selectOption(`script:${maaScriptId}`)
    await workbench.getByRole('button', { name: '开始执行' }).click()

    const logs = workbench.getByLabel('任务日志')
    await expect(logs).toContainText('WARN fixture resource warning')
    await expect(logs).toContainText('INFO fixture task started for [已隐藏账号]')
    await expect(logs).not.toContainText(maaLogin)
    await expect(workbench.getByRole('button', { name: '停止执行' })).toBeVisible()

    await writeFile(maaReleaseFile, '')
    await expect(logs).toContainText('fixture task finished')
    await expect(workbench.getByRole('button', { name: '开始执行' })).toBeEnabled()
  } finally {
    if (previousLevel === undefined) delete process.env.MAA_LOG
    else process.env.MAA_LOG = previousLevel
  }
})
