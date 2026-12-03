/**
 * The desktop app (Electron, macOS and Windows): runs the local service (server/index.mjs) inside the app on a free
 * port, serving the built pages (dist/) beside its /api routes, and opens a window on it. One copy runs at a time (a
 * second launch brings the first one's window forward), since both would share the same projects and app data.
 *
 * STORYBOARD_DEV_URL (pnpm desktop): load that dev server instead; the service is then the one `pnpm dev` runs.
 *
 * Check for updates (in the app's menu and on the first screen) goes through preload.cjs to updater.cjs.
 */
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron')
const net = require('node:net')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const updater = require('./updater.cjs')

const ROOT = path.join(__dirname, '..')
let win = null

/** A port nobody is listening on (127.0.0.1). */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.unref()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
}

/** The service, started in this process: the address its pages are served at. */
async function startService() {
  const port = await freePort()
  process.env.STORYBOARD_SERVICE_PORT = String(port)
  process.env.STORYBOARD_STATIC_DIR = path.join(ROOT, 'dist')
  await import(pathToFileURL(path.join(ROOT, 'server', 'index.mjs')).href)
  const url = `http://127.0.0.1:${port}`
  for (let i = 0; i < 100; i++) { // (it listens a moment after loading)
    try { if ((await fetch(`${url}/api/health`)).ok) return url } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('The local service did not start')
}

function createWindow(url) {
  win = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: '#1e1f22',
    title: 'Storyboard Assistant',
    autoHideMenuBar: true, // (Windows: Alt shows it)
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, 'preload.cjs') },
  })
  const local = (u) => u.startsWith(url)
  // links to other sites open in the person's browser, not in the app
  win.webContents.setWindowOpenHandler(({ url: u }) => {
    if (!local(u) && /^https?:/.test(u)) shell.openExternal(u)
    return { action: local(u) ? 'allow' : 'deny' }
  })
  win.webContents.on('will-navigate', (e, u) => {
    if (local(u)) return
    e.preventDefault()
    if (/^https?:/.test(u)) shell.openExternal(u)
  })
  win.on('closed', () => { win = null })
  win.loadURL(url)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  let url = null
  app.on('second-instance', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })
  app.whenReady().then(async () => {
    try {
      url = process.env.STORYBOARD_DEV_URL || (await startService())
    } catch (e) {
      dialog.showErrorBox('Storyboard Assistant could not start', String(e?.stack || e))
      return app.quit()
    }
    serveUpdates(url)
    createWindow(url)
    reportLastUpdate()
    app.on('activate', () => { if (!win && url) createWindow(url) }) // (macOS: the Dock icon clicked with no window)
  })
  app.on('window-all-closed', () => app.quit()) // (the service stops with the app, so quit on macOS too)
}

/** The update steps the page can ask for (only our own pages). */
function serveUpdates(url) {
  let found = null, busy = false
  const ours = (e) => String(e.senderFrame?.url || '').startsWith(url)
  const where = () => ({ current: app.getVersion(), platform: process.platform, arch: process.arch })
  ipcMain.handle('update:info', (e) => ours(e) ? { version: app.getVersion(), canInstall: app.isPackaged && !process.env.STORYBOARD_DEV_URL } : null)
  ipcMain.handle('update:check', async (e) => {
    if (!ours(e)) return null
    found = await updater.check(where())
    return found
  })
  ipcMain.handle('update:install', async (e) => {
    if (!ours(e) || busy) return false
    if (!app.isPackaged || process.env.STORYBOARD_DEV_URL) throw new Error('Only the installed app can update itself (this one runs from the source)')
    if (!found?.newer) throw new Error('Check for updates first')
    busy = true
    try {
      const send = (got, total) => { if (!e.sender.isDestroyed()) e.sender.send('update:progress', { got, total }) }
      const p = await updater.prepare({ info: found, execPath: process.execPath, platform: process.platform, onProgress: send })
      updater.start(p, { pid: process.pid, platform: process.platform })
      setTimeout(() => app.quit(), 300) // (lets the page show "Restarting…")
      return true
    } finally { busy = false }
  })
}

/** If the last update's swap failed (the old copy was put back), say so once. */
function reportLastUpdate() {
  if (!app.isPackaged) return
  let r = null
  try { r = updater.lastResult(process.execPath, process.platform) } catch { return }
  if (r && !r.ok) {
    dialog.showMessageBox(win, {
      type: 'warning',
      message: 'The update could not be installed',
      detail: `Storyboard Assistant ${app.getVersion()} was kept. Install the new version by hand instead.

${r.log.slice(-1500)}`,
    })
  }
}
