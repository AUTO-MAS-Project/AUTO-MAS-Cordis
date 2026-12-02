import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { builtinPackageName } from './builtin-sources.ts'
import type { StorageDriver } from './database.ts'
import { exactVersion, fetchPluginTarball } from './market.ts'
import { describeRelease, stageBuiltinArchive } from './plugin-releases.ts'
import { type RemoteBackend, StorageError, writeStorageFile } from './storage-config.ts'

type DriverPin = { id: string; name: string; version: string; integrity: string }
const archiveLimit = 16 * 1024 * 1024
const driverIds = new Set(['storage-mysql', 'storage-postgres', 'storage-mongodb'])

async function driverPin(id: string): Promise<DriverPin> {
  const pins: unknown = JSON.parse(await readFile(new URL('../setup-lock.json', import.meta.url), 'utf8'))
  const name = builtinPackageName(id)
  const pin = Array.isArray(pins) ? pins.find(entry => entry?.id === id) : undefined
  if (pin?.name !== name || !exactVersion(pin.version) || typeof pin.integrity !== 'string' ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(pin.integrity)) throw new StorageError('此运行时缺少可验证的数据库驱动版本')
  return pin as DriverPin
}

function archiveMatches(body: Buffer, pin: DriverPin) {
  return body.length <= archiveLimit && `sha512-${createHash('sha512').update(body).digest('base64')}` === pin.integrity
}

function archivePath(dataDir: string, pin: DriverPin) {
  const key = createHash('sha256').update(`${pin.name}@${pin.version}`).digest('hex')
  return join(dataDir, 'storage-drivers', `${key}.tgz`)
}

async function readArchive(path: string, pin: DriverPin) {
  try {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size > archiveLimit) return undefined
    const body = await readFile(path)
    return archiveMatches(body, pin) ? body : undefined
  } catch { return undefined }
}

export async function retainStorageDriverArchive(dataDir: string, id: string, version: string, body: Buffer) {
  if (!import.meta.url.endsWith('.js') || !driverIds.has(id)) return
  const pin = await driverPin(id)
  if (pin.version !== version || !archiveMatches(body, pin)) return
  const path = archivePath(dataDir, pin)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeStorageFile(path, body)
}

function checkDriver(module: { driver?: Partial<StorageDriver> }, backend: RemoteBackend): StorageDriver {
  const driver = module.driver
  if (driver?.backend !== backend || typeof driver.connect !== 'function' || typeof driver.generations !== 'function' ||
      typeof driver.lease !== 'function') throw new StorageError('此数据库驱动与当前运行时不兼容')
  return driver as StorageDriver
}

export async function loadStorageDriver(dataDir: string, backend: RemoteBackend): Promise<StorageDriver> {
  const id = `storage-${backend}`
  if (import.meta.url.endsWith('.ts')) {
    const source = new URL(`./builtin-plugins/${id}.ts`, import.meta.url)
    return checkDriver(await import(source.href), backend)
  }
  const pin = await driverPin(id)
  const vendor = fileURLToPath(new URL(`../packages/${id}/`, import.meta.url))
  const require = createRequire(import.meta.url)
  const installed = (() => {
    try { return dirname(dirname(require.resolve(pin.name))) } catch { return undefined }
  })()
  for (const root of [vendor, installed]) {
    if (!root || !await lstat(root).catch(() => undefined)) continue
    const release = describeRelease(root, id)
    if (release.version === pin.version) return checkDriver(await import(pathToFileURL(release.entry).href), backend)
  }
  const path = archivePath(dataDir, pin)
  const marketArchive = join(dataDir, 'plugins', 'market-downloads', `${createHash('sha256').update(`${pin.name}@${pin.version}`).digest('hex')}.tgz`)
  const cached = await readArchive(path, pin)
  const body = cached ?? await readArchive(marketArchive, pin) ??
    await fetchPluginTarball(pin.name, pin.version, fetch, { integrity: pin.integrity, signal: AbortSignal.timeout(15_000) })
  const { release } = await stageBuiltinArchive(dataDir, id, pin.version, body, { name: pin.name })
  const driver = checkDriver(await import(pathToFileURL(release.entry).href), backend)
  if (!cached) await retainStorageDriverArchive(dataDir, id, pin.version, body)
  return driver
}
