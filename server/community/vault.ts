import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type EncryptedCredential = { version: 1; nonce: string; cipher: string; tag: string }

export class CredentialVault {
  private readonly path: string
  private readonly namespace: string
  private pending?: Promise<Buffer>

  constructor(dataDir: string, scope: 'community' | 'plugin' = 'community') {
    this.path = join(dataDir, scope === 'community' ? '.community-key' : '.plugin-config-key')
    this.namespace = scope === 'community' ? 'Cordis MAS community sign-in v1:cloud-genshin' : 'AUTO-MASC plugin configuration v1'
  }

  private async load(create: boolean): Promise<Buffer> {
    try {
      const info = await lstat(this.path)
      if (!info.isFile() || info.size !== 32 || (process.platform !== 'win32' && (info.mode & 0o077) !== 0)) {
        throw new Error('本机加密密钥文件无效或权限过宽')
      }
      return await readFile(this.path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      if (!create) throw new Error('找不到本机加密密钥，请重新配置')
      const key = randomBytes(32)
      try {
        await writeFile(this.path, key, { flag: 'wx', mode: 0o600 })
      } catch (writeError) {
        if ((writeError as NodeJS.ErrnoException).code !== 'EEXIST') throw writeError
        return this.load(false)
      }
      return key
    }
  }

  private key(create: boolean) {
    this.pending ??= this.load(create).catch(error => { this.pending = undefined; throw error })
    return this.pending
  }

  private context(id: string) {
    return Buffer.from(`${this.namespace}:${id}`)
  }

  async seal(id: string, secret: string): Promise<EncryptedCredential> {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', await this.key(true), nonce)
    cipher.setAAD(this.context(id))
    const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
    return { version: 1, nonce: nonce.toString('base64'), cipher: data.toString('base64'), tag: cipher.getAuthTag().toString('base64') }
  }

  async reveal(id: string, secret: EncryptedCredential): Promise<string> {
    const key = await this.key(false)
    try {
      if (secret.version !== 1) throw new Error('Unrecognized credential')
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(secret.nonce, 'base64'), { authTagLength: 16 })
      decipher.setAAD(this.context(id))
      decipher.setAuthTag(Buffer.from(secret.tag, 'base64'))
      return Buffer.concat([decipher.update(Buffer.from(secret.cipher, 'base64')), decipher.final()]).toString('utf8')
    } catch {
      throw new Error('无法解密本机配置，请重新配置')
    }
  }
}
