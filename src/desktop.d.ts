import type { Frame, Reference, Stroke, Variant } from './types'

export type ProjectAsset = {
  id: string
  name: string
  relativePath: string
  extension: string
  size: number
  modifiedAt: string
  imageUrl: string | null
  source: 'generated' | 'external'
}

export type DesktopProject = {
  rootPath: string
  internalPath: string
  metadata: {
    schemaVersion: number
    projectId: string
    title: string
    createdAt: string
    updatedAt: string
    workspace: { frames: Frame[]; references: Reference[] }
    generationJobs: unknown[]
  }
  assets: ProjectAsset[]
}

declare global {
  interface Window {
    storyboardDesktop?: {
      platform: string
      chooseProjectFolder(): Promise<DesktopProject | null>
      getCurrentProject(): Promise<DesktopProject | null>
      refreshProject(): Promise<DesktopProject | null>
      saveWorkspace(workspace: { frames: Frame[]; references: Reference[] }): Promise<boolean | null>
      writeImport(input: { bucket: 'Artwork' | 'References'; filename: string; dataUrl: string }): Promise<{ filePath: string; imageUrl: string }>
      saveGeneration(input: {
        frameLabel: string
        sourceFrameId: string
        instruction: string
        strokes: Stroke[]
        referenceIds: string[]
        candidates: Variant[]
      }): Promise<{ jobId: string; candidates: Variant[] }>
      showInFolder(relativePath: string): Promise<boolean>
      onProjectChanged(callback: (payload: { filename: string }) => void): () => void
    }
  }
}

export {}
