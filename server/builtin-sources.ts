export const builtinSources: Record<string, string> = {
  storage: './builtin-plugins/storage.ts',
  webui: './builtin-plugins/webui.ts',
  setup: './builtin-plugins/setup.ts',
  logger: './builtin-plugins/logger.ts',
  'script-manager': './builtin-plugins/script-manager.ts',
  emulators: './builtin-plugins/targets.ts',
  'emulator-ldplayer': './builtin-plugins/emulator-native.ts',
  'emulator-modavd': './builtin-plugins/emulator-native.ts',
  games: './builtin-plugins/targets.ts',
  execution: './builtin-plugins/execution.ts',
  general: './builtin-plugins/runtime-adapters.ts',
  maafw: './builtin-plugins/runtime-adapters.ts',
  maa: './builtin-plugins/adapter-maa.ts',
  baah: './builtin-plugins/adapter-baah.ts',
  bettergi: './builtin-plugins/adapter-bettergi.ts',
  zenless: './builtin-plugins/adapter-zenless.ts',
  okww: './builtin-plugins/adapter-okww.ts',
  oknte: './builtin-plugins/adapter-oknte.ts',
  whimbox: './builtin-plugins/adapter-whimbox.ts',
  m9a: './builtin-plugins/adapter-m9a.ts',
  mss: './builtin-plugins/adapter-mss.ts',
  hsr: './builtin-plugins/adapter-hsr.ts',
  maaend: './builtin-plugins/adapter-maaend.ts',
  src: './builtin-plugins/adapter-src.ts',
  'node-module': './builtin-plugins/adapter-node-module.ts',
  'maa-updates': './builtin-plugins/maa-updates.ts',
  'maafw-projects': './builtin-plugins/maafw-projects.ts',
  devices: './builtin-plugins/devices.ts',
  settings: './builtin-plugins/settings.ts',
  appearance: './builtin-plugins/appearance.ts',
  'theme-suzuran': './builtin-plugins/theme-suzuran.ts',
  notifications: './builtin-plugins/notifications.ts',
  'notification-center': './builtin-plugins/notification-center.ts',
  'notification-windows': './builtin-plugins/notification-windows.ts',
  'notification-smtp': './builtin-plugins/notification-smtp.ts',
  'notification-satori': './builtin-plugins/notification-satori.ts',
  'notification-qqbot': './builtin-plugins/notification-qqbot.ts',
  'notification-serverchan': './builtin-plugins/notification-serverchan.ts',
  'notification-cmcc': './builtin-plugins/notification-cmcc.ts',
  'obs-replay': './builtin-plugins/obs-replay.ts',
  'virtual-display': './builtin-plugins/virtual-display.ts',
  mcp: './builtin-plugins/mcp.ts',
  home: './builtin-plugins/home.ts',
  scripts: './builtin-plugins/scripts.ts',
  plans: './builtin-plugins/plans.ts',
  desktop: './builtin-plugins/desktop.ts',
  'desktop-session': './builtin-plugins/desktop-session.ts',
  scheduler: './builtin-plugins/scheduler.ts',
  blockly: './builtin-plugins/blockly.ts',
  history: './builtin-plugins/history.ts',
  plugins: './builtin-plugins/plugins.ts',
  market: './builtin-plugins/market.ts',
  community: './builtin-plugins/community.ts',
  updates: './builtin-plugins/updates.ts',
  'data-management': './builtin-plugins/data-management.ts',
  auth: './builtin-plugins/auth.ts',
}

const adapters = new Set(['general', 'maafw', 'maa', 'baah', 'bettergi', 'zenless', 'okww', 'oknte', 'whimbox', 'm9a', 'mss', 'hsr', 'maaend', 'src', 'node-module'])

export const defaultPluginIds = new Set([
  'storage', 'webui', 'setup', 'logger', 'script-manager', 'emulators', 'games', 'execution', 'general', 'devices',
  'settings', 'appearance', 'home', 'scripts', 'plans', 'scheduler', 'history', 'plugins', 'market',
  'data-management', 'auth', 'notification-center', 'hmr',
])

const officialScope = '@auto-mas/'
const legacyScope = '@auto-masc/'
const legacyWebhook = `${legacyScope}notifications`

export function canonicalBuiltinPackageName(name: string) {
  if (name === legacyWebhook) return builtinPackageName('notifications')
  return name.startsWith(legacyScope) ? officialScope + name.slice(legacyScope.length) : name
}

export function shortBuiltinPackageName(name: string) {
  const canonical = canonicalBuiltinPackageName(name)
  return canonical.startsWith(officialScope) ? canonical.slice(officialScope.length) : canonical
}

export function builtinPluginId(name: string) {
  const canonical = canonicalBuiltinPackageName(name)
  return [...Object.keys(builtinSources), 'hmr'].find(id => builtinPackageName(id) === canonical)
}

export function builtinPackageName(id: string) {
  const slug = id === 'notifications' ? 'notification-webhook' : `${adapters.has(id) ? 'adapter-' : ''}${id}`
  return officialScope + slug
}

export function builtinPackageNames(id: string) {
  const name = builtinPackageName(id)
  const names = [name, legacyScope + name.slice(officialScope.length)]
  if (id === 'notifications') names.push(legacyWebhook)
  return names
}
