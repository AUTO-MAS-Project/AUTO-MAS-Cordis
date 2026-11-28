import { Schema } from '../schema.ts'
import { channelFeature, eventFields, jsonObject, notificationJson, postJson } from '../notifications/channel.ts'
import { NotificationError } from '../notifications/service.ts'

const Config = Schema.object({
  sendKey: Schema.string().role('secret').default('').description('Server 酱 SendKey'),
  ...eventFields,
})

export default function createFeature() {
  return channelFeature({ id: 'notification-serverchan', name: 'Server 酱通知', description: '支持 Server 酱 Turbo 与 Server 酱³', config: Config,
    available: config => config.sendKey.trim() ? undefined : '请配置 SendKey',
    async send(config, message, signal) {
      const key = config.sendKey.trim()
      if (!/^[A-Za-z0-9_-]{1,256}$/u.test(key)) throw new NotificationError('SendKey 格式无效')
      const id = /^sctp(\d+)t/u.exec(key)?.[1]
      if (!id && key.startsWith('sctp')) throw new NotificationError('Server 酱³ SendKey 格式无效')
      const address = id ? `https://${id}.push.ft07.com/send/${key}.send` : `https://sctapi.ftqq.com/${key}.send`
      const response = await postJson(address, { title: message.title, desp: message.text }, signal)
      if (jsonObject(await notificationJson(response)).code !== 0) throw new NotificationError('Server 酱拒绝了此通知，请检查 SendKey 和配额')
      return 'submitted'
    },
  })
}
