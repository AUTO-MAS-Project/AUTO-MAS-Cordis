import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'

export type LegacyRecord = Record<string, unknown>

export function record(value: unknown): LegacyRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as LegacyRecord : {}
}

export function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? redactText(value) : fallback
}

function redactText(value: string): string {
  if (/^\s*(?:DPAPI:|AQAAANCMnd8BFdERjHoAwECl)/i.test(value)) return '[redacted]'
  return value
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/(https?:\/\/[^\s]+?\/webhooks?\/)[^\s"']+/gi, '$1[redacted]')
    .replace(/(https?:\/\/api\.telegram\.org\/bot)[^/\s]+/gi, '$1[redacted]')
    .replace(/(\b(?:bearer|basic)\s+)[\w.+/=-]+/gi, '$1[redacted]')
    .replace(/(\b(?:api[-_]?key|password|passwd|access[-_]?token|refresh[-_]?token|token|secret|cdk)(?:\s*[:=]\s*|\s+))(?:"[^"]*"|'[^']*'|[^\s&#;,]+)/gi, '$1[redacted]')
}

const sensitiveKey = /(?:password|passwd|passphrase|secret|credentials?|token|apikey|privatekey|accesskey|serverchankey|cdk|authorization|cookies?|headers)$/i
const sensitiveOption = /^[-/]{1,2}[\w-]*(?:password|passwd|passphrase|secret|token|api[-_]?key|cdk)$/i

export function scrub(value: unknown, webhook = false, ancestors = new Set<object>()): unknown {
  if (typeof value === 'string') {
    const input = value.trimStart()
    if (input.startsWith('{') || input.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(input)
        const cleaned = JSON.stringify(scrub(parsed, webhook))
        if (cleaned !== JSON.stringify(parsed)) return cleaned
      } catch {
        // Some opaque strings use brackets without representing JSON.
      }
    }
    return redactText(value)
  }
  if (!value || typeof value !== 'object') return value
  if (ancestors.has(value)) return '[recursive reference omitted]'
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item, index) => typeof value[index - 1] === 'string' && sensitiveOption.test(value[index - 1])
        ? '[redacted]' : scrub(item, webhook, ancestors))
    }
    const entries: [string, unknown][] = []
    for (const [key, item] of Object.entries(value)) {
      const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase()
      const isWebhook = normalized.includes('webhook')
      if (sensitiveKey.test(normalized) || (webhook && normalized === 'url') || (isWebhook && typeof item === 'string' && /^https?:\/\//i.test(item))) continue
      entries.push([key, scrub(item, webhook || isWebhook, ancestors)])
    }
    return Object.fromEntries(entries)
  } finally {
    ancestors.delete(value)
  }
}

export async function sourcePath(root: string, path: string): Promise<string | undefined> {
  try {
    const absolute = await realpath(path)
    const fromRoot = relative(root, absolute)
    if (fromRoot === '..' || fromRoot.startsWith('..' + sep) || isAbsolute(fromRoot)) {
      throw new Error('Source path is outside the chosen folder')
    }
    return absolute
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export async function readSource(root: string, path: string): Promise<string | undefined> {
  const absolute = await sourcePath(root, path)
  return absolute === undefined ? undefined : readFile(absolute, 'utf8')
}
