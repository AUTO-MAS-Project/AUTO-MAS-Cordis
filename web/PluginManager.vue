<script setup lang="ts">
import { ArrowDown, ArrowLeft, ArrowRight, Box, FolderOpened, Refresh, Search } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { canonicalBuiltinPackageName, shortBuiltinPackageName } from '../server/builtin-sources'
import { act, errorMessage, query } from './api'
import type { PluginDetail, PluginSummary } from './api'
import { internalHref } from './navigation'
import SchemaEditor from './SchemaEditor.vue'
import WidgetSection from './WidgetSection.vue'
import type { AppearanceSnapshot, ThemePreference, ThemePreview } from './theme'

interface Draft {
  value: unknown
  baseline?: string
  valid: boolean
}

const props = defineProps<{ refresh: number; localControls?: boolean; selectedPlugin?: string; compactTables: boolean; appearancePreference?: ThemePreference }>()
const emit = defineEmits<{
  changed: []
  manageLocal: []
  navigate: [href: string]
  authChanged: []
  themePreview: [preview?: ThemePreview]
  themeSaved: [snapshot: AppearanceSnapshot]
}>()

const plugins = ref<PluginSummary[]>([])
const selectedId = ref('')
const detail = ref<PluginDetail>()
const drafts = reactive(new Map<string, Draft>())
const search = ref('')
const collapsed = reactive(new Set<string>())
const searchCollapsed = reactive(new Set<string>())
const mobileDetail = ref(false)
const listHeading = ref<HTMLElement>()
const detailHeading = ref<HTMLElement>()

const listLoading = ref(false)
const listError = ref('')
const detailLoading = ref(false)
const detailError = ref('')
const actionError = ref('')
const operation = ref<{ id: string; kind: 'save' | 'toggle' | 'inspect' }>()
const activeOperation = computed(() => {
  const active = operation.value
  return active?.id === selectedId.value ? active.kind : undefined
})

const filterText = computed(() => canonicalBuiltinPackageName(search.value.trim().toLocaleLowerCase()))
const groups = computed(() => {
  const grouped = new Map<string, PluginSummary[]>()
  for (const plugin of plugins.value) {
    const group = plugin.group === 'theme' ? '主题' : plugin.group || '其他'
    if (filterText.value && ![canonicalBuiltinPackageName(packageName(plugin)), displayName(plugin), plugin.name, plugin.group, group, plugin.description]
      .some(text => text?.toLocaleLowerCase().includes(filterText.value))) continue
    if (!grouped.has(group)) grouped.set(group, [])
    grouped.get(group)!.push(plugin)
  }
  return [...grouped].map(([name, items]) => ({ name, items }))
})
const currentDraft = computed(() => drafts.get(selectedId.value))
const dirty = computed(() => hasChanges(currentDraft.value))
const relatedPage = computed(() => detail.value?.href ? internalHref(detail.value.href) : undefined)

let listRequest: AbortController | undefined
let detailRequest: AbortController | undefined
let disposed = false

function packageName(plugin: PluginSummary) {
  return plugin.packageName || plugin.id
}

function displayName(plugin: PluginSummary) {
  return shortBuiltinPackageName(packageName(plugin))
}

function findPlugin(identifier?: string) {
  if (!identifier) return undefined
  const canonical = canonicalBuiltinPackageName(identifier)
  return plugins.value.find(plugin => plugin.id === identifier || canonicalBuiltinPackageName(packageName(plugin)) === canonical || displayName(plugin) === identifier)
}

function statusLabel(plugin: PluginSummary) {
  return plugin.status || (plugin.enabled ? '已启用' : '已停用')
}

function statusTone(plugin: PluginSummary) {
  const status = statusLabel(plugin)
  if (/失败|错误|不可读|fail|error/i.test(status)) return 'error'
  if (/等待|启动中|wait|pending|starting/i.test(status)) return 'pending'
  if (/停用|禁用|未启用|未加载|disabled|inactive|unloaded/i.test(status)) return 'disabled'
  return plugin.enabled ? 'active' : 'disabled'
}

function setDraft(value: unknown) {
  if (currentDraft.value && detail.value?.id === selectedId.value && detail.value.editable !== false) currentDraft.value.value = value
}

function setValidity(valid: boolean) {
  if (currentDraft.value && detail.value?.id === selectedId.value) currentDraft.value.valid = valid
}

function hasChanges(draft?: Draft) {
  return !!draft && JSON.stringify(draft.value) !== draft.baseline
}

function collapsedGroups() {
  return filterText.value ? searchCollapsed : collapsed
}

function toggleGroup(name: string) {
  const targets = collapsedGroups()
  if (targets.has(name)) targets.delete(name)
  else targets.add(name)
}

function groupId(name: string) {
  return `plugin-group-${encodeURIComponent(name)}`
}

function setSelection(id: string) {
  if (id === selectedId.value) return
  selectedId.value = id
  detail.value = undefined
  detailError.value = ''
  actionError.value = ''
  void loadDetail()
}

function focusDetail() {
  void nextTick(() => {
    detailHeading.value?.focus({ preventScroll: true })
    detailHeading.value?.scrollIntoView({ block: 'nearest' })
  })
}

function selectPlugin(id: string, navigate = false) {
  setSelection(id)
  mobileDetail.value = true
  if (navigate) emit('navigate', `/plugins?plugin=${encodeURIComponent(id)}`)
  if (window.matchMedia('(max-width: 920px)').matches && detail.value) focusDetail()
}

function showList(navigate = false) {
  mobileDetail.value = false
  if (navigate) emit('navigate', '/plugins')
  void nextTick(() => {
    listHeading.value?.focus({ preventScroll: true })
    listHeading.value?.scrollIntoView({ block: 'nearest' })
  })
}

async function loadList() {
  listRequest?.abort()
  const request = new AbortController()
  listRequest = request
  listLoading.value = true
  listError.value = ''
  try {
    const response = await query('plugins.list', undefined, request.signal)
    if (request.signal.aborted) return
    if (!Array.isArray(response)) throw new Error('服务器返回了无效的插件列表。')
    plugins.value = response as PluginSummary[]
    const selected = findPlugin(props.selectedPlugin)
    if (selected) {
      selectPlugin(selected.id)
      return
    }
    if (!plugins.value.some(plugin => plugin.id === selectedId.value)) {
      const first = plugins.value.find(plugin => plugin.configurable) ?? plugins.value[0]
      setSelection(first?.id ?? '')
    }
  } catch (error) {
    if (!request.signal.aborted) {
      listError.value = error instanceof Error && error.name !== 'TypeError' ? error.message : errorMessage(error)
    }
  } finally {
    if (listRequest === request) {
      listRequest = undefined
      listLoading.value = false
    }
  }
}

async function loadDetail() {
  detailRequest?.abort()
  const id = selectedId.value
  if (!id) {
    detailLoading.value = false
    return
  }
  const request = new AbortController()
  detailRequest = request
  detailLoading.value = true
  detailError.value = ''
  try {
    const response = await query('plugins.detail', { id }, request.signal) as PluginDetail
    if (request.signal.aborted) return
    const firstLoad = !detail.value
    detail.value = response
    const previous = drafts.get(id)
    if (response.configurable && previous?.valid !== false && !hasChanges(previous)) {
      const baseline = JSON.stringify(response.config)
      drafts.set(id, { baseline, valid: true, value: baseline === undefined ? undefined : JSON.parse(baseline) })
    }
    if (firstLoad && mobileDetail.value && window.matchMedia('(max-width: 920px)').matches) focusDetail()
  } catch (error) {
    if (!request.signal.aborted) detailError.value = errorMessage(error)
  } finally {
    if (detailRequest === request) {
      detailRequest = undefined
      detailLoading.value = false
    }
  }
}

function reload() {
  void loadList()
  if (selectedId.value) void loadDetail()
}

async function changePlugin(kind: 'save' | 'toggle' | 'inspect') {
  const plugin = detail.value
  if (!plugin || operation.value) return
  if (kind === 'toggle' && (plugin.required || !plugin.enabled && plugin.credentialConfigured === false)) return
  const draft = currentDraft.value
  if (kind === 'save' && (plugin.editable === false || !plugin.schema || !draft?.valid || !dirty.value)) return

  const id = plugin.id
  const snapshot = JSON.stringify(draft?.value)
  const input = kind === 'save' ? { id, config: snapshot === undefined ? null : JSON.parse(snapshot) } : { id }
  operation.value = { id, kind }
  actionError.value = ''
  try {
    const result = await act(`plugins.${kind}`, input)
    if (disposed) return
    if (kind === 'save' && draft) {
      const saved = JSON.stringify(result)
      draft.baseline = saved
      draft.value = saved === undefined ? undefined : JSON.parse(saved)
    }
    if (kind !== 'inspect') ElMessage.success(kind === 'save' ? '插件配置已保存' : plugin.enabled ? '插件已停用' : '插件已启用')
    if (id === 'auth') emit('authChanged')
    reload()
    emit('changed')
  } catch (error) {
    if (!disposed && selectedId.value === id) actionError.value = errorMessage(error)
  } finally {
    operation.value = undefined
  }
}

watch(filterText, () => searchCollapsed.clear())
watch(() => props.refresh, reload)
watch(() => props.selectedPlugin, (id, before) => {
  const selected = findPlugin(id)
  if (selected) selectPlugin(selected.id)
  else if (!id && before) showList()
})
onMounted(reload)
onUnmounted(() => {
  disposed = true
  listRequest?.abort()
  detailRequest?.abort()
})
</script>

<template>
  <section class="plugin-manager" :class="{ 'plugin-manager-detail': mobileDetail }" data-mas-surface="panel" aria-label="插件配置">
    <aside class="plugin-index" aria-label="已安装插件">
      <header class="plugin-index-header">
        <div class="plugin-index-title">
          <h2 ref="listHeading" tabindex="-1">已安装插件</h2>
          <span v-if="plugins.length" class="plugin-count">{{ plugins.length }}</span>
        </div>
        <el-input v-model="search" :prefix-icon="Search" clearable placeholder="搜索插件" aria-label="搜索插件" />
      </header>

      <div v-if="listLoading && !plugins.length" class="plugin-index-state" role="status">
        <span class="loading-spinner" />正在加载插件…
      </div>
      <div v-else class="plugin-list" :aria-busy="listLoading">
        <div v-if="listError" class="plugin-index-state plugin-list-error">
          <p>{{ listError }}</p><el-button size="small" :icon="Refresh" @click="loadList">重试</el-button>
        </div>
        <p v-else-if="!groups.length" class="plugin-index-state">{{ filterText ? '没有匹配的插件。' : '还没有安装插件。' }}</p>
        <ul v-if="groups.length" class="plugin-groups">
          <li v-for="group in groups" :key="group.name" class="plugin-group">
            <button class="plugin-group-toggle" type="button" :aria-expanded="!collapsedGroups().has(group.name)"
              :aria-controls="groupId(group.name)" @click="toggleGroup(group.name)">
              <ArrowRight v-if="collapsedGroups().has(group.name)" aria-hidden="true" />
              <ArrowDown v-else aria-hidden="true" />
              <span>{{ group.name }}</span><span class="plugin-group-count">{{ group.items.length }}</span>
            </button>
            <ul v-show="!collapsedGroups().has(group.name)" :id="groupId(group.name)" class="plugin-group-items">
              <li v-for="plugin in group.items" :key="plugin.id">
                <button class="plugin-tree-item" type="button" :aria-pressed="selectedId === plugin.id" @click="selectPlugin(plugin.id, true)">
                  <span class="plugin-tree-name" :title="packageName(plugin)">{{ displayName(plugin) }}</span>
                  <span class="plugin-tree-item-meta">
                    <span v-if="plugin.name && plugin.name !== displayName(plugin)" class="plugin-display-name">{{ plugin.name }}</span>
                    <span class="plugin-state" :data-tone="statusTone(plugin)"><i aria-hidden="true" />{{ statusLabel(plugin) }}</span>
                  </span>
                </button>
              </li>
            </ul>
          </li>
        </ul>
      </div>

      <footer v-if="localControls" class="plugin-index-footer">
        <el-button :icon="FolderOpened" link @click="emit('manageLocal')">管理本地插件</el-button>
      </footer>
    </aside>

    <div class="plugin-detail" :aria-busy="detailLoading">
      <div v-if="mobileDetail" class="plugin-mobile-back">
        <el-button :icon="ArrowLeft" link @click="showList(true)">返回插件列表</el-button>
      </div>

      <div v-if="detailLoading && !detail" class="plugin-detail-state" role="status">
        <span class="loading-spinner" />正在加载配置…
      </div>
      <template v-else-if="detail">
        <header class="plugin-detail-header">
          <div class="plugin-detail-identity">
            <span class="plugin-detail-icon"><Box aria-hidden="true" /></span>
            <div class="plugin-detail-name">
              <h2 ref="detailHeading" tabindex="-1" :title="packageName(detail)">{{ displayName(detail) }}</h2>
              <p v-if="detail.name && detail.name !== displayName(detail)">{{ detail.name }}</p>
              <div class="plugin-detail-meta">
                <span class="plugin-state" :data-tone="statusTone(detail)"><i aria-hidden="true" />{{ statusLabel(detail) }}</span>
                <span v-if="detail.required" class="plugin-required">必需插件</span>
                <span v-if="detail.version">v{{ detail.version }}</span>
                <span v-if="detail.pendingVersion">重启后 v{{ detail.pendingVersion }}</span>
              </div>
            </div>
          </div>
          <div class="plugin-detail-actions">
            <a v-if="relatedPage" :href="relatedPage" class="page-link plugin-feature-link">打开功能页<ArrowRight aria-hidden="true" /></a>
            <el-button v-if="detail.canInspect" :loading="activeOperation === 'inspect'" :disabled="Boolean(operation)"
              @click="changePlugin('inspect')">读取配置声明</el-button>
            <el-tag v-if="detail.id === 'setup'" type="info">由初始化向导管理</el-tag>
            <el-button v-else-if="!detail.required" :loading="activeOperation === 'toggle'"
              :disabled="Boolean(operation) || !detail.enabled && detail.credentialConfigured === false"
              @click="changePlugin('toggle')">{{ detail.enabled ? '停用插件' : '启用插件' }}</el-button>
            <el-button v-if="detail.configurable && detail.schema && detail.editable !== false" type="primary" :loading="activeOperation === 'save'"
              :disabled="Boolean(operation) || !dirty || currentDraft?.valid === false"
              @click="changePlugin('save')">保存配置</el-button>
          </div>
        </header>

        <div class="plugin-detail-body">
          <p v-if="detail.description" class="plugin-description">{{ detail.description }}</p>
          <dl class="plugin-services">
            <div>
              <dt>提供服务</dt>
              <dd v-if="detail.provides?.length"><code v-for="name in detail.provides" :key="name">{{ name }}</code></dd>
              <dd v-else>无</dd>
            </div>
            <div>
              <dt>依赖服务</dt>
              <dd v-if="detail.dependsOn?.length"><code v-for="name in detail.dependsOn" :key="name">{{ name }}</code></dd>
              <dd v-else>无</dd>
            </div>
          </dl>
          <el-alert v-if="actionError || detailError || detail.configError" class="plugin-detail-alert"
            :title="actionError || detailError || detail.configError" type="error" :closable="false" show-icon />
          <p v-if="detail.credentialConfigured === false" class="plugin-settings-note">先设置并保存账号和密码，再启用认证。</p>
          <section v-if="detail.configurable && detail.schema" class="plugin-settings" aria-label="配置项">
            <div class="plugin-settings-heading">
              <h3>配置项</h3><span v-if="dirty && detail.editable !== false" class="plugin-unsaved" role="status">有未保存的更改</span>
            </div>
            <p v-if="detail.canInspect" class="plugin-settings-note">读取声明会载入插件模块。可先填写配置，再启用插件。</p>
            <SchemaEditor :key="detail.id" :schema="detail.schema" :model-value="currentDraft?.value" :disabled="detail.editable === false"
              @update:model-value="setDraft" @validity="setValidity" />
          </section>
          <p v-else-if="detail.canInspect" class="plugin-no-config">读取声明后可查看配置项。此操作会载入插件模块。</p>
          <p v-else-if="!detail.configError && !detail.panels?.length" class="plugin-no-config">此插件没有可配置项。</p>
          <section v-if="detail.panels?.length" :key="detail.id" class="plugin-panel-list widget-list" aria-label="插件工具">
            <WidgetSection v-for="(widget, index) in detail.panels" :key="`${widget.type}:${widget.query ?? widget.action ?? widget.title}:${index}`"
              :widget="widget" :refresh="refresh" :compact-tables="compactTables"
              :appearance-preference="detail.id === 'appearance' ? appearancePreference : undefined"
              @changed="emit('changed')" @navigate="emit('navigate', $event)"
              @theme-preview="emit('themePreview', $event)" @theme-saved="emit('themeSaved', $event)" />
          </section>
        </div>
      </template>
      <div v-else class="plugin-detail-state plugin-detail-empty">
        <span class="plugin-detail-icon"><Box aria-hidden="true" /></span>
        <p>{{ detailError || '从左侧选择插件以查看配置。' }}</p>
        <el-button v-if="detailError" :icon="Refresh" @click="loadDetail">重试</el-button>
      </div>
    </div>
  </section>
</template>
