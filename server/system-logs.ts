import { stripVTControlCharacters } from 'node:util'
import { type Context, type Exporter, Logger, LoggerLevel, type Message } from 'cordis'
import { lifecycleMessage } from './lifecycle-logs.ts'
import type { Input } from './ui.ts'

type LogEntry = { id: number; time: string; level: Message['type']; source: string; text: string; ansiText?: string }
const limit = 3_000
const ansiLimit = limit * 4
const reservedSources = new Set(['loader', 'hmr', 'webui'])
const levels = new Set(['debug', 'info', 'warn', 'error'])
const sgr = /((?:\u001b\[|\u009b)[0-9;:]*m)/gu

function clean(value: string) {
  return stripVTControlCharacters(value.replace(sgr, '')).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '')
}

function cleanAnsi(value: string, trim = false) {
  const parts = value.split(sgr).map((part, index) => index % 2 === 0 ? clean(part) : part.replace('\u009b', '\u001b['))
  if (trim) {
    for (let index = 0; index < parts.length; index += 2) {
      parts[index] = parts[index].trimStart()
      if (parts[index]) break
    }
    for (let index = parts.length - 1; index >= 0; index -= 2) {
      parts[index] = parts[index].trimEnd()
      if (parts[index]) break
    }
  }
  return parts.join('')
}

function redact(text: string) {
  return text
    .replace(/(\b[a-z][a-z\d+.-]*:\/\/)[^\s/@]+@/giu, '$1[已隐藏]@')
    .replace(/(\b(?:cookie|set-cookie|authorization)\b["']?\s*[:=]\s*)[^\r\n]+/giu, '$1[已隐藏]')
    .replace(/(\b(?:bearer|basic)\s+)[^\s,;]+/giu, '$1[已隐藏]')
    .replace(/(\b(?:password|passwd|token|secret|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token)\b["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;&]+)/giu, '$1[已隐藏]')
}

function safeArgument(arg: unknown, colors = false) {
  if (typeof arg === 'string') return (colors ? cleanAnsi : clean)(arg.slice(0, limit))
  if (arg === null || ['undefined', 'number', 'boolean', 'bigint'].includes(typeof arg)) return arg
  if (arg instanceof Error) return '[异常详情已省略]'
  return '[结构化参数已省略]'
}

export class SystemLogs implements Exporter {
  readonly colors = false as const
  readonly maxLength = limit
  readonly levels = { default: LoggerLevel.DEBUG }
  readonly formatters = { o: String, O: String }
  private readonly ansiFormatter: Exporter = {
    colors: 2, maxLength: ansiLimit, formatters: this.formatters, export: message => this.export(message),
  }
  private readonly entries: LogEntry[] = []
  private readonly capacity: number
  private readonly changed: () => void
  private cursor = 0
  private discarded = 0

  constructor(changed: () => void, capacity = 1_000) {
    this.changed = changed
    this.capacity = capacity
  }

  attach(ctx: Context) {
    ctx.logger.exporter(this)
    for (const message of ctx.logger.buffer) this.record(message)
  }

  export(message: Message) {
    if (this.record(message)) this.changed()
  }

  read(input: Input) {
    const after = typeof input.after === 'number' && Number.isSafeInteger(input.after) && input.after >= 0 ? input.after : undefined
    const reset = after !== undefined && (after < this.discarded || after > this.cursor)
    const level = typeof input.level === 'string' && levels.has(input.level) ? input.level : undefined
    const search = typeof input.search === 'string' ? input.search.trim().slice(0, 200).toLowerCase() : ''
    const entries = this.entries.filter(entry =>
      (after === undefined || reset || after < entry.id) && (!level || entry.level === level) &&
      (!search || entry.source.toLowerCase().includes(search) || entry.text.toLowerCase().includes(search)))
    return { entries, cursor: this.cursor, reset }
  }

  private record(raw: Message) {
    if (!Number.isSafeInteger(raw.sn) || raw.sn <= this.cursor || !levels.has(raw.type)) return false
    const message = reservedSources.has(raw.name) ? lifecycleMessage(raw) : raw
    if (!message) return false
    try {
      const args = message.args.slice(0, 24)
      const text = redact(Logger.format(this, { ...message, args: args.map(arg => safeArgument(arg)) })).trim().slice(0, limit)
      if (!text) return false
      const source = redact(clean(message.name.slice(0, 100))).replace(/\s+/g, ' ').trim() || 'cordis'
      const entry: LogEntry = { id: message.sn, time: new Date(message.ts).toISOString(), source, level: message.type, text }
      const ansiText = cleanAnsi(Logger.format(this.ansiFormatter, { ...message, args: args.map(arg => safeArgument(arg, true)) }), true)
      // Color is only included when its visible content matches the redacted text.
      if (ansiText !== text && ansiText.length <= ansiLimit && clean(ansiText) === text) entry.ansiText = ansiText
      this.entries.push(entry)
      this.cursor = entry.id
      if (this.entries.length > this.capacity) this.discarded = this.entries.shift()!.id
      return true
    } catch {
      // Exporters must not propagate malformed records back to the logging plugin.
      return false
    }
  }
}
