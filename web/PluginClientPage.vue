<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { act, query, type Page } from './api'

const props = defineProps<{ entry: string; page: Page; refresh: number }>()
const emit = defineEmits<{ navigate: [href: string]; changed: [] }>()
const host = ref<HTMLElement>()
const error = ref('')
const loading = ref(true)
const lifetime = new AbortController()

const context = {
  get page() { return props.page },
  get refresh() { return props.refresh },
  signal: lifetime.signal,
  query: (id: string, input?: unknown) => query(id, input, lifetime.signal),
  act: (id: string, input?: unknown) => {
    lifetime.signal.throwIfAborted()
    return act(id, input)
  },
  navigate: (href: string) => { if (!lifetime.signal.aborted) emit('navigate', href) },
  changed: () => { if (!lifetime.signal.aborted) emit('changed') },
}
type View = { update?(): void | Promise<void>; dispose?(): void }
type Mount = (element: HTMLElement, context: typeof context) => void | View | (() => void) | Promise<void | View | (() => void)>
let view: View | undefined

onMounted(async () => {
  try {
    if (!props.entry.startsWith('/api/ui/v1/views/')) throw new Error('无效的页面模块')
    const { mount } = await import(/* @vite-ignore */ props.entry) as { mount?: Mount }
    if (lifetime.signal.aborted || !host.value) return
    if (typeof mount !== 'function') throw new Error('插件页面模块缺少 mount 导出')
    const revision = props.refresh
    const result = await mount(host.value, context)
    view = typeof result === 'function' ? { dispose: result } : result || undefined
    if (lifetime.signal.aborted) view?.dispose?.()
    else if (revision !== props.refresh) await view?.update?.()
  } catch (cause) {
    if (!lifetime.signal.aborted) error.value = cause instanceof Error ? cause.message : '无法加载插件页面'
  } finally {
    loading.value = false
  }
})

watch(() => props.refresh, async () => {
  if (!view?.update) return
  try {
    await view.update()
    if (!lifetime.signal.aborted) error.value = ''
  } catch (cause) {
    if (!lifetime.signal.aborted) error.value = cause instanceof Error ? cause.message : '无法刷新插件页面'
  }
})
onBeforeUnmount(() => {
  lifetime.abort()
  view?.dispose?.()
})
</script>

<template>
  <section :aria-busy="loading">
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <p v-else-if="loading" role="status">正在加载插件页面…</p>
    <div ref="host" />
  </section>
</template>
