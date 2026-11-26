import type { AdapterSpec } from '../adapters.ts'
import { baah } from './baah.ts'
import { bettergi } from './bettergi.ts'
import { hsr } from './hsr.ts'
import { m9a } from './m9a.ts'
import { maa } from './maa.ts'
import { mss } from './mss.ts'
import { oknte } from './oknte.ts'
import { okww } from './okww.ts'
import { whimbox } from './whimbox.ts'
import { zenless } from './zenless.ts'

export const gameAdapters: AdapterSpec[] = [maa, baah, bettergi, zenless, okww, oknte, whimbox, m9a, mss, hsr]
