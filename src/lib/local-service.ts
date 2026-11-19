import type { DesktopAppState, DesktopProject, StoryboardDesktopApi } from '../desktop'
import type { Frame, Reference, Stroke, Variant } from '../types'

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', ...options?.headers },
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value.error || `Local service returned ${response.status}`)
  return value as T
}

function send<T>(path: string, method: 'POST' | 'PUT', value: unknown): Promise<T> {
  return request<T>(path, { method, body: JSON.stringify(value) })
}

export function createLocalServiceClient(): StoryboardDesktopApi {
  return {
    platform: 'browser',
    getAppState: () => request<DesktopAppState>('/api/state'),
    chooseWorkspaceRoot: async () => null,
    setWorkspaceRoot: (rootPath) => send<DesktopAppState>('/api/settings/workspace', 'POST', { rootPath }),
    createProject: (input) => send<DesktopProject>('/api/projects', 'POST', input),
    openProject: (rootPath) => send<DesktopProject>('/api/projects/open', 'POST', { rootPath }),
    getCurrentProject: () => request<DesktopProject | null>('/api/projects/current'),
    refreshProject: () => request<DesktopProject | null>('/api/projects/refresh'),
    saveWorkspace: (workspace: { frames: Frame[]; references: Reference[] }) => send<boolean>('/api/projects/workspace', 'PUT', workspace),
    writeImport: (input) => send<{ filePath: string; imageUrl: string }>('/api/imports', 'POST', input),
    saveGeneration: (input: {
      frameLabel: string
      sourceFrameId: string
      instruction: string
      strokes: Stroke[]
      referenceIds: string[]
      candidates: Variant[]
    }) => send<{ jobId: string; candidates: Variant[] }>('/api/generations', 'POST', input),
    showInFolder: async () => {
      const result = await send<{ opened: boolean }>('/api/open-folder', 'POST', { kind: 'project' })
      return result.opened
    },
    openProjectFolder: async () => {
      const result = await send<{ opened: boolean }>('/api/open-folder', 'POST', { kind: 'project' })
      return result.opened
    },
    openWorkspaceFolder: async () => {
      const result = await send<{ opened: boolean }>('/api/open-folder', 'POST', { kind: 'workspace' })
      return result.opened
    },
    onProjectChanged: () => () => {},
  }
}
