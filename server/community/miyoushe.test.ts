import assert from 'node:assert/strict'
import { test } from 'node:test'
import { miyousheProviders } from './miyoushe.ts'

const cookie = 'account_id_v2=123; cookie_token_v2=sign-fixture'
const notes = JSON.stringify({ cookie: `${cookie}; stoken=v2_notes-fixture; mid=device-account-fixture`, deviceId: 'existing-id-fixture', deviceFp: 'existing-fp-fixture' })
const target = { credential: cookie, roleUid: '12345', server: 'cn_gf01' }
const packet = (data: unknown, retcode = 0, message = 'OK') => Response.json({ retcode, message, data })
const context = (request: typeof fetch) => ({ request, now: new Date('2026-11-26T03:00:00.000Z'), signal: new AbortController().signal })
const genshin = miyousheProviders.find(item => item.title === '原神')!
const hsr = miyousheProviders.find(item => item.title === '星穹铁道')!
const zzz = miyousheProviders.find(item => item.title === '绝区零')!

test('米游社按指定国服角色查询签到并使用配置的游戏活动', async () => {
  const profiles = [
    [genshin, '/event/luna', 'e202311201442471', 'hk4e'],
    [hsr, '/event/luna', 'e202304121516551', null],
    [zzz, '/event/luna/zzz', 'e202406242138391', 'zzz'],
    [miyousheProviders.find(item => item.id === 'miyoushe-bh2')!, '/event/luna', 'e202203291431091', null],
    [miyousheProviders.find(item => item.id === 'miyoushe-bh3')!, '/event/luna', 'e202306201626331', null],
    [miyousheProviders.find(item => item.id === 'miyoushe-tot')!, '/event/luna', 'e202202251749321', null],
  ] as const
  assert.deepEqual(miyousheProviders.filter(provider => provider.activity).map(provider => provider.title), ['原神', '星穹铁道', '绝区零'])
  for (const [provider, path, act, signgame] of profiles) {
    let calls = 0
    const result = await provider.sign({ ...target, credential: provider.validateCredential(cookie) }, context(async (input, init) => {
      const url = new URL(String(input))
      assert.equal(url.origin, provider === zzz ? 'https://act-nap-api.mihoyo.com' : 'https://api-takumi.mihoyo.com')
      assert.equal(init?.redirect, 'error')
      const headers = new Headers(init?.headers)
      assert.equal(headers.get('x-rpc-signgame'), signgame)
      assert.equal(headers.get('x-rpc-device_id'), null)
      assert.match(headers.get('cookie') ?? '', /(?:^|; )cookie_token=sign-fixture(?:;|$)/)
      assert.match(headers.get('cookie') ?? '', /(?:^|; )account_id=123(?:;|$)/)
      assert.match(headers.get('DS') ?? '', /^\d+,\w{6},[a-f0-9]{32}$/)
      calls++
      if (calls === 1) {
        assert.equal(url.pathname, `${path}/info`)
        assert.equal(url.searchParams.get('act_id'), act)
        assert.equal(url.searchParams.get('uid'), target.roleUid)
        assert.equal(url.searchParams.get('region'), target.server)
        return packet({ is_sign: false })
      }
      assert.equal(url.pathname, `${path}/sign`)
      assert.equal(init?.method, 'POST')
      assert.deepEqual(JSON.parse(String(init.body)), { act_id: act, uid: target.roleUid, region: target.server })
      return packet({ award: { name: '摩拉', cnt: 100 } })
    }))
    assert.equal(result.status, 'success')
    assert.match(result.message, /摩拉.*100/)
    assert.equal(calls, 2)
  }
  assert.equal(miyousheProviders.length, 6)
})

test('米游社遇今日已签或交互验证时不继续请求或回传上游消息', async () => {
  let calls = 0
  assert.equal((await genshin.sign(target, context(async () => {
    calls++
    return packet({ is_sign: true })
  }))).status, 'already')
  assert.equal(calls, 1)

  calls = 0
  const result = await genshin.sign(target, context(async () => {
    calls++
    return packet({ gt: 'captcha', challenge: 'test-challenge' }, 0, 'sign-fixture')
  }))
  assert.equal(result.status, 'verification')
  assert.doesNotMatch(JSON.stringify(result), /sign-fixture|test-challenge/)
  assert.equal(calls, 1)
})

test('米游社返回已签、凭据失效和格式异常时给出明确结果', async () => {
  const responses = [
    [packet({}, -5003), 'already', /已签到/],
    [packet({}, -100, 'sign-fixture'), 'failed', /凭据已失效/],
    [Response.json({ data: {}, message: 'sign-fixture' }), 'failed', /未确认签到/],
    [packet({ award: { name: 'sign-fixture', cnt: 1 } }), 'success', /^签到成功$/],
  ] as const
  for (const [response, status, message] of responses) {
    let count = 0
    const result = await genshin.sign(target, context(async () => ++count === 1 ? packet({ is_sign: false }) : response))
    assert.equal(count, 2)
    assert.equal(result.status, status)
    assert.match(result.message, message)
    assert.doesNotMatch(JSON.stringify(result), /sign-fixture/)
  }
})

test('米游社三款便笺读取体力与日常，保留 0 且省略缺失字段', async () => {
  const fixtures = [
    [genshin, '/game_record/app/genshin/api/dailyNote', { current_resin: 0, max_resin: '200', finished_task_num: 3, total_task_num: 4 }, [
      { label: '原粹树脂', value: '0 / 200' }, { label: '每日委托', value: '3 / 4' },
    ]],
    [hsr, '/game_record/app/hkrpg/api/note', { current_stamina: 83, max_stamina: 300, current_train_score: 0, max_train_score: 500, current_reserve_stamina: 12 }, [
      { label: '开拓力', value: '83 / 300' }, { label: '每日实训', value: '0 / 500' },
    ]],
    [zzz, '/event/game_record_zzz/api/zzz/note', { energy: { progress: { current: 12, max: 240 } }, vitality: '400/400' }, [
      { label: '电量', value: '12 / 240' }, { label: '今日活跃度', value: '400 / 400' },
    ]],
  ] as const
  for (const [provider, path, response, metrics] of fixtures) {
    const result = await provider.activity!({ ...target, credential: provider.validateCredential(notes) }, context(async (input, init) => {
      const url = new URL(String(input))
      assert.equal(url.origin, 'https://api-takumi-record.mihoyo.com')
      assert.equal(url.pathname, path)
      assert.equal(url.searchParams.get('role_id'), target.roleUid)
      assert.equal(url.searchParams.get('server'), target.server)
      const headers = new Headers(init?.headers)
      assert.equal(headers.get('x-rpc-device_id'), 'existing-id-fixture')
      assert.equal(headers.get('x-rpc-device_fp'), 'existing-fp-fixture')
      assert.match(headers.get('cookie') ?? '', /stoken=v2_notes-fixture/)
      return packet(response)
    }))
    assert.deepEqual(result, metrics)
  }
})

test('米游社便笺兼容旧版日常和体力进度的嵌套字段', async () => {
  const fixtures = [
    [genshin, { current_resin: 17, max_resin: 200, resin_recovery_time: '120', daily: { progress: { finished: 0, target: 4 } } }, [
      { label: '原粹树脂', value: '17 / 200 · 约 2 分钟回满' }, { label: '每日委托', value: '0 / 4' },
    ]],
    [genshin, { daily_task: { finished_num: 2, total_num: 4 } }, [{ label: '每日委托', value: '2 / 4' }]],
    [hsr, { current_stamina: 115, max_stamina: 300, stamina_recover_time: 0, daily_task: { value: ' 0 / 500 ' } }, [
      { label: '开拓力', value: '115 / 300 · 即将回满' }, { label: '每日实训', value: '0 / 500' },
    ]],
    [hsr, { daily: { completed: 300 }, current_training_score: 400, max_training_score: 500 }, [{ label: '每日实训', value: '400 / 500' }]],
    [zzz, { energy: { progress: { value: { current_value: '0', maxValue: 240 } }, restore: 660 }, vitality: { progress: { cur: '100', maxProgress: 400 } } }, [
      { label: '电量', value: '0 / 240 · 约 11 分钟回满' }, { label: '今日活跃度', value: '100 / 400' },
    ]],
  ] as const
  for (const [provider, data, metrics] of fixtures) {
    assert.deepEqual(await provider.activity!({ ...target, credential: notes }, context(async () => packet(data))), metrics)
  }
})

test('米游社拒绝缺失的便笺授权和不安全的凭据格式', async () => {
  const never = context(async () => assert.fail('不应请求上游'))
  await assert.rejects(genshin.activity!(target, never), /便笺.*stoken/)
  const credential = `${cookie}; stoken=v2_notes-fixture; mid=device-account-fixture`
  await assert.rejects(genshin.activity!({ ...target, credential }, never), /设备/)
  await assert.rejects(genshin.sign({ ...target, roleUid: '' }, never), /角色/)
  assert.throws(() => genshin.validateCredential(`${cookie}\r\nX-Evil: request-fixture`), /凭据/)
  await assert.rejects(genshin.activity!({ ...target, credential: notes }, context(async () => packet({ unexpected: true }))),
    { status: 'unavailable', message: /未返回可读取/ })
})
