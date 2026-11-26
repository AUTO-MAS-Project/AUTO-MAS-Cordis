'use strict'

const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { writeFile } = require('node:fs/promises')
const { join, posix, win32 } = require('node:path')
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, session, Tray } = require('electron')

const projectRoot = join(__dirname, '..')
const iconPath = join(__dirname, 'icon.png')
let token = process.env.MAS_TOKEN
let backend
let origin
let window
let tray
let quitting = false
let stoppingBackend = false

function startBackend() {
  return new Promise((resolve, reject) => {
    const cwd = app.isPackaged ? process.resourcesPath : projectRoot
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', MAS_HOST: '127.0.0.1', MAS_PORT: '0', MAS_TOKEN: token, MAS_HEADLESS: '0' }
    backend = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(projectRoot, 'server', 'main.ts')], {
      cwd, env, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })
    const timeout = setTimeout(() => reject(new Error('The web server took too long to start.')), 20000)
    backend.on('message', message => {
      if (message?.type !== 'mas-listening' || !Number.isInteger(message.port) || message.port < 1 || message.port > 65535) return
      clearTimeout(timeout)
      resolve(`http://127.0.0.1:${message.port}`)
    })
    backend.once('error', error => { clearTimeout(timeout); reject(error) })
    backend.once('exit', code => {
      clearTimeout(timeout)
      const error = new Error(`The web server exited${code === null ? '.' : ` with code ${code}.`}`)
      if (origin && !quitting) {
        dialog.showErrorBox('Cordis MAS', error.message)
        app.quit()
      }
      reject(error)
    })
  })
}

async function desktopOrigin() {
  if (!process.env.MAS_DESKTOP_URL) {
    token ||= randomBytes(32).toString('base64url')
    return startBackend()
  }
  const address = URL.parse(process.env.MAS_DESKTOP_URL)
  if (!address || address.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname)
    || address.username || address.password || address.pathname !== '/' || address.search || address.hash) {
    throw new Error('MAS_DESKTOP_URL must be a loopback HTTP origin, such as http://127.0.0.1:5141.')
  }
  try {
    const health = await fetch(new URL('/health', address), { redirect: 'error', signal: AbortSignal.timeout(3000) })
    const auth = await fetch(new URL('/api/auth', address), { redirect: 'error', signal: AbortSignal.timeout(3000) })
    if (!health.ok || (await health.json())?.ok !== true || !auth.ok || typeof (await auth.json())?.required !== 'boolean') {
      throw new Error('Unexpected backend status')
    }
  } catch {
    throw new Error('The Cordis MAS WebUI is unavailable at MAS_DESKTOP_URL.')
  }
  return address.origin
}

function sameOrigin(value, websocket = false) {
  try {
    const url = new URL(value)
    if (websocket && url.protocol === 'ws:') url.protocol = 'http:'
    return url.origin === origin
  } catch {
    return false
  }
}

function showWindow() {
  if (!origin || quitting) return
  if (window && !window.isDestroyed()) {
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    return
  }
  const desktopSession = session.fromPartition('cordis-mas-desktop')
  desktopSession.setPermissionCheckHandler(() => false)
  desktopSession.setPermissionRequestHandler((_contents, _permission, grant) => grant(false))
  desktopSession.webRequest.onBeforeSendHeaders((details, done) => {
    if (!token) return done({})
    const owner = sameOrigin(details.url, true)
    const authorization = `Bearer ${token}`
    const requestHeaders = Object.fromEntries(Object.entries(details.requestHeaders).filter(([name, value]) =>
      name.toLowerCase() !== 'authorization' || (!owner && value !== authorization)))
    if (owner) requestHeaders.Authorization = authorization
    done({ requestHeaders })
  })

  const mainWindow = new BrowserWindow({
    title: 'Cordis MAS', icon: iconPath, width: 1280, height: 820, minWidth: 680, minHeight: 480,
    show: false, autoHideMenuBar: !!tray,
    webPreferences: {
      session: desktopSession, preload: join(__dirname, 'preload.cjs'),
      nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false,
    },
  })
  window = mainWindow
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-attach-webview', event => event.preventDefault())
  for (const eventName of ['will-frame-navigate', 'will-redirect']) {
    mainWindow.webContents.on(eventName, event => {
      if (!event.isMainFrame || !sameOrigin(event.url)) event.preventDefault()
    })
  }
  mainWindow.on('close', event => {
    if (quitting || !tray || tray.isDestroyed()) return
    event.preventDefault()
    mainWindow.hide()
  })
  mainWindow.on('closed', () => { if (window === mainWindow) window = undefined })
  mainWindow.loadURL(origin).then(() => {
    if (!quitting && !mainWindow.isDestroyed()) mainWindow.show()
  }).catch(() => {
    if (quitting || mainWindow.isDestroyed()) return
    dialog.showErrorBox('Cordis MAS', 'The desktop window could not load the web interface.')
    app.quit()
  })
}

function installTray() {
  const image = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
  tray = new Tray(image)
  tray.setToolTip('Cordis MAS')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Cordis MAS', click: showWindow },
    { label: 'Quit', click: () => app.quit() },
  ]))
  tray.on('double-click', showWindow)
}

function nativeAction(name, handler) {
  ipcMain.handle(`mas-desktop:${name}`, (event, options) => {
    const frame = event.senderFrame
    if (!window || event.sender !== window.webContents || !frame || frame.parent || !sameOrigin(frame.url)) {
      throw new Error('Native action is unavailable from this page.')
    }
    return handler(window, options)
  })
}

function optionalTitle(title) {
  return typeof title === 'string' ? title.slice(0, 160) : undefined
}

function registerNativeActions() {
  nativeAction('pick-file', async (owner, options) => {
    const result = await dialog.showOpenDialog(owner, {
      title: optionalTitle(options?.title), properties: [options?.directory === true ? 'openDirectory' : 'openFile'],
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  })
  nativeAction('save-file', async (owner, options) => {
    if (typeof options?.contents !== 'string' || Buffer.byteLength(options.contents) > 16 * 1024 * 1024) {
      throw new Error('Save content must be text up to 16 MiB.')
    }
    const name = typeof options.suggestedName === 'string' ? win32.basename(posix.basename(options.suggestedName)) : ''
    const defaultPath = name && name !== '.' && name !== '..' && !name.includes('\0') ? name : 'cordis-mas.txt'
    const result = await dialog.showSaveDialog(owner, { title: optionalTitle(options.title), defaultPath })
    if (result.canceled || !result.filePath) return null
    await writeFile(result.filePath, options.contents, 'utf8')
    return result.filePath
  })
  nativeAction('notify', (_owner, options) => {
    if (!Notification.isSupported() || typeof options?.title !== 'string' || typeof options.body !== 'string') return false
    new Notification({ title: options.title.slice(0, 160), body: options.body.slice(0, 1000), icon: iconPath }).show()
    return true
  })
  nativeAction('hide-to-tray', owner => {
    if (!tray || tray.isDestroyed()) return false
    owner.hide()
    return true
  })
}

app.setName('Cordis MAS')
if (process.platform === 'win32') app.setAppUserModelId('CordisMAS.Desktop')

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', showWindow)
  app.on('activate', showWindow)
  // Relaunching the desktop or selecting the tray icon can recreate a closed window.
  app.on('window-all-closed', () => {})
  app.on('before-quit', event => {
    quitting = true
    if (!backend || backend.exitCode !== null || backend.signalCode !== null || !backend.pid) return
    event.preventDefault()
    if (stoppingBackend) return
    stoppingBackend = true
    const child = backend
    const timeout = setTimeout(() => { child.kill(); app.exit() }, 15000)
    child.once('exit', () => { clearTimeout(timeout); app.quit() })
    if (child.connected) child.disconnect()
    else child.kill()
  })
  app.whenReady().then(async () => {
    registerNativeActions()
    origin = await desktopOrigin()
    try {
      installTray()
    } catch {
      tray?.destroy()
      tray = undefined
      Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Cordis MAS', submenu: [{ role: 'quit' }] }]))
    }
    showWindow()
  }).catch(error => {
    if (quitting) return
    dialog.showErrorBox('Cordis MAS', error.message)
    app.quit()
  })
}
