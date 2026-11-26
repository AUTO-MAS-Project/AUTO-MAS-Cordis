export type DesktopPreferences = { tray: boolean; closeToTray: boolean; openAtLogin: boolean }

export type DesktopStatus = {
  platform: string
  tray: boolean
  closeToTray: boolean
  login: 'enabled' | 'disabled' | 'requires-approval' | 'unsupported' | 'error'
  trayError: boolean
}

export interface DesktopHost {
  apply(owner: string, preferences: DesktopPreferences): Promise<DesktopStatus>
  release(owner: string): Promise<void>
  status(): Promise<DesktopStatus>
}

const requestType = 'mas-desktop-request'
const responseType = 'mas-desktop-response'
type Message = { type?: string; id?: number; status?: DesktopStatus }

export function processDesktopHost(): DesktopHost | undefined {
  const managed = process.env.MAS_MANAGED_DESKTOP === '1'
  delete process.env.MAS_MANAGED_DESKTOP
  if (!managed || !process.versions.electron || !process.connected || !process.send) return
  let sequence = 0

  function request(action: 'apply' | 'release' | 'status', owner?: string, preferences?: DesktopPreferences) {
    return new Promise<DesktopStatus>((resolve, reject) => {
      const id = ++sequence
      const disconnect = () => finish(new Error('桌面客户端连接已关闭'))
      const response = (message: Message | null) => {
        if (message?.type !== responseType || message.id !== id) return
        finish(undefined, message.status)
      }
      const timer = setTimeout(() => finish(new Error('桌面客户端未响应')), 4000)
      timer.unref()
      function finish(error?: Error, status?: DesktopStatus) {
        clearTimeout(timer)
        process.removeListener('message', response)
        process.removeListener('disconnect', disconnect)
        if (status) resolve(status)
        else reject(error ?? new Error('桌面客户端未接受此操作'))
      }
      if (!process.connected || !process.send) {
        disconnect()
        return
      }
      process.on('message', response)
      process.once('disconnect', disconnect)
      try {
        process.send({ type: requestType, id, action, owner, preferences }, error => {
          if (error) disconnect()
        })
      } catch { disconnect() }
    })
  }

  return {
    apply: (owner, preferences) => request('apply', owner, preferences),
    release: async owner => { if (process.connected) await request('release', owner) },
    status: () => request('status'),
  }
}
