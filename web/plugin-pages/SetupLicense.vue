<script setup lang="ts">
import { ElCheckbox } from 'element-plus'
import 'element-plus/es/components/checkbox/style/css'
import { computed, ref } from 'vue'
import type { SetupStepEvents, SetupStepProps } from './setup-wizard'

const props = defineProps<SetupStepProps>()
const emit = defineEmits<SetupStepEvents>()
const accepted = ref(false)
// 纯文本协议用深缩进标记标题，分段保留原文并由布局负责居中。
const licenseParts = computed(() => props.flow.license?.split(/^( {12,}\S[^\r\n]*)/m) ?? [])
</script>

<template>
  <h2 class="step-title">用户协议</h2>
  <pre v-if="flow.license" class="license-text" tabindex="0" aria-label="用户协议正文"><code><span
    v-for="(part, index) in licenseParts" :key="index" :class="{ 'license-heading': index % 2 }">{{ part }}</span></code></pre>
  <ElAlert v-else title="当前无法读取用户协议。" type="error" :closable="false" show-icon />
  <ElCheckbox v-model="accepted" class="license-consent" :disabled="!flow.license || advancing">我已阅读并同意用户协议</ElCheckbox>
  <div class="step-actions">
    <el-button type="primary" :disabled="!flow.license || !accepted" :loading="advancing" @click="emit('advance', { step: 'license', accepted: true })">继续</el-button>
  </div>
</template>

<style scoped>
.step-title { font-size: 18px; text-align: center; }
.license-text {
  max-height: min(48vh, 23rem);
  margin: 0;
  padding: 13px 15px;
  overflow: auto;
  scrollbar-gutter: stable both-edges;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--mas-subtle);
  color: inherit;
  font: 13px/1.65 'Cascadia Mono', Consolas, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.license-text code { display: block; max-width: 74ch; margin-inline: auto; font: inherit; }
.license-heading { display: inline-block; width: 100%; text-align: center; white-space: normal; }
.license-consent { justify-self: center; }
.step-actions { display: flex; justify-content: flex-end; }
</style>
