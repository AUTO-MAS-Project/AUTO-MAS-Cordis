<script setup lang="ts">
import { ElStep, ElSteps } from 'element-plus'
import 'element-plus/es/components/step/style/css'
import 'element-plus/es/components/steps/style/css'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Component } from 'vue'
import { act, errorMessage, query } from '../api'
import type { AppearanceSnapshot, ThemePreview } from '../theme'
import SetupAppearance from './SetupAppearance.vue'
import SetupComponents from './SetupComponents.vue'
import SetupLicense from './SetupLicense.vue'
import SetupMigration from './SetupMigration.vue'
import type { SetupAdvance, SetupFlow } from './setup-wizard'

const props = defineProps<{ refresh: number; appearance?: AppearanceSnapshot; railCollapsed: boolean }>()
const emit = defineEmits<{ finished: []; layout: [collapsed: boolean]; themePreview: [preview?: ThemePreview] }>()
const views = new Map<string, Component>([
  ['license', SetupLicense], ['components', SetupComponents], ['appearance', SetupAppearance], ['migration', SetupMigration],
])

const flow = shallowRef<SetupFlow>()
const advancing = ref(false)
const loading = ref(false)
const error = ref('')
const stepBody = ref<HTMLElement>()
const active = computed(() => flow.value?.steps.findIndex(step => step.id === flow.value?.currentStep) ?? -1)
const view = computed(() => flow.value?.currentStep ? views.get(flow.value.currentStep) : undefined)

let request: AbortController | undefined
let disposed = false

function display(next: SetupFlow) {
  if (next.initialized) emit('finished')
  else flow.value = next
}

async function loadFlow() {
  if (advancing.value || disposed) return
  request?.abort()
  const controller = request = new AbortController()
  loading.value = true
  try {
    const value = await query('setup.flow', undefined, controller.signal) as SetupFlow
    if (!controller.signal.aborted) display(value)
  } catch (cause) {
    if (!controller.signal.aborted && !flow.value) error.value = errorMessage(cause)
  } finally {
    if (request === controller) loading.value = false
  }
}

async function advance(input: SetupAdvance) {
  if (advancing.value || flow.value?.currentStep !== input.step || disposed) return
  request?.abort()
  advancing.value = true
  error.value = ''
  try {
    const next = await act('setup.advance', input) as SetupFlow
    if (disposed) return
    if (input.step === 'appearance') emit('layout', input.railCollapsed)
    display(next)
    if (!next.initialized) {
      await nextTick()
      stepBody.value?.focus()
    }
  } catch (cause) {
    if (!disposed) error.value = errorMessage(cause)
  } finally {
    advancing.value = false
  }
}

watch(() => props.refresh, () => void loadFlow())
onMounted(loadFlow)
onBeforeUnmount(() => { disposed = true; request?.abort() })
</script>

<template>
  <main class="setup-shell" aria-labelledby="setup-title">
    <div class="setup-frame">
      <header class="setup-header">
        <img src="/masc-avatar.jpg" alt="" />
        <h1 id="setup-title">初始化 AUTO-MASC</h1>
      </header>
      <ElSteps v-if="flow && active >= 0" class="setup-steps" :active="active" finish-status="success" align-center aria-label="初始化步骤">
        <ElStep v-for="step in flow.steps" :key="step.id" :title="step.title" />
      </ElSteps>
      <ElAlert v-if="error" :title="error" type="error" :closable="false" show-icon />
      <section ref="stepBody" class="setup-step" tabindex="-1" :aria-busy="advancing || !flow && loading">
        <component :is="view" v-if="flow && view && active >= 0" :key="flow.currentStep" :flow="flow" :advancing="advancing"
          :refresh="refresh" :appearance="appearance" :rail-collapsed="railCollapsed" @advance="advance" @theme-preview="emit('themePreview', $event)" />
        <ElAlert v-else-if="flow" title="当前控制台无法显示此初始化步骤。" type="error" :closable="false" show-icon />
        <p v-else-if="loading" role="status" class="setup-empty">正在读取初始化状态…</p>
        <el-button v-else @click="error = ''; loadFlow()">重新读取初始化状态</el-button>
      </section>
    </div>
  </main>
</template>

<style scoped>
.setup-shell { display: grid; min-height: 100dvh; justify-items: center; align-items: start; padding: clamp(20px, 6vh, 66px) 14px 30px; }
.setup-frame { display: grid; gap: 22px; width: min(100%, 52rem); padding: clamp(16px, 4vw, 36px); border: 1px solid var(--line); border-radius: 18px; background: var(--mas-surface); }
.setup-header { display: flex; justify-content: center; align-items: center; gap: 12px; text-align: center; }
.setup-header img { width: 39px; height: 39px; border-radius: 10px; }
.setup-header h1 { font-size: clamp(19px, 4.5vw, 26px); line-height: 1.25; }
.setup-steps { width: 100%; }
.setup-steps :deep(.el-step__title) { font-size: clamp(11px, 2.4vw, 14px); line-height: 1.45; word-break: break-word; }
.setup-step { display: grid; min-width: 0; gap: 14px; }
.setup-step:focus { outline: none; }
.setup-empty { padding: 10px; text-align: center; color: var(--muted); }
@media (max-width: 460px) { .setup-frame { gap: 16px; } }
</style>
