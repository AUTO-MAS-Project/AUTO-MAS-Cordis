<script setup lang="ts">
import { CirclePlus, Delete, VideoPlay } from '@element-plus/icons-vue'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { act, errorMessage } from '../api'
import WorkflowCanvas from './WorkflowCanvas.vue'
import { newWorkflowNode, weekdays, workflowNodeName, type Workflow, type WorkflowBranch, type WorkflowNode, type WorkflowSources } from './workflow-model'
import './management.css'
import './workflow.css'

const props = defineProps<{ workflow: Workflow; sources: WorkflowSources; running: boolean; starting: boolean }>()
const emit = defineEmits<{ saved: [workflow: Workflow]; run: [id: string] }>()
const draft = ref<Workflow>(props.workflow)
const literalInputs = ref<Record<string, string>>({})
const timesText = ref('')
const baseline = ref('')
const selectedId = ref('')
const saveError = ref('')
const graphError = ref('')
const saving = ref(false)
let disposed = false
const selected = computed(() => draft.value.nodes.find(node => node.id === selectedId.value))
const selectedScript = computed(() => props.sources.scripts.find(script => script.id === selected.value?.scriptId))
const selectedPublished = computed(() => props.sources.published.find(node => node.id === selected.value?.nodeId))
const canUseInput = computed(() => selected.value?.kind === 'published' || selectedScript.value?.adapter === 'node-module')
const dirty = computed(() => draftKey() !== baseline.value)
const stale = computed(() => draft.value.id && draft.value.revision !== props.workflow.revision)

function draftKey() {
  return JSON.stringify([draft.value, literalInputs.value, timesText.value])
}

function resetEditor(workflow: Workflow) {
  draft.value = JSON.parse(JSON.stringify(workflow)) as Workflow
  literalInputs.value = Object.fromEntries(workflow.nodes.flatMap(node => node.input?.kind === 'literal'
    ? [[node.id, JSON.stringify(node.input.value, null, 2)]] : []))
  timesText.value = workflow.schedule?.times.join('，') ?? ''
  selectedId.value = workflow.nodes.some(node => node.id === selectedId.value) ? selectedId.value : workflow.entry
  graphError.value = ''
  saveError.value = ''
  baseline.value = draftKey()
}

resetEditor(props.workflow)
watch(() => props.workflow, workflow => {
  if (!dirty.value || draft.value.id !== workflow.id) resetEditor(workflow)
})
onScopeDispose(() => { disposed = true })

function addNode() {
  const node = newWorkflowNode(draft.value.nodes.length)
  draft.value.nodes.push(node)
  draft.value.entry ||= node.id
  selectedId.value = node.id
  graphError.value = ''
}

function removeSelected() {
  const node = selected.value
  if (!node) return
  const remaining = draft.value.nodes.filter(candidate => candidate.id !== node.id)
  for (const candidate of remaining) {
    if (candidate.success === node.id) delete candidate.success
    if (candidate.failure === node.id) delete candidate.failure
    if (candidate.input?.kind === 'output' && candidate.input.nodeId === node.id) delete candidate.input
  }
  draft.value.nodes = remaining
  if (draft.value.entry === node.id) draft.value.entry = remaining[0]?.id ?? ''
  delete literalInputs.value[node.id]
  selectedId.value = draft.value.entry
  graphError.value = ''
}

function moveNode(id: string, position: WorkflowNode['position']) {
  const node = draft.value.nodes.find(candidate => candidate.id === id)
  if (node) node.position = { x: Math.round(position.x), y: Math.round(position.y) }
}

function setEdge(source: string, branch: WorkflowBranch, target: string) {
  const node = draft.value.nodes.find(candidate => candidate.id === source)
  if (!node) return
  graphError.value = ''
  if (!target) {
    delete node[branch]
    return
  }
  const todo = [target]
  const visited = new Set<string>()
  while (todo.length) {
    const id = todo.pop()!
    if (id === source) {
      graphError.value = '这条连线会形成循环。'
      return
    }
    if (visited.has(id)) continue
    visited.add(id)
    const next = draft.value.nodes.find(candidate => candidate.id === id)
    if (next?.success) todo.push(next.success)
    if (next?.failure) todo.push(next.failure)
  }
  node[branch] = target
  selectedId.value = source
}

const selectValue = (event: Event) => (event.currentTarget as HTMLSelectElement).value

function setBranch(node: WorkflowNode, branch: WorkflowBranch, event: Event) {
  const target = selectValue(event)
  setEdge(node.id, branch, target)
  if (graphError.value) (event.currentTarget as HTMLSelectElement).value = node[branch] ?? ''
}

function setKind(node: WorkflowNode, event: Event) {
  node.kind = selectValue(event) === 'published' ? 'published' : 'script'
  delete node.scriptId
  delete node.accountId
  delete node.nodeId
  delete node.version
  delete node.input
}

function setScript(node: WorkflowNode, event: Event) {
  node.scriptId = selectValue(event) || undefined
  delete node.accountId
  if (props.sources.scripts.find(script => script.id === node.scriptId)?.adapter !== 'node-module') delete node.input
}

function setPublished(node: WorkflowNode, event: Event) {
  node.nodeId = selectValue(event) || undefined
  const versions = props.sources.published.find(candidate => candidate.id === node.nodeId)?.versions
  node.version = versions?.length ? Math.max(...versions) : undefined
}

function setInput(node: WorkflowNode, event: Event) {
  const kind = selectValue(event)
  if (kind === 'literal') {
    node.input = { kind: 'literal', value: {} }
    literalInputs.value[node.id] ??= '{}'
  } else if (kind === 'output') node.input = { kind: 'output', nodeId: '', pointer: '' }
  else delete node.input
}

function addSchedule() {
  draft.value.schedule = { times: [], weekdays: [] }
}

function setScheduleEnabled(event: Event) {
  if (draft.value.schedule) draft.value.schedule.enabled = (event.currentTarget as HTMLInputElement).checked
}

function removeSchedule() {
  delete draft.value.schedule
  timesText.value = ''
}

function buildPayload(): Workflow | undefined {
  const workflow = JSON.parse(JSON.stringify(draft.value)) as Workflow
  if (workflow.schedule) workflow.schedule.times = timesText.value.trim().split(/[\s,，、]+/).filter(Boolean)
  for (const node of workflow.nodes) {
    if (node.input?.kind !== 'literal') continue
    try {
      node.input.value = JSON.parse(literalInputs.value[node.id] ?? '{}')
    } catch {
      selectedId.value = node.id
      saveError.value = `${workflowNodeName(node)}的输入必须是有效的 JSON。`
      return undefined
    }
  }
  return workflow
}

async function save() {
  if (saving.value || stale.value) return
  saveError.value = ''
  const workflow = buildPayload()
  if (!workflow) return
  saving.value = true
  try {
    const result = await act('workflows.save', { workflow }) as Workflow
    if (disposed) return
    resetEditor(result)
    emit('saved', result)
  } catch (error) {
    saveError.value = errorMessage(error)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="workflow-editor management-panel" aria-label="工作流编辑器" @submit.prevent="save">
    <header class="management-heading">
      <div class="management-heading-actions">
        <h2>工作流定义</h2>
        <span v-if="draft.revision" class="management-count">版本 {{ draft.revision }}</span>
        <span v-if="dirty" class="workflow-unsaved" role="status">有未保存的修改</span>
      </div>
      <div class="management-actions">
        <el-button type="primary" native-type="submit" :loading="saving" :disabled="!!stale || !dirty">保存工作流</el-button>
        <el-button v-if="draft.id" :icon="VideoPlay" :loading="starting" :disabled="dirty || running || saving" @click="emit('run', draft.id)">
          {{ running ? '运行中' : '运行工作流' }}
        </el-button>
      </div>
    </header>

    <div class="workflow-editor-body" :inert="saving">
      <el-alert v-if="saveError" :title="saveError" type="error" :closable="false" show-icon />
      <el-alert v-if="stale" title="服务器上已有新版本。读取已保存的版本后再编辑。" type="warning" :closable="false" show-icon>
        <el-button size="small" @click="resetEditor(workflow)">读取已保存版本</el-button>
      </el-alert>
      <div class="workflow-definition-fields">
        <label class="workflow-field">
          <span>工作流名称</span>
          <input v-model="draft.name" type="text" required maxlength="180" />
        </label>
        <label class="workflow-field">
          <span>起始节点</span>
          <select v-model="draft.entry" aria-label="起始节点" required :disabled="!draft.nodes.length">
            <option value="" disabled>选择起始节点</option>
            <option v-for="node in draft.nodes" :key="node.id" :value="node.id">{{ workflowNodeName(node) }}</option>
          </select>
        </label>
      </div>

      <div class="workflow-editor-grid">
        <div class="workflow-diagram">
          <div class="workflow-diagram-toolbar">
            <h3>流程画布</h3>
            <el-button size="small" :icon="CirclePlus" :disabled="draft.nodes.length >= 100" @click="addNode">添加节点</el-button>
          </div>
          <el-alert v-if="graphError" :title="graphError" type="warning" :closable="false" show-icon />
          <WorkflowCanvas :nodes="draft.nodes" :entry="draft.entry" :selected="selectedId"
            @select="selectedId = $event" @move="moveNode" @connect="setEdge" />
        </div>

        <section class="workflow-inspector" data-mas-surface="inset" aria-label="节点属性">
          <h3>节点属性</h3>
          <template v-if="selected">
            <label class="workflow-field">
              <span>选择节点</span>
              <select v-model="selectedId" aria-label="选择节点">
                <option v-for="node in draft.nodes" :key="node.id" :value="node.id">{{ workflowNodeName(node) }}</option>
              </select>
            </label>
            <label class="workflow-field">
              <span>节点名称</span>
              <input v-model="selected.label" type="text" required maxlength="180" />
            </label>
            <label class="workflow-field">
              <span>节点类型</span>
              <select :value="selected.kind" aria-label="节点类型" @change="setKind(selected, $event)">
                <option value="script">托管任务</option>
                <option value="published" :disabled="!sources.published.length && selected.kind !== 'published'">已发布节点</option>
              </select>
            </label>
            <template v-if="selected.kind === 'script'">
              <label class="workflow-field">
                <span>托管任务</span>
                <select :value="selected.scriptId ?? ''" aria-label="托管任务" required @change="setScript(selected, $event)">
                  <option value="" disabled>选择托管</option>
                  <option v-if="selected.scriptId && !selectedScript" :value="selected.scriptId" disabled>当前托管不可用</option>
                  <option v-for="script in sources.scripts" :key="script.id" :value="script.id">{{ script.name }}</option>
                </select>
              </label>
              <label v-if="selectedScript?.requiresAccount || selectedScript?.accounts.length" class="workflow-field">
                <span>执行账号</span>
                <select v-model="selected.accountId" aria-label="执行账号" :required="selectedScript.requiresAccount">
                  <option :value="undefined" :disabled="selectedScript.requiresAccount">{{ selectedScript.requiresAccount ? '选择账号' : '默认配置' }}</option>
                  <option v-if="selected.accountId && !selectedScript.accounts.some(account => account.id === selected?.accountId)"
                    :value="selected.accountId" disabled>当前账号不可用</option>
                  <option v-for="account in selectedScript.accounts" :key="account.id" :value="account.id">{{ account.name }}</option>
                </select>
              </label>
            </template>
            <template v-else>
              <label class="workflow-field">
                <span>已发布节点</span>
                <select :value="selected.nodeId ?? ''" aria-label="已发布节点" required @change="setPublished(selected, $event)">
                  <option value="" disabled>选择已发布节点</option>
                  <option v-if="selected.nodeId && !selectedPublished" :value="selected.nodeId" disabled>当前节点不可用</option>
                  <option v-for="node in sources.published" :key="node.id" :value="node.id">{{ node.name }}</option>
                </select>
              </label>
              <label class="workflow-field">
                <span>发布版本</span>
                <select v-model="selected.version" aria-label="发布版本" required>
                  <option :value="undefined" disabled>选择版本</option>
                  <option v-if="selected.version !== undefined && !selectedPublished?.versions.includes(selected.version)"
                    :value="selected.version" disabled>版本 {{ selected.version }} 不可用</option>
                  <option v-for="version in selectedPublished?.versions" :key="version" :value="version">版本 {{ version }}</option>
                </select>
              </label>
            </template>

            <template v-if="canUseInput">
              <label class="workflow-field">
                <span>节点输入</span>
                <select :value="selected.input?.kind ?? ''" aria-label="节点输入" @change="setInput(selected, $event)">
                  <option value="">使用默认输入</option>
                  <option value="literal">固定 JSON</option>
                  <option value="output">上游节点输出</option>
                </select>
              </label>
              <label v-if="selected.input?.kind === 'literal'" class="workflow-field">
                <span>输入 JSON</span>
                <textarea v-model="literalInputs[selected.id]" spellcheck="false" rows="4" />
              </label>
              <template v-else-if="selected.input?.kind === 'output'">
                <label class="workflow-field">
                  <span>上游节点</span>
                  <select v-model="selected.input.nodeId" aria-label="上游节点" required>
                    <option value="" disabled>选择上游节点</option>
                    <option v-for="node in draft.nodes.filter(node => node.id !== selected?.id)" :key="node.id" :value="node.id">{{ workflowNodeName(node) }}</option>
                  </select>
                </label>
                <label class="workflow-field">
                  <span>JSON Pointer</span>
                  <input v-model="selected.input.pointer" type="text" placeholder="留空使用完整输出，或填写 /result" spellcheck="false" />
                </label>
              </template>
            </template>

            <label v-for="branch in (['success', 'failure'] as const)" :key="branch" class="workflow-field">
              <span>{{ branch === 'success' ? '成功后' : '失败后' }}</span>
              <select :value="selected[branch] ?? ''" :aria-label="branch === 'success' ? '成功后' : '失败后'" @change="setBranch(selected, branch, $event)">
                <option value="">结束工作流</option>
                <option v-for="node in draft.nodes.filter(node => node.id !== selected?.id)" :key="node.id" :value="node.id">{{ workflowNodeName(node) }}</option>
              </select>
            </label>
            <el-button class="workflow-remove-node" size="small" type="danger" plain :icon="Delete" @click="removeSelected">删除节点</el-button>
          </template>
          <p v-else class="workflow-inspector-empty">选择画布上的节点以编辑属性。</p>
        </section>
      </div>

      <section class="workflow-schedule" data-mas-surface="inset" aria-label="定时规则">
        <div class="workflow-diagram-toolbar">
          <h3>定时规则</h3>
          <el-button v-if="!draft.schedule" size="small" :icon="CirclePlus" @click="addSchedule">添加定时规则</el-button>
          <el-button v-else size="small" plain @click="removeSchedule">移除定时规则</el-button>
        </div>
        <template v-if="draft.schedule">
          <label class="workflow-check">
            <input type="checkbox" :checked="draft.schedule.enabled !== false" @change="setScheduleEnabled" />启用定时执行
          </label>
          <label class="workflow-field">
            <span>执行时刻</span>
            <input v-model="timesText" type="text" placeholder="09:00，18:30" required />
          </label>
          <fieldset class="workflow-weekdays">
            <legend>执行星期</legend>
            <label v-for="day in weekdays" :key="day.value" class="workflow-check">
              <input v-model="draft.schedule.weekdays" type="checkbox" :value="day.value" />{{ day.label }}
            </label>
            <small>未选择时每天执行，使用后端本地时间。</small>
          </fieldset>
        </template>
      </section>
    </div>
  </form>
</template>
