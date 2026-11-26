import { createHash, randomBytes, randomInt } from 'node:crypto'
import {
  ProviderError, providerObject, readProviderJson,
  type CommunityMetric, type CommunityProvider, type CommunitySignResult, type CommunityTarget, type ProviderContext,
} from './provider.ts'

const signBase = 'https://api-takumi.mihoyo.com/event/luna'
const zzzSignBase = 'https://act-nap-api.mihoyo.com/event/luna/zzz'
const recordHost = 'https://api-takumi-record.mihoyo.com'
// Public request-format constants from the legacy MAS CN web and record clients.
const signSalt = 't0qEgfub6cvueAPgR5m9aQWWVciEer7v'
const noteSalt = 'xV8v4Qu54lUKrEYFZkJhB8cuOh9Asafs'
const verificationCodes = new Set([1034, 5003, 10035, 10041])
const uidKeys = ['stuid', 'stuid_v2', 'ltuid', 'account_id', 'login_uid', 'ltuid_v2', 'account_id_v2']
const legacyUidKeys = ['stuid', 'ltuid', 'account_id', 'login_uid']
const cookieAliases = {
  cookie_token_v2: 'cookie_token', stoken_v2: 'stoken', mid_v2: 'mid', ltmid_v2: 'mid', account_mid_v2: 'mid',
}
const authNames = new Set([...uidKeys, ...Object.keys(cookieAliases), ...Object.values(cookieAliases), 'ltoken', 'ltoken_v2'])

type Game = {
  id: string
  title: string
  actId: string
  signgame?: string
  base?: string
  note?: { path: string; headers: Record<string, string>; parse: (data: Record<string, unknown>) => CommunityMetric[] }
}

function session(input: string) {
  const text = input.trim()
  if (!text || text.length > 8192) throw new ProviderError('请输入有效的米游社凭据')
  const metadata = text.startsWith('{') ? sessionObject(text) : { cookie: text }
  if (typeof metadata.cookie !== 'string' || /[^\x20-\x7e]/.test(metadata.cookie)) {
    throw new ProviderError('米游社凭据的 Cookie 格式无效')
  }
  const cookies = new Map<string, string>()
  for (const field of metadata.cookie.split(';')) {
    const separator = field.indexOf('=')
    if (separator < 1) continue
    const key = field.slice(0, separator).trim()
    const value = field.slice(separator + 1).trim()
    if (authNames.has(key) && /^[^\s;,"]+$/.test(value)) cookies.set(key, value)
  }
  const uid = uidKeys.map(key => cookies.get(key)).find(value => value && /^\d+$/.test(value))
  if (!uid) throw new ProviderError('米游社 Cookie 缺少登录账号 UID')
  for (const key of legacyUidKeys) {
    if (!cookies.has(key)) cookies.set(key, uid)
  }
  for (const [source, destination] of Object.entries(cookieAliases)) {
    const value = cookies.get(source)
    if (value && !cookies.has(destination)) cookies.set(destination, value)
  }
  const signReady = cookies.has('cookie_token')
  const noteReady = (cookies.has('stoken_v2') || cookies.get('stoken')?.startsWith('v2_') === true) && cookies.has('mid')
  if (!signReady && !noteReady) throw new ProviderError('米游社 Cookie 缺少 cookie_token 或便笺所需的 v2 stoken 与 mid')
  const cookie = [...cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ')
  const secretValues = [...cookies].filter(([key]) => !uidKeys.includes(key)).map(([, value]) => value)
  return { cookie, signReady, noteReady, secretValues, deviceId: deviceValue(metadata.deviceId), deviceFp: deviceValue(metadata.deviceFp) }
}

function sessionObject(text: string) {
  try { return providerObject(JSON.parse(text)) } catch { throw new ProviderError('米游社凭据 JSON 格式无效') }
}

function deviceValue(value: unknown) {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new ProviderError('米游社凭据的设备标识格式无效')
  return value
}

function validateCredential(input: string) {
  const { cookie, deviceId, deviceFp } = session(input)
  return deviceId || deviceFp ? JSON.stringify({ cookie, deviceId, deviceFp }) : cookie
}

function role(target: CommunityTarget) {
  const { roleUid, server } = target
  if (!roleUid || !server || !/^[A-Za-z0-9_-]{1,80}$/.test(roleUid) || !/^[A-Za-z0-9_-]{1,80}$/.test(server)) {
    throw new ProviderError('请输入米游社绑定的国服角色 UID 和区服代码')
  }
  return { roleUid, server }
}

function signature(context: ProviderContext, salt: string, nonce: string, body = '', query = '') {
  const time = Math.floor(context.now.getTime() / 1000)
  const digest = createHash('md5').update(`salt=${salt}&t=${time}&r=${nonce}&b=${body}&q=${query}`).digest('hex')
  return `${time},${nonce},${digest}`
}

function optionalDeviceHeaders(headers: Headers, credentials: ReturnType<typeof session>) {
  if (credentials.deviceId) headers.set('x-rpc-device_id', credentials.deviceId)
  if (credentials.deviceFp) headers.set('x-rpc-device_fp', credentials.deviceFp)
}

function businessState(payload: Record<string, unknown>) {
  const { retcode, data } = payload
  const code = typeof retcode === 'string' && /^-?\d+$/.test(retcode) ? Number(retcode) : retcode
  const details = providerObject(data)
  if ((typeof code === 'number' && verificationCodes.has(code)) || payload.challenge || details.challenge || details.gt || details.is_risk === true) return 'verification'
  if (code === -100 || code === 10001) return 'expired'
  if (code === -5003) return 'already'
  return code === 0 ? 'success' : 'failed'
}

function awardMessage(data: unknown, credentials: ReturnType<typeof session>) {
  const award = providerObject(providerObject(data).award)
  const name = typeof award.name === 'string' ? award.name.trim() : ''
  const count = numberValue(award.cnt)
  if (name && /^[\p{L}\p{N} ·（）()_-]{1,40}$/u.test(name) && count !== undefined && !credentials.secretValues.some(value => name.includes(value))) {
    return `签到成功，${name} × ${count}`
  }
  return '签到成功'
}

async function sign(game: Game, target: CommunityTarget, context: ProviderContext): Promise<CommunitySignResult> {
  const credentials = session(target.credential)
  if (!credentials.signReady) return { status: 'failed', message: '米游社签到需要有效的 cookie_token' }
  const { roleUid: uid, server: region } = role(target)
  const base = game.base ?? signBase
  const params = new URLSearchParams({ lang: 'zh-cn', act_id: game.actId, region, uid })
  const headers = new Headers({
    accept: 'application/json', cookie: credentials.cookie, origin: 'https://act.mihoyo.com', referer: 'https://act.mihoyo.com/',
    'x-rpc-client_type': '5', 'x-rpc-app_version': '2.99.1',
  })
  optionalDeviceHeaders(headers, credentials)
  if (game.signgame) headers.set('x-rpc-signgame', game.signgame)
  headers.set('DS', signature(context, signSalt, randomBytes(3).toString('hex'), '', params.toString()))
  const info = await readProviderJson(context, `${base}/info?${params}`, { method: 'GET', headers })
  const state = businessState(info)
  if (state === 'already' || state === 'success' && providerObject(info.data).is_sign === true) {
    return { status: 'already', message: '今日已签到' }
  }
  if (state !== 'success') return signFailure(state, '获取米游社签到状态失败')

  const body = JSON.stringify({ act_id: game.actId, region, uid })
  const postHeaders = new Headers(headers)
  postHeaders.set('content-type', 'application/json;charset=utf-8')
  postHeaders.set('DS', signature(context, signSalt, randomBytes(3).toString('hex'), body))
  const response = await readProviderJson(context, `${base}/sign`, { method: 'POST', headers: postHeaders, body })
  const outcome = businessState(response)
  if (outcome === 'success') return { status: 'success', message: awardMessage(response.data, credentials) }
  if (outcome === 'already') return { status: 'already', message: '今日已签到' }
  return signFailure(outcome, '米游社未确认签到成功')
}

function signFailure(state: ReturnType<typeof businessState>, message: string): CommunitySignResult {
  if (state === 'verification') return { status: 'verification', message: '米游社要求验证，请在官方客户端完成后重试' }
  return { status: 'failed', message: state === 'expired' ? '米游社凭据已失效，请重新配置' : message }
}

async function activity(note: NonNullable<Game['note']>, target: CommunityTarget, context: ProviderContext): Promise<CommunityMetric[]> {
  const credentials = session(target.credential)
  if (!credentials.noteReady) throw new ProviderError('米游社便笺需要 v2 stoken 和 mid，请检查官方会话凭据', 'unavailable')
  if (!credentials.deviceId || !credentials.deviceFp) throw new ProviderError('米游社便笺需要已授权设备的 ID 和指纹', 'unavailable')
  const { roleUid, server } = role(target)
  const query = new URLSearchParams({ role_id: roleUid, server }).toString()
  const headers = new Headers({
    accept: 'application/json', cookie: credentials.cookie, ...note.headers,
    DS: signature(context, noteSalt, String(randomInt(100000, 200000)), '', query),
  })
  optionalDeviceHeaders(headers, credentials)
  const response = await readProviderJson(context, `${recordHost}${note.path}?${query}`, { method: 'GET', headers })
  const state = businessState(response)
  if (state === 'verification') throw new ProviderError('米游社要求验证，请在官方客户端完成后重试', 'verification')
  if (state !== 'success') throw new ProviderError('米游社便笺不可用，请检查授权与角色区服', 'unavailable')
  const metrics = note.parse(providerObject(response.data))
  if (!metrics.length) throw new ProviderError('米游社未返回可读取的便笺数据', 'unavailable')
  return metrics
}

function numberValue(value: unknown) {
  const number = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0 ? number : undefined
}

function metric(label: string, current: unknown, max: unknown, recovery?: unknown): CommunityMetric | undefined {
  const value = numberValue(current)
  const limit = numberValue(max)
  if (value === undefined || limit === undefined || limit === 0) return
  const seconds = numberValue(recovery)
  const display = `${value} / ${limit}`
  if (value >= limit || seconds === undefined) return { label, value: display }
  return { label, value: `${display} · ${seconds === 0 ? '即将回满' : `约 ${Math.ceil(seconds / 60)} 分钟回满`}` }
}

const progressCurrent = ['current', 'cur', 'completed', 'finished', 'finish', 'done', 'currentValue', 'current_value']
const progressLimit = ['total', 'target', 'max', 'maxProgress', 'totalCount', 'maxValue', 'max_value']

function firstCount(data: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = numberValue(data[key])
    if (value !== undefined) return value
  }
}

function nestedMetric(label: string, raw: unknown, recovery?: unknown, depth = 0): CommunityMetric | undefined {
  if (typeof raw === 'string') {
    const parts = raw.split('/')
    if (parts.length === 2) return metric(label, parts[0], parts[1], recovery)
    return
  }
  if (!raw || typeof raw !== 'object' || depth > 8) return
  const data = providerObject(raw)
  return metric(label, firstCount(data, progressCurrent), firstCount(data, progressLimit), recovery)
    ?? nestedMetric(label, data.progress, recovery, depth + 1)
    ?? nestedMetric(label, data.value, recovery, depth + 1)
}

function genshinDaily(fields: unknown) {
  const label = '每日委托'
  const data = providerObject(fields)
  return nestedMetric(label, fields)
    ?? metric(label, firstCount(data, ['finished_num', 'finished_task_num']), firstCount(data, ['total_num', 'total_task_num']))
}

function collect(...values: Array<CommunityMetric | undefined>) {
  return values.filter(value => value !== undefined)
}

function noteHeaders(version: string, page: string) {
  return {
    origin: 'https://webstatic.mihoyo.com', referer: 'https://webstatic.mihoyo.com/', 'x-rpc-client_type': '5',
    'x-rpc-app_version': '2.99.1', 'x-rpc-tool_version': version, 'x-rpc-page': page,
  }
}

const games: Game[] = [
  { id: 'genshin', title: '原神', actId: 'e202311201442471', signgame: 'hk4e', note: {
    path: '/game_record/app/genshin/api/dailyNote', headers: noteHeaders('v4.2.2-ys', 'v4.2.2-ys_#/ys/daily'), parse: data => collect(
      metric('原粹树脂', data.current_resin, data.max_resin, data.resin_recovery_time),
      genshinDaily(data.daily) ?? genshinDaily(data.daily_task) ?? metric('每日委托', data.finished_task_num, data.total_task_num),
      metric('洞天宝钱', data.current_home_coin, data.max_home_coin, data.home_coin_recovery_time),
    ),
  } },
  { id: 'hsr', title: '星穹铁道', actId: 'e202304121516551', note: {
    path: '/game_record/app/hkrpg/api/note', headers: noteHeaders('v4.51.1', 'v4.51.1_#/rpg'), parse: data => collect(
      metric('开拓力', data.current_stamina, data.max_stamina, data.stamina_recover_time),
      nestedMetric('每日实训', data.daily) ?? nestedMetric('每日实训', data.daily_task)
        ?? metric('每日实训', data.current_train_score ?? data.current_training_score, data.max_train_score ?? data.max_training_score),
      metric('储备开拓力', data.current_reserve_stamina, data.max_reserve_stamina),
    ),
  } },
  { id: 'zzz', title: '绝区零', actId: 'e202406242138391', signgame: 'zzz', base: zzzSignBase, note: {
    path: '/event/game_record_zzz/api/zzz/note',
    headers: { origin: 'https://act.mihoyo.com', referer: 'https://act.mihoyo.com/', 'x-rpc-client_type': '2',
      'x-rpc-app_version': '2.73.1', 'x-rpc-channel': 'mihoyo', 'x-rpc-csm_source': 'myself' },
    parse: data => {
      const energy = providerObject(data.energy)
      const weekly = providerObject(data.weekly_task)
      return collect(nestedMetric('电量', energy.progress, energy.restore), nestedMetric('今日活跃度', data.vitality),
        metric('丽都周纪积分', weekly.cur_point, weekly.max_point))
    },
  } },
  { id: 'bh2', title: '崩坏学园2', actId: 'e202203291431091' },
  { id: 'bh3', title: '崩坏3', actId: 'e202306201626331' },
  { id: 'tot', title: '未定事件簿', actId: 'e202202251749321' },
]

export const miyousheProviders: CommunityProvider[] = games.map(game => {
  const note = game.note
  return {
    id: `miyoushe-${game.id}`, title: game.title, platform: '米游社', roleRequired: true, serverRequired: true,
    credentialHint: note
      ? '填写已登录的米游社 Cookie。签到需要 UID 与 cookie_token；便笺填写含 cookie、deviceId、deviceFp 的 JSON，Cookie 内需 v2 stoken 和 mid。'
      : '填写已登录的米游社 Cookie，需包含登录账号 UID 与 cookie_token。',
    validateCredential, sign: (target, context) => sign(game, target, context),
    activity: note ? (target, context) => activity(note, target, context) : undefined,
  }
})
