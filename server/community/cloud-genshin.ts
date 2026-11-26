import { setTimeout as wait } from 'node:timers/promises'

const origin = 'https://api-cloudgame.mihoyo.com/hk4e_cg_cn'
const walletPath = '/wallet/wallet/get'
const listPath = '/gamer/api/listNotifications?status=NotificationStatusUnread&type=NotificationTypePopup&is_sort=true'
const ackPath = '/gamer/api/ackNotification'

export type CloudStatus = 'success' | 'already' | 'failed' | 'verification'
export type CloudResult = { status: CloudStatus; message: string; gainSeconds?: number }
type JsonObject = Record<string, unknown>

function fields(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {}
}

export function validateComboToken(input: string): string {
  const token = input.trim()
  if (!/^[\x21-\x7e]{20,4096}$/.test(token) || !/(?:^|;)ct=[^;]+(?:;|$)/.test(token) || !/(?:^|;)si=[^;]+(?:;|$)/.test(token)) {
    throw new Error('请输入云原神客户端已签名的完整 combo token')
  }
  return token
}

async function json(response: Response): Promise<JsonObject> {
  if (!response.body) throw new Error('云原神返回空响应')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 256 * 1024) {
        await reader.cancel()
        throw new Error('云原神响应超出大小限制')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  try {
    return fields(JSON.parse(Buffer.concat(chunks, size).toString('utf8')))
  } catch {
    throw new Error('云原神返回了非 JSON 内容，请在官方客户端检查账号状态')
  }
}

class VerificationRequired extends Error {}

function reward(seconds: number) {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const remainder = seconds % 60
  return [hours && `${hours} 小时`, minutes && `${minutes} 分钟`, (remainder || !seconds) && `${remainder} 秒`].filter(Boolean).join(' ')
}

// Request methods and response fields follow the original AUTO-MAS Cloud Genshin provider.
export async function signInCloudGenshin(
  credential: string, signal: AbortSignal, request: typeof fetch = fetch,
  pause: (signal: AbortSignal) => Promise<void> = signal => wait(1000, undefined, { signal }),
): Promise<CloudResult> {
  try {
    const token = validateComboToken(credential)
    async function call(path: string, payload?: JsonObject) {
      let response: Response
      try {
        response = await request(`${origin}${path}`, {
          method: payload ? 'POST' : 'GET', redirect: 'error',
          headers: { 'x-rpc-combo_token': token, ...(payload ? { 'content-type': 'application/json' } : {}) },
          body: payload && JSON.stringify(payload), signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        })
      } catch {
        throw new Error('云原神请求失败或超时')
      }
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 403 || response.status === 429) throw new VerificationRequired('云原神拒绝该请求，请在官方客户端检查安全验证或频率限制')
        if (response.status === 401) throw new Error('云原神凭据已失效，请重新配置凭据')
        throw new Error(`云原神请求失败（HTTP ${response.status}）`)
      }
      const envelope = await json(response)
      const data = fields(envelope.data)
      if (envelope.challenge || envelope.captcha || envelope.gt || data.challenge || data.captcha || data.gt) {
        throw new VerificationRequired('云原神要求安全验证，请在官方客户端完成')
      }
      if (envelope.retcode === -100 || envelope.retcode === '-100' || envelope.retcode === 10001 || envelope.retcode === '10001') {
        throw new Error('云原神凭据已失效，请重新配置凭据')
      }
      if (![0, '0', null, undefined].includes(envelope.retcode as string | number | null | undefined) || envelope.message !== 'OK') {
        throw new Error('云原神拒绝签到请求，请在官方客户端检查账号状态')
      }
      return data
    }

    async function freeTime() {
      const value = fields((await call(walletPath)).free_time).free_time
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('云原神钱包响应格式无效')
      return value
    }

    const before = await freeTime()
    const notices = (await call(listPath)).list
    if (!Array.isArray(notices)) throw new Error('云原神签到通知响应格式无效')
    const ids = [...new Set(notices.map(notice => fields(notice).id).filter(id =>
      typeof id === 'string' && id.trim().length > 0 && id.length <= 256 || typeof id === 'number' && Number.isSafeInteger(id),
    ))]
    if (ids.length > 50) throw new Error('云原神通知数量异常，请在官方客户端检查')
    for (const id of ids) {
      await call(ackPath, { id })
      await pause(signal)
    }
    const gainSeconds = Math.max(0, await freeTime() - before)
    return gainSeconds
      ? { status: 'success', gainSeconds, message: `新增 ${reward(gainSeconds)}` }
      : { status: 'already', gainSeconds, message: '今日未新增免费时长' }
  } catch (error) {
    if (signal.aborted) throw new Error('社区签到已取消')
    if (error instanceof VerificationRequired) return { status: 'verification', message: error.message }
    return { status: 'failed', message: error instanceof Error ? error.message : '云原神签到失败' }
  }
}
