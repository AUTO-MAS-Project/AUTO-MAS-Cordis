<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { Connection as ConnectionIcon, FullScreen } from '@element-plus/icons-vue'
import { ConnectionMode, Handle, MarkerType, Position, VueFlow, type Connection, type Edge, type Node, type VueFlowStore } from '@vue-flow/core'
import '@vue-flow/core/dist/style.css'
import { workflowNodeName, type WorkflowBranch, type WorkflowNode } from './workflow-model'

const props = defineProps<{ nodes: WorkflowNode[]; selected?: string; entry: string }>()
const emit = defineEmits<{
  select: [id: string]
  move: [id: string, position: WorkflowNode['position']]
  connect: [id: string, branch: WorkflowBranch, target: string]
}>()
const instance = shallowRef<VueFlowStore>()
const elements = computed<Node[]>(() => props.nodes.map(node => ({
  id: node.id,
  type: 'workflow-step',
  position: { ...node.position },
  selected: node.id === props.selected,
  data: { name: workflowNodeName(node), entry: node.id === props.entry, kind: node.kind },
})))
const connections = computed<Edge[]>(() => props.nodes.flatMap(node => {
  const edge = (target: string, branch: WorkflowBranch): Edge => {
    const color = branch === 'success' ? 'var(--mas-success)' : 'var(--mas-danger)'
    return { id: `${node.id}:${branch}`, source: node.id, target, sourceHandle: branch, type: 'smoothstep',
      class: `workflow-edge-${branch}`, style: { stroke: color, strokeWidth: 2, ...(branch === 'failure' ? { strokeDasharray: '5 4' } : {}) },
      markerEnd: { type: MarkerType.ArrowClosed, color } }
  }
  return [
    ...(node.success ? [edge(node.success, 'success')] : []),
    ...(node.failure ? [edge(node.failure, 'failure')] : []),
  ]
}))

function connect(connection: Connection) {
  const { source, sourceHandle, target } = connection
  if (source && target && (sourceHandle === 'success' || sourceHandle === 'failure')) emit('connect', source, sourceHandle, target)
}
</script>

<template>
  <section class="workflow-canvas" aria-label="流程画布">
    <VueFlow :nodes="elements" :edges="connections" :connection-mode="ConnectionMode.Strict"
      :delete-key-code="null" :multi-selection-key-code="null" :min-zoom="0.25" :max-zoom="1.6" fit-view-on-init
      @init="instance = $event" @node-click="emit('select', $event.node.id)"
      @node-drag-stop="emit('move', $event.node.id, $event.node.position)" @connect="connect">
      <template #node-workflow-step="{ data, selected: active }">
        <div class="workflow-canvas-node" :class="{ 'workflow-canvas-node-selected': active }">
          <Handle type="target" :position="Position.Left" />
          <div class="workflow-canvas-node-heading">
            <ConnectionIcon aria-hidden="true" />
            <strong>{{ data.name }}</strong>
          </div>
          <div class="workflow-canvas-node-meta">
            {{ data.entry ? '入口节点' : data.kind === 'published' ? '已发布节点' : '托管节点' }}
          </div>
          <div class="workflow-canvas-ports" aria-hidden="true">
            <span class="workflow-port-success">成功</span>
            <span class="workflow-port-failure">失败</span>
          </div>
          <Handle id="success" class="workflow-handle-success" type="source" :position="Position.Right" :style="{ top: '61%' }" />
          <Handle id="failure" class="workflow-handle-failure" type="source" :position="Position.Right" :style="{ top: '83%' }" />
        </div>
      </template>
    </VueFlow>
    <div v-if="!nodes.length" class="workflow-canvas-empty">添加节点后即可编辑执行顺序。</div>
    <button v-else type="button" class="workflow-fit-button" aria-label="适应画布"
      title="适应画布" @click="instance?.fitView({ padding: .2 })">
      <FullScreen aria-hidden="true" />
    </button>
  </section>
</template>

<style scoped>
.workflow-canvas {
  position: relative;
  min-width: 0;
  height: clamp(310px, 49vh, 475px);
  overflow: hidden;
  border: 1px solid var(--mas-border);
  border-radius: 10px;
  background-color: var(--mas-subtle);
  background-image: radial-gradient(var(--mas-border) 1px, transparent 1px);
  background-size: 18px 18px;
}
.workflow-canvas :deep(.vue-flow) { width: 100%; height: 100%; }
.workflow-canvas-node {
  position: relative;
  width: 170px;
  padding: 10px 14px 8px 12px;
  border: 1px solid var(--mas-border);
  border-radius: 9px;
  background: var(--mas-surface);
  color: var(--mas-text);
  box-shadow: 0 4px 10px color-mix(in srgb, var(--mas-text) 8%, transparent);
}
.workflow-canvas-node-selected { border-color: var(--mas-primary); box-shadow: 0 0 0 2px var(--mas-selected); }
.workflow-canvas-node-heading { display: flex; align-items: start; gap: 7px; font-size: 13px; overflow-wrap: anywhere; }
.workflow-canvas-node-heading svg { color: var(--mas-primary); margin-top: .2em; }
.workflow-canvas-node-meta { color: var(--mas-muted); font-size: 11px; padding: 3px 0 0 19px; }
.workflow-canvas-ports { display: grid; gap: 3px; justify-content: end; margin-top: 4px; font-size: 10px; line-height: 1.2; }
.workflow-port-success { color: var(--mas-success); }
.workflow-port-failure { color: var(--mas-danger); }
.workflow-canvas-node :deep(.vue-flow__handle) { width: 10px; height: 10px; border: 2px solid var(--mas-surface); background: var(--mas-primary); }
.workflow-canvas-node :deep(.workflow-handle-success) { background: var(--mas-success); }
.workflow-canvas-node :deep(.workflow-handle-failure) { background: var(--mas-danger); }
.workflow-canvas-empty { position: absolute; inset: 0; display: grid; place-items: center; padding: 12px; color: var(--mas-muted); font-size: 13px; pointer-events: none; }
.workflow-fit-button { position: absolute; right: 9px; bottom: 9px; display: grid; place-items: center; width: 35px; height: 35px; border: 1px solid var(--mas-border); border-radius: 7px; background: var(--mas-surface); color: var(--mas-text); cursor: pointer; }
.workflow-fit-button:hover { background: var(--mas-hover); }
@media (max-width: 540px) { .workflow-canvas { height: 290px; } }
</style>
