import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { test } from 'node:test'
import type { ProviderContext } from './provider.ts'
import { sklandProviders } from './skland.ts'

const arknights = sklandProviders.find(provider => provider.id === 'skland-arknights')!
const endfield = sklandProviders.find(provider => provider.id === 'skland-endfield')!
const session = { cred: 'fixture-session', signToken: 'fixture-secret', dId: 'fixture-device' }
const credential = JSON.stringify(session)
const target = { credential, roleUid: '9012345678901234567', server: '2' }
const date = new Date('2026-11-27T02:20:15.000Z')

function context(request: typeof fetch): ProviderContext {
  return { request, now: date, signal: new AbortController().signal }
}

function checkSignature(url: URL, init?: RequestInit) {
  const headers = new Headers(init?.headers)
  assert.equal(url.origin, 'https://zonai.skland.com')
  assert.equal(init?.redirect, 'error')
  assert.ok(init?.signal)
  assert.equal(headers.get('cred'), session.cred)
  assert.equal(headers.get('did'), session.dId)
  assert.equal(headers.get('token'), null)
  const signedHeaders = {
    platform: headers.get('platform'), timestamp: headers.get('timestamp'), dId: headers.get('did'), vName: headers.get('vname'),
  }
  const body = init?.method === 'POST' ? (init?.body ?? '') : url.search.slice(1)
  const input = url.pathname + body + signedHeaders.timestamp + JSON.stringify(signedHeaders)
  const hmac = createHmac('sha256', session.signToken).update(input).digest('hex')
  assert.equal(headers.get('sign'), createHash('md5').update(hmac).digest('hex'))
  return headers
}

test('Arknights sends the exact signed role payload to Skland', async () => {
  const result = await arknights.sign(target, context(async (input, init) => {
    const url = new URL(String(input))
    const headers = checkSignature(url, init)
    assert.equal(url.pathname, '/api/v1/game/attendance')
    assert.equal(init?.method, 'POST')
    assert.equal(headers.get('sk-game-role'), null)
    assert.deepEqual(JSON.parse(String(init?.body)), { uid: target.roleUid, gameId: target.server })
    return Response.json({ code: 0, data: { awards: ['upstream text'] } })
  }))
  assert.deepEqual(result, { status: 'success', message: '签到成功' })
})

test('Endfield signs with the configured role and an empty request body', async () => {
  const result = await endfield.sign(target, context(async (input, init) => {
    const url = new URL(String(input))
    const headers = checkSignature(url, init)
    assert.equal(url.pathname, '/web/v1/game/endfield/attendance')
    assert.equal(headers.get('sk-game-role'), `3_${target.roleUid}_${target.server}`)
    assert.equal(init?.method, 'POST')
    assert.equal(init?.body, undefined)
    return Response.json({ code: 10001, message: 'attendance already completed' })
  }))
  assert.equal(result.status, 'already')
})

test('Skland records a challenge and a generic failure without returning upstream secrets', async () => {
  let calls = 0
  const verified = await arknights.sign(target, context(async () => {
    calls++
    return Response.json({ code: 0, data: { captcha: true }, message: session.signToken })
  }))
  assert.equal(calls, 1)
  assert.equal(verified.status, 'verification')
  assert.doesNotMatch(verified.message, /fixture-secret/)
  const failed = await endfield.sign(target, context(async () => Response.json({ code: 9999, message: session.cred })))
  assert.equal(failed.status, 'failed')
  assert.doesNotMatch(failed.message, /fixture-session/)
})

test('credentials reject header injection and missing role configuration without network requests', async () => {
  assert.throws(() => arknights.validateCredential(JSON.stringify({ ...session, cred: 'bad\r\nheader' })), /凭据/)
  assert.throws(() => endfield.validateCredential(JSON.stringify({ ...session, dId: '' })), /凭据/)
  let calls = 0
  const mock = context(async () => { calls++; throw new Error('unexpected request') })
  assert.equal((await endfield.sign({ credential, roleUid: target.roleUid }, mock)).status, 'failed')
  assert.throws(() => endfield.validateRole?.({ roleUid: target.roleUid, server: 'wrong-server' }), /数字服务器/)
  assert.equal(calls, 0)
})

test('providers expose only allowlisted numeric activity metrics', async () => {
  const arkData = {
    status: { ap: { current: 84, max: 135 }, phone: 'private' },
    routine: { daily: { current: 0, total: 12 }, weekly: { current: 5, total: 8 } },
  }
  const arkMetrics = await arknights.activity!(target, context(async (input, init) => {
    const url = new URL(String(input))
    checkSignature(url, init)
    assert.equal(url.pathname, '/api/v1/game/player/info')
    assert.deepEqual(Object.fromEntries(url.searchParams), { uid: target.roleUid, ts: String(date.getTime() / 1000) })
    return Response.json({ code: 0, data: arkData })
  }))
  assert.deepEqual(arkMetrics, [
    { label: '理智', value: '84 / 135' }, { label: '每日任务', value: '0 / 12' }, { label: '每周任务', value: '5 / 8' },
  ])

  const endfieldMetrics = await endfield.activity!(target, context(async (input, init) => {
    const url = new URL(String(input))
    const headers = checkSignature(url, init)
    assert.equal(url.pathname, '/web/v1/game/endfield/card/detail')
    assert.deepEqual(Object.fromEntries(url.searchParams), { roleId: target.roleUid, serverId: target.server })
    assert.equal(headers.get('sk-game-role'), `3_${target.roleUid}_${target.server}`)
    assert.equal(headers.get('platform'), '3')
    assert.equal(headers.get('vname'), '1.0.0')
    return Response.json({
      code: 0, data: { detail: {
        dungeon: { curStamina: '45', maxStamina: '100' },
        dailyMission: { dailyActivation: 'secret', maxDailyActivation: 100 },
        weeklyMission: { score: 0, total: 200 },
      } },
    })
  }))
  assert.deepEqual(endfieldMetrics, [{ label: '理智', value: '45 / 100 · 约 396 分钟回满' }, { label: '每周任务', value: '0 / 200' }])
})

test('reads legacy Arknights widget progress and estimates stamina from the response clock', async () => {
  const currentTs = date.getTime() / 1000 - 10000
  const metrics = await arknights.activity!(target, context(async () => Response.json({
    code: 0, data: {
      currentTs,
      ap: { cur: '87', total: '100', lastApAddTime: currentTs - 780, completeRecoveryTime: currentTs + 3900 },
      daily: { items: [{ name: 'private upstream text', progress: '1 / 3' }, { done: 0, target: 2 }] },
      weekly: { value: { completed: 5, totalCount: 10 } },
    },
  })))
  assert.deepEqual(metrics, [
    { label: '理智', value: '89 / 100 · 约 65 分钟回满' },
    { label: '每日任务 1', value: '1 / 3' },
    { label: '每日任务 2', value: '0 / 2' },
    { label: '每周任务', value: '5 / 10' },
  ])
})
