const { app, BrowserWindow, dialog, ipcMain, protocol, shell } = require('electron')
const { randomUUID } = require('crypto')
const fs = require('fs')
const path = require('path')

protocol.registerSchemesAsPrivileged([
  { scheme: 'storyboard-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
])

const PROJECT_FILE = 'project.json'
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.tif', '.tiff', '.psd'])
const PROJECT_DIRECTORIES = ['Artwork', 'References', 'Generated', 'Contact Sheets']

let mainWindow
let workspaceRoot = null
let activeProjectRoot = null
let projectWatcher = null
let watcherTimer = null

if (process.env.STORYBOARD_TEST_USER_DATA) {
  const testUserData = path.resolve(process.env.STORYBOARD_TEST_USER_DATA)
  fs.mkdirSync(testUserData, { recursive: true })
  app.setPath('userData', testUserData)
  app.disableHardwareAcceleration()
}

function isInside(root, target) {
  const relative = path.relative(root, target)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function projectPath(...parts) {
  if (!activeProjectRoot) throw new Error('No project is open')
  return path.join(activeProjectRoot, ...parts)
}

function projectFilePath() {
  return projectPath(PROJECT_FILE)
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

function defaultMetadata(root, title = path.basename(root)) {
  const now = new Date().toISOString()
  return {
    schemaVersion: 2,
    projectId: randomUUID(),
    title,
    createdAt: now,
    updatedAt: now,
    workspace: { frames: [], references: [] },
    generationJobs: [],
  }
}

function ensureProject(root, title) {
  activeProjectRoot = path.resolve(root)
  fs.mkdirSync(activeProjectRoot, { recursive: true })
  for (const directory of PROJECT_DIRECTORIES) fs.mkdirSync(projectPath(directory), { recursive: true })
  if (!fs.existsSync(projectFilePath())) writeMetadata(defaultMetadata(activeProjectRoot, title))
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
      source: relativePath.startsWith('Generated/') ? 'generated' : 'external',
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
    metadata: { ...metadata, workspace: hydrateWorkspace(metadata.workspace) },
    assets: scanFiles(),
  }
}

function settingsFilePath() {
  return path.join(app.getPath('userData'), 'settings.json')
}

function readSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFilePath(), 'utf8'))
    return {
      workspaceRoot: typeof parsed.workspaceRoot === 'string' ? parsed.workspaceRoot : null,
      recentProject: typeof parsed.recentProject === 'string' ? parsed.recentProject : null,
    }
  } catch {
    return { workspaceRoot: null, recentProject: null }
  }
}

function writeSettings(patch) {
  const target = settingsFilePath()
  const value = { ...readSettings(), ...patch }
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  return value
}

function isProjectDirectory(directory) {
  return Boolean(directory && fs.existsSync(path.join(directory, PROJECT_FILE)))
}

function isWorkspaceProject(directory) {
  if (!workspaceRoot || !directory) return false
  const resolved = path.resolve(directory)
  return isInside(workspaceRoot, resolved) && path.dirname(resolved) === workspaceRoot
}

function projectSummaries() {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) return []
  const projects = []
  for (const entry of fs.readdirSync(workspaceRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const rootPath = path.join(workspaceRoot, entry.name)
    if (!isProjectDirectory(rootPath)) continue
    try {
      const metadata = JSON.parse(fs.readFileSync(path.join(rootPath, PROJECT_FILE), 'utf8'))
      projects.push({
        rootPath,
        projectId: metadata.projectId,
        title: metadata.title || entry.name,
        createdAt: metadata.createdAt,
        updatedAt: metadata.updatedAt,
      })
    } catch (error) {
      console.warn(`Unable to read project ${rootPath}:`, error.message)
    }
  }
  return projects.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

function appState() {
  return {
    settings: { workspaceRoot },
    projects: projectSummaries(),
    currentProject: projectSnapshot(),
  }
}

function setWorkspace(directory) {
  workspaceRoot = path.resolve(directory)
  fs.mkdirSync(workspaceRoot, { recursive: true })
  if (activeProjectRoot && !isWorkspaceProject(activeProjectRoot)) {
    stopWatcher()
    activeProjectRoot = null
  }
  writeSettings({ workspaceRoot, recentProject: activeProjectRoot })
}

function restoreSettings() {
  const settings = readSettings()
  if (settings.workspaceRoot && fs.existsSync(settings.workspaceRoot)) workspaceRoot = path.resolve(settings.workspaceRoot)
  if (settings.recentProject && isWorkspaceProject(settings.recentProject) && isProjectDirectory(settings.recentProject)) {
    ensureProject(settings.recentProject)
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
      try {
        const changedPath = String(filename || '')
        if (!changedPath || changedPath === PROJECT_FILE || changedPath === `${PROJECT_FILE}.tmp`) return
        clearTimeout(watcherTimer)
        watcherTimer = setTimeout(() => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('project:changed', { filename: changedPath })
        }, 350)
      } catch (error) {
        console.warn('Project watcher event failed:', error.message)
      }
    })
  } catch (error) {
    console.warn('Project watcher unavailable:', error.message)
  }
}

function parseDataUrl(dataUrl) {
  if (!String(dataUrl).startsWith('data:')) throw new Error('Expected a data URL')
  const comma = dataUrl.indexOf(',')
  if (comma < 0) throw new Error('Malformed data URL')
  const metadata = dataUrl.slice(5, comma).split(';')
  const payload = dataUrl.slice(comma + 1)
  const isBase64 = metadata.includes('base64')
  return {
    mimeType: metadata[0] || 'application/octet-stream',
    buffer: Buffer.from(isBase64 ? payload : decodeURIComponent(payload), isBase64 ? 'base64' : 'utf8'),
  }
}

function extensionForMime(mimeType) {
  return { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }[mimeType] || '.png'
}

function mimeForExtension(extension) {
  return {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
  }[extension.toLowerCase()] || 'application/octet-stream'
}

function availableProjectDirectory(title) {
  if (!workspaceRoot) throw new Error('Choose a projects directory first')
  const base = safeName(title, 'Untitled Project')
  let target = path.join(workspaceRoot, base)
  let suffix = 2
  while (fs.existsSync(target)) {
    target = path.join(workspaceRoot, `${base} ${suffix}`)
    suffix += 1
  }
  return target
}

function installIpcHandlers() {
  ipcMain.handle('app:get-state', () => appState())

  ipcMain.handle('settings:choose-workspace', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose where Storyboard Assistant projects are stored',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || !result.filePaths[0]) return null
    setWorkspace(result.filePaths[0])
    return appState()
  })

  ipcMain.handle('settings:set-workspace', (_event, rootPath) => {
    setWorkspace(rootPath)
    return appState()
  })

  ipcMain.handle('project:create', (_event, input) => {
    const title = String(input?.title || '').trim()
    if (!title) throw new Error('Project name is required')
    const target = availableProjectDirectory(title)
    ensureProject(target, title)
    writeSettings({ recentProject: activeProjectRoot })
    startWatcher()
    return projectSnapshot()
  })

  ipcMain.handle('project:open', (_event, rootPath) => {
    const target = path.resolve(String(rootPath || ''))
    if (!isWorkspaceProject(target) || !isProjectDirectory(target)) throw new Error('Project is not in the configured projects directory')
    ensureProject(target)
    writeSettings({ recentProject: activeProjectRoot })
    startWatcher()
    return projectSnapshot()
  })

  ipcMain.handle('project:get-current', () => projectSnapshot())
  ipcMain.handle('project:refresh', () => projectSnapshot())

  ipcMain.handle('project:save-workspace', (_event, workspace) => {
    if (!activeProjectRoot) return null
    const strip = (item) => {
      const { imageUrl, url, ...persisted } = item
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
    const directory = projectPath('Generated', safeName(input.frameLabel || 'frame'), jobId)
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

  ipcMain.handle('project:open-folder', async () => {
    if (!activeProjectRoot) return false
    const error = await shell.openPath(activeProjectRoot)
    if (error) throw new Error(error)
    return true
  })

  ipcMain.handle('workspace:open-folder', async () => {
    if (!workspaceRoot) return false
    const error = await shell.openPath(workspaceRoot)
    if (error) throw new Error(error)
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
    console.log(`STORYBOARD_SMOKE_START ${JSON.stringify({ project: activeProjectRoot, page: process.env.STORYBOARD_DEV_URL || 'dist/index.html' })}`)
    const smokeTimeout = setTimeout(() => {
      console.error(`STORYBOARD_SMOKE_FAILED renderer did not finish loading; url=${mainWindow?.webContents.getURL() || 'unknown'}`)
      app.exit(1)
    }, 20000)
    mainWindow.webContents.once('did-fail-load', (_event, code, description, url) => {
      clearTimeout(smokeTimeout)
      console.error(`STORYBOARD_SMOKE_FAILED load error ${code} ${description}; url=${url}`)
      app.exit(1)
    })
    mainWindow.webContents.once('did-finish-load', async () => {
      clearTimeout(smokeTimeout)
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
    if (!requestedPath || !activeProjectRoot || !isInside(activeProjectRoot, requestedPath) || !fs.existsSync(requestedPath)) {
      return new Response('Not found', { status: 404 })
    }
    return new Response(fs.readFileSync(requestedPath), {
      headers: { 'content-type': mimeForExtension(path.extname(requestedPath)) },
    })
  })
  if (process.env.STORYBOARD_TEST_PROJECT) {
    workspaceRoot = path.dirname(path.resolve(process.env.STORYBOARD_TEST_PROJECT))
    ensureProject(process.env.STORYBOARD_TEST_PROJECT, 'Smoke Test')
  } else restoreSettings()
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
