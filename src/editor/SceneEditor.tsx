/**
 * The camera tool: a frame's 3D scene (all its set pieces) live in the main view, with the camera and the board look in
 * place of the drawing tools. Every change goes straight into the frame (its scene picture and how far each pixel of
 * it is, so drawn layers hide behind what stands in front of them: doc.ts drawLayer; the drawn layers are redrawn for
 * the new camera); Ctrl+Z undoes it.
 * Opened from a 3D asset instead (on its own, with its objects), it offers a new frame from the view, or adds the asset
 * to the open frame as a set piece.
 *   The mouse: Maya or Blender (a setting); the crew's moves, the lens; the objects with their lights: pick, hide,
 *   move / turn / scale, opacity; the board look.
 */
import { editDist, parseDist } from './units'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Box, Brush, LocateFixed, Check, ChevronDown, ChevronRight, Eye, EyeOff, FilePlus2, Info, Layers, Lightbulb, LightbulbOff, ListTree,
  Loader2, Move3d, Crosshair, MoveHorizontal, Rotate3d, Save, Scaling, Video, X } from 'lucide-react'
import { CameraControls, NO_MOVE, PADS, jogPad, stepPad, type CamMoves, type Jog, type Pad } from './camMoves'
import { View3D, normStyle, toneSteps, DEFAULT_STYLE, type GizmoMode, type NavStyle, type SceneNode, type ShotPose, type PartMove } from './view3d'
import { borderIn, store, useSize, clamp } from './AssetWindow'
import { alphaBox, isAnchor, sceneOf, shown, DEFAULT_DEPTH, type FrameDoc } from './doc'
import { plant, planeOf, poseOf } from './cards'
import { standIn } from './character'
import * as THREE from 'three'
import type { Clip, Asset, SceneEdits, Smart3D, SmartSet, StyleJson, V3 } from './api'

const CTRL = 'storyboard.camCtrl3d' // (how the mouse moves the camera: the camera pane's buttons, or as in Maya or Blender)
type Ctrl = 'buttons' | NavStyle
const CAM_MODE = 'storyboard.camMode3d' // (the camera pane's mode: what a drag in the view does)
type Tab = 'camera' | 'style' | 'objects'

/** A view of the scene at the frame's size: its picture, its distances, its camera; from an asset on its own, that
 *  asset's object edits and lights too. */
export type Shot = { canvas: HTMLCanvasElement; zbuf: Float32Array; smart: Smart3D; name: string
  set?: { asset: string; edits: SceneEdits; lights: Record<string, boolean> }
  depths?: Record<string, number> } // (each set piece's middle's distance from the camera, m, by its layer)

/** A camera's clipping as used: a near clip never set is 5 ft (NEAR_START); 0 is off. */
const clipOf = (c?: Clip): Clip => ({ ...c, near: c?.near ?? NEAR_START })

/** A camera as compared for changes (whatever order its fields were saved in). */
const sig = (s: Smart3D) => JSON.stringify([s.rig.yaw, s.rig.pitch, s.rig.dist, s.rig.target, { ...NO_MOVE, ...s.moves }, s.lens,
  Object.entries(normStyle(s.style)).sort(([a], [b]) => a.localeCompare(b)), s.ground ?? 0, clipOf(s.clip).near, s.clip?.far ?? 0].map((v) => (typeof v === 'number' ? Math.round(v * 1e5) / 1e5 : v)))

const depthsOf = (x: View3D, pieces: SetPiece[]) => {
  const out: Record<string, number> = {}
  for (const p of pieces) { const z = x.pieceDepth(p.key); if (z !== null) out[p.key] = Math.round(z * 100) / 100 }
  return out
}

/** Which camera 3D Scout shows: the story's (the frame's shot: the timeline and exports use it), the admin's (one for
 *  the whole project, to look around and move things without touching the shot), or both side by side. */
export type CamView = 'story' | 'admin' | 'both'
type Saved = { rig: { yaw: number; pitch: number; dist: number; target: V3 }; moves: CamMoves; lens: number }
const adminKey = (project?: string) => `storyboard.adminCam.${project ?? ''}`
const readAdmin = (project?: string): Saved | null => { try { return JSON.parse(store.get(adminKey(project)) || 'null') } catch { return null } }
/** One object of a set piece (its layer's key, its path in the piece's file), picked to be moved on its own. */
export type Part = { key: string; path: string; name: string }
/** A frame's set piece, as the 3D view loads it (key: its layer). */
export type SetPiece = { key: string; smart: SmartSet; visible: boolean }
export const piecesOf = (d: FrameDoc): SetPiece[] =>
  d.layers.flatMap((l) => (l.smart?.kind === 'set' ? [{ key: l.id, smart: l.smart, visible: shown(l, d.layers) }] : []))
/** A set's object edits as shown in its frame: the shared ones (hidden, ...) with the frame's own moves over them. */
export const editsOf = (s: SmartSet): SceneEdits => {
  const out: SceneEdits = { ...s.edits }
  for (const [path, e] of Object.entries(s.moved ?? {})) out[path] = { ...out[path], ...e }
  return out
}
/** What a live view of a frame's sets is loaded from (places are not: they are set in place). */
export const piecesLoadKey = (ps: SetPiece[], assets: Asset[]) =>
  JSON.stringify(ps.filter((p) => p.visible).map((p) => [p.key, p.smart.asset, editsOf(p.smart), p.smart.lights, assets.find((a) => a.id === p.smart.asset)?.scale ?? 1]))
/** Which frames can share one 3D view in the player: the same sets, wherever their objects were moved in each. */
export const setsKey = (ps: SetPiece[], assets: Asset[]) =>
  JSON.stringify(ps.filter((p) => p.visible).map((p) => [p.key, { ...p.smart, moved: undefined }, assets.find((a) => a.id === p.smart.asset)?.scale ?? 1]))
/** What a picture of a frame's sets depends on. */
export const piecesKey = (ps: SetPiece[], assets: Asset[]) =>
  JSON.stringify(ps.filter((p) => p.visible).map((p) => [p.key, p.smart, assets.find((a) => a.id === p.smart.asset)?.scale ?? 1]))

/** What a set piece is loaded from (a new model or scale is another file). */
const fileKey = (a: Asset) => `${a.id}|${a.model}|${a.scale ?? 1}`
/** A frame's shown set pieces into a view, each where it stands. The view's pieces are kept loaded for this: a piece
 *  of the same file is placed again, not loaded again. */
export async function loadSets(x: View3D, pieces: SetPiece[], assets: Asset[]) {
  x.parkPieces()
  for (const p of pieces) {
    const a = assets.find((y) => y.id === p.smart.asset)
    if (!p.visible || !a?.model) continue
    if (!x.usePiece(p.key, fileKey(a))) await x.addPiece(p.key, (await glbOf(a)).slice(0), a.scale, fileKey(a))
    x.placePiece(p.key, p.smart.pos, p.smart.yaw, p.smart.tilt)
    x.applyPieceEdits(p.key, editsOf(p.smart), p.smart.lights)
  }
  x.refresh()
}

/** The project's floor's view: level, from about eye height, 8 m back. */
export const GRID_RIG = { yaw: 0, pitch: 0.06, dist: 8, target: [0, 1.15, 0] as V3 }

const camOf = (x: View3D, moves: CamMoves, lens: number, style: StyleJson): Smart3D => {
  const p = x.pose()
  return { kind: '3d', rig: x.rigJson(), moves, lens, style, ...(x.clip.near !== undefined || x.clip.far ? { clip: { ...x.clip } } : {}), // (near 0: off, kept)
    cam: { pos: p.position.toArray() as V3, quat: p.quaternion.toArray() as [number, number, number, number], vfov: p.vfov, aspect: x.aspect },
    ground: x.floorY() }
}

/** A frame's sets through a camera, at w × h: the frame's own (its look too), a three-quarter view of them all
 *  ('home'), or the floor's level view ('grid'). */
export async function shootSets(pieces: SetPiece[], assets: Asset[], cam: Smart3D | 'home' | 'grid', w: number, h: number): Promise<Shot> {
  const x = await stageSets(pieces, assets, cam, w, h)
  try { return shotOf(x, pieces, w, h) } finally { x.dispose() }
}
/** The sets staged in a view of their own (64 px tall, off screen) through a camera, as shootSets has them: to be
 *  photographed (shotOf), moved (its drag) and photographed again. Dispose of it when done. */
export async function stageSets(pieces: SetPiece[], assets: Asset[], cam: Smart3D | 'home' | 'grid', w: number, h: number) {
  const x = new View3D(document.createElement('canvas'))
  try {
    x.aspect = w / h
    x.setSize(64, 64)
    await loadSets(x, pieces, assets)
    const c = typeof cam === 'object' ? cam : null
    x.moves = { ...NO_MOVE, ...c?.moves }
    x.lens = c?.lens ?? 35
    x.clip = c ? clipOf(c.clip) : {}
    x.style = normStyle(c?.style)
    if (c) x.setRig(c.rig)
    else if (cam === 'grid') x.setRig(GRID_RIG)
    else x.home()
    return x
  } catch (e) { x.dispose(); throw e }
}
/** A staged view's picture at w × h, with its camera. */
export function shotOf(x: View3D, pieces: SetPiece[], w: number, h: number): Shot {
  const smart = camOf(x, { ...x.moves }, x.lens, x.style)
  const { canvas, zbuf } = x.captureShot(w, h)
  return { canvas, zbuf, smart, name: `${Math.round(smart.lens * smart.moves.zoom)} mm`, depths: depthsOf(x, pieces) }
}

/** The live view under Storyboarding's drawing, for it to drive: Alt-drag in the frame moves the camera here (the view
 *  shows while it goes), the frame takes the new view at the end; and the view kept lined up with the drawing's. */
/** The story camera's place as it moves (the story view tells, the admin view draws it), not only once it is saved. */
export type StoryLink = { last: ShotPose | null; subs: Set<(p: ShotPose) => void> }
export const storyLink = (): StoryLink => ({ last: null, subs: new Set() })
const samePose = (a: ShotPose | null, b: ShotPose) => !!a && a.position.equals(b.position) && a.quaternion.equals(b.quaternion) && a.vfov === b.vfov

export type SceneBus = {
  ready: () => boolean
  start: () => void
  drag: (mode: 'tumble' | 'pan' | 'dolly', dx: number, dy: number) => void // (screen px)
  end: () => void
  align: (r: { x: number; y: number; w: number } | null) => void // (the drawn frame's top left and width, screen px)
}

type Props = {
  /** (live) under Storyboarding's drawing: no panel, nothing to click; the drawn layers not shown until a drag needs them */
  under?: boolean
  focus?: boolean // (focus mode: Esc leaves it, the app's own key, so the view lets Esc by)
  bus?: React.MutableRefObject<SceneBus | null>
  link?: StoryLink // (live) the story camera, live, from the story view to the admin view
  asset: Asset | null // (not live) the 3D asset on its own
  assets: Asset[]
  /** live: the frame whose scene this is (every change goes into it); else the asset on its own */
  live: { doc: FrameDoc; version: number } | null
  preload?: Asset[] // (live) the project's other sets: loaded in the background, so frames that have them open at once
  start: Smart3D | null // the scene as it is (live: kept up to date, so an undo shows here too)
  frame: { width: number; height: number }
  openFrame: string | null // (not live) the open frame's name: the asset can be added to it
  onCommit: (s: Shot) => void // (live) the frame's camera or look changed
  onNewFrame: (s: Shot) => void
  onUseInFrame: () => void // (not live) the asset into the open frame, as a set piece
  selected?: string | null // (live) the set piece, character or prop (its layer) with the gizmo on it
  onPick?: (key: string | null) => void // (live) a set piece or stand-in clicked in the view (null: nothing there)
  onPlace?: (key: string, pos: V3, yaw: number, tilt: [number, number]) => void // (live) one moved or turned with the gizmo
  role?: 'admin' // (live) the admin camera's view: its own camera (kept for the project), the story camera drawn in it
  projectId?: string
  camView?: CamView; onCamView?: (v: CamView) => void // (live, 3D Scout) the Story / Admin / Both tabs
  layout?: 'full' | 'left' | 'right' | 'off' // (where the view goes: all of the main area, a half, or hidden)
  panel?: boolean // (its panel shown: false when the other view's is)
  onActivate?: () => void // (a press in the view: its panel is the one shown)
  part?: Part | null // (live) one object of a set piece with the gizmo on it (the anvil of the forge)
  onPickPart?: (p: Part | null, add?: boolean) => void // (live) one object of a set piece clicked in the view (add: Shift-click, it joins the others or leaves them)
  more?: Part[] // (live) the other objects selected with the part (Shift-click): the gizmo moves them all
  onMovePart?: (moves: (PartMove & { name: string })[]) => void // (live) they moved, in this frame
  onHide?: (key: string, path: string, hidden: boolean) => void // (live) a set piece's object hidden or shown again (its edits, in the frame)
  onShowAll?: () => void // (live) every hidden object of the frame's sets shown again
  onSaveModel: (name: string, glb: ArrayBuffer) => Promise<void>
  onStatus: (s: string) => void
  onClose: () => void
}

const glbs = new Map<string, Promise<ArrayBuffer>>()
/** A 3D asset's file (kept: opening the scene again is quick). */
export function glbOf(a: Asset) {
  let job = glbs.get(a.model!)
  if (!job) {
    job = fetch(a.model!).then((r) => { if (!r.ok) throw new Error(`could not read the file (${r.status})`); return r.arrayBuffer() })
    job.catch(() => glbs.delete(a.model!))
    glbs.set(a.model!, job)
  }
  return job
}

export default function SceneEditor(props: Props) {
  const { asset, live, frame } = props
  const admin = props.role === 'admin'
  const title = admin ? 'Admin camera' : live ? 'Camera' : asset?.name ?? '3D'
  const start = props.start
  const saved = useRef(admin ? readAdmin(props.projectId) : null)
  const view = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const v = useRef<View3D | null>(null)
  const size = useSize(view)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [, tick] = useState(0)
  const [moves, setMoves] = useState<CamMoves>(admin ? { ...NO_MOVE, ...saved.current?.moves } : start ? { ...NO_MOVE, ...start.moves } : { ...NO_MOVE })
  // the camera mode picked in the camera pane: a drag in the view does it (kept for next time)
  const [camMode, setCamMode] = useState<string>(() => { const m = store.get(CAM_MODE); return m && PADS.some((p) => p.name === m) ? m : 'Arc / Crane' })
  useEffect(() => { store.set(CAM_MODE, camMode) }, [camMode])
  const [lens, setLens] = useState(admin ? saved.current?.lens ?? 24 : start?.lens ?? 35)
  // (the near clip starts at 5 ft, unless the frame's camera has its own, or has it off; the admin's: off)
  const [clip, setClip] = useState<Clip>(admin ? { near: 0 } : clipOf(start?.clip))
  const [aimNear, setAimNear] = useState(false) // (the next click in the view sets the near clip past what is there)
  const [hiding, setHiding] = useState(false) // (live) each click in the view hides the object there, until turned off
  useEffect(() => {
    if (!hiding) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setHiding(false) } }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [hiding])
  useEffect(() => {
    if (!aimNear) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setAimNear(false) } }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [aimNear])
  const [style, setStyle] = useState<StyleJson>(() => normStyle(start?.style))
  // (Camera first, always: on opening, on another frame, and when a set is dropped on the frame. Style and Hidden only
  // when clicked)
  const [tab, setTab] = useState<Tab>('camera')
  const setsHere = live ? `${live.doc.name}|${live.doc.layers.filter((l) => l.smart?.kind === 'set').map((l) => l.id).join()}` : ''
  useEffect(() => { setTab('camera') }, [setsHere])
  const [ctrl, setCtrl] = useState<Ctrl>(() => { const c = store.get(CTRL); return c === 'maya' || c === 'blender' ? c : 'buttons' })
  useEffect(() => { store.set(CTRL, ctrl) }, [ctrl])
  const nav: NavStyle = ctrl === 'blender' ? 'blender' : 'maya' // (the keys: Maya's unless Blender's controls)
  const [help, setHelp] = useState(false)
  const [gizmo, setGizmo] = useState<GizmoMode>('translate')
  const [nodes, setNodes] = useState<SceneNode[]>([])
  const [saving, setSaving] = useState(false)
  // (the latest of everything, for the commit that runs a moment after the last change)
  const cur = useRef({ moves, lens, style, state, props, camMode, ctrl, hiding })
  cur.current = { moves, lens, style, state, props, camMode, ctrl, hiding }

  // (live) the objects hidden in the frame's sets, for the Objects tab
  const hiddenList = live ? live.doc.layers.flatMap((l) => l.smart?.kind === 'set'
    ? Object.entries(l.smart.edits ?? {}).filter(([, e]) => e.hidden).map(([path]) => ({ key: l.id, path, piece: l.name,
      name: v.current?.objectName(l.id, path) ?? 'Object' }))
    : []) : []
  const meta = (): Smart3D | null => {
    const x = v.current
    if (!x) return null
    const { moves, lens, style } = cur.current
    return camOf(x, moves, lens, style)
  }
  const shot = (): Shot | null => {
    const x = v.current, m = meta()
    if (!x || !m || cur.current.state !== 'ready') return null
    const { canvas, zbuf } = x.captureShot(frame.width, frame.height)
    return { canvas, zbuf, smart: m, name: `${Math.round(m.lens * m.moves.zoom)} mm`,
      ...(asset && !live ? { set: { asset: asset.id, edits: x.edits(), lights: x.lightState() } } : {}),
      ...(live ? { depths: depthsOf(x, piecesOf(live.doc)) } : {}) }
  }

  // live: a moment after the last change (and not while a button is held), the frame gets the new view (its drawn
  // layers redrawn for it: everything moves with the camera)
  const committed = useRef(start ? sig(start) : '')
  const timer = useRef(0)
  const held = useRef(false)
  const driving = useRef(false) // (under the drawing: an Alt-drag going)
  const schedule = () => {
    if (!cur.current.props.live || (cur.current.props.under && !driving.current)) return
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(commit, 300)
  }
  const commit = () => {
    if (admin) { // (the admin camera: kept for the project, never the frame's)
      const x = v.current
      if (x && cur.current.state === 'ready') store.set(adminKey(props.projectId), JSON.stringify({ rig: x.rigJson(), moves: cur.current.moves, lens: cur.current.lens }))
      return
    }
    if (switching.current) return // (the view still shows the frame left: nothing of it goes into the one opened)
    if (cur.current.props.under && !driving.current) return // (under the drawing: only an Alt-drag moves the camera)
    if (held.current) return schedule()
    const m = meta()
    if (!m || cur.current.state !== 'ready') return
    const json = sig(m)
    if (json === committed.current) return
    committed.current = json
    const s = shot()
    if (s) cur.current.props.onCommit(s)
  }
  /** The view back to the frame's camera as it is (after an undo). */
  const revert = () => {
    const x = v.current, st = cur.current.props.start
    if (!x || !st) return
    if (admin) { showStory(x); setStyle(normStyle(st.style)); tick((n) => n + 1); return }
    committed.current = sig(st)
    x.setRig(st.rig)
    setMoves({ ...NO_MOVE, ...st.moves })
    setLens(st.lens)
    setClip(clipOf(st.clip))
    setStyle(normStyle(st.style))
    tick((n) => n + 1)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])
  /** (admin) The story camera in the view: a camera with its view cone, where the frame's shot is. */
  const showStory = (x: View3D) => {
    const st = cur.current.props.start
    x.shotPose = st?.cam ? poseOf(st) : null
    x.throughShot = false
    x.draw()
  }

  // live: another frame opened (the view is kept for it: going along the timeline is instant). Its sets are loaded only
  // when they differ from the ones in the view; then the view takes its camera.
  const docId = live?.doc.id
  const loadKey = live ? piecesLoadKey(piecesOf(live.doc), props.assets) : ''
  const shownDoc = useRef(docId)
  const switching = useRef(false)
  if (shownDoc.current !== docId) { shownDoc.current = docId; switching.current = true; window.clearTimeout(timer.current) }
  const loaded = useRef(loadKey)
  if (loaded.current !== loadKey) switching.current = true // (sets coming in: no shot of the view until they are)
  useEffect(() => {
    const x = v.current
    if (!x || !live || state !== 'ready') return
    let stop = false
    ;(async () => {
      if (loaded.current !== loadKey) {
        loaded.current = loadKey
        try { await loadSets(x, piecesOf(cur.current.props.live!.doc), cur.current.props.assets) } catch (e) { props.onStatus(`Could not load the sets: ${(e as Error).message}`) }
        if (stop) return
        placed.current = ''
        x.selectKey(null)
        x.selectKey(cur.current.props.selected ?? null)
      }
      if (stop) return
      switching.current = false
      revert()
    })()
    return () => { stop = true }
  }, [docId, loadKey, state]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // A canvas (and so a GL context) of its own for each view: two views sharing one context (StrictMode makes the view
    // twice) corrupt each other's cached GL state.
    const canvas = document.createElement('canvas')
    host.current!.appendChild(canvas)
    const view3 = new View3D(canvas)
    v.current = view3
    view3.aspect = frame.width / frame.height
    view3.setSize(view.current!.clientWidth, view.current!.clientHeight)
    view3.onChange = () => { tick((n) => n + 1); schedule() }
    view3.onPlaced = (key, pos, yaw, tilt) => cur.current.props.onPlace?.(key, pos, yaw, tilt)
    view3.onPartMoved = (ms) => cur.current.props.onMovePart?.(ms.map((m) => ({ ...m, name: view3.objectName(m.key, m.path) ?? 'Object' })))
    const link = props.link
    if (link && !admin) view3.onRendered = () => {
      if (cur.current.state !== 'ready' || switching.current) return
      const p = view3.pose()
      if (samePose(link.last, p)) return
      link.last = p
      for (const f of link.subs) f(p)
    }
    const follow = (p: ShotPose) => { if (cur.current.state === 'ready') { view3.shotPose = p; view3.draw() } }
    if (link && admin) link.subs.add(follow)
    let stop = false
    ;(async () => {
      try {
        if (live) await loadSets(view3, piecesOf(live.doc), props.assets)
        else if (asset) await view3.load((await glbOf(asset)).slice(0), asset.scale)
        if (stop) return
        view3.moves = moves
        view3.lens = lens
        view3.clip = { ...clip }
        view3.style = style
        if (admin) {
          view3.fill = true
          if (saved.current) view3.setRig(saved.current.rig)
          else view3.home()
          showStory(view3)
        }
        else if (start) view3.setRig(start.rig)
        else view3.home()
        setNodes(live ? [] : view3.nodes())
        cur.current.state = 'ready'
        setState('ready')
      } catch (e) { if (!stop) { setError(`Could not open the model: ${(e as Error).message}`); setState('error') } }
    })()
    return () => {
      stop = true; link?.subs.delete(follow); view3.dispose(); canvas.remove(); v.current = null
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { v.current?.setSize(size.w, size.h) }, [size.w, size.h])
  // live: the project's other sets loaded in the background (kept out of the scene), one after another
  const preloadKey = (props.preload ?? []).filter((a) => a.model).map(fileKey).join()
  useEffect(() => {
    const x = v.current
    if (!x || !live || state !== 'ready' || !preloadKey) return
    let stop = false
    ;(async () => {
      for (const a of props.preload ?? []) {
        if (stop || v.current !== x) return
        if (!a.model || x.hasFile(fileKey(a))) continue
        try { await x.addPiece('', (await glbOf(a)).slice(0), a.scale, fileKey(a), true) } catch { /* (it loads when a frame needs it) */ }
      }
    })()
    return () => { stop = true }
  }, [preloadKey, state]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const x = v.current
    if (!x) return
    x.moves = moves; x.lens = lens; x.style = style; x.clip = { ...clip }
    x.draw()
    schedule()
  }, [moves, lens, style, clip]) // eslint-disable-line react-hooks/exhaustive-deps

  // the frame's scene changed elsewhere (an undo): the view follows
  useEffect(() => {
    const x = v.current
    if (!live || !start || !x || state !== 'ready') return
    if (!admin && sig(start) === committed.current) return
    revert()
  }, [start, state]) // eslint-disable-line react-hooks/exhaustive-deps

  // live: the sets where the frame has them (moved in their panels, or undone), its characters and props as stand-ins,
  // the gizmo on the selected one. (Under the drawing: a moment after the last change, not at every stroke.)
  const lazy = useRef(0)
  const edited3d = useRef('') // (the sets' object edits last applied)
  useEffect(() => () => window.clearTimeout(lazy.current), [])
  useEffect(() => {
    window.clearTimeout(lazy.current)
    if (props.under && !driving.current) lazy.current = window.setTimeout(syncScene, 400)
    else syncScene()
  }, [live?.version, live?.doc, state, props.selected, props.under, props.part?.key, props.part?.path, props.more?.map((p) => p.key + '/' + p.path).join('|')]) // eslint-disable-line react-hooks/exhaustive-deps
  const syncScene = () => {
    const x = v.current, { live, selected } = cur.current.props
    if (!x || !live || cur.current.state !== 'ready') return
    const d = live.doc, sm = sceneOf(d)?.smart
    const ps = piecesOf(d), now = JSON.stringify(ps.map((p) => [p.key, p.smart.pos, p.smart.yaw, p.smart.tilt]))
    let moved = now !== placed.current // (moved with the gizmo: in place already, but the floor is found again)
    placed.current = now
    const ed = JSON.stringify(ps.map((p) => [p.key, editsOf(p.smart)]))
    if (ed !== edited3d.current) { // (objects hidden or shown again, moved, or undone)
      if (edited3d.current) { for (const p of ps) if (x.piece(p.key)) x.setPieceEdits(p.key, editsOf(p.smart)); moved = true }
      edited3d.current = ed
    }
    for (const p of ps) {
      const o = x.piece(p.key)
      if (!o) continue
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(p.smart.tilt?.[0] ?? 0, p.smart.yaw, p.smart.tilt?.[1] ?? 0, 'YXZ'))
      if (o.position.distanceTo(new THREE.Vector3(...p.smart.pos)) > 1e-4 || o.quaternion.angleTo(q) > 1e-4) {
        x.placePiece(p.key, p.smart.pos, p.smart.yaw, p.smart.tilt)
        moved = true
      }
    }
    if (moved) x.refresh()
    if (sm?.kind === '3d') {
      const pose = poseOf(sm)
      x.setActors(d.layers.flatMap((l) => (shown(l, d.layers) && (l.smart?.kind === 'char' || l.smart?.kind === 'prop') ? [{ key: l.id, obj: standIn(l.smart, pose), opacity: l.opacity }] : [])))
    }
    const part = cur.current.props.part
    if (part && !selected) x.selectParts([part, ...(cur.current.props.more ?? [])])
    else x.selectKey(selected ?? null)
    tick((n) => n + 1)
  }

  const placed = useRef('')

  // the frame's drawn layers over the view, each cut (on the GPU, as the camera moves) where the scene is nearer
  const b = borderIn(size.w, size.h, frame.width / frame.height)
  const layersFor = useRef<unknown>(null) // (the doc version the cards are of)
  useEffect(() => { if (!props.under) syncLayers() }, [live?.version, live?.doc, state, props.selected, props.under]) // eslint-disable-line react-hooks/exhaustive-deps
  const syncLayers = () => {
    const x = v.current, { live, selected } = cur.current.props
    if (!x) return
    const d = live?.doc
    const at = [d, live?.version, selected, cur.current.state]
    if (JSON.stringify(at.slice(1)) === JSON.stringify((layersFor.current as unknown[] | null)?.slice(1)) && (layersFor.current as unknown[])[0] === d) return
    layersFor.current = at
    const sm = d && sceneOf(d)?.smart, pose = sm?.kind === '3d' ? poseOf(sm) : null
    // (not the characters' and props' own pictures: those are their stand-ins, which are in the view in 3D already, and
    // a flat copy of them turned with the camera)
    const all = !d ? [] : d.layers.filter((l) => shown(l, d.layers) && !l.scene && !isAnchor(l) && l.smart?.kind !== 'set' && l.id !== selected).map((l) => {
      // a picture on a card in the world, at its depth as the frame's camera sees it: a moved camera sees it in perspective
      const st = pose ? plant(l, pose, d, l.depth ?? DEFAULT_DEPTH, planeOf(d.layers, l, pose)) : null
      if (st) return { card: st, opacity: l.opacity, front: l.depth === undefined }
      const c = document.createElement('canvas')
      c.width = d.width
      c.height = d.height
      const g = c.getContext('2d')!
      g.imageSmoothingQuality = 'high'
      g.setTransform(...l.matrix)
      g.drawImage(l.canvas, 0, 0)
      return { canvas: c, depth: l.depth, opacity: l.opacity }
    })
    // (the admin camera: only what stands in the world; a flat picture belongs to the story camera's frame)
    x.setLayers(admin ? all.filter((o) => 'card' in o) : all, d?.height ?? frame.height)
  }

  // under the drawing: lined up with it (its zoom and scroll too), and moved by its Alt-drag
  const alignTo = useRef<{ x: number; y: number; w: number } | null>(null)
  const alignK = useRef(1) // (screen px per px of the view)
  const applyAlign = () => {
    const el = view.current, r = alignTo.current
    if (!el) return
    const bb = borderIn(el.clientWidth, el.clientHeight, frame.width / frame.height)
    if (!r || !(bb.w > 0)) { el.style.transform = ''; alignK.current = 1; return }
    const s = r.w / bb.w
    alignK.current = s
    el.style.transformOrigin = '0 0'
    el.style.transform = `translate(${r.x - bb.x * s}px, ${r.y - bb.y * s}px) scale(${s})`
  }
  useLayoutEffect(applyAlign, [size.w, size.h]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!props.bus) return
    props.bus.current = {
      ready: () => cur.current.state === 'ready' && !switching.current && !!v.current,
      start: () => {
        if (!v.current || cur.current.state !== 'ready') return
        driving.current = true
        held.current = true
        window.clearTimeout(timer.current)
        window.clearTimeout(lazy.current)
        syncScene()
        syncLayers()
        v.current.draw()
      },
      drag: (mode, dx, dy) => {
        const x = v.current
        if (!x || !driving.current) return
        const k = mode === 'pan' ? 1 / alignK.current : 1 // (a pan follows the pointer at the drawing's zoom)
        x.drag(mode, dx * k, dy * k)
      },
      end: () => {
        if (!driving.current) return
        held.current = false
        window.clearTimeout(timer.current)
        commit()
        driving.current = false
        tick((n) => n + 1)
      },
      align: (r) => { alignTo.current = cur.current.props.under ? r : null; applyAlign() }, // (3D Scout: its own view)
    }
  })
  useEffect(() => () => { if (props.bus) props.bus.current = null }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!props.under) { alignTo.current = null; applyAlign() } }, [props.under]) // eslint-disable-line react-hooks/exhaustive-deps

  // the mouse
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    const x = v.current
    const vr = e.currentTarget.getBoundingClientRect()
    // (a click in the view takes the keys from a field or list of the panel: its default is kept from here on)
    const f = document.activeElement
    if (f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement || f instanceof HTMLSelectElement) f.blur()
    if (!x || state !== 'ready') return
    if (aimNear) { // the near clip, just past the wall clicked (a right click or Esc: never mind)
      e.preventDefault()
      setAimNear(false)
      const d = e.button === 0 ? x.nearPast(e.clientX - vr.left, e.clientY - vr.top) : null
      if (d) setClip((c) => ({ ...c, near: +d.toPrecision(4) }))
      return
    }
    // (while hiding, a click hides what is under the gizmo too: the gizmo is left alone)
    // (with Arc / Crane picked, a click sets what they circle and a drag does them: over the gizmo too)
    const circling = cur.current.ctrl === 'buttons' && cur.current.camMode === 'Arc / Crane'
    // (a middle or right press over it moves the view, as anywhere else: the gizmo only takes the left button)
    if (!cur.current.hiding && e.button === 0 && x.overGizmo(e.clientX - vr.left, e.clientY - vr.top)) {
      // the gizmo drags; a plain click on it that doesn't move swaps its arrows and its rings, or picks a character or
      // prop under it (a gizmo often sits over one: a set's at its origin, where a character may stand)
      if (e.button !== 0 || e.altKey || !live) return
      const x0 = e.clientX, y0 = e.clientY
      let far = false
      const move = (ev: PointerEvent) => { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) >= 4) far = true }
      const up = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        if (far) return
        const px = x0 - vr.left, py = y0 - vr.top, h = x.pickAt(px, py), { selected, part } = cur.current.props
        const other = h && (h.kind === 'actor' ? h.key !== selected : !part || h.key !== part.key || h.path !== part.path)
        const add = e.shiftKey && h?.kind === 'part'
        if (circling || other || add) pickIn(x, px, py, circling, e.shiftKey)
        else { x.toggleGizmo(); setGizmo(x.gizmoMode) }
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      return
    }
    // Maya's or Blender's mouse (orbit, track, dolly the view), or the camera pane's move picked
    const ctrl = cur.current.ctrl
    const orbit = ctrl === 'buttons' ? null : View3D.navGesture(ctrl, e)
    if (ctrl === 'buttons' ? !View3D.gesture(e) : !orbit) return
    e.preventDefault()
    const el = e.currentTarget
    const id = e.pointerId, button = e.button
    try { el.setPointerCapture(id) } catch { /* (window listeners follow anyway) */ }
    const r = el.getBoundingClientRect()
    const x0 = e.clientX, y0 = e.clientY
    let lx = x0, ly = y0, moved = false
    held.current = true
    // a drag does the camera mode picked in the camera pane, on the moves as they were at the press
    const pad = PADS.find((p) => p.name === cur.current.camMode) ?? PADS[0]
    let m = { ...cur.current.moves }
    const depth = x.rig.dist, reach = x.reach()
    // (Arc and Crane: around what is in the middle of the frame when the drag begins)
    const orbitAt = !orbit && isOrbitPad(pad) ? x.orbitPoint().at : null
    // (Maya's or Blender's tumble: around what is picked, else what is in the middle of the frame, at the same distance
    //  all the way round; the rig's own centre can be far off from it)
    const tumbleAt = orbit === 'tumble' ? x.tumblePoint() : null
    const mouse = e.pointerType === 'mouse'
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return
      if (!ev.buttons) return up() // (a release that was missed: hovering never moves the camera)
      // (a mouse is locked once the drag begins: it can keep going past the view's edge; it comes back where it was)
      const locked = document.pointerLockElement === el
      const dx = locked ? ev.movementX : ev.clientX - lx, dy = locked ? ev.movementY : ev.clientY - ly
      lx = ev.clientX; ly = ev.clientY
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return
      if (!moved && mouse && orbit !== 'pick') lockPointer(el)
      moved = true
      if (orbit) { // (each step capped too: never a sudden swing)
        if (tumbleAt) {
          const k = THREE.MathUtils.radToDeg(0.008)
          x.orbitBy(-clamp(dx, -40, 40) * k, clamp(dy, -40, 40) * k, tumbleAt)
          setMoves({ ...x.moves })
        } else if (orbit !== 'pick') x.drag(orbit, clamp(dx, -40, 40), clamp(dy, -40, 40))
        return
      }
      const out = stepPad(pad, m, dx, dy, depth, reach, ev.shiftKey)
      if (!Object.keys(out).length) return
      m = applyMoves(x, m, out, orbitAt)
      setMoves(m)
    }
    const up = (ev?: PointerEvent) => {
      if (ev && ev.pointerId !== id) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('blur', blur)
      if (document.pointerLockElement === el) document.exitPointerLock()
      try { el.releasePointerCapture(id) } catch { /* already released */ }
      held.current = false
      if ((orbit ? orbit === 'pick' : button === 0) && !moved) {
        if (live && cur.current.hiding) { // the object clicked hidden (in the frame's set piece's edits)
          const o = x.objectAt(x0 - r.left, y0 - r.top)
          if (o) { cur.current.props.onHide?.(o.key, o.path, true); cur.current.props.onStatus(`Hid “${o.name}” (Hidden shows it again)`) }
        }
        else if (live) pickIn(x, x0 - r.left, y0 - r.top, !orbit && isOrbitPad(pad), e.shiftKey)
        else {
          const o = x.pick(x0 - r.left, y0 - r.top)
          x.select(o)
          if (o) setTab('objects')
        }
      }
      tick((n) => n + 1)
      if (moved) schedule()
    }
    const blur = () => up()
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    window.addEventListener('blur', blur)
  }
  /** A click in the view: what is there gets the gizmo (a character, a prop, or one object of a set: the anvil, not the
   *  forge), and with Arc / Crane picked they circle the spot clicked. Empty space lets go. */
  const pickIn = (x: View3D, px: number, py: number, circle: boolean, add = false) => {
    const p = cur.current.props, h = x.pickAt(px, py)
    if (add) { // (Shift-click: an object joins the selected ones, or leaves them; nothing else changes)
      if (h?.kind === 'part') {
        p.onPickPart?.({ key: h.key, path: h.path, name: h.name }, true)
        p.onStatus(`${h.name}: Shift-click adds an object or takes it away again; the arrows move them all together (this frame only)`)
      }
      return
    }
    if (circle) {
      const name = x.focusAt(px, py)
      p.onStatus(name ? `Arc and Crane circle “${name}”; its arrows move it (click empty space, or × on the button, for the middle of the frame)` : 'Arc and Crane circle what is in the middle of the frame')
    }
    if (!h) { p.onPickPart?.(null); p.onPick?.(null); return }
    if (h.kind === 'actor') { p.onPickPart?.(null); p.onPick?.(h.key); return }
    p.onPickPart?.({ key: h.key, path: h.path, name: h.name })
    if (!circle) p.onStatus(`${h.name}: drag its arrows to move it, click its arrows (without dragging) for rings to turn it (this frame only). Shift-click more objects to move them together. Esc lets go`)
  }
  // a drag on a move's button: fine, on the moves as they are (Arc and Crane around what is in the middle of the frame)
  const jogAt = useRef<{ m: CamMoves; at: THREE.Vector3 | null } | null>(null)
  const jog: Jog = {
    start: (pad: Pad) => {
      const x = v.current
      if (!x || cur.current.state !== 'ready') return
      held.current = true
      jogAt.current = { m: { ...cur.current.moves }, at: isOrbitPad(pad) ? x.orbitPoint().at : null }
    },
    move: (pad: Pad, dx: number, dy: number, finer: boolean) => {
      const x = v.current, j = jogAt.current
      if (!x || !j) return
      const out = jogPad(pad, j.m, dx, dy, finer)
      if (!Object.keys(out).length) return
      j.m = applyMoves(x, j.m, out, j.at)
      setMoves(j.m)
    },
    end: () => {
      if (!jogAt.current) return
      jogAt.current = null
      held.current = false
      tick((n) => n + 1)
      schedule()
    },
  }
  /** The camera back on the scene (or the picked piece): framed from where it looks, every move reset but the lens. */
  const refocus = (obj?: THREE.Object3D | null) => {
    const x = v.current
    if (!x || cur.current.state !== 'ready') return
    const m = { ...NO_MOVE, zoom: cur.current.moves.zoom }
    x.moves = m
    setMoves(m)
    x.home(obj ?? null)
    tick((n) => n + 1)
    schedule()
  }
  // the wheel dollies (the camera moves in or out; the lens stays), as in Maya and Blender; a trackpad's two-finger scroll and pinch (Ctrl+wheel) too.
  // (Not passive: a pinch would zoom the page.)
  useEffect(() => {
    const el = host.current!
    const wheel = (e: WheelEvent) => {
      const x = v.current
      e.preventDefault()
      if (!x) return
      const px = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1
      const dy = (e.deltaY || e.deltaX) * px // (Shift+wheel comes sideways in some browsers)
      x.dolly(Math.max(-0.5, Math.min(0.5, dy * (e.ctrlKey ? 0.008 : 0.0012))))
      x.draw(); tick((n) => n + 1); schedule()
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // keys, while the pointer is over the view (they never reach the storyboard's own shortcuts then)
  const over = useRef(false)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const x = v.current
      const t = e.target as HTMLElement | null
      if (!x || !over.current || cur.current.props.under || ((e.ctrlKey || e.metaKey) && !/^(Numpad|Digit)[137]$/.test(e.code)) || t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return
      if (e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 'escape' && cur.current.props.focus) return
      const modes: Record<string, GizmoMode> = nav === 'maya' ? { w: 'translate', e: 'rotate', r: 'scale' } : { g: 'translate', r: 'rotate', s: 'scale' }
      // Blender's numpad views (the number row too, for keyboards without one): 1 front, 3 right, 7 top (Ctrl: the
      // other side), 2 4 6 8 turn the view 15°, + − dolly, 5 nothing here (always perspective)
      const num = /^(Numpad|Digit)([0-9])$/.exec(e.code)?.[2]
      const r = x.rig, step = Math.PI / 12
      let done = true
      if (modes[k]) { setGizmo(modes[k]); x.setGizmo(modes[k]) }
      else if (k === 'f' || k === '.' || e.code === 'NumpadDecimal') refocus(x.selected)
      else if (k === 'home' || (nav === 'maya' && k === 'a')) refocus(null)
      else if (nav === 'blender' && num && '12346789'.includes(num)) {
        const o = e.ctrlKey ? Math.PI : 0
        if (num === '1') { r.yaw = o; r.pitch = 0 }
        else if (num === '3') { r.yaw = Math.PI / 2 + o; r.pitch = 0 }
        else if (num === '7') r.pitch = e.ctrlKey ? -1.55 : 1.55
        else if (num === '9') r.yaw += Math.PI
        else if (num === '4') r.yaw += step
        else if (num === '6') r.yaw -= step
        else if (num === '8') r.pitch = Math.min(1.55, r.pitch + step)
        else if (num === '2') r.pitch = Math.max(-1.55, r.pitch - step)
        x.draw()
      }
      else if (nav === 'blender' && (e.code === 'NumpadAdd' || e.code === 'NumpadSubtract' || k === '=' || k === '-')) { x.dolly(e.code === 'NumpadAdd' || k === '=' ? -0.15 : 0.15); x.draw() }
      else if ((k === 'h' || k === 'delete') && x.selected && !cur.current.props.live) { x.setHidden(x.selected, true); x.select(null) }
      else if (k === 'escape') { if (cur.current.props.live) { cur.current.props.onPickPart?.(null); cur.current.props.onPick?.(null) } else x.select(null) }
      else done = false
      if (done) { e.preventDefault(); e.stopImmediatePropagation(); schedule() }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [nav]) // eslint-disable-line react-hooks/exhaustive-deps

  const x = v.current
  const saveAsset = async () => {
    if (!x) return
    if (!asset) return
    const name = window.prompt('Name of the new 3D asset (the file with your edits; the original stays)', `${asset.name} edited`)
    if (!name?.trim()) return
    setSaving(true)
    try { await props.onSaveModel(name.trim(), await x.exportGlb()) } catch (e) { props.onStatus(`Could not save the 3D asset: ${(e as Error).message}`) } finally { setSaving(false) }
  }
  const take = (to: (s: Shot) => void) => { const s = shot(); if (s) to(s) }
  const sel = x?.selected ?? null
  const selPath = sel ? x!.pathOf(sel) : ''
  const edited = x ? Object.keys(x.edits()).length : 0

  return (
    <>
      {!props.under && <aside className={`ed-tools sc-tools ${props.panel === false || props.layout === 'off' ? 'sc-off' : ''}`}>
        <header className="sc-head">
          <Box size={14} />
          {live ? <Video size={14} /> : null}
          <b title={title}>{title}</b>
          {!live && <button className="ed-icon" onClick={props.onClose} title="Close"><X size={15} /></button>}
        </header>
        {props.camView && props.onCamView && <nav className="sc-views" role="tablist" aria-label="Camera">
          {([['story', 'Story', "The story camera: the frame's shot (the timeline and exports use it)"],
            ['admin', 'Admin', 'The admin camera: one for the whole project, to look around and move things without touching the story camera'],
            ['both', 'Both', 'The story and admin cameras side by side, both live']] as const).map(([k, label, tip]) => (
            <button key={k} role="tab" aria-selected={props.camView === k} className={props.camView === k ? 'on' : ''} onClick={() => props.onCamView!(k)} title={tip}>{label}</button>
          ))}
        </nav>}
        {admin && <p className="ed-hint sc-admin-hint">Moving this camera never changes the frame's shot (the blue camera). Things moved here move in the frame.</p>}
        <nav className="aw-tabs" role="tablist">
          {([['camera', <Video size={13} key="c" />, 'Camera'], ...(admin ? [] : [['style', <Brush size={13} key="s" />, 'Style'] as const]), ['objects', live ? <EyeOff size={13} key="o" /> : <ListTree size={13} key="o" />, live ? 'Hidden' : 'Objects']] as const)
            .map(([t, icon, label]) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)} title={t === 'style' ? 'Board style' : label}>{icon} {label}
              {t === 'objects' && (live ? hiddenList.length : edited) ? <em className="aw-edited">{live ? hiddenList.length : edited}</em> : null}</button>
          ))}
        </nav>
        <div className="aw-pane" onPointerUp={schedule} onKeyUp={schedule}>
          {tab === 'camera' && <>
            <label className="aw-row">Controls
              <span className="aw-row">
                <select value={ctrl} onChange={(e) => setCtrl(e.target.value as Ctrl)}
                  title="How the mouse moves the camera: the camera buttons below (pick a move, drag in the view), or as in Maya or Blender (their mouse and keys)">
                  <option value="buttons">Camera buttons</option><option value="maya">Maya</option><option value="blender">Blender</option>
                </select>
                <button className={`aw-info sc-help-btn ${help ? 'on' : ''}`} onClick={(e) => { e.preventDefault(); setHelp((h) => !h) }}
                  title="How to move around: the mouse, the keys, a trackpad" aria-expanded={help}><Info size={14} /></button>
              </span>
            </label>
            {help && <NavHelp ctrl={ctrl} live={!!live} onClose={() => setHelp(false)} />}
            <CameraControls moves={moves} scene={{ depth: x?.rig.dist ?? 5, mm: lens }} mode={camMode} off={ctrl === 'buttons' ? undefined : ctrl === 'maya' ? 'Maya' : 'Blender'}
              arm={x && state === 'ready' && ctrl === 'buttons' ? x.orbitPoint() : null} jog={jog}
              focus={{ clear: () => { x?.clearFocus(); x?.draw(); tick((n) => n + 1) } }}
              onMode={setCamMode} onMoves={(n) => { // (a reset: dolly, truck and pedestal go back along the lens as it points now)
                const x = v.current
                if (x && state === 'ready') { setMoves(applyMoves(x, cur.current.moves, n, null)); schedule() } else setMoves(n)
              }} />
            <div className="m3-lens-wrap">
              <LensInput mm={lens * moves.zoom} onMm={(mm) => setLens(mm / moves.zoom)} />
            </div>
            <NearClip value={clip.near} aiming={aimNear} disabled={state !== 'ready'}
              onAim={() => setAimNear((a) => !a)} onChange={(m) => setClip((c) => ({ ...c, near: m }))} />
            {aimNear && <p className="ed-hint sc-aim-hint">Click a wall in the view: the near clip goes just past it (to the furniture behind). Esc: never mind.</p>}
            {live && <button className={`ed-btn sc-hide-tool ${hiding ? 'on' : ''}`} aria-pressed={hiding} onClick={() => setHiding((h) => !h)} disabled={state !== 'ready'}
              title="Turn on, then click objects in the view to hide them in this frame (a wall, a lamp: each part the model was made of). The Hidden tab shows them again">
              <EyeOff size={14} /> {hiding ? 'Hiding: click objects in the view' : 'Hide objects…'}</button>}
            {hiding && <p className="ed-hint sc-aim-hint">Click an object in the view to hide it in this frame; dragging still moves the camera. Click the button or Esc when done.</p>}
            {live && <p className="ed-hint">{sel && props.part && !props.selected
              ? props.more?.length
                ? `${props.more.length + 1} objects (${[props.part, ...props.more].map((q) => q.name).join(', ')}): drag the arrows in the view to move them together, click the arrows (without dragging) for rings to turn them. Shift-click one to take it away or add another. They move in this frame only (the bar under the view can do the other frames too). Esc lets go.`
                : `${props.part.name} (in ${live.doc.layers.find((l) => l.id === props.part!.key)?.name ?? 'its set'}): drag its arrows in the view to move it, click its arrows (without dragging) for rings to turn it. Shift-click more objects to move them together. It moves in this frame only (the bar under the view can do the other frames too). Esc lets go.`
              : sel
              ? `${live.doc.layers.find((l) => l.id === props.selected)?.name ?? 'It'}: drag its arrows in the view to move it (the up arrow lifts it; near the floor it lands on it), its rings to turn it (the green one: about the upright; the red and blue ones tip it over). Its layers go with it. Esc lets go.`
              : 'Click anything in the view to move or turn it: a character, a prop, or one object of a set (the whole set: its layer).'}</p>}
            <button className="ed-btn sc-refocus" onClick={() => refocus(x?.selected ?? null)} disabled={state !== 'ready'}
              title={`Bring the camera back to ${x?.selected ? 'the picked piece' : 'the whole scene'}: it frames it and resets the moves (F)`}>
              <LocateFixed size={14} /> Frame {x?.selected ? 'picked piece' : 'scene'}
            </button>
          </>}

          {tab === 'objects' && live && <>
            <p className="ed-hint">Objects hidden in this frame (Hide objects… in Camera). Show one to bring it back. Saved with the frame.</p>
            {hiddenList.length ? <>
              <ul className="sc-hidden">
                {hiddenList.map((h) => (
                  <li key={`${h.key}|${h.path}`}>
                    <span title={`${h.piece} › ${h.path}`}><b>{h.name}</b> <em>{h.piece}</em></span>
                    <button className="ed-btn" onClick={() => props.onHide?.(h.key, h.path, false)} title="Show it again"><Eye size={13} /> Show</button>
                  </li>
                ))}
              </ul>
              <button className="ed-btn" onClick={() => props.onShowAll?.()}><Eye size={14} /> Show all</button>
            </> : <p className="ed-hint">Nothing is hidden.</p>}
          </>}

          {tab === 'objects' && !live && <>
            {x && <LightList view={x} exposure={style.exposure} onExposure={(ev) => setStyle({ ...style, exposure: ev })} />}
            <Outliner nodes={nodes} view={x} selected={selPath} />
            {sel ? (
              <div className="aw-sel">
                <b>{sel.name || 'Object'}</b>
                <div className="aw-gizmo">
                  {([['translate', <Move3d size={14} key="m" />, 'Move'], ['rotate', <Rotate3d size={14} key="r" />, 'Rotate'], ['scale', <Scaling size={14} key="s" />, 'Scale']] as const).map(([m, icon, label]) => (
                    <button key={m} className={`ed-btn ${gizmo === m ? 'on' : ''}`} onClick={() => { setGizmo(m); x!.setGizmo(m) }}>{icon} {label}</button>
                  ))}
                </div>
                <Range label="Opacity" min={0} max={100} reset={100} value={Math.round((sel.userData.opacity ?? 1) * 100)} onChange={(n) => x!.setOpacity(sel, n / 100)} />
                <button className="ed-btn" onClick={() => { x!.setHidden(sel, true); x!.select(null) }}><EyeOff size={14} /> Hide (H)</button>
              </div>
            ) : <p className="ed-hint">Click an object in the view or the list to move, turn, scale or fade it.</p>}
            <button className="ed-btn" onClick={saveAsset} disabled={state !== 'ready' || saving}
              title="Edits are kept with the frame's scene. Saving makes a new 3D asset with them; this one stays as it is.">
              {saving ? <Loader2 size={14} className="ed-spin" /> : <Save size={14} />} Save as a new 3D asset…</button>
          </>}

          {tab === 'style' && <>
            <label className="m3-check"><input type="checkbox" checked={style.board} onChange={(e) => setStyle({ ...style, board: e.target.checked })} /> Board style (grey tones, drawn edges)</label>
            {style.board && <>
              <h4 className="aw-group">Edges</h4>
              <Range label="Strength" value={style.edges} reset={50} onChange={(n) => setStyle({ ...style, edges: n })} />
              <Range label="Tone (dark … like the fill)" value={style.edgeTone} reset={50} onChange={(n) => setStyle({ ...style, edgeTone: n })} />
              <Range label="Thickness" value={style.edgeWidth} reset={50} onChange={(n) => setStyle({ ...style, edgeWidth: n })} />
              <Range label="Variation" value={style.edgeVary} reset={50} onChange={(n) => setStyle({ ...style, edgeVary: n })} />
              <Range label="Detail (outlines … everything)" value={style.detail} reset={50} onChange={(n) => setStyle({ ...style, detail: n })} />
              <h4 className="aw-group">Fills</h4>
              <Range label="Strength" value={style.fills} reset={50} onChange={(n) => setStyle({ ...style, fills: n })} />
              <ToneRange lo={style.toneLo} hi={style.toneHi} onChange={(toneLo, toneHi) => setStyle({ ...style, toneLo, toneHi })} />
              <Range label="Gradient" value={style.gradient} reset={50} onChange={(n) => setStyle({ ...style, gradient: n })} />
              <Range label="Bleed" value={style.bleed} reset={50} onChange={(n) => setStyle({ ...style, bleed: n })} />
              <h4 className="aw-group">Grid</h4>
            </>}
            <Range label={style.board ? 'Strength' : 'Grid'} value={style.grid} reset={50} onChange={(n) => setStyle({ ...style, grid: n })} />
            <label className="m3-check"><input type="checkbox" checked={style.gridThrough} disabled={!style.grid} onChange={(e) => setStyle({ ...style, gridThrough: e.target.checked })} /> Grid shows through walls</label>
            <p className="ed-hint">The middle of each slider is the usual board look; double-click a slider to go back to it. Edges: Strength is how much they show, Tone their grey, Detail which lines are drawn (low: only outlines and big folds; small things on screen lose their lines; high: every crease and texture line). Fills paint each object in one grey by its distance from the camera, within the Tones range (keep it light: mid greys are for the characters), as many greys as that spread can tell apart. Gradient: objects over half a metre across a little lighter toward the lights. Bleed lets the fills slip past the lines like marker.</p>
          </>}
        </div>
        {!live && <div className="sc-foot">
          <button className="ed-btn primary" onClick={() => take(props.onNewFrame)} disabled={state !== 'ready'}><FilePlus2 size={14} /> New frame from this view</button>
          {props.openFrame && <button className="ed-btn" onClick={props.onUseInFrame} disabled={state !== 'ready'}
            title="Add this asset to the open frame as a set piece (where its camera is)"><Layers size={14} /> Add to “{props.openFrame}”</button>}
        </div>}
      </aside>}
      <main className={`ed-main sc-main sc-${props.layout ?? 'full'}`} onPointerDownCapture={() => props.onActivate?.()} onPointerEnter={() => { over.current = true }} onPointerLeave={() => { over.current = false }}>
        <div className="aw-view" ref={view}>
          <div ref={host} className={`aw-3d ${aimNear ? 'sc-aiming' : ''}`} style={{ width: size.w, height: size.h }} onPointerDown={down}
            onContextMenu={(e) => e.preventDefault()} onAuxClick={(e) => e.preventDefault()} onMouseDown={(e) => { if (e.button === 1) e.preventDefault() }} />
          {!admin && <div className="aw-border" style={{ left: b.x, top: b.y, width: b.w, height: b.h }} />}
          {live && !props.under && <span className={`sc-badge ${admin ? 'sc-badge-admin' : ''}`}>{admin ? 'Admin camera (not in the timeline)' : props.camView === 'both' ? `Story camera: ${live.doc.name}` : `Live: ${live.doc.name}`}</span>}
          {state !== 'ready' && !props.under && <p className="aw-msg">{state === 'error' ? <span className="ex-error">{error}</span> : <><Loader2 size={18} className="ed-spin" /> Opening {live ? 'the sets' : asset?.name}…</>}</p>}
        </div>
      </main>
    </>
  )
}

/** The usual prime lenses (mm). */
const PRIMES = [18, 24, 35, 50, 85, 135]
/** Where the near clip starts (m): 5 ft, for a new view and the first jog of one that is off. */
const NEAR_START = 1.524
/** The jog's step (m per px of drag): a tenth of an inch; Shift, a quarter of that. */
const JOG = 0.00254

/** The near clip (m along the view; none: off): the distance (type it; 0 or empty: off), the target (click it, then a
 *  wall in the view: the clip goes just past that wall), and the jog: press it and drag left or right, a tenth of an inch
 *  a pixel (Shift: a fortieth), from where it is (or 5 ft when off); the arrow keys on it nudge an inch (Shift: a
 *  quarter). Dragged down to nothing: off. */
function NearClip({ value, aiming, disabled, onAim, onChange }: {
  value?: number; aiming: boolean; disabled: boolean; onAim: () => void; onChange: (m: number) => void
}) {
  const [text, setText] = useState<string | null>(null)
  const [jogging, setJogging] = useState(false)
  const set = (m: number) => onChange(m <= 0.005 ? 0 : +m.toFixed(4)) // (0: off)
  const take = () => {
    const t = (text ?? '').trim()
    setText(null)
    if (!t || t === '0') return onChange(0)
    const m = parseDist(t)
    if (m !== null && m >= 0) set(m)
  }
  const jog = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled || e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget, id = e.pointerId
    el.focus()
    try { el.setPointerCapture(id) } catch { /* (window listeners follow anyway) */ }
    setJogging(true)
    let m = value || NEAR_START, lx = e.clientX
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return
      if (!ev.buttons) return up(ev) // (a release that was missed)
      const dx = clamp(ev.clientX - lx, -40, 40) // (never a jump)
      lx = ev.clientX
      if (!dx) return
      m = Math.max(0, m + dx * JOG * (ev.shiftKey ? 0.25 : 1))
      set(m)
    }
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      try { el.releasePointerCapture(id) } catch { /* already released */ }
      setJogging(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  const key = (e: React.KeyboardEvent) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
    if (!d) return
    e.preventDefault()
    set(Math.max(0, (value || NEAR_START) + d * (e.shiftKey ? 0.00635 : 0.0254)))
  }
  return (
    <div className="m3-clip" title="Nothing nearer the camera than this is drawn: move it past a wall to see through it">
      <div className="m3-clip-row">
        <span className="m3-clip-label">Near clip</span>
        <input className="m3-clip-num" value={text ?? (value ? editDist(value) : 'Off')} aria-label="Near clip, distance" disabled={disabled}
          onFocus={(e) => { setText(value ? editDist(value) : ''); e.currentTarget.select() }} onChange={(e) => setText(e.target.value)} onBlur={take}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
        <button className={`ed-btn m3-clip-aim ${aiming ? 'on' : ''}`} aria-pressed={aiming} onClick={onAim} disabled={disabled}
          title="Click this, then a wall in the view: the near clip goes just past that wall, short of what is behind it"><Crosshair size={14} /></button>
        <button className={`ed-btn m3-jog ${jogging ? 'on' : ''}`} disabled={disabled} onPointerDown={jog} onKeyDown={key}
          title="Press and drag left or right: the near clip moves a tenth of an inch a pixel (Shift: finer). ← → nudge an inch (Shift: a quarter)">
          <MoveHorizontal size={14} /> Drag: nearer · farther
        </button>
      </div>
      <p className="ed-hint">Drag the bar: 0.1″ a pixel, Shift 0.025″. Or the target, then click a wall. 0: off.</p>
    </div>
  )
}

/** The focal length (mm): the lens with the Zoom move on it, as the Zoom pad shows it. Typed (taken on Enter or leaving
 *  the box, 8 to 600 mm) or picked from the usual primes; the Zoom pad keeps its share. */
function LensInput({ mm, onMm }: { mm: number; onMm: (mm: number) => void }) {
  const [text, setText] = useState(String(Math.round(mm)))
  useEffect(() => setText(String(Math.round(mm))), [mm])
  const take = (t = text) => {
    const n = Number(t.replace(/mm/i, '').trim())
    if (Number.isFinite(n) && n > 0) onMm(Math.min(600, Math.max(8, Math.round(n))))
    else setText(String(Math.round(mm)))
  }
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { // (a click elsewhere closes the list)
    if (!open) return
    const off = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('pointerdown', off)
    return () => window.removeEventListener('pointerdown', off)
  }, [open])
  const now = Math.round(mm)
  return (
    <div className="m3-lens m3-focal" title="The focal length: short is wide, long is tele (18 to 135 mm are the usual ones). The Zoom pad changes it too">
      <span>Focal length</span>
      <div className="m3-focal-box" ref={box}>
        <input type="text" inputMode="numeric" value={text} aria-label="Focal length (mm)" onChange={(e) => setText(e.target.value)} onBlur={() => take()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { take(); (e.target as HTMLInputElement).blur() }
            if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true) }
            if (e.key === 'Escape') setOpen(false)
          }} />
        <span className="m3-focal-mm">mm</span>
        <button type="button" className="m3-focal-drop" aria-label="Common focal lengths" aria-expanded={open} title="Common focal lengths"
          onClick={() => setOpen((o) => !o)}><ChevronDown size={14} /></button>
        {open && (
          <ul className="m3-focal-list" role="listbox">
            {PRIMES.map((p) => (
              <li key={p} role="option" aria-selected={p === now} className={p === now ? 'on' : ''}
                onClick={() => { setOpen(false); setText(String(p)); onMm(p) }}>
                <b>{p} mm</b><span>{p <= 24 ? 'wide' : p >= 85 ? 'long, tele' : p === 50 ? 'normal, like the eye' : 'a little wide'}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/** How to move around the view, for the chosen mouse style: the mouse, without a middle or right button, a trackpad,
 *  the keys (they work while the pointer is over the view). */
function NavHelp({ ctrl, live, onClose }: { ctrl: Ctrl; live: boolean; onClose: () => void }) {
  const maya = ctrl !== 'blender'
  const alt = 'Alt (Option on a Mac)'
  const pick: [string, string] = ['Pick', live ? 'Click a set piece, character or prop' : 'Click an object']
  const lost: [string, string] = ['Lost the scene?', 'Frame scene (or Home): the camera frames it again']
  // (the wheel, a pinch and the drags below move the camera in or out: a dolly. Only the Zoom move and the focal
  // length change the lens)
  const wheel: [string, string] = ['Dolly in · out', 'The scroll wheel, a two-finger scroll, or pinch']
  const mouse: [string, [string, string][]][] = ctrl === 'buttons' ? [
    ['Mouse or trackpad', [
      ['Move the camera', 'Pick a move in the Camera pane (Pan / Tilt, Truck / Pedestal…), then left- or middle-drag in the view (a mouse can keep going past the edge)'],
      ['Fine', 'Shift while dragging; or drag on a move\'s own button: 0.1″ or 0.1° a pixel'],
      ['Arc / Crane', 'Circle what is in the middle of the frame (how far: Arm, on its button)'],
      wheel,
      ['Zoom (the lens)', 'The Zoom move, or Focal length'],
      lost, pick,
    ]],
  ] : ctrl === 'maya' ? [
    ['Mouse', [['Orbit (tumble)', `${alt} + left-drag`], ['Pan (track)', `${alt} + middle-drag`], ['Dolly', `${alt} + right-drag`], wheel, lost, pick]],
    ['No middle or right button', [['Pan', `${alt} + Shift + left-drag`], ['Dolly', `${alt} + Ctrl + left-drag (or ⌘)`]]],
  ] : [
    ['Mouse', [['Orbit', 'Middle-drag'], ['Pan', 'Shift + middle-drag'], ['Dolly', 'Ctrl + middle-drag'], wheel, lost, pick]],
    ['No middle button (as Emulate 3 Button Mouse)', [['Orbit', `${alt} + left-drag`], ['Pan', `${alt} + Shift + left-drag`], ['Dolly', `${alt} + Ctrl + left-drag (or ⌘)`]]],
  ]
  const own: [string, string][] = live ? [['Move · Turn the picked one', 'Drag its arrows · its rings']]
    : [['Move · Turn · Scale the picked one', maya ? 'W · E · R' : 'G · R · S'], ['Hide the picked one', 'H or Delete']]
  const rows: [string, [string, string][]][] = [
    ...mouse,
    ['Keys', [
      ...own,
      ...(maya ? [['Frame the picked one', 'F'], ['Frame everything', 'A or Home']] as [string, string][]
        : [['Frame the picked one', 'Numpad . (or F)'], ['Frame everything', 'Home'],
          ['Front · Right · Top', 'Numpad 1 · 3 · 7 (Ctrl: back · left · bottom)'], ['Turn the view 15°', 'Numpad 4 6 (sideways) · 8 2 (up, down)'],
          ['Look from behind', 'Numpad 9'], ['Dolly in · out', 'Numpad + · −']] as [string, string][]),
      ['Let go of the picked one', 'Esc'],
      ...(maya ? [] : [['No numpad', 'The number row (and = −) does the same']] as [string, string][]),
    ]],
  ]
  return (
    <div className="sc-help" role="dialog" aria-label="Moving around the view">
      <header><b>Moving around ({ctrl === 'buttons' ? 'camera buttons, Maya keys' : maya ? 'Maya' : 'Blender'})</b><button className="ed-icon" onClick={onClose} title="Close"><X size={13} /></button></header>
      {rows.map(([group, items]) => (
        <section key={group}>
          <h5>{group}</h5>
          <dl>{items.map(([what, how]) => <div key={what}><dt>{what}</dt><dd>{how}</dd></div>)}</dl>
        </section>
      ))}
      <p className="ed-hint">The keys work while the pointer is over the view.</p>
    </div>
  )
}

const LIMIT = 3000 // rows of the object list (a flat file can have thousands of objects)

/** Every light, wherever it is in the file (the studio's two, the file's, and glowing materials), and the exposure. */
function LightList({ view, exposure, onExposure }: { view: View3D; exposure: number; onExposure: (ev: number) => void }) {
  const rows = [...view.lights(), ...view.glows()]
  return (
    <div className="aw-lights">
      <ul className="aw-tree">
        {rows.map((l) => (
          <li key={l.key} onClick={() => view.setLight(l.key, !l.on)} title={l.key.startsWith('glow:') ? 'A glowing material: it lights itself' : 'A light'}>
            <button className="aw-eye" title={l.on ? 'Turn off' : 'Turn on'}>{l.on ? <Lightbulb size={12} /> : <LightbulbOff size={12} />}</button>
            <span className={`aw-kind ${l.on ? 'k-light' : 'k-off'}`}>{l.name}</span>
            {l.key.startsWith('glow:') && <em className="aw-tag">glow</em>}
          </li>
        ))}
      </ul>
      <label className="aw-exposure" title="How bright the whole picture is, in stops. Double-click: 0">
        <span>Exposure</span>
        <input type="range" min={-4} max={4} step={0.25} value={exposure} onChange={(e) => onExposure(+e.target.value)} onDoubleClick={() => onExposure(0)} />
        <b>{exposure > 0 ? '+' : ''}{exposure}</b>
      </label>
    </div>
  )
}

/** The file's objects as a tree: click picks, the eye hides; groups fold; a filter finds by name. */
function Outliner({ nodes, view, selected }: { nodes: SceneNode[]; view: View3D | null; selected: string }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(nodes.filter((n) => n.depth === 0).map((n) => n.path)))
  useEffect(() => { setOpen(new Set(nodes.filter((n) => n.depth === 0).map((n) => n.path))) }, [nodes])
  const [find, setFind] = useState('')
  if (!view) return null
  const q = find.trim().toLowerCase()
  // (paths start at the file's scene, which is not listed: its children are the top level)
  const shown = q ? nodes.filter((n) => n.name.toLowerCase().includes(q))
    : nodes.filter((n) => { const parts = n.path.split('/'); for (let i = 2; i < parts.length; i++) if (!open.has(parts.slice(0, i).join('/'))) return false; return true })
  const groups = nodes.some((n) => n.children)
  const bulb = (on: boolean, flip: () => void) => (
    <button className="aw-eye" onClick={(e) => { e.stopPropagation(); flip() }} title={on ? 'Turn off' : 'Turn on'}>
      {on ? <Lightbulb size={12} /> : <LightbulbOff size={12} />}</button>
  )
  return (
    <>
    <input className="aw-find" type="search" placeholder={`Find among ${nodes.length} objects${groups ? '' : ' (no groups in this file)'}`}
      value={find} onChange={(e) => setFind(e.target.value)} />
    <ul className="aw-tree">
      {shown.slice(0, LIMIT).map((n) => {
        const o = view.byPath(n.path)
        if (!o) return null
        return (
          <li key={n.path} className={n.path === selected ? 'on' : ''} style={{ paddingLeft: 4 + (q ? 0 : n.depth * 12) }} onClick={() => n.kind !== 'light' && view.select(o)}>
            {n.children ? <button className="aw-fold" onClick={(e) => { e.stopPropagation(); const s = new Set(open); if (s.has(n.path)) s.delete(n.path); else s.add(n.path); setOpen(s) }}>
              {open.has(n.path) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button> : <span className="aw-fold" />}
            {n.kind === 'light' ? bulb(o.visible, () => view.setLight(o.userData.lightKey, !o.visible))
              : <button className="aw-eye" onClick={(e) => { e.stopPropagation(); view.setHidden(o, o.visible) }} title={o.visible ? 'Hide' : 'Show'}>
                {o.visible ? <Eye size={12} /> : <EyeOff size={12} />}</button>}
            <span className={`aw-kind k-${n.kind}`}>{n.name}</span>
          </li>
        )
      })}
      {shown.length > LIMIT && <li className="ed-hint">…{shown.length - LIMIT} more (find them by name)</li>}
      {q && !shown.length && <li className="ed-hint">Nothing called “{find}”</li>}
    </ul>
    </>
  )
}

/** The fills' tone range: two handles on a black-to-white bar, and the greys that range gives (as many as can be told
 *  apart). Double-click goes back to the usual light range. */
function ToneRange({ lo, hi, onChange }: { lo: number; hi: number; onChange: (lo: number, hi: number) => void }) {
  const steps = toneSteps(lo, hi)
  const reset = () => onChange(DEFAULT_STYLE.toneLo, DEFAULT_STYLE.toneHi)
  return (
    <div className="aw-tones" onDoubleClick={reset}>
      <span>Tones <em>{lo}–{hi} · {steps.length} {steps.length === 1 ? 'grey' : 'greys'}</em></span>
      <div className="aw-tones-track">
        <input type="range" min={0} max={100} value={lo} aria-label="Darkest fill grey" onChange={(e) => onChange(Math.min(+e.target.value, hi), hi)} />
        <input type="range" min={0} max={100} value={hi} aria-label="Lightest fill grey" onChange={(e) => onChange(lo, Math.max(+e.target.value, lo))} />
      </div>
      <div className="aw-tones-steps">
        {steps.map((g, i) => <i key={i} style={{ background: `rgb(${Math.round(g * 255)} ${Math.round(g * 255)} ${Math.round(g * 255)})` }} />)}
      </div>
    </div>
  )
}

export function Range({ label, value, onChange, min = 0, max = 100, reset }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; reset?: number }) {
  return (
    <label className="ed-slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(+e.target.value)} onDoubleClick={() => reset != null && onChange(reset)} />
      <input type="number" min={min} max={max} value={value} onChange={(e) => onChange(clamp(Math.round(+e.target.value) || 0, min, max))} />
      <em />
    </label>
  )
}

/** Arc / Crane: it circles what is in the middle of the frame. */
const isOrbitPad = (p: Pad) => p.x?.key === 'arc' || p.y?.key === 'crane'
/** New values for some moves, into the view: an arc or crane turns the camera around `at` (the middle of the frame);
 *  the rest go on as they are. The moves now. */
function applyMoves(x: View3D, m: CamMoves, out: Partial<CamMoves>, at: THREE.Vector3 | null): CamMoves {
  const da = out.arc !== undefined ? out.arc - m.arc : 0, dc = out.crane !== undefined ? out.crane - m.crane : 0
  const rest = { ...out }
  delete rest.arc; delete rest.crane
  x.setMoves({ ...m, ...rest }, m)
  if (at && (da || dc)) x.orbitBy(da, dc, at)
  else if (da || dc) x.moves = { ...x.moves, ...(out.arc !== undefined ? { arc: out.arc } : {}), ...(out.crane !== undefined ? { crane: out.crane } : {}) }
  x.draw()
  return { ...x.moves }
}
/** The mouse held to the element (it can keep moving past the screen's edge; the pointer comes back where it was). */
function lockPointer(el: Element) {
  try { void (el.requestPointerLock() as unknown as Promise<void> | undefined)?.catch?.(() => {}) } catch { /* no lock: it stops at the edge */ }
}
