import type { EncryptedCredential } from './community/vault.ts'
import type { Row, Store } from './storage.ts'

const pluginDisplay = 'plugin-display'
const pluginGroups = 'plugin-groups'
const pluginProfiles = 'plugin-config-profiles'

type Display = Row & { label?: string; group?: string | null }
export type StoredPluginProfile = { id: string; name: string; secret?: EncryptedCredential }
export type StoredPluginProfiles = Row & { active: string; items: StoredPluginProfile[] }

export function displayPreferences(store: Store, id: string, defaultGroup?: string) {
  const display = store.get<Display>(pluginDisplay, id)
  return {
    label: display?.label,
    defaultGroup,
    group: display?.group === null ? undefined : display?.group ?? defaultGroup,
    groupOverridden: display?.group !== undefined,
  }
}

export function saveDisplayPreferences(store: Store, id: string, updates: Partial<Pick<Display, 'label' | 'group'>>) {
  const display = { id, ...store.get<Display>(pluginDisplay, id), ...updates }
  if (display.label === undefined && display.group === undefined) store.remove(pluginDisplay, id)
  else store.put(pluginDisplay, display)
}

export function customPluginGroups(store: Store) {
  return store.list(pluginGroups).map(group => group.id)
}

export function addPluginGroup(store: Store, name: string) {
  store.put(pluginGroups, { id: name })
}

export function readPluginProfiles(store: Store, id: string): StoredPluginProfiles {
  return store.get<StoredPluginProfiles>(pluginProfiles, id) ?? { id, active: 'default', items: [{ id: 'default', name: '默认配置' }] }
}

export function savePluginProfiles(store: Store, profiles: StoredPluginProfiles) {
  store.put(pluginProfiles, profiles)
}

export function publicPluginProfiles({ active, items }: StoredPluginProfiles) {
  return { active, items: items.map(({ id, name }) => ({ id, name })) }
}

export function clearPluginPreferences(store: Store, id: string) {
  store.remove(pluginDisplay, id)
  store.remove(pluginProfiles, id)
}
