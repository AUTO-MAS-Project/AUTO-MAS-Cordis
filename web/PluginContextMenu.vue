<script setup lang="ts">
import type { Component } from 'vue'
import { nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'

const props = defineProps<{
  anchor: { x: number; y: number }
  items: { id: string; label: string; icon: Component; disabled?: boolean; separator?: boolean; danger?: boolean }[]
}>()
const emit = defineEmits<{ action: [id: string]; close: [restoreFocus?: boolean] }>()
const menu = ref<HTMLElement>()
const position = reactive({ left: '0px', top: '0px' })

function menuButtons() {
  return Array.from(menu.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
}

async function place() {
  await nextTick()
  const rect = menu.value?.getBoundingClientRect()
  if (!rect) return
  position.left = `${Math.max(6, Math.min(props.anchor.x, window.innerWidth - rect.width - 6))}px`
  position.top = `${Math.max(6, Math.min(props.anchor.y, window.innerHeight - rect.height - 6))}px`
  const first = menuButtons()[0] ?? menu.value
  first?.focus({ preventScroll: true })
}

function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault()
    emit('close', true)
    return
  }
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const buttons = menuButtons()
  if (!buttons.length) return
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const target = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
  buttons[target]?.focus()
}

function dismissOutside(event: Event) {
  if (event.target instanceof Node && !menu.value?.contains(event.target)) emit('close')
}

function dismiss() { emit('close') }

onMounted(() => {
  void place()
  window.addEventListener('pointerdown', dismissOutside, true)
  window.addEventListener('resize', dismiss)
  window.addEventListener('wheel', dismissOutside, { capture: true, passive: true })
})
onUnmounted(() => {
  window.removeEventListener('pointerdown', dismissOutside, true)
  window.removeEventListener('resize', dismiss)
  window.removeEventListener('wheel', dismissOutside, true)
})
watch(() => props.anchor, place)
</script>

<template>
  <Teleport to="body">
    <div ref="menu" class="plugin-context-menu" :style="position" role="menu" aria-label="插件操作" tabindex="-1"
      @keydown.stop="keydown" @contextmenu.prevent>
      <template v-for="item in items" :key="item.id">
        <div v-if="item.separator" class="plugin-context-separator" role="separator" />
        <button type="button" role="menuitem" tabindex="-1" :disabled="item.disabled" :class="{ 'plugin-context-danger': item.danger }"
          @click="emit('action', item.id)">
          <component :is="item.icon" aria-hidden="true" />{{ item.label }}
        </button>
      </template>
    </div>
  </Teleport>
</template>
