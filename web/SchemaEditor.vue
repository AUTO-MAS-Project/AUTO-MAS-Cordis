<script setup lang="ts">
import { computed, provide, reactive, watch } from 'vue'
import type { SchemaNode } from '../server/schema'
import SchemaField from './SchemaField.vue'

const props = defineProps<{ schema: SchemaNode; modelValue: unknown; disabled?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: unknown]; validity: [valid: boolean] }>()
const invalid = reactive(new Set<symbol>())
provide<(item: symbol, invalid: boolean) => void>('schema-validity', (item, error) => {
  if (error) invalid.add(item)
  else invalid.delete(item)
})
watch(() => invalid.size === 0, valid => emit('validity', valid), { immediate: true })
const references = computed(() => {
  const found = new Map<string | number, SchemaNode>()
  const visit = (node?: SchemaNode) => {
    if (!node || (node.id !== undefined && found.has(node.id))) return
    if (node.id !== undefined) found.set(node.id, node)
    visit(node.inner)
    visit(node.key)
    node.list?.forEach(visit)
    Object.values(node.dict ?? {}).forEach(visit)
  }
  visit(props.schema)
  return found
})
</script>

<template>
  <div class="masc-schema" :aria-disabled="disabled ? 'true' : undefined">
    <SchemaField :node="schema" :model-value="modelValue" :references="references" :depth="0" :disabled="disabled"
      @update:model-value="emit('update:modelValue', $event)" />
  </div>
</template>

<style>
.masc-schema { --schema-border: var(--mas-border); --schema-muted: var(--mas-muted); --schema-accent: var(--mas-primary); color: var(--mas-text); min-width: 0; }
.masc-schema button:not(.el-button) { font: inherit; }
</style>
