const { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } = require('electron')
const { randomUUID } = require('crypto')
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')

protocol.registerSchemesAsPrivileged([
  { scheme: 'storyboard-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
])

const INTERNAL_FOLDER = 'Storyboard Assistant'
const PROJECT_FILE = 'project.json'
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.tif', '.tiff', '.psd'])

let mainWindow
let activeProjectRoot = null
let projectWatcher = null
let watcherTimer = null

function isInside(root, target) {
  const relative = path.relative(root, target)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function internalPath(...parts) {
  if (!activeProjectRoot) throw new Error('No project is open')
  return path.join(activeProjectRoot, INTERNAL_FOLDER, ...parts)
}

function projectFilePath() {
  return internalPath(PROJECT_FILE)
}

function assetUrl(absolutePath) {
  return `storyboard-asset://local/?path=${encodeURIComponent(absolutePath)}`
}

function safeName(value, fallback = 'asset') {
  const cleaned = String(value || fallback).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim()
  return cleaned || fallback
}

function relativeProjectPath(absolutePath) {
  return path.relative(activeProjectRoot, absolutePath).split(path.sep).join('/')
}

function resolveProjectPath(relativePath) {
  const resolved = path.resolve(activeProjectRoot, relativePath)
  if (!isInside(activeProjectRoot, resolved)) throw new Error('Path escapes the active project')
  return resolved
}

function defaultMetadata(root) {
  const now = new Date().toISOString()
  return {
    schemaVersion: 1,
    projectId: randomUUID(),
    title: path.basename(root),
    createdAt: now,
    updatedAt: now,
    workspace: { frames: [], references: [] },
    generationJobs: [],
  }
}

function ensureProject(root) {
  activeProjectRoot = path.resolve(root)
  fs.mkdirSync(internalPath('Generated'), { recursive: true })
  fs.mkdirSync(internalPath('Previews'), { recursive: true })
  fs.mkdirSync(internalPath('Contact Sheets'), { recursive: true })
  fs.mkdirSync(path.join(activeProjectRoot, 'Artwork'), { recursive: true })
  fs.mkdirSync(path.join(activeProjectRoot, 'References'), { recursive: true })
  if (!fs.existsSync(projectFilePath())) writeMetadata(defaultMetadata(activeProjectRoot))
}

function readMetadata() {
  return JSON.parse(fs.readFileSync(projectFilePath(), 'utf8'))
}

function writeMetadata(metadata) {
  const target = projectFilePath()
  const temporary = `${target}.tmp`
  const value = { ...metadata, updatedAt: new Date().toISOString() }
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  fs.renameSync(temporary, target)
  return value
}

function scanFiles(directory = activeProjectRoot, results = []) {
  if (!directory || !fs.existsSync(directory)) return results
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      scanFiles(absolutePath, results)
      continue
    }
    const extension = path.extname(entry.name).toLowerCase()
    if (!IMAGE_EXTENSIONS.has(extension)) continue
    const stat = fs.statSync(absolutePath)
    const relativePath = relativeProjectPath(absolutePath)
    results.push({
      id: relativePath.toLowerCase(),
      name: entry.name,
      relativePath,
      extension,
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      imageUrl: extension === '.psd' ? null : assetUrl(absolutePath),
      source: relativePath.startsWith(`${INTERNAL_FOLDER}/Generated/`) ? 'generated' : 'external',
    })
  }
  return results.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
}

function hydrateWorkspace(workspace = {}) {
  const hydrate = (item) => {
    if (!item.filePath) return item
    const absolutePath = resolveProjectPath(item.filePath)
    return { ...item, imageUrl: fs.existsSync(absolutePath) ? assetUrl(absolutePath) : '' }
  }
  return {
    frames: Array.isArray(workspace.frames) ? workspace.frames.map(hydrate) : [],
    references: Array.isArray(workspace.references) ? workspace.references.map(hydrate) : [],
  }
}

function projectSnapshot() {
  if (!activeProjectRoot) return null
  const metadata = readMetadata()
  return {
    rootPath: activeProjectRoot,
    internalPath: internalPath(),
    metadata: { ...metadata, workspace: hydrateWorkspace(metadata.workspace) },
    assets: scanFiles(),
  }
}

function persistRecentProject(root) {
  const settingsPath = path.join(app.getPath('userData'), 'settings.json')
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
  fs.writeFileSync(settingsPath, JSON.stringify({ recentProject: root }, null, 2), 'utf8')
}

function restoreRecentProject() {
  try {
    const settingsPath = path.join(app.getPath('userData'), 'settings.json')
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    if (settings.recentProject && fs.existsSync(settings.recentProject)) ensureProject(settings.recentProject)
  } catch {
    // First launch or a moved project is expected.
  }
}

function stopWatcher() {
  if (projectWatcher) projectWatcher.close()
  projectWatcher = null
  if (watcherTimer) clearTimeout(watcherTimer)
}

function startWatcher() {
  stopWatcher()
  if (!activeProjectRoot) return
  try {
    projectWatcher = fs.watch(activeProjectRoot, { recursive: true }, (_event, filename) => {
      if (!filename || filename.includes(`${INTERNAL_FOLDER}${path.sep}${PROJECT_FILE}`)) return
      clearTimeout(watcherTimer)
      watcherTimer = setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('project:changed', { filename })
      }, 350)
    })
  } catch (error) {
    console.warn('Project watcher unavailable:', error.message)
  }
}

function parseDataUrl(dataUrl) {
  const match = /^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,(.+)$/s.exec(dataUrl)
  if (!match) throw new Error('Expected a base64 data URL')
  return { mimeType: match[1] || 'application/octet-stream', buffer: Buffer.from(match[2], 'base64') }
}

function extensionForMime(mimeType) {
  return { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }[mimeType] || '.png'
}

function installIpcHandlers() {
  ipcMain.handle('project:choose', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose a Storyboard Assistant project folder',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || !result.filePaths[0]) return null
    ensureProject(result.filePaths[0])
    persistRecentProject(activeProjectRoot)
    startWatcher()
    return projectSnapshot()
  })

  ipcMain.handle('project:get-current', () => projectSnapshot())
  ipcMain.handle('project:refresh', () => projectSnapshot())

  ipcMain.handle('project:save-workspace', (_event, workspace) => {
    if (!activeProjectRoot) return null
    const strip = (item) => {
      const { imageUrl, ...persisted } = item
      return persisted
    }
    const metadata = readMetadata()
    metadata.workspace = {
      frames: Array.isArray(workspace.frames) ? workspace.frames.map(strip) : [],
      references: Array.isArray(workspace.references) ? workspace.references.map(strip) : [],
    }
    writeMetadata(metadata)
    return true
  })

  ipcMain.handle('project:write-import', (_event, input) => {
    const { buffer, mimeType } = parseDataUrl(input.dataUrl)
    const bucket = input.bucket === 'References' ? 'References' : 'Artwork'
    const suppliedExtension = path.extname(input.filename || '')
    const extension = suppliedExtension || extensionForMime(mimeType)
    const base = safeName(path.basename(input.filename || 'import', suppliedExtension))
    const directory = path.join(activeProjectRoot, bucket)
    fs.mkdirSync(directory, { recursive: true })
    let target = path.join(directory, `${base}${extension}`)
    if (fs.existsSync(target)) target = path.join(directory, `${base}-${Date.now()}${extension}`)
    fs.writeFileSync(target, buffer)
    return { filePath: relativeProjectPath(target), imageUrl: assetUrl(target) }
  })

  ipcMain.handle('project:save-generation', (_event, input) => {
    const jobId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`
    const directory = internalPath('Generated', safeName(input.frameLabel || 'frame'), jobId)
    fs.mkdirSync(directory, { recursive: true })
    const candidates = input.candidates.map((candidate, index) => {
      const { buffer, mimeType } = parseDataUrl(candidate.imageUrl)
      const target = path.join(directory, `candidate-${candidate.label || index + 1}${extensionForMime(mimeType)}`)
      fs.writeFileSync(target, buffer)
      return { ...candidate, filePath: relativeProjectPath(target), imageUrl: assetUrl(target) }
    })
    const jobRecord = {
      id: jobId,
      createdAt: new Date().toISOString(),
      sourceFrameId: input.sourceFrameId,
      instruction: input.instruction,
      strokes: input.strokes,
      referenceIds: input.referenceIds,
      candidates: candidates.map(({ imageUrl, ...candidate }) => candidate),
    }
    fs.writeFileSync(path.join(directory, 'generation.json'), `${JSON.stringify(jobRecord, null, 2)}\n`, 'utf8')
    const metadata = readMetadata()
    metadata.generationJobs = [...(metadata.generationJobs || []), jobRecord]
    writeMetadata(metadata)
    return { jobId, candidates }
  })

  ipcMain.handle('project:show-in-folder', (_event, relativePath) => {
    const target = resolveProjectPath(relativePath)
    shell.showItemInFolder(target)
    return true
  })
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 900,
    minHeight: 680,
    backgroundColor: '#171816',
    title: 'Storyboard Assistant',
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  if (process.env.STORYBOARD_DEV_URL) mainWindow.loadURL(process.env.STORYBOARD_DEV_URL)
  else mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))

  if (process.env.STORYBOARD_SMOKE_TEST === '1') {
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const result = await mainWindow.webContents.executeJavaScript(`(async () => {
          const api = window.storyboardDesktop
          const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xw5nAAAAAElFTkSuQmCC'
          const imported = await api.writeImport({ bucket: 'Artwork', filename: 'smoke-frame.png', dataUrl: pixel })
          const generation = await api.saveGeneration({
            frameLabel: 'frame-001',
            sourceFrameId: 'smoke-frame',
            instruction: 'smoke test direction',
            strokes: [],
            referenceIds: [],
            candidates: [
              { id: 'a', label: 'A', description: 'smoke A', imageUrl: pixel },
              { id: 'b', label: 'B', description: 'smoke B', imageUrl: pixel }
            ]
          })
          await api.saveWorkspace({
            frames: [{ id: 'smoke-frame', number: 1, imageUrl: imported.imageUrl, filePath: imported.filePath, createdAt: Date.now() }],
            references: []
          })
          const snapshot = await api.refreshProject()
          return { assets: snapshot.assets.length, jobs: snapshot.metadata.generationJobs.length, framePath: imported.filePath, candidates: generation.candidates.length }
        })()`)
        console.log(`STORYBOARD_SMOKE_OK ${JSON.stringify(result)}`)
        app.exit(0)
      } catch (error) {
        console.error('STORYBOARD_SMOKE_FAILED', error)
        app.exit(1)
      }
    })
  }
}

app.whenReady().then(() => {
  protocol.handle('storyboard-asset', (request) => {
    const requestedPath = new URL(request.url).searchParams.get('path')
    if (!requestedPath || !activeProjectRoot || !isInside(activeProjectRoot, requestedPath)) {
      return new Response('Not found', { status: 404 })
    }
    return net.fetch(pathToFileURL(requestedPath).toString())
  })
  if (process.env.STORYBOARD_TEST_PROJECT) ensureProject(process.env.STORYBOARD_TEST_PROJECT)
  else restoreRecentProject()
  installIpcHandlers()
  startWatcher()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  stopWatcher()
  if (process.platform !== 'darwin') app.quit()
})
