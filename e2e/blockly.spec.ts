import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, test } from '@playwright/test'
import { createApp } from '../server/app.ts'

test('authors a reusable Blockly node and runs the published version from the workflow editor', async ({ page }) => {
  const temp = await realpath(tmpdir())
  const dataDir = await mkdtemp(join(temp, 'mas-blockly-browser-'))
  let app: Awaited<ReturnType<typeof createApp>> | undefined
  try {
    app = await createApp({ dataDir })
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const bound = app.server.address()
    if (!bound || typeof bound === 'string') throw new Error('HTTP address is unavailable')
    const base = `http://127.0.0.1:${bound.port}`
    await page.goto(`${base}/blockly`)
    const canvas = page.getByRole('region', { name: '积木工作区' })
    const name = page.getByLabel('节点名称')
    await name.fill('浏览器节点')
    await expect(canvas.locator('svg.blocklySvg').first()).toBeVisible()
    await canvas.getByRole('button', { name: '插入示例' }).click()
    await expect(canvas.getByText('4 个积木')).toBeVisible()

    await canvas.getByRole('button', { name: /示例开始执行/ }).click()
    const field = page.locator('.blocklyHtmlInput')
    await field.fill('浏览器修改的日志')
    await field.press('Enter')
    await page.getByRole('button', { name: '预览 Node.js' }).click()
    const code = page.getByRole('region', { name: 'Node.js 预览' }).locator('code')
    await expect(code).toContainText('export default')
    await expect(code).toContainText('浏览器修改的日志')
    await page.getByRole('button', { name: '保存草稿' }).click()
    await expect(page.getByRole('status').filter({ hasText: '草稿已保存' })).toBeVisible()

    await page.reload()
    await page.getByRole('button', { name: /^浏览器节点/ }).click()
    await expect(name).toHaveValue('浏览器节点')
    await expect(canvas.getByText('4 个积木')).toBeVisible()
    await page.getByRole('button', { name: '预览 Node.js' }).click()
    await expect(code).toContainText('浏览器修改的日志')
    await page.getByRole('button', { name: '发布节点' }).click()
    await expect(page.getByRole('status').filter({ hasText: '已发布 v1' })).toBeVisible()
    const artifacts = await page.request.post(`${base}/api/ui/v1/query`, { data: { id: 'blockly.artifacts', input: {} } })
    expect(artifacts.ok()).toBeTruthy()
    const { data: published } = await artifacts.json()
    expect(published).toEqual([{ id: expect.any(String), name: '浏览器节点', versions: [1] }])

    await page.setViewportSize({ width: 390, height: 850 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.goto(`${base}/scheduler/workflows/new`)
    const editor = page.getByRole('form', { name: '工作流编辑器' })
    const inspector = page.getByRole('region', { name: '节点属性' })
    await editor.getByLabel('工作流名称').fill('使用已发布节点')
    for (const label of ['生成数据', '读取数量']) {
      await editor.getByRole('button', { name: '添加节点' }).click()
      await inspector.getByLabel('节点名称').fill(label)
      await inspector.getByLabel('节点类型').selectOption('published')
      await inspector.getByLabel('已发布节点').selectOption(published[0].id)
      await expect(inspector.getByLabel('发布版本')).toHaveValue('1')
    }
    await inspector.getByLabel('节点输入').selectOption('output')
    await inspector.getByLabel('上游节点').selectOption({ label: '生成数据' })
    await inspector.getByLabel('JSON Pointer').fill('/count')
    await inspector.getByLabel('选择节点').selectOption({ label: '生成数据' })
    await inspector.getByLabel('节点输入').selectOption('literal')
    await inspector.getByLabel('输入 JSON').fill('{"count":2}')
    await inspector.getByLabel('成功后').selectOption({ label: '读取数量' })
    await editor.getByRole('button', { name: '保存工作流' }).click()
    await editor.getByRole('button', { name: '运行工作流' }).click()
    await expect(page).toHaveURL(/\/scheduler\/workflows\/runs\/[\w-]+$/u)
    const states = page.getByRole('region', { name: '节点状态' })
    await states.getByRole('button', { name: /读取数量 成功/u }).click()
    const details = page.getByRole('region', { name: '节点详情' })
    await expect(details.getByLabel('节点输入')).toHaveText('2')
    await expect(details.getByLabel('节点输出')).toHaveText('2')
    await expect(details.getByLabel('节点日志')).toContainText('浏览器修改的日志')
  } finally {
    await app?.close()
    const path = await realpath(dataDir)
    if (dirname(path) === temp && basename(path).startsWith('mas-blockly-browser-')) await rm(path, { recursive: true, force: true })
  }
})
