import { isIP } from 'node:net'
import { ConsoleExporter } from '@cordisjs/logger-console'
import type { Message } from 'cordis'

export const webUiListeningFormat = 'AUTO-MASC WebUI: http://%s:%d'

export const hmrLogMessages = {
  watching: 'Watching plugin modules and package files.',
  deferred: 'Reload deferred while tasks are active or a plugin is being changed.',
  aborted: 'A changed module could not be imported. Its previous version remains active.',
  skipped: 'Some module changes require a backend restart.',
  reconciled: 'Reconciled %d component fiber(s).',
  failed: 'Reconciliation did not finish. Check the changed modules and try again.',
  watcherError: 'A plugin directory watcher stopped. Restart the backend to resume watching it.',
} as const

const hmrInfoMessages = new Set<string>([hmrLogMessages.watching, hmrLogMessages.deferred])
const hmrWarningMessages = new Set<string>([hmrLogMessages.aborted, hmrLogMessages.skipped, hmrLogMessages.failed, hmrLogMessages.watcherError])

function isAddress(host: unknown): boolean {
  return typeof host === 'string' && (isIP(host) === 4 ||
    (host.startsWith('[') && host.endsWith(']') && isIP(host.slice(1, -1)) === 6))
}

// Export only explicit lifecycle messages. Other log payloads can contain
// plugin exceptions, file contents, and configuration values.
export class LoaderConsoleExporter extends ConsoleExporter {
  override export(message: Message) {
    const [format, first, second] = message.args
    if (message.name === 'loader') {
      if (message.type === 'info' && format === '%s component %C' &&
        ['apply', 'reload', 'unload'].includes(first) && typeof second === 'string') {
        super.export({ ...message, args: [format, first, second.replace(/[\u0000-\u001f\u007f-\u009f]/gu, '?')] })
      }
    } else if (message.name === 'hmr') {
      if (message.type === 'info' && format === hmrLogMessages.reconciled &&
        message.args.length === 2 && Number.isSafeInteger(first) && first > 0) {
        super.export(message)
      } else if (message.args.length === 1 && typeof format === 'string' &&
        (message.type === 'info' && hmrInfoMessages.has(format) || message.type === 'warn' && hmrWarningMessages.has(format))) {
        super.export(message)
      }
    } else if (message.name === 'webui' && message.type === 'info' && format === webUiListeningFormat &&
      message.args.length === 3 && isAddress(first) && Number.isInteger(second) && second > 0 && second <= 65535) {
      super.export(message)
    }
  }
}
