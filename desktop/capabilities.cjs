'use strict'

const ownerId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u

function createDesktopCapabilities({ platform, packaged, setTray, reveal, readLogin, writeLogin, closing }) {
  const supportsLogin = packaged && (platform === 'win32' || platform === 'darwin')
  let owner
  let tray = false
  let closeToTray = false
  let trayError = false
  let loginError = false

  function loginState() {
    if (!supportsLogin) return 'unsupported'
    try {
      const current = readLogin()
      if (current.requiresApproval) return 'requires-approval'
      if (loginError) return 'error'
      return current.enabled ? 'enabled' : 'disabled'
    } catch { return 'error' }
  }

  function status() {
    return { platform, tray, closeToTray, login: loginState(), trayError }
  }

  function configureTray(enabled, hide) {
    trayError = false
    try {
      tray = setTray(enabled)
      trayError = enabled && !tray
    } catch {
      tray = false
      trayError = enabled
    }
    closeToTray = tray && hide
    if (!closeToTray) reveal()
  }

  function configureLogin(enabled) {
    if (!supportsLogin) return
    loginError = false
    try {
      if (readLogin().registered !== enabled) writeLogin(enabled)
      const current = readLogin()
      loginError = current.registered !== enabled && !current.requiresApproval
    } catch { loginError = true }
  }

  function receive(message) {
    if (!message || message.type !== 'mas-desktop-request' || !Number.isSafeInteger(message.id) || message.id <= 0) return
    const reply = { type: 'mas-desktop-response', id: message.id }
    if (message.action === 'status') return { ...reply, status: status() }
    if (closing() || typeof message.owner !== 'string' || !ownerId.test(message.owner)) return reply
    if (message.action === 'apply') {
      const preferences = message.preferences
      if (!preferences || typeof preferences.tray !== 'boolean' || typeof preferences.closeToTray !== 'boolean' ||
          typeof preferences.openAtLogin !== 'boolean') return reply
      owner = message.owner
      configureTray(preferences.tray, preferences.closeToTray)
      configureLogin(preferences.openAtLogin)
    } else if (message.action === 'release') {
      if (owner === message.owner) {
        owner = undefined
        configureTray(false, false)
        configureLogin(false)
      }
    } else return reply
    return { ...reply, status: status() }
  }

  return {
    receive,
    shouldHideOnClose: () => closeToTray,
    enableAttachedTray: () => configureTray(true, true),
  }
}

module.exports = { createDesktopCapabilities }
