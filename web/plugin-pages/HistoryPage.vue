<script setup lang="ts">
import { computed, ref } from 'vue'
import { Search } from '@element-plus/icons-vue'
import type { Page } from '../api'
import { formatRunDate, runStatuses, type RunStatus, type RunSummary } from './historyPresentation'
import { usePageList } from './usePageList'
import './management.css'

const props = defineProps<{ page: Page; refresh: number }>()
const { rows, loading, error } = usePageList<RunSummary>(() => 'history.list', () => props.refresh)
const keyword = ref('')
const status = ref<RunStatus>()
const selectedId = ref('')
const runs = computed(() => {
  const term = keyword.value.trim().toLowerCase()
  return rows.value.filter(run => (!status.value || run.status === status.value) && (!term || run.name.toLowerCase().includes(term)))
})
const selected = computed(() => runs.value.find(run => run.id === selectedId.value) ?? runs.value[0])
const selectedRunId = computed(() => selected.value?.id)
const logInput = computed(() => selectedRunId.value ? { id: selectedRunId.value } : undefined)
const { rows: lines, loading: logsLoading, error: logsError } = usePageList<string>(
  () => selectedRunId.value ? 'runs.logs' : undefined, () => props.refresh, () => logInput.value,
)
const detailHref = (id: string) => `/history/run/${encodeURIComponent(id)}`
</script>

<template>
  <div class="history-layout">
    <section class="management-panel" aria-label="历史记录" :aria-busy="loading && !rows.length">
      <header class="management-heading">
        <div class="management-heading-actions">
          <h2>历史记录</h2>
          <span class="management-count">{{ runs.length }} 条</span>
        </div>
        <div v-if="rows.length" class="history-filters">
          <el-input v-model="keyword" :prefix-icon="Search" clearable aria-label="筛选运行名称" placeholder="搜索运行名称" />
          <el-select v-model="status" clearable aria-label="筛选运行状态" placeholder="全部状态">
            <el-option v-for="(option, value) in runStatuses" :key="value" :value="value" :label="option.label" />
          </el-select>
        </div>
      </header>
      <el-alert v-if="error" :title="error" type="error" :closable="false" class="management-error" />
      <table v-if="runs.length" class="history-table" aria-label="运行记录">
        <thead><tr><th scope="col">运行名称</th><th scope="col">状态</th><th scope="col">开始时间</th><th scope="col">操作</th></tr></thead>
        <tbody>
          <tr v-for="run in runs" :key="run.id" :class="{ 'history-current': selected?.id === run.id }">
            <th scope="row">
              <button type="button" class="history-run-name" :aria-pressed="selected?.id === run.id" @click="selectedId = run.id">
                {{ run.name }}
              </button>
            </th>
            <td><el-tag size="small" :type="runStatuses[run.status]?.type ?? 'info'">{{ runStatuses[run.status]?.label ?? run.status }}</el-tag></td>
            <td class="history-date"><time :datetime="run.started">{{ formatRunDate(run.started) }}</time></td>
            <td class="history-actions"><a :href="detailHref(run.id)" class="management-action">查看详情</a></td>
          </tr>
        </tbody>
      </table>
      <p v-else-if="!error" class="management-empty">{{ loading ? '正在加载历史记录…' : rows.length ? '没有符合条件的运行记录。' : '暂无运行记录。' }}</p>
    </section>

    <section v-if="selected" class="management-panel history-preview" aria-label="任务日志" :aria-busy="logsLoading && !lines.length">
      <header class="management-heading"><h2>任务日志</h2></header>
      <div class="history-preview-meta">
        <strong>{{ selected.name }}</strong>
        <span v-if="selected.finished">结束时间 <time :datetime="selected.finished">{{ formatRunDate(selected.finished) }}</time></span>
        <p v-if="selected.error" class="history-run-error">{{ selected.error }}</p>
      </div>
      <el-alert v-if="logsError" :title="logsError" type="error" :closable="false" class="management-error" />
      <pre v-else-if="lines.length" class="management-log" tabindex="0" aria-label="日志内容"><code>{{ lines.join('\n') }}</code></pre>
      <p v-else class="management-empty">{{ logsLoading ? '正在加载日志…' : '暂无日志。' }}</p>
    </section>
  </div>
</template>

<style scoped>
.history-layout { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); align-items: start; gap: 15px; }
.history-filters { display: grid; grid-template-columns: minmax(120px, 1fr) minmax(100px, 120px); gap: 8px; flex: 1 0 230px; max-width: 370px; }
.history-filters .el-input { width: 100%; }
.history-table { width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; }
.history-table th, .history-table td { border-top: 1px solid var(--line); padding: 6px 9px; }
.history-table td:first-child, .history-table th:first-child { padding-left: 18px; }
.history-table td:last-child, .history-table th:last-child { padding-right: 18px; }
.history-table thead { background: var(--mas-subtle); color: var(--muted); }
.history-table thead th { padding-block: 9px; font-weight: 600; white-space: nowrap; }
.history-current { background: var(--mas-hover); }
.history-run-name {
  padding: 4px 0;
  border: none;
  background: none;
  color: inherit;
  font-weight: 600;
  line-height: 1.45;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.history-run-name:hover, .history-run-name[aria-pressed='true'] { color: var(--el-color-primary); }
.history-date { color: var(--muted); }
.history-actions { white-space: nowrap; }
.history-preview-meta { display: grid; gap: 7px; padding: 0 18px 13px; font-size: 13px; overflow-wrap: anywhere; }
.history-preview-meta > span { color: var(--muted); }
.history-run-error { color: var(--mas-danger); }
@media (max-width: 1120px) {
  .history-layout { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .history-table th, .history-table td { padding-inline: 5px; }
  .history-table td:first-child, .history-table th:first-child { padding-left: 10px; }
  .history-table td:last-child, .history-table th:last-child { padding-right: 10px; }
}
</style>
