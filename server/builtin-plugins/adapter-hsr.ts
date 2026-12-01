import { adapterFeature } from '../adapters.ts'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { hsr, hsrAccountChoices } from '../game-plugins/hsr.ts'
import { scopedProfileOptions } from '../game-plugins/profile-options.ts'
import { sraConfigRoot, sraProfiles } from '../game-plugins/sra.ts'
import type { Input } from '../ui.ts'

function lockPath(path: string) {
  let directory: string
  try { directory = realpathSync.native(path) } catch { directory = resolve(path) }
  return 'path:' + (process.platform === 'win32' ? directory.toLowerCase() : directory)
}

export default function createFeature() {
  return adapterFeature(hsr, { icon: new URL('./icons/hsr.png', import.meta.url), apply(ctx) {
    scopedProfileOptions(ctx, hsr.id, 'hsr.sra-profiles', sraProfiles)
    for (const engine of ['m7a', 'sra', 'combined'] as const) {
      scopedProfileOptions(ctx, hsr.id, `hsr.account.${engine}`, input => hsrAccountChoices(input, engine))
    }
    ctx.on('mas/script-resource-keys', (script, keys) => {
      if (script.adapter !== hsr.id) return
      const config = script.adapterConfig as Input ?? {}
      if (config.engine === 'sra' || config.engine === 'combined') keys.add(lockPath(sraConfigRoot()))
      if (config.engine === 'combined' && typeof config.sraInstallRoot === 'string') keys.add(lockPath(config.sraInstallRoot))
    })
  } })
}
