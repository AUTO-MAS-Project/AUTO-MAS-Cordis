<script setup lang="ts">
import { VideoPause } from '@element-plus/icons-vue'
import { computed, ref, watch } from 'vue'
import { act, errorMessage, query } from '../api'
import LogViewer from '../LogViewer.vue'
import { formatRunDate } from './historyPresentation'
import { usePageList } from './usePageList'
import { workflowHref, workflowStates, type WorkflowRun } from './workflow-model'
import './management.css'

const props = defineProps<{ id: string; refresh: number }>()
const emit = defineEmits<{ changed: [] }>()
const run = ref<WorkflowRun>()
const loading = ref(true)
const loadError = ref('')
const stopError = ref('')
const stopping = ref(false)
const refreshRun = ref(0)
const inspectedId = ref('')
const inspected = computed(() =>
  run.value?.steps.find(step => step.nodeId === inspectedId.value) ??
  run.value?.steps.find(step => step.status === 'running') ??
  run.value?.steps.findLast(step => step.runId || step.error) ?? run.value?.steps[0],
)
const logInput = computed(() => ({ id: inspected.value?.runId }))
const logs = usePageList<string>(() => logInput.value.id ? 'runs.logs' : undefined, () => props.refresh + refreshRun.value, () => logInput.value)

watch([() => props.id, () => props.refresh, refreshRun], async ([id], _, onCleanup) => {
  const request = new AbortController()
  onCleanup(() => request.abort())
  try {
    const result = await query('workflows.run', { id }, request.signal) as WorkflowRun
    if (!request.signal.aborted) {
      run.value = result
      loadError.value = ''
      if (result.status !== 'running') stopping.value = false
    }
  } catch (error) {
    if (!request.signal.aborted) loadError.value = errorMessage(error)
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}, { immediate: true })

async function stopRun() {
  if (stopping.value) return
  stopping.value = true
  stopError.value = ''
  try {
    await act('workflows.stop', { id: props.id })
    refreshRun.value++
    emit('changed')
  } catch (error) {
    stopError.value = errorMessage(error)
    stopping.value = false
  }
}
</script>

<template>
  <div class="workflow-run-detail">
    <el-alert v-if="loadError || stopError" :title="stopError || loadError" type="error" :closable="false" show-icon />
    <p v-if="loading && !run" class="management-empty" role="status">正在读取运行记录…</p>
    <template v-if="run">
      <section class="management-panel" aria-label="工作流执行记录">
        <header class="management-heading">
          <div class="management-heading-actions">
            <h2>{{ run.name }}</h2>
            <el-tag :type="workflowStates[run.status].type">{{ workflowStates[run.status].label }}</el-tag>
          </div>
          <div class="management-actions">
            <el-button tag="a" size="small" :href="workflowHref(run.workflowId)">打开工作流</el-button>
            <el-button v-if="run.status === 'running'" type="danger" plain :icon="VideoPause" :loading="stopping" @click="stopRun">
              {{ stopping ? '正在停止' : '停止工作流' }}
            </el-button>
          </div>
        </header>
        <dl class="workflow-run-meta">
          <div><dt>定义版本</dt><dd>{{ run.revision }}</dd></div>
          <div><dt>触发方式</dt><dd>{{ run.trigger === 'daily' ? '定时' : '手动' }}</dd></div>
          <div><dt>开始时间</dt><dd><time :datetime="run.started">{{ formatRunDate(run.started) }}</time></dd></div>
          <div v-if="run.finished"><dt>结束时间</dt><dd><time :datetime="run.finished">{{ formatRunDate(run.finished) }}</time></dd></div>
        </dl>
        <p v-if="run.error" class="workflow-run-error">{{ run.error }}</p>
      </section>

      <div class="workflow-node-results">
        <section class="management-panel" aria-label="节点状态">
          <header class="management-heading"><h2>节点状态</h2></header>
          <ol v-if="run.steps.length" class="workflow-result-steps">
            <li v-for="step in run.steps" :key="step.nodeId">
              <button type="button" :aria-pressed="inspected?.nodeId === step.nodeId" @click="inspectedId = step.nodeId">
                <span>{{ step.label }}</span>
                <el-tag :type="workflowStates[step.status].type" size="small">{{ workflowStates[step.status].label }}</el-tag>
              </button>
            </li>
          </ol>
          <p v-else class="management-empty">没有节点开始执行。</p>
        </section>

        <section class="management-panel workflow-result-detail" aria-label="节点详情">
          <header class="management-heading">
            <h2>{{ inspected?.label ?? '节点详情' }}</h2>
            <el-button v-if="inspected?.runId" tag="a" size="small" :href="`/history/run/${encodeURIComponent(inspected.runId)}`">查看任务记录</el-button>
          </header>
          <template v-if="inspected">
            <p v-if="inspected.error" class="workflow-run-error">{{ inspected.error }}</p>
            <div v-if="inspected.input !== undefined" class="workflow-result-section">
              <h3>节点输入</h3>
              <pre class="management-log" tabindex="0" aria-label="节点输入"><code>{{ JSON.stringify(inspected.input, null, 2) }}</code></pre>
            </div>
            <div v-if="inspected.output !== undefined" class="workflow-result-section">
              <h3>节点输出</h3>
              <pre class="management-log" tabindex="0" aria-label="节点输出"><code>{{ JSON.stringify(inspected.output, null, 2) }}</code></pre>
            </div>
            <div class="workflow-result-section">
              <h3>节点日志</h3>
              <el-alert v-if="logs.error.value" :title="logs.error.value" type="error" :closable="false" />
              <LogViewer v-else-if="logs.rows.value.length" class="workflow-node-log" :lines="logs.rows.value" label="节点日志" />
              <p v-else class="management-empty">{{ logs.loading.value ? '正在读取日志…' : '暂无节点日志。' }}</p>
            </div>
          </template>
          <p v-else class="management-empty">尚无节点记录可查看。</p>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.workflow-run-detail { display: grid; gap: 15px; min-width: 0; }
.workflow-run-meta { display: flex; flex-wrap: wrap; gap: 10px 24px; margin: 0; padding: 0 18px 17px; font-size: 13px; }
.workflow-run-meta div { display: grid; gap: 5px; }
.workflow-run-meta dt { color: var(--mas-muted); }
.workflow-run-meta dd { margin: 0; }
.workflow-run-error { margin: 0; padding: 10px 18px; color: var(--mas-danger); overflow-wrap: anywhere; font-size: 13px; }
.workflow-node-results { display: grid; grid-template-columns: minmax(200px, 1fr) minmax(0, 2fr); gap: 14px; align-items: start; }
.workflow-result-steps { margin: 0; padding: 0; list-style: none; }
.workflow-result-steps button {
  display: flex; width: 100%; align-items: center; justify-content: space-between; gap: 8px; min-height: 44px; padding: 8px 14px;
  border: 0; border-top: 1px solid var(--mas-border); background: var(--mas-surface); color: var(--mas-text); text-align: left; cursor: pointer;
}
.workflow-result-steps button[aria-pressed='true'], .workflow-result-steps button:hover { background: var(--mas-selected); }
.workflow-result-steps button:focus-visible { outline-offset: -3px; }
.workflow-result-steps span { min-width: 0; overflow-wrap: anywhere; }
.workflow-result-detail h2 { overflow-wrap: anywhere; }
.workflow-result-section { padding: 0 14px 14px; }
.workflow-result-section h3 { margin: 0 0 7px; font-size: 13px; }
.workflow-result-section .management-log { max-height: 350px; border-radius: 7px; }
.workflow-node-log { border-radius: 7px; }
.workflow-result-section .management-empty { border: 1px solid var(--mas-border); border-radius: 7px; }
@media (max-width: 850px) { .workflow-node-results { grid-template-columns: minmax(0, 1fr); } }
</style>
