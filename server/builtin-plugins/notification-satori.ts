import { Schema } from '../schema.ts'
import { channelFeature, eventFields, httpAddress, notificationJson, notificationText, postJson } from '../notifications/channel.ts'
import { NotificationError } from '../notifications/service.ts'

const Config = Schema.object({
  endpoint: Schema.string().default('').description('Koishi Satori 服务器地址，包含配置的路径前缀'),
  token: Schema.string().role('secret').default('').description('Satori 访问令牌'),
  platform: Schema.string().default('').description('机器人所在平台'),
  userId: Schema.string().default('').description('机器人账号 ID'),
  channelId: Schema.string().default('').description('接收消息的频道 ID'),
  ...eventFields,
})

export default function createFeature() {
  return channelFeature({ id: 'notification-satori', name: 'Koishi Satori 通知', description: '通过 Satori 转发到已连接的机器人频道', config: Config,
    available: config => [config.endpoint, config.platform, config.userId, config.channelId].some(value => !value.trim())
      ? '请配置 Satori 服务地址、机器人账号和频道' : undefined,
    async send(config, message, signal) {
      const url = httpAddress(config.endpoint)
      url.pathname = `${url.pathname.replace(/\/+$/u, '').replace(/\/v1$/u, '')}/v1/message.create`
      const content = notificationText(message).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      const response = await postJson(url, { channel_id: config.channelId.trim(), content }, signal, {
        'Satori-Platform': config.platform.trim(), 'Satori-User-ID': config.userId.trim(),
        ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}),
      })
      const result = await notificationJson(response)
      if (!Array.isArray(result) || !result.length) throw new NotificationError('Satori 未返回发送回执')
      return 'sent'
    },
  })
}
