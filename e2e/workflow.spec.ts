import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, test } from '@playwright/test'
import { createApp } from '../server/app.ts'

test('edit and run a connected workflow with upstream JSON input', async ({ page }) => {
  const temp = await realpath(tmpdir())
  const dataDir = await mkdtemp(join(temp, 'masc-workflow-browser-'))
  let app: Awaited<ReturnType<typeof createApp>> | undefined
  try {
    app = await createApp({ dataDir })
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const bound = app.server.address()
    if (!bound || typeof bound === 'string') throw new Error('HTTP address is unavailable')
    const origin = `http://127.0.0.1:${bound.port}`
    const request = async <T>(kind: 'actions' | 'query', id: string, input: unknown = {}) => {
      const response = await page.request.post(`${origin}/api/ui/v1/${kind}`, { data: { id, input } })
      const body = await response.json()
      expect(response.ok(), JSON.stringify(body)).toBeTruthy()
      return body.data as T
    }
    const createScript = async (name: string, file: string, code: string) => {
      const modulePath = join(dataDir, file)
      await writeFile(modulePath, code)
      const { id } = await request<{ id: string }>('actions', 'scripts.create', { name, adapter: 'node-module', modulePath })
      const accounts = await request<{ id: string }[]>('query', 'accounts.list', { scriptId: id })
      return { id, accountId: accounts[0].id }
    }
    const producer = await createScript('生成测试数据', 'producer.mjs', 'export default ({ input }) => ({ count: input.count + 1 })')
    const consumer = await createScript('消费测试数据', 'consumer.mjs', 'export default ({ input, log }) => { log("received " + input); return input + 1 }')

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${origin}/scheduler`)
    await page.getByRole('link', { name: '工作流', exact: true }).click()
    await page.getByRole('region', { name: '工作流列表' }).getByRole('link', { name: '新建工作流' }).click()
    const editor = page.getByRole('form', { name: '工作流编辑器' })
    const inspector = page.getByRole('region', { name: '节点属性' })
    await editor.getByLabel('工作流名称').fill('浏览器工作流')
    await editor.getByRole('button', { name: '添加节点' }).click()
    await inspector.getByLabel('节点名称').fill('生成数据')
    await inspector.getByLabel('托管任务').selectOption(producer.id)
    await inspector.getByLabel('执行账号').selectOption(producer.accountId)
    await inspector.getByLabel('节点输入').selectOption('literal')
    await inspector.getByLabel('输入 JSON').fill('{"count": 20}')
    await editor.getByRole('button', { name: '添加节点' }).click()
    await inspector.getByLabel('节点名称').fill('消费数据')
    await inspector.getByLabel('托管任务').selectOption(consumer.id)
    await inspector.getByLabel('执行账号').selectOption(consumer.accountId)
    await inspector.getByLabel('节点输入').selectOption('output')
    await inspector.getByLabel('上游节点').selectOption({ label: '生成数据' })
    await inspector.getByLabel('JSON Pointer').fill('/count')

    const canvas = page.getByRole('region', { name: '流程画布' })
    const source = canvas.locator('.vue-flow__node').filter({ hasText: '生成数据' }).locator('.workflow-handle-success')
    const target = canvas.locator('.vue-flow__node').filter({ hasText: '消费数据' }).locator('.vue-flow__handle-left')
    await expect(source).toBeVisible()
    await expect(target).toBeVisible()
    const start = (await source.boundingBox())!
    const end = (await target.boundingBox())!
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 })
    await page.mouse.up()
    await inspector.getByLabel('选择节点').selectOption({ label: '生成数据' })
    await expect(inspector.getByLabel('成功后').locator('option:checked')).toHaveText('消费数据')
    await editor.getByRole('button', { name: '保存工作流' }).click()
    await expect(page).toHaveURL(/\/scheduler\/workflows\/[\w-]+$/u)
    await expect(editor.getByRole('button', { name: '运行工作流' })).toBeEnabled()
    await inspector.getByLabel('选择节点').selectOption({ label: '生成数据' })
    await expect(inspector.getByLabel('成功后').locator('option:checked')).toHaveText('消费数据')

    await page.setViewportSize({ width: 390, height: 850 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await editor.getByRole('button', { name: '运行工作流' }).click()
    await expect(page).toHaveURL(/\/scheduler\/workflows\/runs\/[\w-]+$/u)
    const states = page.getByRole('region', { name: '节点状态' })
    await expect(states.getByRole('button', { name: /消费数据 成功/ })).toBeVisible()
    await states.getByRole('button', { name: /消费数据 成功/ }).click()
    const details = page.getByRole('region', { name: '节点详情' })
    await expect(details.getByLabel('节点输入')).toHaveText('21')
    await expect(details.getByLabel('节点输出')).toHaveText('22')
    await expect(details.getByLabel('节点日志')).toContainText('received 21')
  } finally {
    try { await app?.close() } finally {
      const directory = await realpath(dataDir)
      assert.equal(dirname(directory), temp)
      assert.match(basename(directory), /^masc-workflow-browser-/u)
      await rm(directory, { recursive: true, force: true })
    }
  }
})
