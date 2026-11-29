import { execFileSync } from 'node:child_process'
import { lstat, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const projectRoot = fileURLToPath(new URL('../', import.meta.url))
const keyword = 'auto-mas-plugin'
const prefix = `${keyword}-`
const usage = 'yarn plugin:new <名称> [--data-dir <目录>] [--register <本机 WebUI URL>]'
export const workspaceYarnVersion = '4.14.1'

function pluginName(value) {
  const match = /^(?:(@[a-z0-9]+(?:-[a-z0-9]+)*)\/)?([a-z0-9]+(?:-[a-z0-9]+)*)$/u.exec(value ?? '')
  if (!match) throw new Error('插件名称须由小写字母、数字和连字符组成，可包含 npm 作用域')
  const [, scope, input] = match
  const slug = input.startsWith(prefix) ? input.slice(prefix.length) : input
  const id = `plugin-${scope ? `${scope.slice(1)}--` : ''}${slug}`
  if (!slug || id.length > 90) throw new Error('请使用更短的插件名称')
  return { packageName: `${scope ? `${scope}/` : ''}${prefix}${slug}`, id, title: slug }
}

function registrationOrigin(value) {
  if (value === undefined) return undefined
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('--register 需要本机 WebUI 的根地址，例如 http://127.0.0.1:5141')
  }
  return url.origin
}

async function isWorkspace() {
  const marker = await lstat(join(projectRoot, '.masc-workspace.json')).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  return marker?.isFile() ?? false
}

function dataDirectory(override, workspace) {
  if (override !== undefined) return resolve(override)
  if (workspace) return join(projectRoot, '.mas-data')
  return resolve(process.env.MAS_DATA_DIR || join(homedir(), '.cordis-mas'))
}

export async function linkYarnWorkspace(directory) {
  const corepack = process.env.COREPACK_ROOT
  const agent = process.env.npm_config_user_agent ?? ''
  if (!corepack || !agent.startsWith(`yarn/${workspaceYarnVersion} `)) return false
  const cli = join(corepack, 'dist', 'corepack.js')
  if (!(await stat(cli).catch(() => undefined))?.isFile()) return false
  try {
    execFileSync(process.execPath, [cli, 'yarn', 'install', '--mode=skip-build'], {
      cwd: directory,
      env: { ...process.env, COREPACK_ENABLE_NETWORK: '0', YARN_ENABLE_NETWORK: '0', YARN_ENABLE_IMMUTABLE_INSTALLS: '0' },
      stdio: 'pipe',
    })
    return true
  } catch { return false }
}

export async function writeProject(target, files, prepare) {
  await mkdir(dirname(target), { recursive: true })
  const parent = await realpath(dirname(target))
  const directory = join(parent, basename(target))
  try {
    await mkdir(directory)
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`目标已存在（${directory}）。请选择新目录。`)
    throw error
  }
  try {
    for (const [name, contents] of Object.entries(files)) {
      const file = join(directory, name)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, contents, { flag: 'wx' })
    }
    await prepare?.(directory)
    return directory
  } catch (error) {
    const path = await realpath(directory).catch(() => undefined)
    if (path === directory && dirname(path) === parent && relative(parent, path) === basename(directory)) {
      await rm(path, { recursive: true, force: true }).catch(() => undefined)
    }
    throw error
  }
}

function pluginFiles({ packageName, id, title }) {
  const json = JSON.stringify
  return {
    'package.json': json({
      name: packageName, version: '0.1.0', type: 'module', main: './index.mjs', exports: './index.mjs',
      files: ['index.mjs', 'client'], keywords: [keyword], engines: { node: '>=24' },
    }, null, 2) + '\n',
    'index.mjs': `import { fileURLToPath } from 'node:url'

export default {
  name: ${json(packageName)},
  inject: ['mas.ui'],
  apply(ctx) {
    const ui = ctx.get('mas.ui')
    let count = 0
    ui.client(ctx, ${json(id)}, {
      root: fileURLToPath(new URL('./client/', import.meta.url)),
      entry: 'index.mjs',
    })
    ui.scope(ctx, {
      id: ${json(id)},
      path: ${json('/' + id)},
      title: ${json(title)},
      icon: 'box',
      view: ${json(id)},
      components: [],
    }, {
      [${json(id + '.count')}]: () => ({ count }),
    }, {
      [${json(id + '.increment')}]: () => ({ count: ++count }),
    })
    ctx.logger(${json(id)}).info('插件已加载')
  },
}
`,
    'client/index.mjs': `export async function mount(element, { query, act, signal }) {
  const count = document.createElement('p')
  count.setAttribute('role', 'status')
  const increase = document.createElement('button')
  increase.type = 'button'
  increase.textContent = '增加计数'
  const error = document.createElement('p')
  error.setAttribute('role', 'alert')
  const panel = document.createElement('section')
  panel.setAttribute('aria-label', '插件示例')
  panel.className = 'masc-plugin-sample'
  const style = document.createElement('link')
  style.rel = 'stylesheet'
  style.href = new URL('./style.css', import.meta.url).href
  panel.append(count, increase, error)
  element.replaceChildren(style, panel)

  const render = result => { if (!signal.aborted) count.textContent = '当前计数 ' + result.count }
  async function update() { render(await query(${json(id + '.count')})) }
  increase.addEventListener('click', async () => {
    if (increase.disabled) return
    increase.disabled = true
    error.textContent = ''
    try {
      render(await act(${json(id + '.increment')}))
    } catch (cause) {
      if (!signal.aborted) error.textContent = cause instanceof Error ? cause.message : '操作失败'
    } finally {
      increase.disabled = false
    }
  }, { signal })

  await update()
  return { update, dispose: () => element.replaceChildren() }
}
`,
    'client/style.css': `.masc-plugin-sample {
  display: grid;
  justify-items: start;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--mas-border);
  border-radius: 12px;
  background: var(--mas-surface);
  color: var(--mas-text);
}
.masc-plugin-sample button {
  min-height: 34px;
  padding: 5px 10px;
  border: 1px solid var(--mas-border);
  border-radius: 7px;
  background: var(--mas-hover);
  color: inherit;
  cursor: pointer;
}
.masc-plugin-sample [role="alert"] { color: var(--mas-danger); }
.masc-plugin-sample [role="alert"]:empty { display: none; }
`,
    'README.md': `# ${packageName}

这是一个可直接运行的 AUTO-MASC 插件。后端入口为 \`index.mjs\`，浏览器入口为 \`client/index.mjs\`。

使用同一数据目录启动开发版 AUTO-MASC，在「插件配置 → 本地插件管理 → 登记本地插件」选择后端入口并启用。侧栏出现「${title}」后，可在 WebUI 中读取及修改示例计数。

- 保存后端模块时由 Cordis HMR 重新应用插件。编辑客户端模块或 CSS 后，当前业务页面会重新挂载。
- 普通配置通过 Schemastery 的 \`Config\` 导出声明。这个示例不需要安装依赖。业务页面需要额外浏览器依赖时，先构建为可以直接加载的 ES 模块。
- 准备上传 npm 前运行 \`npm pack --dry-run\` 检查发布文件。市场按 \`${prefix}<名称>\` 包名前缀发现插件，可使用 npm 作用域，同时建议保留 \`${keyword}\` 关键词。发布包需要有效的 JavaScript 入口及所需的运行时依赖。
`,
  }
}

async function registerPlugin(origin, name, source) {
  const token = process.env.MAS_TOKEN
  const response = await fetch(new URL('/api/ui/v1/actions', origin), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ id: 'plugins.install', input: { name, source, trusted: true } }),
    signal: AbortSignal.timeout(5000),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || typeof result?.data?.id !== 'string') {
    throw new Error(result?.error ?? `HTTP ${response.status}`)
  }
  return result.data.id
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { 'data-dir': { type: 'string' }, register: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  })
  if (values.help) { console.log(usage); return }
  if (positionals.length !== 1) throw new Error(usage)
  const plugin = pluginName(positionals[0])
  const origin = registrationOrigin(values.register)
  const workspace = await isWorkspace()
  const data = dataDirectory(values['data-dir'], workspace)
  const source = `dev/${plugin.id}/index.mjs`
  const directory = await writeProject(join(data, 'plugins', 'dev', plugin.id), pluginFiles(plugin))
  console.log(`已创建 ${plugin.packageName}（${directory}）`)
  if (workspace && data === join(projectRoot, '.mas-data') && !await linkYarnWorkspace(projectRoot)) {
    console.log('使用 Yarn 操作新插件包前，请在工作区运行 corepack yarn install。')
  }
  if (!origin) {
    console.log(`在同一数据目录运行的 WebUI 登记 ${source}，然后启用插件。`)
    return
  }
  try {
    const id = await registerPlugin(origin, plugin.packageName, source)
    console.log(`已登记 ${id}，可在插件配置中启用。`)
  } catch (error) {
    throw new Error(`登记失败，生成的源码已保留。请在对应的本机 WebUI 登记 ${source}。${error.message}`)
  }
}

const isMain = import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
if (isMain) main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
