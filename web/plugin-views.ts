import { defineAsyncComponent, type Component } from 'vue'

const targets = defineAsyncComponent(() => import('./plugin-pages/TargetsPage.vue'))

export const pluginViews = new Map<string, Component>([
  ['builtin:setup', defineAsyncComponent(() => import('./plugin-pages/SetupPage.vue'))],
  ['builtin:scheduler', defineAsyncComponent(() => import('./plugin-pages/SchedulerPage.vue'))],
  ['builtin:queue-editor', defineAsyncComponent(() => import('./plugin-pages/QueueEditorPage.vue'))],
  ['builtin:notification-qqbot', defineAsyncComponent(() => import('./plugin-pages/QqBotPage.vue'))],
  ['builtin:community-gacha', defineAsyncComponent(() => import('./plugin-pages/CommunityGachaPage.vue'))],
  ['builtin:workflows', defineAsyncComponent(() => import('./plugin-pages/WorkflowPage.vue'))],
  ['builtin:blockly', defineAsyncComponent(() => import('./plugin-pages/BlocklyPage.vue'))],
  ['builtin:scripts', defineAsyncComponent(() => import('./plugin-pages/ScriptsPage.vue'))],
  ['builtin:emulators', targets],
  ['builtin:games', targets],
  ['builtin:plans', defineAsyncComponent(() => import('./plugin-pages/PlansPage.vue'))],
  ['builtin:history', defineAsyncComponent(() => import('./plugin-pages/HistoryPage.vue'))],
  ['builtin:history-run', defineAsyncComponent(() => import('./plugin-pages/HistoryRunPage.vue'))],
  ['builtin:market', defineAsyncComponent(() => import('./plugin-pages/MarketPage.vue'))],
  ['builtin:logger', defineAsyncComponent(() => import('./plugin-pages/LoggerPage.vue'))],
  ['builtin:community', defineAsyncComponent(() => import('./plugin-pages/CommunityPage.vue'))],
  ['builtin:community-qr', defineAsyncComponent(() => import('./plugin-pages/CommunityQrPage.vue'))],
  ['builtin:community-sms', defineAsyncComponent(() => import('./plugin-pages/CommunitySmsPage.vue'))],
  ['builtin:community-calendar', defineAsyncComponent(() => import('./plugin-pages/CommunityCalendarPage.vue'))],
  ['builtin:community-archives', defineAsyncComponent(() => import('./plugin-pages/CommunityArchivesPage.vue'))],
  ['builtin:community-endfield', defineAsyncComponent(() => import('./plugin-pages/CommunityEndfieldPage.vue'))],
])
