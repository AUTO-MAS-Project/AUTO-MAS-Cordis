<script setup lang="ts">
import { computed, ref } from 'vue'
import { Collection, Search, User, VideoPlay } from '@element-plus/icons-vue'
import type { Page } from '../api'
import { usePageList } from './usePageList'
import './management.css'

type ScriptEntry = {
  id: string
  name: string
  adapter: string
  enabled: boolean
  accounts: number
  canEdit: boolean
  canReconfigure: boolean
  runnable: boolean
}

const props = defineProps<{ page: Page; refresh: number }>()
const { rows, loading, error } = usePageList<ScriptEntry>(() => 'scripts.list', () => props.refresh)
const keyword = ref('')
const scripts = computed(() => {
  const term = keyword.value.trim().toLowerCase()
  return term ? rows.value.filter(script => [script.name, script.adapter].some(value => value.toLowerCase().includes(term))) : rows.value
})
const scriptHref = (id: string) => `/scripts/${encodeURIComponent(id)}`
</script>

<template>
  <section class="management-panel scripts-panel" aria-label="托管列表" :aria-busy="loading && !rows.length">
    <header class="management-heading">
      <div class="management-heading-actions">
        <h2>托管列表</h2>
        <span class="management-count">{{ scripts.length }} 项</span>
      </div>
      <el-input v-if="rows.length" v-model="keyword" :prefix-icon="Search" clearable aria-label="筛选托管" placeholder="搜索托管名称或专项" />
    </header>
    <el-alert v-if="error" :title="error" type="error" :closable="false" class="management-error" />
    <div v-if="scripts.length" class="scripts-grid">
      <article v-for="script in scripts" :key="script.id" class="script-card">
        <header class="script-card-header">
          <span class="management-icon" aria-hidden="true"><Collection /></span>
          <div class="script-card-name">
            <h3><a :href="scriptHref(script.id)">{{ script.name }}</a></h3>
            <p>{{ script.adapter }}</p>
          </div>
        </header>
        <div class="script-card-state">
          <span><User aria-hidden="true" /> {{ script.accounts }} 个账号</span>
          <el-tag class="management-status" :type="!script.enabled ? 'info' : script.runnable ? 'success' : 'warning'" size="small">
            {{ !script.enabled ? '已停用' : script.runnable ? '可运行' : script.canReconfigure ? '待配置' : '执行暂不可用' }}
          </el-tag>
        </div>
        <footer class="management-actions script-card-actions">
          <a :href="scriptHref(script.id)" class="management-action">打开</a>
          <a v-if="script.canEdit" :href="`${scriptHref(script.id)}/edit`" class="management-action">配置</a>
          <a v-if="script.canReconfigure" :href="`${scriptHref(script.id)}/reconfigure`" class="management-action">配置执行插件</a>
          <a v-if="script.runnable" :href="`/queues/new-run/script/${encodeURIComponent(script.id)}`" class="management-action management-action-primary">
            <VideoPlay aria-hidden="true" />运行
          </a>
        </footer>
      </article>
    </div>
    <p v-else-if="!error" class="management-empty">{{ loading ? '正在加载托管…' : keyword.trim() ? '没有符合条件的托管。' : '尚未添加托管。' }}</p>
  </section>
</template>

<style scoped>
.scripts-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 255px), 1fr));
  gap: 13px;
  padding: 13px;
  border-top: 1px solid var(--line);
  background: var(--mas-subtle);
}
.script-card { min-width: 0; display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: 10px; background: var(--mas-surface); }
.script-card-header { display: flex; align-items: flex-start; gap: 11px; padding: 15px 15px 11px; }
.script-card-name { overflow-wrap: anywhere; }
.script-card-name h3 { margin: 0 0 4px; font-size: 15px; }
.script-card-name a:hover { color: var(--el-color-primary); text-decoration: underline; }
.script-card-name p, .script-card-state > span:first-child { color: var(--muted); font-size: 12px; }
.script-card-state { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 0 15px 14px; }
.script-card-actions { min-height: 53px; margin-block-start: auto; padding: 7px 15px; border-top: 1px solid var(--line); }
.script-card-actions .management-action-primary { margin-left: auto; }
</style>
