<script setup lang="ts">
import { ElAlert, ElButton, ElInput, ElInputNumber, ElSwitch } from 'element-plus'
import { computed, ref, shallowRef, watch } from 'vue'
import { errorMessage, query } from '../api'

type Scalar = boolean | number | string
type TaskField = { key: string; label: string; kind: 'boolean' | 'number' | 'string'; value: Scalar; min?: number; max?: number }
type Task = { index: number; label: string; fields: TaskField[]; note?: string }
type Template = { name: string; revision: string; tasks: Task[] }
type Changes = Record<string, Record<string, Scalar>>

const props = defineProps<{ scriptId: string; task?: string; modelValue?: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; validity: [valid: boolean] }>()
const taskTemplate = shallowRef<Template>()
const reading = ref(false)
const requestError = ref('')
const refresh = ref(0)

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function scalar(value: unknown): value is Scalar {
  return typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number' && Number.isFinite(value)
}

const draft = computed(() => {
  const text = props.modelValue?.trim()
  if (!text) return
  try {
    const parsed: unknown = JSON.parse(text)
    if (!record(parsed) || typeof parsed.revision !== 'string' || !parsed.revision || !record(parsed.changes)) return null
    const changes: Changes = {}
    for (const [index, entry] of Object.entries(parsed.changes)) {
      if (!/^(?:0|[1-9]\d*)$/u.test(index) || !Number.isSafeInteger(Number(index)) || !record(entry)) return null
      const fields: Record<string, Scalar> = Object.create(null)
      for (const [key, value] of Object.entries(entry)) {
        if (!key || !scalar(value)) return null
        fields[key] = value
      }
      if (Object.keys(fields).length) changes[index] = fields
    }
    return { revision: parsed.revision, changes }
  } catch {
    return null
  }
})

function validFieldValue(field: TaskField, value: Scalar) {
  if (typeof value !== field.kind) return false
  return typeof value !== 'number' || (Number.isFinite(value)
    && (field.min === undefined || value >= field.min) && (field.max === undefined || value <= field.max))
}

const blockingReason = computed(() => {
  const overrides = draft.value
  if (overrides === null) return '已保存的任务覆盖格式无效。请清除后重新编辑。'
  const template = taskTemplate.value
  if (!overrides || !template || !Object.keys(overrides.changes).length) return ''
  if (template.revision !== overrides.revision) return '任务模板已变化。请清除旧覆盖后重新编辑。'
  for (const [index, values] of Object.entries(overrides.changes)) {
    const task = template.tasks.find(item => item.index === Number(index))
    for (const [key, value] of Object.entries(values)) {
      const field = task?.fields.find(item => item.key === key)
      if (!field || !validFieldValue(field, value)) return '已保存的任务覆盖包含当前模板不支持的值。请清除后重新编辑。'
    }
  }
  return ''
})
const activeChanges = computed(() => blockingReason.value ? {} : draft.value?.changes ?? {})
const canEdit = computed(() => !reading.value && !requestError.value && !blockingReason.value)
watch(() => !blockingReason.value, valid => emit('validity', valid), { immediate: true })

watch(() => [props.scriptId, props.task?.trim(), refresh.value] as const, async ([scriptId, task], previous, cleanup) => {
  const request = new AbortController()
  cleanup(() => request.abort())
  if (previous?.[0] !== scriptId || previous?.[1] !== task) taskTemplate.value = undefined
  requestError.value = ''
  reading.value = !!scriptId
  if (!scriptId) return
  try {
    const result = await query('maa.task.settings', { scriptId, ...(task && { task }) }, request.signal)
    if (request.signal.aborted) return
    if (result && (!record(result) || typeof result.name !== 'string' || typeof result.revision !== 'string' || !Array.isArray(result.tasks))) {
      requestError.value = '无法读取 MAA 任务模板。'
      return
    }
    taskTemplate.value = result ? result as Template : undefined
  } catch (cause) {
    if (!request.signal.aborted) requestError.value = errorMessage(cause)
  } finally {
    if (!request.signal.aborted) reading.value = false
  }
}, { immediate: true })

function overridden(task: Task, field: TaskField) {
  return Object.hasOwn(activeChanges.value[task.index] ?? {}, field.key)
}

function fieldValue(task: Task, field: TaskField) {
  return overridden(task, field) ? activeChanges.value[task.index][field.key] : field.value
}

function updateField(task: Task, field: TaskField, next?: Scalar) {
  const template = taskTemplate.value
  if (!template || !canEdit.value || (next !== undefined && !validFieldValue(field, next))) return
  const changes: Changes = { ...activeChanges.value }
  const values: Record<string, Scalar> = Object.assign(Object.create(null), changes[task.index])
  if (next === undefined || next === field.value) delete values[field.key]
  else values[field.key] = next
  if (Object.keys(values).length) changes[task.index] = values
  else delete changes[task.index]
  emit('update:modelValue', Object.keys(changes).length ? JSON.stringify({ revision: template.revision, changes }) : '')
}

function formatValue(value: Scalar) {
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  return String(value) || '空'
}
</script>

<template>
  <section class="maa-overrides" role="region" aria-label="MAA 任务设置" :aria-busy="reading">
    <div class="maa-overrides-header">
      <div>
        <strong v-if="taskTemplate" class="maa-template-name">{{ taskTemplate.name }}</strong>
        <p class="maa-overrides-hint">改动只应用到此账号的运行。</p>
      </div>
      <div class="maa-overrides-actions">
        <ElButton link native-type="button" :disabled="reading || !scriptId" @click="refresh++">刷新模板</ElButton>
        <ElButton v-if="modelValue?.trim()" link native-type="button" @click="emit('update:modelValue', '')">清除全部覆盖</ElButton>
      </div>
    </div>
    <ElAlert v-if="blockingReason" type="warning" :title="blockingReason" :closable="false" show-icon />
    <ElAlert v-if="requestError" type="error" :title="requestError" :closable="false" show-icon />
    <p v-else-if="reading" class="maa-overrides-hint" role="status">正在读取 MAA 任务模板…</p>
    <p v-else-if="!taskTemplate" class="maa-overrides-hint">当前没有可用的 MAA 任务模板。</p>
    <p v-else-if="!taskTemplate.tasks.length" class="maa-overrides-hint">当前模板没有可编辑的任务。</p>
    <div v-if="taskTemplate?.tasks.length && !requestError" class="maa-task-list">
      <details v-for="task in taskTemplate.tasks" :key="task.index" class="maa-task">
        <summary>{{ task.label }}</summary>
        <p v-if="task.note" class="maa-overrides-hint">{{ task.note }}</p>
        <div v-if="task.fields.length" class="maa-task-fields">
          <div v-for="field in task.fields" :key="field.key" class="maa-task-field">
            <span>{{ field.label }}</span>
            <ElSwitch v-if="field.kind === 'boolean'" :aria-label="field.label" :model-value="fieldValue(task, field) === true"
              :disabled="!canEdit" @update:model-value="value => updateField(task, field, value)" />
            <ElInputNumber v-else-if="field.kind === 'number'" :aria-label="field.label" :model-value="Number(fieldValue(task, field))"
              :min="field.min" :max="field.max" :disabled="!canEdit" controls-position="right" @update:model-value="value => updateField(task, field, value)" />
            <ElInput v-else :aria-label="field.label" :model-value="String(fieldValue(task, field))"
              :disabled="!canEdit" @update:model-value="value => updateField(task, field, value)" />
            <div class="maa-task-inheritance">
              <span>{{ overridden(task, field) ? '账号覆盖' : '继承模板' }} · 模板值 {{ formatValue(field.value) }}</span>
              <ElButton v-if="overridden(task, field)" link size="small" native-type="button" :disabled="!canEdit"
                :aria-label="`恢复继承${field.label}`" @click="updateField(task, field)">恢复继承</ElButton>
            </div>
          </div>
        </div>
      </details>
    </div>
  </section>
</template>

<style scoped>
.maa-overrides { display: grid; gap: 10px; width: 100%; }
.maa-overrides-header,.maa-overrides-actions,.maa-task-inheritance { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 9px; }
.maa-overrides-header { justify-content: space-between; }
.maa-template-name { overflow-wrap: anywhere; }
.maa-overrides-actions :deep(.el-button + .el-button) { margin-left: 0; }
.maa-overrides-hint,.maa-task-inheritance { color: var(--mas-muted); font-size: 12px; margin: 0; }
.maa-task-list { border: 1px solid var(--mas-border); border-radius: 8px; }
.maa-task { padding: 8px 12px; }
.maa-task + .maa-task { border-top: 1px solid var(--mas-border); }
.maa-task summary { color: var(--mas-text); cursor: pointer; font-weight: 600; }
.maa-task > p,.maa-task-fields { margin-top: 8px; }
.maa-task-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr)); gap: 10px 16px; }
.maa-task-field { display: grid; align-content: start; justify-items: start; gap: 5px; min-width: 0; }
.maa-task-field :deep(.el-input-number) { max-width: 100%; }
.maa-task-inheritance { min-height: 24px; overflow-wrap: anywhere; }
</style>
