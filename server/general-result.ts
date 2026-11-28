import type { Adapter, Script } from './execution.ts'
import type { RunOptions } from './run-lifecycle.ts'

export function generalResultRules(input: Record<string, unknown>) {
  const read = (key: string) => {
    const value = typeof input[key] === 'string' ? input[key].trim() : ''
    if (value.length > 300 || /[\r\n]/u.test(value)) throw new Error('日志匹配内容必须是 300 字符以内的单行文本')
    return value || undefined
  }
  const startupText = read('startupText')
  const successText = read('successText')
  const failureText = read('failureText')
  const startupTimeout = startupText ? Number(input.startupTimeout ?? 30) : undefined
  if (startupTimeout !== undefined && (!Number.isInteger(startupTimeout) || startupTimeout < 1 || startupTimeout > 300)) {
    throw new Error('启动检查时限必须介于 1 至 300 秒')
  }
  return { startupText, startupTimeout, successText, failureText }
}

export async function withGeneralResult(script: Script, options: RunOptions, dispatch: Adapter): Promise<void> {
  const source = script.adapterConfig && typeof script.adapterConfig === 'object'
    ? script.adapterConfig as Record<string, unknown> : script
  const { startupText, startupTimeout, successText, failureText } = generalResultRules(source)
  if (!startupText && !successText && !failureText) return dispatch(script, options)
  const monitor = new AbortController()
  let ready = false
  let success = false
  let deadline: ReturnType<typeof setTimeout> | undefined
  const markReady = () => {
    if (ready || monitor.signal.aborted) return
    ready = true
    clearTimeout(deadline)
    options.started?.()
  }
  try {
    await dispatch(script, {
      ...options,
      signal: AbortSignal.any([options.signal, monitor.signal]),
      started: () => {
        if (!startupText) return markReady()
        if (ready || deadline) return
        deadline = setTimeout(() => monitor.abort(new Error('启动检查超时：未检测到配置的日志文本')), startupTimeout! * 1000)
        deadline.unref()
      },
      log(line) {
        options.log(line)
        if (failureText && line.includes(failureText)) monitor.abort(new Error('匹配到配置的失败日志'))
        if (successText && line.includes(successText)) success = true
        if (startupText && line.includes(startupText)) markReady()
      },
    })
    options.signal.throwIfAborted()
    monitor.signal.throwIfAborted()
    if (startupText && !ready) throw new Error('脚本已退出，但未检测到配置的启动日志')
    if (successText && !success) throw new Error('脚本已退出，但未检测到配置的成功日志')
  } finally { clearTimeout(deadline) }
}
