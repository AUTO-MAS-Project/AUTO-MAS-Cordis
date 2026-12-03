import { cp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import vue from '@vitejs/plugin-vue'
import { build } from 'vite'
import { builtinPackageName, builtinSources, defaultPluginIds } from '../server/builtin-sources.ts'
import { writeSetupRelease } from './setup-release.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const license = join(root, 'LICENSE')
const sourceRoot = join(root, 'server')
const release = join(root, 'dist', 'release')
const workspace = (id) => join(root, 'packages', 'plugins', id)
const sources = { ...builtinSources, hmr: './plugin-hmr.ts' }
const storageClients = { 'storage-mysql': 'mysql2', 'storage-postgres': 'pg', 'storage-mongodb': 'mongodb' }
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const portable = path => path.replaceAll('\\', '/')
const relativeTypescript = /(['"])(\.\.?\/[^'"\r\n]+?\.ts)\1/gu

async function clearOutput(path) {
  const real = await realpath(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!real) return
  const inside = relative(await realpath(root), real)
  if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error(`Unsafe build output: ${real}`)
  await rm(path, { recursive: true, force: true })
}

const clients = {
  scheduler: { scheduler: 'SchedulerPage', workflows: 'WorkflowPage', 'queue-editor': 'QueueEditorPage' },
  blockly: { blockly: 'BlocklyPage' },
  scripts: { scripts: 'ScriptsPage' },
  emulators: { emulators: 'TargetsPage' },
  games: { games: 'TargetsPage' },
  plans: { plans: 'PlansPage' },
  history: { history: 'HistoryPage', 'history-run': 'HistoryRunPage' },
  market: { market: 'MarketPage' },
  logger: { logger: 'LoggerPage' },
  community: { community: 'CommunityPage', 'community-qr': 'CommunityQrPage', 'community-gacha': 'CommunityGachaPage',
    'community-sms': 'CommunitySmsPage', 'community-calendar': 'CommunityCalendarPage', 'community-archives': 'CommunityArchivesPage',
    'community-endfield': 'CommunityEndfieldPage' },
  'notification-qqbot': { 'notification-qqbot': 'QqBotPage' },
}

async function write(path, contents) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, contents)
}

async function dependencyDirectory(name, from) {
  const lookup = createRequire(join(from, 'package.json'))
  try {
    return dirname(lookup.resolve(`${name}/package.json`))
  } catch (error) {
    if (error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED' && error.code !== 'MODULE_NOT_FOUND') throw error
    const path = lookup.resolve(name)
    let directory = dirname(path)
    while (directory !== dirname(directory)) {
      try {
        if ((await readJson(join(directory, 'package.json'))).name === name) return directory
      } catch (cause) {
        if (cause.code !== 'ENOENT') throw cause
      }
      directory = dirname(directory)
    }
    throw new Error(`Cannot find the installed package directory for ${name}`)
  }
}

async function vendorDependency(name, from, modules, ancestors = new Set()) {
  const directory = await dependencyDirectory(name, from)
  if (ancestors.has(directory)) throw new Error(`Cyclic storage client dependency: ${name}`)
  const target = join(modules, ...name.split('/'))
  await cp(directory, target, { recursive: true, dereference: true,
    filter: source => join(directory, 'node_modules') !== source })
  const manifest = await readJson(join(directory, 'package.json'))
  const parents = new Set([...ancestors, directory])
  for (const dependency of Object.keys(manifest.dependencies ?? {})) {
    await vendorDependency(dependency, directory, join(target, 'node_modules'), parents)
  }
  for (const dependency of Object.keys(manifest.optionalDependencies ?? {})) {
    // A platform-specific optional package can be absent from the locked installation.
    const installed = await dependencyDirectory(dependency, directory).catch(error => {
      if (error.code !== 'MODULE_NOT_FOUND') throw error
    })
    if (installed) await vendorDependency(dependency, directory, join(target, 'node_modules'), parents)
  }
}

const builtSource = new Map()
async function compile(file) {
  if (builtSource.has(file)) return builtSource.get(file)
  const code = await readFile(file, 'utf8')
  const js = ts.transpileModule(code, { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true,
  } }).outputText
  const dependencies = file === join(sourceRoot, 'builtin-sources.ts') ? []
    : [...js.matchAll(relativeTypescript)].map(match => resolve(dirname(file), match[2]))
  const result = { js: js.replace(relativeTypescript, (_, quote, path) => `${quote}${path.slice(0, -3)}.js${quote}`), dependencies }
  builtSource.set(file, result)
  return result
}

async function copyGraph(entries, destination) {
  const seen = new Set()
  async function visit(file) {
    if (seen.has(file)) return
    seen.add(file)
    const path = relative(sourceRoot, file)
    if (path.startsWith('..')) throw new Error(`Plugin source escapes server/: ${file}`)
    const { js, dependencies } = await compile(file)
    await write(join(destination, path.replace(/\.ts$/u, '.js')), js)
    for (const dependency of dependencies) await visit(dependency)
  }
  for (const file of entries) await visit(file)
}

async function buildClient(id, pages, destination) {
  const entry = join(root, 'dist', 'package-clients', `${id}.ts`)
  const imports = Object.entries(pages).map(([name, page], index) =>
    `import View${index} from ${JSON.stringify(portable(join(root, 'web', 'plugin-pages', `${page}.vue`)))};`)
  const views = Object.keys(pages).map((name, index) => `${JSON.stringify(`builtin:${name}`)}: View${index}`)
  await write(entry, `import { createApp, h, shallowRef, type Component } from 'vue';
        import ElementPlus from 'element-plus';
        import type { Page } from '../../web/api';
        ${imports.join('\n')}
        const views: Record<string, Component> = {${views.join(',')}};
        type PageContext = { page: Page; refresh: number; changed(): void; navigate(href: string): void };
        export function mount(element: HTMLElement, context: PageContext) {
          const View = context.page.view && views[context.page.view];
          if (!View) throw new Error('插件客户端不支持当前页面');
          const revision = shallowRef(context.refresh);
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = new URL('./style.css', import.meta.url).href;
          document.head.append(link);
          const app = createApp({ render: () => h(View, {
            page: context.page, refresh: revision.value, onChanged: context.changed, onNavigate: context.navigate,
          }) });
          app.use(ElementPlus);
          app.mount(element);
          return { update: () => { revision.value = context.refresh }, dispose: () => { app.unmount(); link.remove() } };
        }`)
  await build({ root, base: './', configFile: false, logLevel: 'error', publicDir: false, plugins: [vue()],
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: { emptyOutDir: true, outDir: destination, license: { fileName: 'THIRD-PARTY-LICENSES.md' },
      lib: { entry, formats: ['es'], fileName: () => 'index.js', cssFileName: 'style' } } })
  const css = join(destination, 'style.css')
  try { await readFile(css) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    await write(css, '')
  }
  process.stdout.write(`Built client ${id}\n`)
}

async function buildPlugin(id, source) {
  const directory = workspace(id)
  const metadata = await readJson(join(directory, 'package.json'))
  if (metadata.name !== builtinPackageName(id) || metadata.autoMas?.id !== id || metadata.autoMas?.abi !== 1) {
    throw new Error(`Invalid workspace manifest for ${id}`)
  }
  const dist = join(directory, 'dist')
  await clearOutput(dist)
  const server = join(dist, 'server')
  await copyGraph([resolve(sourceRoot, source)], server)
  const from = `./server/${source.replace(/^\.\//u, '').replace(/\.ts$/u, '.js')}`
  await write(join(dist, 'index.js'), id === 'hmr' ? `export { createHmrFeature } from ${JSON.stringify(from)};\n`
    : `export { default${storageClients[id] ? ', driver' : ''} } from ${JSON.stringify(from)};\n`)
  if (storageClients[id]) await vendorDependency(storageClients[id], directory, join(dist, 'server', 'vendor', 'node_modules'))
  const iconPath = join('builtin-plugins', 'icons', `${id}.png`)
  const icon = await readFile(join(sourceRoot, iconPath)).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (icon) await write(join(server, iconPath), icon)
  if (id === 'theme-suzuran') await cp(join(sourceRoot, 'themes', 'suzuran'), join(server, 'themes', 'suzuran'), { recursive: true })
  if (id === 'virtual-display') {
    await mkdir(join(server, 'native'), { recursive: true })
    await cp(join(sourceRoot, 'native', 'parsec-display.ps1'), join(server, 'native', 'parsec-display.ps1'))
  }
  if (id === 'webui') await cp(join(root, 'dist', 'web'), join(dist, 'web'), { recursive: true })
  if (clients[id]) await buildClient(id, clients[id], join(dist, 'client'))
  if (id === 'blockly') await cp(join(root, 'dist', 'web', 'blockly-media'), join(dist, 'client', 'media'), { recursive: true })
  await cp(license, join(dist, 'LICENSE'))
  if (defaultPluginIds.has(id) || id === 'desktop' || storageClients[id] || process.env.MAS_COMPAT_PLUGIN_BUNDLE === '1') {
    const target = join(release, 'packages', id)
    await mkdir(target, { recursive: true })
    await cp(dist, join(target, 'dist'), { recursive: true })
    await cp(join(directory, 'package.json'), join(target, 'package.json'))
    if (storageClients[id]) await cp(target, join(runtimeDir, 'dist', 'packages', id), { recursive: true })
  }
  return { id, name: metadata.name, version: metadata.version, directory }
}

await build({ root })
await clearOutput(release)
const runtimeDir = join(root, 'packages', 'runtime')
const runtime = await readJson(join(runtimeDir, 'package.json'))
const releaseManifest = await readJson(join(root, 'package.json'))
if (runtime.version !== releaseManifest.version) throw new Error('Runtime and distribution versions must match')
await clearOutput(join(runtimeDir, 'dist'))
await copyGraph([join(sourceRoot, 'main.ts')], join(runtimeDir, 'dist', 'server'))
await cp(license, join(runtimeDir, 'dist', 'LICENSE'))
const hostMetadata = `${JSON.stringify({ name: runtime.name, version: runtime.version, type: 'module',
  compatibilityPlugins: process.env.MAS_COMPAT_PLUGIN_BUNDLE === '1' })}\n`
await write(join(runtimeDir, 'dist', 'package.json'), hostMetadata)
await write(join(release, 'package.json'), hostMetadata)
await cp(license, join(release, 'LICENSE'))
const serverEntry = join(runtimeDir, 'dist', 'server', 'main.js')
await write(serverEntry, `#!/usr/bin/env node\n${await readFile(serverEntry, 'utf8')}`)
await cp(join(runtimeDir, 'dist', 'server'), join(release, 'server'), { recursive: true })
const workspaceIds = (await readdir(join(root, 'packages', 'plugins'), { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name)
if (Object.keys(sources).length !== workspaceIds.length || workspaceIds.some(id => !Object.hasOwn(sources, id))) throw new Error('Plugin workspaces must match the builtin catalog')
const plugins = []
for (const [id, source] of Object.entries(sources)) plugins.push(await buildPlugin(id, source))
await writeSetupRelease(root, plugins, [join(runtimeDir, 'dist'), release])
console.log(`Built ${runtime.name} and ${workspaceIds.length} plugin packages`)
