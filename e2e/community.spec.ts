import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, test } from '@playwright/test'
import { createApp } from '../server/app.ts'

test('a community user can add multiple credentials and open an official login separately', async ({ context, page }) => {
  const temp = await realpath(tmpdir())
  const dataDir = await mkdtemp(join(temp, 'mas-community-browser-'))
  const app = await createApp({ dataDir })
  try {
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const bound = app.server.address()
    if (!bound || typeof bound === 'string') throw new Error('HTTP address is unavailable')
    const address = `http://127.0.0.1:${bound.port}`
    const official = 'https://www.miyoushe.com/'
    await context.route(official, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<h1>官方登录页面测试夹具</h1>' }))

    await page.goto(`${address}/community`)
    await page.getByRole('link', { name: '添加用户', exact: true }).click()
    await page.getByLabel('用户称呼', { exact: true }).fill('我的社区账号')
    await page.getByRole('button', { name: '保存用户', exact: true }).click()
    await expect(page.getByRole('heading', { name: '我的社区账号', exact: true })).toBeVisible()
    const userPage = page.url()

    await page.getByRole('link', { name: '添加凭据', exact: true }).click()
    await page.getByRole('region', { name: '米游社', exact: true }).getByRole('link', { name: /^原神/u }).click()
    const loginLink = page.getByRole('link', { name: '打开米游社官方登录', exact: true })
    await expect(loginLink).toHaveAttribute('href', official)
    await expect(loginLink).toHaveAttribute('rel', 'noopener noreferrer')
    const externalPage = context.waitForEvent('page')
    await loginLink.click()
    const popup = await externalPage
    await expect(popup).toHaveURL(official)
    await expect(popup.getByRole('heading', { name: '官方登录页面测试夹具' })).toBeVisible()
    await popup.close()
    await page.getByLabel('账号称呼', { exact: true }).fill('原神角色')
    await page.getByLabel('角色 UID', { exact: true }).fill('123456')
    await page.getByLabel('区服', { exact: true }).fill('cn_gf01')
    await page.getByLabel('社区凭据', { exact: true }).fill('account_id_v2=123; cookie_token_v2=fixture-token')
    await page.getByRole('button', { name: '保存账号', exact: true }).click()
    await expect(page).toHaveURL(userPage)

    await page.getByRole('link', { name: '添加凭据', exact: true }).click()
    await page.getByRole('region', { name: '云原神', exact: true }).getByRole('link', { name: /^云原神/u }).click()
    await page.getByLabel('账号称呼', { exact: true }).fill('云原神账号')
    await page.getByLabel('社区凭据', { exact: true }).fill('ct=placeholder-only;si=fixture')
    await page.getByRole('button', { name: '保存账号', exact: true }).click()
    await expect(page).toHaveURL(userPage)
    await page.reload()
    const credentials = page.getByRole('region', { name: '社区凭据', exact: true })
    await expect(credentials.getByText('原神角色', { exact: true })).toBeVisible()
    await expect(credentials.getByText('云原神账号', { exact: true })).toBeVisible()
    await page.goto(`${address}/community`)
    const userRow = page.getByRole('row', { name: /我的社区账号/u })
    await expect(userRow.getByRole('cell', { name: '2', exact: true })).toBeVisible()
    await expect(userRow.getByRole('link', { name: '管理凭据', exact: true })).toHaveAttribute('href', new URL(userPage).pathname)
  } finally {
    await app.close()
    const path = await realpath(dataDir)
    if (dirname(path) === temp && basename(path).startsWith('mas-community-browser-')) await rm(path, { recursive: true, force: true })
  }
})

test('community accounts use provider-specific forms and request game data only on refresh', async ({ page }) => {
  const temp = await realpath(tmpdir())
  const dataDir = await mkdtemp(join(temp, 'mas-community-browser-'))
  const token = 'ct=placeholder-only;si=fixture'
  const genshinSession = JSON.stringify({
    cookie: 'account_id_v2=123; cookie_token_v2=fixture; stoken=v2_note-fixture; mid=mid-fixture',
    deviceId: 'device-id-fixture', deviceFp: 'device-fp-fixture',
  })
  const outbound: string[] = []
  const fetch = globalThis.fetch
  let app: Awaited<ReturnType<typeof createApp>> | undefined
  try {
    globalThis.fetch = async input => {
      const url = new URL(input instanceof URL ? input.href : typeof input === 'string' ? input : input.url)
      outbound.push(url.pathname)
      if (url.hostname === 'api-cloudgame.mihoyo.com' && url.pathname.endsWith('/wallet/wallet/get')) {
        return Response.json({ retcode: 0, message: 'OK', data: { free_time: { free_time: 3660 } } })
      }
      if (url.hostname === 'api-takumi-record.mihoyo.com' && url.searchParams.get('role_id') === '123456'
        && url.pathname.endsWith('/genshin/api/dailyNote')) {
        return Response.json({ retcode: 0, data: { current_resin: 10, max_resin: 200, daily_task: { progress: '2/4' } } })
      }
      throw new Error('Unexpected outbound request in community fixture')
    }
    try { app = await createApp({ dataDir }) } finally { globalThis.fetch = fetch }
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    const bound = app.server.address()
    if (!bound || typeof bound === 'string') throw new Error('HTTP address is unavailable')
    const address = `http://127.0.0.1:${bound.port}`

    await page.goto(`${address}/community`)
    await expect(page.getByRole('heading', { name: '游戏社区', exact: true })).toBeVisible()
    await page.getByRole('link', { name: '全部凭据', exact: true }).click()
    const credentialsUrl = `${address}/community/credentials`
    await page.getByRole('link', { name: '添加账号', exact: true }).click()
    const providersUrl = `${address}/community/accounts/new`
    await expect(page).toHaveURL(providersUrl)
    const form = page.getByRole('region', { name: '社区账号配置', exact: true })
    await page.getByRole('region', { name: '米游社', exact: true }).getByRole('link', { name: /^原神/u }).click()
    await expect(form.getByLabel('角色 UID', { exact: true })).toBeVisible()
    await expect(form.getByLabel('区服', { exact: true })).toBeVisible()
    await form.getByLabel('账号称呼', { exact: true }).fill('测试原神')
    await form.getByLabel('角色 UID', { exact: true }).fill('123456')
    await form.getByLabel('区服', { exact: true }).fill('cn_gf01')
    await form.getByLabel('社区凭据', { exact: true }).fill(genshinSession)
    await form.getByRole('button', { name: '保存账号', exact: true }).click()
    await expect(page).toHaveURL(credentialsUrl)
    await page.getByRole('link', { name: '添加账号', exact: true }).click()
    await expect(page).toHaveURL(providersUrl)

    await page.getByRole('region', { name: '云原神', exact: true }).getByRole('link', { name: /^云原神/u }).click()
    await expect(form.getByLabel('角色 UID', { exact: true })).toHaveCount(0)
    await expect(form.getByLabel('区服', { exact: true })).toHaveCount(0)
    await form.getByLabel('账号称呼', { exact: true }).fill('测试云原神')
    await form.getByLabel('社区凭据', { exact: true }).fill(token)
    await form.getByRole('button', { name: '保存账号', exact: true }).click()
    await expect(page).toHaveURL(credentialsUrl)
    const accounts = page.getByRole('region', { name: '社区账号', exact: true })
    await expect(accounts.getByRole('row', { name: /测试云原神/u })).toHaveCount(1)

    await page.getByRole('link', { name: '游戏信息', exact: true }).click()
    await expect(page).toHaveURL(`${address}/community/activity`)
    const activityList = page.getByRole('region', { name: '可查询游戏信息的账号' })
    await activityList.getByRole('row', { name: /测试云原神/u }).getByRole('link', { name: '查看数据' }).click()
    const metrics = page.getByRole('region', { name: '游戏数据', exact: true })
    await expect(metrics.getByText('剩余免费时长', { exact: true })).toHaveCount(0)
    expect(outbound).toHaveLength(0)
    const activity = page.getByRole('region', { name: '更新记录', exact: true })
    await activity.getByRole('button', { name: '刷新游戏信息', exact: true }).click()
    await expect(metrics.getByText('剩余免费时长', { exact: true })).toBeVisible()
    await expect(metrics.getByText('1 小时 1 分钟', { exact: true })).toBeVisible()
    expect(outbound).toEqual(['/hk4e_cg_cn/wallet/wallet/get'])

    await page.getByRole('link', { name: '账号与签到', exact: true }).click()
    await page.getByRole('link', { name: '编辑账号', exact: true }).click()
    await expect(form.getByLabel('账号称呼', { exact: true })).toHaveValue('测试云原神')
    await expect(form.getByLabel('社区凭据', { exact: true })).toHaveValue('')
    const descriptor = await page.request.get(`${address}/api/ui/v1/page`, { params: { path: new URL(page.url()).pathname } })
    expect(descriptor.ok()).toBeTruthy()
    expect(await descriptor.text()).not.toContain(token)
    const list = await page.request.post(`${address}/api/ui/v1/query`, { data: { id: 'community.list', input: {} } })
    expect(list.ok()).toBeTruthy()
    const publicList = await list.text()
    expect(publicList).not.toContain(token)
    expect(publicList).not.toContain('v2_note-fixture')
    await form.getByLabel('所属用户', { exact: true }).press('Enter')
    await page.getByRole('option', { name: '测试原神', exact: true }).click()
    await form.getByRole('button', { name: '保存账号', exact: true }).click()
    await expect(page.getByRole('region', { name: '签到状态' }).getByRole('cell', { name: '测试原神', exact: true })).toBeVisible()

    await page.goto(`${address}/community/activity`)
    await activityList.getByRole('row', { name: /测试原神.*米游社/u }).getByRole('link', { name: '查看数据' }).click()
    await activity.getByRole('button', { name: '刷新游戏信息', exact: true }).click()
    await expect(metrics.getByText('原粹树脂', { exact: true })).toBeVisible()
    await expect(metrics.getByText('10 / 200', { exact: true })).toBeVisible()
    await expect(metrics.getByText('2 / 4', { exact: true })).toBeVisible()
    expect(outbound).toEqual(['/hk4e_cg_cn/wallet/wallet/get', '/game_record/app/genshin/api/dailyNote'])
    await page.setViewportSize({ width: 390, height: 850 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  } finally {
    await app?.close()
    const path = await realpath(dataDir)
    if (dirname(path) === temp && basename(path).startsWith('mas-community-browser-')) await rm(path, { recursive: true, force: true })
  }
})
