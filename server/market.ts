import { createHash, timingSafeEqual } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { Parser } from 'tar'
import type { Feature } from './features.ts'
import type { UiRegistry } from './ui.ts'

const registry = 'https://registry.npmjs.org'
const keyword = 'cordis-mas-plugin'
const compressedLimit = 16 * 1024 * 1024
const expandedLimit = 64 * 1024 * 1024
const inflate = promisify(gunzip)
const packageName = /^(?:@[a-z0-9][a-z0-9_.-]*\/)?[a-z0-9][a-z0-9_.-]*$/
const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const reservedPath = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\.|$)/i

type JsonRecord = Record<string, unknown>
type Archive = Map<string, Buffer | undefined>
type Register = (name: string, source: string) => Promise<unknown>

function object(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {}
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 214 && packageName.test(value)
}

function exactVersion(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 128) return false
  const match = versionPattern.exec(value)
  return Boolean(match && !match[1]?.split('.').some(part => /^0\d+$/.test(part)))
}

function marked(manifest: JsonRecord) {
  return Array.isArray(manifest.keywords) && manifest.keywords.includes(keyword)
}

async function requestBytes(url: URL, maxBytes: number, request: typeof fetch): Promise<Buffer> {
  const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(15000) })
  if (!response.ok || !response.body) throw new Error(`npm 注册表请求失败（HTTP ${response.status}）`)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        throw new Error('npm 响应超出允许的大小')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, size)
}

async function requestJson(url: URL, limit: number, request: typeof fetch): Promise<JsonRecord> {
  const data = await requestBytes(url, limit, request)
  try {
    return object(JSON.parse(data.toString('utf8')))
  } catch {
    throw new Error('npm 注册表返回了无效的 JSON')
  }
}

export async function searchMarket(search = '', request: typeof fetch = fetch) {
  const endpoint = new URL('/-/v1/search', registry)
  endpoint.searchParams.set('text', `keywords:${keyword}${search.trim() ? ` ${search.trim().slice(0, 120)}` : ''}`)
  endpoint.searchParams.set('size', '30')
  const found = await requestJson(endpoint, 1024 * 1024, request)
  if (!Array.isArray(found.objects)) throw new Error('npm 注册表没有返回有效的搜索结果')
  return found.objects.slice(0, 30).flatMap(item => {
    const pkg = object(object(item).package)
    if (!marked(pkg) || !validName(pkg.name) || !exactVersion(pkg.version)) return []
    return [{
      name: pkg.name, version: pkg.version,
      description: typeof pkg.description === 'string' ? pkg.description.slice(0, 350) : '',
      publisher: typeof object(pkg.publisher).username === 'string' ? object(pkg.publisher).username : '',
      updated: typeof pkg.date === 'string' ? pkg.date.slice(0, 10) : '',
    }]
  })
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

function pluginEntry(contents: Archive, name: string, version: string): string {
  const source = contents.get('package.json')
  if (!source || source.length > 512 * 1024) throw new Error('npm 插件归档缺少有效的 package.json')
  let metadata: JsonRecord
  try {
    metadata = object(JSON.parse(source.toString('utf8')))
  } catch {
    throw new Error('npm 插件的 package.json 无效')
  }
  if (metadata.name !== name || metadata.version !== version || !marked(metadata)) throw new Error('npm 插件归档的名称、版本或市场关键词不符')
  const optional = object(metadata.optionalDependencies)
  for (const dependency of Object.keys(object(metadata.dependencies))) {
    if (!Object.hasOwn(optional, dependency) && !contents.get(`node_modules/${dependency}/package.json`)) {
      throw new Error('npm 插件需要未随包发布的依赖，请选择已打包依赖的版本')
    }
  }
  const entry = (exportEntry(metadata.exports) ?? (typeof metadata.main === 'string' ? metadata.main : 'index.js')).replace(/^\.\//, '')
  archivePath(`package/${entry}`, false)
  if (!['.js', '.mjs'].includes(posix.extname(entry)) || !contents.get(entry)) throw new Error('npm 插件归档缺少 .mjs 或 .js 入口文件')
  return entry
}

async function info(path: string) {
  return lstat(path).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  })
}

async function matchesStage(root: string, archive: Archive) {
  const seen = new Set<string>()
  async function visit(dir: string, prefix: string): Promise<boolean> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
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

export async function installMarketPlugin(dataDir: string, name: string, version: string, register: Register, request: typeof fetch = fetch) {
  if (!validName(name)) throw new Error('请输入有效的 npm 包名')
  if (!exactVersion(version)) throw new Error('请输入完整的 SemVer 版本，例如 1.2.3')
  const metadata = await requestJson(new URL(`/${encodeURIComponent(name)}/${encodeURIComponent(version)}`, registry), 1024 * 1024, request)
  if (metadata.name !== name || metadata.version !== version || !marked(metadata)) throw new Error(`该版本缺少市场关键词 ${keyword}`)
  const dist = object(metadata.dist)
  const tarball = typeof dist.tarball === 'string' ? URL.parse(dist.tarball) : null
  if (!tarball || tarball.origin !== registry || tarball.username || tarball.password || tarball.search || tarball.hash || !tarball.pathname.endsWith('.tgz')) {
    throw new Error('npm 插件下载地址必须在公共注册表上')
  }
  const sri = typeof dist.integrity === 'string' ? /^sha512-([a-zA-Z0-9+/]{86}==)$/.exec(dist.integrity) : null
  if (!sri) throw new Error('npm 插件没有可验证的 SHA-512 完整性摘要')
  const body = await requestBytes(tarball, compressedLimit, request)
  if (!timingSafeEqual(createHash('sha512').update(body).digest(), Buffer.from(sri[1], 'base64'))) {
    throw new Error('npm 插件完整性校验失败')
  }
  const archive = await archiveContents(body)
  const entry = pluginEntry(archive, name, version)

  const plugins = join(dataDir, 'plugins')
  await mkdir(plugins, { recursive: true })
  const market = join(await realpath(plugins), 'market')
  await mkdir(market, { recursive: true, mode: 0o700 })
  if (!(await lstat(market)).isDirectory()) throw new Error('插件市场目录无效')
  const id = createHash('sha256').update(`${name}@${version}`).digest('hex')
  const stage = join(market, id)
  const source = `market/${id}/${entry}`
  let created = false
  const existing = await info(stage)
  if (existing) {
    if (!existing.isDirectory() || !await matchesStage(stage, archive)) throw new Error('暂存插件已被更改，请先检查市场目录')
  } else {
    const temporary = await mkdtemp(join(market, '.stage-'))
    try {
      for (const [path, contents] of archive) {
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
    await register(`${name}@${version}`, source)
  } catch (error) {
    if (created) await rm(stage, { recursive: true, force: true })
    throw error
  }
  return { name, version, source, enabled: false, message: '已安装，请在插件中心审核后启用' }
}

export function createMarketFeature(dataDir: string): Feature {
  return {
    id: 'market', name: '插件市场', description: '搜索和暂存公共 npm 上的 AUTO-MASC 插件',
    component: { inject: ['mas.ui', 'mas.plugins'], apply(ctx) {
      const ui = ctx.get('mas.ui') as UiRegistry
      const manager = ctx.get('mas.plugins') as { install: Register }
      const installing = new Set<string>()
      let browse: { until: number; pages: ReturnType<typeof searchMarket> } | undefined
      ui.panel(ctx, 'market', [
        { type: 'table', title: '探索插件', query: 'market.browse', columns: [
          { key: 'name', label: '包名' }, { key: 'version', label: '版本' }, { key: 'description', label: '说明' },
          { key: 'publisher', label: '发布者' }, { key: 'updated', label: '更新日期' },
        ] },
        { type: 'form', title: '搜索插件', action: 'market.search', result: true, fields: [{ key: 'search', label: '搜索词' }] },
        { type: 'text', title: '审核第三方插件', text: '安装后可在插件配置页审核。启用插件会以 AUTO-MASC 后端的账户权限执行第三方代码。' },
        { type: 'form', title: '安装指定版本', action: 'market.install', fields: [
          { key: 'name', label: 'npm 包名', required: true }, { key: 'version', label: '完整版本号（例如 1.2.3）', required: true },
          { key: 'confirmed', label: '确认下载并登记此版本', kind: 'boolean' },
        ] },
      ], {
        'market.browse': () => {
          if (!browse || browse.until < Date.now()) {
            browse = { until: Date.now() + 30000, pages: searchMarket().catch(error => { browse = undefined; throw error }) }
          }
          return browse.pages
        },
      }, {
        'market.search': input => searchMarket(typeof input.search === 'string' ? input.search : ''),
        'market.install': async input => {
          if (input.confirmed !== true) throw new Error('请确认登记此插件版本')
          const name = typeof input.name === 'string' ? input.name.trim() : ''
          const version = typeof input.version === 'string' ? input.version.trim() : ''
          const key = `${name}@${version}`
          if (installing.has(key)) throw new Error('该插件版本正在安装')
          installing.add(key)
          try {
            return await installMarketPlugin(dataDir, name, version, (label, source) => manager.install(label, source))
          } finally {
            installing.delete(key)
          }
        },
      })
    } },
  }
}
