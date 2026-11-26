<script setup lang="ts">
import { computed, reactive } from 'vue'

const props = defineProps<{ src?: string; fallbackSrc?: string }>()
defineOptions({ inheritAttrs: false })
const failed = reactive(new Set<string>())
const displayed = computed(() => [props.src, props.fallbackSrc].find(source => source && !failed.has(source)))

function imageFailed(event: Event) {
  failed.add((event.currentTarget as HTMLImageElement).src)
}
</script>

<template>
  <img v-if="displayed" :key="displayed" v-bind="$attrs" :src="displayed"
    alt="" aria-hidden="true" @error="imageFailed" />
  <slot v-else />
</template>
