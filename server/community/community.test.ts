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
    controller.schedule(account.id, '13:45')
    const legacy = store.get('community-accounts', account.id)!
    const originalCredential = legacy.credential
    delete legacy.profileId
    if (typeof legacy.userId === 'string') store.remove('community-users', legacy.userId)
    delete legacy.userId
    store.put('community-accounts', legacy)
    await controller.close()

    controller = new CommunitySignIn(root, store, transport, at, async () => {})
    assert.equal(controller.list()[0].profileId, 'cloud-genshin')
    assert.equal(controller.list()[0].userId, account.id)
    assert.equal(controller.list()[0].dailyAt, '13:45')
    assert.equal(controller.user(account.id)?.name, 'Fixture')
    assert.equal(controller.user(account.id)?.credentialCount, 1)
    assert.deepEqual(store.get('community-accounts', account.id)?.credential, originalCredential)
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

test('groups multiple providers under one community user and moves an entry with its schedule and results', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-community-users-'))
  const store = new Store(root)
  const credential = JSON.stringify({
    cookie: 'account_id_v2=123; cookie_token_v2=group-sign-fixture; stoken=v2_group-notes-fixture; mid=group-user-fixture',
    deviceId: 'group-device-fixture', deviceFp: 'group-fp-fixture',
  })
  let requests = 0
  const fetchFixture: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    requests++
    assert.equal(init?.method, 'GET')
    assert.match(new Headers(init?.headers).get('cookie') ?? '', /group-sign-fixture/)
    if (url.pathname.endsWith('/info')) return packet({ is_sign: true })
    assert.equal(url.pathname, '/game_record/app/genshin/api/dailyNote')
    return packet({ current_resin: 50, max_resin: 200 })
  }
  let community = new CommunitySignIn(root, store, fetchFixture, at)
  try {
    const first = await community.saveUser({ name: '测试账号组' })
    const second = await community.saveUser({ name: '次账号组' })
    await assert.rejects(async () => community.saveUser({ id: '', name: '无效用户' }), /用户不存在/)
    await assert.rejects(community.save({ name: '无效凭据', credential: token, userId: '' }), /用户不存在/)
    assert.equal(community.user('missing'), undefined)
    assert.equal(community.user(first.id)?.credentialCount, 0)
    const cloud = await community.save({ name: '测试云原神', credential: token, userId: first.id })
    const genshin = await community.save({ name: '测试原神', credential, userId: first.id,
      profileId: 'miyoushe-genshin', roleUid: '123456', server: 'cn_gf01' })
    assert.deepEqual(community.list().map(entry => entry.userId), [first.id, first.id])
    const grouped = community.user(first.id)!
    assert.equal(grouped.credentialCount, 2)
    assert.deepEqual([...grouped.providers].sort(), ['云原神', '米游社'].sort())
    assert.doesNotMatch(JSON.stringify(community.users()), /placeholder-only|group-sign-fixture|group-device-fixture/)
    await assert.rejects(async () => community.removeUser(first.id))
    const renamed = await community.saveUser({ id: first.id, name: '修改后的账号组' })
    assert.equal(renamed.id, first.id)
    assert.equal(community.user(first.id)?.name, '修改后的账号组')
    assert.equal(community.user(first.id)?.credentialCount, 2)

    community.schedule(genshin.id, '09:30')
    assert.equal((await community.run(genshin.id)).status, 'already')
    const signResult = store.get('community-results', genshin.id)
    const activity = await community.refreshActivity(genshin.id)
    const encrypted = store.get('community-accounts', genshin.id)?.credential
    assert.ok(signResult)
    assert.ok(encrypted)
    assert.equal(requests, 2)
    assert.deepEqual(activity.metrics, [{ label: '原粹树脂', value: '50 / 200' }])

    await assert.rejects(community.save({ id: genshin.id, name: genshin.name, userId: 'missing' }))
    assert.equal(community.list().find(entry => entry.id === genshin.id)?.userId, first.id)
    const moved = await community.save({ id: genshin.id, name: genshin.name, userId: second.id })
    assert.equal(moved.userId, second.id)
    assert.equal(moved.dailyAt, '09:30')
    assert.equal(community.user(first.id)?.credentialCount, 1)
    assert.equal(community.user(second.id)?.credentialCount, 1)
    assert.deepEqual(store.get('community-accounts', genshin.id)?.credential, encrypted)
    assert.deepEqual(store.get('community-results', genshin.id), signResult)
    assert.deepEqual(community.activity(genshin.id), activity)
    assert.equal(requests, 2)

    await community.close()
    community = new CommunitySignIn(root, store, fetchFixture, at)
    assert.equal(community.list().find(entry => entry.id === genshin.id)?.userId, second.id)
    assert.equal(community.user(second.id)?.credentialCount, 1)
    assert.equal((await community.run(genshin.id)).status, 'already')
    assert.equal(requests, 2)
    community.remove(cloud.id)
    await community.removeUser(first.id)
    assert.equal(community.user(first.id), undefined)
    assert.equal(community.user(second.id)?.credentialCount, 1)
  } finally {
    await community.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('rejects an in-flight credential write after its empty community user is removed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mas-community-owner-race-'))
  const store = new Store(root)
  const community = new CommunitySignIn(root, store, async () => assert.fail('credential storage must stay local'), at)
  try {
    const owner = community.saveUser({ name: '待删除用户' })
    const pending = community.save({ name: '待保存凭据', credential: token, userId: owner.id })
    // Save yields to the credential vault before inserting the attached entry.
    community.removeUser(owner.id)
    await assert.rejects(pending, /用户不存在/)
    assert.equal(community.user(owner.id), undefined)
    assert.deepEqual(community.list(), [])
  } finally {
    await community.close()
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
