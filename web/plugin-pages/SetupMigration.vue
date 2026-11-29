<script setup lang="ts">
import { ElCheckbox, ElRadio, ElRadioGroup } from 'element-plus'
import 'element-plus/es/components/checkbox/style/css'
import 'element-plus/es/components/radio/style/css'
import 'element-plus/es/components/radio-group/style/css'
import { computed, ref, shallowRef, watch } from 'vue'
import { act, errorMessage } from '../api'
import PathPicker from '../PathPicker.vue'
import type { SetupStepEvents, SetupStepProps } from './setup-wizard'

const props = defineProps<SetupStepProps>()
const emit = defineEmits<SetupStepEvents>()
const labels = {
  scripts: '托管', accounts: '账号', queues: '队列', plans: '计划', emulators: '模拟器', games: '游戏配置', history: '运行历史',
} as const
type Counts = Record<keyof typeof labels, number>
type Preview = Counts & { warnings: string[] }
const decision = ref<'skip' | 'import'>()
const root = ref('')
const includeHistory = ref(false)
const preview = shallowRef<Preview>()
const pending = ref(false)
const error = ref('')
const hasRecords = computed(() => !!preview.value && Object.keys(labels).some(key => preview.value![key as keyof Counts] > 0))

watch([root, includeHistory], () => { preview.value = undefined; error.value = '' })

async function inspect() {
  if (pending.value || props.advancing || !root.value.trim()) return
  pending.value = true
  preview.value = undefined
  error.value = ''
  try {
    const input = { root: root.value.trim(), includeHistory: includeHistory.value }
    const info = await act('setup.migration-preview', input) as Preview
    if (input.root === root.value.trim() && input.includeHistory === includeHistory.value) preview.value = info
  } catch (cause) { error.value = errorMessage(cause) }
  finally { pending.value = false }
}

function finish() {
  if (decision.value === 'skip') emit('advance', { step: 'migration', decision: 'skip' })
  else if (decision.value === 'import' && hasRecords.value) {
    emit('advance', { step: 'migration', decision: 'import', root: root.value.trim(), includeHistory: includeHistory.value, confirmed: true })
  }
}
</script>

<template>
  <h2 class="step-title">是否导入旧 MAS 配置</h2>
  <ul class="migration-limits">
    <li>可迁移托管、账号、队列、计划、模拟器和游戏配置，也可选择迁移运行历史。</li>
    <li>同一记录保留现有内容。导入的托管、账号、队列、模拟器和游戏配置需要核对后启用。</li>
    <li>登录凭据、脚本本体与未识别的设置需手动补齐。已记录的路径也可能需要重新关联。</li>
    <li>运行历史仅导入可识别的记录。原始日志和附件需要另行保留。</li>
  </ul>
  <ElRadioGroup v-model="decision" :disabled="advancing || pending" aria-label="导入选择">
    <ElRadio value="import">导入旧配置</ElRadio>
    <ElRadio value="skip">暂不导入</ElRadio>
  </ElRadioGroup>
  <section v-if="decision === 'import'" class="migration-options" aria-label="导入选项">
    <label>旧 MAS 在后端主机上的安装目录</label>
    <PathPicker v-model="root" label="旧 MAS 安装目录" directory :disabled="pending || advancing" />
    <ElCheckbox v-model="includeHistory" :disabled="pending || advancing">同时导入运行历史</ElCheckbox>
    <div><el-button :disabled="!root.trim() || advancing" :loading="pending" @click="inspect">预览可导入数据</el-button></div>
    <ElAlert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <template v-if="preview">
      <dl class="migration-counts">
        <div v-for="(label, key) in labels" :key="key"><dt>{{ label }}</dt><dd>{{ preview[key] }}</dd></div>
      </dl>
      <ul v-if="preview.warnings?.length" class="migration-limits" aria-label="导入提示">
        <li v-for="warning in preview.warnings" :key="warning">{{ warning }}</li>
      </ul>
      <p v-if="!hasRecords" class="migration-limits">没有找到可导入的记录，请检查目录或选择暂不导入。</p>
    </template>
  </section>
  <div class="step-actions">
    <el-button type="primary" :disabled="!decision || decision === 'import' && !hasRecords || pending" :loading="advancing" @click="finish">
      {{ decision === 'import' ? '确认导入并完成初始化' : '完成初始化' }}
    </el-button>
  </div>
</template>

<style scoped>
.step-title { font-size: 18px; }
.migration-limits { margin: 0; padding-left: 20px; color: var(--muted); font-size: 13px; line-height: 1.7; }
p.migration-limits { padding-left: 0; }
.migration-options { display: grid; gap: 9px; padding: 14px; border: 1px solid var(--line); border-radius: 8px; }
.migration-options > label { font-size: 13px; }
.migration-counts { display: flex; flex-wrap: wrap; gap: 10px; margin: 4px 0; font-size: 13px; }
.migration-counts > div { display: flex; gap: 6px; padding: 4px 8px; background: var(--mas-subtle); border-radius: 5px; }
.migration-counts dd { margin: 0; font-weight: 650; }
.step-actions { display: flex; justify-content: flex-end; }
</style>
