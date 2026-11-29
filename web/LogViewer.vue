<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { editor } from 'monaco-editor'
import { decodeLog } from './log-ansi'

const props = defineProps<{ lines: readonly string[]; label: string; autoScroll?: boolean; lineNumbers?: boolean }>()
const host = ref<HTMLElement>()
const loading = ref(true)
const failed = ref(false)
const source = computed(() => props.lines.join('\n'))
const plain = computed(() => decodeLog(source.value).text)
let monaco: typeof import('./log-editor') | undefined
let view: editor.IStandaloneCodeEditor | undefined
let model: editor.ITextModel | undefined
let decorations: editor.IEditorDecorationsCollection | undefined
let styleSheet: HTMLStyleElement | undefined
let disposed = false
let lastSource: string | undefined

function followOutput() {
  if (props.autoScroll && view && model) view.revealLine(model.getLineCount())
}

function render() {
  if (!monaco || !view || !model || !decorations || !styleSheet || source.value === lastSource) return
  const log = decodeLog(source.value)
  const current = model.getValue()
  const previousScrollTop = view.getScrollTop()
  if (log.text.startsWith(current) && log.text.length > current.length) {
    const last = model.getPositionAt(current.length)
    model.applyEdits([{ range: new monaco.Range(last.lineNumber, last.column, last.lineNumber, last.column), text: log.text.slice(current.length) }])
  } else if (log.text !== current) {
    model.setValue(log.text)
    if (!props.autoScroll) view.setScrollTop(previousScrollTop)
  }
  // ANSI offsets use LF even when Monaco defaults to CRLF on Windows.
  model.setEOL(monaco.editor.EndOfLineSequence.LF)
  const document = model
  styleSheet.textContent = log.css
  decorations.set(log.spans.map(({ start, end, className }) => {
    const first = document.getPositionAt(start)
    const last = document.getPositionAt(end)
    return {
      range: { startLineNumber: first.lineNumber, startColumn: first.column, endLineNumber: last.lineNumber, endColumn: last.column },
      options: { inlineClassName: className, inlineClassNameAffectsLetterSpacing: true },
    }
  }))
  lastSource = source.value
  followOutput()
}

onMounted(async () => {
  try {
    monaco = await import('./log-editor')
    if (disposed || !host.value) return
    model = monaco.editor.createModel('', 'plaintext')
    view = monaco.editor.create(host.value, {
      model, ariaLabel: props.label, readOnly: true, domReadOnly: true, automaticLayout: true, theme: 'vs-dark',
      fontFamily: 'Cascadia Mono, Consolas, SFMono-Regular, monospace', fontSize: 12, lineHeight: 18,
      padding: { top: 8, bottom: 8 }, wordWrap: 'on', scrollBeyondLastLine: false,
      lineNumbers: props.lineNumbers ? 'on' : 'off', lineNumbersMinChars: 3, lineDecorationsWidth: 10,
      minimap: { enabled: false }, folding: false, renderLineHighlight: 'none', hideCursorInOverviewRuler: true,
      guides: { indentation: false, bracketPairs: false }, occurrencesHighlight: 'off', selectionHighlight: false,
      renderValidationDecorations: 'off', overviewRulerLanes: 0, links: false, stickyScroll: { enabled: false },
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false, nonBasicASCII: false },
      scrollbar: { alwaysConsumeMouseWheel: false, verticalScrollbarSize: 10 },
    })
    decorations = view.createDecorationsCollection()
    styleSheet = document.createElement('style')
    host.value.append(styleSheet)
    render()
  } catch {
    view?.dispose()
    model?.dispose()
    styleSheet?.remove()
    view = model = decorations = styleSheet = undefined
    failed.value = true
  } finally {
    if (!disposed) loading.value = false
  }
})

watch(source, render, { flush: 'post' })
watch(() => props.autoScroll, followOutput, { flush: 'post' })
onBeforeUnmount(() => {
  disposed = true
  view?.dispose()
  model?.dispose()
  styleSheet?.remove()
})
</script>

<template>
  <div class="mas-log-view" :aria-busy="loading">
    <div v-show="!failed" ref="host" class="log-editor" />
    <p v-if="loading" class="log-loading" role="status">正在打开日志查看器…</p>
    <pre v-else-if="failed" class="log-fallback" tabindex="0" :aria-label="label">{{ plain }}</pre>
  </div>
</template>

<style scoped>
.mas-log-view { position: relative; block-size: var(--log-view-height, min(48dvh, 320px)); min-inline-size: 0; overflow: hidden; background: var(--mas-console); color: var(--mas-console-text); }
.log-editor { block-size: 100%; inline-size: 100%; }
.log-editor :deep(.monaco-editor-background), .log-editor :deep(.margin) { background: var(--mas-console); }
.log-editor :deep(.mtk1) { color: var(--mas-console-text); }
.log-editor :deep(.line-numbers) { color: var(--mas-console-muted); }
.log-loading { position: absolute; inset: 0; margin: 0; padding: 16px; color: var(--mas-console-muted); font-size: 13px; }
.log-fallback { block-size: 100%; margin: 0; padding: 8px 10px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/18px 'Cascadia Mono', Consolas, monospace; }
</style>
