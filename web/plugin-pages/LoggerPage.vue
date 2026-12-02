<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { Search, VideoPause, VideoPlay } from '@element-plus/icons-vue'
import LogViewer from '../LogViewer.vue'
import { errorMessage, query, type Page } from '../api'

const labels = { debug: '调试', info: '信息', warn: '警告', error: '错误' } as const
type Level = keyof typeof labels
const levelColors: Record<Level, number> = { debug: 90, info: 94, warn: 93, error: 91 }
type Entry = { id: number; time: string; level: Level; source: string; text: string; ansiText?: string }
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

const lines = computed(() => entries.value.map(entry =>
  `\x1b[90m${formatTime(entry.time)}\x1b[0m  \x1b[${levelColors[entry.level]}m${labels[entry.level]}\x1b[0m  \x1b[90m${entry.source}\x1b[0m  ${entry.ansiText ?? entry.text}\x1b[0m`,
))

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
      <el-button type="danger" plain size="small" @click="readEntries">重试</el-button>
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

      <div class="logger-output" role="region" aria-label="日志内容" :aria-busy="loading && !entries.length">
        <LogViewer v-if="lines.length" :lines="lines" :auto-scroll="follow" label="系统日志内容" />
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
.logger-output { min-height: 260px; --log-view-height: clamp(260px, calc(100dvh - 304px), 680px); }
.logger-empty { padding: 23px 16px; color: var(--mas-console-muted); font-size: 13px; }

@media (max-width: 480px) {
  .logger-toolbar .el-input { flex-basis: 100%; max-width: none; }
  .logger-console-header { padding-inline: 12px; }
}
</style>
