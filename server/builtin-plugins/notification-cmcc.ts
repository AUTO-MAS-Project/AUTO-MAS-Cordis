import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { Schema } from '../schema.ts'
import { channelFeature, eventFields, jsonObject, notificationText } from '../notifications/channel.ts'
import { NotificationError } from '../notifications/service.ts'

const Config = Schema.object({ apiKey: Schema.string().role('secret').default('').description('中国移动新消息 Channel API Key'), ...eventFields })
const endpoint = 'wss://5gvas01.cmicmaap.com/gtw-ai/openclaw/ws/msg'

export async function submitCmcc(apiKey: string, text: string, signal: AbortSignal) {
  const key = apiKey.trim()
  if (!/^(ak|app)_[\w-]{1,512}$/u.test(key)) throw new NotificationError('中国移动新消息 API Key 格式无效')
  const characters = Array.from(text)
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  lifetime.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const client = new WebSocket(endpoint, { headers: { 'X-API-Key': key }, handshakeTimeout: 10_000, maxPayload: 64 * 1024 })
    let settled = false
    let authorized = false
    const abort = () => finish(new NotificationError('中国移动新消息连接超时或已关闭'))
    const send = (frame: Record<string, unknown>) => new Promise<void>((accept, rejectSend) => {
      client.send(JSON.stringify(frame), error => error ? rejectSend(error) : accept())
    })
    function finish(error?: NotificationError) {
      if (settled) return
      settled = true
      lifetime.removeEventListener('abort', abort)
      if (client.readyState === WebSocket.OPEN) client.close()
      else if (client.readyState === WebSocket.CONNECTING) client.terminate()
      if (error) reject(error)
      else resolve()
    }
    lifetime.addEventListener('abort', abort, { once: true })
    client.on('error', () => finish(new NotificationError('无法连接中国移动新消息服务')))
    client.once('close', () => finish(new NotificationError('中国移动新消息服务提前断开')))
    client.once('open', () => { void send({ type: 'auth', apiKey: key, version: '2.0' }).catch(abort) })
    client.on('message', raw => {
      if (settled) return
      let message: Record<string, unknown>
      try { message = jsonObject(JSON.parse(raw.toString())) }
      catch { finish(new NotificationError('中国移动新消息服务返回无效响应')); return }
      if (message.type === 'auth_failed' || message.type === 'error') {
        finish(new NotificationError('中国移动新消息服务拒绝认证或消息')); return
      }
      if (message.type !== 'auth_ok' || authorized) return
      authorized = true
      void (async () => {
        for (let offset = 0; offset < characters.length; offset += 2000) {
          lifetime.throwIfAborted()
          await send({ type: 'send', apiKey: key, to: key, content: characters.slice(offset, offset + 2000).join(''),
            messageId: `automas_${randomUUID().replaceAll('-', '')}` })
        }
        finish()
      })().catch(abort)
    })
  })
}

export default function createFeature() {
  return channelFeature({ id: 'notification-cmcc', name: '中国移动新消息通知', description: '通过中国移动新消息渠道提交通知', config: Config,
    available: config => config.apiKey.trim() ? undefined : '请配置中国移动新消息 API Key', async send(config, message, signal) {
      await submitCmcc(config.apiKey, notificationText(message), signal)
      return 'submitted'
    },
  })
}
