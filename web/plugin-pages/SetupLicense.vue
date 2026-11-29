<script setup lang="ts">
import { ElCheckbox } from 'element-plus'
import 'element-plus/es/components/checkbox/style/css'
import { ref } from 'vue'
import type { SetupStepEvents, SetupStepProps } from './setup-wizard'

defineProps<SetupStepProps>()
const emit = defineEmits<SetupStepEvents>()
const accepted = ref(false)
</script>

<template>
  <h2 class="step-title">用户协议</h2>
  <pre v-if="flow.license" class="license-text" tabindex="0" aria-label="用户协议正文">{{ flow.license }}</pre>
  <ElAlert v-else title="当前无法读取用户协议。" type="error" :closable="false" show-icon />
  <ElCheckbox v-model="accepted" :disabled="!flow.license || advancing">我已阅读并同意用户协议</ElCheckbox>
  <div class="step-actions">
    <el-button type="primary" :disabled="!flow.license || !accepted" :loading="advancing" @click="emit('advance', { step: 'license', accepted: true })">继续</el-button>
  </div>
</template>

<style scoped>
.step-title { font-size: 18px; }
.license-text { max-height: min(48vh, 23rem); margin: 0; padding: 13px 15px; overflow: auto; border: 1px solid var(--line); border-radius: 8px; background: var(--mas-subtle); white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 13px; line-height: 1.65; }
.step-actions { display: flex; justify-content: flex-end; }
</style>
