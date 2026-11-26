import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { createApp } from '../server/app.ts'
import { Store } from '../server/storage.ts'

test('target management is available from both sidebar layouts and shares its plugin panels', async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), 'mas-targets-browser-'))
  const app = await createApp({ dataDir: root })
  try {
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const bound = app.server.address()
    if (!bound || typeof bound === 'string') throw new Error('HTTP address is unavailable')
    const address = `http://127.0.0.1:${bound.port}`
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(address)
    const navigation = page.getByRole('navigation', { name: '控制台页面' })
    const emulators = navigation.getByRole('link', { name: '模拟器管理', exact: true })
    await expect(emulators).toBeVisible({ timeout: 4000 })
    await emulators.click()
    await expect(page).toHaveURL(`${address}/emulators`)
    await expect(page.getByRole('heading', { name: '模拟器管理', exact: true })).toBeVisible()
    await page.getByRole('link', { name: '新建模拟器配置' }).click()
    await expect(page).toHaveURL(`${address}/emulators/new`)
    const emulatorForm = page.getByRole('region', { name: '新建模拟器配置' })
    await emulatorForm.getByLabel('配置名称', { exact: true }).fill('测试模拟器')
    await emulatorForm.getByLabel('ADB 设备地址', { exact: true }).fill('emulator-5554')
    await emulatorForm.getByRole('button', { name: '保存配置' }).click()
    await expect(page).toHaveURL(`${address}/emulators`)
    const emulatorList = page.getByRole('region', { name: '模拟器配置列表' })
    await expect(emulatorList.getByText('测试模拟器')).toBeVisible()
    await expect(emulatorList.getByText('emulator-5554')).toBeVisible()
    const emulatorSwitch = emulatorList.getByRole('switch', { name: '启用 测试模拟器' })
    await expect(emulatorSwitch).toBeChecked()
    const disableEmulator = page.waitForRequest(request => request.url().endsWith('/api/ui/v1/actions')
      && request.postDataJSON()?.id === 'emulators.toggle')
    await emulatorSwitch.press('Space')
    const disableRequest = (await disableEmulator).postDataJSON()
    expect(disableRequest.input.value).toBe(false)
    await expect(emulatorSwitch).not.toBeChecked()
    const repeated = await page.request.post(`${address}/api/ui/v1/actions`, { data: disableRequest })
    expect(repeated.ok()).toBeTruthy()
    expect((await repeated.json()).data.enabled).toBe(false)
    await page.reload()
    await expect(emulatorSwitch).not.toBeChecked()

    await page.setViewportSize({ width: 390, height: 850 })
    await page.getByRole('button', { name: '打开导航' }).click()
    await navigation.getByRole('link', { name: '游戏管理', exact: true }).click()
    await expect(page).toHaveURL(`${address}/games`)
    await expect(page.getByRole('heading', { name: '游戏管理', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '打开导航' })).toHaveAttribute('aria-expanded', 'false')
    await page.getByRole('link', { name: '新建游戏配置' }).click()
    await expect(page).toHaveURL(`${address}/games/new`)
    const gameForm = page.getByRole('region', { name: '新建游戏配置' })
    await gameForm.getByLabel('配置名称', { exact: true }).fill('测试游戏')
    await gameForm.getByLabel('安卓应用包名', { exact: true }).fill('example.game')
    await gameForm.getByRole('button', { name: '保存配置' }).click()
    await expect(page).toHaveURL(`${address}/games`)
    const gameList = page.getByRole('region', { name: '游戏配置列表' })
    await expect(gameList.getByText('测试游戏')).toBeVisible()
    await expect(gameList.getByText('example.game')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

    const gameSwitch = gameList.getByRole('switch', { name: '启用 测试游戏' })
    const gameSwitchTrack = gameList.locator('.el-switch').filter({ has: page.getByRole('switch', { name: '启用 测试游戏' }) })
    await expect(gameSwitch).toBeChecked()
    const actionsUrl = `${address}/api/ui/v1/actions`
    await page.route(actionsUrl, async route => {
      await expect(gameSwitch).toBeDisabled()
      expect(route.request().postDataJSON()).toMatchObject({ id: 'games.toggle', input: { value: false } })
      await route.fulfill({ status: 400, json: { error: '测试状态保存失败' } })
    }, { times: 1 })
    await gameSwitchTrack.click()
    await expect(gameList.getByRole('alert')).toContainText('测试状态保存失败')
    await expect(gameSwitch).toBeChecked()
    await gameSwitchTrack.click()
    await expect(gameSwitch).not.toBeChecked()
    const enableGame = page.waitForRequest(request => request.url().endsWith('/api/ui/v1/actions')
      && request.postDataJSON()?.id === 'games.toggle')
    await gameSwitchTrack.click()
    expect((await enableGame).postDataJSON().input.value).toBe(true)
    await expect(gameSwitch).toBeChecked()
    await expect(gameList.getByText(/已启用|已停用/u)).toHaveCount(0)

    for (const id of ['emulators', 'games']) {
      const detail = await page.request.post(`${address}/api/ui/v1/query`, { data: { id: 'plugins.detail', input: { id } } })
      const direct = await page.request.get(`${address}/api/ui/v1/page`, { params: { path: `/${id}` } })
      expect(detail.ok()).toBeTruthy()
      expect(direct.ok()).toBeTruthy()
      expect((await detail.json()).data.panels).toEqual((await direct.json()).page.components)
      await page.goto(`${address}/plugins?plugin=${id}`)
      const list = id === 'emulators' ? '模拟器配置列表' : '游戏配置列表'
      const saved = id === 'emulators' ? '测试模拟器' : '测试游戏'
      const panel = page.getByRole('region', { name: list })
      await expect(panel.getByText(saved)).toBeVisible()
      if (id === 'games') {
        const panelSwitch = panel.getByRole('switch', { name: `启用 ${saved}` })
        await expect(panelSwitch).toBeChecked()
        await expect(panel.getByRole('button', { name: '切换启用', exact: true })).toHaveCount(0)
        await panelSwitch.press('Space')
        await expect(panelSwitch).not.toBeChecked()
        await panelSwitch.press('Space')
        await expect(panelSwitch).toBeChecked()
      }
    }

    await page.goto(`${address}/games`)
    await expect(gameSwitch).toBeChecked()
    await gameList.getByRole('button', { name: '删除', exact: true }).click()
    await page.getByRole('dialog', { name: '删除游戏配置' }).getByRole('button', { name: '删除' }).click()
    await expect(gameList.getByText('测试游戏')).toHaveCount(0)
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('edits imported profiles with their saved settings and preserves their identity and metadata', async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), 'mas-targets-edit-'))
  const legacy = { type: 'FixtureConfig', config: { retained: true } }
  const emulator = {
    id: 'legacy-vm', name: '旧模拟器', enabled: false, address: 'emulator-5554', adbPath: join(root, 'adb.exe'),
    command: join(root, 'emulator.exe'), cwd: root, args: ['--instance', 'test profile'], timeoutSeconds: 60, legacy,
  }
  const game = {
    id: 'legacy-game', name: '旧游戏', enabled: false, kind: 'desktop', waitForWindow: true,
    command: join(root, 'game.exe'), cwd: root, args: ['--existing-option'], timeoutSeconds: 40, legacy,
  }
  try {
    const seed = new Store(root)
    try { seed.put('emulators', emulator); seed.put('games', game) } finally { seed.close() }
    const app = await createApp({ dataDir: root })
    try {
      app.server.listen(0, '127.0.0.1')
      await once(app.server, 'listening')
      const bound = app.server.address()
      if (!bound || typeof bound === 'string') throw new Error('HTTP address is unavailable')
      const address = `http://127.0.0.1:${bound.port}`
      await page.goto(`${address}/emulators`)
      await page.getByRole('link', { name: '编辑', exact: true }).click({ timeout: 4000 })
      await expect(page).toHaveURL(`${address}/emulators/${emulator.id}/edit`)
      const emulatorEditor = page.getByRole('region', { name: '编辑模拟器配置' })
      await expect(emulatorEditor.getByLabel('ADB 设备地址', { exact: true })).toHaveValue(emulator.address)
      await expect(emulatorEditor.getByLabel('启动程序', { exact: true })).toHaveValue(emulator.command)
      await expect(emulatorEditor.getByLabel('工作目录', { exact: true })).toHaveValue(root)
      await expect(emulatorEditor.getByLabel('启动参数（JSON 数组）', { exact: true })).toHaveValue(JSON.stringify(emulator.args))
      await emulatorEditor.getByLabel('配置名称', { exact: true }).fill('已核对模拟器')
      await emulatorEditor.getByRole('button', { name: '保存配置' }).click()
      await expect(page).toHaveURL(`${address}/emulators`)

      await page.goto(`${address}/games`)
      await page.getByRole('link', { name: '编辑', exact: true }).click()
      await expect(page).toHaveURL(`${address}/games/${game.id}/edit`)
      const gameEditor = page.getByRole('region', { name: '编辑游戏配置' })
      await expect(gameEditor.getByLabel('前台可执行文件', { exact: true })).toHaveValue(game.command)
      await expect(gameEditor.getByLabel('启动参数（JSON 数组）', { exact: true })).toHaveValue(JSON.stringify(game.args))
      await gameEditor.getByLabel('配置名称', { exact: true }).fill('已核对游戏')
      await gameEditor.getByRole('button', { name: '保存配置' }).click()
      await expect(page).toHaveURL(`${address}/games`)
    } finally { await app.close() }

    const persisted = new Store(root)
    try {
      expect(persisted.list('emulators')).toEqual([{ ...emulator, kind: 'adb', name: '已核对模拟器' }])
      expect(persisted.list('games')).toEqual([{ ...game, name: '已核对游戏' }])
    } finally { persisted.close() }
  } finally { await rm(root, { recursive: true, force: true }) }
})
