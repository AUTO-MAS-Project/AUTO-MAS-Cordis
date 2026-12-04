import { parseArgs } from 'node:util'
import { prepareExternalPlugins, promoteExternalLock } from './external-plugin-archives.mjs'

const { values } = parseArgs({ options: { promote: { type: 'boolean' } } })
// Source checkouts resolve the SDK workspace through its built package exports.
await import('../packages/plugin-sdk/build.mjs')
const plugins = await prepareExternalPlugins()
if (values.promote) await promoteExternalLock(plugins)
console.log(`Verified ${plugins.length} external plugin archives${values.promote ? ' and updated the release locks' : ''}.`)
