<script setup lang="ts">
import { nextTick, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { Search, VideoPause, VideoPlay } from '@element-plus/icons-vue'
import { errorMessage, query, type Page } from '../api'

const labels = { debug: '调试', info: '信息', warn: '警告', error: '错误' } as const
type Level = keyof typeof labels
type Entry = { id: number; time: string; level: Level; source: string; text: string }
type LogBatch = { entries: Entry[]; cursor: number; reset?: boolean }

const props = defineProps<{ page: Page; refresh: number }>()
const level = ref<Level | ''>('')
const search = ref('')
const appliedSearch = ref('')
const entries = shallowRef<Entry[]>([])
const error = ref('')
const loading = ref(false)
const paused = ref(false)
const follow = ref(true)
const logContent = ref<HTMLElement>()
const maxVisibleEntries = 1000
let cursor: number | undefined
let pending: AbortController | undefined
let refreshQueued = false

const timestamp = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  fractionalSecondDigits: 3, hourCycle: 'h23',
})

function formatTime(value: string) {
  const time = Date.parse(value)
  return Number.isFinite(time) ? timestamp.format(time) : value
}

function stopRequest() {
  pending?.abort()
  pending = undefined
  refreshQueued = false
  loading.value = false
}

async function readEntries() {
  if (pending) {
    refreshQueued = true
    return
  }
  const request = new AbortController()
  pending = request
  const after = cursor
  loading.value = true
  try {
    const batch = await query('logger.entries', {
      level: level.value || undefined,
      search: appliedSearch.value || undefined,
      after,
    }, request.signal) as LogBatch
    if (request.signal.aborted) return
    cursor = batch.cursor
    if (after === undefined || batch.reset) entries.value = batch.entries.slice(-maxVisibleEntries)
    else if (batch.entries.length) entries.value = [...entries.value, ...batch.entries].slice(-maxVisibleEntries)
    error.value = ''
  } catch (cause) {
    if (!request.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (pending === request) {
      pending = undefined
      loading.value = false
      if (refreshQueued) {
        refreshQueued = false
        if (!paused.value) void readEntries()
      }
    }
  }
}

function togglePause() {
  paused.value = !paused.value
  if (paused.value) stopRequest()
  else void readEntries()
}

watch(search, (value, _, onCleanup) => {
  const timer = window.setTimeout(() => { appliedSearch.value = value.trim() }, 250)
  onCleanup(() => window.clearTimeout(timer))
})

watch([level, appliedSearch], () => {
  stopRequest()
  cursor = undefined
  entries.value = []
  error.value = ''
  void readEntries()
}, { immediate: true })

watch(() => props.refresh, () => { if (!paused.value) void readEntries() })
watch([entries, follow], async () => {
  await nextTick()
  if (follow.value && logContent.value) logContent.value.scrollTop = logContent.value.scrollHeight
})
onScopeDispose(stopRequest)
</script>

<template>
  <div class="logger-page">
    <div class="logger-toolbar" role="search" aria-label="日志筛选">
      <el-input v-model="search" :prefix-icon="Search" clearable aria-label="搜索日志" placeholder="搜索记录来源或消息" />
      <select v-model="level" aria-label="日志级别">
        <option value="">全部级别</option>
        <option v-for="(label, value) in labels" :key="value" :value="value">{{ label }}</option>
      </select>
      <el-button class="logger-pause" :icon="paused ? VideoPlay : VideoPause" @click="togglePause">
        {{ paused ? '继续刷新' : '暂停刷新' }}
      </el-button>
    </div>

    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon>
      <el-button type="danger" link @click="readEntries">重试</el-button>
    </el-alert>

    <section class="logger-console" aria-labelledby="logger-output-title">
      <header class="logger-console-header">
        <div class="logger-heading">
          <h2 id="logger-output-title">日志输出</h2>
          <span class="logger-count">{{ entries.length }} 条</span>
        </div>
        <div class="logger-controls">
          <span class="logger-live" :class="{ 'logger-paused': paused }" role="status">
            {{ paused ? '已暂停' : '实时更新' }}
          </span>
          <label class="logger-follow"><input v-model="follow" type="checkbox" />自动滚动</label>
        </div>
      </header>

      <div ref="logContent" class="logger-output" role="region" tabindex="0" aria-label="日志内容" :aria-busy="loading && !entries.length">
        <ol v-if="entries.length" class="logger-entries">
          <li v-for="entry in entries" :key="entry.id" class="logger-line">
            <time :datetime="entry.time" :title="entry.time">{{ formatTime(entry.time) }}</time>
            <span class="logger-level" :data-level="entry.level">{{ labels[entry.level] }}</span>
            <span class="logger-source">{{ entry.source }}</span>
            <span class="logger-message">{{ entry.text }}</span>
          </li>
        </ol>
        <p v-else-if="loading" class="logger-empty">正在读取日志…</p>
        <p v-else-if="!error" class="logger-empty">{{ level || appliedSearch ? '没有符合筛选条件的日志。' : '暂无日志。' }}</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.logger-page { display: grid; gap: 15px; min-width: 0; }
.logger-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 13px;
  border: 1px solid var(--mas-border);
  border-radius: 12px;
  background: var(--mas-surface);
}
.logger-toolbar .el-input { flex: 1 1 230px; min-width: 0; max-width: 420px; }
.logger-toolbar select {
  min-height: 34px;
  padding: 4px 9px;
  border: 1px solid var(--mas-border);
  border-radius: 8px;
  background: var(--mas-surface);
  color: var(--mas-text);
  font: inherit;
  font-size: 13px;
}
.logger-toolbar .logger-pause { margin-inline-start: auto; }
.logger-console { min-width: 0; overflow: hidden; border: 1px solid var(--mas-console-border); border-radius: 13px; background: var(--mas-console); color: var(--mas-console-text); }
.logger-console-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 54px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--mas-console-border);
  background: var(--mas-console-chrome);
}
.logger-heading, .logger-controls, .logger-follow, .logger-live { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.logger-heading h2 { font-size: 15px; }
.logger-controls { gap: 14px; }
.logger-count, .logger-controls { color: var(--mas-console-muted); font-size: 12px; }
.logger-live::before { width: 7px; height: 7px; border-radius: 50%; background: var(--mas-console-success); content: ''; }
.logger-paused::before { background: var(--mas-console-muted); }
.logger-follow input { margin: 0; accent-color: var(--mas-primary); }
.logger-output { min-height: 260px; max-height: clamp(300px, calc(100dvh - 304px), 680px); overflow-y: auto; }
.logger-output:focus-visible { outline: 2px solid var(--mas-console-accent); outline-offset: -2px; }
.logger-entries { margin: 0; padding: 4px 0; list-style: none; font: 12px/1.6 'Cascadia Mono', Consolas, 'SFMono-Regular', monospace; }
.logger-line {
  display: grid;
  grid-template-columns: 19ch 5ch minmax(10ch, 19ch) minmax(0, 1fr);
  align-items: start;
  gap: 5px 12px;
  padding: 7px 16px;
  overflow-wrap: anywhere;
}
.logger-line + .logger-line { border-top: 1px solid color-mix(in srgb, var(--mas-console-border) 66%, var(--mas-console)); }
.logger-line time, .logger-source { color: var(--mas-console-muted); }
.logger-line time { font-variant-numeric: tabular-nums; }
.logger-level {
  justify-self: start;
  padding: 0 5px;
  border-radius: 4px;
  background: color-mix(in srgb, currentColor 13%, transparent);
  color: var(--mas-console-muted);
  font-weight: 600;
  white-space: nowrap;
}
.logger-level[data-level='info'] { color: var(--mas-console-accent); }
.logger-level[data-level='warn'] { color: color-mix(in srgb, var(--mas-warning) 45%, var(--mas-console-text)); }
.logger-level[data-level='error'] { color: var(--mas-console-danger); }
.logger-message { min-width: 0; white-space: pre-wrap; }
.logger-empty { padding: 23px 16px; color: var(--mas-console-muted); font-size: 13px; }

@media (max-width: 780px) {
  .logger-line { grid-template-columns: 19ch auto minmax(0, 1fr); }
  .logger-message { grid-column: 1 / -1; }
}
@media (max-width: 480px) {
  .logger-toolbar .el-input { flex-basis: 100%; max-width: none; }
  .logger-console-header, .logger-line { padding-inline: 12px; }
  .logger-line { column-gap: 8px; }
}
</style>
