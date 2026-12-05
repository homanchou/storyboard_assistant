import type { Mat } from './doc'

/** How a smart layer was made, so a click on it reopens its asset as it was: a 3D asset's camera and scene edits, or
 *  a picture's four corners. Smart 3D layers are the frame's backgrounds (at the bottom; the top visible one shows). */
export type V3 = [number, number, number]
export type CamRig = { yaw: number; pitch: number; dist: number; target: V3 }
export type CamMovesJson = { pan: number; tilt: number; roll: number; dolly: number; truck: number; pedestal: number; arc: number; crane: number; zoom: number }
/** One object changed in the 3D window, by its path in the file's scene (child indices from the root). */
export type NodeEdit = { hidden?: boolean; pos?: V3; quat?: [number, number, number, number]; scale?: V3; opacity?: number }
export type SceneEdits = Record<string, NodeEdit>
/** A 3D background's look. board: board style (else as the file is). Sliders 0..100, 50 the usual board look: edges
 *  (how much the lines show), edgeTone (their grey: 0 black .. 100 the fill's), edgeWidth, edgeVary (thickness
 *  swelling along a line), detail (which lines: outlines only .. everything), fills, gradient (big objects lighter
 *  toward the lights), bleed, grid. toneLo..toneHi: the greys the fills may use (0 black .. 100 white; as many steps as
 *  can be told apart); exposure: stops (EV), brighter above 0. */
export type StyleJson = { board: boolean; edges: number; edgeTone: number; edgeWidth: number; edgeVary: number; detail: number;
  grid: number; fills: number; gradient: number; exposure: number; gridThrough: boolean; toneLo: number; toneHi: number; bleed: number }
/** A frame's camera and look (on its smart scene layer, whose picture is all its sets as this camera sees them). */
export type Smart3D = { kind: '3d'; rig: CamRig; moves: CamMovesJson; lens: number; style: StyleJson
  /** the shot's camera in the scene's world (metres): for placing the frame's characters around it later */
  cam: { pos: V3; quat: [number, number, number, number]; vfov: number; aspect: number }
  /** the floor's height in the scene's world (m): where the frame's characters stand */
  ground?: number
  /** the clipping planes (m from the camera), when set by hand: nearer and farther than these is not drawn */
  clip?: Clip
}
export type Clip = { near?: number; far?: number }
export type Corners = [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }]
export type Smart2D = { kind: '2d'; asset: string; corners: Corners } // tl, tr, br, bl in frame px
/** A character's stand-in (character.ts): its height (m), colour, head size (heads tall), shoulder width (a share of
 *  the height), how much the peg narrows toward the feet (1 none .. 0 a point), and landmarks drawn on it. */
export type CharSpec = { height: number; color: string; heads: number; shoulders: number; taper: number; marks: { eye: boolean; front: boolean; hip: boolean } }
export type Stance = 'stand' | 'sit' | 'kneel' | 'crouch' | 'lie' | 'floor' // ('floor': older frames' sitting on the floor, shown as 'sit')
/** Turned about the across and the front axes too (radians, after the yaw: Euler YXZ), for a thing tipped over. */
export type Tilt = [number, number]
/** A character in a frame: its stand-in (a copy of the asset's, as it was when placed or last updated), how it stands,
 *  and where its feet are on the floor of the frame's scene (m, the scene's world). */
export type SmartChar = { kind: 'char'; asset: string; spec: CharSpec; stance: Stance; pos: V3; yaw?: number; tilt?: Tilt; object?: string } // (yaw: turned, radians; none: facing the camera)
/** A prop: a placeholder box standing on the scene's floor (w, d, h in m), to draw a thing on at its place in the set. */
export type SmartProp = { kind: 'prop'; asset: ''; size: V3; pos: V3; yaw?: number; tilt?: Tilt; object?: string }
/** A set piece in a frame: a 3D asset standing in the frame's world, its floor at pos (m), turned by yaw (radians),
 *  with its objects' edits and lights (paths and keys as in its own file). */
export type SmartSet = { kind: 'set'; asset: string; pos: V3; yaw: number; tilt?: Tilt; edits: SceneEdits; lights: Record<string, boolean>; object?: string
  moved?: SceneEdits } // (moved: objects of the set moved or turned in this frame only (pos, quat), over the shared edits)
/** (object: the scene object it is a keyframe of, when that is not its layer's id: see objects.ts) */
/** A set piece, character or prop of the project's scene: its latest name and smart, and each frame it is in. */
export type SceneObject = { id: string; kind: 'set' | 'char' | 'prop'; name: string; smart: SmartChar | SmartProp | SmartSet
  frames: { frame: string; layer: string; visible: boolean; smart: SmartChar | SmartProp | SmartSet }[] }
export type SmartMeta = Smart3D | Smart2D | SmartChar | SmartProp | SmartSet

/** An open project. `slug` is its id; `file` is its .sba project file and `home` the folder it lives in. */
export type ProjectInfo = { slug: string; id: string; title: string; file: string; home: string
  frameWidth: number; frameHeight: number // the size (so the aspect ratio) of the project's frames
  units: Units // how distances show (they are kept in metres)
}
export type Units = 'm' | 'ft'
export type RecentProject = { id: string; title: string; file: string; display: string; exists: boolean; opened: number; thumb: string | null }
/** A frame's dialogue and action (screen direction), for the board pages. */
export type FrameText = { dialogue?: string; action?: string }
export type FrameInfo = { id: string; name: string; width: number; height: number; updated: number; created: number; thumb: string | null; text?: FrameText
  model?: string // a 3D asset: its GLB's address (else the asset is a 2D picture)
  character?: CharSpec // a character asset: its stand-in
  role?: 'grid' // the project's default floor (every new frame's smart scene)
  scale?: number // a 3D asset: its file scaled by this (1 when absent)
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
  file?: string | null; url?: string | null; image?: string; note?: string; smart?: SmartMeta
  depth?: number // metres from the frame's camera: the smart scene hides the layer where it is nearer (scene.ts)
  scene?: boolean // the frame's smart scene (one, at the bottom): its 3D shot, whole
  zimage?: string // (sent) the scene's distances, a PNG of centimetres (scene.ts)
  zurl?: string | null // (received) where they are
  parent?: string // drawn inside this character layer (it takes the character's depth)
  of?: string // made from this layer (its tone fill)
  standIn?: boolean // (a character, prop or set piece) its own picture shown (its folder's eye is `visible`)
  plane?: import('./doc').DrawPlane | 'view' // (a drawn layer) what it lies on in the world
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

/** A frame being edited in Photoshop too (photoshop.ts): its PSD, and whether it was saved there since. */
export type PsdLink = { id: string; file: string; changed: boolean; missing?: boolean; mtime?: number; url?: string
  base?: Record<string, { id: string; hash: string; app?: string; name?: string }> }

export const api = {
  recent: () => call<RecentProject[]>('GET', '/api/ed/recent'),
  forgetRecent: (id: string) => call<RecentProject[]>('POST', '/api/ed/recent/forget', { id }),
  /** A new project folder `name` inside `parent`, with its <name>.sba project file. */
  createProject: (parent: string, name: string, size?: { width: number; height: number }, units?: Units) =>
    call<ProjectInfo>('POST', '/api/ed/projects', { parent, name, ...size, units }),
  setUnits: (slug: string, units: Units) => call<ProjectInfo>('PUT', '/api/ed/project/units', { slug, units }),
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
  /** The project's scene objects and the frames each is in (objects.ts). */
  objects: (slug: string) => call<SceneObject[]>('GET', `/api/ed/objects?${q({ slug })}`),
  frame: (slug: string, id: string, kind: DocKind = 'frames') => call<FrameJson>('GET', `/api/ed/frame?${q({ slug, id, kind })}`),
  saveFrame: (slug: string, frame: FrameJson, thumb?: string, kind: DocKind = 'frames') =>
    call<FrameJson>('PUT', '/api/ed/frame', { slug, frame, thumb, kind }),
  addFrame: (slug: string, body: { name?: string; image?: string; width?: number; height?: number; after?: string; kind?: DocKind }) =>
    call<FrameJson>('POST', '/api/ed/frames', { slug, ...body }),
  assets: async (slug: string) => asAssets(await call<FrameInfo[]>('GET', `/api/ed/assets?${q({ slug })}`)),
  addAsset: async (slug: string, name: string, image: string) => asAssets(await call<FrameInfo[]>('POST', '/api/ed/assets', { slug, name, image })),
  /** A new 3D asset (GLB as base64, and its tile picture); answers its id and the assets. */
  addModelAsset: async (slug: string, name: string, glb: string, image: string, role?: 'grid') => {
    const r = await call<{ id: string; assets: FrameInfo[] }>('POST', '/api/ed/assets/model', { slug, name, glb, image, role })
    return { id: r.id, assets: asAssets(r.assets) }
  },
  /** A new character (its stand-in and its tile picture); answers its id and the assets. */
  addCharacter: async (slug: string, name: string, spec: CharSpec, image: string) => {
    const r = await call<{ id: string; assets: FrameInfo[] }>('POST', '/api/ed/assets/character', { slug, name, spec, image })
    return { id: r.id, assets: asAssets(r.assets) }
  },
  setModelScale: (slug: string, id: string, scale: number) => call<{ assets: FrameInfo[] }>('PUT', '/api/ed/assets/scale', { slug, id, scale }).then((r) => asAssets(r.assets)),
  setCharacter: async (slug: string, id: string, name: string, spec: CharSpec, image: string) =>
    asAssets(await call<FrameInfo[]>('PUT', '/api/ed/assets/character', { slug, id, name, spec, image })),
  /** A .blend file (base64) converted to GLB (base64) by the Blender installed on this computer. */
  blendToGlb: (data: string) => call<{ glb: string }>('POST', '/api/ed/assets/blend', { data }),
  deleteAsset: async (slug: string, id: string) => asAssets(await call<FrameInfo[]>('POST', '/api/ed/assets/delete', { slug, id })),
  renameAsset: async (slug: string, id: string, name: string) => asAssets(await call<FrameInfo[]>('POST', '/api/ed/assets/rename', { slug, id, name })),
  /** Write a frame's PSD and link it; `open`: open it in the computer's app for PSDs (Photoshop). */
  psdOpen: (slug: string, id: string, psd: string, base: Record<string, { id: string; hash: string; app?: string; name?: string }>, open = true) =>
    call<{ file: string; url: string }>('POST', '/api/ed/psd/open', { slug, id, psd, base, open }),
  psdStatus: (slug: string) => call<PsdLink[]>('GET', `/api/ed/psd/status?${q({ slug })}`),
  psdSynced: (slug: string, id: string, mtime: number, base: Record<string, { id: string; hash: string; app?: string; name?: string }>) =>
    call<{ ok: boolean }>('POST', '/api/ed/psd/synced', { slug, id, mtime, base }),
  psdUnlink: (slug: string, id: string) => call<{ ok: boolean }>('POST', '/api/ed/psd/unlink', { slug, id }),
  psdReopen: (slug: string, id: string) => call<{ ok: boolean }>('POST', '/api/ed/psd/reopen', { slug, id }),
  duplicateFrame:(slug: string, id: string, kind: DocKind = 'frames') => call<FrameJson>('POST', '/api/ed/frames/duplicate', { slug, id, kind }),
  deleteFrame:(slug: string, id: string, kind: DocKind = 'frames') => call<Project>('POST', '/api/ed/frames/delete', { slug, id, kind }),
  renameFrame: (slug: string, id: string, name: string, kind: DocKind = 'frames') =>
    call<Project>('POST', '/api/ed/frames/rename', { slug, id, name, kind }),
  setFrameText: (slug: string, id: string, text: FrameText) => call<{ ok: boolean }>('PUT', '/api/ed/frame/text', { slug, id, ...text }),
  setTimeline: (slug: string, timeline: string[]) => call<{ timeline: string[] }>('PUT', '/api/ed/timeline', { slug, timeline }),
}

export const readFileAsDataUrl =(f: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(r.result as string)
  r.onerror = () => reject(r.error)
  r.readAsDataURL(f)
})
