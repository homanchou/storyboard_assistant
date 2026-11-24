import type { ShotMeta } from './Model3D'
import type { Mat } from './doc'

/** An open project. `slug` is its id; `file` is its .sba project file and `home` the folder it lives in. */
export type ProjectInfo = { slug: string; id: string; title: string; file: string; home: string
  frameWidth: number; frameHeight: number // the size (so the aspect ratio) of the project's frames
}
export type RecentProject = { id: string; title: string; file: string; display: string; exists: boolean; opened: number; thumb: string | null }
/** A frame's dialogue and action (screen direction), for the board pages. */
export type FrameText = { dialogue?: string; action?: string }
export type FrameInfo = { id: string; name: string; width: number; height: number; updated: number; created: number; thumb: string | null; text?: FrameText
  model?: string // a 3D model asset: its GLB's address
  shot?: ShotMeta // a picture taken in a 3D view: its plan or model asset and camera (to pick the camera up again)
  plan?: string // a set plan asset: its plan's address
  set?: string // a 3D set asset: its set's address (set3d/)
}
export type Project = ProjectInfo & {
  frames: FrameInfo[]; assets: FrameInfo[]; timeline: string[]
  durations: Record<string, number> // seconds each timeline shot lasts in the animatic
}
export type Place = { label: string; path: string; display: string }
export type DirEntry = { name: string; path: string; dir: boolean; sba: boolean }
export type DirListing = { path: string; display: string; parent: string | null; entries: DirEntry[]; places: Place[]; project: boolean }
export type ExportResult = { path: string; name: string; rel: string }
/** Frames and assets are the same kind of document (layers), kept in different folders. */
export type DocKind = 'frames' | 'assets'
/** An asset as listed: its thumbnail is `url`, for tiles and pickers. */
export type Asset = FrameInfo & { url: string }
const asAssets = (xs: FrameInfo[]): Asset[] => xs.map((a) => ({ ...a, url: a.thumb ?? '' }))
export type LayerJson = {
  id: string; name: string; visible: boolean; opacity: number; matrix: Mat
  file?: string | null; url?: string | null; image?: string; note?: string; shot?: ShotMeta
}
export type FrameJson = { id: string; name: string; width: number; height: number; layers: LayerJson[]; activeLayer: string | null; updated?: number }

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await r.text()
  let value: unknown
  try { value = JSON.parse(text) } catch { value = text }
  if (!r.ok) throw new Error((value as { error?: string; detail?: string })?.error || (value as { detail?: string })?.detail || `${url}: ${r.status}`)
  return value as T
}

const q = (o: Record<string, string>) => new URLSearchParams(o).toString()

export const api = {
  recent: () => call<RecentProject[]>('GET', '/api/ed/recent'),
  forgetRecent: (id: string) => call<RecentProject[]>('POST', '/api/ed/recent/forget', { id }),
  /** A new project folder `name` inside `parent`, with its <name>.sba project file. */
  createProject: (parent: string, name: string, size?: { width: number; height: number }) =>
    call<ProjectInfo>('POST', '/api/ed/projects', { parent, name, ...size }),
  setFrameSize: (slug: string, width: number, height: number) => call<ProjectInfo>('PUT', '/api/ed/project/frame-size', { slug, width, height }),
  /** Open a .sba project file (or a folder holding one). */
  openProject: (file: string) => call<ProjectInfo>('POST', '/api/ed/open', { file }),
  renameProject: (slug: string, title: string) => call<ProjectInfo>('POST', '/api/ed/project/rename', { slug, title }),
  listDir: (path?: string) => call<DirListing>('GET', `/api/ed/fs?${q({ path: path ?? '' })}`),
  mkdir: (parent: string, name: string) => call<DirListing>('POST', '/api/ed/fs/mkdir', { parent, name }),
  /** Show the project folder (or a path inside it) in the system file browser. */
  reveal: (slug: string, path = '') => call<{ ok: boolean }>('POST', '/api/ed/reveal', { slug, path }),
  setDuration: (slug: string, id: string, seconds: number) => call<Project>('PUT', '/api/ed/duration', { slug, id, seconds }),
  exportBegin: (slug: string) => call<{ job: string }>('POST', '/api/ed/export/begin', { slug }),
  exportFile: (slug: string, job: string, name: string, data: string) => call<{ ok: boolean }>('POST', '/api/ed/export/file', { slug, job, name, data }),
  exportFinish: (slug: string, job: string, body: { kind: 'animatic' | 'images' | 'boards' | 'contact'; format: string; shots?: { file: string; seconds: number }[]; fps?: number }) =>
    call<ExportResult>('POST', '/api/ed/export/finish', { slug, job, ...body }),
  exportCancel: (slug: string, job: string) => call<{ ok: boolean }>('POST', '/api/ed/export/cancel', { slug, job }),
  project: (slug: string) => call<Project>('GET', `/api/ed/project?${q({ slug })}`),
  frame: (slug: string, id: string, kind: DocKind = 'frames') => call<FrameJson>('GET', `/api/ed/frame?${q({ slug, id, kind })}`),
  saveFrame: (slug: string, frame: FrameJson, thumb?: string, kind: DocKind = 'frames') =>
    call<FrameJson>('PUT', '/api/ed/frame', { slug, frame, thumb, kind }),
  addFrame: (slug: string, body: { name?: string; image?: string; width?: number; height?: number; after?: string; kind?: DocKind; shot?: ShotMeta }) =>
    call<FrameJson>('POST', '/api/ed/frames', { slug, ...body }),
  assets: async (slug: string) => asAssets(await call<FrameInfo[]>('GET', `/api/ed/assets?${q({ slug })}`)),
  addAsset: async (slug: string, name: string, image: string, shot?: ShotMeta) => asAssets(await call<FrameInfo[]>('POST', '/api/ed/assets', { slug, name, image, shot })),
  addModelAsset: async (slug: string, name: string, glb: string, image: string) =>
    asAssets(await call<FrameInfo[]>('POST', '/api/ed/assets/model', { slug, name, glb, image })),
  /** A new set plan asset; answers its id and the assets. */
  addPlanAsset: async (slug: string, name: string, plan: unknown, image: string) => {
    const r = await call<{ id: string; assets: FrameInfo[] }>('POST', '/api/ed/assets/plan', { slug, name, plan, image })
    return { id: r.id, assets: asAssets(r.assets) }
  },
  savePlan: async (slug: string, id: string, plan: unknown, image: string) =>
    asAssets(await call<FrameInfo[]>('PUT', '/api/ed/assets/plan', { slug, id, plan, image })),
  /** A new 3D set asset; answers its id and the assets. */
  addSetAsset: async (slug: string, name: string, set: unknown, image: string) => {
    const r = await call<{ id: string; assets: FrameInfo[] }>('POST', '/api/ed/assets/set', { slug, name, set, image })
    return { id: r.id, assets: asAssets(r.assets) }
  },
  saveSet: async (slug: string, id: string, set: unknown, image: string | null) =>
    asAssets(await call<FrameInfo[]>('PUT', '/api/ed/assets/set', { slug, id, set, image })),
  deleteAsset: async (slug: string, id: string) => asAssets(await call<FrameInfo[]>('POST', '/api/ed/assets/delete', { slug, id })),
  renameAsset: async (slug: string, id: string, name: string) => asAssets(await call<FrameInfo[]>('POST', '/api/ed/assets/rename', { slug, id, name })),
  duplicateFrame:(slug: string, id: string, kind: DocKind = 'frames') => call<FrameJson>('POST', '/api/ed/frames/duplicate', { slug, id, kind }),
  deleteFrame:(slug: string, id: string, kind: DocKind = 'frames') => call<Project>('POST', '/api/ed/frames/delete', { slug, id, kind }),
  renameFrame: (slug: string, id: string, name: string, kind: DocKind = 'frames') =>
    call<Project>('POST', '/api/ed/frames/rename', { slug, id, name, kind }),
  setFrameText: (slug: string, id: string, text: FrameText) => call<{ ok: boolean }>('PUT', '/api/ed/frame/text', { slug, id, ...text }),
  setTimeline: (slug: string, timeline: string[]) => call<{ timeline: string[] }>('PUT', '/api/ed/timeline', { slug, timeline }),
}

// --- local AI service (ai/server.py, edit engine) ------------------------------------------------
export const AI_CLIENT = `editor-${Math.random().toString(36).slice(2)}`
let aiRequest = 0

/** ready, or (while it starts, about a minute) loading: what it is loading now. null when it does not answer. */
export async function aiHealth(): Promise<{ ready: boolean; engine: string; loading?: string | null } | null> {
  try { return await call('GET', '/ai/health') } catch { return null }
}

/** One edited version of an image, in the same drawing style. */
export async function aiEdit(image: string, prompt: string, seed = 7, opts: { style?: boolean; full?: boolean } = {}) {
  const r = await call<{ options: { image: string }[]; skipped?: boolean; ms: number }>('POST', '/ai/edit', {
    client: AI_CLIENT, request: ++aiRequest, frame: image, prompt, count: 1, seed, rewrite: false,
    style: opts.style ?? true, preview: !opts.full,
  })
  if (r.skipped || !r.options?.length) throw new Error('Superseded by a newer request')
  return { image: r.options[0].image, ms: r.ms }
}

/** The picture redrawn in the artist's storyboard style; `ref` picks which of her panels shows the style. */
export async function aiBoardStyle(image: string, ref: number, seed = 7, note = '') {
  const r = await call<{ image?: string; skipped?: boolean; ms: number }>('POST', '/ai/style', {
    client: AI_CLIENT, request: ++aiRequest, image, ref, seed, note,
  })
  if (r.skipped || !r.image) throw new Error('Superseded by a newer request')
  return { image: r.image, ms: r.ms }
}

export type Aspect = 'wide' | 'landscape' | 'square' | 'portrait' | 'same'
export type Extend = { left: number; right: number; top: number; bottom: number }
export type GenPlan = {
  needs_image: boolean; use_image: boolean; extend: Extend | null; aspect: Aspect; summary: string; prompt: string; ms: number
}

/** The AI's reading of an asset request: does it need a starting image, and the full instruction to make it. */
export const aiPlan = (prompt: string, image: string | null) => call<GenPlan>('POST', '/ai/plan', { prompt, image })

/** One new image for the project's assets, from a planned instruction and an optional starting image. */
export type Engine = 'local' | 'cloud'
export const aiGenerate = (prompt: string, image: string | null, aspect: Aspect, seed: number, extend: Extend | null = null,
  engine: Engine = 'local') =>
  call<{ image: string; width: number; height: number; ms: number }>('POST', '/ai/generate', { prompt, image, aspect, seed, extend, engine })

/** Whether Cloudflare (the cloud engine) is set up, and where its settings file is. */
export const aiCloud = () => call<{ configured: boolean; config: string }>('GET', '/ai/cloud')

/** An image URL (any origin we serve) as a data URL, to send to the AI service. */
export const urlToDataUrl = async (url: string) => readFileAsDataUrl(await (await fetch(url)).blob())

export const readFileAsDataUrl =(f: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(r.result as string)
  r.onerror = () => reject(r.error)
  r.readAsDataURL(f)
})
