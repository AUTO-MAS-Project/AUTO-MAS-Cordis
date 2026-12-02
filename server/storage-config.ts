import { createHash, randomUUID } from 'node:crypto'
import { lstat, open, rename, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { parseDocument } from 'yaml'
import type { DatabaseBackend } from './database.ts'

export type RemoteBackend = Exclude<DatabaseBackend, 'sqlite'>
export type StorageProfile = { name: string; backend: DatabaseBackend; options: Record<string, unknown> }
export type StorageLocation = { profile: StorageProfile; identity: string; generation: string }
export type PublicStorageLocation = { backend: DatabaseBackend; profile: string; generation: string }
export type StorageSwitch = { at: string; from: PublicStorageLocation; to: PublicStorageLocation; restoreGeneration?: string }
export type StorageState = { version: 1; active?: StorageLocation; pending: Record<string, string>; lastSwitch?: StorageSwitch; confirmedRestore?: string }
export class StorageError extends Error {}

const backends = new Set<unknown>(['sqlite', 'mysql', 'postgres', 'mongodb'])
const validName = /^[a-zA-Z0-9_-]{1,64}$/u
const validIdentity = /^[a-f0-9]{64}$/u
export const validGeneration = /^(?:legacy|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/u
const validEnv = /^[a-zA-Z_][a-zA-Z0-9_]*$/u
const sqlOptions = new Set(['host', 'port', 'database', 'user', 'userEnv', 'passwordEnv', 'ssl', 'namespace'])
const mongoOptions = new Set(['uriEnv', 'database', 'namespace'])

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StorageError('存储配置格式无效')
  return value as Record<string, unknown>
}

function requiredString(value: unknown) {
  return typeof value === 'string' && value.trim() === value && value.length > 0 && !value.includes('\0')
}

export function hashStorageIdentity(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function defaultStorageProfile(): StorageProfile {
  return { name: 'sqlite', backend: 'sqlite', options: {} }
}

function parseProfile(name: string, backend: unknown, optionsValue: unknown): StorageProfile {
  if (!validName.test(name)) throw new StorageError('数据库配置名称无效')
  const options = record(optionsValue ?? {})
  if (backend === 'sqlite' && name === 'sqlite' && Object.keys(options).length === 0) return defaultStorageProfile()
  if (name === 'sqlite' || backend !== 'mysql' && backend !== 'postgres' && backend !== 'mongodb') {
    throw new StorageError('不支持的数据库类型')
  }
  const allowed = backend === 'mongodb' ? mongoOptions : sqlOptions
  if (Object.keys(options).some(key => !allowed.has(key)) || !requiredString(options.database) ||
      options.namespace !== undefined && (typeof options.namespace !== 'string' || !validName.test(options.namespace))) {
    throw new StorageError('数据库连接配置无效，密码和 MongoDB URI 请使用环境变量引用')
  }
  for (const [field, value] of Object.entries(options)) {
    if (field.endsWith('Env') && (typeof value !== 'string' || !validEnv.test(value))) {
      throw new StorageError('数据库连接的环境变量引用无效')
    }
  }
  if (backend === 'mongodb') {
    if (!options.uriEnv) throw new StorageError('MongoDB 需要配置 uriEnv')
  } else if (typeof options.host !== 'string' || !/^[a-zA-Z0-9.:[\]_-]+$/u.test(options.host) ||
      options.port !== undefined && (typeof options.port !== 'number' || !Number.isInteger(options.port) || options.port < 1 || options.port > 65535) ||
      options.ssl !== undefined && typeof options.ssl !== 'boolean' || options.user !== undefined && !requiredString(options.user) ||
      (options.user === undefined) === (options.userEnv === undefined)) {
    throw new StorageError('数据库主机、端口或用户配置无效')
  }
  return { name, backend, options }
}

async function readSmallFile(path: string) {
  let descriptor
  try {
    const file = await lstat(path)
    if (!file.isFile() || file.size > 64 * 1024) throw new StorageError('存储配置或状态文件无效')
    descriptor = await open(path, 'r')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  try {
    const buffer = Buffer.alloc(64 * 1024 + 1)
    const { bytesRead } = await descriptor.read(buffer, 0, buffer.length, 0)
    if (bytesRead === buffer.length) throw new StorageError('存储配置或状态文件过大')
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await descriptor.close()
  }
}

export async function readStorageConfig(dataDir: string) {
  const source = await readSmallFile(resolve(dataDir, 'storage.yml'))
  if (source === undefined) return { profile: defaultStorageProfile(), confirmation: undefined, restoreGeneration: undefined }
  try {
    const document = parseDocument(source, { uniqueKeys: true, strict: true })
    if (document.errors.length || document.warnings.length) throw new StorageError('storage.yml 的 YAML 格式无效')
    const config = record(document.toJS({ maxAliasCount: 0 }) ?? {})
    const { target = 'sqlite', profiles = {}, confirmOverwrite, restoreGeneration } = config
    if (Object.keys(config).some(key => key !== 'target' && key !== 'profiles' && key !== 'confirmOverwrite' && key !== 'restoreGeneration') ||
        typeof target !== 'string' || !validName.test(target) ||
        confirmOverwrite !== undefined && (typeof confirmOverwrite !== 'string' || !validIdentity.test(confirmOverwrite)) ||
        restoreGeneration !== undefined && (typeof restoreGeneration !== 'string' || !validGeneration.test(restoreGeneration))) {
      throw new StorageError('storage.yml 的目标配置或确认值无效')
    }
    const entries = new Map<string, StorageProfile>([['sqlite', defaultStorageProfile()]])
    for (const [name, value] of Object.entries(record(profiles))) {
      const profile = record(value)
      if (Object.keys(profile).some(key => key !== 'backend' && key !== 'options')) throw new StorageError('数据库配置包含未知字段')
      entries.set(name, parseProfile(name, profile.backend, profile.options))
    }
    const profile = entries.get(target)
    if (!profile) throw new StorageError('storage.yml 指定的目标数据库配置不存在')
    return { profile, confirmation: confirmOverwrite, restoreGeneration }
  } catch (error) {
    if (error instanceof StorageError) throw error
    throw new StorageError('无法读取 storage.yml')
  }
}

export function prepareStorageProfile(dataDir: string, profile: StorageProfile, env: NodeJS.ProcessEnv) {
  if (profile.backend === 'sqlite') {
    const path = resolve(dataDir, 'mas.db')
    return { profile, options: { path }, identity: hashStorageIdentity(['sqlite', 'mas.db']) }
  }
  const args = { ...profile.options }
  for (const [key, value] of Object.entries(profile.options)) {
    if (!key.endsWith('Env')) continue
    const resolved = env[String(value)]
    if (!resolved) throw new StorageError('数据库连接所需的环境变量未设置')
    args[key.slice(0, -3)] = resolved
    delete args[key]
  }
  const base = [profile.backend, args.database, args.namespace ?? 'default']
  if (profile.backend === 'mongodb') {
    const uri = String(args.uri)
    const match = /^(mongodb(?:\+srv)?):\/\/([^/?#]+)(?:[/?#]|$)/iu.exec(uri)
    if (!match) throw new StorageError('MongoDB 连接 URI 无效')
    const hosts = match[2].slice(match[2].lastIndexOf('@') + 1).toLowerCase().split(',')
    if (hosts.some(host => !/^[a-z0-9.:[\]_-]+$/u.test(host))) throw new StorageError('MongoDB 连接主机无效')
    const protocol = match[1].toLowerCase()
    const canonicalHosts = hosts.map(host => protocol === 'mongodb' && !/(?:\]|[^:]):\d+$/u.test(host) ? `${host}:27017` : host).sort()
    const params = new URLSearchParams(uri.split('?')[1])
    const replicaSet = [...params].find(([key]) => key.toLowerCase() === 'replicaset')?.[1] ?? ''
    return { profile, options: args, identity: hashStorageIdentity([...base, protocol, canonicalHosts, replicaSet]) }
  }
  return { profile, options: args, identity: hashStorageIdentity([
    ...base, String(args.host).toLowerCase(), args.port ?? (profile.backend === 'mysql' ? 3306 : 5432),
  ]) }
}

function publicLocation(value: unknown): PublicStorageLocation {
  const { backend, profile, generation } = record(value)
  if (!backends.has(backend) || typeof profile !== 'string' || !validName.test(profile) ||
      typeof generation !== 'string' || !validGeneration.test(generation)) throw new Error()
  return { backend: backend as DatabaseBackend, profile, generation }
}

export async function readStorageState(path: string): Promise<StorageState> {
  try {
    const source = await readSmallFile(path)
    const state: StorageState = { version: 1, pending: {} }
    if (source === undefined) return state
    const input = record(JSON.parse(source))
    if (input.version !== 1) throw new Error()
    if (input.active !== undefined) {
      const active = record(input.active)
      const profile = record(active.profile)
      if (typeof profile.name !== 'string' || typeof active.identity !== 'string' || !validIdentity.test(active.identity) ||
          typeof active.generation !== 'string' || !validGeneration.test(active.generation)) throw new Error()
      state.active = { profile: parseProfile(profile.name, profile.backend, profile.options),
        identity: active.identity, generation: active.generation }
    }
    for (const [identity, generation] of Object.entries(record(input.pending))) {
      if (!validIdentity.test(identity) || typeof generation !== 'string' || generation === 'legacy' ||
          !validGeneration.test(generation) || generation === state.active?.generation) throw new Error()
      state.pending[identity] = generation
    }
    if (input.lastSwitch !== undefined) {
      const { at, from, to, restoreGeneration } = record(input.lastSwitch)
      if (typeof at !== 'string' || !Number.isFinite(Date.parse(at)) ||
          restoreGeneration !== undefined && (typeof restoreGeneration !== 'string' || !validGeneration.test(restoreGeneration))) throw new Error()
      state.lastSwitch = { at, from: publicLocation(from), to: publicLocation(to), restoreGeneration }
    }
    if (input.confirmedRestore !== undefined) {
      if (!state.lastSwitch?.restoreGeneration || typeof input.confirmedRestore !== 'string' || !validIdentity.test(input.confirmedRestore)) throw new Error()
      state.confirmedRestore = input.confirmedRestore
    }
    return state
  } catch {
    throw new StorageError('数据库状态文件无法读取，请恢复有效的 storage-state.json')
  }
}

async function replaceStorageFile(temporary: string, path: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(temporary, path)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (process.platform !== 'win32' || attempt === 5 || code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw error
      await setTimeout(25 * 2 ** attempt)
    }
  }
}

export async function writeStorageFile(path: string, content: string | Buffer) {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    const descriptor = await open(temporary, 'wx', 0o600)
    try {
      await descriptor.writeFile(content)
      await descriptor.sync()
    } finally {
      await descriptor.close()
    }
    await replaceStorageFile(temporary, path)
    const folder = await open(dirname(path), 'r').catch(() => undefined)
    if (folder) {
      await folder.sync().catch(() => {})
      await folder.close().catch(() => {})
    }
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}
