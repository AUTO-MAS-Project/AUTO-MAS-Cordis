import { createHash, timingSafeEqual } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { Parser } from 'tar'
import { pluginPackagePrefix } from './builtin-sources.ts'
import type { Feature } from './features.ts'
import type { UiRegistry } from './ui.ts'

export const publicNpmRegistry = 'https://registry.npmjs.org/'
const searchTerm = pluginPackagePrefix.slice(0, -1)
const legacyKeyword = 'cordis-mas-plugin'
const searchLimit = 30
const manifestConcurrency = 6
const descriptionLimit = 350
const compressedLimit = 16 * 1024 * 1024
const expandedLimit = 64 * 1024 * 1024
const inflate = promisify(gunzip)
const packageName = /^(?:@[a-z0-9][a-z0-9_.-]*\/)?[a-z0-9][a-z0-9_.-]*$/
const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const reservedPath = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\.|$)/i

const statusLabels = new Map([
  ['stable', '正式版'], ['beta', '测试版'], ['testing-welcome', '欢迎测试'],
  ['developing', '开发中'], ['discouraged', '不推荐'],
])
const categoryLabels = new Map([
  ['adapter', '专项适配'], ['theme', '主题'], ['notification', '通知'],
  ['game-management', '游戏管理'], ['information', '信息拓展'], ['core', '基础功能'], ['utility', '实用工具'],
])

type JsonRecord = Record<string, unknown>
type Archive = Map<string, Buffer | undefined>
type Register = (name: string, source: string) => Promise<unknown>
type SearchCandidate = { name: string; version: string; description: string; publisher: string; updated: string }
type MarketItem = SearchCandidate & { status?: string; category?: string }

function object(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {}
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 214 && packageName.test(value)
}

export function exactVersion(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 128) return false
  const match = versionPattern.exec(value)
  return Boolean(match && !match[1]?.split('.').some(part => /^0\d+$/.test(part)))
}

export function validTarballIntegrity(value: unknown): value is string {
  return typeof value === 'string' && /^sha512-[a-zA-Z0-9+/]{86}==$/.test(value)
}

export function normalizeNpmRegistry(value: string): string {
  const url = value.length <= 2048 ? URL.parse(value) : null
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('请输入不带凭据、查询参数和片段的 HTTPS npm 注册表')
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url.href
}

function discoverableName(value: unknown): value is string {
  if (!validName(value)) return false
  const basename = value.slice(value.lastIndexOf('/') + 1)
  return basename.startsWith(pluginPackagePrefix) && basename.length > pluginPackagePrefix.length
}

function validMarketPackage(manifest: JsonRecord) {
  // Packages published with the old keyword remain addressable for exact installs and updates.
  return discoverableName(manifest.name) || (Array.isArray(manifest.keywords) && manifest.keywords.includes(legacyKeyword))
}

async function requestBytes(url: URL, maxBytes: number, request: typeof fetch, cancel?: AbortSignal): Promise<Buffer> {
  const timeout = AbortSignal.timeout(15000)
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout
  const response = await request(url, { redirect: 'error', signal })
  if (!response.ok || !response.body) throw new Error(`npm 注册表请求失败（HTTP ${response.status}）`)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        throw new Error('npm 响应超出允许的大小')
      }
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, size)
}

async function requestJson(url: URL, limit: number, request: typeof fetch, signal?: AbortSignal): Promise<JsonRecord> {
  const data = await requestBytes(url, limit, request, signal)
  try {
    return object(JSON.parse(data.toString('utf8')))
  } catch {
    throw new Error('npm 注册表返回了无效的 JSON')
  }
}

async function npmVersionManifest(registry: string | URL, name: string, version: string, request: typeof fetch, signal?: AbortSignal) {
  const url = new URL(`${encodeURIComponent(name)}/${encodeURIComponent(version)}`, registry)
  const metadata = await requestJson(url, 1024 * 1024, request, signal)
  if (metadata.name !== name || metadata.version !== version) throw new Error('npm 注册表返回的包名或版本不符')
  return metadata
}

async function marketSearchPage(text: string, request: typeof fetch, signal: AbortSignal, from = 0) {
  const endpoint = new URL('/-/v1/search', publicNpmRegistry)
  endpoint.searchParams.set('text', text)
  endpoint.searchParams.set('size', String(searchLimit))
  if (from) endpoint.searchParams.set('from', String(from))
  const found = await requestJson(endpoint, 1024 * 1024, request, signal)
  if (!Array.isArray(found.objects)) throw new Error('npm 注册表没有返回有效的搜索结果')
  const candidates = found.objects.slice(0, searchLimit).flatMap(item => {
    const pkg = object(object(item).package)
    if (!discoverableName(pkg.name) || !exactVersion(pkg.version)) return []
    const publisher = object(pkg.publisher).username
    return [{
      name: pkg.name, version: pkg.version,
      description: typeof pkg.description === 'string' ? pkg.description.slice(0, descriptionLimit) : '',
      publisher: typeof publisher === 'string' ? publisher : '',
      updated: typeof pkg.date === 'string' ? pkg.date.slice(0, 10) : '',
    }]
  })
  return { candidates, hasMore: typeof found.total === 'number' && found.total > from + searchLimit }
}

function descriptionText(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, descriptionLimit) : undefined
}

export function describeMarketPackage(manifest: JsonRecord, fallback?: string) {
  const metadata = object(manifest.mas)
  const descriptions = object(metadata.description)
  const description = ['zh-CN', 'zh', 'cn', 'en'].map(locale => descriptionText(descriptions[locale])).find(Boolean)
    ?? descriptionText(manifest.description) ?? Object.values(descriptions).map(descriptionText).find(Boolean)
    ?? descriptionText(fallback) ?? ''
  return { description,
    ...(typeof metadata.category === 'string' && { category: categoryLabels.get(metadata.category) ?? '其他' }),
    ...(typeof metadata.status === 'string' && { status: statusLabels.get(metadata.status) ?? '其他' }) }
}

async function readMarketItem(candidate: SearchCandidate, request: typeof fetch, signal: AbortSignal): Promise<MarketItem | undefined> {
  const manifest = await npmVersionManifest(publicNpmRegistry, candidate.name, candidate.version, request, signal)
  if (object(manifest.mas).hidden === true) return undefined
  return { ...candidate, ...describeMarketPackage(manifest, candidate.description) }
}

export async function searchMarket(search = '', request: typeof fetch = fetch): Promise<MarketItem[]> {
  const term = search.trim().slice(0, 120)
  const query = (prefix: string) => term ? `${prefix} ${term}` : prefix
  const signal = AbortSignal.timeout(15000)
  const rows: MarketItem[] = []
  const seen = new Set<string>()
  let verified = 0

  async function append(candidates: SearchCandidate[]) {
    const pending = candidates.filter(({ name }) => {
      if (seen.has(name)) return false
      seen.add(name)
      return true
    })
    for (let offset = 0; offset < pending.length && rows.length < searchLimit && !signal.aborted; offset += manifestConcurrency) {
      const batch = pending.slice(offset, offset + manifestConcurrency)
      const results = await Promise.allSettled(batch.map(candidate => readMarketItem(candidate, request, signal)))
      for (const result of results) {
        if (result.status !== 'fulfilled') continue
        ++verified
        if (result.value) rows.push(result.value)
      }
    }
  }

  async function appendPage(text: string, from = 0) {
    const page = await marketSearchPage(text, request, signal, from).catch(error => {
      if (!seen.size) throw error
    })
    if (page) await append(page.candidates)
  }

  // npm's full-text search can rank unrelated packages highly. Start with the
  // plugin keyword and use one full-text page to catch valid names without it.
  const indexedQuery = query(`keywords:${searchTerm}`)
  const indexed = await marketSearchPage(indexedQuery, request, signal)
  await append(indexed.candidates)
  if (rows.length < searchLimit && indexed.hasMore && !signal.aborted) await appendPage(indexedQuery, searchLimit)
  if (rows.length < searchLimit && !signal.aborted) await appendPage(query(searchTerm))
  if (seen.size && !verified) throw new Error('npm 注册表没有返回可验证的插件版本信息')
  return rows.slice(0, searchLimit)
}

function archivePath(path: string, directory: boolean): string[] {
  const value = directory ? path.replace(/\/$/, '') : path
  const [root, ...parts] = value.split('/')
  if (root !== 'package' || (!parts.length && !directory) || parts.length > 32 || value.length > 4096
    || parts.some(part => !part || part === '.' || part === '..' || part.length > 255 || /[<>:"|?*\\\x00-\x1f]/.test(part)
      || /[. ]$/.test(part) || reservedPath.test(part))) {
    throw new Error('npm 插件归档包含不安全的路径')
  }
  return parts
}

async function archiveContents(compressed: Buffer): Promise<Archive> {
  try {
    const data = await inflate(compressed, { maxOutputLength: expandedLimit })
    return await new Promise<Archive>((resolve, reject) => {
      const result: Archive = new Map()
      const spellings = new Map<string, string>()
      let count = 0
      let eof = false
      const put = (path: string, contents?: Buffer) => {
        const key = path.normalize('NFC').toLowerCase()
        const previous = spellings.get(key)
        if (previous !== undefined && (previous !== path || contents !== undefined || result.get(path) !== undefined)) {
          throw new Error('归档路径冲突')
        }
        spellings.set(key, path)
        result.set(path, contents)
      }
      const parser = new Parser({ strict: true, onReadEntry(entry) {
        const isDir = entry.type === 'Directory'
        if (++count > 4096 || (!isDir && entry.type !== 'File' && entry.type !== 'OldFile')) throw new Error('归档项目超量或类型不支持')
        const parts = archivePath(entry.path, isDir)
        for (let index = 1; index < parts.length; index++) put(parts.slice(0, index).join('/'))
        if (isDir && parts.length) put(parts.join('/'))
        if (!isDir) {
          const chunks: Buffer[] = []
          entry.on('data', chunk => chunks.push(chunk))
          entry.on('end', () => put(parts.join('/'), Buffer.concat(chunks)))
        }
        entry.resume()
      } })
      parser.once('ignoredEntry', () => reject(new Error('归档含有不支持的项目')))
      parser.once('error', reject)
      parser.once('eof', () => { eof = true })
      parser.once('end', () => eof ? resolve(result) : reject(new Error('归档不完整')))
      parser.end(data)
    })
  } catch {
    throw new Error('npm 插件归档无效、过大或包含不安全的项目')
  }
}

function exportEntry(value: unknown, depth = 0): string | undefined {
  if (typeof value === 'string') return value
  if (depth > 8) return undefined
  const conditions = object(value)
  for (const name of ['.', 'node', 'import', 'default']) {
    if (!Object.hasOwn(conditions, name)) continue
    const entry = exportEntry(conditions[name], depth + 1)
    if (entry) return entry
  }
  return undefined
}

function pluginEntry(contents: Archive, names: readonly string[], version: string) {
  const source = contents.get('package.json')
  if (!source || source.length > 512 * 1024) throw new Error('npm 插件归档缺少有效的 package.json')
  let metadata: JsonRecord
  try {
    metadata = object(JSON.parse(source.toString('utf8')))
  } catch {
    throw new Error('npm 插件的 package.json 无效')
  }
  if (typeof metadata.name !== 'string' || !names.includes(metadata.name) || metadata.version !== version || !validMarketPackage(metadata)) {
    throw new Error('npm 插件归档的名称、版本或命名规范不符')
  }
  const optional = object(metadata.optionalDependencies)
  for (const dependency of Object.keys(object(metadata.dependencies))) {
    if (!Object.hasOwn(optional, dependency) && !contents.get(`node_modules/${dependency}/package.json`)) {
      throw new Error('npm 插件需要未随包发布的依赖，请选择已打包依赖的版本')
    }
  }
  const entry = (exportEntry(metadata.exports) ?? (typeof metadata.main === 'string' ? metadata.main : 'index.js')).replace(/^\.\//, '')
  archivePath(`package/${entry}`, false)
  if (!['.js', '.mjs'].includes(posix.extname(entry)) || !contents.get(entry)) throw new Error('npm 插件归档缺少 .mjs 或 .js 入口文件')
  return { name: metadata.name, entry }
}

async function info(path: string) {
  return lstat(path).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  })
}

async function matchesStage(root: string, archive: Archive, signal?: AbortSignal) {
  const seen = new Set<string>()
  async function visit(dir: string, prefix: string): Promise<boolean> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      signal?.throwIfAborted()
      const path = join(dir, entry.name)
      const key = `${prefix}${entry.name}`
      const expected = archive.get(key)
      if (!archive.has(key)) return false
      seen.add(key)
      if (entry.isDirectory() && expected === undefined) {
        if (!await visit(path, `${key}/`)) return false
      } else if (!entry.isFile() || expected === undefined || (await lstat(path)).size !== expected.length || !(await readFile(path)).equals(expected)) {
        return false
      }
    }
    return true
  }
  return await visit(root, '') && seen.size === archive.size
}

export async function fetchPluginTarball(name: string, version: string, request: typeof fetch = fetch,
  options: { registry?: string; integrity?: string; signal?: AbortSignal } = {}) {
  if (!validName(name)) throw new Error('请输入有效的 npm 包名')
  if (!exactVersion(version)) throw new Error('请输入完整的 SemVer 版本，例如 1.2.3')
  const registry = new URL(normalizeNpmRegistry(options.registry ?? publicNpmRegistry))
  const metadata = await npmVersionManifest(registry, name, version, request, options.signal)
  if (!validMarketPackage(metadata)) throw new Error(`市场插件包名应为 ${pluginPackagePrefix}<名称>`)
  const dist = object(metadata.dist)
  const tarball = typeof dist.tarball === 'string' ? URL.parse(dist.tarball) : null
  if (!tarball || tarball.origin !== registry.origin || !tarball.pathname.startsWith(registry.pathname) ||
      tarball.username || tarball.password || tarball.search || tarball.hash || !tarball.pathname.endsWith('.tgz')) {
    throw new Error('npm 插件下载地址必须属于所选注册表')
  }
  if (!validTarballIntegrity(dist.integrity)) throw new Error('npm 插件没有可验证的 SHA-512 完整性摘要')
  if (options.integrity && options.integrity !== dist.integrity) throw new Error('npm 插件 SHA-512 完整性摘要与清单不符')
  const body = await requestBytes(tarball, compressedLimit, request, options.signal)
  if (!timingSafeEqual(createHash('sha512').update(body).digest(), Buffer.from(dist.integrity.slice(7), 'base64'))) {
    throw new Error('npm 插件完整性校验失败')
  }
  return body
}

export async function stagePluginArchive(directory: string, expectedName: string | readonly string[], version: string, body: Buffer,
  register: (directory: string, entry: string, key: string) => Promise<unknown>, signal?: AbortSignal) {
  const names = typeof expectedName === 'string' ? [expectedName] : expectedName
  if (!names.length || !names.every(validName) || !exactVersion(version)) throw new Error('插件名称或完整版本号无效')
  if (body.byteLength > compressedLimit) throw new Error('npm 插件归档过大')
  const archive = await archiveContents(body)
  signal?.throwIfAborted()
  const { entry, name } = pluginEntry(archive, names, version)

  await mkdir(directory, { recursive: true, mode: 0o700 })
  if (!(await lstat(directory)).isDirectory()) throw new Error('插件暂存目录无效')
  const market = await realpath(directory)
  const id = createHash('sha256').update(`${name}@${version}`).digest('hex')
  const stage = join(market, id)
  let created = false
  const existing = await info(stage)
  if (existing) {
    if (!existing.isDirectory() || !await matchesStage(stage, archive, signal)) throw new Error('暂存插件已被更改，请先检查市场目录')
  } else {
    const temporary = await mkdtemp(join(market, '.stage-'))
    try {
      for (const [path, contents] of archive) {
        signal?.throwIfAborted()
        const target = join(temporary, ...path.split('/'))
        if (contents === undefined) await mkdir(target, { mode: 0o700 })
        else await writeFile(target, contents, { flag: 'wx', mode: 0o600 })
      }
      await rename(temporary, stage)
      created = true
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  }
  try {
    signal?.throwIfAborted()
    await register(stage, entry, id)
  } catch (error) {
    if (created) await rm(stage, { recursive: true, force: true })
    throw error
  }
  return { key: id, entry, name }
}

export async function installMarketPlugin(dataDir: string, name: string, version: string, register: Register, request: typeof fetch = fetch) {
  const body = await fetchPluginTarball(name, version, request)
  let restartRequired = false
  const { key, entry } = await stagePluginArchive(join(dataDir, 'plugins', 'market'), name, version, body, async (_directory, entry, key) => {
    const result = object(await register(`${name}@${version}`, `market/${key}/${entry}`))
    restartRequired = result.restartRequired === true
  })
  if (restartRequired) return { name, version, source: `market/${key}/${entry}`, restartRequired, message: '已暂存，重启后应用新版本' }
  return { name, version, source: `market/${key}/${entry}`, enabled: false, message: '已安装，请在插件中心审核后启用' }
}

export function createMarketFeature(dataDir: string): Feature {
  return {
    id: 'market', name: '插件市场', description: '搜索和暂存公共 npm 上的 AUTO-MASC 插件',
    component: { inject: ['mas.ui', 'mas.plugins'], apply(ctx) {
      const ui = ctx.get('mas.ui') as UiRegistry
      const manager = ctx.get('mas.plugins') as { install: Register; builtinId(name: string): string | undefined;
        useVersion(id: string, version: string, archive?: string, packageName?: string): Promise<unknown>; resetVersion(id: string): unknown;
        resetMarketVersion(name: string): unknown; retainOptionalBundle(): Promise<unknown> }
      const builtin = (input: Record<string, unknown>) => {
        const id = typeof input.name === 'string' && manager.builtinId(input.name.trim())
        if (!id) throw new Error('请输入发行版内置插件的完整 npm 包名')
        return id
      }
      const installing = new Set<string>()
      const searches = new Map<string, { until: number; items: ReturnType<typeof searchMarket> }>()
      const browseMarket = (input: Record<string, unknown>) => {
        const term = typeof input.search === 'string' ? input.search.trim().slice(0, 120) : ''
        const now = Date.now()
        const cached = searches.get(term)
        if (cached && cached.until > now) return cached.items
        searches.delete(term)
        if (searches.size >= 20) {
          const oldest = searches.keys().next().value
          if (oldest !== undefined) searches.delete(oldest)
        }
        const items: ReturnType<typeof searchMarket> = searchMarket(term).catch(error => {
          if (searches.get(term)?.items === items) searches.delete(term)
          throw error
        })
        searches.set(term, { until: now + 30000, items })
        return items
      }
      ui.scope(ctx, {
        id: 'market', path: '/market', title: '插件市场', icon: 'market',
        description: '搜索、安装和管理 npm 插件版本',
        links: [{ label: '打开插件配置', href: '/plugins' }],
        components: [
          { type: 'table', title: '探索插件', query: 'market.search', submitLabel: '搜索', fields: [{ key: 'search', label: '搜索词' }], columns: [
            { key: 'name', label: '包名' }, { key: 'version', label: '版本' }, { key: 'category', label: '分类' },
            { key: 'status', label: '发布状态' }, { key: 'description', label: '说明' },
            { key: 'publisher', label: '发布者' }, { key: 'updated', label: '更新日期' },
          ] },
          { type: 'text', title: '审核第三方插件', text: '安装后可在插件配置页审核。启用插件会以 AUTO-MASC 后端的账户权限执行第三方代码。' },
          { type: 'form', title: '安装指定版本', action: 'market.install', result: true, fields: [
            { key: 'name', label: 'npm 包名', required: true, hint: `例如 @auto-mas/${pluginPackagePrefix}adapter-maaend` },
            { key: 'version', label: '完整版本号（例如 1.2.3）', required: true },
            { key: 'confirmed', label: '确认下载并登记此版本', kind: 'boolean' },
          ] },
          { type: 'form', title: '从文件更换内置插件', action: 'market.install-local', result: true, fields: [
            { key: 'name', label: '完整 npm 包名', required: true }, { key: 'version', label: '完整版本号', required: true },
            { key: 'archive', label: '插件归档', kind: 'archive', required: true },
            { key: 'confirmed', label: '信任此归档并选择该版本', kind: 'boolean' },
          ] },
          { type: 'form', title: '回退插件版本', action: 'market.reset-release', result: true, fields: [
            { key: 'name', label: '完整 npm 包名', required: true },
            { key: 'confirmed', label: '重启后使用上一版本或随发行版提供的版本', kind: 'boolean' },
          ] },
          { type: 'form', title: '为精简发行保留随包插件', action: 'market.retain-bundle', result: true,
            fields: [{ key: 'confirmed', label: '将兼容发行附带的可选插件复制到当前数据目录', kind: 'boolean' }] },
        ],
      }, {
        'market.browse': browseMarket,
        'market.search': browseMarket,
      }, {
        'market.search': browseMarket,
        'market.retain-bundle': input => {
          if (input.confirmed !== true) throw new Error('请确认保留随包插件')
          return manager.retainOptionalBundle()
        },
        'market.install-local': input => {
          if (input.confirmed !== true || typeof input.version !== 'string' || typeof input.archive !== 'string' || !input.archive) {
            throw new Error('请选择归档和版本并确认信任')
          }
          return manager.useVersion(builtin(input), input.version.trim(), input.archive, String(input.name).trim())
        },
        'market.reset-release': input => {
          if (input.confirmed !== true) throw new Error('请确认恢复版本')
          const name = typeof input.name === 'string' ? input.name.trim() : ''
          const id = manager.builtinId(name)
          return id ? manager.resetVersion(id) : manager.resetMarketVersion(name)
        },
        'market.install': async input => {
          if (input.confirmed !== true) throw new Error('请确认登记此插件版本')
          const name = typeof input.name === 'string' ? input.name.trim() : ''
          const version = typeof input.version === 'string' ? input.version.trim() : ''
          const key = `${name}@${version}`
          if (installing.has(key)) throw new Error('该插件版本正在安装')
          installing.add(key)
          try {
            const builtin = manager.builtinId(name)
            if (builtin) return await manager.useVersion(builtin, version, undefined, name)
            return await installMarketPlugin(dataDir, name, version, (label, source) => manager.install(label, source))
          } finally {
            installing.delete(key)
          }
        },
      })
    } },
  }
}
