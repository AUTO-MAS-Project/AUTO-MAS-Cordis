import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Store } from '../storage.ts'
import { CommunitySignIn } from './index.ts'

const token = 'ai=4;ci=1;oi=test-user;ct=placeholder-only;si=abc;bi=hk4e_cn'
const at = () => new Date('2026-11-25T17:30:00.000Z')
const packet = (data: unknown) => Response.json({ retcode: 0, message: 'OK', data })

test('encrypts the supplied credential, uses the legacy provider flow, and skips a completed UTC+8 day', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-community-'))
  const store = new Store(root)
  let controller: CommunitySignIn | undefined
  try {
    const calls: string[] = []
    const transport: typeof fetch = async (input, init) => {
      const url = new URL(String(input))
      assert.equal(url.origin, 'https://api-cloudgame.mihoyo.com')
      assert.equal(new Headers(init?.headers).get('x-rpc-combo_token'), token)
      assert.equal(init?.redirect, 'error')
      calls.push(`${init?.method} ${url.pathname}`)
      if (url.pathname.endsWith('/wallet/get')) return packet({ free_time: { free_time: calls.length === 1 ? 60 : 960 } })
      if (url.pathname.endsWith('/listNotifications')) {
        assert.equal(url.searchParams.get('status'), 'NotificationStatusUnread')
        assert.equal(url.searchParams.get('type'), 'NotificationTypePopup')
        return packet({ list: [{ id: 123 }, { id: 123 }] })
      }
      assert.equal(init?.body, '{"id":123}')
      return packet({})
    }
    controller = new CommunitySignIn(root, store, transport, at, async () => {})
    const account = await controller.save({ name: 'Fixture', credential: token })
    assert.equal(account.enabled, true)
    assert.doesNotMatch(JSON.stringify(account), /placeholder-only/)
    assert.doesNotMatch(JSON.stringify(store.list('community-accounts')), /placeholder-only/)
    assert.equal((await readFile(join(root, '.community-key'))).length, 32)
    const legacy = store.get('community-accounts', account.id)!
    delete legacy.profileId
    store.put('community-accounts', legacy)
    await controller.close()

    controller = new CommunitySignIn(root, store, transport, at, async () => {})
    assert.equal(controller.list()[0].profileId, 'cloud-genshin')
    const completed = await controller.run(account.id)
    assert.equal(completed.status, 'success')
    assert.equal(completed.gainSeconds, 900)
    assert.equal(completed.day, '2026-11-26')
    assert.deepEqual(calls.map(item => item.split('/').at(-1)), ['get', 'listNotifications', 'ackNotification', 'get'])
    assert.equal((await controller.run(account.id)).status, 'already')
    assert.equal(calls.length, 4)
    assert.doesNotMatch(JSON.stringify(controller.list()), /placeholder-only/)
  } finally {
    await controller?.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('dispatches community profiles independently and keeps the latest good snapshot until the role changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-community-activity-'))
  const store = new Store(root)
  const credential = JSON.stringify({
    cookie: 'account_id_v2=123; cookie_token_v2=sign-fixture; stoken=v2_notes-fixture; mid=notes-user-fixture',
    deviceId: 'device-id-fixture', deviceFp: 'device-fp-fixture',
  })
  const calls: string[] = []
  let blocked = false
  let now = at()
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    calls.push(url.origin + url.pathname)
    assert.equal(init?.method, 'GET')
    if (url.hostname === 'api-cloudgame.mihoyo.com') return packet({ free_time: { free_time: 0 } })
    assert.equal(url.searchParams.get('role_id') ?? url.searchParams.get('uid'), '123456')
    if (url.pathname.endsWith('/info')) return packet({ is_sign: true })
    assert.equal(url.pathname, '/game_record/app/genshin/api/dailyNote')
    return blocked
      ? Response.json({ message: credential }, { status: 429 })
      : packet({ current_resin: 0, max_resin: 200, finished_task_num: 4, total_task_num: 4, private_data: credential })
  }
  let community = new CommunitySignIn(root, store, transport, () => now)
  try {
    const cloud = await community.save({ name: '云原神测试', credential: token })
    const genshin = await community.save({ name: '原神测试', credential, profileId: 'miyoushe-genshin', roleUid: '123456', server: 'cn_gf01' })
    assert.equal(community.activity(genshin.id), undefined)
    assert.deepEqual(calls, [])
    assert.equal((await community.run(genshin.id)).status, 'already')
    assert.deepEqual((await community.refreshActivity(cloud.id)).metrics, [{ label: '剩余免费时长', value: '0 秒' }])
    const first = await Promise.all([community.refreshActivity(genshin.id), community.refreshActivity(genshin.id)])
    assert.deepEqual(first[0], first[1])
    assert.equal(first[0].status, 'success')
    assert.deepEqual(first[0].metrics, [{ label: '原粹树脂', value: '0 / 200' }, { label: '每日委托', value: '4 / 4' }])
    assert.equal(calls.length, 3)

    await community.close()
    community = new CommunitySignIn(root, store, transport, () => now)
    assert.deepEqual(community.activity(genshin.id), first[0])
    now = new Date(now.getTime() + 60000)
    blocked = true
    const stale = await community.refreshActivity(genshin.id)
    assert.equal(stale.status, 'verification')
    assert.equal(stale.snapshotTime, first[0].snapshotTime)
    assert.notEqual(stale.time, stale.snapshotTime)
    assert.deepEqual(stale.metrics, first[0].metrics)
    assert.doesNotMatch(JSON.stringify([community.list(), ...store.list('community-activity')]), /notes-fixture|device-fp-fixture/)

    await community.save({ id: genshin.id, name: genshin.name, roleUid: '987654' })
    assert.equal(community.activity(genshin.id), undefined)
    assert.equal(community.list().find(account => account.id === genshin.id)?.status, undefined)
    assert.equal(community.activity(cloud.id)?.status, 'success')
  } finally {
    await community.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('stops on a provider challenge without retrying or recording upstream credential text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-community-verification-'))
  const store = new Store(root)
  let count = 0
  const controller = new CommunitySignIn(root, store, async () => {
    count++
    return Response.json({ challenge: true, message: token }, { status: 429 })
  }, at)
  try {
    const account = await controller.save({ name: 'Fixture', credential: token })
    const result = await controller.run(account.id)
    assert.equal(result.status, 'verification')
    assert.equal(count, 1)
    assert.doesNotMatch(JSON.stringify(result), /placeholder-only/)
    assert.doesNotMatch(JSON.stringify(store.list('community-results')), /placeholder-only/)
    controller.toggle(account.id)
    await assert.rejects(controller.run(account.id), /停用/)
    controller.remove(account.id)
    assert.deepEqual(controller.list(), [])
  } finally {
    await controller.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('daily schedules opt in, run in Shanghai time, and record failed attempts across restarts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-community-schedule-'))
  const store = new Store(root)
  let now = new Date('2026-11-26T01:00:00.000Z')
  let count = 0
  const transport: typeof fetch = async () => {
    count++
    return Response.json({ challenge: true }, { status: 429 })
  }
  let controller = new CommunitySignIn(root, store, transport, () => now)
  try {
    const account = await controller.save({ name: 'Fixture', credential: token })
    await controller.tickSchedule()
    assert.equal(count, 0)
    assert.throws(() => controller.schedule(account.id, '24:00'), /时间/)
    controller.schedule(account.id, '09:15')
    await controller.tickSchedule()
    assert.equal(count, 0)

    now = new Date('2026-11-26T01:15:00.000Z')
    await Promise.all([controller.tickSchedule(), controller.tickSchedule()])
    assert.equal(count, 1)
    assert.equal(controller.list()[0].status, '需要验证')
    await controller.close()

    controller = new CommunitySignIn(root, store, transport, () => now)
    now = new Date('2026-11-26T06:00:00.000Z')
    await controller.tickSchedule()
    assert.equal(count, 1)
    await controller.run(account.id)
    assert.equal(count, 2, 'A failed automatic attempt does not prevent an explicit manual run')
    now = new Date('2026-11-27T06:00:00.000Z')
    await controller.tickSchedule()
    assert.equal(count, 3)
    controller.schedule(account.id)
    now = new Date('2026-11-28T06:00:00.000Z')
    await controller.tickSchedule()
    assert.equal(count, 3)
  } finally {
    await controller.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})
