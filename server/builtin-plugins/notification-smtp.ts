import nodemailer from 'nodemailer'
import { Schema } from '../schema.ts'
import { channelFeature, eventFields } from '../notifications/channel.ts'
import { NotificationError } from '../notifications/service.ts'

const Config = Schema.object({
  host: Schema.string().default('').description('SMTP 服务器'),
  port: Schema.natural().min(1).max(65535).default(465).description('SMTP 端口'),
  security: Schema.union(['tls', 'starttls']).default('tls').description('传输加密方式'),
  username: Schema.string().default('').description('SMTP 用户名'),
  password: Schema.string().role('secret').default('').description('SMTP 密码或授权码'),
  from: Schema.string().default('').description('发件人邮箱'),
  to: Schema.array(Schema.string()).default([]).description('收件人邮箱'),
  ...eventFields,
})

function configError(config: ReturnType<typeof Config>) {
  if (!config.host.trim() || !config.from.trim() || !config.to.some(address => address.trim())) return '请配置 SMTP 服务器、发件人和收件人'
  if (Boolean(config.username.trim()) !== Boolean(config.password)) return '请同时填写 SMTP 用户名与授权码'
}

export default function createFeature() {
  return channelFeature({ id: 'notification-smtp', name: 'SMTP 邮件通知', description: '通过 SMTP 服务器发送电子邮件', config: Config,
    available: configError, async send(config, message, signal) {
      const host = config.host.trim()
      const transport = nodemailer.createTransport({
        host, port: config.port, secure: config.security === 'tls', requireTLS: config.security === 'starttls',
        auth: config.username ? { user: config.username.trim(), pass: config.password } : undefined,
        connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
        disableFileAccess: true, disableUrlAccess: true,
      })
      signal.throwIfAborted()
      const stop = () => transport.close()
      signal.addEventListener('abort', stop, { once: true })
      try {
        const result = await transport.sendMail({ from: config.from.trim(), to: config.to.map(addr => addr.trim()).filter(Boolean),
          subject: message.title.replace(/[\r\n]+/gu, ' '), text: message.text })
        if (!result.accepted.length) throw new NotificationError('SMTP 服务器未接受收件人')
        if (result.rejected.length) throw new NotificationError('SMTP 服务器拒绝了部分收件人')
        return 'submitted'
      } finally {
        signal.removeEventListener('abort', stop)
        transport.close()
      }
    },
  })
}
