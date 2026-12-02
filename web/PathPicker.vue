<script setup lang="ts">
import { ArrowLeft, ArrowRight, Document, Folder, FolderOpened } from '@element-plus/icons-vue'
import { ElDialog, ElIcon } from 'element-plus'
import 'element-plus/es/components/dialog/style/css'
import 'element-plus/es/components/icon/style/css'
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { act, ApiError, query } from './api'
import { desktop } from './desktop'

type Entry = { path: string; name: string; directory: boolean }
type Listing = { path: string; parent: string; entries: Entry[]; nextOffset?: number }
type Hint = { name: string; directory: boolean }
type Matches = { entries: Entry[]; limited: boolean }
type PickerWindow = Window & {
  showOpenFilePicker?: (options: { multiple: false; types?: { accept: Record<string, string[]> }[] }) => Promise<{ name: string }[]>
  showDirectoryPicker?: (options: { mode: 'read' }) => Promise<{ name: string }>
}

const props = withDefaults(defineProps<{
  modelValue?: string; directory?: boolean; label?: string; disabled?: boolean; filters?: string[]; allowDirectory?: boolean; allowCreate?: boolean;
}>(), { modelValue: '' })
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const browser = window as PickerWindow
const chooseFiles = computed(() => !props.directory)
const chooseFolders = computed(() => props.directory || props.allowDirectory)
const extensions = computed(() => [...new Set((props.filters ?? []).filter(value => /^\.[\w.+-]+$/.test(value)).map(value => value.toLowerCase()))])
const item = computed(() => props.directory ? '目录' : props.allowDirectory ? '文件或目录' : '文件')
const title = computed(() => `选择${props.label || item.value}`)

const open = ref(false)
const host = shallowRef<Listing>()
const hint = shallowRef<Hint>()
const matches = shallowRef<Matches>()
const selection = shallowRef<Entry>()
const hostBusy = ref(false)
const nativeBusy = ref(false)
const error = ref('')
const fallbackFile = ref<HTMLInputElement>()
const fallbackDirectory = ref<HTMLInputElement>()
const creating = ref(false)
const writing = ref(false)
const directoryName = ref('')

let request: AbortController | undefined
let generation = 0

function message(cause: unknown, fallback: string) {
  return cause instanceof ApiError ? cause.message : fallback
}

function allowedFile(name: string) {
  return !extensions.value.length || extensions.value.some(extension => name.toLowerCase().endsWith(extension))
}

function finish(path: string) {
  emit('update:modelValue', path)
  open.value = false
}

function closeDialog() {
  request?.abort()
  request = undefined
  generation++
  hostBusy.value = false
  nativeBusy.value = false
  creating.value = false
  directoryName.value = ''
}

async function hostQuery<T>(id: string, input: unknown, accept: (value: T) => void, failure: string) {
  request?.abort()
  const active = new AbortController()
  request = active
  hostBusy.value = true
  error.value = ''
  try {
    const result = await query(id, input, active.signal) as T
    if (!active.signal.aborted) accept(result)
  } catch (cause) {
    if (!active.signal.aborted) error.value = message(cause, failure)
  } finally {
    if (request === active) { request = undefined; hostBusy.value = false }
  }
}

function browseHost(path = '', offset?: number) {
  hint.value = undefined
  matches.value = undefined
  selection.value = undefined
  creating.value = false
  return hostQuery<Listing>('paths.list', { path, offset, directory: props.directory, filters: extensions.value }, result => {
    host.value = { ...result, entries: offset && host.value ? [...host.value.entries, ...result.entries] : result.entries }
  }, '无法读取主机目录。')
}

function findHost(name: string, directory: boolean) {
  if (!name || !open.value) return
  if (!directory && !allowedFile(name)) { error.value = '所选文件的格式不受支持。'; return }
  hint.value = { name, directory }
  matches.value = undefined
  selection.value = undefined
  creating.value = false
  void hostQuery<Matches>('paths.find', { name, directory, filters: extensions.value }, result => { matches.value = result }, '无法查找同名主机路径。')
}

function confirm(entry: Entry) {
  return hostQuery<{ path: string }>('paths.select', { path: entry.path, directory: entry.directory, filters: extensions.value }, result => {
    finish(result.path)
  }, '无法使用所选主机路径。')
}

function selectCurrentDirectory() {
  if (host.value?.path) selection.value = { path: host.value.path, name: host.value.path, directory: true }
}

async function chooseNative(directory: boolean, compatible = false) {
  const current = ++generation
  error.value = ''
  if (!compatible && desktop?.pickFile) {
    nativeBusy.value = true
    try {
      const path = await desktop.pickFile({ title: title.value, directory })
      if (!path || current !== generation || !open.value) return
      if (directory || allowedFile(path)) finish(path)
      else error.value = '所选文件的格式不受支持。'
    } catch {
      if (current === generation) error.value = '无法打开桌面选择器，可以继续浏览主机。'
    } finally {
      if (current === generation) nativeBusy.value = false
    }
    return
  }

  if (compatible || !window.isSecureContext || (directory ? !browser.showDirectoryPicker : !browser.showOpenFilePicker)) {
    const input = directory ? fallbackDirectory.value : fallbackFile.value
    input?.click()
    return
  }

  nativeBusy.value = true
  try {
    const handle = directory
      ? await browser.showDirectoryPicker?.({ mode: 'read' })
      : (await browser.showOpenFilePicker?.({ multiple: false, ...(extensions.value.length
        ? { types: [{ accept: { 'application/octet-stream': extensions.value } }] } : {}) }))?.[0]
    if (handle?.name && current === generation) findHost(handle.name, directory)
  } catch (cause) {
    if (!(cause instanceof DOMException && cause.name === 'AbortError') && current === generation) {
      error.value = '无法打开此设备的选择器，可以继续浏览主机。'
    }
  } finally {
    if (current === generation) nativeBusy.value = false
  }
}

function fallback(event: Event, directory: boolean) {
  const input = event.target as HTMLInputElement
  const first = input.files?.[0]
  const name = directory ? first?.webkitRelativePath.split('/')[0] : first?.name
  input.value = ''
  if (name) findHost(name, directory)
}

function openDialog() {
  open.value = true
  host.value = undefined
  void browseHost()
  if (chooseFiles.value !== chooseFolders.value) void chooseNative(Boolean(chooseFolders.value))
}

async function createDirectory() {
  const path = host.value?.path
  if (!path || !directoryName.value.trim() || writing.value) return
  writing.value = true
  error.value = ''
  try {
    const result = await act('paths.mkdir', { path, name: directoryName.value.trim() }) as { path: string }
    directoryName.value = ''
    if (open.value && host.value?.path === path) await browseHost(result.path)
  } catch (cause) {
    if (open.value) error.value = message(cause, '无法创建主机目录。')
  } finally {
    writing.value = false
  }
}

onBeforeUnmount(closeDialog)
</script>

<template>
  <div class="path-control">
    <el-input :model-value="modelValue" :disabled="disabled" :aria-label="label"
      :placeholder="`浏览${item}或输入主机路径`" @update:model-value="emit('update:modelValue', $event)">
      <template #append>
        <el-button :icon="FolderOpened" :aria-label="title" :disabled="disabled" @click="openDialog">浏览</el-button>
      </template>
    </el-input>
    <input v-if="chooseFiles" ref="fallbackFile" type="file" :accept="extensions.join(',')" hidden @change="fallback($event, false)" />
    <input v-if="chooseFolders" ref="fallbackDirectory" type="file" webkitdirectory hidden @change="fallback($event, true)" />

    <ElDialog v-model="open" :title="title" width="min(650px, calc(100vw - 32px))" append-to-body destroy-on-close @close="closeDialog">
      <div class="picker-toolbar">
        <el-button v-if="hint" :icon="ArrowLeft" size="small" @click="browseHost()">浏览主机目录</el-button>
        <el-button v-else-if="host?.path" :icon="ArrowLeft" size="small" :disabled="hostBusy" @click="browseHost(host.parent)">上一级</el-button>
        <code v-if="!hint && host?.path">{{ host.path }}</code>
        <span v-else-if="hint" class="hint">主机上与「{{ hint.name }}」同名的{{ hint.directory ? '目录' : '文件' }}</span>
        <span v-else>可浏览的主机目录</span>
      </div>
      <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />

      <div class="host-list" :aria-busy="hostBusy">
        <button v-for="entry in hint ? matches?.entries : host?.entries" :key="entry.path" type="button" class="host-entry" :disabled="hostBusy"
          :aria-pressed="entry.path === selection?.path" :title="entry.path" @click="!hint && entry.directory ? browseHost(entry.path) : selection = entry">
          <ElIcon><component :is="entry.directory ? Folder : Document" /></ElIcon>
          <span>{{ entry.name }}<small v-if="hint || !host?.path">{{ entry.path }}</small></span>
          <ElIcon v-if="entry.directory && !hint" class="host-arrow"><ArrowRight /></ElIcon>
        </button>
        <p v-if="hostBusy" class="note" role="status">正在读取主机路径…</p>
        <p v-else-if="hint && matches && !matches.entries.length" class="note">未找到同名路径。可以继续浏览主机目录。</p>
        <p v-else-if="!hint && host && !host.entries.length" class="note">这个目录没有可选的{{ item }}。</p>
      </div>
      <p v-if="hint && matches?.limited && matches.entries.length" class="note">搜索只覆盖部分主机目录。可以继续浏览其他位置。</p>

      <div v-if="creating" class="create-directory">
        <el-input v-model="directoryName" aria-label="新目录名称" @keydown.enter.stop.prevent="createDirectory" />
        <el-button :loading="writing" :disabled="!directoryName.trim()" @click="createDirectory">创建</el-button>
        <el-button :disabled="writing" @click="creating = false">取消</el-button>
      </div>

      <div class="picker-actions">
        <el-button v-if="!hint && host?.nextOffset !== undefined" :disabled="hostBusy" @click="browseHost(host.path, host.nextOffset)">加载更多</el-button>
        <el-button v-if="!hint && allowCreate && host?.path && !creating" :disabled="hostBusy" @click="creating = true">新建目录</el-button>
        <el-button v-if="!hint && chooseFolders && host?.path && !selection" :disabled="hostBusy" @click="selectCurrentDirectory">选中此目录</el-button>
        <el-button v-if="chooseFiles" size="small" :disabled="nativeBusy || writing" @click="chooseNative(false)">{{ desktop?.pickFile ? '桌面选择文件' : '按文件名查找' }}</el-button>
        <el-button v-if="chooseFolders" size="small" :disabled="nativeBusy || writing" @click="chooseNative(true)">{{ desktop?.pickFile ? '桌面选择目录' : '按目录名查找' }}</el-button>
        <el-button v-if="error && !desktop?.pickFile" size="small" :disabled="nativeBusy || writing" @click="chooseNative(Boolean(directory), true)">兼容选择器</el-button>
      </div>

      <div v-if="selection" class="selected-path">
        <div><span>将使用主机路径</span><code>{{ selection.path }}</code></div>
        <el-button type="primary" :disabled="hostBusy || writing" @click="confirm(selection)">使用此路径</el-button>
      </div>
    </ElDialog>
  </div>
</template>

<style scoped>
.path-control { width: 100%; min-width: 0; }
.picker-toolbar { display: flex; align-items: center; gap: 12px; min-height: 40px; margin-bottom: 8px; }
.picker-toolbar :is(code, .hint) { overflow-wrap: anywhere; }
.host-list { max-height: min(44vh, 344px); overflow: auto; border: 1px solid var(--line); border-radius: 8px; }
.host-list:empty { display: none; }
.host-entry { display: flex; width: 100%; align-items: center; gap: 10px; min-height: 39px; padding: 8px 12px; border: 0; background: var(--mas-surface); text-align: left; color: inherit; cursor: pointer; }
.host-entry + .host-entry { border-top: 1px solid var(--line); }
.host-entry:hover:not(:disabled), .host-entry:focus-visible, .host-entry[aria-pressed='true'] { background: var(--el-color-primary-light-9); }
.host-entry .el-icon { color: var(--el-color-primary); }
.host-entry span { overflow: hidden; text-overflow: ellipsis; }
.host-entry small { display: block; color: var(--muted); overflow-wrap: anywhere; }
.host-arrow { margin-left: auto; }
.picker-actions, .create-directory { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.create-directory .el-input { flex: 1 1 180px; }
.picker-actions .el-button + .el-button, .create-directory .el-button + .el-button { margin-left: 0; }
.note { margin: 8px 0; color: var(--muted); line-height: 1.6; }
.host-list .note { margin: 10px 12px; }
.selected-path { display: flex; flex-wrap: wrap; gap: 12px; justify-content: space-between; align-items: center; padding: 12px; margin-top: 14px; background: var(--mas-subtle); border-radius: 8px; }
.selected-path div { flex: 1 1 220px; min-width: 0; }
.selected-path span { display: block; margin-bottom: 4px; color: var(--muted); }
.selected-path code { overflow-wrap: anywhere; }
</style>
