import { execFileSync } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { linkYarnWorkspace, workspaceYarnVersion, writeProject } from './create-plugin.mjs'

const usage = 'yarn workspace:new <目标目录> [--host <AUTO-MASC 源码目录>]'
const localConfig = filename => JSON.stringify(filename, null, 2) + '\n'

const launcher = `import { readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const mode = process.argv[2]
const entries = { dev: 'scripts/dev.mjs', start: 'server/main.ts' }

async function hostCheckout(path) {
  for (const directory of [path, join(path, 'cordis-mas')]) {
    const entry = await stat(join(directory, entries[mode])).catch(() => undefined)
    if (entry?.isFile()) return directory
  }
  throw new Error('找不到 AUTO-MASC 源码。请设置 MASC_HOST_DIR 指向已安装依赖的源码目录。')
}

async function launch() {
  if (!Object.hasOwn(entries, mode)) throw new Error('请运行 yarn dev 或 yarn start')
  const locator = process.env.MASC_HOST_DIR || await readFile(join(root, '.masc-host.json'), 'utf8')
    .then(text => JSON.parse(text).host, error => { if (error.code !== 'ENOENT') throw error })
  if (typeof locator !== 'string' || !locator) throw new Error('请设置 MASC_HOST_DIR 指向 AUTO-MASC 源码目录')
  const host = await hostCheckout(resolve(locator))
  const entry = join(host, entries[mode])
  process.chdir(host)
  process.env.MAS_DATA_DIR = join(root, '.mas-data')
  process.env.MAS_HEADLESS = '0'
  delete process.env.MAS_WEB_DIR
  process.argv.splice(1, 2, entry)
  await import(pathToFileURL(entry).href)
}

launch().catch(error => { console.error(error.message); process.exitCode = 1 })
`

const readme = `# AUTO-MAS 插件工作区

需要 Node.js 24、Git、Corepack 和一份已安装依赖的 AUTO-MASC 源码。生成器在本机配置中记录源码路径。换机器或移动仓库后，用环境变量 \`MASC_HOST_DIR\` 指向新的源码目录。它会覆盖本机配置。

如果通过 Node.js 直接运行生成器，先执行 \`corepack yarn install\` 初始化链接。

\`\`\`sh
corepack yarn dev
corepack yarn plugin:new hello
\`\`\`

在终端给出的 WebUI 中打开「插件配置 → 本地插件管理 → 登记本地插件」，选择 \`.mas-data/plugins/dev/plugin-hello/index.mjs\`，信任并登记后启用。正在运行开发后端时，也可以在创建插件的命令中加 \`--register <本机 WebUI URL>\`。登记成功后在 WebUI 中启用即可。令牌模式可通过环境变量 \`MAS_TOKEN\` 身份验证。

修改插件后端入口、浏览器模块或 CSS，然后观察开发控制台。后端用 Cordis HMR 重载，当前插件页面会在客户端文件变更后重新挂载。样例使用原生 ES 模块，无需单独安装依赖。

插件源码位于 \`.mas-data/plugins/dev/\`。该目录是工作区的一部分。SQLite、运行记录、市场包以及当前机器的宿主路径由 Git 忽略。用 \`corepack yarn start\` 运行常规模式前，先在宿主源码目录执行 \`corepack yarn build\`。

本工作区与 AUTO-MASC 源码仓库分别维护。宿主运行时读取本工作区独立的 \`.mas-data\`，因此可并行开发其他工作区。若端口占用，可指定 Vite 端口，例如 \`corepack yarn dev --port 5174\`。
`

async function hostCheckout(path) {
  for (const directory of [path, join(path, 'cordis-mas')]) {
    const entries = await Promise.all(['scripts/dev.mjs', 'server/main.ts'].map(file => stat(join(directory, file)).catch(() => undefined)))
    if (entries.every(entry => entry?.isFile())) return directory
  }
  throw new Error('找不到 AUTO-MASC 源码入口。请用 --host 指定源码目录。')
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { host: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  })
  if (values.help) { console.log(usage); return }
  if (positionals.length !== 1 || !positionals[0].trim()) throw new Error(usage)
  const target = resolve(positionals[0])
  if (!basename(target)) throw new Error('请选择一个新目录作为工作区')
  const source = fileURLToPath(new URL('../', import.meta.url))
  const host = await hostCheckout(resolve(values.host ?? process.env.MASC_HOST_DIR ?? source))
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_COMMON_DIR, ...gitEnv } = process.env
  const files = {
    'package.json': localConfig({
      name: 'auto-mas-plugin-workspace', version: '0.1.0', private: true, type: 'module', engines: { node: '>=24' }, packageManager: `yarn@${workspaceYarnVersion}`,
      scripts: { dev: 'node scripts/run.mjs dev', start: 'node --expose-internals --disable-warning=ExperimentalWarning scripts/run.mjs start',
        'plugin:new': 'node scripts/create-plugin.mjs' },
      workspaces: ['.mas-data/plugins/dev/*'],
    }),
    'README.md': readme,
    'yarn.lock': '',
    '.yarnrc.yml': 'nodeLinker: node-modules\nenableTelemetry: false\n',
    '.gitignore': `node_modules/
dist/
.yarn/
*.log
.masc-host.json
.mas-data/*
!.mas-data/plugins/
.mas-data/plugins/*
!.mas-data/plugins/dev/
`,
    '.masc-workspace.json': localConfig({ format: 'auto-mas-workspace', version: 1 }),
    '.masc-host.json': localConfig({ host }),
    'scripts/create-plugin.mjs': await readFile(new URL('./create-plugin.mjs', import.meta.url), 'utf8'),
    'scripts/run.mjs': launcher,
  }
  const workdir = await writeProject(target, files, directory => {
    try {
      execFileSync('git', ['init', '--quiet', '--initial-branch=main'], { cwd: directory, env: gitEnv, stdio: 'pipe' })
    } catch (error) {
      throw new Error(`无法初始化工作区 Git 仓库：${error.stderr?.toString().trim() || error.message}`)
    }
  })
  console.log(`已初始化 AUTO-MAS 插件开发工作区（${workdir}）`)
  if (!await linkYarnWorkspace(workdir)) console.log('在工作区运行 corepack yarn install 初始化链接。')
  console.log('在工作区运行 corepack yarn dev 和 corepack yarn plugin:new <名称>。')
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
