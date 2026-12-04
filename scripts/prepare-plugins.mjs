import { parseArgs } from 'node:util'
import { prepareExternalPlugins, promoteExternalLock } from './external-plugin-archives.mjs'

const { values } = parseArgs({ options: { promote: { type: 'boolean' } } })
const plugins = await prepareExternalPlugins()
if (values.promote) await promoteExternalLock(plugins)
console.log(`Verified ${plugins.length} external plugin archives${values.promote ? ' and updated the release locks' : ''}.`)
