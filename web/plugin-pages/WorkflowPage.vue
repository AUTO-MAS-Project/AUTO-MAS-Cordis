<script setup lang="ts">
import { ArrowRight, CirclePlus, Connection, VideoPlay } from '@element-plus/icons-vue'
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { act, errorMessage, query, type Page } from '../api'
import WorkflowEditor from './WorkflowEditor.vue'
import WorkflowRunPage from './WorkflowRunPage.vue'
import { formatRunDate } from './historyPresentation'
import { usePageList } from './usePageList'
import { newWorkflow, workflowHref, workflowRoot, workflowRunHref, workflowStates, type Workflow, type WorkflowRun, type WorkflowSources } from './workflow-model'
import './management.css'
import './workflow.css'

const props = defineProps<{ page: Page; refresh: number }>()
const emit = defineEmits<{ changed: []; navigate: [href: string] }>()
const suffix = computed(() => props.page.path?.slice(workflowRoot.length).split('/').filter(Boolean) ?? [])
const runId = computed(() => suffix.value[0] === 'runs' ? suffix.value[1] : undefined)
const creating = computed(() => suffix.value[0] === 'new')
const workflowId = computed(() => runId.value || creating.value ? undefined : suffix.value[0])
const editing = computed(() => creating.value || Boolean(workflowId.value))
const workflow = shallowRef<Workflow>()
const sources = shallowRef<WorkflowSources>({ scripts: [], published: [] })
const workflowError = ref('')
const sourcesError = ref('')
const startingId = ref('')
const startError = ref('')
const refresh = () => props.refresh
const runInput = computed(() => workflowId.value ? { workflowId: workflowId.value } : undefined)
const definitions = usePageList<Workflow>(() => !editing.value && !runId.value ? 'workflows.list' : undefined, refresh)
const history = usePageList<WorkflowRun>(() => !creating.value && !runId.value ? 'workflows.runs' : undefined, refresh, () => runInput.value)
const running = computed(() => new Set(history.rows.value.filter(run => run.status === 'running').map(run => run.workflowId)))
let disposed = false

watch([workflowId, creating, refresh], async ([id, create], previous, onCleanup) => {
  if (!id) {
    if (create && (!workflow.value || previous?.[1] !== create)) workflow.value = newWorkflow()
    return
  }
  const request = new AbortController()
  onCleanup(() => request.abort())
  try {
    const result = await query('workflows.get', { id }, request.signal) as Workflow
    if (!request.signal.aborted) {
      workflow.value = result
      workflowError.value = ''
    }
  } catch (error) {
    if (!request.signal.aborted) workflowError.value = errorMessage(error)
  }
}, { immediate: true })

watch([editing, refresh], async ([open], _, onCleanup) => {
  if (!open) return
  const request = new AbortController()
  onCleanup(() => request.abort())
  try {
    const result = await query('workflows.sources', undefined, request.signal) as WorkflowSources
    if (!request.signal.aborted) {
      sources.value = result
      sourcesError.value = ''
    }
  } catch (error) {
    if (!request.signal.aborted) sourcesError.value = errorMessage(error)
  }
}, { immediate: true })

onScopeDispose(() => { disposed = true })

function saved(result: Workflow) {
  workflow.value = result
  emit('changed')
  if (creating.value) emit('navigate', workflowHref(result.id))
}

async function startWorkflow(id: string) {
  if (startingId.value || running.value.has(id)) return
  startError.value = ''
  startingId.value = id
  try {
    const result = await act('workflows.start', { id }) as { id: string }
    if (disposed) return
    emit('changed')
    emit('navigate', workflowRunHref(result.id))
  } catch (error) {
    startError.value = errorMessage(error)
  } finally {
    startingId.value = ''
  }
}
</script>

<template>
  <WorkflowRunPage v-if="runId" :id="runId" :refresh="props.refresh" @changed="emit('changed')" />
  <div v-else class="workflow-page">
    <el-alert v-if="startError || workflowError || sourcesError" :title="startError || workflowError || sourcesError" type="error" :closable="false" show-icon />
    <template v-if="editing">
      <WorkflowEditor v-if="workflow" :workflow="workflow" :sources="sources"
        :running="running.has(workflow.id)" :starting="startingId === workflow.id && !!workflow.id"
        @saved="saved" @run="startWorkflow" />
      <p v-else-if="!workflowError" class="management-empty" role="status">正在读取工作流…</p>
    </template>
    <section v-else class="management-panel" aria-label="工作流列表">
      <header class="management-heading">
        <div class="management-heading-actions">
          <h2>工作流列表</h2>
          <span v-if="definitions.rows.value.length" class="management-count">{{ definitions.rows.value.length }} 项</span>
        </div>
        <a class="management-action management-action-primary" :href="`${workflowRoot}/new`"><CirclePlus aria-hidden="true" />新建工作流</a>
      </header>
      <el-alert v-if="definitions.error.value" :title="definitions.error.value" type="error" :closable="false" class="management-error" />
      <ul v-if="definitions.rows.value.length" class="workflow-list">
        <li v-for="item in definitions.rows.value" :key="item.id">
          <div class="workflow-item-copy">
            <span class="management-icon" aria-hidden="true"><Connection /></span>
            <div>
              <h3><a :href="workflowHref(item.id)">{{ item.name }}</a></h3>
              <p>
                {{ item.nodes.length }} 个节点 · 版本 {{ item.revision }}
                <template v-if="item.schedule"> · {{ item.schedule.enabled === false ? '定时已停用' : '定时' }} {{ item.schedule.times.join('、') }}</template>
              </p>
            </div>
          </div>
          <div class="management-actions">
            <a class="management-action" :href="workflowHref(item.id)">编辑</a>
            <el-button size="small" type="primary" plain :icon="VideoPlay" :loading="startingId === item.id" :disabled="running.has(item.id)" @click="startWorkflow(item.id)">
              {{ running.has(item.id) ? '运行中' : '运行' }}
            </el-button>
          </div>
        </li>
      </ul>
      <p v-else-if="!definitions.error.value" class="management-empty">
        {{ definitions.loading.value ? '正在读取工作流…' : '暂无工作流。' }}
      </p>
    </section>

    <section v-if="!creating" class="management-panel" aria-label="工作流运行历史">
      <header class="management-heading"><h2>工作流运行历史</h2></header>
      <el-alert v-if="history.error.value" :title="history.error.value" type="error" :closable="false" class="management-error" />
      <ul v-if="history.rows.value.length" class="workflow-list workflow-history-list">
        <li v-for="run in history.rows.value" :key="run.id">
          <div>
            <h3><a :href="workflowRunHref(run.id)">{{ run.name }}</a></h3>
            <p><time :datetime="run.started">{{ formatRunDate(run.started) }}</time> · 版本 {{ run.revision }} · {{ run.trigger === 'daily' ? '定时' : '手动' }}</p>
          </div>
          <div class="management-actions">
            <el-tag :type="workflowStates[run.status].type" size="small">{{ workflowStates[run.status].label }}</el-tag>
            <a :href="workflowRunHref(run.id)" class="management-action">查看运行<ArrowRight aria-hidden="true" /></a>
          </div>
        </li>
      </ul>
      <p v-else-if="!history.error.value" class="management-empty">{{ history.loading.value ? '正在读取历史…' : '暂无工作流运行记录。' }}</p>
    </section>
  </div>
</template>
