import type { TargetHost } from './targets.ts'

export function isTcp(address: string) {
  return /^(?:[\w.-]+|\[[\dA-Fa-f:]+\]):\d{1,5}$/.test(address)
}

export function sameAdbEndpoint(first: string, second: string) {
  const normalize = (value: string) => value.toLowerCase().replace(/^(?:localhost|\[::1\]):/u, '127.0.0.1:')
  return normalize(first) === normalize(second)
}

export async function waitReady<T>(read: () => Promise<T | undefined>, signal: AbortSignal, runtime: Pick<TargetHost, 'pause'>,
  owned?: { exited(): boolean }): Promise<T> {
  for (;;) {
    signal.throwIfAborted()
    if (owned?.exited()) throw new Error('启动程序提前退出，请直接配置可跟踪的前台可执行文件')
    const result = await read()
    signal.throwIfAborted()
    if (result !== undefined) return result
    await runtime.pause(500, signal)
  }
}
