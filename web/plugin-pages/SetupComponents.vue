<script setup lang="ts">
import { ElProgress } from 'element-plus'
import 'element-plus/es/components/progress/style/css'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { SetupPreview, SetupStatus, SetupStatusItem } from '../../server/setup'
import { act, errorMessage, query } from '../api'
import { desktop } from '../desktop'
import type { SetupStepEvents, SetupStepProps } from './setup-wizard'
import './management.css'

type Status = SetupStatus & { canRestart: boolean }

const props = defineProps<SetupStepProps>()
const emit = defineEmits<SetupStepEvents>()
const phaseLabel: Record<SetupStatus['phase'], string> = {
  idle: '等待选择清单', downloading: '正在下载组件', validating: '正在验证组件和配置', committing: '正在保存安装结果',
  'pending-restart': '已暂存，等待重启', ready: '组件已就绪', failed: '安装失败', cancelled: '已取消安装', skipped: '等待安装组件',
}
const stateLabel: Record<NonNullable<SetupStatusItem['state']>, string> = {
  waiting: '等待处理', downloading: '正在下载', staged: '已暂存', ready: '已就绪', failed: '失败',
}
const configLabel = { none: '无配置', import: '导入配置', preserve: '保留现有配置' }
const status = shallowRef<Status>()
const preview = shallowRef<SetupPreview>()
const selectedFile = shallowRef<File>()
const defaultSelected = ref(false)
const fileInput = ref<HTMLInputElement>()
const registryChoice = ref<'profile' | 'public' | 'custom'>('profile')
const registry = ref('')
const busy = ref('')
const error = ref('')
const statusError = ref('')
const restarting = ref(false)

const running = computed(() => status.value && ['downloading', 'validating', 'committing'].includes(status.value.phase))
const pendingRestart = computed(() => status.value?.restartRequired === true)
const ready = computed(() => status.value?.phase === 'ready')
const canChoose = computed(() => !!status.value && !running.value && !pendingRestart.value && !ready.value)
const canRetry = computed(() => defaultSelected.value || !!selectedFile.value)
const activity = computed(() => status.value && status.value.phase !== 'idle' && status.value.phase !== 'skipped' &&
  (running.value || pendingRestart.value || !preview.value) ? status.value : undefined)
const completed = computed(() => activity.value?.items.filter(item => item.state === 'staged' || item.state === 'ready').length ?? 0)
const installationProgress = computed(() => Math.round(100 * completed.value / (activity.value?.items.length || 1)))

let disposed = false
let statusRequest: AbortController | undefined
let pollTimer: ReturnType<typeof setTimeout> | undefined

async function loadStatus() {
  if (disposed) return
  clearTimeout(pollTimer)
  statusRequest?.abort()
  const request = statusRequest = new AbortController()
  try {
    const result = await query('setup.status', undefined, request.signal) as Status
    if (request.signal.aborted) return
    status.value = result
    statusError.value = ''
    if (!result.restartRequired) restarting.value = false
    if (result.restartRequired) {
      selectedFile.value = undefined
      defaultSelected.value = false
    }
  } catch (cause) {
    if (!request.signal.aborted && !pendingRestart.value) statusError.value = errorMessage(cause)
  } finally {
    if (statusRequest === request && !request.signal.aborted && (running.value || pendingRestart.value)) {
      pollTimer = setTimeout(() => void loadStatus(), running.value ? 850 : 3500)
    }
  }
}

async function withAction(name: string, execute: () => Promise<void>) {
  if (busy.value || props.advancing || disposed) return
  busy.value = name
  error.value = ''
  try { await execute() }
  catch (cause) { if (!disposed) error.value = errorMessage(cause) }
  finally { busy.value = '' }
}

function selectFile(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  preview.value = undefined
  selectedFile.value = undefined
  defaultSelected.value = false
  if (!/\.ya?ml$/iu.test(file.name)) {
    error.value = '请选择 .yml 或 .yaml 文件。'
    return
  }
  if (file.size > 256 * 1024) {
    error.value = '请选择不超过 256 KiB 的 YAML 初始化清单。'
    return
  }
  selectedFile.value = file
  void previewSelection()
}

function useDefault() {
  selectedFile.value = undefined
  void previewSelection()
}

function previewSelection() {
  preview.value = undefined
  return withAction('preview', async () => {
    const file = selectedFile.value
    const yaml = file && await file.text()
    const source = registryChoice.value === 'public' ? 'https://registry.npmjs.org/' : registryChoice.value === 'custom' ? registry.value.trim() : ''
    if (registryChoice.value === 'custom' && !source) {
      error.value = '请输入 HTTPS npm 镜像地址。'
      return
    }
    const result = await act('setup.preview', { ...(file ? { yaml } : {}), ...(source ? { registry: source } : {}) }) as SetupPreview
    if (!disposed) {
      preview.value = result
      defaultSelected.value = !file
    }
  })
}

function downloadDefault() {
  return withAction('download', async () => {
    const { yaml } = await query('setup.default') as { yaml: string }
    if (disposed) return
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([yaml], { type: 'application/yaml;charset=utf-8' }))
    link.download = 'auto-mas.yml'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  })
}

function start() {
  if (!preview.value?.canApply || !canChoose.value) return
  const previewId = preview.value.id
  return withAction('start', async () => {
    await act('setup.start', { previewId })
    preview.value = undefined
    await loadStatus()
  })
}

function cancel() {
  return withAction('cancel', async () => {
    await act('setup.cancel')
    await loadStatus()
  })
}

function restart() {
  return withAction('restart', async () => {
    if (!status.value?.canRestart || !await desktop?.restart?.()) {
      error.value = '暂时无法重启，请在后台任务结束后重试。'
      return
    }
    restarting.value = true
  })
}

watch([registryChoice, registry], () => { preview.value = undefined })
watch(() => props.refresh, () => void loadStatus())
onMounted(loadStatus)
onBeforeUnmount(() => {
  disposed = true
  statusRequest?.abort()
  clearTimeout(pollTimer)
})
</script>

<template>
  <el-alert v-if="error || statusError" :title="error || statusError" type="error" :closable="false" show-icon />
  <div v-if="!status && !statusError" class="management-panel management-empty" role="status">正在读取初始化状态…</div>
  <div v-if="!status && statusError" class="management-actions">
    <el-button @click="loadStatus">重新连接</el-button>
  </div>

  <section v-if="canChoose" class="management-panel setup-section" aria-labelledby="setup-source-title">
    <h2 id="setup-source-title">安装清单</h2>
    <p>使用随包的默认清单，或选择自己的 YAML，预览将安装的插件和配置。</p>
    <el-form class="setup-registry" label-position="top" @submit.prevent="previewSelection">
      <el-form-item label="npm 源">
        <el-select v-model="registryChoice" aria-label="npm 源" :disabled="!!busy">
          <el-option value="profile" label="清单指定源（默认使用 npm 官方）" />
          <el-option value="public" label="npm 官方" />
          <el-option value="custom" label="自定义 HTTPS 镜像" />
        </el-select>
      </el-form-item>
      <el-form-item v-if="registryChoice === 'custom'" label="镜像地址">
        <el-input v-model="registry" aria-label="镜像地址" placeholder="https://" :disabled="!!busy" />
      </el-form-item>
    </el-form>
    <input ref="fileInput" type="file" accept=".yml,.yaml,application/yaml,text/yaml,text/x-yaml" hidden @change="selectFile" />
    <div class="management-actions">
      <el-button :disabled="!!busy" :loading="busy === 'preview' && !selectedFile" @click="useDefault">预览默认清单</el-button>
      <el-button :disabled="!!busy" @click="fileInput?.click()">选择 YAML 文件</el-button>
      <el-button :disabled="!!busy" :loading="busy === 'download'" @click="downloadDefault">下载默认清单</el-button>
    </div>
    <div v-if="selectedFile" class="setup-file management-actions">
      <span>{{ selectedFile.name }}</span>
      <el-button v-if="!preview" link :loading="busy === 'preview'" :disabled="!!busy" @click="previewSelection">预览所选清单</el-button>
    </div>
  </section>

  <section v-if="preview && canChoose" class="management-panel setup-section" aria-labelledby="setup-preview-title">
    <h2 id="setup-preview-title">安装预览</h2>
    <p class="setup-origin">npm 来源 {{ preview.registry }}</p>
    <ul class="setup-items">
      <li v-for="item in preview.items" :key="item.id" class="setup-item">
        <div>
          <strong>{{ item.name }}</strong><span class="setup-version">{{ item.version }}</span>
          <p v-if="item.issue || item.unavailable" :class="{ 'setup-issue': item.issue }">{{ item.issue || item.unavailable }}</p>
        </div>
        <div class="setup-tags">
          <el-tag size="small" :type="item.action === 'download' ? 'primary' : 'info'">{{ item.action === 'download' ? '下载' : '复用' }}</el-tag>
          <el-tag size="small" :type="item.enabled ? 'success' : 'info'">{{ item.enabled ? '启用' : '停用' }}</el-tag>
          <el-tag v-if="item.config !== 'none'" size="small" type="info">{{ configLabel[item.config] }}</el-tag>
        </div>
      </li>
    </ul>
    <div class="management-actions">
      <el-button type="primary" :disabled="!!busy || !preview.canApply" :loading="busy === 'start'" @click="start">确认安装</el-button>
    </div>
  </section>

  <section v-if="activity" class="management-panel setup-section" aria-labelledby="setup-status-title">
    <h2 id="setup-status-title">{{ running ? '安装进度' : '安装结果' }}</h2>
    <div class="setup-progress" role="status" aria-live="polite">
      <strong>{{ phaseLabel[activity.phase] }}</strong>
      <span v-if="running && activity.items.length">{{ completed }} / {{ activity.items.length }}</span>
    </div>
    <el-progress v-if="running && activity.items.length" :percentage="installationProgress" aria-label="插件暂存进度" />
    <el-alert v-if="activity.error" :title="activity.error" type="error" :closable="false" show-icon />
    <p v-if="activity.registry" class="setup-origin">npm 来源 {{ activity.registry }}</p>
    <ul v-if="activity.items.length" class="setup-items">
      <li v-for="item in activity.items" :key="item.id" class="setup-item">
        <div>
          <strong>{{ item.name }}</strong><span class="setup-version">{{ item.version }}</span>
          <p v-if="item.message || item.issue || item.unavailable" :class="{ 'setup-issue': item.state === 'failed' }">
            {{ item.message || item.issue || item.unavailable }}
          </p>
        </div>
        <div class="setup-tags">
          <el-tag v-if="item.state" size="small" :type="item.state === 'failed' ? 'danger' : item.state === 'ready' ? 'success' : 'info'">{{ stateLabel[item.state] }}</el-tag>
          <el-tag v-if="activity.phase === 'ready'" size="small" :type="item.enabled ? 'success' : 'info'">{{ item.enabled ? '启用' : '停用' }}</el-tag>
        </div>
      </li>
    </ul>
    <div v-if="running || pendingRestart || activity.phase === 'failed' || activity.phase === 'cancelled'" class="management-actions">
      <el-button v-if="running && activity.phase !== 'committing'" :disabled="!!busy" :loading="busy === 'cancel'" @click="cancel">取消安装</el-button>
      <el-button v-else-if="pendingRestart && activity.canRestart && desktop?.restart" type="primary" :disabled="!!busy || restarting"
        :loading="busy === 'restart' || restarting" @click="restart">{{ restarting ? '正在重启' : '重启桌面客户端' }}</el-button>
      <p v-else-if="pendingRestart">请重启后端以加载已暂存的插件。</p>
      <el-button v-else-if="canRetry && (activity.phase === 'failed' || activity.phase === 'cancelled')" :disabled="!!busy"
        :loading="busy === 'preview'" @click="previewSelection">重新预览并重试</el-button>
      <p v-else-if="activity.phase === 'failed' || activity.phase === 'cancelled'">重新选择清单以继续安装。</p>
    </div>
  </section>

  <div v-if="ready" class="setup-step-actions">
    <el-button type="primary" :loading="advancing" @click="emit('advance', { step: 'components' })">继续</el-button>
  </div>
</template>

<style scoped>
.setup-section { display: grid; gap: 14px; padding: 18px; }
.setup-section h2 { margin: 0; font-size: 16px; }
.setup-section p { margin: 0; color: var(--muted); line-height: 1.55; overflow-wrap: anywhere; }
.setup-registry { width: min(100%, 27rem); }
.setup-registry :deep(.el-form-item:last-child) { margin-bottom: 0; }
.setup-file { min-width: 0; overflow-wrap: anywhere; color: var(--muted); }
.setup-origin { overflow-wrap: anywhere; }
.setup-items { margin: 0; padding: 0; list-style: none; border: 1px solid var(--line); border-radius: 8px; }
.setup-item { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 7px 14px; padding: 10px 12px; }
.setup-item + .setup-item { border-top: 1px solid var(--line); }
.setup-item strong { font-size: 13px; overflow-wrap: anywhere; }
.setup-item p { margin-top: 4px; font-size: 13px; }
.setup-item .setup-issue { color: var(--el-color-danger); }
.setup-version { margin-left: 7px; color: var(--muted); font-family: var(--el-font-family-monospace, monospace); font-size: 12px; }
.setup-tags, .setup-progress { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.setup-progress { justify-content: space-between; }
.setup-step-actions { display: flex; justify-content: flex-end; }
</style>
