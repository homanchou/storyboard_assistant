/**
 * Storyboard editor: a Photoshop-like work area for one frame at a time, with
 *   left    tools (picker / brush / eraser / dodge / burn / lasso), their options and the two colour swatches
 *   centre  the open frame (Workspace)
 *   right   layers and the project assets (2D pictures, 3D files)
 *   bottom  the timeline: the project's frames, in order (new frames are staged on it; a frame taken off it is archived,
 *           and comes back from Archived…)
 * Frames are saved to the project folder as they change (server/editor-store.mjs).
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PersonStanding, Layers3, Box, Brush as BrushIcon, ChevronDown as Caret, Copy, Eraser, Eye, EyeOff, FilePlus2, Film, FolderOpen, ImagePlus, Lasso, LogOut, MousePointer2,
  Info, Plus, RectangleHorizontal, Settings, Ruler, Redo2, RotateCcw, SunMedium, Trash2, Undo2, Wand2, X, ArrowLeftRight, ChevronUp, ChevronDown, Loader2, Maximize2, Minimize2,
  Image as ImageIcon, Crosshair, Play, UserPlus, PaintBucket, Video, Archive } from 'lucide-react'
import AdjustPanel, { ADJUSTMENTS, type AdjKind, type Preview, type Target } from './Adjust'
import { api, readFileAsDataUrl, type SceneObject, type Asset, type DocKind, type FrameInfo, type FrameJson, type FrameText, type LayerJson, type Project, type Smart3D, type SmartMeta, type CharSpec, type SmartChar, type SmartProp, type SmartSet, type Stance, type V3 , type PsdLink } from './api'
import ShotList from './ShotList'
import InlineName from './InlineName'
import { DuplicateIcon } from './icons'
import { isObject, objectOf, sharedSigs, takeShared } from './objects'
import { refit, type Shape } from './FrameShape'
import ProjectDialog, { type ProjectChanges } from './ProjectDialog'
import ModelScaleDialog from './ModelScaleDialog'
import ArchiveDialog from './ArchiveDialog'
import AssetWindow, { type WindowOpen } from './AssetWindow'
import { bake, planeOf, poseOf } from './cards'
import SceneEditor, { piecesKey, piecesOf, shootSets, storyLink, type CamView, type Part, type SceneBus, type Shot } from './SceneEditor'
import ShareBar, { type MoveEntry } from './ShareBar'
import type { PartMove } from './view3d'
import type { View3D } from './view3d'
import { betaOn } from './beta'
import type { CamDragMode } from './Workspace'
import CharacterDialog from './CharacterDialog'
import { CHAR_COLORS, DEFAULT_CHAR, STANCES, stanceOf, feetAt, floorAhead, floorAt, levelAt, liftAt, charDepth, gridGlb, renderAnchor, toneFill } from './character'
import { editDist, fmtDist, parseDist, setUnits, unitLabel, units } from './units'
import { gltfToGlb, modelTile } from './view3d'
import ProjectPicker from './ProjectPicker'
import ExportDialog, { fmtTime, runtime } from './ExportDialog'
import Player, { type PreviewMode } from './Preview'
import { store, useSize } from './AssetWindow'
import { Splitter, usePanelSize } from './Splitter'
import About from './About'
import Updates, { desktopApp } from './Updates'
import { installPenDrag } from './penDrag'
import Filters from './Filters'
import { shown,
  cloneLayer, composite, ctx2d, IDENTITY, imageData, loadImage, newCanvas, newLayer,
  polygonPath, uid, alphaBox, cloneCanvas, sceneOf, DEFAULT_DEPTH, encodeZ, decodeZ, sceneDepthAt, type FrameDoc, type Layer, type Pt,
  apply, invert, isAnchor, isGroup, mul, translate, type Mat,
} from './doc'
import Workspace, { isPaintTool, type Tool } from './Workspace'
import { inkOnly, ONION_NEXT, ONION_PREV, sameCamera, tweenShot } from './tween'
import { BrushOptions, useBrushTools } from './BrushPanel'
import { Flame, SunDim, ExternalLink, Unlink, Camera, ClipboardPaste, RefreshCw } from 'lucide-react'
import { fromPsd, mergePsd, toPsd } from './photoshop'
import './editor.css'

type Snapshot = { layers: Layer[]; activeId: string | null; label: string }
/** Copied pixels and where they were in their frame (frame px). */
type Clip = { canvas: HTMLCanvasElement; x: number; y: number; name: string }
/** Where Ctrl+V puts what was copied: the panel clicked last (the canvas counts as Layers). */
type PasteTo = 'layers' | 'frames' | 'assets'
const HISTORY = 40
const OPEN_PROJECT = 'storyboard.openProject' // (sessionStorage: this tab's project, so a reload stays in it)

const ONION = 'storyboard.onion' // (localStorage: which onion skins show, and how strongly)

const short = (s: string, n = 28) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
/** A layer that is simply the whole picture: shown, opaque, untransformed, the picture's size. */
const isPlain = (l: Layer, w: number, h: number) =>
  l.visible && l.opacity === 1 && l.canvas.width === w && l.canvas.height === h && l.matrix.every((v, i) => v === IDENTITY[i])

/** A question before something that cannot simply be taken back (or that changes other frames): its choices. */
type Ask = { title: string; text: string; dismiss?: () => void; buttons: { label: string; run: () => void; primary?: boolean; danger?: boolean }[] }
type MenuItem = { label: string; icon?: React.ReactNode; run: () => void; danger?: boolean; disabled?: boolean }
type Menu = { x: number; y: number; title?: string; items: MenuItem[] }


const TAB_KEY = 'storyboard.tab' // (+ '.' + project: the workspace last used in it)
const STANDINS_KEY = 'storyboard.standins' // (+ '.' + project: Bulk's stand-ins switch)
/** The stand-ins in playback, exports and Bulk's pictures: as each frame has them (its eye), all shown, or none. */
type StandIns = 'frame' | 'show' | 'hide'
const STANDIN_MODES: [StandIns, string, string][] = [
  ['frame', 'Per frame', 'Each stand-in shows or hides as its Stand-in eye is set in its frame'],
  ['show', 'Always', 'Every character and prop stand-in shows, even where its Stand-in eye is off'],
  ['hide', 'Never', 'No stand-in shows: only what is drawn on them'],
]
type WorkTab = 'scout' | 'board' | 'preview'
const PREVIEW_MODE = 'storyboard.preview' // (the Preview mode used last: the timeline's Play button opens it)

/** The angle halfway between two (radians), the short way round. */
const midAngle = (a: number, b: number) => {
  let d = (b - a) % (2 * Math.PI)
  if (d > Math.PI) d -= 2 * Math.PI
  if (d < -Math.PI) d += 2 * Math.PI
  return a + d / 2
}
export default function Editor() {
  // --- project ----------------------------------------------------------------------------------------
  const [project, setProject] = useState<Project | null>(null)
  const [ready, setReady] = useState(false) // false while a reload reopens this tab's project (no picker flash)
  const [pickerError, setPickerError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [about, setAbout] = useState(false)
  const [updates, setUpdates] = useState(false)
  const [filtering, setFiltering] = useState(false) // Image > Filters…
  const [projDlg, setProjDlg] = useState(false) // Project > Project settings…
  const [scaleDlg, setScaleDlg] = useState<{ asset: Asset; docs: FrameDoc[]; first?: boolean } | null>(null) // a 3D asset's scale (first: just imported)
  // the asset window (over the storyboard, which stays usable): a project asset to place in the open frame
  const [win, setWin] = useState<WindowOpen | null>(null)
  // the smart scene editor in place of the drawing tools and the frame: a frame's scene (live) or a 3D asset on its own
  const [stage, setStage] = useState<{ kind: 'frame'; docId: string } | { kind: 'asset'; assetId: string } | null>(null)
  // the next click in the frame sets the active layer's depth
  const [picking, setPicking] = useState<false | 'depth'>(false)
  const [winFocus, setWinFocus] = useState(false) // the pointer went down in it last: its keys, not the storyboard's
  const closeWin = useCallback(() => { setWin(null); setWinFocus(false) }, [])
  const [pasteTo, setPasteTo] = useState<PasteTo>('layers')
  useEffect(() => installPenDrag(), []) // drag and drop inside the editor, mouse, pen or finger alike (penDrag.ts)
  const projectRef = useRef(project)
  projectRef.current = project

  // --- open frame ---------------------------------------------------------------------------------------
  const docRef = useRef<FrameDoc | null>(null)
  const [version, setVersion] = useState(0)
  const bump = useCallback(() => setVersion((v) => v + 1), [])
  const doc = docRef.current
  const undoStack = useRef<Snapshot[]>([])
  const redoStack = useRef<Snapshot[]>([])
  const [selection, setSelection] = useState<Pt[] | null>(null)
  const [clip, setClip] = useState<Clip | null>(null) // the copied pixels (kept across frames)
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'unsaved' | 'error'>('saved')
  const saveTimer = useRef<number | undefined>(undefined)
  const [fitSignal, setFitSignal] = useState(0)
  // focus mode: the view alone, the whole window (Tab, or the top bar's button; Tab or Esc to leave); the picture is
  // fitted to the new room each way
  const [focus, setFocus] = useState(false)
  useEffect(() => { const r = requestAnimationFrame(() => setFitSignal((n) => n + 1)); return () => cancelAnimationFrame(r) }, [focus])
  // which strip the arrow keys move through: the timeline (left/right scrubs) or the project frames grid
  const [nav, setNav] = useState<{ where: 'timeline'; index: number } | { where: 'assets'; id: string } | null>(null)
  const [assets, setAssets] = useState<Asset[]>([])
  const assetsRef = useRef(assets)
  assetsRef.current = assets
  const [menu, setMenu] = useState<Menu | null>(null)
  // the three workspaces: 3D Scout (the 3D scene and its camera), Storyboarding (drawing), Preview (the timeline played)
  const [tab, setTabState] = useState<WorkTab>('board')
  const [player, setPlayer] = useState<number | null>(null) // the timeline played (from this shot), over the editor
  const [standIns, setStandInsState] = useState<StandIns>('frame') // (Bulk: the stand-ins in playback and exports)
  const closeMenu = useCallback(() => setMenu(null), [])
  const [delAsk, setDelAsk] = useState<Asset | null>(null)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [charDlg, setCharDlg] = useState<{ asset: Asset | null; name: string; spec: CharSpec } | null>(null)
  // a frame dropped on the timeline that is already on it: ask whether to duplicate it
  const [dupAsk, setDupAsk] = useState<{ frameId: string; at: number } | null>(null)
  const [archive, setArchive] = useState(false) // Archived…: the frames off the timeline

  // --- tools --------------------------------------------------------------------------------------------
  const [tool, setTool] = useState<Tool>('brush')
  // image adjustments (the Image menu)
  const [adjust, setAdjust] = useState<{ kind: AdjKind; target: Target } | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const brushTools = useBrushTools() // brush, eraser, dodge and burn settings, and the brush tips (BrushPanel.tsx)
  const [fg, setFg] = useState('#1a1a1a')
  const [bg, setBg] = useState('#ffffff')
  const [status, setStatus] = useState('')

  const [busy, setBusy] = useState('') // something slow (a Blender file being read): the busy card

  // --- loading ----------------------------------------------------------------------------------------------
  // Every frame of the project is loaded into memory in the background, so opening one is instant.
  const cache = useRef(new Map<string, Promise<FrameDoc>>())
  // each frame's objects' shared parts as last loaded or saved: a save that changed one sends it to the other frames
  const sharedBase = useRef(new Map<string, Map<string, string>>())
  const shareJob = useRef<Promise<void>>(Promise.resolve()) // (the sharing under way: a frame opens after it)
  const [objects, setObjects] = useState<SceneObject[]>([]) // the project's scene objects (3D Scout lists the ones not in the open frame)
  // 3D Scout: one object of a set picked to move on its own (the anvil, not the forge); the session's moves (the bar
  // under the view offers each in the other frames); which camera the view shows: the story's (the frame's shot), the
  // admin's (one for the project, to look around and move things without touching the shot), or both side by side
  const [parts, setParts] = useState<Part[]>([]) // objects of sets selected in 3D Scout (Shift-click: several)
  const part = parts[0] ?? null
  const [moveLog, setMoveLog] = useState<MoveEntry[]>([])
  const [sharing, setSharing] = useState<string | null>(null)
  const [camView, setCamView] = useState<CamView>(() => { const v = store.get('storyboard.camView'); return v === 'admin' || v === 'both' ? v : 'story' })
  useEffect(() => { store.set('storyboard.camView', camView) }, [camView])
  const [activeView, setActiveView] = useState<'story' | 'admin'>(() => (store.get('storyboard.camView') === 'admin' ? 'admin' : 'story'))
  const pickView = (v: CamView) => { setCamView(v); if (v !== 'both') setActiveView(v) }
  const histories = useRef(new Map<string, { undo: Snapshot[]; redo: Snapshot[] }>())
  const opening = useRef<string | null>(null)

  const docKey = (slug: string, id: string, kind: DocKind) => `${slug}\n${kind}\n${id}`
  const loadDoc = (slug: string, id: string, kind: DocKind = 'frames') => {
    const key = docKey(slug, id, kind)
    let job = cache.current.get(key)
    if (!job) {
      job = (async () => {
        const f = await api.frame(slug, id, kind)
        // (the near and middle slices of the earlier sliced scene go: the far one, with the 3D settings, becomes the scene)
        const legacy = (l: { scene?: unknown }) => typeof l.scene === 'object' && l.scene !== null ? (l.scene as { k?: number }).k ?? 0 : -1
        const layers: Layer[] = await Promise.all(f.layers.filter((l) => legacy(l) <= 0).map(async (l) => {
          let canvas: HTMLCanvasElement
          if (l.url) {
            const img = await loadImage(l.url)
            canvas = newCanvas(img.naturalWidth, img.naturalHeight)
            ctx2d(canvas).drawImage(img, 0, 0)
          } else canvas = newCanvas(f.width, f.height)
          let zbuf: Float32Array | undefined
          if (l.scene === true && l.zurl) {
            const z = await decodeZ(l.zurl).catch(() => null)
            if (z && z.w === canvas.width && z.h === canvas.height) zbuf = z.zbuf
          }
          const group = l.smart?.kind === 'char' || l.smart?.kind === 'prop' || l.smart?.kind === 'set'
          const old = group && l.standIn === undefined && !l.visible // (before folders: its eye hid only its own picture)
          return { id: l.id, name: l.name, visible: l.scene === true || l.visible || old, opacity: l.opacity, matrix: l.matrix ?? [...IDENTITY], canvas, dirty: false, // (the 3D view always shows: hide its sets instead)
            note: l.note, smart: l.smart, depth: l.depth, parent: l.parent, of: l.of, plane: l.plane, ...(l.scene === true ? { scene: true, zbuf } : {}),
            ...(group ? { standIn: old ? false : l.standIn !== false } : {}) } as Layer
        }))
        if (kind === 'frames') toScene(layers)
        if (!layers.length) layers.push({ ...newLayer('Background', f.width, f.height, '#ffffff'), id: 'bg' })
        // an asset is one plain image: one made with several layers (or a moved one) is flattened, and saved so when opened
        if (kind === 'assets' && (layers.length > 1 || !isPlain(layers[0], f.width, f.height))) {
          const flat = composite({ id: f.id, kind, name: f.name, width: f.width, height: f.height, layers, activeId: null })
          layers.splice(0, layers.length, { id: 'bg', name: 'Image', visible: true, opacity: 1, matrix: [...IDENTITY], canvas: flat, dirty: true })
        }
        if (kind === 'frames') sharedBase.current.set(f.id, sharedSigs(layers))
        return { id: f.id, kind, name: f.name, width: f.width, height: f.height, layers,
          activeId: layers.some((l) => l.id === f.activeLayer) ? f.activeLayer : layers[layers.length - 1].id }
      })()
      job.catch(() => cache.current.delete(key))
      cache.current.set(key, job)
    }
    return job
  }
  const preloadAll = async (slug: string) => {
    for (const kind of ['frames', 'assets'] as const) {
      for (const f of projectRef.current?.[kind] ?? []) {
        if (projectRef.current?.slug !== slug) return
        await loadDoc(slug, f.id, kind).catch(() => {})
      }
    }
  }

  const openProject = useCallback(async (slug: string) => {
    await flushSave()
    let p: Project
    try {
      p = await api.project(slug)
    } catch (e) {
      sessionStorage.removeItem(OPEN_PROJECT)
      setPickerError((e as Error).message)
      return
    }
    setPickerError('')
    setUnits(p.units)
    setProject(p)
    projectRef.current = p
    sessionStorage.setItem(OPEN_PROJECT, slug)
    document.title = `${p.title} · Storyboard Assistant`
    cache.current.clear()
    histories.current.clear()
    docRef.current = null
    setSelection(null)
    setNav(null)
    setAssets([])
    api.assets(slug).then(setAssets).catch((e) => setStatus(`Assets: ${e.message}`))
    bump()
    const first = p.timeline[0] ?? p.frames[0]?.id
    if (first) await openFrame(first, p.slug)
    else await newFrame().catch((e) => setStatus(`Could not make the first frame: ${(e as Error).message}`)) // (a new project starts with one)
    preloadAll(p.slug)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The app starts on the project picker; only a reload of this same tab goes straight back into its project.
  useEffect(() => {
    const open = sessionStorage.getItem(OPEN_PROJECT)
    if (open) openProject(open)
    else setReady(true)
  }, [openProject])
  useEffect(() => { if (project) setReady(true) }, [project])

  const closeProject = async () => {
    await flushSave()
    closeWin()
    sessionStorage.removeItem(OPEN_PROJECT)
    cache.current.clear()
    histories.current.clear()
    docRef.current = null
    projectRef.current = null
    setProject(null)
    setAssets([])
    setNav(null)
    setSelection(null)
    cancelAdjust()
    document.title = 'Storyboard Assistant'
  }

  /** Feature a frame (or an asset: kind "assets") in the main view; every tool works on either. */
  const openFrame = async (id: string, slug = projectRef.current?.slug, kind: DocKind = 'frames') => {
    if (!slug) return
    if (docRef.current?.id === id) return setStage(null) // (back from the scene editor to the frame)
    opening.current = id
    if (saveTimer.current !== undefined) saveRef.current() // saves the frame being left; no need to wait
    await shareJob.current // (a change still going to the other frames: this one opens with it)
    try {
      const d = await loadDoc(slug, id, kind)
      if (opening.current !== id || projectRef.current?.slug !== slug) return // another frame was picked meanwhile
      docRef.current = d
      let h = histories.current.get(id)
      if (!h) histories.current.set(id, (h = { undo: [], redo: [] }))
      undoStack.current = h.undo
      redoStack.current = h.redo
      setSelection(null)
      setPicking(false)
      setStage(null) // (a frame opened: its drawing tools)
      setStatus(`${d.name}: ${d.width}×${d.height}, ${d.layers.length} layer${d.layers.length === 1 ? '' : 's'}`)
      bump()
      if (d.layers.some((l) => l.dirty)) scheduleSave()
    } catch (e) {
      setStatus(`Could not open the frame: ${(e as Error).message}`)
    }
  }

  // --- saving -------------------------------------------------------------------------------------------------
  const saveNow = async () => {
    const d = docRef.current, p = projectRef.current
    window.clearTimeout(saveTimer.current)
    saveTimer.current = undefined
    if (!d || !p) return
    const sent = d.layers.filter((l) => l.dirty)
    const body: FrameJson = { id: d.id, name: d.name, width: d.width, height: d.height, activeLayer: d.activeId, layers: d.layers.map(layerJson) }
    sent.forEach((l) => (l.dirty = false))
    const thumb = composite(d, { background: '#ffffff', scale: Math.min(1, 320 / d.width) }).toDataURL('image/jpeg', 0.85)
    const sigs = d.kind === 'frames' ? sharedSigs(d.layers) : null, objs = d.layers.filter(isObject).map((l) => ({ ...l }))
    setSaveState('saving')
    try {
      const saved = await api.saveFrame(p.slug, body, thumb, d.kind)
      setSaveState(saveTimer.current ? 'unsaved' : 'saved')
      const thumbUrl = `/api/ed/file?slug=${encodeURIComponent(p.slug)}&path=${encodeURIComponent(`${d.kind}/${saved.id}/thumb.jpg`)}&v=${saved.updated}`
      const fresh = <T extends FrameInfo>(f: T): T => (f.id === saved.id ? { ...f, updated: saved.updated ?? Date.now(), thumb: thumbUrl } : f)
      if (d.kind === 'assets') setAssets((as) => as.map((a) => (a.id === saved.id ? { ...fresh(a), url: thumbUrl } : a)))
      else setProject((pr) => pr && { ...pr, frames: pr.frames.map(fresh) })
      if (sigs) {
        const base = sharedBase.current.get(d.id)
        sharedBase.current.set(d.id, sigs)
        const moved = objs.filter((l) => base?.has(objectOf(l)) && base.get(objectOf(l)) !== sigs.get(objectOf(l)))
        if (moved.length) askShare(p.slug, d.id, moved)
      }
    } catch (e) {
      sent.forEach((l) => (l.dirty = true))
      setSaveState('error')
      setStatus(`Save failed: ${(e as Error).message}`)
    }
  }
  /** Objects whose shared part changed in frame `from` (its name, a character's build, a prop's size, a set's edits):
   *  every other frame that has them takes the change, drawn again and saved (one after another, in the background). */
  const shareOut = (slug: string, from: string, layers: Layer[]) => {
    shareJob.current = shareJob.current.then(async () => {
      const all = await api.objects(slug)
      let frames = 0
      for (const src of layers) {
        if (!isObject(src)) continue
        const o = all.find((x) => x.id === objectOf(src))
        for (const fid of new Set(o?.frames.map((f) => f.frame).filter((f) => f !== from) ?? [])) {
          if (projectRef.current?.slug !== slug) return
          const d = await loadDoc(slug, fid)
          let any = false, sets = false
          for (const t of d.layers) {
            if (!isObject(t) || objectOf(t) !== objectOf(src) || !takeShared(t, src)) continue
            any = true
            if (t.smart.kind === 'set') sets = true
            else redrawChar(d, t)
          }
          if (!any) continue
          if (sets) await restage(d).catch(() => null)
          sharedBase.current.set(d.id, sharedSigs(d.layers))
          frames++
          if (docRef.current === d) changed()
          else await saveOther(d, true)
        }
      }
      if (!frames || projectRef.current?.slug !== slug) return
      const fresh = await api.project(slug)
      projectRef.current = fresh
      setProject(fresh)
      setStatus(`${layers.map((l) => l.name).join(', ')}: changed in ${frames} other frame${frames === 1 ? '' : 's'} too (the same ${layers.length === 1 ? 'object' : 'objects'} there)`)
    }).catch((e) => setStatus(`Could not update the other frames: ${(e as Error).message}`))
  }
  /** A shared part changed in frame `from`: in every frame that has the object, or only this one (it becomes an
   *  object of its own)? Asked once for the changes made while the question is open. */
  const shareAsk = useRef<{ slug: string; from: string; layers: Map<string, Layer> } | null>(null)
  const askShare = async (slug: string, from: string, layers: Layer[]) => {
    const all = await api.objects(slug).catch(() => [] as SceneObject[])
    const others = (l: Layer) => new Set(all.find((o) => o.id === objectOf(l))?.frames.map((f) => f.frame).filter((f) => f !== from)).size
    layers = layers.filter((l) => others(l) > 0)
    if (!layers.length) return
    const q = shareAsk.current?.slug === slug && shareAsk.current.from === from ? shareAsk.current : { slug, from, layers: new Map<string, Layer>() }
    for (const l of layers) q.layers.set(l.id, l)
    shareAsk.current = q
    const ls = [...q.layers.values()], n = Math.max(...ls.map(others)), names = ls.map((l) => l.name).join(', ')
    const what = ls.length === 1 ? (ls[0].smart?.kind === 'set' ? 'set piece' : ls[0].smart?.kind === 'char' ? 'character' : 'prop') : 'objects'
    const own = () => {
      if (shareAsk.current !== q) return
      shareAsk.current = null
      ownObjects(slug, from, ls)
    }
    setAsk({ title: `Change ${names} in the other frames too?`,
      text: `${names} ${ls.length === 1 ? 'is' : 'are'} in ${n} other frame${n === 1 ? '' : 's'}. Change ${ls.length === 1 ? 'it' : 'them'} there too (those frames are redrawn), `
        + `or only here: this frame's ${what} becomes a new one of ${ls.length === 1 ? 'its' : 'their'} own.`,
      dismiss: own,
      buttons: [
        { label: `Change in all ${n + 1} frames`, primary: true, run: () => { if (shareAsk.current !== q) return; shareAsk.current = null; shareOut(slug, from, ls) } },
        { label: 'Only this frame', run: own },
      ] })
  }
  /** These objects in frame `from` made objects of their own (their change stays in that frame). */
  const ownObjects = async (slug: string, from: string, ls: Layer[]) => {
    const d = await loadDoc(slug, from)
    for (const src of ls) {
      const l = d.layers.find((x) => x.id === src.id)
      if (l && isObject(l)) l.smart = { ...l.smart, object: `${objectOf(l)}-${uid()}` }
    }
    sharedBase.current.set(d.id, sharedSigs(d.layers))
    if (docRef.current === d) changed()
    else await saveOther(d, false)
    setStatus(`${ls.map((l) => l.name).join(', ')}: changed in this frame only (${ls.length === 1 ? 'a new object' : 'new objects'} of ${ls.length === 1 ? 'its' : 'their'} own)`)
  }
  const saveRef = useRef(saveNow)
  saveRef.current = saveNow
  const scheduleSave = () => {
    setSaveState('unsaved')
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => saveRef.current(), 700)
  }
  const flushSave = async () => { if (saveTimer.current !== undefined) await saveRef.current() }
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => { if (saveTimer.current !== undefined) { saveRef.current(); e.preventDefault() } }
    window.addEventListener('beforeunload', before)
    return () => window.removeEventListener('beforeunload', before)
  }, [])

  // --- history --------------------------------------------------------------------------------------------------
  const pushUndo = (label: string) => {
    const d = docRef.current
    if (!d) return
    undoStack.current.push({ layers: d.layers.map(cloneLayer), activeId: d.activeId, label })
    if (undoStack.current.length > HISTORY) undoStack.current.shift()
    redoStack.current.length = 0 // (the arrays belong to the frame's history: clear in place)
  }
  const restore = (from: Snapshot[], to: Snapshot[]) => {
    const d = docRef.current
    const s = from.pop()
    if (!d || !s) return
    to.push({ layers: d.layers.map(cloneLayer), activeId: d.activeId, label: s.label })
    d.layers = s.layers.map((l) => ({ ...l, dirty: true, bounds: null }))
    d.activeId = s.activeId
    setStatus(`${from === undoStack.current ? 'Undid' : 'Redid'}: ${s.label}`)
    bump()
    scheduleSave()
  }
  const undo = () => restore(undoStack.current, redoStack.current)
  const redo = () => restore(redoStack.current, undoStack.current)

  // --- layer operations --------------------------------------------------------------------------------------------
  const active = doc?.layers.find((l) => l.id === doc.activeId) ?? null
  useEffect(() => { if (active && isGroup(active)) setParts([]) }, [active?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setParts((ps) => ps.filter((p) => doc?.layers.some((l) => l.id === p.key))) }, [doc?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const changed = (layer?: Layer, pixels = true) => {
    if (layer) { if (pixels) layer.dirty = true; layer.bounds = null }
    bump()
    scheduleSave()
  }
  // Assets are single images: they become layers in frames, but never have layers of their own.
  const NO_ASSET_LAYERS = 'Assets are single images without layers: drag it onto a frame, or make a new frame from it'
  const isAssetOpen = () => docRef.current?.kind === 'assets'
  /** A drawn layer above `ref` (never under the smart scene); in a frame with a scene it gets a depth: the scene
   *  covers it where it is nearer. */
  const insertAbove = (layer: Layer, ref: Layer | null) => {
    const d = docRef.current!
    if (d.kind === 'assets') throw new Error(NO_ASSET_LAYERS)
    const sc = sceneOf(d)
    const i = Math.max(ref ? d.layers.indexOf(ref) : d.layers.length - 1, sc ? d.layers.indexOf(sc) : -1)
    if (sc && layer.depth === undefined) layer.depth = defaultDepth(sc)
    d.layers.splice(i + 1, 0, layer)
    d.activeId = layer.id
  }
  /** A new layer: inside the active layer's character or prop (it goes where that goes), or a free layer above the
   *  active one (its own depth). */
  const addLayer = () => {
    const d = docRef.current
    if (!d) return
    if (isAssetOpen()) return setStatus(NO_ASSET_LAYERS)
    const c = active ? anchorOf(d, active) : null
    pushUndo('New layer')
    if (c) {
      const l = newDrawing(d, c, `${c.name} layer ${kidsOf(d, c).length + 1}`)
      return setStatus(`New layer "${l.name}" inside ${c.name}: it goes where ${c.name} goes`)
    }
    const l = newLayer(`Layer ${d.layers.filter((x) => !x.scene).length + 1}`, d.width, d.height)
    insertAbove(l, active ?? null)
    changed(l)
  }
  const duplicateLayer = () => {
    if (!active) return
    if (isAssetOpen()) return setStatus(NO_ASSET_LAYERS)
    pushUndo('Duplicate layer')
    const l = { ...cloneLayer(active), id: uid(), name: `${active.name} copy`, dirty: true }
    if (isObject(l)) l.smart = { ...l.smart, object: undefined } // (a new object of its own)
    insertAbove(l, active)
    groupKids(docRef.current!)
    changed(l)
  }
  const deleteLayer = () => {
    const d = docRef.current
    if (!d || !active || active.scene || d.layers.length < 2) return // (the 3D view is hidden from the camera tool, not deleted)
    if (isGroup(active)) { // a character, prop or set piece goes with the drawings inside it (asked first when there are some)
      const c = active, kids = kidsOf(d, c)
      const go = () => {
        pushUndo(`Delete ${c.name}`)
        const i = d.layers.indexOf(c)
        d.layers = d.layers.filter((l) => l !== c && l.parent !== c.id)
        d.activeId = d.layers[Math.max(0, Math.min(d.layers.length - 1, i - 1))]?.id ?? null
        changed()
        if (c.smart?.kind === 'set') restage(d).then(() => docRef.current === d && changed()).catch((e) => setStatus(`Could not redraw the sets: ${(e as Error).message}`))
        setStatus(`Deleted ${c.name}${kids.length ? ` and the ${kids.length} layer${kids.length > 1 ? 's' : ''} inside it` : ''}. Ctrl+Z brings it back`)
      }
      const others = isObject(c) ? new Set(objects.find((o) => o.id === objectOf(c))?.frames.map((f) => f.frame).filter((f) => f !== d.id)).size : 0
      if (others) {
        const drawn = kids.some((k) => alphaBox(k.canvas)) ? ' The drawings inside it go with it.' : ''
        return setAsk({ title: `Delete ${c.name}?`, text: `${c.name} is in ${others} other frame${others === 1 ? '' : 's'} too: delete it here only, or from every frame (${others + 1})?${drawn}`,
          buttons: [{ label: 'Only this frame', danger: true, run: go }, { label: `Every frame (${others + 1})`, danger: true, run: () => removeEverywhere(c) },
            { label: 'Cancel', run: () => {} }] })
      }
      if (!kids.some((k) => alphaBox(k.canvas))) return go()
      return setAsk({ title: `Delete ${c.name} from this frame?`, text: `The drawings inside ${c.name} (${kids.length} layer${kids.length > 1 ? 's' : ''}) go with it. Ctrl+Z brings them back.`,
        buttons: [{ label: `Delete ${c.name} and drawings`, danger: true, run: go }, { label: 'Cancel', run: () => {} }] })
    }
    pushUndo(active.scene ? 'Remove smart scene' : 'Delete layer')
    const i = d.layers.indexOf(active)
    d.layers.splice(i, 1)
    d.layers = d.layers.filter((x) => x.of !== active.id) // (its tone fill goes with it)
    if (active.scene) {
      d.layers.unshift({ ...newLayer('Background', d.width, d.height, '#ffffff'), id: uid() })
      setStage(null)
      setStatus('Removed the smart scene; a white background is under the drawn layers again. Ctrl+Z brings it back')
    }
    d.activeId = d.layers[Math.max(0, Math.min(d.layers.length - 1, i - 1))].id
    changed()
  }
  const SCENE_FIXED = 'The smart scene is always at the bottom; set a layer\u2019s depth to put it behind or in front of things in the scene'
  const moveLayer = (dir: 1 | -1) => {
    const d = docRef.current
    if (!d || !active) return
    if (active.of) return setStatus(`"${active.name}" stays right under the layer it was filled from: move that one`)
    const tones = d.layers.filter((x) => x.of === active.id)
    if (tones.length) d.layers = d.layers.filter((x) => !tones.includes(x)) // (back under it after the move)
    moveLayerBy(d, active, dir)
    if (tones.length) { d.layers.push(...tones); keepTones(d) }
  }
  const moveLayerBy = (d: FrameDoc, active: Layer, dir: 1 | -1) => {
    if (active.parent) { // inside a character or prop: among its other layers, and out past the group's edge
      const i = d.layers.indexOf(active), j = i + dir
      if (d.layers[j]?.parent !== active.parent) {
        const host = d.layers.find((x) => x.id === active.parent)
        pushUndo('Out of smart layer')
        delete active.parent
        if (dir < 0 && host) { d.layers.splice(i, 1); d.layers.splice(d.layers.indexOf(host), 0, active) } // (under it)
        changed(active, false)
        return setStatus(`"${active.name}" is out of ${host?.name ?? 'its smart layer'}: a free layer, at its own depth`)
      }
      pushUndo('Reorder layers')
      ;[d.layers[i], d.layers[j]] = [d.layers[j], d.layers[i]]
      return changed()
    }
    // a character moves with the layers inside it, past the next layer (or character with its layers)
    const units: Layer[][] = []
    for (const l of d.layers) { if (l.parent && units.length && units[units.length - 1][0].id === l.parent) units[units.length - 1].push(l); else units.push([l]) }
    const i = units.findIndex((u) => u[0] === active), j = i + dir
    if (j < 0 || j >= units.length) return
    if (active.scene || units[j][0].scene) return setStatus(SCENE_FIXED)
    pushUndo('Reorder layers')
    ;[units[i], units[j]] = [units[j], units[i]]
    d.layers = units.flat()
    changed()
  }
  /** Drop a dragged layer just above or below another (as the list shows them: top of the stack first). */
  /** Drop a dragged layer just above or below another, as Layers shows them: a smart layer (character, prop, set
   *  piece) is a folder, its row on top and its layers under it. Above its row: above the whole folder; below its row:
   *  into it, as its top layer; among its layers: into it there. A smart layer moves with its layers, never into
   *  another. (d.layers is bottom first: "above" in the list is later in it.) */
  const dropLayer = (dragId: string, targetId: string, above: boolean) => {
    const d = docRef.current
    if (!d || dragId === targetId) return
    const l = d.layers.find((x) => x.id === dragId), target = d.layers.find((x) => x.id === targetId)
    if (!l || !target) return
    if (l.scene || target.scene) return setStatus(SCENE_FIXED)
    if (l.of) return setStatus(`"${l.name}" stays right under the layer it was filled from: move that one`)
    const moving = isGroup(l) ? d.layers.filter((x) => x === l || x.parent === l.id) : d.layers.filter((x) => x === l || x.of === l.id)
    if (moving.includes(target)) return
    const rest = d.layers.filter((x) => !moving.includes(x))
    const unit = (g: Layer) => rest.filter((x) => x === g || x.parent === g.id) // (bottom first: the smart layer, then its layers)
    const topOf = (g: Layer) => { const u = unit(g); return rest.indexOf(u[u.length - 1]) + 1 } // (just above the folder's top layer)
    const host = target.parent ? rest.find((x) => x.id === target.parent) ?? null : null
    let at: number, into: Layer | null = null
    if (isGroup(target)) {
      if (above) at = topOf(target)
      else if (isGroup(l)) at = rest.indexOf(target)
      else { at = topOf(target); into = target }
    } else if (host && isGroup(l)) at = above ? topOf(host) : rest.indexOf(host)
    else { at = rest.indexOf(target) + (above ? 1 : 0); into = host }
    if (rest[0]?.scene && at === 0) at = 1 // (the 3D view stays at the bottom)
    const before = d.layers.map((x) => x.id).join()
    rest.splice(at, 0, ...moving)
    const was = l.parent
    if (rest.map((x) => x.id).join() === before && (isGroup(l) || (into?.id ?? undefined) === was)) return
    pushUndo('Reorder layers')
    d.layers = rest
    if (!isGroup(l)) {
      if (into) { l.parent = into.id; l.depth = into.depth } else delete l.parent
      for (const t of moving) if (t !== l) { if (l.parent) t.parent = l.parent; else delete t.parent; if (l.depth !== undefined) t.depth = l.depth }
      if (l.parent !== was) setStatus(into ? `"${l.name}" is inside ${into.name} now: it goes where ${into.name} goes` : `"${l.name}" is a free layer now, at its own depth`)
    }
    groupKids(d)
    changed()
  }
  const [layerDrop, setLayerDrop] = useState<{ id: string; above: boolean } | null>(null)
  const [assetOver, setAssetOver] = useState(false) // (an asset dragged over the Layers panel: it all takes the drop)
  const setActive = (id: string) => {
    const d = docRef.current
    if (!d) return
    d.activeId = id
    bump()
    scheduleSave()
  }
  const toggleVisible = (l: Layer) => {
    pushUndo(l.visible ? 'Hide layer' : 'Show layer')
    l.visible = !l.visible
    changed(l, false)
    const d = docRef.current
    if (d && l.smart?.kind === 'set') restage(d).then(() => docRef.current === d && changed()).catch((e) => setStatus(`Could not redraw the sets: ${(e as Error).message}`))
  }
  /** A character's stand-in, a prop's box or a set piece's 3D model shown or hidden (its Stand-in row's eye); the
   *  drawings in its folder stay. */
  const toggleStandIn = (g: Layer) => {
    const d = docRef.current
    if (!d || !isGroup(g)) return
    const on = g.standIn === false
    pushUndo(on ? `Show ${g.name}'s ${standInName(g).toLowerCase()}` : `Hide ${g.name}'s ${standInName(g).toLowerCase()}`)
    g.standIn = on
    changed(g, false)
    if (g.smart?.kind === 'set') restage(d).then(() => docRef.current === d && changed()).catch((e) => setStatus(`Could not redraw the sets: ${(e as Error).message}`))
  }
  const resetTransform = () => {
    if (!active) return
    pushUndo('Reset transform')
    const T = invert(active.matrix) // (its tone fills follow it)
    for (const t of docRef.current?.layers.filter((x) => x.of === active.id) ?? []) { t.matrix = mul(T, t.matrix); t.bounds = null }
    active.matrix = [...IDENTITY]
    changed(active, false)
  }
  /** The selection (without one: the whole layer) filled with `color` on the active layer: Alt+Backspace the
   *  foreground colour, Ctrl+Backspace (Cmd+Delete) the background, as in Photoshop. */
  const fillSelection = (color: string, label: string) => {
    if (!active || !doc) return
    if (active.scene || isGroup(active)) return setStatus('Pick a drawn layer to fill')
    if (!active.visible) return setStatus(`"${active.name}" is hidden`)
    pushUndo(label)
    const x = ctx2d(active.canvas)
    x.save()
    if (selection) {
      const inv = new DOMMatrix(active.matrix).inverse()
      x.setTransform(inv.a, inv.b, inv.c, inv.d, inv.e, inv.f)
      polygonPath(x, selection)
      x.clip()
      x.setTransform(1, 0, 0, 1, 0, 0)
    }
    x.fillStyle = color
    x.fillRect(0, 0, active.canvas.width, active.canvas.height)
    x.restore()
    active.bounds = null
    changed(active)
  }
  const clearSelection = (label = 'Clear selection') => {
    if (!active || !selection) return
    if (!active.visible) return setStatus(`"${active.name}" is hidden`)
    pushUndo(label)
    const x = ctx2d(active.canvas)
    x.save()
    const m = active.matrix
    const inv = new DOMMatrix(m).inverse()
    x.setTransform(inv.a, inv.b, inv.c, inv.d, inv.e, inv.f)
    polygonPath(x, selection)
    x.clip()
    x.setTransform(1, 0, 0, 1, 0, 0)
    x.clearRect(0, 0, active.canvas.width, active.canvas.height)
    x.restore()
    changed(active)
  }

  // --- copy and paste (as in Photoshop) -----------------------------------------------------------------------------
  // Copy takes the active layer's pixels inside the selection (the whole layer without one); Copy merged takes
  // everything visible. Paste makes a new layer of just those pixels in whichever frame is open, at the same place
  // (centred and scaled to fit when they would fall outside it). The copy also goes on the system clipboard, and an
  // image copied in another program pastes too.
  const selectAll = () => {
    const d = docRef.current
    if (!d) return
    setSelection([{ x: 0, y: 0 }, { x: d.width, y: 0 }, { x: d.width, y: d.height }, { x: 0, y: d.height }])
  }
  const copyPixels = (merged: boolean, cut = false) => {
    const d = docRef.current
    if (!d) return
    if (!merged && !active) return setStatus('No layer to copy from')
    if (!merged && !active!.visible) return setStatus(`"${active!.name}" is hidden`)
    if (cut && !selection) return setStatus('Draw a selection to cut (Ctrl+A selects everything)')
    const src = merged ? composite(d) : composite(d, { only: { ...active!, opacity: 1 } })
    const full = newCanvas(d.width, d.height)
    const x = ctx2d(full)
    if (selection) { polygonPath(x, selection); x.clip() }
    x.drawImage(src, 0, 0)
    const b = alphaBox(full)
    const from = merged ? `"${short(d.name, 20)}"` : `"${short(active!.name, 20)}"`
    if (!b) return setStatus(`Nothing to copy: the ${selection ? 'selected area' : 'layer'} of ${from} is empty${merged ? '' : ' (Shift+Ctrl+C copies everything visible)'}`)
    const canvas = newCanvas(b.w, b.h)
    ctx2d(canvas).drawImage(full, -b.x, -b.y)
    setClip({ canvas, x: b.x, y: b.y, name: merged ? `${short(d.name, 20)} (merged)` : d.kind === 'assets' ? d.name : active!.name })
    try { // the system clipboard too, for other programs (needs the page focused; never essential)
      const png = new Promise<Blob>((res, rej) => canvas.toBlob((bl) => (bl ? res(bl) : rej(new Error('png'))), 'image/png'))
      navigator.clipboard?.write([new ClipboardItem({ 'image/png': png })]).catch(() => {})
    } catch { /* no clipboard access */ }
    if (cut) clearSelection('Cut')
  }
  const pasteClip = (c: Clip) => {
    const d = docRef.current
    if (!d) return
    if (d.kind === 'assets') return setStatus('An asset is open: open a frame to paste into it as a new layer')
    const w = c.canvas.width, h = c.canvas.height
    const fits = c.x >= 0 && c.y >= 0 && c.x + w <= d.width && c.y + h <= d.height
    const s = fits ? 1 : Math.min(1, (0.9 * d.width) / w, (0.9 * d.height) / h)
    const at = fits ? { x: c.x, y: c.y } : { x: (d.width - s * w) / 2, y: (d.height - s * h) / 2 }
    pushUndo('Paste')
    const l: Layer = { id: uid(), name: short(c.name, 30), visible: true, opacity: 1, matrix: [s, 0, 0, s, at.x, at.y],
      canvas: cloneCanvas(c.canvas), dirty: true, note: 'pasted' }
    insertAbove(l, active)
    setSelection(null)
    changed(l)
  }
  /** Copied pixels as a new frame (fitted into the project's frame shape, after the open one), which opens. */
  const pasteFrame = async (c: Clip) => {
    const p = projectRef.current
    if (!p) return
    try {
      const after = docRef.current?.kind === 'frames' ? docRef.current.id : undefined
      const f = await api.addFrame(p.slug, { name: short(c.name, 40), image: c.canvas.toDataURL('image/png'), after })
      const fresh = await api.project(p.slug)
      setProject(fresh)
      projectRef.current = fresh
      pickFrame(f.id)
    } catch (e) { setStatus(`Could not make a frame: ${(e as Error).message}`) }
  }
  /** Copied pixels as a new picture asset. */
  const pasteAsset = async (c: Clip) => {
    const p = projectRef.current
    if (!p) return
    try {
      setAssets(await api.addAsset(p.slug, short(c.name, 60), c.canvas.toDataURL('image/png')))
    } catch (e) { setStatus(`Could not add the asset: ${(e as Error).message}`) }
  }
  const pasteInto = (c: Clip) => {
    flashPanel(pasteTo)
    return pasteTo === 'frames' ? pasteFrame(c) : pasteTo === 'assets' ? pasteAsset(c) : pasteClip(c)
  }
  /** Ctrl+V: an image another program put on the system clipboard, else (or if it is this app's own copy) the copy,
   *  into the panel clicked last: Layers (or the canvas) a new layer, the timeline a new frame, Project assets an asset. */
  const onPaste = useRef<(e: ClipboardEvent | null) => void>(() => {})
  const pasteSeen = useRef(true)
  onPaste.current = async (e: ClipboardEvent | null) => {
    pasteSeen.current = true
    const t = (e?.target ?? document.activeElement) as HTMLElement | null
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t?.isContentEditable) return
    if ((win && winFocus) || adjust || document.querySelector('.ed-modal')) return // (a modal is open: nothing changes underneath it)
    if (!docRef.current && pasteTo === 'layers') return
    e?.preventDefault()
    const file = Array.from(e?.clipboardData?.items ?? []).find((i) => i.type.startsWith('image/'))?.getAsFile()
    if (file) {
      try {
        const img = await loadImage(await readFileAsDataUrl(file))
        if (!(clip && img.width === clip.canvas.width && img.height === clip.canvas.height)) {
          const canvas = newCanvas(img.width, img.height)
          ctx2d(canvas).drawImage(img, 0, 0)
          return pasteInto({ canvas, x: -1, y: -1, name: 'Pasted image' })
        }
      } catch { /* not an image the browser can read: fall back to the app's own copy */ }
    }
    if (clip) pasteInto(clip)
    else setStatus('Nothing to paste: select an area and copy it first (Ctrl+C)')
  }
  useEffect(() => {
    const on = (e: ClipboardEvent) => onPaste.current(e)
    window.addEventListener('paste', on)
    return () => window.removeEventListener('paste', on)
  }, [])

  // --- image adjustments (the Image menu) -----------------------------------------------------------------------------
  // One at a time, on the active layer (or the asset's image), in place. The result shows instead of the layer until
  // Apply; Cancel (or Esc, or opening another frame) leaves the layer as it was.
  const startAdjust = (kind: AdjKind) => {
    const d = docRef.current
    const layer = d?.layers.find((l) => l.id === d.activeId)
    if (!d || !layer) return setStatus('Pick a layer to adjust first')
    if (!layer.visible) return setStatus(`"${layer.name}" is hidden: show it to adjust it`)
    const alone = composite(d, { only: { ...layer, opacity: 1 } })
    const px = imageData(alone).data
    let solid = 0
    for (let i = 3; i < px.length; i += 4) solid += px[i] > 127 ? 1 : 0
    const opaque = solid / (px.length / 4) > 0.97
    const below = { ...d, layers: d.layers.slice(0, d.layers.indexOf(layer) + 1).map((l) => (l === layer ? { ...l, opacity: 1 } : l)) }
    const context = composite(below, { background: '#ffffff' })
    const target: Target = { docId: d.id, layer, width: d.width, height: d.height, selection, alone, context, opaque,
      name: d.kind === 'assets' ? `asset “${short(d.name, 24)}”` : `layer “${short(layer.name, 24)}”` }
    setPreview(null)
    setAdjust({ kind, target })
  }
  const cancelAdjust = () => {
    setAdjust(null)
    setPreview(null)
  }
  const applyAdjust = (p: Preview, label: string) => {
    const d = docRef.current, a = adjust
    const layer = a && d?.id === a.target.docId ? d.layers.find((l) => l.id === a.target.layer.id) : null
    cancelAdjust()
    if (!d || !layer) return setStatus('The layer is gone: nothing was changed')
    pushUndo(label.length > 40 ? `${label.slice(0, 39)}…` : label)
    layer.matrix = [...p.matrix]
    layer.canvas = p.canvas
    changed(layer)
    setStatus(`${short(label, 40)}: applied to ${a!.target.name}. Ctrl+Z undoes it`)
  }
  // another frame opened (or the project closed): the adjustment ends, unapplied
  useEffect(() => { if (adjust && doc?.id !== adjust.target.docId) cancelAdjust() }, [doc?.id, adjust])
  /** One of the three workspaces (kept for the project). Drawing and 3D never mix: 3D Scout lets go of a drawn layer,
   *  Storyboarding of a set piece, character or prop (it takes the top drawn layer, if there is one). */
  const setTab = (t: WorkTab) => {
    setTabState(t)
    fitPick(t)
    const slug = projectRef.current?.slug
    if (slug) store.set(`${TAB_KEY}.${slug}`, t)
  }
  const fitPick = (t: WorkTab) => {
    const d = docRef.current
    if (!d || d.kind !== 'frames') return
    const a = d.layers.find((l) => l.id === d.activeId), none = sceneOf(d)?.id
    if (t === 'scout' && a && !a.scene && !isGroup(a) && none) { d.activeId = none; bump() }
    if (t === 'board' && a && (a.scene || isGroup(a))) {
      const top = [...d.layers].reverse().find((l) => !l.scene && !isGroup(l))
      const to = top?.id ?? none ?? d.activeId
      if (to !== d.activeId) { d.activeId = to; bump() }
    }
  }
  useEffect(() => {
    const slug = project?.slug
    if (!slug) return
    const t = store.get(`${TAB_KEY}.${slug}`) as WorkTab | null
    setTabState(t === 'scout' || t === 'preview' ? t : 'board')
    const si = store.get(`${STANDINS_KEY}.${slug}`)
    setStandInsState(si === '0' || si === 'hide' ? 'hide' : si === 'show' ? 'show' : 'frame') // ('1' and '0': the old on/off switch)
  }, [project?.slug])
  const setStandIns = (on: StandIns) => {
    setStandInsState(on)
    const slug = projectRef.current?.slug
    if (slug) store.set(`${STANDINS_KEY}.${slug}`, on)
  }
  // Bulk with the stand-ins off: each shot's picture drawn without them (the saved thumbnails have them)
  const [bare, setBare] = useState<Record<string, string>>({})
  const bareKey = project ? project.timeline.map((id) => `${id}:${project.frames.find((f) => f.id === id)?.updated ?? ''}`).join() : ''
  useEffect(() => {
    if (tab !== 'preview' || standIns === 'frame' || !projectRef.current) return
    let stop = false
    ;(async () => {
      const p = projectRef.current!
      for (const id of p.timeline) {
        if (stop) return
        const f = p.frames.find((x) => x.id === id)
        const k = `${standIns}:${id}:${f?.updated ?? ''}`
        if (bareCache.current.has(k)) continue
        try {
          const d = await playDoc(id)
          bareCache.current.set(k, composite(d, { background: '#ffffff', scale: Math.min(1, 320 / d.width) }).toDataURL('image/jpeg', 0.85))
        } catch { continue }
        if (!stop) setBare(Object.fromEntries(p.timeline.flatMap((t) => { const u = p.frames.find((x) => x.id === t)?.updated ?? ''; const v = bareCache.current.get(`${standIns}:${t}:${u}`); return v ? [[t, v]] : [] })))
      }
    })()
    return () => { stop = true }
  }, [tab, standIns, bareKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const bareCache = useRef(new Map<string, string>())
  /** Play the timeline from the open shot (over the editor). */
  const playTimeline = () => { const t = projectRef.current?.timeline ?? []; if (t.length) setPlayer(Math.max(0, t.indexOf(docRef.current?.id ?? ''))) }
  /** A frame as played and exported: without the stand-ins when they are switched off in Preview. */
  const playDoc = async (id: string) => {
    const p = projectRef.current!
    if (docRef.current?.id === id) await flushSave()
    const d = await loadDoc(p.slug, id)
    return standIns === 'frame' ? d : { ...d, layers: d.layers.map((l) => (isAnchor(l) ? { ...l, standIn: standIns === 'show' } : l)) }
  }
  const imageMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const d = docRef.current
    const layer = d?.layers.find((l) => l.id === d.activeId)
    if (!d || !layer || !isDrawn(layer)) return
    const on = d.kind === 'assets' ? `asset “${short(d.name, 22)}”` : `layer “${short(layer.name, 22)}”`
    const ch = anchorOf(d, layer)
    setMenu({ x: r.left, y: r.bottom + 4, title: adjust ? 'Apply or cancel the open adjustment first' : `Adjust ${on}`, items: [...ADJUSTMENTS.map((a) => ({
      label: a.label, icon: <SunMedium size={14} />, disabled: !!adjust, run: () => startAdjust(a.kind),
    })), { label: 'Filters… (blur, sharpen, hue, find edges…)', icon: <Wand2 size={14} />, disabled: !!adjust, run: () => setFiltering(true) },
    { label: ch?.smart?.kind === 'char' ? `Auto-fill character tone (${short(ch.name, 18)}'s colour)` : 'Auto-fill character tone (draw inside a character)',
      icon: <PaintBucket size={14} />, disabled: !!adjust || ch?.smart?.kind !== 'char' || !!layer.of, run: () => autoTone(layer) }] })
  }
  /** A layer drawn by hand (or a placed picture): what the Image menu works on. Not a smart layer, the 3D view or a
   *  tone fill. */
  const isDrawn = (l: Layer) => !l.smart && !l.scene && !l.of
  /** The shapes a stroke layer's lines close, filled in its character's colour on a layer of its own right under it
   *  (inside it in Layers); done again, the fill is redone. */
  /** Layer l's tone fill (made, or redone) in frame d; `undo` is called just before d changes. */
  const toneFor = (d: FrameDoc, l: Layer, undo?: () => void): Layer | 'no character' | 'no lines' | 'no shape' => {
    const c = anchorOf(d, l)
    if (c?.smart?.kind !== 'char') return 'no character'
    if (!alphaBox(l.canvas)) return 'no lines'
    const flat = newCanvas(d.width, d.height), x = ctx2d(flat)
    x.setTransform(...l.matrix)
    x.drawImage(l.canvas, 0, 0)
    const fill = toneFill(flat, c.smart.spec.color)
    if (!fill) return 'no shape'
    undo?.()
    let t = d.layers.find((k) => k.of === l.id)
    if (t) Object.assign(t, { canvas: fill, matrix: [...IDENTITY], dirty: true, bounds: null })
    else {
      t = { ...newLayer(`${l.name} tone`, d.width, d.height), canvas: fill, note: 'tone fill', of: l.id }
      d.layers.splice(d.layers.indexOf(l), 0, t)
    }
    keepTones(d)
    return t
  }
  const autoTone = (l: Layer) => {
    const d = docRef.current
    if (!d) return
    const t = toneFor(d, l, () => pushUndo('Auto-fill character tone'))
    if (t === 'no character') return setStatus('Auto-fill character tone works on a layer drawn inside a character')
    if (t === 'no lines') return setStatus(`"${l.name}" has no lines yet: the fill follows them`)
    if (t === 'no shape') return setStatus('The lines close no shape to fill (small gaps are bridged; close bigger ones and try again)')
    changed(t)
    setStatus(`Filled the shapes "${l.name}" closes in ${anchorOf(d, l)?.name}'s colour, on "${t.name}" under it. Do it again after more drawing to redo it`)
  }
  /** Bulk: every stroke layer inside a character, in every timeline frame, that has no tone fill yet gets one. The
   *  open frame's are one undo step; the other frames are saved straight away. */
  const fillMissingTones = async () => {
    const p = projectRef.current
    if (!p?.timeline.length) return
    await flushSave()
    let frames = 0, fills = 0, open = false
    try {
      for (let i = 0; i < p.timeline.length; i++) {
        const id = p.timeline[i]
        setBusy(`Auto-filling tones: frame ${i + 1} of ${p.timeline.length}`)
        const here = docRef.current?.id === id
        const d = here ? docRef.current! : await loadDoc(p.slug, id)
        let n = 0, step = false
        for (const l of d.layers.filter((x) => isDrawn(x) && !d.layers.some((t) => t.of === x.id))) {
          const t = toneFor(d, l, here && !step ? () => { step = true; pushUndo('Auto-fill missing tones') } : undefined)
          if (typeof t !== 'string') n++
        }
        if (!n) continue
        frames++; fills += n
        if (here) { open = true; changed() } else await saveOther(d, true)
      }
      const fresh = await api.project(p.slug)
      projectRef.current = fresh
      setProject(fresh)
      if (open) bump()
      setStatus(fills ? `Auto-filled ${fills} tone${fills === 1 ? '' : 's'} in ${frames} frame${frames === 1 ? '' : 's'}` : 'Every drawing inside a character has its tone fill already (or closes no shape)')
    } catch (e) { setStatus(`Auto-fill stopped: ${(e as Error).message}`) } finally { setBusy('') }
  }
  /** Every frame to a new shape: its artwork scaled to fit and centred (bars, never cropping), saved, with thumbnails. */
  const applyShape = async (s: Shape, progress: (done: number) => void) => {
    const p = projectRef.current
    if (!p) return
    await flushSave()
    const ids = p.frames.map((f) => f.id)
    for (let i = 0; i < ids.length; i++) {
      progress(i)
      const d = await loadDoc(p.slug, ids[i])
      if (d.width === s.width && d.height === s.height) continue
      refit(d, s.width, s.height)
      const body: FrameJson = { id: d.id, name: d.name, width: d.width, height: d.height, activeLayer: d.activeId, layers: d.layers.map(layerJson) }
      d.layers.forEach((l) => (l.dirty = false))
      const thumb = composite(d, { background: '#ffffff', scale: Math.min(1, 320 / d.width) }).toDataURL('image/jpeg', 0.85)
      await api.saveFrame(p.slug, body, thumb, 'frames')
      histories.current.delete(d.id) // (its undo steps were for the old size)
    }
    progress(ids.length)
    await api.setFrameSize(p.slug, s.width, s.height)
    const fresh = await api.project(p.slug)
    projectRef.current = fresh
    setProject(fresh)
    bump()
    setStatus(`Frames are now ${s.label} (${s.width} × ${s.height}); artwork was fitted and centred, nothing cut off`)
  }

  // --- frames and timeline ----------------------------------------------------------------------------------------------
  const importFiles = async (files: FileList | File[]) => {
    const p = projectRef.current
    if (!p) return
    let last: FrameJson | null = null, after = docRef.current?.kind === 'frames' && p.timeline.includes(docRef.current.id) ? docRef.current.id : undefined
    for (const f of Array.from(files).filter((f) => /image\/(png|jpeg)/.test(f.type))) {
      last = await api.addFrame(p.slug, { name: f.name.replace(/\.\w+$/, ''), image: await readFileAsDataUrl(f), after })
      after = last.id // (in the order they were picked)
    }
    if (last) {
      setProject(await api.project(p.slug))
      await openFrame(last.id)
    } else setStatus('Only PNG and JPEG images can be imported')
  }
  /** A new frame (after the open one) with this 3D asset as its set. */
  const newFrameWithSet = async (a: Asset) => {
    try {
      await newFrame()
      if (docRef.current?.kind === 'frames') await addSet(a)
    } catch (e) { setStatus(`Could not make a frame: ${(e as Error).message}`) }
  }
  const newFrame = async () => {
    const p = projectRef.current, d = docRef.current
    if (!p) return
    const f = await api.addFrame(p.slug, { after: d?.kind === 'frames' ? d.id : undefined }) // (the project's frame size)
    setProject(await api.project(p.slug))
    await openFrame(f.id)
    // every new frame stands on the project's floor (its smart scene) until a 3D set is dropped on it
    const nd = docRef.current
    if (nd?.id !== f.id) return
    try { await ensureStage(nd, false) } catch (e) { setStatus(`New frame, without its floor: ${(e as Error).message}`) }
  }
  const deleteFrame = async (id: string) => {
    const p = projectRef.current
    if (!p) return
    const f = p.frames.find((x) => x.id === id)
    if (!window.confirm(`Delete "${f?.name}"? It is moved to the project's .trash folder.`)) return
    if (docRef.current?.id === id) { window.clearTimeout(saveTimer.current); saveTimer.current = undefined; docRef.current = null; bump() }
    cache.current.delete(docKey(p.slug, id, 'frames'))
    histories.current.delete(id)
    setNav(null)
    setProject(await api.deleteFrame(p.slug, id))
  }
  /** A frame off the timeline: archived (Archived… brings it back). */
  const archiveFrame = (id: string) => {
    const p = projectRef.current
    if (!p) return
    const f = p.frames.find((x) => x.id === id)
    const i = p.timeline.indexOf(id), rest = p.timeline.filter((x) => x !== id)
    setTimeline(rest)
    if (nav?.where === 'timeline') setNav(null)
    // the open frame off the timeline: its neighbour opens (the next one, else the one before); none left: nothing open
    if (docRef.current?.kind === 'frames' && docRef.current.id === id) {
      const next = rest[Math.min(Math.max(i, 0), rest.length - 1)]
      if (next) openFrame(next)
      else {
        if (saveTimer.current !== undefined) saveRef.current() // (its last strokes saved first)
        opening.current = null
        docRef.current = null
        setSelection(null)
        setStage(null)
        bump()
      }
    }
    setStatus(`Archived "${short(f?.name ?? 'the frame', 30)}": Archived… (on the timeline) brings it back`)
  }
  /** Archived frames back on the timeline: after the open frame, or at the end. */
  const unarchive = (ids: string[], where: 'after' | 'end') => {
    const p = projectRef.current
    if (!p) return
    const t = p.timeline.filter((x) => !ids.includes(x)), i = docRef.current ? t.indexOf(docRef.current.id) : -1
    t.splice(where === 'after' && i >= 0 ? i + 1 : t.length, 0, ...ids)
    setTimeline(t)
    setStatus(`${ids.length} frame${ids.length > 1 ? 's' : ''} back on the timeline`)
  }
  const setTimeline = (timeline: string[]) => {
    const p = projectRef.current
    if (!p) return
    setProject({ ...p, timeline })
    projectRef.current = { ...p, timeline }
    api.setTimeline(p.slug, timeline).catch((e) => setStatus(`Timeline not saved: ${e.message}`))
  }
  /** A frame's dialogue and action: shown at once, sent to the project a moment after the typing stops. */
  const textTimers = useRef(new Map<string, number>())
  const setFrameText = (id: string, text: FrameText) => {
    const p = projectRef.current
    if (!p) return
    const next = { ...p, frames: p.frames.map((f) => (f.id === id ? { ...f, text } : f)) }
    projectRef.current = next
    setProject(next)
    window.clearTimeout(textTimers.current.get(id))
    textTimers.current.set(id, window.setTimeout(() => {
      textTimers.current.delete(id)
      api.setFrameText(p.slug, id, text).catch((e) => setStatus(`Shot notes not saved: ${e.message}`))
    }, 500))
  }
  /** How long a timeline shot lasts in the animatic. */
  const setDuration = (id: string, seconds: number) => {
    const p = projectRef.current
    if (!p || !(seconds > 0)) return
    const durations = { ...p.durations, [id]: Math.round(Math.min(60, Math.max(0.1, seconds)) * 100) / 100 }
    setProject({ ...p, durations })
    projectRef.current = { ...p, durations }
    api.setDuration(p.slug, id, durations[id]).catch((e) => setStatus(`Duration not saved: ${e.message}`))
  }
  /** A frame dragged onto the timeline. Each frame is on the timeline at most once, so a
   *  frame that is already there asks: duplicate it as a new frame, or move the existing shot here. */
  const addToTimeline = (frameId: string, at: number) => {
    const t = projectRef.current?.timeline ?? []
    if (t.includes(frameId)) return setDupAsk({ frameId, at })
    const next = [...t]
    next.splice(at, 0, frameId)
    setTimeline(next)
  }
  const resolveDup = async (choice: 'duplicate' | 'move') => {
    const ask = dupAsk, p = projectRef.current
    setDupAsk(null)
    if (!ask || !p) return
    const t = [...p.timeline]
    if (choice === 'move') {
      const i = t.indexOf(ask.frameId)
      t.splice(i, 1)
      t.splice(ask.at > i ? ask.at - 1 : ask.at, 0, ask.frameId)
      return setTimeline(t)
    }
    if (docRef.current?.id === ask.frameId) await flushSave() // copy what is on screen, not the last save
    const copy = await api.duplicateFrame(p.slug, ask.frameId)
    t.splice(ask.at, 0, copy.id)
    const fresh = await api.project(p.slug)
    setProject({ ...fresh, timeline: t })
    projectRef.current = { ...fresh, timeline: t }
    await api.setTimeline(p.slug, t)
    setNav({ where: 'timeline', index: ask.at })
    await openFrame(copy.id)
    setStatus(`Added "${copy.name}" to the timeline as its own frame`)
    loadDoc(p.slug, copy.id)
  }

  /** A copy of a frame, next on the timeline after it (the server stages it there). */
  const duplicateFrame = async (id: string, open = true) => { // (the copy opens: it is what is worked on next)
    const p = projectRef.current
    if (!p) return
    if (docRef.current?.id === id) await flushSave()
    const copy = await api.duplicateFrame(p.slug, id)
    const fresh = await api.project(p.slug)
    setProject(fresh)
    projectRef.current = fresh
    loadDoc(p.slug, copy.id)
    if (open) pickFrame(copy.id)
    setStatus(`Duplicated as "${copy.name}", next on the timeline${open ? ': the copy is open' : ''}`)
  }

  // --- Edit in Photoshop (photoshop.ts): the frame as a PSD, opened there; each save there comes back --------------------
  const [psdLinks, setPsdLinks] = useState<PsdLink[]>([])
  const editInPhotoshop = async (id: string) => {
    const p = projectRef.current
    if (!p) return
    setBusy('Writing the Photoshop file')
    try {
      await flushSave()
      const here = docRef.current?.kind === 'frames' && docRef.current.id === id ? docRef.current : null
      const d = here ?? await loadDoc(p.slug, id)
      const { psd, base } = toPsd(d)
      const noOpen = (window as { psdNoOpen?: boolean }).psdNoOpen === true // (tests: no Photoshop started)
      const r = await api.psdOpen(p.slug, id, await readFileAsDataUrl(new Blob([psd])), base, !noOpen)
      setPsdLinks(await api.psdStatus(p.slug))
      setStatus(`"${d.name}" is open in Photoshop as ${r.file}: each save there (Ctrl+S) comes back into the frame`)
    } catch (e) { setStatus(`Could not open it in Photoshop: ${(e as Error).message}`) } finally { setBusy('') }
  }
  const psdMenuItems = (id: string): MenuItem[] => psdLinks.some((l) => l.id === id) ? [
    { label: 'Open in Photoshop again', icon: <ExternalLink size={14} />, run: () => { const p = projectRef.current; if (p) api.psdReopen(p.slug, id).catch((e: Error) => setStatus(e.message)) } },
    { label: 'Unlink from Photoshop', icon: <Unlink size={14} />, run: async () => {
      const p = projectRef.current
      if (!p) return
      await api.psdUnlink(p.slug, id)
      setPsdLinks(await api.psdStatus(p.slug))
      setStatus('Unlinked: saves in Photoshop no longer come back (the PSD stays in the frame\'s folder)')
    } },
  ] : [{ label: 'Edit in Photoshop', icon: <ExternalLink size={14} />, run: () => editInPhotoshop(id) }]
  /** A linked PSD saved in Photoshop: its edits into the frame (the open one: one undo step), the link in step again. */
  const takePsd = useRef<(slug: string, link: PsdLink) => Promise<void>>(async () => {})
  takePsd.current = async (slug, link) => {
    const p = projectRef.current
    if (!p || p.slug !== slug || !link.url || link.mtime === undefined) return
    const buf = await (await fetch(link.url)).arrayBuffer()
    const here = docRef.current?.kind === 'frames' && docRef.current.id === link.id ? docRef.current : null
    if (here) await flushSave()
    const d = here ?? await loadDoc(slug, link.id)
    const snap = here ? { layers: d.layers.map(cloneLayer), activeId: d.activeId } : null
    const r = mergePsd(d, fromPsd(buf, d.width, d.height), link.base ?? {})
    await api.psdSynced(slug, link.id, link.mtime, r.base)
    if (!r.changed.length) return setStatus(`"${d.name}" was saved in Photoshop: nothing changed`)
    if (here && snap && docRef.current === here) {
      undoStack.current.push({ ...snap, label: 'Photoshop edits' })
      if (undoStack.current.length > HISTORY) undoStack.current.shift()
      redoStack.current.length = 0
      changed()
    } else {
      await saveOther(d, true)
      const fresh = await api.project(slug)
      projectRef.current = fresh
      setProject(fresh)
    }
    const n = (k: number, w: string) => (k ? [`${k} ${w}`] : [])
    setStatus(`From Photoshop into "${d.name}": ${[...n(r.updated, 'changed'), ...n(r.added, 'new'), ...n(r.hidden, 'deleted there (hidden here)'),
      ...n(r.both, 'changed on both sides (Photoshop\'s kept beside the app\'s)')].join(', ') || 'names, eyes or order'}`)
  }
  const psdBusy = useRef(false)
  useEffect(() => {
    const slug = project?.slug
    if (!slug) return
    let alive = true
    const tick = async () => {
      if (psdBusy.current) return
      const links = await api.psdStatus(slug).catch(() => null)
      if (!alive || !links) return
      setPsdLinks((old) => (JSON.stringify(old.map((l) => [l.id, l.file])) === JSON.stringify(links.map((l) => [l.id, l.file])) ? old : links))
      const due = links.filter((l) => l.changed)
      if (!due.length) return
      psdBusy.current = true
      try { for (const l of due) await takePsd.current(slug, l).catch((e: Error) => setStatus(`Could not take the Photoshop edits: ${e.message}`)) } finally { psdBusy.current = false }
    }
    const t = window.setInterval(tick, 2000)
    void tick()
    return () => { alive = false; window.clearInterval(t) }
  }, [project?.slug])

  // --- copy and paste a frame's camera view: the shot (where it stands, where it looks, its moves, lens and clipping)
  // onto another frame of the same world; its drawn layers follow as when the camera moves there --------------------------
  const [camCopy, setCamCopy] = useState<{ from: string; cam: Pick<Smart3D, 'rig' | 'moves' | 'lens' | 'cam' | 'clip'> } | null>(null)
  const copyCamera = () => {
    const d = docRef.current, sm = d && sceneOf(d)?.smart
    if (!d || sm?.kind !== '3d') return setStatus('This frame has no 3D camera to copy (drop a set or a character on it first)')
    setCamCopy({ from: d.name, cam: structuredClone({ rig: sm.rig, moves: sm.moves, lens: sm.lens, cam: sm.cam, clip: sm.clip }) })
    setStatus(`Copied the camera view of "${d.name}": open another frame and use Frame > Paste camera view`)
  }
  const pasteCamera = async () => {
    const d = docRef.current, sm = d && sceneOf(d)?.smart
    if (!d || !camCopy) return
    if (sm?.kind !== '3d') return setStatus('This frame has no 3D scene to take the camera (drop a set or a character on it first)')
    setStatus('Pasting the camera view…')
    try {
      const s = await shootSets(piecesOf(d), assetsRef.current, { ...sm, ...structuredClone(camCopy.cam) }, d.width, d.height)
      if (docRef.current !== d) return
      pushUndo('Paste camera view')
      applyShot(d, s)
      changed()
      setStatus(`The camera view of "${camCopy.from}" is now this frame's`)
    } catch (e) { setStatus(`Could not paste the camera view: ${(e as Error).message}`) }
  }
  const frameTopMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const d = docRef.current
    if (!d || d.kind !== 'frames') return
    const has3d = sceneOf(d)?.smart?.kind === '3d'
    setMenu({ x: r.left, y: r.bottom + 4, title: short(d.name, 30), items: [
      ...psdMenuItems(d.id),
      { label: 'Copy camera view', icon: <Camera size={14} />, disabled: !has3d, run: copyCamera },
      { label: camCopy ? `Paste camera view (from "${short(camCopy.from, 18)}")` : 'Paste camera view', icon: <ClipboardPaste size={14} />,
        disabled: !camCopy || !has3d, run: () => void pasteCamera() },
    ] })
  }

  const frameMenu = (e: React.MouseEvent, id: string) => {
    e.preventDefault()
    const f = projectRef.current?.frames.find((x) => x.id === id)
    const t = projectRef.current?.timeline ?? [], i = t.indexOf(id)
    setMenu({ x: e.clientX, y: e.clientY, title: f?.name, items: [
      { label: 'Duplicate frame', icon: <DuplicateIcon size={14} />, run: () => duplicateFrame(id) },
      ...psdMenuItems(id),
      ...tweenItems(id, i),
      { label: 'Archive (off the timeline)', icon: <Archive size={14} />, run: () => archiveFrame(id) },
      { label: 'Delete frame…', icon: <Trash2 size={14} />, danger: true, run: () => deleteFrame(id) },
    ] })
  }

  // --- onion skins: the timeline neighbours of the open frame, tinted, over it while drawing ------------------------------
  const [onion, setOnionState] = useState<OnionState>(() => {
    const def: OnionState = { prev: false, next: false, opacity: 0.35, before: 1, after: 1 }
    try { return { ...def, ...JSON.parse(localStorage.getItem(ONION) || '{}') } } catch { return def }
  })
  const setOnion = (o: Partial<typeof onion>) => setOnionState((was) => {
    const now = { ...was, ...o }
    try { localStorage.setItem(ONION, JSON.stringify(now)) } catch { /* not kept */ }
    return now
  })
  const tl = project?.timeline ?? []
  const at = doc ? tl.indexOf(doc.id) : -1
  // (the nearest the strongest: each further one fainter; the furthest drawn first)
  const onionWant = at < 0 ? [] : [
    ...(onion.prev ? tl.slice(Math.max(0, at - onion.before), at).reverse().map((id, k) => ({ id, color: ONION_PREV, alpha: 1 - k / onion.before })) : []),
    ...(onion.next ? tl.slice(at + 1, at + 1 + onion.after).map((id, k) => ({ id, color: ONION_NEXT, alpha: 1 - k / onion.after })) : []),
  ].sort((a, b) => a.alpha - b.alpha)
  const [skins, setSkins] = useState<{ skins: { canvas: HTMLCanvasElement; alpha: number }[]; opacity: number } | null>(null)
  const skinCache = useRef(new Map<string, HTMLCanvasElement>()) // (by frame, colour and save time)
  const onionKey = `${project?.slug}|${stage ? 1 : 0}|`
    + onionWant.map((w) => `${w.id}:${w.alpha.toFixed(3)}:${project?.frames.find((f) => f.id === w.id)?.updated ?? 0}`).join()
  useEffect(() => {
    const p = projectRef.current
    const want = onionWant
    if (!p || stage || !want.length) return setSkins(null)
    let gone = false
    Promise.all(want.map(async ({ id, color, alpha }) => {
      const upd = p.frames.find((f) => f.id === id)?.updated ?? 0
      const key = `${id}|${color}|${upd}`
      let c = skinCache.current.get(key)
      if (!c) {
        c = inkOnly(composite(await loadDoc(p.slug, id), { noScene: true }), color) // (the drawn layers only: the set is the open frame's)
        skinCache.current.set(key, c)
        if (skinCache.current.size > 40) skinCache.current.delete(skinCache.current.keys().next().value!)
      }
      return { canvas: c, alpha }
    })).then((cs) => { if (!gone) setSkins({ skins: cs, opacity: onion.opacity }) }).catch(() => {})
    return () => { gone = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onionKey])
  useEffect(() => setSkins((s) => s && { ...s, opacity: onion.opacity }), [onion.opacity])

  // --- Insert tween: a new frame between two timeline frames, to draw the in-between on -----------------------------------
  const tweenItems = (id: string, i: number): MenuItem[] => {
    const t = projectRef.current?.timeline ?? []
    return [
      { label: 'Insert tween before', icon: <ArrowLeftRight size={14} />, disabled: i <= 0, run: () => insertTween(t[i - 1], id) },
      { label: 'Insert tween after', icon: <ArrowLeftRight size={14} />, disabled: i < 0 || i >= t.length - 1, run: () => insertTween(id, t[i + 1]) },
    ]
  }
  /** A new frame between timeline frames a and b (a before b), opened, with both shown as onion skins. It starts as a
   *  copy of a: a's smart scene with the camera halfway to b's (the same 3D set), a's drawn layers kept but hidden (show
   *  the ones that do not move), and an empty "Tween" layer on top to draw on. */
  const insertTween = async (aId: string, bId: string) => {
    const p = projectRef.current
    if (!p) return
    setBusy('Making the tween')
    try {
      await flushSave()
      const [A, B] = await Promise.all([loadDoc(p.slug, aId), loadDoc(p.slug, bId)])
      const copy = await api.duplicateFrame(p.slug, aId)
      const d = await loadDoc(p.slug, copy.id)
      d.name = `${short(A.name.replace(/ (copy|tween)( \d+)?$/, ''), 30)} tween`
      // each set piece, character and prop that both frames have halfway between its two places (the same object in
      // both: objects.ts), and the camera halfway
      const sc = sceneOf(d), sa = sceneOf(A)?.smart, sb = sceneOf(B)?.smart
      let moved = false, objs = 0
      if (sc && sa?.kind === '3d' && sb?.kind === '3d') {
        const inB = new Map(B.layers.filter(isObject).map((l) => [objectOf(l), l]))
        for (const l of d.layers) {
          const o = isObject(l) ? inB.get(objectOf(l)) : undefined
          if (!o || !isObject(l) || o.smart.kind !== l.smart.kind) continue
          const a = l.smart, b = o.smart
          const pos = a.pos.map((v, k) => (v + b.pos[k]) / 2) as V3, yaw = midAngle(a.yaw ?? 0, b.yaw ?? 0)
          const tilt = tidyTilt([0, 1].map((k) => midAngle(a.tilt?.[k] ?? 0, b.tilt?.[k] ?? 0)) as [number, number])
          if (pos.every((v, k) => Math.abs(v - a.pos[k]) < 1e-4) && Math.abs(yaw - (a.yaw ?? 0)) < 1e-4 && JSON.stringify(tilt) === JSON.stringify(a.tilt)) continue
          l.smart = { ...a, pos, yaw, tilt } as typeof a
          objs++
        }
      }
      if (sc && sa?.kind === '3d' && sb?.kind === '3d' && (objs || !sameCamera(sa, sb))) {
        {
          const mid = sameCamera(sa, sb) ? sa : tweenShot(sa, sb)
          const r = await shootSets(piecesOf(d), assetsRef.current, mid, sc.canvas.width, sc.canvas.height)
          const now: Smart3D = r.smart
          const frame = { width: d.width, height: d.height }
          for (const l of d.layers) {
            if (l.scene || isAnchor(l) || l.smart?.kind === 'set') continue
            const b = bake(l, poseOf(sa), poseOf(now), frame, l.depth ?? DEFAULT_DEPTH, planeOf(d.layers, l, poseOf(sa)))
            if (b) Object.assign(l, { canvas: b.canvas, matrix: b.matrix, depth: Math.round(b.depth * 100) / 100, dirty: true, bounds: null })
          }
          Object.assign(sc, { canvas: r.canvas, zbuf: r.zbuf, smart: now, matrix: [...IDENTITY], dirty: true, bounds: null, note: r.name })
          redrawChars(d)
          moved = true
        }
      }
      const drawn = d.layers.filter((l) => !l.scene && !isGroup(l))
      drawn.forEach((l) => { l.visible = false; l.dirty = true })
      const depth = sc ? drawn[drawn.length - 1]?.depth ?? DEFAULT_DEPTH : undefined
      const draw: Layer = { ...newLayer('Tween', d.width, d.height), depth }
      d.layers.push(draw)
      d.activeId = draw.id
      // on the timeline between the two, and opened with both neighbours as onion skins
      const fresh = await api.project(p.slug)
      const t = fresh.timeline.filter((x) => x !== copy.id)
      t.splice(t.indexOf(bId), 0, copy.id)
      await api.setTimeline(p.slug, t)
      await api.renameFrame(p.slug, copy.id, d.name)
      const named = await api.project(p.slug)
      setProject({ ...named, timeline: t })
      projectRef.current = { ...named, timeline: t }
      setOnion({ prev: true, next: true })
      setNav({ where: 'timeline', index: t.indexOf(copy.id) })
      await openFrame(copy.id, p.slug)
      scheduleSave()
      setStatus(`"${short(d.name, 30)}" is between "${short(A.name, 20)}" and "${short(B.name, 20)}": draw on "Tween"; the onion skins show them`
        + `${moved ? `, ${objs ? `${objs} object${objs === 1 ? '' : 's'} ${sameCamera(sceneOf(A)!.smart as Smart3D, sceneOf(B)!.smart as Smart3D) ? '' : 'and the camera '}halfway` : 'the camera is halfway'}` : ''}`
        + '. Their drawn layers are kept, hidden')
    } catch (e) {
      setStatus(`Could not make the tween: ${(e as Error).message}`)
    } finally { setBusy('') }
  }

  // --- assets ------------------------------------------------------------------------------------------------------------
  /** Pictures (PNG, JPEG) become 2D assets; GLB, glTF (with its .bin and textures, picked together) and Blender
   *  files become 3D assets. A .blend is read by the Blender installed on this computer. */
  const importAssets = async (files: FileList | File[]) => {
    const p = projectRef.current
    if (!p) return
    const all = Array.from(files)
    const gltfs = all.filter((f) => /\.gltf$/i.test(f.name))
    const imgs = gltfs.length ? [] : all.filter((f) => /image\/(png|jpeg)/.test(f.type)) // (with a .gltf: its textures)
    const glbs = all.filter((f) => /\.glb$/i.test(f.name))
    const blends = all.filter((f) => /\.blend$/i.test(f.name))
    if (!imgs.length && !glbs.length && !gltfs.length && !blends.length)
      return setStatus('Assets can be PNG or JPEG pictures, or 3D files: GLB, glTF (with its .bin and textures) or .blend')
    let list = assets, n = 0, firstModel = ''
    const add3d = async (name: string, glb: ArrayBuffer) => {
      setStatus(`Opening the 3D file "${name}"…`)
      const r = await api.addModelAsset(p.slug, name, await bufferToBase64(glb), await modelTile(glb))
      list = r.assets
      firstModel ||= r.id
      n++
    }
    try {
      for (const f of imgs) { list = await api.addAsset(p.slug, f.name.replace(/\.\w+$/, ''), await readFileAsDataUrl(f)); n++ }
      for (const f of glbs) await add3d(f.name.replace(/\.\w+$/, ''), await f.arrayBuffer())
      if (gltfs.length) for (const g of await gltfToGlb(all)) await add3d(g.name, g.glb)
      for (const f of blends) {
        setBusy(`Reading "${f.name}" with Blender (it runs in the background; big files take a while)`)
        try {
          const r = await api.blendToGlb(await bufferToBase64(await f.arrayBuffer()))
          await add3d(f.name.replace(/\.\w+$/, ''), base64ToBuffer(r.glb))
        } finally { setBusy('') }
      }
      setStatus(`Added ${n} asset${n === 1 ? '' : 's'}`)
    } catch (e) { setStatus(`Could not add every file: ${(e as Error).message}`) }
    setAssets(list)
    assetsRef.current = list
    const a = firstModel ? list.find((x) => x.id === firstModel) : null
    if (a) setScaleDlg({ asset: a, docs: [], first: true }) // (a new set is sized against a person first)
  }
  /** An asset's visible layers, flattened at full size (transparent where it has nothing). */
  const assetImage = async (id: string, background?: string) => {
    const p = projectRef.current!
    if (docRef.current?.kind === 'assets' && docRef.current.id === id) await flushSave()
    return composite(await loadDoc(p.slug, id, 'assets'), { background })
  }
  /** An asset placed in the open frame as a new layer, centred at `at` and scaled down to fit. */
  /** The asset as a new layer of the open frame: centred at `at` (frame pixels) or in the middle, above `ref`
   *  (null: at the bottom) or else above the active layer. */
  const addAssetLayer = async (id: string, at?: Pt, ref?: Layer | null) => {
    const d = docRef.current
    const a = assetsRef.current.find((x) => x.id === id)
    if (!d || !a) return
    if (d.kind === 'assets') return setStatus('An asset is open: open a frame to add the asset to it as a layer')
    if (a.character) return addCharLayer(a, at)
    if (a.model) return addSet(a) // a 3D asset: a set piece in the frame's world
    const canvas = await assetImage(id)
    if (docRef.current !== d) return // another frame opened meanwhile
    const s = Math.min(1, (0.9 * d.width) / canvas.width, (0.9 * d.height) / canvas.height)
    const c = at ?? { x: d.width / 2, y: d.height / 2 }
    pushUndo('Add asset')
    const l: Layer = { id: uid(), name: a.name, visible: true, opacity: 1, matrix: [s, 0, 0, s, c.x - (s * canvas.width) / 2, c.y - (s * canvas.height) / 2],
      canvas, dirty: true, note: `asset: ${a.name}` }
    if (ref === null && !sceneOf(d)) { d.layers.unshift(l); d.activeId = l.id } // under everything
    else if (ref === null) insertAbove(l, sceneOf(d))
    else insertAbove(l, ref ?? d.layers.find((x) => x.id === d.activeId) ?? null)
    changed(l)
    setTool('move')
    setStatus(`Added "${a.name}" as a layer${s < 1 ? ` (scaled to ${Math.round(s * 100)}%)` : ''}`)
  }
  /** An asset dropped on a frame's clip on the timeline: that frame opens, the asset on top. */
  const addAssetToFrame = async (frameId: string, assetId: string) => {
    pickFrame(frameId)
    await openFrame(frameId)
    if (docRef.current?.id !== frameId) return
    const d = docRef.current
    addAssetLayer(assetId, undefined, d.layers[d.layers.length - 1]) // on top
  }
  /** A new frame with the asset as its background, at the asset's size; it is listed after the frame that was
   *  last open, and opens. */
  const frameFromAsset = async (id: string) => {
    const p = projectRef.current
    const a = assetsRef.current.find((x) => x.id === id)
    if (!p || !a) return
    try {
      const img = (await assetImage(id)).toDataURL('image/png')
      const after = docRef.current?.kind === 'frames' ? docRef.current.id : undefined
      const f = await api.addFrame(p.slug, { name: a.name, image: img, after })
      const fresh = await api.project(p.slug)
      setProject(fresh)
      projectRef.current = fresh
      pickFrame(f.id)
      setStatus(`New frame "${a.name}" with the asset as its background`)
    } catch (e) {
      setStatus(`Could not make a frame from "${a.name}": ${(e as Error).message}`)
    }
  }
  const assetMenu = (e: React.MouseEvent, a: Asset) => {
    e.preventDefault()
    const p = projectRef.current
    if (!p) return
    const open = docRef.current
    if (a.character) return setMenu({ x: e.clientX, y: e.clientY, title: a.name, items: [
      { label: 'Edit character…', icon: <UserPlus size={14} />, run: () => editCharacter(a) },
      { label: open?.kind === 'frames' ? `Add to “${short(open.name, 18)}”` : 'Add to a frame (open a frame first)', icon: <Plus size={14} />,
        run: () => addAssetLayer(a.id), disabled: open?.kind !== 'frames' },
      { label: 'Delete character…', icon: <Trash2 size={14} />, danger: true, run: () => setDelAsk(a) },
    ] })
    setMenu({ x: e.clientX, y: e.clientY, title: a.name, items: [
      ...(a.model ? [{ label: open?.kind === 'frames' ? `Add to “${short(open.name, 18)}”` : 'Add to a frame (open a frame first)', icon: <Plus size={14} />,
        run: () => { addSet(a) }, disabled: open?.kind !== 'frames' },
      { label: 'New frame with this set', icon: <FilePlus2 size={14} />, run: () => { newFrameWithSet(a) } }]
        : [{ label: 'Open to place it…', icon: <ImageIcon size={14} />, run: () => openWindow({ asset: a }) }]),
      ...(a.model ? [] : [{ label: open?.kind === 'frames' ? `Add to “${short(open.name, 18)}” as it is` : 'Add to a frame as it is (open a frame first)',
        icon: <Plus size={14} />, run: () => addAssetLayer(a.id), disabled: open?.kind !== 'frames' },
      { label: 'New frame from this asset', icon: <FilePlus2 size={14} />, run: () => frameFromAsset(a.id) }]),
      ...(a.model && a.role !== 'grid' ? [{ label: `Scale…${a.scale && a.scale !== 1 ? ` (${+(a.scale * 100).toPrecision(4)}%)` : ''}`, icon: <Ruler size={14} />,
        run: () => openScale(a).catch((e) => setStatus(`Could not open the scale: ${(e as Error).message}`)) }] : []),
      { label: 'Rename…', run: async () => { const n = window.prompt('Asset name', a.name); if (n?.trim()) setAssets(await api.renameAsset(p.slug, a.id, n.trim())) } },
      { label: 'Delete asset…', icon: <Trash2 size={14} />, danger: true, run: () => setDelAsk(a) },
    ] })
  }
  /** The frames whose smart scene is this 3D asset. */
  const framesUsing = async (a: Asset) => {
    const p = projectRef.current
    if (!p) return []
    await flushSave()
    const docs = await Promise.all((projectRef.current?.frames ?? []).map((f) => loadDoc(p.slug, f.id).catch(() => null)))
    return docs.filter((d): d is FrameDoc => !!d && d.layers.some((l) => l.smart?.kind === 'set' && l.smart.asset === a.id))
  }
  const openScale = async (a: Asset) => setScaleDlg({ asset: a, docs: await framesUsing(a) })
  const saveScale = async (a: Asset, k: number, docs: FrameDoc[]) => {
    const p = projectRef.current
    if (!p) return
    const list = await api.setModelScale(p.slug, a.id, k)
    assetsRef.current = list
    setAssets(list)
    if (stage?.kind === 'asset' && stage.assetId === a.id) setStage(null) // (the 3D view opens again at the new size)
    for (const d of docs) {
      if (docRef.current === d) pushUndo(`Scale ${a.name}`)
      await restage(d)
      if (docRef.current === d) changed()
      else await saveOther(d, true)
    }
    const pr = projectRef.current
    if (pr && docs.length) setProject(await api.project(pr.slug))
    setStatus(`"${a.name}" is now ${+(k * 100).toPrecision(4)}% of its file's size${docs.length ? `, in ${docs.length} frame${docs.length > 1 ? 's' : ''}` : ''}`)
  }
  const deleteAsset = async (a: Asset) => {
    const p = projectRef.current
    setDelAsk(null)
    if (!p) return
    try {
      if (docRef.current?.id === a.id) { window.clearTimeout(saveTimer.current); saveTimer.current = undefined; docRef.current = null; bump() }
      cache.current.delete(docKey(p.slug, a.id, 'assets'))
      histories.current.delete(a.id)
      if (nav?.where === 'assets' && nav.id === a.id) setNav(null)
      if (win?.asset.id === a.id) closeWin()
      setAssets(await api.deleteAsset(p.slug, a.id))
      setStatus(`Deleted "${a.name}" (moved to the project's .trash folder)`)
    } catch (e) {
      setStatus(`Could not delete "${a.name}": ${(e as Error).message}`)
    }
  }


  // --- characters and the project's floor ------------------------------------------------------------------------------
  /** The project's default floor (a plain floor, drawn with the grid): made the first time it is needed. */
  const gridJob = useRef<Promise<Asset> | null>(null)
  const ensureGrid = (): Promise<Asset> => {
    const have = assetsRef.current.find((a) => a.role === 'grid' && a.model)
    if (have) return Promise.resolve(have)
    if (!gridJob.current) gridJob.current = (async () => {
      const p = projectRef.current!
      const glb = await gridGlb()
      const r = await api.addModelAsset(p.slug, 'Grid floor', await bufferToBase64(glb), await modelTile(glb), 'grid')
      assetsRef.current = r.assets
      setAssets(r.assets)
      return r.assets.find((a) => a.id === r.id)!
    })().finally(() => { gridJob.current = null })
    return gridJob.current
  }
  /** The frame's camera and floor (the floor worked out once for a scene made before it was kept); null without a 3D scene. */
  const sceneCam = async (d: FrameDoc) => {
    const sc = sceneOf(d)
    if (sc?.smart?.kind !== '3d') return null
    const sm = sc.smart
    return { pose: poseOf(sm), ground: sm.ground ?? 0 }
  }
  /** Where a stand-in can stand and be seen: stepped toward the camera until it is in front of the wall (or thing)
   *  behind its feet, which would otherwise cover it whole. */
  const inFront = (d: FrameDoc, pose: ReturnType<typeof poseOf>, sm: SmartChar | SmartProp): V3 => {
    let pos = sm.pos
    for (let n = 0; n < 8; n++) {
      const at = { ...sm, pos } as SmartChar | SmartProp
      const depth = charDepth(at, pose, d), f = feetAt(at, pose, d)
      const z = sceneDepthAt(d, { x: f.x, y: f.y - 4 })
      if (z === null || z >= depth) return pos
      const k = Math.max(0.2, (z * 0.85) / depth), cx = pose.position.x, cz = pose.position.z
      pos = [cx + (pos[0] - cx) * k, pos[1], cz + (pos[2] - cz) * k]
    }
    return pos
  }
  /** Where a stand-in goes when it is not dropped at a point: on the floor about where people stand, its feet kept in
   *  the frame (a camera up high or tilted down sees the floor nearby only below the frame). */
  const placeAhead = (d: FrameDoc, c: { pose: ReturnType<typeof poseOf>; ground: number }): V3 => {
    const ahead = floorAhead(c.pose, c.ground, defaultDepth(sceneOf(d)!))
    const f = feetAt({ pos: ahead }, c.pose, d)
    if (f.z > 0 && f.y < d.height * 0.88 && f.x > 0 && f.x < d.width) return ahead
    return floorAt(c.pose, d, d.width / 2, d.height * 0.82, c.ground) ?? ahead
  }
  const kidsOf = (d: FrameDoc, c: Layer) => d.layers.filter((k) => k.parent === c.id)
  /** Which way a character or a prop faces (radians): its yaw, else toward the camera. */
  const yawOf = (sm: { pos: V3; yaw?: number }, pose: ReturnType<typeof poseOf>) => sm.yaw ?? Math.atan2(pose.position.x - sm.pos[0], pose.position.z - sm.pos[2])
  /** The character or prop a layer is (or is drawn inside). */
  const anchorOf = (d: FrameDoc, l: Layer) => (isGroup(l) ? l : l.parent ? d.layers.find((x) => x.id === l.parent && isGroup(x)) ?? null : null)
  /** Each character's layers right above it, in their order; a layer whose character is gone is on its own again. */
  const groupKids = (d: FrameDoc) => {
    const chars = new Set(d.layers.filter(isGroup).map((l) => l.id))
    for (const l of d.layers) if (l.parent && !chars.has(l.parent)) delete l.parent
    const out: Layer[] = []
    for (const l of d.layers) {
      if (l.parent) continue
      out.push(l)
      if (isGroup(l)) out.push(...kidsOf(d, l))
    }
    d.layers = out
    keepTones(d)
  }
  /** Each tone fill right under the layer it was made from (in its character, at its depth); one whose layer is gone is
   *  a layer of its own. */
  const keepTones = (d: FrameDoc) => {
    const tones = d.layers.filter((l) => l.of)
    if (!tones.length) return
    const rest = d.layers.filter((l) => !l.of)
    for (const t of tones) {
      const src = rest.find((l) => l.id === t.of)
      if (!src) { delete t.of; rest.splice(Math.min(rest.length, d.layers.indexOf(t)), 0, t); continue }
      if (src.parent) t.parent = src.parent
      else delete t.parent
      if (src.depth !== undefined) t.depth = src.depth
      rest.splice(rest.indexOf(src), 0, t)
    }
    d.layers = rest
  }
  /** A character (a prop) drawn again from where it stands, as the frame's camera sees it; its layers keep its distance. */
  const redrawChar = (d: FrameDoc, l: Layer) => {
    const sm = sceneOf(d)?.smart
    if ((l.smart?.kind !== 'char' && l.smart?.kind !== 'prop') || sm?.kind !== '3d') return false
    const r = renderAnchor(l.smart, poseOf(sm), d)
    Object.assign(l, { canvas: r.canvas, depth: r.depth, matrix: [...IDENTITY], dirty: true, bounds: null })
    for (const k of kidsOf(d, l)) k.depth = r.depth
    return true
  }
  const redrawChars = (d: FrameDoc) => { for (const l of d.layers) if (isAnchor(l)) redrawChar(d, l) }
  /** A new (empty) drawing layer inside character `c`, above its other layers; it becomes the active layer. */
  const newDrawing = (d: FrameDoc, c: Layer, name = `${c.name} lines`) => {
    const t: Layer = { ...newLayer(name, d.width, d.height), parent: c.id, depth: c.depth, note: 'lines' }
    const kids = kidsOf(d, c)
    d.layers.splice(d.layers.indexOf(kids.length ? kids[kids.length - 1] : c) + 1, 0, t)
    d.activeId = t.id
    changed(t)
    return t
  }
  /** Painting on a character: into its top drawing layer (made the first time). */
  const drawOn = (c: Layer): Layer | null => {
    const d = docRef.current
    if (!d) return null
    const lines = kidsOf(d, c).filter((k) => k.note !== 'tone fill')
    const t = lines[lines.length - 1]
    if (t) { d.activeId = t.id; bump(); return t }
    pushUndo('New drawing layer')
    const n = newDrawing(d, c)
    setStatus(`Drawing on "${n.name}", inside ${c.name}`)
    return n
  }
  /** A character dropped on the open frame: standing on the scene's floor where it was dropped (straight ahead when
   *  that is above the horizon). A frame with no 3D scene gets the project's floor first. */
  const addCharLayer = async (a: Asset, at?: Pt) => {
    const d = docRef.current
    if (!d || d.kind !== 'frames' || !a.character) return
    try {
      if (!(await ensureStage(d))) return
      const c = await sceneCam(d)
      if (!c || docRef.current !== d) return
      const pos = (at && floorAt(c.pose, d, at.x, at.y, c.ground)) || placeAhead(d, c)
      const smart: SmartChar = { kind: 'char', asset: a.id, spec: a.character, stance: 'stand', pos }
      smart.pos = inFront(d, c.pose, smart)
      const r = renderAnchor(smart, c.pose, d)
      pushUndo('Add character')
      const l: Layer = { id: uid(), name: a.name, visible: true, opacity: 1, matrix: [...IDENTITY], canvas: r.canvas, dirty: true, note: 'character', smart, depth: r.depth }
      d.layers.push(l)
      d.activeId = l.id
      setStage(null)
      changed(l)
      setStatus(`${a.name} stands ${fmtDist(r.depth)} from the camera. Move or turn them with the gizmo; draw on them to sketch them`)
    } catch (e) { setStatus(`Could not add ${a.name}: ${(e as Error).message}`) }
  }
  /** A prop: a see-through box on the floor (straight ahead), to draw a thing on where it stands in the set. */
  const addProp = async () => {
    const d = docRef.current
    if (!d || d.kind !== 'frames') return setStatus('Open a frame to add a prop to it')
    try {
      if (!(await ensureStage(d))) return
      const c = await sceneCam(d)
      if (!c || docRef.current !== d) return
      const e = units() === 'ft' ? 0.9144 : 1 // (3 feet, or a metre, each way)
      const smart: SmartProp = { kind: 'prop', asset: '', size: [e, e, e], pos: floorAt(c.pose, d, d.width * 0.68, d.height * 0.8, c.ground) ?? placeAhead(d, c) } // (right of centre: off the characters)
      smart.pos = inFront(d, c.pose, smart)
      const r = renderAnchor(smart, c.pose, d)
      pushUndo('Add prop')
      const n = d.layers.filter((x) => x.smart?.kind === 'prop').length + 1
      const l: Layer = { id: uid(), name: `Prop ${n}`, visible: true, opacity: 1, matrix: [...IDENTITY], canvas: r.canvas, dirty: true, note: 'prop', smart, depth: r.depth }
      d.layers.push(l)
      d.activeId = l.id
      setStage(null)
      changed(l)
      setStatus(`${l.name} is ${fmtDist(r.depth)} from the camera. Move or turn it with the gizmo; set its size under Layers; draw on it`)
    } catch (e) { setStatus(`Could not add a prop: ${(e as Error).message}`) }
  }
  const setPropSize = (l: Layer, i: number, m: number) => {
    const d = docRef.current
    if (!d || l.smart?.kind !== 'prop' || l.smart.size[i] === m) return
    pushUndo('Prop size')
    const size = [...l.smart.size] as V3
    size[i] = Math.max(0.05, Math.min(100, m))
    l.smart = { ...l.smart, size }
    redrawChar(d, l)
    changed(l)
  }
  /** A character (a prop) dragged in the frame: it walks to the floor under its feet' new place (its size follows);
   *  up in the air (a bird), it keeps its height; `lift` (Alt held): it goes straight up or down, snapping to the
   *  floor near it. The layers inside it go along (moved and scaled as it is). */
  const moveChar = (l: Layer, lift = false) => {
    const d = docRef.current
    const sm = d && sceneOf(d)?.smart
    if (!d || (l.smart?.kind !== 'char' && l.smart?.kind !== 'prop') || sm?.kind !== '3d') return changed(l, false)
    const pose = poseOf(sm), ground = sm.ground ?? 0, was = l.smart.pos
    const F0 = feetAt(l.smart, pose, d), F1 = apply(l.matrix, F0)
    const up = was[1] - ground > SNAP_FLOOR
    let pos: V3 | null
    if (lift) { const h = liftAt(pose, d, F1.x, F1.y, was); pos = h === null ? null : [was[0], snapFloor(h, ground), was[2]] }
    else pos = up ? levelAt(pose, d, F1.x, F1.y, was[1]) : floorAt(pose, d, F1.x, F1.y, ground)
    if (!pos) {
      l.matrix = [...IDENTITY]
      changed(l, false)
      return setStatus(lift ? `${l.name} can't go up or down along that line from here: it stays where it was`
        : up ? `Not at ${l.name}'s height there: it stays where it was` : `No floor there (it is above the horizon): ${l.name} stays where it was`)
    }
    const z0 = l.depth ?? 1
    l.smart = { ...l.smart, pos: lift ? pos : inFront(d, pose, { ...l.smart, pos }) }
    redrawChar(d, l)
    const F2 = feetAt(l.smart, pose, d), k = z0 / (l.depth ?? z0)
    const T = mul(translate(F2.x, F2.y), mul([k, 0, 0, k, 0, 0], translate(-F0.x, -F0.y)))
    for (const c of kidsOf(d, l)) { c.matrix = mul(T, c.matrix); c.bounds = null }
    changed(l)
    setStatus(`${l.name} is now ${fmtDist(l.depth ?? 0)} from the camera, ${heightNote(l.smart.pos[1] - ground)}`)
  }
  /** A character (a prop) moved or turned in 3D (the camera tool's gizmo): its layers go along, as when dragged. */
  const placeAnchor = (l: Layer, pos: V3, yaw: number, tilt?: [number, number], undo = `Move ${l.name}`, snap = true) => {
    const d = docRef.current
    const sm = d && sceneOf(d)?.smart
    if (!d || (l.smart?.kind !== 'char' && l.smart?.kind !== 'prop') || sm?.kind !== '3d') return
    pushUndo(undo)
    const pose = poseOf(sm), ground = sm.ground ?? 0
    const F0 = feetAt(l.smart, pose, d), z0 = l.depth ?? 1, was = l.smart.pos, turn = yaw - yawOf(l.smart, pose)
    l.smart = { ...l.smart, pos: [pos[0], snap ? snapFloor(pos[1], ground) : pos[1], pos[2]], yaw, tilt: tidyTilt(tilt) }
    redrawChar(d, l)
    const F2 = feetAt(l.smart, pose, d), k = z0 / (l.depth ?? z0)
    if (F0.z > 0 && F2.z > 0) {
      const T = mul(translate(F2.x, F2.y), mul([k, 0, 0, k, 0, 0], translate(-F0.x, -F0.y)))
      for (const c of kidsOf(d, l)) { c.matrix = mul(T, c.matrix); c.bounds = null }
    }
    changed(l)
    bump() // (the panel's height)
    setStatus(`${l.name} is now ${fmtDist(l.depth ?? 0)} from the camera, ${heightNote(l.smart.pos[1] - ground)}`)
  }
  /** A set piece, character or prop placed from its inspector (numbers typed): as the gizmo does, but no floor snap. */
  const inspectPlace = (l: Layer, pos: V3, yaw: number, tilt: [number, number]) => {
    if (l.smart?.kind === 'set') void placeSet(l, pos, yaw, tilt)
    else placeAnchor(l, pos, yaw, tilt, `Move ${l.name}`, false)
  }
  const setStance = (l: Layer, stance: Stance) => {
    const d = docRef.current
    if (!d || l.smart?.kind !== 'char' || (stanceOf(l.smart.stance) === stance && !l.smart.tilt)) return
    pushUndo('Stance')
    l.smart = { ...l.smart, stance, tilt: undefined } // (a pose stands upright again: only its turn about the upright stays)
    redrawChar(d, l)
    changed(l)
  }
  /** A set piece layer for a 3D asset: its floor at pos, turned by yaw. */
  const setLayer = (a: Asset, d: FrameDoc, pos: V3 = [0, 0, 0], yaw = 0, edits: SmartSet['edits'] = {}, lights: SmartSet['lights'] = {}): Layer =>
    ({ id: uid(), name: a.name, visible: true, opacity: 1, matrix: [...IDENTITY], canvas: newCanvas(d.width, d.height), dirty: true, note: 'set',
      smart: { kind: 'set', asset: a.id, pos, yaw, edits, lights } })
  /** A frame with no 3D world yet gets the project's floor (a set piece) and a level camera on it. */
  const ensureStage = async (d: FrameDoc, undo = true) => {
    if (sceneOf(d)?.smart?.kind === '3d') return true
    setStatus('Laying the floor…')
    const g = await ensureGrid()
    if (docRef.current !== d) return false
    const assets = assetsRef.current.some((a) => a.id === g.id) ? assetsRef.current : [...assetsRef.current, g]
    const floor = setLayer(g, d)
    const s = await shootSets([{ key: floor.id, smart: floor.smart as SmartSet, visible: true }], assets, 'grid', d.width, d.height)
    if (docRef.current !== d || sceneOf(d)) return docRef.current === d
    if (undo) pushUndo('Floor')
    while (d.layers.length && plainWhite(d.layers[0])) d.layers.shift()
    d.layers.unshift(floor)
    applyShot(d, s)
    return true
  }
  /** A new picture of the frame's world: drawn layers redrawn when the camera moved, stand-ins drawn again. */
  const applyShot = (d: FrameDoc, s: Shot) => {
    const was = sceneOf(d)?.smart
    if (was?.kind === '3d' && !sameCamera(was, s.smart)) {
      const frame = { width: d.width, height: d.height }
      for (const l of d.layers) {
        if (l.scene || isAnchor(l) || l.smart?.kind === 'set') continue
        const b = bake(l, poseOf(was), poseOf(s.smart), frame, l.depth ?? DEFAULT_DEPTH, planeOf(d.layers, l, poseOf(was)))
        if (b) Object.assign(l, { canvas: b.canvas, matrix: b.matrix, depth: Math.round(b.depth * 100) / 100 })
        else Object.assign(l, { canvas: newCanvas(d.width, d.height), matrix: [...IDENTITY] })
        l.dirty = true
        l.bounds = null
      }
    }
    putScene(d, s, null)
    // each set piece's layers start at its middle's distance (the scene's middle when it is not in front)
    for (const l of d.layers) if (l.smart?.kind === 'set') l.depth = s.depths?.[l.id] ?? medianZ(s.zbuf)
  }
  /** The frame's sets photographed again (a piece added, moved, hidden, rescaled), through its camera (or 'home': a
   *  three-quarter view of them all). */
  const restage = async (d: FrameDoc, how: 'keep' | 'home' = 'keep') => {
    const cam = sceneOf(d)?.smart
    const s = await shootSets(piecesOf(d), assetsRef.current, how === 'keep' && cam?.kind === '3d' ? cam : 'home', d.width, d.height)
    if (!sceneOf(d)) return null
    applyShot(d, s)
    return s
  }
  /** A 3D asset dropped on the open frame: a set piece in its world. On the plain floor it takes the floor's place and
   *  the camera frames it; next to other sets it stands where the frame looks (move it in its panel). */
  const addSet = async (a: Asset) => {
    const d = docRef.current
    if (!d || d.kind !== 'frames' || !a.model) return
    try {
      if (!(await ensureStage(d))) return
      const c = await sceneCam(d)
      if (!c || docRef.current !== d) return
      const sets = d.layers.filter((l) => l.smart?.kind === 'set')
      const gridOnly = sets.every((l) => assetsRef.current.find((x) => x.id === (l.smart as SmartSet).asset)?.role === 'grid')
      pushUndo(`Add ${a.name}`)
      if (gridOnly) d.layers = d.layers.filter((l) => !sets.includes(l))
      const at = gridOnly ? null : floorAt(c.pose, d, d.width / 2, d.height * 0.75, c.ground)
      const l = setLayer(a, d, at ? [at[0], 0, at[2]] : [0, 0, 0])
      const last = d.layers.reduce((n, x, i) => (x.scene || x.smart?.kind === 'set' || (x.parent && d.layers.find((y) => y.id === x.parent)?.smart?.kind === 'set') ? i : n), 0)
      d.layers.splice(last + 1, 0, l) // (above the other sets and their layers)
      groupKids(d)
      d.activeId = l.id
      setStatus(`Placing "${a.name}"…`)
      const s = await restage(d, gridOnly ? 'home' : 'keep')
      if (!s || docRef.current !== d) return
      changed(l)
      setStatus(gridOnly ? `"${a.name}" is the frame's set; the camera frames it (the camera tool moves it)`
        : `"${a.name}" stands where the frame looks: place it in its panel under Layers`)
    } catch (e) { setStatus(`Could not add "${a.name}": ${(e as Error).message}`) }
  }
  /** A set piece moved or turned (its panel): the layers drawn inside it go along (moved and scaled as its base is). */
  const placeSet = async (l: Layer, pos: V3, yaw: number, tilt?: [number, number]) => {
    const d = docRef.current
    if (!d || l.smart?.kind !== 'set') return
    pushUndo(`Move ${l.name}`)
    await setPlace(d, l, pos, yaw, tilt)
    try {
      await restage(d)
    } catch (e) { setStatus(`Could not redraw the sets: ${(e as Error).message}`) }
    changed(l)
    if (isObject(l)) logMove(d, { kind: 'set', name: l.name, set: l.name, objects: [objectOf(l)], pos, yaw, tilt })
  }
  /** A set piece to a new place in a frame (any frame), the drawings inside it along. */
  const setPlace = async (d: FrameDoc, l: Layer, pos: V3, yaw: number, tilt?: [number, number]) => {
    if (l.smart?.kind !== 'set') return
    const c = await sceneCam(d)
    if (l.smart?.kind !== 'set') return
    const old = l.smart.pos
    l.smart = { ...l.smart, pos, yaw, tilt: tidyTilt(tilt) }
    if (c) {
      const F0 = feetAt({ pos: old }, c.pose, d), F2 = feetAt({ pos }, c.pose, d)
      if (F0.z > 0 && F2.z > 0) {
        const k = F0.z / F2.z
        const T = mul(translate(F2.x, F2.y), mul([k, 0, 0, k, 0, 0], translate(-F0.x, -F0.y)))
        for (const x of kidsOf(d, l)) {
          x.matrix = mul(T, x.matrix)
          x.bounds = null
          if (x.depth !== undefined) x.depth = Math.round((x.depth / k) * 100) / 100
        }
      }
    }
  }
  /** Objects of set pieces moved or turned in 3D Scout (one drag: all the selected ones): in this frame only (their
   *  `moved`), one undo; the bar under the view offers it in the other frames. */
  const movePart = async (list: (PartMove & { name: string })[]) => {
    const d = docRef.current
    if (!d) return
    const ms = list.flatMap((m) => { const l = d.layers.find((x) => x.id === m.key); return l?.smart?.kind === 'set' ? [{ ...m, l }] : [] })
    if (!ms.length) return
    const name = ms.length === 1 ? ms[0].name : `${ms.length} objects`
    pushUndo(`Move ${name}`)
    for (const m of ms) if (m.l.smart?.kind === 'set') m.l.smart = { ...m.l.smart, moved: { ...m.l.smart.moved, [m.path]: { pos: m.pos, quat: m.quat } } }
    try { await restage(d) } catch (err) { setStatus(`Could not redraw the sets: ${(err as Error).message}`) }
    for (const l of new Set(ms.map((m) => m.l))) changed(l)
    const items = ms.filter((m) => isObject(m.l)).map((m) => ({ object: objectOf(m.l), path: m.path, pos: m.pos, quat: m.quat }))
    const sets = [...new Set(ms.map((m) => m.l.name))]
    logMove(d, { kind: 'part', name, set: sets.length === 1 ? sets[0] : 'these sets', objects: [...new Set(items.map((q) => q.object))], parts: items })
    setStatus(`Moved ${name} in this frame`)
  }
  /** One object of a set picked in the view (or none): the whole piece is let go. add (Shift-click): it joins the
   *  selected objects, or leaves them if it was one. */
  const pickPart = (p: Part | null, add = false) => {
    const same = (q: Part) => !!p && q.key === p.key && q.path === p.path
    if (add && p) setParts((ps) => (ps.some(same) ? ps.filter((q) => !same(q)) : [...ps, p]))
    else setParts(p ? [p] : [])
    const d = docRef.current, a = d?.layers.find((l) => l.id === d.activeId)
    if (p && d && a && isGroup(a)) { d.activeId = sceneOf(d)?.id ?? d.activeId; bump() }
  }
  /** A move for the bar under the view: how many other frames have the object, found as it shows. */
  const logMove = (d: FrameDoc, m: Omit<MoveEntry, 'id' | 'at' | 'frame' | 'frameName' | 'others' | 'shared'>) => {
    const p = projectRef.current
    if (!p || !m.objects.length) return
    const id = uid()
    // (the same objects moved again in the same frame: the newer move takes the older one's place)
    const what = (x: typeof m) => x.kind + ':' + (x.parts ? x.parts.map((q) => q.object + '/' + q.path).sort().join('|') : x.objects.join('|'))
    setMoveLog((log) => [{ ...m, id, at: Date.now(), frame: d.id, frameName: d.name, others: null },
      ...log.filter((x) => !(x.frame === d.id && what(x) === what(m)))].slice(0, 12))
    api.objects(p.slug).then((all) => {
      setObjects(all)
      const n = new Set(all.filter((x) => m.objects.includes(x.id)).flatMap((x) => x.frames.map((f) => f.frame)).filter((f) => f !== d.id)).size
      setMoveLog((log) => log.map((x) => (x.id === id ? { ...x, others: n } : x)))
    }).catch(() => {})
  }
  /** A move carried over to every other frame that has its object (each frame's Undo takes it back there). */
  const shareMove = async (e: MoveEntry) => {
    const p = projectRef.current
    if (!p || sharing) return
    setSharing(e.id)
    try {
      await flushSave()
      await shareJob.current
      const all = await api.objects(p.slug)
      const ids = new Set(all.filter((x) => e.objects.includes(x.id)).flatMap((x) => x.frames.map((f) => f.frame)).filter((f) => f !== e.frame))
      let n = 0
      for (const fid of ids) {
        const d = await loadDoc(p.slug, fid), here = docRef.current === d
        const ls = d.layers.filter((l) => l.smart?.kind === 'set' && e.objects.includes(objectOf(l)))
        if (!ls.length) continue
        if (here) pushUndo(`Move ${e.name}`)
        for (const l of ls) {
          if (l.smart?.kind !== 'set') continue
          const mine = (e.parts ?? []).filter((q) => q.object === objectOf(l))
          if (e.kind === 'part' && mine.length) l.smart = { ...l.smart, moved: { ...l.smart.moved, ...Object.fromEntries(mine.map((q) => [q.path, { pos: q.pos, quat: q.quat }])) } }
          else if (e.kind === 'set' && e.pos) await setPlace(d, l, e.pos, e.yaw ?? 0, e.tilt)
        }
        await restage(d).catch(() => null)
        if (here) changed()
        else await saveOther(d, true)
        n++
      }
      setMoveLog((log) => log.map((x) => (x.id === e.id ? { ...x, shared: n } : x)))
      setProject(await api.project(p.slug))
      setStatus(n ? `Moved ${e.name} in ${n} other frame${n === 1 ? '' : 's'} too (Undo in a frame takes it back there)` : `No other frame has ${e.set}`)
    } catch (err) { setStatus(`Could not move ${e.name} in the other frames: ${(err as Error).message}`) } finally { setSharing(null) }
  }

  /** A set piece's object hidden or shown again in this frame (its edits), the frame's picture shot again. */
  const hideInSet = async (key: string | null, path: string | null, hidden: boolean) => {
    const d = docRef.current
    if (!d) return
    const sets = d.layers.filter((l) => l.smart?.kind === 'set' && (key === null || l.id === key))
    if (!sets.length) return
    pushUndo(hidden ? 'Hide object' : key === null ? 'Show all objects' : 'Show object')
    for (const l of sets) {
      if (l.smart?.kind !== 'set') continue
      const edits = { ...l.smart.edits }
      for (const p of path === null ? Object.keys(edits) : [path]) {
        const e = { ...edits[p] }
        if (hidden) e.hidden = true
        else delete e.hidden
        if (Object.keys(e).length) edits[p] = e
        else delete edits[p]
      }
      l.smart = { ...l.smart, edits }
      changed(l)
    }
    bump()
    try { await restage(d) } catch (e) { setStatus(`Could not redraw the sets: ${(e as Error).message}`) }
  }

  /** A set piece, character or prop out of every frame that has it (with the drawings inside it there). Asked first
   *  (deleteLayer). */
  const removeEverywhere = async (c: Layer) => {
    const p = projectRef.current
    if (!p || !isObject(c)) return
    const o = objectOf(c)
        setBusy(`Deleting ${c.name} from every frame`)
        try {
          await flushSave()
          await shareJob.current
          const all = await api.objects(p.slug)
          const ids = new Set([...(all.find((x) => x.id === o)?.frames.map((f) => f.frame) ?? []), docRef.current?.id ?? ''].filter(Boolean))
          for (const fid of ids) {
            const d = await loadDoc(p.slug, fid), here = docRef.current === d
            const gone = new Set(d.layers.filter((l) => isObject(l) && objectOf(l) === o).map((l) => l.id))
            if (!gone.size) continue
            if (here) pushUndo(`Delete ${c.name} everywhere`)
            const sets = d.layers.some((l) => gone.has(l.id) && l.smart?.kind === 'set')
            d.layers = d.layers.filter((l) => !gone.has(l.id) && !(l.parent && gone.has(l.parent)))
            if (!d.layers.some((l) => l.id === d.activeId)) d.activeId = sceneOf(d)?.id ?? d.layers[d.layers.length - 1]?.id ?? null
            if (sets) await restage(d).catch(() => null)
            sharedBase.current.set(d.id, sharedSigs(d.layers))
            if (here) changed()
            else await saveOther(d, true)
          }
          const fresh = await api.project(p.slug)
          projectRef.current = fresh
          setProject(fresh)
          setObjects(await api.objects(p.slug))
          setStatus(`Deleted ${c.name} from ${ids.size} frame${ids.size === 1 ? '' : 's'}`)
        } catch (e) { setStatus(`Could not delete ${c.name} everywhere: ${(e as Error).message}`) } finally { setBusy('') }
  }
  /** The character dialog: a new character, or one to change. */
  const newCharacter = () => {
    const used = new Set(assetsRef.current.map((a) => a.character?.color))
    const n = assetsRef.current.filter((a) => a.character).length
    setCharDlg({ asset: null, name: `Character ${n + 1}`, spec: { ...DEFAULT_CHAR, color: CHAR_COLORS.find((c) => !used.has(c)) ?? CHAR_COLORS[n % CHAR_COLORS.length] } })
  }
  const editCharacter = (a: Asset) => { if (a.character) setCharDlg({ asset: a, name: a.name, spec: a.character }) }
  const saveCharacter = async (a: Asset | null, name: string, spec: CharSpec, tile: string) => {
    const p = projectRef.current
    if (!p) return
    if (!a) {
      const r = await api.addCharacter(p.slug, name, spec, tile)
      setAssets(r.assets)
      setCharDlg(null)
      return setStatus(`Added ${name}: drag it from Project assets onto a frame`)
    }
    await flushSave()
    const docs = await Promise.all((projectRef.current?.frames ?? []).map((f) => loadDoc(p.slug, f.id).catch(() => null)))
    const using = docs.filter((d): d is FrameDoc => !!d && d.layers.some((l) => l.smart?.kind === 'char' && l.smart.asset === a.id))
    const keep = async () => { setAssets(await api.setCharacter(p.slug, a.id, name, spec, tile)); setCharDlg(null) }
    if (!using.length) { await keep(); return setStatus(`Saved ${name}`) }
    const n = using.length, fr = `frame${n > 1 ? 's' : ''}`
    setAsk({ title: `Update ${a.name} in ${n} ${fr}?`,
      text: `${a.name} stands in ${n} ${fr}. Update ${n > 1 ? 'them' : 'it'} to the new name, height, colour and shape, or leave ${n > 1 ? 'them' : 'it'} as ${n > 1 ? 'they are' : 'it is'} (only frames it is added to from now on get the change). Drawings made on it are not changed.`,
      buttons: [
        { label: `Update ${n} ${fr}`, primary: true, run: () => keep().then(() => updateCharFrames(using, a, name, spec)).catch((e) => setStatus(`Could not save: ${(e as Error).message}`)) },
        { label: 'Only new frames', run: () => keep().then(() => setStatus(`Saved ${name}; the frames it is already in are as they were`)).catch((e) => setStatus(`Could not save: ${(e as Error).message}`)) },
        { label: 'Cancel', run: () => {} },
      ] })
  }
  const updateCharFrames = async (docs: FrameDoc[], a: Asset, name: string, spec: CharSpec) => {
    for (const d of docs) {
      if (docRef.current === d) pushUndo(`Update ${name}`)
      for (const l of d.layers) {
        if (l.smart?.kind !== 'char' || l.smart.asset !== a.id) continue
        l.smart = { ...l.smart, spec }
        if (l.name === a.name) l.name = name
        redrawChar(d, l)
      }
      if (docRef.current === d) changed()
      else await saveOther(d, true)
    }
    const p = projectRef.current
    if (p) setProject(await api.project(p.slug))
    setStatus(`Updated ${name} in ${docs.length} frame${docs.length > 1 ? 's' : ''}`)
  }

  // --- the asset window and smart layers -------------------------------------------------------------------------------
  const openWindow = (o: WindowOpen) => { setWin(o); setWinFocus(true) }
  /** A click on a smart layer opens its asset again, as the layer was made: a placed picture in the asset window, the
   *  smart scene in the scene editor (live). */
  const openSmart = (l: Layer) => {
    if (isGroup(l)) { closeWin(); setStage(null); if (tab !== 'preview') setTab('scout'); return } // (moved in 3D: 3D Scout's gizmo)
    if (l.scene) { closeWin(); setPicking(false); if (tab !== 'preview') setTab('scout'); return }
    const sm = l.smart!
    const a = sm.kind === '3d' ? null : assetsRef.current.find((x) => x.id === sm.asset)
    if (!a) return setStatus(`The asset "${short(l.name, 24)}" was made from is gone`)
    if (win?.layerId === l.id) return
    openWindow({ asset: a, smart: l.smart, layerId: l.id })
  }
  /** A 3D asset on its own in the scene editor (a frame from its view, or the view as the open frame's scene). */
  /** The asset window's Add (a placed picture): above the active layer (or the layer it came from, which is hidden);
   *  into a new frame when none is open. */
  const addSmart = async (canvas: HTMLCanvasElement, smart: SmartMeta, name: string) => {
    const p = projectRef.current
    if (!p) return
    let d = docRef.current
    if (!d || d.kind !== 'frames') {
      try {
        d = await newFrameDoc(name)
      } catch (e) { return setStatus(`Could not make a frame: ${(e as Error).message}`) }
      if (!d) return
    }
    const from = win?.layerId ? d.layers.find((x) => x.id === win.layerId) ?? null : null
    pushUndo('Add picture')
    const l: Layer = { id: uid(), name: short(name, 40), visible: true, opacity: 1, matrix: [...IDENTITY], canvas, dirty: true, note: 'placed picture', smart }
    if (from) from.visible = false
    insertAbove(l, from ?? d.layers.find((x) => x.id === d!.activeId) ?? null)
    changed(l)
    setWin((w) => w && { ...w, smart, layerId: l.id }) // the window now belongs to the new layer
    setStatus(`Added "${short(name, 30)}" to "${short(d.name, 24)}". Click it in Layers to place it again`)
  }
  /** A new frame (after the open one), opened; its document. */
  const newFrameDoc = async (name: string) => {
    const p = projectRef.current!
    await flushSave()
    const f = await api.addFrame(p.slug, { name: short(name, 40), after: docRef.current?.kind === 'frames' ? docRef.current.id : undefined })
    const fresh = await api.project(p.slug)
    setProject(fresh)
    projectRef.current = fresh
    const ti = fresh.timeline.indexOf(f.id)
    setNav(ti >= 0 ? { where: 'timeline', index: ti } : null)
    await openFrame(f.id, p.slug)
    const d = docRef.current as FrameDoc | null
    return d?.id === f.id ? d : null
  }
  /** A view of a 3D asset as the frame's smart scene: in place of the scene it had, or of its plain white background. */
  const putScene = (d: FrameDoc, s: Shot, label: string | null) => {
    if (label) pushUndo(label)
    let sc = sceneOf(d)
    if (!sc) {
      sc = { id: uid(), name: 'Smart scene', visible: true, opacity: 1, matrix: [...IDENTITY], canvas: s.canvas, dirty: true, scene: true }
      while (d.layers.length && plainWhite(d.layers[0])) d.layers.shift()
      d.layers.unshift(sc)
    }
    Object.assign(sc, { canvas: s.canvas, zbuf: s.zbuf, smart: s.smart, note: s.name, matrix: [...IDENTITY], dirty: true, bounds: null })
    redrawChars(d) // (characters stand in the world: the new camera sees them anew)
    changed(sc)
  }
  /** A layer's new depth. */
  const setDepth = (l: Layer, m: number | undefined) => {
    l.depth = m
    changed(l, false)
  }
  // Beta (altCamera): Alt-drag in the frame moves its camera, in the frame's live 3D view kept under the drawing: it
  // shows while the drag goes (the drawn layers on it as in 3D Scout); the frame takes the new view when it ends (one
  // undo step, saved).
  const sceneBus = useRef<SceneBus | null>(null)
  const camLink = useRef(storyLink()).current // the story camera, live, into the admin view
  const [peek, setPeek] = useState(false)
  const camDragTo = (phase: 'start' | 'move' | 'end', mode: CamDragMode, dx = 0, dy = 0) => {
    const b = sceneBus.current
    if (phase === 'start') {
      if (!b?.ready()) return setStatus('The 3D view is still opening: try again in a moment')
      b.start()
      setPeek(true)
      return setStatus('Moving the camera…')
    }
    if (!b) return setPeek(false)
    if (phase === 'move') return b.drag(mode, dx, dy)
    b.end()
    // (the drawing back once it is drawn with the new view)
    requestAnimationFrame(() => requestAnimationFrame(() => setPeek(false)))
    setStatus('Camera moved (Ctrl+Z: back). Alt-drag: orbit, Alt+Shift: pan, Alt+Ctrl: dolly')
  }
  const wsView = useRef<{ x: number; y: number; z: number } | null>(null)
  const alignScene = () => {
    const v = wsView.current, d = docRef.current
    sceneBus.current?.align(v && d ? { x: v.x, y: v.y, w: d.width * v.z } : null)
  }
  /** The camera tool: the frame's camera or look changed (its drawn layers redrawn for it). */
  const sceneCommit = (docId: string, s: Shot) => {
    const d = docRef.current
    if (!d || d.id !== docId) return
    pushUndo('Camera')
    applyShot(d, s)
    changed()
  }
  /** A new frame (after the open one) with this view. From the camera tool (`from`): the frame's world comes along, its
   *  drawings redrawn for the new camera (`from` keeps its own view). From a 3D asset on its own: that asset as its set. */
  const sceneNewFrame = async (s: Shot, from?: FrameDoc) => {
    try {
      const a = s.set ? assetsRef.current.find((x) => x.id === s.set!.asset) : null
      const d = await newFrameDoc(from ? `${short(from.name, 30)} view` : a?.name || 'Scene')
      if (!d) return
      while (d.layers.length && plainWhite(d.layers[0])) d.layers.shift()
      if (from && sceneOf(from)) {
        const ids = new Map<string, string>()
        const copy = from.layers.map((l) => { const nl: Layer = { ...l, id: uid(), canvas: cloneCanvas(l.canvas), matrix: [...l.matrix], dirty: true, bounds: null }; ids.set(l.id, nl.id); return nl })
        for (const l of copy) if (l.parent) l.parent = ids.get(l.parent)
        d.layers = [...copy, ...d.layers]
        applyShot(d, s)
      } else if (a && s.set) {
        d.layers.unshift(setLayer(a, d, [0, 0, 0], 0, s.set.edits, s.set.lights))
        putScene(d, s, null)
      }
      d.activeId = d.layers[d.layers.length - 1]?.id ?? null
      changed()
      setTool('move')
      setStage(null)
      setStatus(`New frame "${short(d.name, 24)}" from this view`)
    } catch (e) { setStatus(`Could not make a frame: ${(e as Error).message}`) }
  }
  const saveOther = async (d: FrameDoc, thumb = false) => {
    const p = projectRef.current
    if (!p) return
    const body: FrameJson = { id: d.id, name: d.name, width: d.width, height: d.height, activeLayer: d.activeId, layers: d.layers.map(layerJson) }
    d.layers.forEach((l) => (l.dirty = false))
    const pic = thumb ? composite(d, { background: '#ffffff', scale: Math.min(1, 320 / d.width) }).toDataURL('image/jpeg', 0.85) : undefined
    await api.saveFrame(p.slug, body, pic, d.kind).catch(() => d.layers.forEach((l) => (l.dirty = true)))
  }
  /** The layer drawing goes on now: the active one (a character's, prop's or set's: its top drawing layer). */
  const drawTarget = () => {
    const l = active
    if (!l || l.scene) return null
    return isGroup(l) ? drawOn(l) : l
  }
  /** Pick a depth from the scene: the next click in the frame. */
  const pickDepthAt = (at: Pt) => {
    setPicking(false)
    const d = docRef.current, l = active
    if (!d || !l || l.scene) return
    const z = sceneDepthAt(d, at)
    if (z === null) return setStatus('Nothing of the scene there to measure (or it is the floor): try a wall, a pillar, furniture')
    pushUndo('Layer depth')
    setDepth(l, Math.round(z * 0.98 * 100) / 100) // (just in front of what was clicked)
    setStatus(`"${short(l.name, 24)}" now stands at ${fmtDist(l.depth ?? 0)}, just in front of what you clicked`)
  }
  const setUnitsPref = async (u: 'm' | 'ft') => {
    const p = projectRef.current
    if (!p) return
    const info = await api.setUnits(p.slug, u)
    setUnits(info.units)
    setProject((x) => x && { ...x, units: info.units })
    setStatus(`Distances now show in ${info.units === 'ft' ? 'feet and inches' : 'metres'}`)
  }
  /** A beta switch changed: the open frame's characters and props drawn again (their drawings' planes may differ). */
  const redrawAfterBeta = () => { const d = docRef.current; if (d && sceneOf(d)) redrawChars(d) }
  /** Project settings saved: only what changed. */
  const saveProject = async (c: ProjectChanges, progress: (done: number) => void) => {
    const p = projectRef.current
    if (!p) return
    if (c.title) {
      const info = await api.renameProject(p.slug, c.title)
      setProject((x) => x && { ...x, title: info.title })
    }
    if (c.units) await setUnitsPref(c.units)
    if (c.shape) await applyShape(c.shape, progress)
  }
  /** The 3D window's edits as a new 3D asset (the original stays as it was). */
  const saveModel = async (name: string, glb: ArrayBuffer) => {
    const p = projectRef.current
    if (!p) return
    const r = await api.addModelAsset(p.slug, name, await bufferToBase64(glb), await modelTile(glb))
    setAssets(r.assets)
    setStatus(`Saved "${name}" as a new 3D asset`)
  }

  /** A timeline frame renamed in place (the open one: as renameFrame). */
  const renameFrameId = async (id: string, name: string) => {
    const p = projectRef.current
    if (!p || !name.trim()) return
    if (docRef.current?.id === id) return renameFrame(name)
    try { setProject(await api.renameFrame(p.slug, id, name.trim())) } catch (e) { setStatus(`Could not rename: ${(e as Error).message}`) }
  }
  const renameAsset = async (id: string, name: string) => {
    const p = projectRef.current
    if (!p) return
    try { setAssets(await api.renameAsset(p.slug, id, name)) } catch (e) { setStatus(`Could not rename: ${(e as Error).message}`) }
  }
  const renameFrame = async (name: string) => {
    const p = projectRef.current, d = docRef.current
    if (!p || !d || !name.trim() || name === d.name) return
    d.name = name.trim()
    await flushSave()
    const fresh = await api.renameFrame(p.slug, d.id, d.name, d.kind)
    if (d.kind === 'assets') setAssets(await api.assets(p.slug))
    else setProject(fresh)
  }
  const projectMenu = (e: React.MouseEvent) => {
    const p = projectRef.current
    if (!p) return
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setMenu({ x: r.left, y: r.bottom + 4, title: p.file, items: [
      { label: 'Project settings…', icon: <Settings size={14} />, run: () => setProjDlg(true) },
      { label: 'Show project folder', icon: <FolderOpen size={14} />, run: () => api.reveal(p.slug) },
      { label: 'Export timeline…', icon: <Film size={14} />, run: () => setExporting(true) },
      { label: 'About Storyboard Assistant', icon: <Info size={14} />, run: () => setAbout(true) },
      ...(desktopApp() ? [{ label: 'Check for updates…', icon: <RefreshCw size={14} />, run: () => setUpdates(true) }] : []),
      { label: 'Close project', icon: <LogOut size={14} />, run: closeProject },
    ] })
  }

  // A single click features a frame; the arrow keys then move through the strip it was picked from.
  const pickTimeline = (i: number) => {
    const t = projectRef.current?.timeline ?? []
    if (i < 0 || i >= t.length) return
    setNav({ where: 'timeline', index: i })
    openFrame(t[i])
    document.querySelectorAll('.ed-strip .ed-clip')[i]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  /** A frame opened: picked on the timeline when it is on it. */
  const pickFrame = (id: string) => {
    const i = projectRef.current?.timeline.indexOf(id) ?? -1
    if (i >= 0) return pickTimeline(i)
    setNav(null)
    openFrame(id)
  }
  /** An asset opens in the asset manager, over the storyboard (the open frame and layer stay as they are). */
  const pickAsset = (id: string) => {
    setNav({ where: 'assets', id })
    const a = assetsRef.current.find((x) => x.id === id)
    if (!a) return
    if (a.character) editCharacter(a)
    else if (a.model) setStatus(`“${short(a.name, 30)}” is a 3D set: drag it onto a frame (or right-click › Add) to look around it there`)
    else openWindow({ asset: a })
  }
  const step = (dir: 'left' | 'right' | 'up' | 'down') => {
    if (!nav) return
    if (nav.where === 'timeline') {
      if (dir === 'left' || dir === 'right') pickTimeline(nav.index + (dir === 'right' ? 1 : -1))
      return
    }
    const list = assetsRef.current // (in the order the panel shows them)
    const i = list.findIndex((f) => f.id === nav.id)
    if (i < 0) return
    // columns in the grid right now = tiles on the first row
    const tops = Array.from(document.querySelectorAll<HTMLElement>('.ed-asset-grid .ed-asset')).map((el) => el.offsetTop)
    const cols = Math.max(1, tops.filter((t) => t === tops[0]).length)
    const j = i + { left: -1, right: 1, up: -cols, down: cols }[dir]
    if (j >= 0 && j < list.length) pickAsset(list[j].id)
  }

  // --- keyboard ----------------------------------------------------------------------------------------------------------
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement
    if (win && winFocus) return // (the asset window has its own keys)
    if (adjust && e.key === 'Escape') { e.preventDefault(); return cancelAdjust() }
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return
    const mod = e.ctrlKey || e.metaKey
    const k = e.key.toLowerCase()
    if (mod && !e.shiftKey && !e.altKey && (k === '1' || k === '2' || k === '3')) { // (the workspaces)
      e.preventDefault()
      return setTab(k === '1' ? 'scout' : k === '2' ? 'board' : 'preview')
    }
    if (adjust) { // an adjustment is open: Esc cancels it (even from its text box), other shortcuts wait
      if (k === 'escape') { e.preventDefault(); cancelAdjust() }
      return
    }
    if (mod && k === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo() }
    if (mod && k === 'y') { e.preventDefault(); return redo() }
    if (mod && k === 'd') { e.preventDefault(); return setSelection(null) }
    if (mod && k === 'a') { e.preventDefault(); return selectAll() }
    if (mod && k === 'c') { e.preventDefault(); return copyPixels(e.shiftKey) }
    if (mod && k === 'x') { e.preventDefault(); return copyPixels(false, true) }
    if (mod && k === 'v') { // the paste event does it (it can read the system clipboard); if none comes, the app's copy
      pasteSeen.current = false
      window.setTimeout(() => { if (!pasteSeen.current) onPaste.current(null) }, 150)
      return
    }
    if (mod && k === 'j') { e.preventDefault(); return duplicateLayer() }
    if (mod && e.shiftKey && k === 'n') { e.preventDefault(); return addLayer() }
    if (mod && k === '0') { e.preventDefault(); return setFitSignal((n) => n + 1) }
    if ((k === 'backspace' || k === 'delete') && (mod || e.altKey) && !e.shiftKey) {
      e.preventDefault()
      return mod ? fillSelection(bg, 'Fill with background') : fillSelection(fg, 'Fill with foreground')
    }
    if (k === 'tab' && !mod && !e.altKey) { e.preventDefault(); return setFocus((f) => !f) }
    if (mod) return
    if (k === 'escape' && picking) return setPicking(false)
    if (k === 'escape' && focus) return setFocus(false)
    if (k.startsWith('arrow') && nav) { e.preventDefault(); return step(k.slice(5) as 'left' | 'right' | 'up' | 'down') }
    if ((k === 'e' || k === 'b') && !e.altKey && !e.shiftKey) { // (held: only while held, as in Photoshop)
      const to: Tool = k === 'e' ? 'eraser' : 'brush'
      if (e.repeat) return
      spring.current = tool === to ? null : { key: k, back: tool, at: performance.now() }
      return setTool(to)
    }
    if (k === 'v') setTool('move')
    else if (k === 'o') setTool(tool === 'dodge' ? 'burn' : 'dodge')
    else if (k === 'l') setTool('lasso')
    else if (k === 'x') { setFg(bg); setBg(fg) }
    else if (k === 'd') { setFg('#1a1a1a'); setBg('#ffffff') }
    else if (k === '[' || k === ']') {
      brushTools.scale(isPaintTool(tool) ? tool : 'brush', k === ']' ? 1.2 : 1 / 1.2)
    } else if (k === 'delete' || k === 'backspace') { if (selection) { e.preventDefault(); clearSelection() } }
    else if (k === 'escape') setSelection(null)
  }
  // Spring-loaded tools, as in Photoshop: tap E (or B) to switch; hold it, and the tool goes back when it is let go
  // (held E with the pen: erase a bit, then draw on).
  const spring = useRef<{ key: string; back: Tool; at: number } | null>(null)
  const springBack = useRef<(e: KeyboardEvent | null) => void>(() => {})
  springBack.current = (e) => {
    const s = spring.current
    if (!s || (e && e.key.toLowerCase() !== s.key)) return
    spring.current = null
    if (!e || performance.now() - s.at > SPRING_MS) setTool(s.back)
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e)
    const up = (e: KeyboardEvent) => springBack.current(e)
    const blur = () => springBack.current(null) // (let go out of the window: back too)
    window.addEventListener('keydown', on)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => { window.removeEventListener('keydown', on); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur) }
  }, [])

  const curBrush = brushTools.get(isPaintTool(tool) ? tool : 'brush')
  const sceneStage = (() => {
    if (stage?.kind === 'asset') {
      const a = assets.find((x) => x.id === stage.assetId)
      if (a?.model) return { key: `a:${a.id}`, asset: a, live: null, start: null }
    }
    if (tool === 'camera' && doc?.kind === 'frames') {
      const sc = sceneOf(doc)
      // (one view for every frame: another frame opened goes into it, its sets loaded only when they differ, so going
      // along the timeline with the camera tool open is instant)
      return sc?.smart?.kind === '3d' ? { key: 'live', asset: null, live: { doc, version }, start: sc.smart } : null
    }
    if (stage?.kind !== 'asset') return null
    const a = assets.find((x) => x.id === stage.assetId)
    return a?.model ? { key: `a:${a.id}`, asset: a, live: null, start: null } : null
  })()
  // Storyboarding (and a frame without the camera tool): the frame's live 3D view kept under the drawing, the same
  // view as 3D Scout's (switching is instant; an Alt-drag of the camera shows it)
  const liveSmart = doc?.kind === 'frames' ? sceneOf(doc)?.smart : undefined
  const underStage = !sceneStage && tab !== 'preview' && doc?.kind === 'frames' && liveSmart?.kind === '3d'
    ? { key: 'live', asset: null, live: { doc, version }, start: liveSmart } : null
  const scene3d = sceneStage ?? underStage
  useEffect(alignScene, [!!underStage, doc?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const hasScene = !!sceneOf(doc)
  // The workspace follows the layer picked (in Layers, in the view, added or pasted): a set piece, character or prop is
  // 3D Scout's, a drawn layer (or a placed picture) Storyboarding's. Not when another frame opened: the workspace stays.
  // Preview never switches.
  const activeOf = useRef<string | undefined>(undefined)
  useEffect(() => {
    const sameFrame = activeOf.current === doc?.id
    activeOf.current = doc?.id
    if (!sameFrame || tab === 'preview' || !active || active.scene) return
    if (isGroup(active) && doc?.kind === 'frames') { if (tab !== 'scout') setTab('scout') }
    else if (!isGroup(active) && tab !== 'board') setTab('board')
    // a drawn layer picked: the pen, unless another drawing tool (or the lasso) is in hand
    if (!isGroup(active) && !active.smart && !isPaintTool(tool) && tool !== 'lasso') setTool('brush')
  }, [doc?.id, doc?.activeId]) // eslint-disable-line react-hooks/exhaustive-deps
  // each workspace's tools: 3D Scout is the frame's camera (or a 3D asset's view); the others draw
  useEffect(() => {
    if (tab === 'scout' && doc?.kind === 'assets') return setTab('board') // (a picture asset: drawn on)
    fitPick(tab)
    if (tab === 'scout') { if (doc?.kind === 'frames' && tool !== 'camera') setTool('camera') }
    else {
      if (tool === 'camera') setTool('move')
      if (stage) setStage(null)
    }
  }, [tab, doc?.id, doc?.kind]) // eslint-disable-line react-hooks/exhaustive-deps
  // the camera tool on a frame with no 3D world yet: it gets the floor
  useEffect(() => {
    const d = docRef.current
    if (tool !== 'camera' || !d || d.kind !== 'frames' || sceneOf(d)?.smart?.kind === '3d') return
    ensureStage(d).then((ok) => { if (ok && docRef.current === d) changed() }).catch((e) => setStatus(`Could not lay the floor: ${(e as Error).message}`))
  }, [tool, doc?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // ...and the other way: no scene editor (closed, the frame opened or reloaded), so not the smart scene as the active layer
  useEffect(() => {
    const d = docRef.current
    if (stage || tool === 'camera' || tab !== 'board' || !d || !active?.scene) return
    const top = [...d.layers].reverse().find((l) => !l.scene && !isGroup(l))
    if (top) { d.activeId = top.id; bump() }
  }, [stage, doc?.id, doc?.activeId, version]) // eslint-disable-line react-hooks/exhaustive-deps
  // (the frame's 3D view is not listed: the camera tool is where it is shown, hidden and moved)
  // A smart layer (character, prop, set piece) is a folder: its row, then its layers under it (top one first).
  const layersTopFirst = (() => {
    if (!doc) return []
    const ls = doc.layers.filter((l) => !l.scene), out: Layer[] = []
    const groups = new Set(ls.filter(isGroup).map((l) => l.id))
    for (const l of [...ls].reverse()) {
      if (l.parent && groups.has(l.parent)) continue
      out.push(l)
      if (groups.has(l.id)) out.push(...ls.filter((k) => k.parent === l.id).reverse())
    }
    return out
  })()
  // the project's objects (3D Scout lists the ones the open frame does not have, to bring in)
  const framesKey = project?.frames.map((f) => f.updated).join() ?? ''
  useEffect(() => {
    const slug = project?.slug
    if (tab !== 'scout' || !slug) return
    let gone = false
    api.objects(slug).then((o) => { if (!gone) setObjects(o) }).catch(() => {})
    return () => { gone = true }
  }, [tab, project?.slug, framesKey])
  const projectSets = useMemo(() => [...new Set(objects.flatMap((o) => o.frames.map((f) => (f.smart.kind === 'set' ? f.smart.asset : ''))))]
    .flatMap((id) => assets.filter((a) => a.id === id)), [objects, assets])
  // the panels' sizes (each edge between them can be dragged)
  const [camW, setCamW] = usePanelSize('storyboard.size.camera', 272, 230, 520)
  const [rightW, setRightW] = usePanelSize('storyboard.size.right', 300, 230, 620)
  const [timelineH, setTimelineH] = usePanelSize('storyboard.size.timeline', 150, 104, 520)
  const [notesH, setNotesH] = usePanelSize('storyboard.size.notes', 46, 28, 320)
  const [assetsH, setAssetsH] = usePanelSize('storyboard.size.assets', 240, 90, 1200)
  const clipButtons = (
    <div className="ed-clip">
      <h4>Copy &amp; paste</h4>
      <button className="ed-btn" onClick={() => copyPixels(false)} disabled={!active}
        title={selection ? 'The active layer inside the selection' : 'The whole active layer'}>Copy{selection ? '' : ' layer'} (Ctrl+C)</button>
      <button className="ed-btn" onClick={() => copyPixels(true)} disabled={!doc}
        title="Everything visible, all layers together">Copy merged (Shift+Ctrl+C)</button>
      <button className="ed-btn" onClick={() => copyPixels(false, true)} disabled={!selection || !active}>Cut (Ctrl+X)</button>
      <button className="ed-btn" onClick={() => clip && pasteClip(clip)} disabled={!clip || doc?.kind === 'assets'}
        title={doc?.kind === 'assets' ? 'Open a frame to paste into it' : 'A new layer in this frame'}>Paste as new layer (Ctrl+V)</button>
    </div>
  )

  if (!project) return ready ? <ProjectPicker error={pickerError} onOpen={(info) => openProject(info.slug)} /> : <div className="pp" />

  return (
    <div className={`ed paste-${pasteTo} ${clip ? 'has-clip' : ''} ${sceneStage ? 'scene-on' : ''} tab-${tab} ${focus ? 'focus' : ''}`}
      style={{ '--tools-w': `${camW}px`, '--right-w': `${tab === 'preview' ? 0 : rightW}px`, '--tl-h': `${timelineH}px`, '--notes-h': `${notesH}px`, '--assets-h': `${assetsH}px` } as React.CSSProperties}
      onPointerDownCapture={(e) => {
      const t = e.target as HTMLElement
      if (t.closest('.aw')) return
      setWinFocus(false)
      const to: PasteTo | null = t.closest('.ed-assets') ? 'assets' : t.closest('.ed-timeline') ? 'frames'
        : t.closest('.ed-layers, .ed-main, .ed-tools') ? 'layers' : null
      if (to && to !== pasteTo) { setPasteTo(to); flashPanel(to) }
    }}>
      <header className="ed-top">
        <button className="ed-logo" onClick={() => setAbout(true)} title="About Storyboard Assistant: what it is for, what works so far">Storyboard</button>
        <button className="ed-project" onClick={projectMenu} title={`${project.file}\nClick for project options`}>
          {project.title} <Caret size={13} />
        </button>
        <nav className="ed-tabs" role="tablist" aria-label="Workspace">
          {([['scout', <Box size={14} key="s" />, '3D Scout', 'Lay out the 3D scene of each frame: sets, characters, props and the camera; import and manage assets (Ctrl+1)'],
            ['board', <BrushIcon size={14} key="b" />, 'Storyboarding', 'Draw on each frame: pen, eraser, dodge and burn, lasso (Ctrl+2)'],
            ['preview', <Layers3 size={14} key="p" />, 'Animatic', 'Work on every frame at once: dialogue, action and timing for each, play, export (Ctrl+3)']] as const).map(([t, icon, label, hint]) => (
            <button key={t} role="tab" aria-selected={tab === t} className={`ed-tab ${tab === t ? 'on' : ''}`} onClick={() => setTab(t)} title={hint}>{icon} {label}</button>
          ))}
        </nav>
        {doc?.kind === 'frames' && tab !== 'preview' && <button className="ed-project" onClick={frameTopMenu}
          title="For the open frame: edit it in Photoshop, copy or paste its camera view">
          Frame <Caret size={13} />
        </button>}
        {tab === 'board' && <button className="ed-project" onClick={imageMenu} disabled={!active || !isDrawn(active)}
          title={active && isDrawn(active) ? 'For the picked drawn layer: brightness / contrast, filters, auto-fill character tone' : 'Pick a drawn layer: the Image menu works on drawings'}>
          Image <Caret size={13} />
        </button>}
        <span className="ed-sep" />
        <button className="ed-icon" onClick={undo} disabled={!undoStack.current.length} title="Undo (Ctrl+Z)"><Undo2 size={16} /></button>
        <button className="ed-icon" onClick={redo} disabled={!redoStack.current.length} title="Redo (Ctrl+Shift+Z)"><Redo2 size={16} /></button>
        <span className="ed-status">{busy ? '' : status}</span>
        {doc?.kind === 'frames' && psdLinks.some((l) => l.id === doc.id) && (
          <button className="ed-pill psd" title="This frame is linked to a Photoshop file: each save there comes back here. Click for options"
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4, title: 'Photoshop', items: psdMenuItems(doc.id) }) }}>
            In Photoshop
          </button>
        )}
        <span className={`ed-pill ${saveState}`}>{{ saved: 'Saved', saving: 'Saving…', unsaved: 'Unsaved', error: 'Not saved' }[saveState]}</span>
      </header>
      {!focus && <button className="ed-icon ed-focus-in" onClick={() => setFocus(true)} title="Focus mode: hide the panels, the view takes the whole window (Tab; Esc to come back)"><Maximize2 size={15} /></button>}
      {focus && <button className="ed-btn ed-focus-out" onClick={() => setFocus(false)} title="Show the panels again (Esc or Tab)"><Minimize2 size={14} /> Esc</button>}
      {busy && <BusyCard label={busy} stage="" />}

      {tab === 'preview' ? <>
        <aside className="ed-tools pv-side">
          <div className="ed-options">
            <h4>All frames</h4>
            <button className="ed-btn primary" onClick={playTimeline} disabled={!project.timeline.length}
              title="Play the timeline from the open shot: an animatic, or previz through the 3D sets"><Play size={14} /> Play</button>
            <div className="pv-si">
              <span title="The 3D stand-ins of the characters and props: in playback, exports and the pictures here">Stand-ins</span>
              <div className="ed-seg" role="radiogroup" aria-label="Stand-ins">
                {STANDIN_MODES.map(([m, label, hint]) => (
                  <button key={m} role="radio" aria-checked={standIns === m} className={standIns === m ? 'on' : ''} title={hint} onClick={() => setStandIns(m)}>{label}</button>
                ))}
              </div>
              <p className="ed-hint">{STANDIN_MODES.find(([m]) => m === standIns)?.[2]}. The drawings on them always show.</p>
            </div>
            <button className="ed-btn" onClick={fillMissingTones} disabled={!project.timeline.length}
              title="In every timeline frame, each stroke layer drawn inside a character that has no tone fill yet gets one (Auto-fill character tone)">
              <PaintBucket size={14} /> Auto-fill missing tones</button>
            <button className="ed-btn" onClick={() => setExporting(true)} disabled={!project.timeline.length}
              title="Export an animatic movie or image files into the project's outputs folder"><Film size={14} /> Export…</button>
          </div>
        </aside>
        <main className="ed-main pv-main">
          <ShotList project={project} openId={doc?.id ?? null} onText={setFrameText} onOpen={(id) => { setTab('board'); pickFrame(id) }} onRename={renameFrameId}
            onDuration={setDuration} pics={standIns === 'frame' ? undefined : bare} />
        </main>
      </> : <>
        {scene3d && <SceneEditor key={scene3d.key} under={!!underStage} focus={focus} bus={sceneBus} link={camLink} asset={scene3d.asset} assets={assets} live={scene3d.live} start={scene3d.start} preload={projectSets}
          {...(sceneStage?.live ? { camView, onCamView: pickView, layout: camView === 'admin' ? 'off' as const : camView === 'both' ? 'left' as const : 'full' as const,
            panel: camView === 'story' || (camView === 'both' && activeView === 'story'), onActivate: () => setActiveView('story') } : {})}
          part={sceneStage?.live ? part : null} more={sceneStage?.live ? parts.slice(1) : []} onPickPart={(p, add) => pickPart(p, add)} onMovePart={movePart}
          frame={{ width: project.frameWidth, height: project.frameHeight }}
          openFrame={!scene3d.live && doc?.kind === 'frames' ? short(doc.name, 22) : null}
          onCommit={(s) => sceneCommit(scene3d.live!.doc.id, s)} onNewFrame={(s) => sceneNewFrame(s, scene3d.live?.doc)}
          onUseInFrame={() => { const a = scene3d.asset; setStage(null); if (a) addSet(a) }}
          selected={scene3d.live && !underStage && !part && active && isGroup(active) ? active.id : null}
          onPick={(key) => { if (key) setParts([]); const d = docRef.current, l = key ? d?.layers.find((x) => x.id === key) : null; if (d && l && d.activeId !== l.id) { d.activeId = l.id; bump() } else if (d && !key && active && isGroup(active)) { d.activeId = sceneOf(d)?.id ?? d.activeId; bump() } }}
          onPlace={(key, pos, yaw, tilt) => { const l = docRef.current?.layers.find((x) => x.id === key); if (!l) return; if (l.smart?.kind === 'set') placeSet(l, pos, yaw, tilt); else placeAnchor(l, pos, yaw, tilt) }}
          onHide={(key, path, hidden) => { hideInSet(key, path, hidden) }} onShowAll={() => { hideInSet(null, null, false) }}
          onSaveModel={saveModel} onStatus={setStatus} onClose={() => { if (stage) setStage(null); else setTab('board') }} />}
        {sceneStage?.live && project && camView !== 'story' && <SceneEditor key="admin" role="admin" link={camLink} projectId={project.id} asset={null} assets={assets} live={sceneStage.live}
          start={sceneStage.start} preload={projectSets} frame={{ width: project.frameWidth, height: project.frameHeight }} openFrame={null}
          camView={camView} onCamView={pickView} layout={camView === 'both' ? 'right' : 'full'} panel={camView === 'admin' || activeView === 'admin'}
          onActivate={() => setActiveView('admin')}
          onCommit={() => {}} onNewFrame={() => {}} onUseInFrame={() => {}}
          selected={!part && active && isGroup(active) ? active.id : null} part={part} more={parts.slice(1)} onPickPart={(p, add) => pickPart(p, add)} onMovePart={movePart}
          onPick={(key) => { if (key) setParts([]); const d = docRef.current, l = key ? d?.layers.find((x) => x.id === key) : null; if (d && l && d.activeId !== l.id) { d.activeId = l.id; bump() } else if (d && !key && active && isGroup(active)) { d.activeId = sceneOf(d)?.id ?? d.activeId; bump() } }}
          onPlace={(key, pos, yaw, tilt) => { const l = docRef.current?.layers.find((x) => x.id === key); if (!l) return; if (l.smart?.kind === 'set') placeSet(l, pos, yaw, tilt); else placeAnchor(l, pos, yaw, tilt) }}
          onHide={(key, path, hidden) => { hideInSet(key, path, hidden) }} onShowAll={() => { hideInSet(null, null, false) }}
          onSaveModel={saveModel} onStatus={setStatus} onClose={() => {}} />}
        {sceneStage?.live && <ShareBar log={moveLog} working={sharing} onShare={shareMove} />}
        {!sceneStage && <>
        <aside className="ed-tools">
          <div className="ed-toolgrid">
            <ToolButton on={tool === 'move'} onClick={() => setTool('move')} label="Picker: move, scale, rotate, skew (V)"><MousePointer2 size={18} /></ToolButton>
            <ToolButton on={tool === 'brush'} onClick={() => setTool('brush')} label="Pen / brush (B; hold B: only while held)"><BrushIcon size={18} /></ToolButton>
            <ToolButton on={tool === 'eraser'} onClick={() => setTool('eraser')} label="Eraser (E; hold E: erase while held, then back to the pen)"><Eraser size={18} /></ToolButton>
            <ToolButton on={tool === 'dodge'} onClick={() => setTool('dodge')} label="Dodge: lighten (O)"><SunDim size={18} /></ToolButton>
            <ToolButton on={tool === 'burn'} onClick={() => setTool('burn')} label="Burn: darken (O)"><Flame size={18} /></ToolButton>
            <ToolButton on={tool === 'lasso'} onClick={() => setTool('lasso')} label="Lasso (L)"><Lasso size={18} /></ToolButton>
          </div>
          <div className="ed-options">
            {isPaintTool(tool) && <BrushOptions tool={tool} tools={brushTools} color={fg} selection={!!selection} onStatus={setStatus} />}
            {tool === 'move' && (
              <>
                <h4>Picker</h4>
                <p className="ed-hint">Drag inside the box to move. Corner handles scale (Shift: free, Alt: from centre). Ctrl+side handle skews. Drag just outside a corner to rotate (Shift: 15°). Click other artwork to pick its layer.</p>
                <button className="ed-btn" onClick={resetTransform} disabled={!active}><RotateCcw size={14} /> Reset transform</button>
                {clipButtons}
              </>
            )}
            {tool === 'lasso' && (
              <>
                <h4>Lasso</h4>
                <p className="ed-hint">Draw around an area. Copy and cut, the brush, fills and the adjustments then work inside it.</p>
                <button className="ed-btn" onClick={selectAll} disabled={!doc}>Select all (Ctrl+A)</button>
                <button className="ed-btn" onClick={() => setSelection(null)} disabled={!selection}>Deselect (Ctrl+D)</button>
                <button className="ed-btn" onClick={() => clearSelection()} disabled={!selection || !active}>Clear inside (Del)</button>
                <button className="ed-btn" onClick={() => fillSelection(fg, 'Fill with foreground')} disabled={!active}
                  title="Fill the selection (or the whole layer) with the foreground colour">Fill with foreground (Alt+Backspace)</button>
                <button className="ed-btn" onClick={() => fillSelection(bg, 'Fill with background')} disabled={!active}
                  title="Fill the selection (or the whole layer) with the background colour">Fill with background (Ctrl+Backspace)</button>
                {clipButtons}
              </>
            )}
          </div>
          <div className="ed-swatches">
            <label className="sw fg" style={{ background: fg }} title="Foreground colour">
              <input type="color" value={fg} onChange={(e) => setFg(e.target.value)} />
            </label>
            <label className="sw bg" style={{ background: bg }} title="Background colour">
              <input type="color" value={bg} onChange={(e) => setBg(e.target.value)} />
            </label>
            <button className="sw-swap" onClick={() => { setFg(bg); setBg(fg) }} title="Swap colours (X)"><ArrowLeftRight size={12} /></button>
            <button className="sw-reset" onClick={() => { setFg('#1a1a1a'); setBg('#ffffff') }} title="Default colours (D)" />
          </div>
        </aside>

        <main className={`ed-main ${underStage ? 'ws-over' : ''} ${peek ? 'peek' : ''}`}>
          <Workspace
            doc={doc}
            version={version}
            tool={tool}
            brush={curBrush}
            color={fg}
            selection={selection}
            fitSignal={fitSignal}
            onSelection={setSelection}
            onBeforeChange={pushUndo}
            onChanged={(id, kind, mods) => {
              const l = docRef.current?.layers.find((x) => x.id === id)
              if (l && isAnchor(l) && kind === 'matrix') return moveChar(l, !!mods?.alt)
              changed(l, kind === 'pixels')
            }}
            onDrawOn={drawOn}
            onActivate={setActive}
            onPickColor={setFg}
            onStatus={setStatus}
            onDropAsset={addAssetLayer}
            preview={null}
            onPickPoint={picking === 'depth' ? pickDepthAt : null}
            onCamDrag={hasScene && tab === 'board' && betaOn('altCamera') ? camDragTo : undefined}
            onion={skins}
            onView={(v) => { wsView.current = v; alignScene() }}
          />
        </main>
        </>}
      </>}


      {tab !== 'preview' && <aside className="ed-right">
        {doc?.kind === 'assets' ? (
          <section className="ed-panel ed-layers ed-asset-info">
            <div className="ed-panel-head"><span>Asset</span></div>
            <div className="ed-asset-note">
              <p><b>{doc.name}</b> is an asset: one image, without layers. {doc.width} × {doc.height}</p>
              <button className="ed-btn" onClick={() => frameFromAsset(doc.id)}><FilePlus2 size={14} /> New frame from this asset</button>
              <p className="ed-hint">It becomes the new frame's background. Or drag it from Project assets onto an open frame to add it there as a layer.</p>
            </div>
          </section>
        ) : (
        <section className={`ed-panel ed-layers ${assetOver ? 'asset-over' : ''}`}
          // (an asset dropped anywhere in the panel is a new layer on top; on a row, above or below that row: the row
          // takes it first)
          onDragOver={(e) => {
            if (doc?.kind !== 'frames' || !e.dataTransfer.types.includes('text/asset-id')) return
            e.preventDefault(); e.dataTransfer.dropEffect = 'copy'
            if (!assetOver) setAssetOver(true)
          }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) { setAssetOver(false); setLayerDrop(null) } }}
          onDrop={(e) => {
            setAssetOver(false)
            if (e.defaultPrevented || doc?.kind !== 'frames') return
            const id = e.dataTransfer.getData('text/asset-id')
            if (id) { e.preventDefault(); setLayerDrop(null); addAssetLayer(id) }
          }}>
          <div className="ed-panel-head">
            <span>Layers</span>
            <button className="ed-icon" onClick={addLayer} disabled={!doc} title="New layer (Ctrl+Shift+N): inside the selected character or prop, else a free layer"><Plus size={15} /></button>
            <button className="ed-icon" onClick={addProp} disabled={doc?.kind !== 'frames'} title="Add a prop: a box standing on the floor, to draw a thing on where it is in the set"><Box size={14} /></button>
            <button className="ed-icon" onClick={duplicateLayer} disabled={!active} title="Duplicate layer (Ctrl+J)"><DuplicateIcon size={14} /></button>
            <button className="ed-icon" onClick={() => moveLayer(1)} disabled={!active} title="Move up"><ChevronUp size={15} /></button>
            <button className="ed-icon" onClick={() => moveLayer(-1)} disabled={!active} title="Move down"><ChevronDown size={15} /></button>
            <button className="ed-icon" onClick={deleteLayer} disabled={!doc || doc.layers.length < 2 || !!active?.scene} title="Delete layer"><Trash2 size={14} /></button>
          </div>
          {active && !active.scene && (
            <div className="ed-opacity ed-opacity-top">
              <Slider label="Opacity" value={Math.round(active.opacity * 100)} min={0} max={100} unit="%"
                onChange={(v) => { active.opacity = v / 100; changed(active, false) }} />
            </div>
          )}
          <ul className="ed-layer-list">
            {layersTopFirst.map((l, i) => (
              <Fragment key={l.id}>
              <LayerRow layer={l} active={l.id === doc?.activeId} version={version} folderHidden={!!doc && !shown(l, doc.layers) && l.visible && !isGroup(l)}
                dropMark={layerDrop?.id === l.id ? (layerDrop.above ? 'above' : 'below') : null}
                onSelect={() => { setActive(l.id); setPicking(false); if (l.smart) openSmart(l); if (!l.scene) setStage(null) }} onToggle={() => toggleVisible(l)}
                live={l.scene && sceneStage?.live?.doc === doc}
                onRename={(name) => { pushUndo('Rename layer'); l.name = name; changed(l, false) }}
                onDragOverRow={(above) => setLayerDrop((m) => (m?.id === l.id && m.above === above ? m : { id: l.id, above }))}
                onDrop={(dragId) => { setLayerDrop(null); dropLayer(dragId, l.id, layerDrop?.id === l.id ? layerDrop.above : true) }}
                onAsset={(assetId, above) => {
                  setLayerDrop(null)
                  const i = doc!.layers.indexOf(l) // bottom first: below a row = above the layer under it
                  addAssetLayer(assetId, undefined, above ? l : (doc!.layers[i - 1] ?? null))
                }}
                onDragEnd={() => setLayerDrop(null)} onStandIn={isGroup(l) ? () => toggleStandIn(l) : undefined} />
              </Fragment>
            ))}
            {doc?.kind === 'frames' && (
              <li className={`ed-layer-drop-end ${layersTopFirst.length ? '' : 'empty'}`}>
                Drop an asset anywhere in Layers to add it
              </li>
            )}
          </ul>
          {active && !active.scene && (() => {
            const ch = doc ? anchorOf(doc, active) : null
            const sm = ch?.smart?.kind === 'char' ? ch.smart : null
            const pr = ch?.smart?.kind === 'prop' ? ch.smart : null
            const st = ch?.smart?.kind === 'set' ? ch.smart : null
            return (
              <div className="ed-opacity">
                {ch && active === ch && (sm || pr || st) && (() => { // (a 3D thing's folder: where it is and how it is turned)
                  const sc = sceneOf(doc!)?.smart
                  if (sc?.kind !== '3d') return null
                  const o = (sm ?? pr ?? st)!, g = st ? 0 : sc.ground ?? 0
                  const yaw = st ? st.yaw ?? 0 : yawOf(o, poseOf(sc)), tilt: [number, number] = o.tilt ?? [0, 0]
                  return <Inspector3D key={ch.id} pos={o.pos} up={o.pos[1] - g} yaw={yaw} tilt={tilt}
                    onPos={(i, m) => { const p = [...o.pos] as V3; p[i] = i === 1 ? m + g : m; inspectPlace(ch, p, yaw, tilt) }}
                    onRot={(i, r) => i === 1 ? inspectPlace(ch, o.pos, r, tilt) : inspectPlace(ch, o.pos, yaw, (i === 0 ? [r, tilt[1]] : [tilt[0], r]) as [number, number])} />
                })()}
                {ch && sm ? (active === ch && ( // (a character's folder: its pose)
                  <div className="ch-panel">
                    <div className="ed-seg ch-stances" role="group" aria-label="Stance">
                      {STANCES.map((s) => <button key={s.id} className={stanceOf(sm.stance) === s.id ? 'on' : ''} title={s.hint} onClick={() => setStance(ch, s.id)}>{s.label}</button>)}
                    </div>
                  </div>
                )) : ch && pr ? (active === ch && ( // (a prop's folder: its size)
                  <div className="ch-panel">
                    <div className="ch-size">
                      {(['Width', 'Depth', 'Height'] as const).map((label, i) => (
                        <DistInput key={`${ch.id}${i}`} label={label} value={pr.size[i]} onChange={(m) => setPropSize(ch, i, m)} />
                      ))}
                    </div>
                  </div>
                )) : ch && st ? (
                  <div className="ch-panel">
                    {active !== ch && hasScene && <DepthBox key={active.id} value={active.depth} picking={picking === 'depth'} onPick={() => setPicking((x) => (x === 'depth' ? false : 'depth'))}
                      onStart={() => pushUndo('Layer depth')} onChange={(m) => setDepth(active, m)} />}
                  </div>
                ) : hasScene && <DepthBox key={active.id} value={active.depth} picking={picking === 'depth'} onPick={() => setPicking((x) => (x === 'depth' ? false : 'depth'))}
                  onStart={() => pushUndo('Layer depth')} onChange={(m) => setDepth(active, m)} />}
              </div>
            )
          })()}
        </section>
        )}
        {<>
          <Splitter axis="y" className="ed-split-assets" value={assetsH} min={90} max={() => window.innerHeight - 300} def={240} sign={-1} onChange={setAssetsH} />
          <AssetsPanel assets={assets} openId={win?.asset.id ?? null} picked={nav?.where === 'assets' ? nav.id : null}
            onPick={pickAsset} onImport={importAssets} onMenu={assetMenu} onNewChar={newCharacter} onRename={renameAsset} />
        </>}
      </aside>}

      <Timeline onRename={renameFrameId} project={project} openId={doc?.id} picked={nav?.where === 'timeline' ? nav.index : null} onPick={pickTimeline} onAsset={addAssetToFrame}
        onChange={(t) => { setTimeline(t); if (nav?.where === 'timeline') setNav(null) }} onAddFrame={addToTimeline} onArchive={archiveFrame}
        onMenu={frameMenu} onDuration={setDuration} onPlay={playTimeline} drawing={tab === 'board'}
        onion={onion} onOnion={setOnion}
        onNew={() => newFrame().catch((e) => setStatus(`Could not make a frame: ${(e as Error).message}`))} onImport={importFiles}
        dupName={doc?.kind === 'frames' ? doc.name : null}
        onDuplicate={() => doc?.kind === 'frames' && duplicateFrame(doc.id, true).catch((e) => setStatus(`Could not duplicate: ${(e as Error).message}`))}
        onDelete={() => doc?.kind === 'frames' && deleteFrame(doc.id)} onArchived={() => setArchive(true)} />
      {/* (the edges between the panels: grid items over the panels' edges) */}
      <Splitter axis="x" className="ed-split-tools" value={camW} min={150} max={520} def={272} sign={1} onChange={setCamW} />
      {tab !== 'preview' && <Splitter axis="x" className="ed-split-right" value={rightW} min={230} max={620} def={300} sign={-1} onChange={setRightW} />}
      <Splitter axis="y" className="ed-split-timeline" value={timelineH} min={104} max={() => window.innerHeight - 260} def={150} sign={-1} onChange={setTimelineH} />
      {archive && project && (
        <ArchiveDialog frames={project.frames.filter((f) => !project.timeline.includes(f.id))}
          openName={doc?.kind === 'frames' && project.timeline.includes(doc.id) ? short(doc.name, 22) : null}
          onAdd={unarchive} onOpen={(id) => { setArchive(false); pickFrame(id) }} onDelete={deleteFrame} onClose={() => setArchive(false)} />
      )}

      {adjust && doc && (
        <div className="am">
          <div className="am-box" role="dialog" aria-label={`Adjust ${adjust.target.name}`}>
            <header className="am-head">
              <b>{ADJUSTMENTS.find((x) => x.kind === adjust.kind)?.label ?? 'Adjust'}</b>
              <span className="am-badge">{adjust.target.name} in “{short(doc.name, 24)}”</span>
              <span className="am-spacer" />
              <button className="ed-icon am-close" onClick={cancelAdjust} title="Cancel (Esc): the layer stays as it was"><X size={18} /></button>
            </header>
            <div className="am-body">
              <aside className="ed-options am-left">
                <AdjustPanel key={`${adjust.kind}|${adjust.target.layer.id}`} kind={adjust.kind} target={adjust.target}
                  onPreview={setPreview} onApply={applyAdjust} onCancel={cancelAdjust} />
              </aside>
              <section className="am-center"><div className="am-view">
                <AdjustPreview doc={doc} layerId={adjust.target.layer.id} preview={preview} />
              </div></section>
            </div>
          </div>
        </div>
      )}
      {win && (
        <AssetWindow open={win} frame={{ width: project.frameWidth, height: project.frameHeight }}
          target={doc?.kind === 'frames' ? `“${short(doc.name, 24)}”` : 'a new frame'}
          assetImage={(id) => assetImage(id)} onAdd={addSmart} onSaveModel={saveModel} onStatus={setStatus}
          onClose={closeWin} onFocus={() => setWinFocus(true)} />
      )}
      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
      {about && <About onClose={() => setAbout(false)} onUpdates={desktopApp() ? () => { setAbout(false); setUpdates(true) } : undefined} />}
      {updates && <Updates onClose={() => setUpdates(false)} />}
      {filtering && doc && active && <Filters doc={doc} layer={active} selection={selection} onClose={() => setFiltering(false)}
        onCopy={(canvas, x, y, name) => setClip({ canvas, x, y, name })}
        onApply={(l, canvas, label) => {
          setFiltering(false)
          if (!docRef.current?.layers.includes(l)) return setStatus('The layer is gone: nothing was changed')
          pushUndo(short(label, 40))
          l.canvas = canvas
          changed(l)
          setStatus(`${short(label, 40)}: applied to "${short(l.name, 24)}". Ctrl+Z undoes it`)
        }} />}
      {scaleDlg && <ModelScaleDialog asset={scaleDlg.asset} assets={assets} frames={scaleDlg.docs.length} first={scaleDlg.first}
        onSave={(k) => saveScale(scaleDlg.asset, k, scaleDlg.docs)} onClose={() => setScaleDlg(null)} />}
      {projDlg && <ProjectDialog title={project.title} file={project.file} units={project.units === 'ft' ? 'ft' : 'm'}
        width={project.frameWidth} height={project.frameHeight} frames={project.frames.length}
        onSave={saveProject} onReveal={() => api.reveal(project.slug)} onClose={() => setProjDlg(false)} onBeta={() => { redrawAfterBeta(); bump() }} />}

      {player !== null && <Player key={standIns} project={project} assets={assetsRef.current} startAt={player} playSignal={1}
        mode={(store.get(PREVIEW_MODE) as PreviewMode) || 'animatic'} onMode={(m) => store.set(PREVIEW_MODE, m)} onClose={() => setPlayer(null)} getDoc={playDoc} />}
      {exporting && <ExportDialog project={project} onClose={() => setExporting(false)} getDoc={playDoc} />}
      {delAsk && (
        <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) setDelAsk(null) }}>
          <div className="ed-dialog" onKeyDown={(e) => { if (e.key === 'Escape') setDelAsk(null) }}>
            <h3>Delete “{delAsk.name}”?</h3>
            <div className="ed-dialog-preview"><img src={delAsk.url} alt="" draggable={false} /></div>
            <p>It is removed from Project assets and moved to the project's .trash folder. Layers already made from it stay in their frames.</p>
            <div className="ed-dialog-btns">
              <button className="danger" autoFocus onClick={() => deleteAsset(delAsk)}><Trash2 size={14} /> Delete asset</button>
              <button onClick={() => setDelAsk(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {ask && (
        <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) { setAsk(null); ask.dismiss?.() } }}>
          <div className="ed-dialog" onKeyDown={(e) => { if (e.key === 'Escape') { setAsk(null); ask.dismiss?.() } }}>
            <h3>{ask.title}</h3>
            <p>{ask.text}</p>
            <div className="ed-dialog-btns">
              {ask.buttons.map((b, i) => (
                <button key={i} className={b.danger ? 'danger' : b.primary ? 'primary' : ''} autoFocus={i === 0} onClick={() => { setAsk(null); b.run() }}>{b.label}</button>
              ))}
            </div>
          </div>
        </div>
      )}
      {charDlg && (
        <CharacterDialog key={charDlg.asset?.id ?? 'new'} title={charDlg.asset ? `Character: ${charDlg.asset.name}` : 'New character'}
          name={charDlg.name} spec={charDlg.spec} onClose={() => setCharDlg(null)}
          onSave={(n, sp, tile) => { saveCharacter(charDlg.asset, n, sp, tile).catch((e) => setStatus(`Could not save the character: ${(e as Error).message}`)) }} />
      )}

      {dupAsk && (() => {
        const f = project?.frames.find((x) => x.id === dupAsk.frameId)
        const shot = (project?.timeline.indexOf(dupAsk.frameId) ?? -1) + 1
        return (
          <div className="ed-modal" onClick={() => setDupAsk(null)}>
            <div className="ed-dialog" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') setDupAsk(null) }}>
              <h3>"{f?.name}" is already on the timeline</h3>
              <p>It is shot {shot}. A frame can be on the timeline only once, so that editing one shot never changes another.</p>
              <div className="ed-dialog-btns">
                <button className="primary" autoFocus onClick={() => resolveDup('duplicate')}><Copy size={14} /> Duplicate as a new frame</button>
                <button onClick={() => resolveDup('move')}>Move shot {shot} here</button>
                <button onClick={() => setDupAsk(null)}>Cancel</button>
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
}

// --- small parts ---------------------------------------------------------------------------------------------------------

/** Our own right-click menu (the browser's is replaced on frames and assets). */
function ContextMenu({ menu, onClose }: { menu: Menu; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x: menu.x, y: menu.y })
  useEffect(() => {
    const r = ref.current!.getBoundingClientRect()
    setPos({ x: Math.min(menu.x, window.innerWidth - r.width - 4), y: Math.min(menu.y, window.innerHeight - r.height - 4) })
    const away = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('wheel', onClose, true)
    window.addEventListener('blur', onClose)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('wheel', onClose, true)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('keydown', key, true)
    }
  }, [menu, onClose])
  return (
    <div className="ed-menu" ref={ref} style={{ left: pos.x, top: pos.y }} role="menu" onContextMenu={(e) => e.preventDefault()}>
      {menu.title && <div className="ed-menu-title">{menu.title}</div>}
      {menu.items.map((it) => (
        <button key={it.label} role="menuitem" className={it.danger ? 'danger' : ''} disabled={it.disabled}
          onClick={() => { onClose(); it.run() }}>
          <span className="ed-menu-icon">{it.icon}</span>{it.label}
        </button>
      ))}
    </div>
  )
}

/** The project's assets as a table: each a 2D picture or a 3D file. A click opens it in the asset window; a 2D one
 *  can also be dragged onto a frame as it is. */
function AssetsPanel({ assets, openId, picked, onPick, onImport, onMenu, onNewChar, onRename }: {
  assets: Asset[]; openId: string | null; picked: string | null; onPick: (id: string) => void; onRename: (id: string, name: string) => void
  onImport: (f: FileList | File[]) => void; onMenu: (e: React.MouseEvent, a: Asset) => void; onNewChar: () => void
}) {
  const [over, setOver] = useState(false)
  return (
    <section className={`ed-panel ed-assets ${over ? 'drop' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); if (e.dataTransfer.files.length) { e.preventDefault(); onImport(e.dataTransfer.files) } }}>
      <div className="ed-panel-head">
        <span>Project assets <em>{assets.length}</em></span>
        <button className="ed-icon" onClick={onNewChar} title="Add a character: a name, height and colour (a stand-in to drop into frames)"><UserPlus size={15} /></button>
        <label className="ed-icon" title="Import pictures (PNG, JPEG) or 3D files (GLB; glTF with its .bin and textures; .blend), or drop them here">
          <ImagePlus size={15} /><input type="file" accept="image/png,image/jpeg,.glb,.gltf,.bin,.blend,model/gltf-binary" multiple hidden
            onChange={(e) => { if (e.target.files) onImport(e.target.files); e.target.value = '' }} />
        </label>
      </div>
      <div className="ed-asset-grid ed-asset-table" role="table">
        {assets.map((a) => (
          <div key={a.id} role="row" className={`ed-asset ${a.id === openId ? 'open' : ''} ${a.id === picked ? 'picked' : ''}`} data-id={a.id}
            draggable title={a.character ? `${a.name}: a character, ${fmtDist(a.character.height)} tall. Drag it onto a frame; click to change it`
              : a.model ? `${a.name}: 3D. Drag it onto a frame (or right-click: Add) to add it as a set piece` : `${a.name}: 2D, ${a.width} × ${a.height}. Click to place it; or drag it onto a frame`}
            onDragStart={(e) => { e.dataTransfer.setData('text/asset-id', a.id); e.dataTransfer.effectAllowed = 'copy' }}
            onClick={() => onPick(a.id)} onContextMenu={(e) => onMenu(e, a)}>
            <div className="ed-asset-img"><img src={a.url} alt="" draggable={false} /></div>
            <InlineName className="ed-asset-name" name={a.name} onRename={(n) => onRename(a.id, n)} />
            <span className={`ed-asset-kind ${a.character ? 'kc' : a.model ? 'k3' : 'k2'}`}>{a.character ? 'Char' : a.model ? '3D' : '2D'}</span>
          </div>
        ))}
        {!assets.length && <div className="ed-assets-empty">Drop pictures (characters, places) or 3D files (GLB, glTF, .blend) here</div>}
      </div>
    </section>
  )
}

function ToolButton({ on, onClick, label, children }: { on: boolean; onClick: () => void; label: string; children: React.ReactNode }) {
  return <button className={`ed-tool ${on ? 'on' : ''}`} onClick={onClick} title={label} aria-label={label} aria-pressed={on}>{children}</button>
}

function Slider({ label, value, min, max, unit, onChange }: { label: string; value: number; min: number; max: number; unit: string; onChange: (v: number) => void }) {
  return (
    <label className="ed-slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <input type="number" min={min} max={max} value={value} onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))} />
      <em>{unit}</em>
    </label>
  )
}

/** What a smart layer's own picture is called in its folder. */
const standInName = (g: Layer) => (g.smart?.kind === 'set' ? '3D model' : g.smart?.kind === 'prop' ? 'Box' : 'Stand-in')
function LayerRow({ layer, active, live, dropMark, folderHidden, onSelect, onToggle, onRename, onDragOverRow, onDrop, onAsset, onDragEnd, onStandIn }: {
  onStandIn?: () => void // (a character's, prop's or set piece's folder) its stand-in shown or not: a checkbox on its row
  layer: Layer; active: boolean; version: number; dropMark: 'above' | 'below' | null; onSelect: () => void; onToggle: () => void
  folderHidden?: boolean // (its eye is on, but a folder it is in is hidden)
  live?: boolean // the smart scene, open in the scene editor
  onRename: (n: string) => void; onDragOverRow: (above: boolean) => void; onDrop: (dragId: string) => void
  onAsset: (assetId: string, above: boolean) => void; onDragEnd: () => void
}) {
  const [editing, setEditing] = useState(false)
  const thumb = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = thumb.current!
    const x = ctx2d(c)
    x.clearRect(0, 0, c.width, c.height)
    const s = Math.min(c.width / layer.canvas.width, c.height / layer.canvas.height)
    x.drawImage(layer.canvas, (c.width - layer.canvas.width * s) / 2, (c.height - layer.canvas.height * s) / 2, layer.canvas.width * s, layer.canvas.height * s)
  })
  return (
    <li className={`ed-layer ${active ? 'on' : ''} ${layer.visible && !folderHidden ? '' : 'hidden'} ${dropMark ? `drop-${dropMark}` : ''} ${layer.scene ? 'scene' : ''} ${live ? 'live' : ''} ${layer.parent ? 'nested' : ''} ${layer.of ? 'tone' : ''}`}
      onClick={onSelect} draggable={!layer.scene}
      onDragStart={(e) => { e.dataTransfer.setData('text/layer-id', layer.id); e.dataTransfer.effectAllowed = 'move' }}
      onDragOver={(e) => {
        const asset = e.dataTransfer.types.includes('text/asset-id')
        if (!e.dataTransfer.types.includes('text/layer-id') && !asset) return
        e.preventDefault()
        e.dataTransfer.dropEffect = asset ? 'copy' : 'move'
        const r = e.currentTarget.getBoundingClientRect()
        onDragOverRow(e.clientY < r.top + r.height / 2)
      }}
      onDrop={(e) => {
        e.preventDefault()
        const asset = e.dataTransfer.getData('text/asset-id')
        if (asset) { const r = e.currentTarget.getBoundingClientRect(); return onAsset(asset, e.clientY < r.top + r.height / 2) }
        const id = e.dataTransfer.getData('text/layer-id')
        if (id) onDrop(id)
      }}
      onDragEnd={onDragEnd}
      title={layer.scene ? `Smart scene${layer.note ? `: ${layer.note}` : ''}. Click to edit it (camera, objects, look) in the main view`
        : layer.note ? `Made by: ${layer.note}` : undefined}>
      <button className="ed-eye" onClick={(e) => { e.stopPropagation(); onToggle() }} title={layer.visible ? 'Hide' : 'Show'}>
        {layer.visible ? <Eye size={14} /> : <EyeOff size={14} />}
      </button>
      <canvas ref={thumb} width={44} height={28} className="ed-layer-thumb" />
      {editing
        ? <input autoFocus defaultValue={layer.name} onClick={(e) => e.stopPropagation()}
            onBlur={(e) => { setEditing(false); if (e.target.value.trim()) onRename(e.target.value.trim()) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur() }} />
        : layer.scene ? <span className="ed-scene-name">3D view{layer.note ? <em> · {layer.note}</em> : null}</span>
        : <span onDoubleClick={() => setEditing(true)}>{layer.name}</span>}
      {layer.smart && <span className={`ed-layer-smart k${layer.smart.kind}`} title={layer.scene
        ? 'The frame\'s 3D view: click for the camera' : layer.smart.kind === 'char' ? 'Character: click to move or turn them in 3D; draw on them to sketch'
        : layer.smart.kind === 'prop' ? 'Prop: click to move or turn it in 3D; draw on it'
        : layer.smart.kind === 'set' ? 'Set piece: click to move or turn it in 3D (or type its place in its panel); draw on it'
        : 'Placed picture: click to place it again'}>{layer.smart.kind === '3d' ? '3D' : layer.smart.kind === 'char' ? 'Char' : layer.smart.kind === 'prop' ? 'Prop' : layer.smart.kind === 'set' ? 'Set' : '2D'}</span>}
      {onStandIn && (() => {
        const what = standInName(layer).toLowerCase(), on = layer.standIn !== false
        return (
          <label className="ed-standin-check" onClick={(e) => e.stopPropagation()}
            title={`${on ? 'Hide' : 'Show'} ${layer.name}'s ${what} (${layer.smart?.kind === 'set' ? 'the set itself' : 'the 3D stand-in'}); the drawings in the folder stay`}>
            <input type="checkbox" checked={on} onChange={onStandIn} aria-label={`Show the ${what}`} />
            {layer.smart?.kind === 'set' ? <Box size={13} /> : <PersonStanding size={13} />}
          </label>
        )
      })()}
    </li>
  )
}

/** Drop target for an asset dragged from Project assets onto a frame's thumbnail (lit while it is over it). */
function useAssetDrop(onAsset?: (assetId: string) => void) {
  const [hot, setHot] = useState(false)
  const has = (e: React.DragEvent) => !!onAsset && e.dataTransfer.types.includes('text/asset-id')
  return {
    hot,
    props: {
      onDragOver: (e: React.DragEvent) => { if (has(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setHot(true) } },
      onDragLeave: () => setHot(false),
      onDrop: (e: React.DragEvent) => {
        setHot(false)
        const id = e.dataTransfer.getData('text/asset-id')
        if (id && onAsset) { e.preventDefault(); e.stopPropagation(); onAsset(id) }
      },
    },
  }
}

/** A shot on the timeline; an asset dropped on it is added to that frame as a layer. */
function Clip({ id, open, picked, skin, onAsset, children, ...rest }: {
  id: string; open: boolean; picked: boolean; skin: 'prev' | 'next' | null; onAsset: (frameId: string, assetId: string) => void; children: React.ReactNode
  onDragStart: (e: React.DragEvent) => void; onClick: () => void; onContextMenu: (e: React.MouseEvent) => void
  onKeyDown: (e: React.KeyboardEvent) => void
}) {
  const drop = useAssetDrop((a) => onAsset(id, a))
  return (
    <figure className={`ed-clip ${open ? 'open' : ''} ${picked ? 'picked' : ''} ${drop.hot ? 'asset-over' : ''} ${skin ? `onion-${skin}` : ''}`} draggable tabIndex={0}
      title={skin ? `Onion skin: the frame ${skin === 'prev' ? 'before' : 'after'}, shown ${skin === 'prev' ? 'red' : 'green'} over the open frame` : undefined}
      {...rest} {...drop.props}>
      {children}
    </figure>
  )
}

/** A shot's duration on its timeline clip: click to type seconds. */
function Duration({ seconds, onChange }: { seconds: number; onChange: (s: number) => void }) {
  const [editing, setEditing] = useState(false)
  const label = `${seconds.toFixed(2).replace(/\.?0+$/, '')}s`
  if (editing) {
    return <input className="ed-dur" autoFocus type="number" min={0.1} max={60} step={0.1} defaultValue={seconds}
      onClick={(e) => e.stopPropagation()} onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') setEditing(false)
      }}
      onBlur={(e) => { setEditing(false); const v = parseFloat(e.target.value); if (v > 0 && v !== seconds) onChange(v) }} />
  }
  return (
    <button className="ed-dur" title="Shot length in the animatic: click to change"
      onClick={(e) => { e.stopPropagation(); setEditing(true) }}>
      {label}
    </button>
  )
}

/** How many onion skins one way (1 to 9). */
function OnionCount({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  return <input className="ed-onion-n" type="number" min={1} max={9} step={1} value={value} aria-label={label} title={`${label} (how many frames)`}
    onChange={(e) => { const n = Math.round(Number(e.target.value)); if (n >= 1 && n <= 9) onChange(n) }} />
}
type OnionState = { prev: boolean; next: boolean; opacity: number; before: number; after: number } // (before, after: how many frames each way)
function Timeline({ project, openId, picked, onPick, onChange, onAddFrame, onArchive, onMenu, onDuration, onPlay, drawing, onAsset, onion, onOnion,
  onNew, onImport, dupName, onDuplicate, onDelete, onArchived, onRename }: {
  onRename: (id: string, name: string) => void
  onion: OnionState; onOnion: (o: Partial<OnionState>) => void
  onArchive: (id: string) => void; onNew: () => void; onImport: (f: FileList | File[]) => void
  dupName: string | null; onDuplicate: () => void; onDelete: () => void; onArchived: () => void
  project: Project | null; openId?: string; picked: number | null; onPick: (i: number) => void; onChange: (t: string[]) => void
  onAddFrame: (frameId: string, at: number) => void; onMenu: (e: React.MouseEvent, id: string) => void
  onDuration: (id: string, seconds: number) => void; onPlay: () => void; drawing: boolean; onAsset: (frameId: string, assetId: string) => void
}) {
  const [insertAt, setInsertAt] = useState<number | null>(null)
  const strip = useRef<HTMLDivElement>(null)
  const frames = new Map(project?.frames.map((f) => [f.id, f]))
  const timeline = project?.timeline ?? []
  const at = openId ? timeline.indexOf(openId) : -1
  const skinOf = (i: number) => (at < 0 ? null : onion.prev && i < at && i >= at - onion.before ? 'prev' : onion.next && i > at && i <= at + onion.after ? 'next' : null)

  const indexAt = (clientX: number) => {
    const items = Array.from(strip.current?.querySelectorAll<HTMLElement>('.ed-clip') ?? [])
    const i = items.findIndex((el) => { const r = el.getBoundingClientRect(); return clientX < r.left + r.width / 2 })
    return i < 0 ? items.length : i
  }
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    const at = insertAt ?? timeline.length
    setInsertAt(null)
    const next = [...timeline]
    const fromIdx = e.dataTransfer.getData('text/timeline-index')
    const frameId = e.dataTransfer.getData('text/frame-id')
    if (fromIdx !== '') {
      const i = Number(fromIdx)
      const [id] = next.splice(i, 1)
      next.splice(at > i ? at - 1 : at, 0, id)
    } else if (frameId) return onAddFrame(frameId, at)
    else return
    onChange(next)
  }
  const remove = (i: number) => onArchive(timeline[i])
  const archived = (project?.frames.length ?? 0) - timeline.length
  const [files, setFiles] = useState(false) // (pictures dragged over: they become frames)
  // the thumbnails as tall as the strip lets them be (less the caption), each the shape of its frame
  // (from the strip's whole height less a scrollbar, there or not: sized from the room the scrollbar leaves, they grew
  // until it came, shrank until it went, and flickered)
  const stripSize = useSize(strip)
  const thumbH = Math.max(36, (strip.current?.offsetHeight ?? stripSize.h) - scrollbarH() - 12 - 22 - 4)

  return (
    <section className="ed-timeline">
      <div className="ed-panel-head">
        <span>Timeline <em>{timeline.length} shot{timeline.length === 1 ? '' : 's'}{project && timeline.length ? ` · ${fmtTime(runtime(project))}` : ''}</em></span>
        <span className="ed-tl-tools">
          <button className="ed-icon" onClick={onNew} disabled={!project} title="New frame, after the open one"><FilePlus2 size={15} /></button>
          <button className="ed-icon" onClick={onDuplicate} disabled={!dupName} title={dupName ? `Duplicate “${dupName}” (the copy is next, and opens)` : 'Duplicate: open a frame first'}><DuplicateIcon size={15} /></button>
          <label className="ed-icon" title="Import pictures as frames, after the open one (or drop them on the timeline)">
            <ImagePlus size={15} /><input type="file" accept="image/png,image/jpeg" multiple hidden onChange={(e) => { if (e.target.files) onImport(e.target.files); e.target.value = '' }} />
          </label>
          <button className="ed-icon" onClick={onDelete} disabled={!dupName} title={dupName ? `Delete “${dupName}” (moves it to the project's .trash folder)` : 'Delete: open a frame first'}><Trash2 size={14} /></button>
          <button className="ed-btn ed-archived" onClick={onArchived} disabled={!project} title="The frames off the timeline: find them, and put them back">
            <Archive size={14} /> Archived{archived > 0 ? <em>{archived}</em> : null}</button>
        </span>
        <span className="ed-hint">Click to open · ← → scrub · drag to reorder · Delete archives · click a length to change it</span>
        {<span className="ed-onion" style={drawing ? undefined : { visibility: 'hidden' }} title="Onion skins: the frames either side of the open one on the timeline, shown see-through over it (the further, the fainter)">
          <OnionCount value={onion.before} onChange={(n) => onOnion({ before: n, prev: true })} label="Onion skins before" />
          <button className={`ed-btn ed-onion-prev ${onion.prev ? 'on' : ''}`} aria-pressed={onion.prev} onClick={() => onOnion({ prev: !onion.prev })}
            title={`Onion skins of the ${onion.before === 1 ? 'frame' : `${onion.before} frames`} before (red)`}>◀ Onion</button>
          <button className={`ed-btn ed-onion-next ${onion.next ? 'on' : ''}`} aria-pressed={onion.next} onClick={() => onOnion({ next: !onion.next })}
            title={`Onion skins of the ${onion.after === 1 ? 'frame' : `${onion.after} frames`} after (green)`}>Onion ▶</button>
          <OnionCount value={onion.after} onChange={(n) => onOnion({ after: n, next: true })} label="Onion skins after" />
        </span>}
        <button className="ed-btn ed-play" onClick={onPlay} disabled={!timeline.length} title="Play the timeline in Preview (animatic or previz, whichever you used last)">
          <Play size={14} /> Play
        </button>
      </div>
      <div className={`ed-strip ${files ? 'drop' : ''}`} ref={strip} style={{ '--th': `${thumbH}px` } as React.CSSProperties}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setFiles(true); return }
          if (!e.dataTransfer.types.includes('text/frame-id') && !e.dataTransfer.types.includes('text/timeline-index')) return
          e.preventDefault()
          setInsertAt(indexAt(e.clientX))
        }}
        onDragLeave={(e) => { if (!strip.current?.contains(e.relatedTarget as Node)) { setInsertAt(null); setFiles(false) } }}
        onDrop={(e) => { setFiles(false); if (e.dataTransfer.files.length) { e.preventDefault(); setInsertAt(null); return onImport(e.dataTransfer.files) } onDrop(e) }}>
        {timeline.map((id, i) => {
          const f = frames.get(id)
          return (
            <div key={`${id}-${i}`} className="ed-clip-wrap" style={{ '--r': f && f.width && f.height ? f.width / f.height : 16 / 9 } as React.CSSProperties}>
              {insertAt === i && <div className="ed-insert" />}
              <Clip id={id} open={id === openId} picked={picked === i} skin={skinOf(i)} onAsset={onAsset}
                onDragStart={(e) => { e.dataTransfer.setData('text/timeline-index', String(i)); e.dataTransfer.effectAllowed = 'move' }}
                onClick={() => onPick(i)} onContextMenu={(e) => onMenu(e, id)}
                onKeyDown={(e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.stopPropagation(); remove(i) } }}>
                <div className="ed-clip-img">
                  {f?.thumb && <img src={f.thumb} alt="" draggable={false} />}
                </div>
                <figcaption><b>{i + 1}</b> {f ? <InlineName name={f.name} onRename={(n) => onRename(id, n)} title={`${f.name} (double-click to rename)`} /> : <span>(missing)</span>}
                  <Duration seconds={project?.durations[id] ?? 2} onChange={(s) => onDuration(id, s)} /></figcaption>
                <button className="ed-clip-x" onClick={(e) => { e.stopPropagation(); remove(i) }} title="Archive: off the timeline (Archived… brings it back)"><X size={11} /></button>
              </Clip>
            </div>
          )
        })}
        {insertAt === timeline.length && <div className="ed-insert" />}
        {!timeline.length && <div className="ed-strip-empty">{archived ? 'No frames on the timeline: New frame, or bring some back from Archived…' : 'New frame (or drop pictures here) to start the board'}</div>}
      </div>
    </section>
  )
}

/** Something slow is under way: a card over the work that says what, what it is doing now, and for how long. */
function BusyCard({ label, stage }: { label: string; stage: string }) {
  const [t0] = useState(() => performance.now())
  const [, tick] = useState(0)
  useEffect(() => { const t = window.setInterval(() => tick((n) => n + 1), 1000); return () => window.clearInterval(t) }, [])
  return (
    <div className="ed-busy" role="status" aria-live="polite">
      <Loader2 size={18} className="ed-spin" />
      <div>
        <b>{label}</b>
        {stage && <span>{stage}</span>}
      </div>
      <em>{Math.round((performance.now() - t0) / 1000)} s</em>
    </div>
  )
}

/** An adjustment's preview in its modal: the frame as it would be, the layer replaced by the result (white paper). */
function AdjustPreview({ doc, layerId, preview }: { doc: FrameDoc; layerId: string; preview: Preview | null }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!
    c.width = doc.width
    c.height = doc.height
    const x = ctx2d(c)
    x.setTransform(1, 0, 0, 1, 0, 0)
    x.globalAlpha = 1
    x.fillStyle = '#ffffff'
    x.fillRect(0, 0, c.width, c.height)
    for (const l of doc.layers) {
      if (!shown(l, doc.layers)) continue
      const sub = l.id === layerId && preview
      const m = sub ? preview.matrix : l.matrix
      x.globalAlpha = l.opacity
      x.setTransform(m[0], m[1], m[2], m[3], m[4], m[5])
      x.drawImage(sub ? preview.canvas : l.canvas, 0, 0)
    }
    x.setTransform(1, 0, 0, 1, 0, 0)
    x.globalAlpha = 1
  }, [doc, layerId, preview])
  return <div className="am-picture"><canvas ref={ref} /></div>
}

/** A brief flash over the panel Ctrl+V pastes into (Layers, the timeline, Project assets). */
const PASTE_PANEL: Record<PasteTo, string> = { layers: '.ed-layers', frames: '.ed-timeline', assets: '.ed-assets' }
function flashPanel(to: PasteTo) {
  const el = document.querySelector<HTMLElement>(PASTE_PANEL[to])
  if (!el) return
  el.classList.remove('ed-flash')
  void el.offsetWidth // (restarts the animation)
  el.classList.add('ed-flash')
  el.addEventListener('animationend', () => el.classList.remove('ed-flash'), { once: true })
}

/** A layer that is plain white paper all over (a new frame's Background): a 3D background goes above it. */
/** A layer as the project keeps it: its pixels only when they changed (the scene's distances with its picture). */
function layerJson(l: Layer): LayerJson {
  return { id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, matrix: l.matrix, note: l.note, smart: l.smart, depth: l.depth, parent: l.parent, of: l.of, plane: l.plane,
    ...(isGroup(l) ? { standIn: l.standIn !== false } : {}),
    image: l.dirty ? l.canvas.toDataURL('image/png') : undefined,
    ...(l.scene ? { scene: true, zimage: l.dirty && l.zbuf ? encodeZ(l.zbuf, l.canvas.width, l.canvas.height) : undefined } : {}),
  }
}

/** An older frame's 3D backgrounds become its smart scene: the one that showed (else the top one), at the bottom,
 *  whole; the hidden ones and a plain white background under it go. Its distances are worked out when it opens. */
function toScene(layers: Layer[]) {
  if (layers.some((l) => l.scene)) return
  const bgs = layers.filter((l) => l.smart?.kind === '3d')
  if (!bgs.length) return
  const keep = [...bgs].reverse().find((l) => l.visible) ?? bgs[bgs.length - 1]
  const below = layers.slice(0, layers.indexOf(keep))
  const rest = layers.filter((l) => l.smart?.kind !== '3d' && !(below.includes(l) && plainWhite(l)))
  Object.assign(keep, { scene: true, note: keep.name, name: 'Smart scene', visible: true, dirty: true, zbuf: undefined })
  layers.splice(0, layers.length, keep, ...rest)
}

const defaults = new WeakMap<Float32Array, number>()
/** A new drawn layer's depth: about where people stand (DEFAULT_DEPTH), nearer in a small set (in front of its far
 *  walls). */
function defaultDepth(sc: Layer) {
  const z = sc.zbuf
  if (!z) return DEFAULT_DEPTH
  let d = defaults.get(z)
  if (d === undefined) {
    const seen: number[] = []
    for (let i = 0; i < z.length; i += 61) if (Number.isFinite(z[i])) seen.push(z[i])
    seen.sort((a, b) => a - b)
    const far = seen.length ? seen[Math.floor(seen.length * 0.9)] : Infinity
    d = Math.max(0.3, Math.round(Math.min(DEFAULT_DEPTH, far * 0.6) * 10) / 10)
    defaults.set(z, d)
  }
  return d
}

/** A drawn layer's depth (shown in the project's units): type it, or drag across the box to move the layer nearer
 *  (left) or farther (right); the crosshair takes it from the scene (the next click in the frame). Empty: in front of
 *  everything. */
function DepthBox({ value, picking, onPick, onStart, onChange }: {
  value: number | undefined; picking: boolean; onPick: () => void; onStart: () => void; onChange: (m: number | undefined) => void
}) {
  const [text, setText] = useState<string | null>(null) // (while typing)
  const shown = value === undefined ? '' : editDist(value)
  const commit = () => {
    const t = text
    setText(null)
    if (t === null || t === shown) return
    if (!t.trim()) { if (value !== undefined) { onStart(); onChange(undefined) } return }
    const n = parseDist(t)
    if (!(n !== null && n > 0)) return
    const m = Math.round(n * 100) / 100
    if (m !== value) { onStart(); onChange(m) }
  }
  const scrub = (e: React.PointerEvent<HTMLInputElement>) => {
    if (e.button !== 0 || document.activeElement === e.currentTarget) return
    const el = e.currentTarget, x0 = e.clientX, v0 = value ?? DEFAULT_DEPTH
    let on = false
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0
      if (!on) {
        if (Math.abs(dx) < 4) return
        on = true
        onStart()
        el.blur()
        setText(null)
      }
      onChange(Math.round(Math.min(999, Math.max(0.1, v0 * Math.exp(dx * 0.006))) * 100) / 100)
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  return (
    <div className="ed-depth" title="How far the layer stands from the camera: the smart scene covers it wherever the scene is nearer. Type a distance, or drag across the box (left: nearer, right: farther). Empty: in front of everything">
      <span>Depth</span>
      <input type="text" value={text ?? shown} placeholder="front" onPointerDown={scrub}
        onFocus={() => setText(shown)} onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { setText(shown); e.currentTarget.blur() } }} />
      {units() === 'm' && <em>{unitLabel()}</em>}
      <button className={`ed-icon ${picking ? 'on' : ''}`} onClick={onPick}
        title={picking ? 'Click in the frame on something of the scene (Esc: cancel)' : 'Take the depth from the scene: click a wall, a pillar, furniture… in the frame; the layer goes just in front of it'}>
        <Crosshair size={14} /></button>
    </div>
  )
}

/** The middle of a scene's distances (m): a set's layers start there. */
function medianZ(z: Float32Array) {
  const seen: number[] = []
  for (let i = 0; i < z.length; i += 37) if (Number.isFinite(z[i])) seen.push(z[i])
  if (!seen.length) return DEFAULT_DEPTH
  seen.sort((a, b) => a - b)
  return Math.round(seen[Math.floor(seen.length / 2)] * 100) / 100
}

/** A distance typed in the project's units (5' 7", or 1.70 m). */
/** How tall a horizontal scrollbar is here (px; measured once). */
let sbH: number | undefined
function scrollbarH() {
  if (sbH === undefined) {
    const d = document.createElement('div')
    d.style.cssText = 'position:absolute;top:-999px;width:60px;height:60px;overflow:scroll'
    document.body.appendChild(d)
    sbH = d.offsetHeight - d.clientHeight
    d.remove()
  }
  return sbH
}

/** A tool key held longer than this (ms) springs back when let go; a quicker tap keeps the tool. */
const SPRING_MS = 250

/** A tilt as kept: none when the thing is upright (the gizmo's turns about the upright leave a hair of tilt). */
const tidyTilt = (t?: [number, number]): [number, number] | undefined =>
  t && (Math.abs(t[0]) > 1e-4 || Math.abs(t[1]) > 1e-4) ? [Math.round(t[0] * 1e5) / 1e5, Math.round(t[1] * 1e5) / 1e5] : undefined

/** A stand-in this near the floor (m) lands on it. */
const SNAP_FLOOR = 0.15
const snapFloor = (y: number, ground: number) => (Math.abs(y - ground) < SNAP_FLOOR ? ground : y)
const heightNote = (h: number) => (Math.abs(h) < 1e-4 ? 'on the floor' : h > 0 ? `${fmtDist(h)} above the floor` : `${fmtDist(-h)} below the floor`)

/** A set piece's, character's or prop's place and turn, typed: X, Y (up from the floor) and Z; turns about X, Y (the
 *  upright: which way it faces) and Z, in degrees. */
function Inspector3D({ pos, up, yaw, tilt, onPos, onRot }: {
  pos: V3; up: number; yaw: number; tilt: [number, number]; onPos: (i: 0 | 1 | 2, m: number) => void; onRot: (i: 0 | 1 | 2, rad: number) => void
}) {
  const rot = [tilt[0], yaw, tilt[1]]
  return (
    <div className="ch-inspect">
      <div className="ch-inspect-row"><span className="ch-inspect-label">Position</span>
        <div className="ch-size">
          <DistInput label="X" value={pos[0]} signed onChange={(m) => onPos(0, m)} />
          <DistInput label="Y (up)" value={up} signed onChange={(m) => onPos(1, m)} />
          <DistInput label="Z" value={pos[2]} signed onChange={(m) => onPos(2, m)} />
        </div>
      </div>
      <div className="ch-inspect-row"><span className="ch-inspect-label">Rotation</span>
        <div className="ch-size">
          {(['X', 'Y', 'Z'] as const).map((a, i) => (
            <DegInput key={a} label={a} rad={rot[i]} onChange={(r) => onRot(i as 0 | 1 | 2, r)} />
          ))}
        </div>
      </div>
    </div>
  )
}
/** An angle typed in degrees (shown from -180 to 180). */
function DegInput({ label, rad, onChange }: { label: string; rad: number; onChange: (rad: number) => void }) {
  const deg = (() => { let v = ((rad * 180) / Math.PI) % 360; if (v > 180) v -= 360; if (v <= -180) v += 360; return Math.round(v * 10) / 10 })()
  const [text, setText] = useState<string | null>(null)
  const commit = () => {
    const n = text === null ? NaN : Number(text.replace(/°/g, '').trim())
    setText(null)
    if (Number.isFinite(n) && Math.abs(n - deg) > 1e-3) onChange((n * Math.PI) / 180)
  }
  return (
    <label className="ch-dist"><span>{label}</span>
      <input type="text" inputMode="decimal" value={text ?? `${deg}°`} onFocus={(e) => { setText(String(deg)); e.currentTarget.select() }}
        onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { setText(null); e.currentTarget.blur() } }} />
    </label>
  )
}
function DistInput({ label, value, onChange, signed }: { label: string; value: number; onChange: (m: number) => void; signed?: boolean }) {
  const [text, setText] = useState<string | null>(null)
  const commit = () => {
    const t = (text ?? '').trim(), neg = signed && t.startsWith('-')
    const m0 = text === null ? null : parseDist(neg ? t.slice(1) : t), m = m0 === null ? null : neg ? -m0 : m0
    setText(null)
    if (m !== null && (signed || m > 0) && Math.abs(m - value) > 1e-4) onChange(Math.round(m * 1000) / 1000)
  }
  return (
    <label className="ch-dist"><span>{label}</span>
      <input type="text" value={text ?? editDist(value)} onFocus={(e) => { setText(editDist(value)); e.currentTarget.select() }}
        onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { setText(null); e.currentTarget.blur() } }} />
    </label>
  )
}

function plainWhite(l: Layer | undefined) {
  if (!l || l.smart || !l.visible) return false
  const c = newCanvas(48, 48)
  const x = ctx2d(c)
  x.drawImage(l.canvas, 0, 0, 48, 48)
  const d = x.getImageData(0, 0, 48, 48).data
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 250 || d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) return false
  return true
}

const bufferToBase64 = async (buf: ArrayBuffer) => {
  const url = await readFileAsDataUrl(new Blob([buf]))
  return url.slice(url.indexOf(',') + 1)
}
const base64ToBuffer = (b64: string) => {
  const bin = atob(b64)
  const u8 = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i)
  return u8.buffer
}
