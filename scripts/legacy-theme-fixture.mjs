// The pre-split theme browser suite copies this image as its third-party
// theme fixture. Resolve its historic file URL from the same verified archive
// as the plugin, without creating a shared file in the checkout.
import { copyFile as copy } from 'node:fs/promises'
import { moduleUrl } from './legacy-plugin-imports.mjs'

export { default } from 'node:fs/promises'
export * from 'node:fs/promises'

const legacyIcon = new URL('../server/themes/suzuran/plans.png', import.meta.url).href
export function copyFile(source, destination, mode) {
  if (source instanceof URL && source.href === legacyIcon) {
    source = new URL(moduleUrl('theme-suzuran', 'themes/suzuran/plans.png', 'assets/suzuran/plans.png'))
  }
  return copy(source, destination, mode)
}
