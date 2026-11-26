'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createDesktopCapabilities } = require('./capabilities.cjs')

const first = '00000000-0000-0000-0000-000000000001'
const second = '00000000-0000-0000-0000-000000000002'
const defaults = { tray: true, closeToTray: true, openAtLogin: false }

function host({ platform = 'win32', packaged = true, trayAvailable = true } = {}) {
  const changes = []
  let registered = false
  let quitting = false
  const capabilities = createDesktopCapabilities({
    platform, packaged,
    setTray: enabled => { changes.push(['tray', enabled]); return trayAvailable && enabled },
    reveal: () => changes.push(['reveal']),
    closing: () => quitting,
    readLogin: () => ({ registered, enabled: registered, requiresApproval: false }),
    writeLogin: enabled => { registered = enabled; changes.push(['login', enabled]) },
  })
  let id = 0
  const send = (action, owner, preferences) => capabilities.receive({ type: 'mas-desktop-request', id: ++id, action, owner, preferences })
  return { changes, capabilities, send, quit: () => { quitting = true } }
}

test('desktop preferences control tray and login until the owning scope releases them', () => {
  const { changes, capabilities, send } = host()
  assert.deepEqual(send('apply', first, defaults).status,
    { platform: 'win32', tray: true, closeToTray: true, login: 'disabled', trayError: false })
  assert.equal(capabilities.shouldHideOnClose(), true)
  assert.deepEqual(changes, [['tray', true]])
  const newer = send('apply', second, { ...defaults, closeToTray: false, openAtLogin: true }).status
  assert.equal(newer.tray, true)
  assert.equal(newer.closeToTray, false)
  assert.equal(newer.login, 'enabled')
  assert.equal(send('release', first).status.login, 'enabled')
  assert.deepEqual(changes.slice(-3), [['tray', true], ['reveal'], ['login', true]])
  assert.deepEqual(send('release', second).status,
    { platform: 'win32', tray: false, closeToTray: false, login: 'disabled', trayError: false })
  assert.deepEqual(changes.slice(-3), [['tray', false], ['reveal'], ['login', false]])
})

test('the private host rejects invalid messages and leaves login registration in place during quit', () => {
  const { send, changes, capabilities, quit } = host({ platform: 'darwin' })
  assert.equal(capabilities.receive({ type: 'mas-listening', port: 1 }), undefined)
  assert.equal(send('apply', first, { ...defaults, openAtLogin: 'true' }).status, undefined)
  assert.equal(send('apply', first, { ...defaults, openAtLogin: true }).status.login, 'enabled')
  quit()
  assert.equal(send('release', first).status, undefined)
  assert.deepEqual(changes, [['tray', true], ['login', true]])
})

test('Linux and an unpackaged desktop leave OS login state alone', () => {
  const linux = host({ platform: 'linux', trayAvailable: false })
  assert.deepEqual(linux.send('apply', first, { ...defaults, openAtLogin: true }).status,
    { platform: 'linux', tray: false, closeToTray: false, login: 'unsupported', trayError: true })
  assert(!linux.capabilities.shouldHideOnClose())
  assert.deepEqual(linux.changes, [['tray', true], ['reveal']])
  const dev = host({ packaged: false })
  dev.capabilities.enableAttachedTray()
  assert.equal(dev.send('status').status.login, 'unsupported')
  assert.deepEqual(dev.changes, [['tray', true]])
})
