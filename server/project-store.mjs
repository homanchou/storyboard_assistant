import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'

const PROJECT_FILE = 'project.json'
const PROJECT_DIRECTORIES = ['Artwork', 'References', 'Generated', 'Contact Sheets']
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.tif', '.tiff', '.psd'])

function isInside(root, target) {
  const relative = path.relative(root, target)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function safeName(value, fallback = 'asset') {
  const cleaned = String(value || fallback).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim()
  return cleaned || fallback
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

export class ProjectStore {
  constructor({ settingsPath, assetUrl } = {}) {
    this.settingsPath = settingsPath || path.join(os.homedir(), '.storyboard-assistant', 'settings.json')
    this.assetUrl = assetUrl || ((relativePath) => `/api/assets?path=${encodeURIComponent(relativePath)}`)
    this.workspaceRoot = null
    this.activeProjectRoot = null
    this.restore()
  }

  readSettings() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'))
      return {
        workspaceRoot: typeof parsed.workspaceRoot === 'string' ? parsed.workspaceRoot : null,
        recentProject: typeof parsed.recentProject === 'string' ? parsed.recentProject : null,
      }
    } catch {
      return { workspaceRoot: null, recentProject: null }
    }
  }

  writeSettings(patch) {
    const value = { ...this.readSettings(), ...patch }
    fs.mkdirSync(path.dirname(this.settingsPath), { recursive: true })
    fs.writeFileSync(this.settingsPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    return value
  }

  restore() {
    const settings = this.readSettings()
    if (settings.workspaceRoot && fs.existsSync(settings.workspaceRoot)) this.workspaceRoot = path.resolve(settings.workspaceRoot)
    if (settings.recentProject && this.isWorkspaceProject(settings.recentProject) && this.isProjectDirectory(settings.recentProject)) {
      this.activeProjectRoot = path.resolve(settings.recentProject)
      this.ensureProjectDirectories()
    }
  }

  defaultWorkspaceRoot() {
    return path.join(os.homedir(), 'Storyboard Assistant Projects')
  }

  isProjectDirectory(directory) {
    return Boolean(directory && fs.existsSync(path.join(directory, PROJECT_FILE)))
  }

  isWorkspaceProject(directory) {
    if (!this.workspaceRoot || !directory) return false
    const resolved = path.resolve(directory)
    return isInside(this.workspaceRoot, resolved) && path.dirname(resolved) === this.workspaceRoot
  }

  projectPath(...parts) {
    if (!this.activeProjectRoot) throw new Error('No project is open')
    return path.join(this.activeProjectRoot, ...parts)
  }

  projectFilePath() {
    return this.projectPath(PROJECT_FILE)
  }

  relativeProjectPath(absolutePath) {
    return path.relative(this.activeProjectRoot, absolutePath).split(path.sep).join('/')
  }

  resolveProjectPath(relativePath) {
    const resolved = path.resolve(this.activeProjectRoot, relativePath)
    if (!isInside(this.activeProjectRoot, resolved)) throw new Error('Path escapes the active project')
    return resolved
  }

  defaultMetadata(title) {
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

  ensureProjectDirectories() {
    fs.mkdirSync(this.activeProjectRoot, { recursive: true })
    for (const directory of PROJECT_DIRECTORIES) fs.mkdirSync(this.projectPath(directory), { recursive: true })
  }

  readMetadata() {
    return JSON.parse(fs.readFileSync(this.projectFilePath(), 'utf8'))
  }

  writeMetadata(metadata) {
    const target = this.projectFilePath()
    const temporary = `${target}.tmp`
    const value = { ...metadata, updatedAt: new Date().toISOString() }
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    fs.renameSync(temporary, target)
    return value
  }

  setWorkspaceRoot(directory) {
    if (!directory || !String(directory).trim()) throw new Error('Projects directory is required')
    this.workspaceRoot = path.resolve(String(directory).trim())
    fs.mkdirSync(this.workspaceRoot, { recursive: true })
    if (this.activeProjectRoot && !this.isWorkspaceProject(this.activeProjectRoot)) this.activeProjectRoot = null
    this.writeSettings({ workspaceRoot: this.workspaceRoot, recentProject: this.activeProjectRoot })
    return this.appState()
  }

  listProjects() {
    if (!this.workspaceRoot || !fs.existsSync(this.workspaceRoot)) return []
    const projects = []
    for (const entry of fs.readdirSync(this.workspaceRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const rootPath = path.join(this.workspaceRoot, entry.name)
      if (!this.isProjectDirectory(rootPath)) continue
      try {
        const metadata = JSON.parse(fs.readFileSync(path.join(rootPath, PROJECT_FILE), 'utf8'))
        projects.push({
          rootPath,
          projectId: metadata.projectId,
          title: metadata.title || entry.name,
          createdAt: metadata.createdAt,
          updatedAt: metadata.updatedAt,
        })
      } catch {
        // A malformed folder is not a project the launcher should offer.
      }
    }
    return projects.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  }

  createProject(title) {
    if (!this.workspaceRoot) throw new Error('Choose a projects directory first')
    const projectTitle = String(title || '').trim()
    if (!projectTitle) throw new Error('Project name is required')
    const base = safeName(projectTitle, 'Untitled Project')
    let target = path.join(this.workspaceRoot, base)
    let suffix = 2
    while (fs.existsSync(target)) target = path.join(this.workspaceRoot, `${base} ${suffix++}`)
    this.activeProjectRoot = target
    this.ensureProjectDirectories()
    this.writeMetadata(this.defaultMetadata(projectTitle))
    this.writeSettings({ recentProject: target })
    return this.snapshot()
  }

  openProject(rootPath) {
    const target = path.resolve(String(rootPath || ''))
    if (!this.isWorkspaceProject(target) || !this.isProjectDirectory(target)) throw new Error('Project is not in the configured projects directory')
    this.activeProjectRoot = target
    this.ensureProjectDirectories()
    this.writeSettings({ recentProject: target })
    return this.snapshot()
  }

  scanFiles(directory = this.activeProjectRoot, results = []) {
    if (!directory || !fs.existsSync(directory)) return results
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolutePath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        this.scanFiles(absolutePath, results)
        continue
      }
      const extension = path.extname(entry.name).toLowerCase()
      if (!IMAGE_EXTENSIONS.has(extension)) continue
      const stat = fs.statSync(absolutePath)
      const relativePath = this.relativeProjectPath(absolutePath)
      results.push({
        id: relativePath.toLowerCase(),
        name: entry.name,
        relativePath,
        extension,
        size: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        imageUrl: extension === '.psd' ? null : this.assetUrl(relativePath),
        source: relativePath.startsWith('Generated/') ? 'generated' : 'external',
      })
    }
    return results.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
  }

  hydrateWorkspace(workspace = {}) {
    const hydrate = (item) => {
      if (!item.filePath) return item
      const absolutePath = this.resolveProjectPath(item.filePath)
      return { ...item, imageUrl: fs.existsSync(absolutePath) ? this.assetUrl(item.filePath) : '' }
    }
    return {
      frames: Array.isArray(workspace.frames) ? workspace.frames.map(hydrate) : [],
      references: Array.isArray(workspace.references) ? workspace.references.map(hydrate) : [],
    }
  }

  snapshot() {
    if (!this.activeProjectRoot) return null
    const metadata = this.readMetadata()
    return {
      rootPath: this.activeProjectRoot,
      metadata: { ...metadata, workspace: this.hydrateWorkspace(metadata.workspace) },
      assets: this.scanFiles(),
    }
  }

  appState() {
    return {
      settings: { workspaceRoot: this.workspaceRoot, suggestedWorkspaceRoot: this.defaultWorkspaceRoot() },
      projects: this.listProjects(),
      currentProject: this.snapshot(),
    }
  }

  saveWorkspace(workspace) {
    if (!this.activeProjectRoot) return false
    const strip = (item) => {
      const { imageUrl, url, ...persisted } = item
      return persisted
    }
    const metadata = this.readMetadata()
    metadata.workspace = {
      frames: Array.isArray(workspace.frames) ? workspace.frames.map(strip) : [],
      references: Array.isArray(workspace.references) ? workspace.references.map(strip) : [],
    }
    this.writeMetadata(metadata)
    return true
  }

  writeImport(input) {
    const { buffer, mimeType } = parseDataUrl(input.dataUrl)
    const bucket = input.bucket === 'References' ? 'References' : 'Artwork'
    const suppliedExtension = path.extname(input.filename || '')
    const extension = suppliedExtension || extensionForMime(mimeType)
    const base = safeName(path.basename(input.filename || 'import', suppliedExtension))
    const directory = this.projectPath(bucket)
    let target = path.join(directory, `${base}${extension}`)
    if (fs.existsSync(target)) target = path.join(directory, `${base}-${Date.now()}${extension}`)
    fs.writeFileSync(target, buffer)
    const filePath = this.relativeProjectPath(target)
    return { filePath, imageUrl: this.assetUrl(filePath) }
  }

  saveGeneration(input) {
    const jobId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`
    const directory = this.projectPath('Generated', safeName(input.frameLabel || 'frame'), jobId)
    fs.mkdirSync(directory, { recursive: true })
    const candidates = input.candidates.map((candidate, index) => {
      const { buffer, mimeType } = parseDataUrl(candidate.imageUrl)
      const target = path.join(directory, `candidate-${candidate.label || index + 1}${extensionForMime(mimeType)}`)
      fs.writeFileSync(target, buffer)
      const filePath = this.relativeProjectPath(target)
      return { ...candidate, filePath, imageUrl: this.assetUrl(filePath) }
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
    const metadata = this.readMetadata()
    metadata.generationJobs = [...(metadata.generationJobs || []), jobRecord]
    this.writeMetadata(metadata)
    return { jobId, candidates }
  }
}
