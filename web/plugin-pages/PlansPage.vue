<script setup lang="ts">
import { List } from '@element-plus/icons-vue'
import type { Page } from '../api'
import { usePageList } from './usePageList'
import './management.css'

type Plan = { id: string; name: string; description?: string; tasks?: string[] }

const props = defineProps<{ page: Page; refresh: number }>()
const { rows: plans, loading, error } = usePageList<Plan>(() => 'plans.list', () => props.refresh)
</script>

<template>
  <section class="management-panel" aria-label="已保存计划" :aria-busy="loading && !plans.length">
    <header class="management-heading">
      <h2>已保存计划</h2>
      <span class="management-count">{{ plans.length }} 项</span>
    </header>
    <el-alert v-if="error" :title="error" type="error" :closable="false" class="management-error" />
    <ul v-if="plans.length" class="plan-list">
      <li v-for="plan in plans" :key="plan.id" class="plan-item">
        <header class="plan-heading">
          <span class="management-icon" aria-hidden="true"><List /></span>
          <div class="plan-name">
            <h3>{{ plan.name }}</h3>
            <p v-if="plan.description">{{ plan.description }}</p>
          </div>
          <a :href="`/plans/${encodeURIComponent(plan.id)}/edit`" class="management-action">编辑</a>
        </header>
        <details v-if="plan.tasks?.length" class="plan-tasks">
          <summary>{{ plan.tasks.length }} 项任务 · 查看执行顺序</summary>
          <ol>
            <li v-for="(task, index) in plan.tasks" :key="index">{{ task }}</li>
          </ol>
        </details>
        <p v-else class="plan-no-tasks">尚未设置任务</p>
      </li>
    </ul>
    <p v-else-if="!error" class="management-empty">{{ loading ? '正在加载计划…' : '尚未保存计划。' }}</p>
  </section>
</template>

<style scoped>
.plan-list { padding: 0; margin: 0; list-style: none; }
.plan-item { padding: 14px 18px; border-top: 1px solid var(--line); }
.plan-heading { display: flex; align-items: flex-start; gap: 12px; }
.plan-name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.plan-name h3 { margin: 0 0 4px; font-size: 14px; line-height: 1.45; }
.plan-name p { color: var(--muted); font-size: 13px; white-space: pre-line; }
.plan-heading .management-action { align-self: center; padding: 0 8px; }
.plan-no-tasks, .plan-tasks { margin: 9px 0 0 52px; color: var(--muted); font-size: 13px; }
.plan-tasks summary { cursor: pointer; width: fit-content; line-height: 1.6; }
.plan-tasks summary:hover { color: var(--el-color-primary); }
.plan-tasks ol { margin: 8px 0 0; padding: 9px 10px 9px 28px; border-radius: 7px; background: var(--mas-subtle); color: var(--mas-text); }
.plan-tasks li { padding: 4px 0; overflow-wrap: anywhere; }
.plan-tasks li::marker { color: var(--muted); }
@media (max-width: 560px) {
  .plan-item { padding-inline: 13px; }
  .plan-tasks, .plan-no-tasks { margin-left: 0; }
}
</style>
