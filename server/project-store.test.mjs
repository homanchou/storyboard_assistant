// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProjectStore } from './project-store.mjs'

const temporaryRoots = []

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    const resolved = path.resolve(root)
    if (resolved.startsWith(path.resolve(os.tmpdir())) && path.basename(resolved).startsWith('storyboard-store-')) {
      fs.rmSync(resolved, { recursive: true, force: true })
    }
  }
})

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'storyboard-store-'))
  temporaryRoots.push(root)
  const store = new ProjectStore({ settingsPath: path.join(root, 'app-data', 'settings.json') })
  return { root, store }
}

describe('ProjectStore', () => {
  it('creates a self-contained project beneath the configured workspace', () => {
    const { root, store } = fixture()
    const workspace = path.join(root, 'projects')
    store.setWorkspaceRoot(workspace)
    const project = store.createProject('Coffee Shop')

    expect(project.metadata.title).toBe('Coffee Shop')
    expect(project.rootPath).toBe(path.join(workspace, 'Coffee Shop'))
    expect(fs.existsSync(path.join(project.rootPath, 'project.json'))).toBe(true)
    expect(fs.existsSync(path.join(project.rootPath, 'Artwork'))).toBe(true)
    expect(fs.existsSync(path.join(project.rootPath, 'References'))).toBe(true)
    expect(fs.existsSync(path.join(project.rootPath, 'Generated'))).toBe(true)
    expect(fs.existsSync(path.join(project.rootPath, 'Contact Sheets'))).toBe(true)
  })

  it('copies imported artwork and persists timeline metadata', () => {
    const { root, store } = fixture()
    store.setWorkspaceRoot(path.join(root, 'projects'))
    store.createProject('Import Test')
    const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xw5nAAAAAElFTkSuQmCC'
    const imported = store.writeImport({ bucket: 'Artwork', filename: 'opening.png', dataUrl: pixel })
    store.saveWorkspace({
      frames: [{ id: 'frame-1', number: 1, filePath: imported.filePath, imageUrl: 'ephemeral-frame-url' }],
      references: [{ id: 'ref-1', name: 'Lead', filePath: imported.filePath, url: 'ephemeral-reference-url' }],
    })

    expect(imported.filePath).toBe('Artwork/opening.png')
    expect(fs.existsSync(store.resolveProjectPath(imported.filePath))).toBe(true)
    expect(store.snapshot().metadata.workspace.frames[0]).toMatchObject({ id: 'frame-1', filePath: 'Artwork/opening.png' })
    const persisted = JSON.parse(fs.readFileSync(store.projectFilePath(), 'utf8'))
    expect(persisted.workspace.frames[0].imageUrl).toBeUndefined()
    expect(persisted.workspace.references[0].url).toBeUndefined()
  })
})
