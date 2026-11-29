<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElCheckbox, ElDialog, ElMessageBox } from 'element-plus'
import 'element-plus/es/components/checkbox/style/css'
import 'element-plus/es/components/dialog/style/css'
import 'element-plus/es/components/message-box/style/css'
import { act, errorMessage, query } from '../api'

const props = defineProps<{ profile?: { id: string; name: string; kind?: string; instanceIndex?: number } }>()
const emit = defineEmits<{ close: [] }>()
const open = computed({ get: () => !!props.profile, set: value => { if (!value) emit('close') } })
type Instance = { index: string; name: string; running: boolean; booted: boolean; address?: string }
const instances = ref<Instance[]>([])
const selected = ref('')
const multiple = ref<string[]>([])
const title = ref('')
const windowMode = ref(false)
const apk = ref('')
const resolution = ref('720')
const cpu = ref('4')
const memory = ref('6G')
const fps = ref('30')
const busy = ref(false)
const error = ref('')
const result = ref('')
const preview = ref('')
const ldPlayer = computed(() => props.profile?.kind === 'ldplayer')

async function load() {
  const profile = props.profile
  if (!profile) return
  instances.value = await act('emulators.operate', { emulatorId: profile.id, operation: 'inspect' }) as Instance[]
  if (!instances.value.some(row => row.index === selected.value)) {
    selected.value = instances.value.find(row => row.index === String(profile.instanceIndex))?.index ?? instances.value[0]?.index ?? ''
  }
  multiple.value = multiple.value.filter(index => instances.value.some(row => row.index === index))
}

async function operate(operation: string) {
  if (!props.profile || busy.value) return
  if (operation === 'delete') {
    try { await ElMessageBox.confirm('删除会移除已关机实例的游戏和本地数据。', '删除 ModAVD 实例', { type: 'warning' }) }
    catch { return }
  }
  busy.value = true
  error.value = result.value = preview.value = ''
  try {
    if (operation === 'inspect') return await load()
    if (operation === 'screenshot') {
      const response = await query('emulators.screenshot', { emulatorId: props.profile.id, index: selected.value }) as { png: string }
      preview.value = response.png
      return
    }
    const response = await act('emulators.operate', {
      operation: operation === 'batch' ? 'set' : operation, emulatorId: props.profile.id,
      ...(operation === 'batch' ? { indices: multiple.value } : operation === 'create' ? {} : { index: selected.value }),
      title: title.value, window: windowMode.value, resolution: resolution.value, cpu: cpu.value, memory: memory.value, fps: fps.value,
      apk: apk.value, confirmed: operation === 'delete',
    })
    result.value = ['check', 'components', 'batch'].includes(operation) ? JSON.stringify(response, null, 2) : '操作已完成'
    await load()
  } catch (cause) { error.value = errorMessage(cause) }
  finally { busy.value = false }
}

watch(() => props.profile?.id, id => {
  if (!id) return
  selected.value = title.value = ''
  instances.value = []
  multiple.value = []
  memory.value = ldPlayer.value ? '4096' : '6G'
  resolution.value = ldPlayer.value ? '1280,720,240' : '720'
  void operate('inspect')
})
</script>

<template>
  <ElDialog v-model="open" :title="profile?.name ? `管理实例 · ${profile.name}` : '管理实例'"
    width="min(680px, calc(100% - 32px))" append-to-body :close-on-click-modal="!busy" :show-close="!busy" :close-on-press-escape="!busy">
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <div class="instance-actions">
      <el-select v-model="selected" aria-label="模拟器实例" placeholder="选择实例">
        <el-option v-for="instance in instances" :key="instance.index" :value="instance.index"
          :label="`${instance.name} · ${instance.running ? instance.booted ? '已就绪' : '启动中' : '已关机'}`" />
      </el-select>
      <el-button :loading="busy" @click="operate('inspect')">刷新</el-button>
      <el-button :disabled="busy || !selected" @click="operate('start')">启动</el-button>
      <el-button :disabled="busy || !selected" @click="operate('stop')">关闭实例</el-button>
      <el-button :disabled="busy || !selected" @click="operate('screenshot')">测试截图</el-button>
    </div>
    <template v-if="profile?.kind === 'modavd'">
      <ElCheckbox v-model="windowMode">以窗口模式启动</ElCheckbox>
      <div class="instance-actions">
        <el-button :disabled="busy" @click="operate('check')">检查主机</el-button>
        <el-button :disabled="busy" @click="operate('components')">组件状态</el-button>
        <el-button :disabled="busy || !selected" @click="operate('hide')">隐藏窗口</el-button>
        <el-button :disabled="busy || !selected" @click="operate('show')">显示窗口</el-button>
      </div>
    </template>
    <div class="instance-settings">
      <label v-if="!ldPlayer">实例名称 <el-input v-model="title" /></label>
      <label>分辨率 <el-select v-model="resolution"><el-option label="720p" :value="ldPlayer ? '1280,720,240' : '720'" />
        <el-option label="1080p" :value="ldPlayer ? '1920,1080,320' : '1080'" /></el-select></label>
      <label>内存 <el-select v-model="memory"><el-option v-for="value in ldPlayer ? ['512', '1024', '2048', '4096', '8192'] : ['3G', '4G', '5G', '6G']"
        :key="value" :label="ldPlayer ? `${value} MB` : value" :value="value" /></el-select></label>
      <label>CPU 核数 <el-select v-model="cpu"><el-option v-for="value in ldPlayer ? ['1', '2', '3', '4'] : ['2', '4', '6']"
        :key="value" :label="value" :value="value" /></el-select></label>
      <label v-if="!ldPlayer">帧率 <el-select v-model="fps"><el-option label="30" value="30" /><el-option label="60" value="60" /></el-select></label>
    </div>
    <div class="instance-actions">
      <el-button v-if="!ldPlayer" :disabled="busy" @click="operate('create')">新建实例</el-button>
      <el-button :disabled="busy || !selected" @click="operate('set')">保存实例设置</el-button>
      <el-button v-if="!ldPlayer" type="danger" plain :disabled="busy || !selected" @click="operate('delete')">删除 ModAVD 实例</el-button>
    </div>
    <div class="instance-actions">
      <el-select v-model="multiple" multiple collapse-tags placeholder="选中多个实例" aria-label="批量设置的模拟器实例">
        <el-option v-for="instance in instances" :key="instance.index" :value="instance.index" :label="instance.name" />
      </el-select>
      <el-button :disabled="busy || !multiple.length" @click="operate('batch')">批量保存设置</el-button>
    </div>
    <div class="instance-actions"><el-input v-model="apk" aria-label="主机上的 APK 路径" placeholder="输入主机上的 APK 绝对路径" />
      <el-button :disabled="busy || !selected || !apk.trim()" @click="operate('install')">安装 APK</el-button></div>
    <img v-if="preview" class="instance-preview" :src="preview" alt="所选模拟器的当前画面" />
    <pre v-if="result" class="instance-result">{{ result }}</pre>
  </ElDialog>
</template>

<style scoped>
.instance-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 12px 0; }
.instance-actions :deep(.el-button) { margin: 0; }
.instance-actions :deep(.el-select), .instance-actions :deep(.el-input) { flex: 1 1 200px; }
.instance-settings { display: grid; grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); gap: 8px; }
.instance-result { max-height: 240px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.instance-preview { display: block; max-width: 100%; max-height: 42vh; margin: 12px auto; }
</style>
