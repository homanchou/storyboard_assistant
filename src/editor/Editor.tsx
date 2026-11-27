/**
 * Storyboard editor: a Photoshop-like work area for one frame at a time, with
 *   left    tools (picker / brush / eraser / dodge / burn / lasso), their options and the two colour swatches
 *   centre  the open frame (Workspace)
 *   right   layers, every frame in the project and the project assets (2D pictures, 3D files)
 *   bottom  the timeline: the frames picked for the animatic, in order
 * Frames are saved to the project folder as they change (server/editor-store.mjs).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Box, Brush as BrushIcon, ChevronDown as Caret, Copy, Eraser, Eye, EyeOff, FilePlus2, Film, FolderOpen, ImagePlus, Lasso, LogOut, MousePointer2,
  Info, Plus, RectangleHorizontal, Redo2, RotateCcw, SunMedium, Trash2, Undo2, Wand2, X, ArrowLeftRight, ChevronUp, ChevronDown, Loader2,
  Image as ImageIcon, Crosshair, Play } from 'lucide-react'
import AdjustPanel, { ADJUSTMENTS, type AdjKind, type Preview, type Target } from './Adjust'
import { api, readFileAsDataUrl, type Asset, type DocKind, type FrameInfo, type FrameJson, type FrameText, type LayerJson, type Project, type Smart3D, type SmartMeta } from './api'
import ShotNotes from './ShotNotes'
import { FrameShapeDialog, ratioText, refit, type Shape } from './FrameShape'
import AssetWindow, { type WindowOpen } from './AssetWindow'
import { bake, poseOf } from './cards'
import SceneEditor, { renderShot, type Shot } from './SceneEditor'
import { fmtDist, fromUnits, setUnits, toUnits, unitLabel } from './units'
import { gltfToGlb, modelTile } from './view3d'
import ProjectPicker from './ProjectPicker'
import ExportDialog, { fmtTime, runtime } from './ExportDialog'
import Player, { type PreviewMode } from './Preview'
import { store } from './AssetWindow'
import About from './About'
import { installPenDrag } from './penDrag'
import Filters from './Filters'
import {
  cloneLayer, composite, ctx2d, IDENTITY, imageData, loadImage, newCanvas, newLayer,
  polygonPath, uid, alphaBox, cloneCanvas, sceneOf, DEFAULT_DEPTH, encodeZ, decodeZ, sceneDepthAt, toFrameCanvas, type FrameDoc, type Layer, type Pt,
} from './doc'
import Workspace, { isPaintTool, type Tool } from './Workspace'
import { inkOnly, ONION_NEXT, ONION_PREV, sameCamera, tweenShot } from './tween'
import { BrushOptions, useBrushTools } from './BrushPanel'
import { Flame, SunDim } from 'lucide-react'
import './editor.css'

type Snapshot = { layers: Layer[]; activeId: string | null; label: string }
/** Copied pixels and where they were in their frame (frame px). */
type Clip = { canvas: HTMLCanvasElement; x: number; y: number; name: string }
/** Where Ctrl+V puts what was copied: the panel clicked last (the canvas counts as Layers). */
type PasteTo = 'layers' | 'frames' | 'assets'
const HISTORY = 40
const OPEN_PROJECT = 'storyboard.openProject' // (sessionStorage: this tab's project, so a reload stays in it)

const FRAME_SORT = 'storyboard.frameSort'
const ONION = 'storyboard.onion' // (localStorage: which onion skins show, and how strongly)

const short = (s: string, n = 28) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
/** A layer that is simply the whole picture: shown, opaque, untransformed, the picture's size. */
const isPlain = (l: Layer, w: number, h: number) =>
  l.visible && l.opacity === 1 && l.canvas.width === w && l.canvas.height === h && l.matrix.every((v, i) => v === IDENTITY[i])

type MenuItem = { label: string; icon?: React.ReactNode; run: () => void; danger?: boolean; disabled?: boolean }
type Menu = { x: number; y: number; title?: string; items: MenuItem[] }

type FrameSort ='created' | 'created-desc' | 'name' | 'name-desc'
const SORTS: { value: FrameSort; label: string }[] = [
  { value: 'created', label: 'Oldest first' },
  { value: 'created-desc', label: 'Newest first' },
  { value: 'name', label: 'Name A–Z' },
  { value: 'name-desc', label: 'Name Z–A' },
]
function sortFrames(frames: FrameInfo[], sort: FrameSort) {
  const byName = (a: FrameInfo, b: FrameInfo) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  const byCreated = (a: FrameInfo, b: FrameInfo) => (a.created || 0) - (b.created || 0)
  const out = frames.map((f, i) => ({ f, i }))
  out.sort((a, b) => {
    const c = sort.startsWith('name') ? byName(a.f, b.f) : byCreated(a.f, b.f)
    return (sort.endsWith('desc') ? -c : c) || a.i - b.i
  })
  return out.map((x) => x.f)
}

const PREVIEW_MODE = 'storyboard.preview' // (the Preview mode used last: the timeline's Play button opens it)

export default function Editor() {
  // --- project ----------------------------------------------------------------------------------------
  const [project, setProject] = useState<Project | null>(null)
  const [ready, setReady] = useState(false) // false while a reload reopens this tab's project (no picker flash)
  const [pickerError, setPickerError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [about, setAbout] = useState(false)
  const [filtering, setFiltering] = useState(false) // Image > Filters…
  const [shaping, setShaping] = useState(false) // Project > Frame shape…
  // the asset window (over the storyboard, which stays usable): a project asset to place in the open frame
  const [win, setWin] = useState<WindowOpen | null>(null)
  // the smart scene editor in place of the drawing tools and the frame: a frame's scene (live) or a 3D asset on its own
  const [stage, setStage] = useState<{ kind: 'frame'; docId: string } | { kind: 'asset'; assetId: string } | null>(null)
  const [picking, setPicking] = useState(false) // the next click in the frame sets the active layer's depth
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
  // which strip the arrow keys move through: the timeline (left/right scrubs) or the project frames grid
  const [nav, setNav] = useState<{ where: 'timeline'; index: number } | { where: 'frames' | 'assets'; id: string } | null>(null)
  const [assets, setAssets] = useState<Asset[]>([])
  const assetsRef = useRef(assets)
  assetsRef.current = assets
  const [menu, setMenu] = useState<Menu | null>(null)
  const [player, setPlayer] = useState<{ mode: PreviewMode; at: number } | null>(null) // Preview: the timeline played
  const closeMenu = useCallback(() => setMenu(null), [])
  const [delAsk, setDelAsk] = useState<Asset | null>(null)
  // a frame dropped on the timeline that is already on it: ask whether to duplicate it
  const [dupAsk, setDupAsk] = useState<{ frameId: string; at: number } | null>(null)
  const [sort, setSort] = useState<FrameSort>(() => (localStorage.getItem(FRAME_SORT) as FrameSort) || 'created')
  useEffect(() => { localStorage.setItem(FRAME_SORT, sort) }, [sort])
  const frames = sortFrames(project?.frames ?? [], sort)
  const framesRef = useRef(frames)
  framesRef.current = frames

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
          return { id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, matrix: l.matrix ?? [...IDENTITY], canvas, dirty: false,
            note: l.note, smart: l.smart, depth: l.depth, ...(l.scene === true ? { scene: true, zbuf } : {}) } as Layer
        }))
        if (kind === 'frames') toScene(layers)
        if (!layers.length) layers.push({ ...newLayer('Background', f.width, f.height, '#ffffff'), id: 'bg' })
        // an asset is one plain image: one made with several layers (or a moved one) is flattened, and saved so when opened
        if (kind === 'assets' && (layers.length > 1 || !isPlain(layers[0], f.width, f.height))) {
          const flat = composite({ id: f.id, kind, name: f.name, width: f.width, height: f.height, layers, activeId: null })
          layers.splice(0, layers.length, { id: 'bg', name: 'Image', visible: true, opacity: 1, matrix: [...IDENTITY], canvas: flat, dirty: true })
        }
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
      fillDepth(d)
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
    setSaveState('saving')
    try {
      const saved = await api.saveFrame(p.slug, body, thumb, d.kind)
      setSaveState(saveTimer.current ? 'unsaved' : 'saved')
      const thumbUrl = `/api/ed/file?slug=${encodeURIComponent(p.slug)}&path=${encodeURIComponent(`${d.kind}/${saved.id}/thumb.jpg`)}&v=${saved.updated}`
      const fresh = <T extends FrameInfo>(f: T): T => (f.id === saved.id ? { ...f, updated: saved.updated ?? Date.now(), thumb: thumbUrl } : f)
      if (d.kind === 'assets') setAssets((as) => as.map((a) => (a.id === saved.id ? { ...fresh(a), url: thumbUrl } : a)))
      else setProject((pr) => pr && { ...pr, frames: pr.frames.map(fresh) })
    } catch (e) {
      sent.forEach((l) => (l.dirty = true))
      setSaveState('error')
      setStatus(`Save failed: ${(e as Error).message}`)
    }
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
  const addLayer = () => {
    const d = docRef.current
    if (!d) return
    if (isAssetOpen()) return setStatus(NO_ASSET_LAYERS)
    pushUndo('New layer')
    const l = newLayer(`Layer ${d.layers.length}`, d.width, d.height)
    insertAbove(l, active)
    changed(l)
  }
  const duplicateLayer = () => {
    if (!active) return
    if (isAssetOpen()) return setStatus(NO_ASSET_LAYERS)
    pushUndo('Duplicate layer')
    const l = { ...cloneLayer(active), id: uid(), name: `${active.name} copy`, dirty: true }
    insertAbove(l, active)
    changed(l)
  }
  const deleteLayer = () => {
    const d = docRef.current
    if (!d || !active || (d.layers.length < 2 && !active.scene)) return
    pushUndo(active.scene ? 'Remove smart scene' : 'Delete layer')
    const i = d.layers.indexOf(active)
    d.layers.splice(i, 1)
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
    const i = d.layers.indexOf(active), j = i + dir
    if (j < 0 || j >= d.layers.length) return
    if (active.scene || d.layers[j].scene) return setStatus(SCENE_FIXED)
    pushUndo('Reorder layers')
    ;[d.layers[i], d.layers[j]] = [d.layers[j], d.layers[i]]
    changed()
  }
  /** Drop a dragged layer just above or below another (as the list shows them: top of the stack first). */
  const dropLayer = (dragId: string, targetId: string, above: boolean) => {
    const d = docRef.current
    if (!d || dragId === targetId) return
    const from = d.layers.findIndex((l) => l.id === dragId)
    if (from < 0) return
    const order = d.layers.filter((l) => l.id !== dragId)
    const t = order.findIndex((l) => l.id === targetId)
    if (t < 0) return
    const at = above ? t + 1 : t // d.layers is bottom first
    if (d.layers[from].scene || (order[0]?.scene && at === 0)) return setStatus(SCENE_FIXED)
    if (at === from) return
    pushUndo('Reorder layers')
    order.splice(at, 0, d.layers[from])
    d.layers = order
    changed()
  }
  const [layerDrop, setLayerDrop] = useState<{ id: string; above: boolean } | null>(null)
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
  }
  const resetTransform = () => {
    if (!active) return
    pushUndo('Reset transform')
    active.matrix = [...IDENTITY]
    changed(active, false)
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
   *  into the panel clicked last: Layers (or the canvas) a new layer, Project frames a new frame, Project assets an asset. */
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
  /** Play the timeline (Preview.tsx) from shot `at` (else the picked or open one); `mode` else the one used last. */
  const playTimeline = (mode?: PreviewMode, at?: number) => {
    const p = projectRef.current
    if (!p?.timeline.length) return
    const m = mode ?? ((store.get(PREVIEW_MODE) as PreviewMode) || 'animatic')
    const i = at ?? (nav?.where === 'timeline' ? nav.index : Math.max(0, p.timeline.indexOf(docRef.current?.id ?? '')))
    setPlayer({ mode: m, at: i })
  }
  const previewMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const none = !projectRef.current?.timeline.length
    setMenu({ x: r.left, y: r.bottom + 4, title: none ? 'Put frames on the timeline first' : 'Play the timeline', items: [
      { label: 'Animatic (each frame as drawn, held for its length)', icon: <Film size={14} />, disabled: none, run: () => playTimeline('animatic') },
      { label: 'Previz (the camera flies through the 3D sets)', icon: <Box size={14} />, disabled: none, run: () => playTimeline('previz') },
    ] })
  }
  const imageMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const d = docRef.current
    const layer = d?.layers.find((l) => l.id === d.activeId)
    const on = !d || !layer ? 'nothing (pick a layer)' : d.kind === 'assets' ? `asset “${short(d.name, 22)}”` : `layer “${short(layer.name, 22)}”`
    setMenu({ x: r.left, y: r.bottom + 4, title: adjust ? 'Apply or cancel the open adjustment first' : `Adjust ${on}`, items: [...ADJUSTMENTS.map((a) => ({
      label: a.label, icon: <SunMedium size={14} />, disabled: !layer || !!adjust, run: () => startAdjust(a.kind),
    })), { label: 'Filters… (blur, sharpen, hue, find edges…)', icon: <Wand2 size={14} />, disabled: !layer || !!adjust, run: () => setFiltering(true) }] })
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
    let last: FrameJson | null = null
    for (const f of Array.from(files).filter((f) => /image\/(png|jpeg)/.test(f.type))) {
      last = await api.addFrame(p.slug, { name: f.name.replace(/\.\w+$/, ''), image: await readFileAsDataUrl(f) })
    }
    if (last) {
      setProject(await api.project(p.slug))
      await openFrame(last.id)
    } else setStatus('Only PNG and JPEG images can be imported')
  }
  const newFrame = async () => {
    const p = projectRef.current, d = docRef.current
    if (!p) return
    const f = await api.addFrame(p.slug, { after: d?.kind === 'frames' ? d.id : undefined }) // (the project's frame size)
    setProject(await api.project(p.slug))
    await openFrame(f.id)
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
  const setTimeline = (timeline: string[]) => {
    const p = projectRef.current
    if (!p) return
    setProject({ ...p, timeline })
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
  /** A frame dragged from Project frames onto the timeline. Each frame is on the timeline at most once, so a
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

  /** A copy of a frame, listed after it in Project frames; copied from the timeline, it also goes on the
   *  timeline right after the original. */
  const duplicateFrame = async (id: string, onTimeline: boolean, open = false) => {
    const p = projectRef.current
    if (!p) return
    if (docRef.current?.id === id) await flushSave()
    const copy = await api.duplicateFrame(p.slug, id)
    const fresh = await api.project(p.slug)
    let t = fresh.timeline
    if (onTimeline) {
      t = [...t]
      t.splice(t.indexOf(id) + 1, 0, copy.id)
      await api.setTimeline(p.slug, t)
    }
    setProject({ ...fresh, timeline: t })
    projectRef.current = { ...fresh, timeline: t }
    loadDoc(p.slug, copy.id)
    if (open) pickFrame(copy.id)
    setStatus(`Duplicated as "${copy.name}"${onTimeline ? ', next on the timeline' : ''}${open ? ': the copy is open' : ''}`)
  }

  const frameMenu = (e: React.MouseEvent, id: string, onTimeline: boolean) => {
    e.preventDefault()
    const f = projectRef.current?.frames.find((x) => x.id === id)
    const t = projectRef.current?.timeline ?? [], i = t.indexOf(id)
    setMenu({ x: e.clientX, y: e.clientY, title: f?.name, items: [
      { label: 'Duplicate frame', icon: <Copy size={14} />, run: () => duplicateFrame(id, onTimeline) },
      ...(onTimeline ? tweenItems(id, i) : []),
      { label: 'Delete frame…', icon: <Trash2 size={14} />, danger: true, run: () => deleteFrame(id) },
    ] })
  }

  // --- onion skins: the timeline neighbours of the open frame, tinted, over it while drawing ------------------------------
  const [onion, setOnionState] = useState<{ prev: boolean; next: boolean; opacity: number }>(() => {
    try { return { prev: false, next: false, opacity: 0.35, ...JSON.parse(localStorage.getItem(ONION) || '{}') } } catch { return { prev: false, next: false, opacity: 0.35 } }
  })
  const setOnion = (o: Partial<typeof onion>) => setOnionState((was) => {
    const now = { ...was, ...o }
    try { localStorage.setItem(ONION, JSON.stringify(now)) } catch { /* not kept */ }
    return now
  })
  const tl = project?.timeline ?? []
  const at = doc ? tl.indexOf(doc.id) : -1
  const prevId = at > 0 ? tl[at - 1] : null, nextId = at >= 0 && at < tl.length - 1 ? tl[at + 1] : null
  const [skins, setSkins] = useState<{ skins: HTMLCanvasElement[]; opacity: number } | null>(null)
  const skinCache = useRef(new Map<string, HTMLCanvasElement>()) // (by frame, colour and save time)
  const onionKey = `${prevId}|${nextId}|${onion.prev}|${onion.next}|${project?.slug}|${stage ? 1 : 0}`
    + `|${[prevId, nextId].map((id) => project?.frames.find((f) => f.id === id)?.updated ?? 0).join()}`
  useEffect(() => {
    const p = projectRef.current
    const want = [onion.prev && prevId ? { id: prevId, color: ONION_PREV } : null, onion.next && nextId ? { id: nextId, color: ONION_NEXT } : null]
      .filter((x): x is { id: string; color: string } => !!x)
    if (!p || stage || !want.length) return setSkins(null)
    let gone = false
    Promise.all(want.map(async ({ id, color }) => {
      const upd = p.frames.find((f) => f.id === id)?.updated ?? 0
      const key = `${id}|${color}|${upd}`
      let c = skinCache.current.get(key)
      if (!c) {
        c = inkOnly(composite(await loadDoc(p.slug, id), { noScene: true }), color) // (the drawn layers only: the set is the open frame's)
        skinCache.current.set(key, c)
      }
      return c
    })).then((cs) => { if (!gone) setSkins({ skins: cs, opacity: onion.opacity }) }).catch(() => {})
    return () => { gone = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onionKey])
  useEffect(() => setSkins((s) => s && { ...s, opacity: onion.opacity }), [onion.opacity])

  // --- Insert tween: a new frame between two timeline frames, to draw the in-between on -----------------------------------
  const tweenItems = (id: string, i: number): MenuItem[] => {
    const t = projectRef.current?.timeline ?? []
    return [
      { label: 'Insert tween before', icon: <ArrowLeftRight size={14} />, disabled: i <= 0, run: () => insertTween(t[i - 1], id, false) },
      { label: 'Insert tween after', icon: <ArrowLeftRight size={14} />, disabled: i < 0 || i >= t.length - 1, run: () => insertTween(id, t[i + 1], false) },
      { label: 'Insert tween before, with AI guide', icon: <Wand2 size={14} />, disabled: i <= 0, run: () => insertTween(t[i - 1], id, true) },
      { label: 'Insert tween after, with AI guide', icon: <Wand2 size={14} />, disabled: i < 0 || i >= t.length - 1, run: () => insertTween(id, t[i + 1], true) },
    ]
  }
  const tweenMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const d = docRef.current, t = projectRef.current?.timeline ?? []
    const i = d ? t.indexOf(d.id) : -1
    setMenu({ x: r.left, y: r.bottom + 4, title: i < 0 ? 'Open a frame that is on the timeline' : `Tween with "${short(d!.name, 24)}"`,
      items: i < 0 ? [] : tweenItems(d!.id, i) })
  }
  /** A new frame between timeline frames a and b (a before b), opened, with both shown as onion skins. It starts as a
   *  copy of a: a's smart scene with the camera halfway to b's (the same 3D set), a's drawn layers kept but hidden (show
   *  the ones that do not move), and an empty "Tween" layer on top to draw on. `ai`: also a rough middle drawing from
   *  the local AI model (RIFE), see-through under "Tween", to draw over. */
  const insertTween = async (aId: string, bId: string, ai: boolean) => {
    const p = projectRef.current
    if (!p) return
    setBusy(ai ? 'Making the tween and its AI guide' : 'Making the tween')
    try {
      await flushSave()
      const [A, B] = await Promise.all([loadDoc(p.slug, aId), loadDoc(p.slug, bId)])
      const guide = ai ? await api.inbetween(
        composite(A, { noScene: true, background: '#ffffff' }).toDataURL('image/png'),
        composite(B, { noScene: true, background: '#ffffff' }).toDataURL('image/png'),
      ).then((r) => r.image, (e: Error) => { setStatus(`No AI guide: ${e.message}`); return null }) : null
      const copy = await api.duplicateFrame(p.slug, aId)
      const d = await loadDoc(p.slug, copy.id)
      d.name = `${short(A.name.replace(/ (copy|tween)( \d+)?$/, ''), 30)} tween`
      // the camera halfway, when both frames look into the same 3D set from different places
      const sc = sceneOf(d), sa = sceneOf(A)?.smart, sb = sceneOf(B)?.smart
      let moved = false
      if (sc && sa?.kind === '3d' && sb?.kind === '3d' && sa.asset === sb.asset && !sameCamera(sa, sb)) {
        const asset = assetsRef.current.find((x) => x.id === sa.asset)
        if (asset?.model) {
          const mid = tweenShot(sa, sb)
          const r = await renderShot(asset, mid, sc.canvas.width, sc.canvas.height)
          const now: Smart3D = { ...mid, cam: r.cam }
          const frame = { width: d.width, height: d.height }
          for (const l of d.layers) {
            if (l.scene) continue
            const b = bake(l, poseOf(sa), poseOf(now), frame, l.depth ?? DEFAULT_DEPTH)
            if (b) Object.assign(l, { canvas: b.canvas, matrix: b.matrix, depth: Math.round(b.depth * 100) / 100, dirty: true, bounds: null })
          }
          Object.assign(sc, { canvas: r.canvas, zbuf: r.zbuf, smart: now, matrix: [...IDENTITY], dirty: true, bounds: null,
            note: `${asset.name} · ${Math.round(now.lens * (now.moves?.zoom ?? 1))} mm` })
          moved = true
        }
      }
      const drawn = d.layers.filter((l) => !l.scene)
      drawn.forEach((l) => { l.visible = false; l.dirty = true })
      const depth = sc ? drawn[drawn.length - 1]?.depth ?? DEFAULT_DEPTH : undefined
      if (guide) {
        const g: Layer = { ...newLayer('AI guide', d.width, d.height), opacity: 0.5, note: 'RIFE in-between of the two frames', depth }
        g.canvas = inkOnly(await toFrameCanvas(guide, d.width, d.height), '#000000')
        d.layers.push(g)
      }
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
        + `${moved ? ', the camera is halfway' : ''}${guide ? ', "AI guide" is a rough middle to draw over' : ''}. Their drawn layers are kept, hidden`)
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
    let list = assets, n = 0
    const add3d = async (name: string, glb: ArrayBuffer) => {
      setStatus(`Opening the 3D file "${name}"…`)
      const r = await api.addModelAsset(p.slug, name, await bufferToBase64(glb), await modelTile(glb))
      list = r.assets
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
    if (a.model) return openScene(a) // a 3D asset: find the view in the scene editor first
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
  /** An asset dropped on a frame's thumbnail (Project frames or the timeline): that frame opens, the asset on top. */
  const addAssetToFrame = async (frameId: string, assetId: string) => {
    setNav({ where: 'frames', id: frameId })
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
    setMenu({ x: e.clientX, y: e.clientY, title: a.name, items: [
      { label: a.model ? 'Open to find a view…' : 'Open to place it…', icon: a.model ? <Box size={14} /> : <ImageIcon size={14} />, run: () => (a.model ? openScene(a) : openWindow({ asset: a })) },
      ...(a.model ? [] : [{ label: open?.kind === 'frames' ? `Add to “${short(open.name, 18)}” as it is` : 'Add to a frame as it is (open a frame first)',
        icon: <Plus size={14} />, run: () => addAssetLayer(a.id), disabled: open?.kind !== 'frames' },
      { label: 'New frame from this asset', icon: <FilePlus2 size={14} />, run: () => frameFromAsset(a.id) }]),
      { label: 'Rename…', run: async () => { const n = window.prompt('Asset name', a.name); if (n?.trim()) setAssets(await api.renameAsset(p.slug, a.id, n.trim())) } },
      { label: 'Delete asset…', icon: <Trash2 size={14} />, danger: true, run: () => setDelAsk(a) },
    ] })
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

  // --- the asset window and smart layers -------------------------------------------------------------------------------
  const openWindow = (o: WindowOpen) => { setWin(o); setWinFocus(true) }
  /** A click on a smart layer opens its asset again, as the layer was made: a placed picture in the asset window, the
   *  smart scene in the scene editor (live). */
  const openSmart = (l: Layer) => {
    const a = assetsRef.current.find((x) => x.id === l.smart!.asset)
    if (!a) return setStatus(`The asset "${short(l.name, 24)}" was made from is gone`)
    if (l.scene) { closeWin(); setPicking(false); return setStage({ kind: 'frame', docId: docRef.current!.id }) }
    if (win?.layerId === l.id) return
    openWindow({ asset: a, smart: l.smart, layerId: l.id })
  }
  /** A 3D asset on its own in the scene editor (a frame from its view, or the view as the open frame's scene). */
  const openScene = (a: Asset) => { closeWin(); setPicking(false); setStage({ kind: 'asset', assetId: a.id }) }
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
    setNav({ where: 'frames', id: f.id })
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
    d.activeId = sc.id
    Object.assign(sc, { canvas: s.canvas, zbuf: s.zbuf, smart: s.smart, note: s.name, matrix: [...IDENTITY], dirty: true, bounds: null })
    changed(sc)
  }
  /** A layer's new depth. */
  const setDepth = (l: Layer, m: number | undefined) => {
    l.depth = m
    changed(l, false)
  }
  /** The scene editor, live: the frame's scene changed (the camera, an object, the look). */
  const sceneCommit = (docId: string, s: Shot) => {
    const d = docRef.current
    if (!d || d.id !== docId) return
    putScene(d, s, 'Scene')
  }
  /** A new frame (after the open one) with this view as its smart scene. From a frame's scene moved (`from`), the
   *  frame's drawn layers come too, each redrawn as the new camera sees it: flat again, with its new depth (cards.ts).
   *  `from` is left as it was. */
  const sceneNewFrame = async (s: Shot, from?: FrameDoc) => {
    try {
      const was = from && sceneOf(from)?.smart, now = s.smart
      const frame = from && { width: from.width, height: from.height }
      const carry = from && frame && was?.kind === '3d' && now.kind === '3d' && was.asset === now.asset
        ? from.layers.filter((l) => !l.scene).map((l) => ({ l, b: bake(l, poseOf(was), poseOf(now), frame, l.depth ?? DEFAULT_DEPTH) })) : []
      const d = await newFrameDoc(assetsRef.current.find((a) => a.id === s.smart.asset)?.name || 'Scene')
      if (!d) return
      putScene(d, s, 'Smart scene')
      let n = 0
      for (const { l, b } of carry) {
        if (!b) continue
        const nl: Layer = { id: uid(), name: l.name, visible: l.visible, opacity: l.opacity, matrix: b.matrix, canvas: b.canvas, dirty: true,
          note: l.note, depth: Math.round(b.depth * 100) / 100 }
        d.layers.push(nl)
        d.activeId = nl.id
        n++
      }
      if (n) changed()
      setStage({ kind: 'frame', docId: d.id })
      setStatus(n ? `New frame "${short(d.name, 24)}" from this view: its ${n} drawn layer${n > 1 ? 's' : ''} redrawn as this camera sees ${n > 1 ? 'them' : 'it'}, flat, with new depths ("${short(from!.name, 20)}" is as it was)`
        : `New frame "${short(d.name, 24)}" with this view as its smart scene. Changes now go straight into it`)
    } catch (e) { setStatus(`Could not make a frame: ${(e as Error).message}`) }
  }
  /** The frame's camera moved, kept in the frame itself (an undo step): its drawn layers redrawn as the new camera
   *  sees them, flat, with new depths, as for a new frame (a layer the new camera cannot see at all is left empty). */
  const sceneUpdateFrame = (s: Shot) => {
    const d = docRef.current
    const was = d && sceneOf(d)?.smart, now = s.smart
    if (!d || was?.kind !== '3d' || now.kind !== '3d' || was.asset !== now.asset) return
    pushUndo('Camera move')
    const frame = { width: d.width, height: d.height }
    let lost = 0
    for (const l of d.layers) {
      if (l.scene) continue
      const b = bake(l, poseOf(was), poseOf(now), frame, l.depth ?? DEFAULT_DEPTH)
      if (b) Object.assign(l, { canvas: b.canvas, matrix: b.matrix, depth: Math.round(b.depth * 100) / 100 })
      else { Object.assign(l, { canvas: newCanvas(d.width, d.height), matrix: [...IDENTITY] }); lost++ }
      l.dirty = true
      l.bounds = null
    }
    putScene(d, s, null)
    setStatus(`"${short(d.name, 24)}" now has this view; its drawn layers redrawn for it${lost ? ` (${lost} out of sight, left empty)` : ''}. Ctrl+Z undoes it`)
  }
  const sceneUseInFrame = (s: Shot) => {
    const d = docRef.current
    if (!d || d.kind !== 'frames') return
    putScene(d, s, 'Smart scene')
    setStage({ kind: 'frame', docId: d.id })
    setStatus(`This view is now the smart scene of "${short(d.name, 24)}". Changes go straight into it; Ctrl+Z undoes them`)
  }
  /** A frame's scene without its distances (made before they were kept): rendered again, once, for them. */
  const depthJobs = useRef(new Set<string>())
  const fillDepth = async (d: FrameDoc) => {
    const sc = sceneOf(d)
    if (!sc || sc.zbuf || sc.smart?.kind !== '3d' || depthJobs.current.has(d.id)) return
    const id = sc.smart.asset
    const a = assetsRef.current.find((x) => x.id === id) ?? (await api.assets(projectRef.current!.slug)).find((x) => x.id === id)
    if (!a?.model) return
    depthJobs.current.add(d.id)
    try {
      const r = await renderShot(a, sc.smart as Smart3D, sc.canvas.width, sc.canvas.height)
      if (!d.layers.includes(sc)) return
      const sm = sc.smart as Smart3D
      Object.assign(sc, { canvas: r.canvas, zbuf: r.zbuf, matrix: [...IDENTITY], dirty: true, bounds: null, // (the picture again too: whole)
        note: `${a.name} · ${Math.round(sm.lens * (sm.moves?.zoom ?? 1))} mm` })
      if (docRef.current === d) { bump(); scheduleSave() }
      else saveOther(d)
    } catch (e) { setStatus(`Could not work out the scene's distances: ${(e as Error).message}`) } finally { depthJobs.current.delete(d.id) }
  }
  const saveOther = async (d: FrameDoc) => {
    const p = projectRef.current
    if (!p) return
    const body: FrameJson = { id: d.id, name: d.name, width: d.width, height: d.height, activeLayer: d.activeId, layers: d.layers.map(layerJson) }
    d.layers.forEach((l) => (l.dirty = false))
    await api.saveFrame(p.slug, body, undefined, d.kind).catch(() => d.layers.forEach((l) => (l.dirty = true)))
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
    setStatus(`Distances now show in ${info.units === 'ft' ? 'feet' : 'metres'}`)
  }
  /** The 3D window's edits as a new 3D asset (the original stays as it was). */
  const saveModel = async (name: string, glb: ArrayBuffer) => {
    const p = projectRef.current
    if (!p) return
    const r = await api.addModelAsset(p.slug, name, await bufferToBase64(glb), await modelTile(glb))
    setAssets(r.assets)
    setStatus(`Saved "${name}" as a new 3D asset`)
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
      { label: 'Rename project…', run: async () => {
        const n = window.prompt('Project name', p.title)
        if (!n?.trim()) return
        const info = await api.renameProject(p.slug, n.trim())
        setProject((x) => x && { ...x, title: info.title })
      } },
      { label: 'Show project folder', icon: <FolderOpen size={14} />, run: () => api.reveal(p.slug) },
      { label: 'Export timeline…', icon: <Film size={14} />, run: () => setExporting(true) },
      { label: `Frame shape (${ratioText(p.frameWidth, p.frameHeight)})…`, icon: <RectangleHorizontal size={14} />, run: () => setShaping(true) },
      { label: p.units === 'ft' ? 'Units: feet (switch to metres)' : 'Units: metres (switch to feet)', run: () => setUnitsPref(p.units === 'ft' ? 'm' : 'ft') },
      { label: 'About Storyboard Assistant', icon: <Info size={14} />, run: () => setAbout(true) },
      { label: 'Close project', icon: <LogOut size={14} />, run: closeProject },
    ] })
  }

  // A single click features a frame; the arrow keys then move through the strip it was picked from.
  const pickTimeline = (i: number) => {
    const t = projectRef.current?.timeline ?? []
    if (i < 0 || i >= t.length) return
    setNav({ where: 'timeline', index: i })
    openFrame(t[i])
    document.querySelectorAll('.ed-clip')[i]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const pickFrame = (id: string) => {
    setNav({ where: 'frames', id })
    openFrame(id)
    document.querySelector(`.ed-thumb[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' })
  }
  /** An asset opens in the asset manager, over the storyboard (the open frame and layer stay as they are). */
  const pickAsset = (id: string) => {
    setNav({ where: 'assets', id })
    const a = assetsRef.current.find((x) => x.id === id)
    if (!a) return
    if (a.model) openScene(a)
    else openWindow({ asset: a })
  }
  const step = (dir: 'left' | 'right' | 'up' | 'down') => {
    if (!nav) return
    if (nav.where === 'timeline') {
      if (dir === 'left' || dir === 'right') pickTimeline(nav.index + (dir === 'right' ? 1 : -1))
      return
    }
    const assetsGrid = nav.where === 'assets'
    const list = assetsGrid ? assetsRef.current : framesRef.current // in the order the panel shows them
    const i = list.findIndex((f) => f.id === nav.id)
    if (i < 0) return
    // columns in the grid right now = tiles on the first row
    const sel = assetsGrid ? '.ed-asset-grid .ed-asset' : '.ed-frame-grid .ed-thumb'
    const tops = Array.from(document.querySelectorAll<HTMLElement>(sel)).map((el) => el.offsetTop)
    const cols = Math.max(1, tops.filter((t) => t === tops[0]).length)
    const j = i + { left: -1, right: 1, up: -cols, down: cols }[dir]
    if (j >= 0 && j < list.length) (assetsGrid ? pickAsset : pickFrame)(list[j].id)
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
    if (mod) return
    if (k === 'escape' && picking) return setPicking(false)
    if (k.startsWith('arrow') && nav) { e.preventDefault(); return step(k.slice(5) as 'left' | 'right' | 'up' | 'down') }
    if (k === 'v') setTool('move')
    else if (k === 'b') setTool('brush')
    else if (k === 'e') setTool('eraser')
    else if (k === 'o') setTool(tool === 'dodge' ? 'burn' : 'dodge')
    else if (k === 'l') setTool('lasso')
    else if (k === 'x') { setFg(bg); setBg(fg) }
    else if (k === 'd') { setFg('#1a1a1a'); setBg('#ffffff') }
    else if (k === '[' || k === ']') {
      brushTools.scale(isPaintTool(tool) ? tool : 'brush', k === ']' ? 1.2 : 1 / 1.2)
    } else if (k === 'delete' || k === 'backspace') { if (selection) { e.preventDefault(); clearSelection() } }
    else if (k === 'escape') setSelection(null)
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])

  const curBrush = brushTools.get(isPaintTool(tool) ? tool : 'brush')
  const sceneStage = (() => {
    if (!stage) return null
    if (stage.kind === 'frame') {
      const sc = doc?.id === stage.docId ? sceneOf(doc) : null
      const a = sc?.smart?.kind === '3d' ? assets.find((x) => x.id === sc.smart!.asset) : null
      return sc && a?.model ? { key: `f:${doc!.id}:${a.id}`, asset: a, live: { doc: doc!, version }, start: sc.smart as Smart3D } : null
    }
    const a = assets.find((x) => x.id === stage.assetId)
    return a?.model ? { key: `a:${a.id}`, asset: a, live: null, start: null } : null
  })()
  const hasScene = !!sceneOf(doc)
  // a drawn layer became the active one (picked, added, pasted): the drawing tools come back
  useEffect(() => {
    if (stage && active && !active.scene) setStage(null)
  }, [doc?.activeId]) // eslint-disable-line react-hooks/exhaustive-deps
  // ...and the other way: no scene editor (closed, the frame opened or reloaded), so not the smart scene as the active layer
  useEffect(() => {
    const d = docRef.current
    if (stage || !d || !active?.scene) return
    const top = [...d.layers].reverse().find((l) => !l.scene)
    if (top) { d.activeId = top.id; bump() }
  }, [stage, doc?.id, doc?.activeId, version]) // eslint-disable-line react-hooks/exhaustive-deps
  const layersTopFirst = doc ? [...doc.layers].reverse() : []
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
    <div className={`ed paste-${pasteTo} ${clip ? 'has-clip' : ''} ${sceneStage ? 'scene-on' : ''}`} onPointerDownCapture={(e) => {
      const t = e.target as HTMLElement
      if (t.closest('.aw')) return
      setWinFocus(false)
      const to: PasteTo | null = t.closest('.ed-assets') ? 'assets' : t.closest('.ed-frames, .ed-timeline') ? 'frames'
        : t.closest('.ed-layers, .ed-main, .ed-tools') ? 'layers' : null
      if (to && to !== pasteTo) { setPasteTo(to); flashPanel(to) }
    }}>
      <header className="ed-top">
        <button className="ed-logo" onClick={() => setAbout(true)} title="About Storyboard Assistant: what it is for, what works so far">Storyboard</button>
        <button className="ed-project" onClick={projectMenu} title={`${project.file}\nClick for project options`}>
          {project.title} <Caret size={13} />
        </button>
        <button className="ed-project" onClick={imageMenu} disabled={!doc}
          title="Image adjustments for the active layer (or the asset): brightness / contrast, filters">
          Image <Caret size={13} />
        </button>
        <button className="ed-project" onClick={previewMenu} disabled={!project.timeline.length}
          title="Play the timeline: as an animatic, or as previz through the 3D sets">
          Preview <Caret size={13} />
        </button>
        <span className="ed-sep" />
        {doc && <input className="ed-frame-name" key={doc.id} defaultValue={doc.name} onBlur={(e) => renameFrame(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} title="Frame name" />}
        <button className="ed-icon" onClick={undo} disabled={!undoStack.current.length} title="Undo (Ctrl+Z)"><Undo2 size={16} /></button>
        <button className="ed-icon" onClick={redo} disabled={!redoStack.current.length} title="Redo (Ctrl+Shift+Z)"><Redo2 size={16} /></button>
        <span className="ed-status">{busy ? '' : status}</span>
        <span className={`ed-pill ${saveState}`}>{{ saved: 'Saved', saving: 'Saving…', unsaved: 'Unsaved', error: 'Not saved' }[saveState]}</span>
      </header>
      {busy && <BusyCard label={busy} stage="" />}

      {sceneStage ? (
        <SceneEditor key={sceneStage.key} asset={sceneStage.asset} live={sceneStage.live} start={sceneStage.start}
          frame={{ width: project.frameWidth, height: project.frameHeight }}
          openFrame={!sceneStage.live && doc?.kind === 'frames' ? short(doc.name, 22) : null}
          onCommit={(s) => sceneCommit(sceneStage.live!.doc.id, s)} onNewFrame={(s) => sceneNewFrame(s, sceneStage.live?.doc)} onUpdateFrame={sceneUpdateFrame} onUseInFrame={sceneUseInFrame}
          onSaveModel={saveModel} onStatus={setStatus} onClose={() => setStage(null)} />
      ) : <>
        <aside className="ed-tools">
          <div className="ed-toolgrid">
            <ToolButton on={tool === 'move'} onClick={() => setTool('move')} label="Picker: move, scale, rotate, skew (V)"><MousePointer2 size={18} /></ToolButton>
            <ToolButton on={tool === 'brush'} onClick={() => setTool('brush')} label="Pen / brush (B)"><BrushIcon size={18} /></ToolButton>
            <ToolButton on={tool === 'eraser'} onClick={() => setTool('eraser')} label="Eraser (E)"><Eraser size={18} /></ToolButton>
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
                <p className="ed-hint">Draw around an area. Copy and cut, the brush and the adjustments then work inside it.</p>
                <button className="ed-btn" onClick={selectAll} disabled={!doc}>Select all (Ctrl+A)</button>
                <button className="ed-btn" onClick={() => setSelection(null)} disabled={!selection}>Deselect (Ctrl+D)</button>
                <button className="ed-btn" onClick={() => clearSelection()} disabled={!selection || !active}>Clear inside (Del)</button>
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

        <main className="ed-main">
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
            onChanged={(id, kind) => {
              const l = docRef.current?.layers.find((x) => x.id === id)
              changed(l, kind === 'pixels')
            }}
            onActivate={setActive}
            onPickColor={setFg}
            onStatus={setStatus}
            onDropAsset={addAssetLayer}
            preview={null}
            onPickPoint={picking ? pickDepthAt : null}
            onion={skins}
          />
        </main>
      </>}

      {doc?.kind === 'frames' && (() => {
        const info = project.frames.find((f) => f.id === doc.id)
        const at = project.timeline.indexOf(doc.id)
        return info && (
          <ShotNotes key={doc.id} name={info.name} shot={at >= 0 ? at + 1 : null} seconds={at >= 0 ? project.durations[doc.id] ?? null : null}
            text={info.text ?? {}} onChange={(t) => setFrameText(doc.id, t)} />
        )
      })()}

      <aside className="ed-right">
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
        <section className="ed-panel ed-layers">
          <div className="ed-panel-head">
            <span>Layers</span>
            <button className="ed-icon" onClick={addLayer} disabled={!doc} title="New layer (Ctrl+Shift+N)"><Plus size={15} /></button>
            <button className="ed-icon" onClick={duplicateLayer} disabled={!active} title="Duplicate layer (Ctrl+J)"><Copy size={14} /></button>
            <button className="ed-icon" onClick={() => moveLayer(1)} disabled={!active} title="Move up"><ChevronUp size={15} /></button>
            <button className="ed-icon" onClick={() => moveLayer(-1)} disabled={!active} title="Move down"><ChevronDown size={15} /></button>
            <button className="ed-icon" onClick={deleteLayer} disabled={!doc || doc.layers.length < 2} title="Delete layer"><Trash2 size={14} /></button>
          </div>
          <ul className="ed-layer-list">
            {layersTopFirst.map((l) => (
              <LayerRow key={l.id} layer={l} active={l.id === doc?.activeId} version={version}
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
                onDragEnd={() => setLayerDrop(null)} />
            ))}
            {doc?.kind === 'frames' && (
              <li className="ed-layer-drop-end"
                onDragOver={(e) => { if (e.dataTransfer.types.includes('text/asset-id')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } }}
                onDrop={(e) => { const id = e.dataTransfer.getData('text/asset-id'); if (id) { e.preventDefault(); addAssetLayer(id) } }}>
                Drop an asset here to add it as a layer
              </li>
            )}
          </ul>
          {active && !active.scene && (
            <div className="ed-opacity">
              <Slider label="Opacity" value={Math.round(active.opacity * 100)} min={0} max={100} unit="%"
                onChange={(v) => { active.opacity = v / 100; changed(active, false) }} />
              {hasScene && <DepthBox key={active.id} value={active.depth} picking={picking} onPick={() => setPicking((x) => !x)}
                onStart={() => pushUndo('Layer depth')} onChange={(m) => setDepth(active, m)} />}
            </div>
          )}
          {active?.scene && (
            <div className="ed-opacity ed-scene-note">
              <p className="ed-hint">The smart scene: the frame's 3D view, whole. Each drawn layer has a depth; the scene covers it wherever the scene is nearer. Its controls are on the left.</p>
            </div>
          )}
        </section>
        )}
        <FramesPanel project={project} frames={frames} sort={sort} onSort={setSort} openId={doc?.id} picked={nav?.where === 'frames' ? nav.id : null} onPick={pickFrame}
          onImport={importFiles} onNew={newFrame} onDelete={deleteFrame} onMenu={(e, id) => frameMenu(e, id, false)} onAsset={addAssetToFrame}
          dupId={doc?.kind === 'frames' ? doc.id : nav?.where === 'frames' ? nav.id : null}
          onDuplicate={(id) => duplicateFrame(id, false, true).catch((e) => setStatus(`Could not duplicate: ${(e as Error).message}`))} />
        <AssetsPanel assets={assets} openId={win?.asset.id ?? null} picked={nav?.where === 'assets' ? nav.id : null}
          onPick={pickAsset} onImport={importAssets} onMenu={assetMenu} />
      </aside>

      <Timeline project={project} openId={doc?.id} picked={nav?.where === 'timeline' ? nav.index : null} onPick={pickTimeline} onAsset={addAssetToFrame}
        onChange={(t) => { setTimeline(t); if (nav?.where === 'timeline') setNav(null) }} onAddFrame={addToTimeline}
        onMenu={(e, id) => frameMenu(e, id, true)} onDuration={setDuration} onExport={() => setExporting(true)} onPlay={() => playTimeline()}
        onion={onion} onOnion={setOnion} onTween={tweenMenu} />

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
      {about && <About onClose={() => setAbout(false)} />}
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
      {shaping && <FrameShapeDialog width={project.frameWidth} height={project.frameHeight} frames={project.frames.length}
        onApply={applyShape} onClose={() => setShaping(false)} />}

      {player && <Player project={project} assets={assetsRef.current} startAt={player.at} mode={player.mode}
        onMode={(m) => store.set(PREVIEW_MODE, m)} onClose={() => setPlayer(null)}
        getDoc={async (id) => { if (docRef.current?.id === id) await flushSave(); return loadDoc(project.slug, id) }} />}
      {exporting && <ExportDialog project={project} onClose={() => setExporting(false)}
        getDoc={async (id) => { if (docRef.current?.id === id) await flushSave(); return loadDoc(project.slug, id) }} />}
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
function AssetsPanel({ assets, openId, picked, onPick, onImport, onMenu }: {
  assets: Asset[]; openId: string | null; picked: string | null; onPick: (id: string) => void
  onImport: (f: FileList | File[]) => void; onMenu: (e: React.MouseEvent, a: Asset) => void
}) {
  const [over, setOver] = useState(false)
  return (
    <section className={`ed-panel ed-assets ${over ? 'drop' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); if (e.dataTransfer.files.length) { e.preventDefault(); onImport(e.dataTransfer.files) } }}>
      <div className="ed-panel-head">
        <span>Project assets <em>{assets.length}</em></span>
        <label className="ed-icon" title="Import pictures (PNG, JPEG) or 3D files (GLB; glTF with its .bin and textures; .blend), or drop them here">
          <ImagePlus size={15} /><input type="file" accept="image/png,image/jpeg,.glb,.gltf,.bin,.blend,model/gltf-binary" multiple hidden
            onChange={(e) => { if (e.target.files) onImport(e.target.files); e.target.value = '' }} />
        </label>
      </div>
      <div className="ed-asset-grid ed-asset-table" role="table">
        {assets.map((a) => (
          <div key={a.id} role="row" className={`ed-asset ${a.id === openId ? 'open' : ''} ${a.id === picked ? 'picked' : ''}`} data-id={a.id}
            draggable title={a.model ? `${a.name}: 3D. Click to find a shot` : `${a.name}: 2D, ${a.width} × ${a.height}. Click to place it; or drag it onto a frame`}
            onDragStart={(e) => { e.dataTransfer.setData('text/asset-id', a.id); e.dataTransfer.effectAllowed = 'copy' }}
            onClick={() => onPick(a.id)} onContextMenu={(e) => onMenu(e, a)}>
            <div className="ed-asset-img"><img src={a.url} alt="" draggable={false} /></div>
            <span className="ed-asset-name">{a.name}</span>
            <span className={`ed-asset-kind ${a.model ? 'k3' : 'k2'}`}>{a.model ? '3D' : '2D'}</span>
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

function LayerRow({ layer, active, live, dropMark, onSelect, onToggle, onRename, onDragOverRow, onDrop, onAsset, onDragEnd }: {
  layer: Layer; active: boolean; version: number; dropMark: 'above' | 'below' | null; onSelect: () => void; onToggle: () => void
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
    <li className={`ed-layer ${active ? 'on' : ''} ${layer.visible ? '' : 'hidden'} ${dropMark ? `drop-${dropMark}` : ''} ${layer.scene ? 'scene' : ''} ${live ? 'live' : ''}`}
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
        : layer.scene ? <span className="ed-scene-name">Smart scene{layer.note ? <em> · {layer.note}</em> : null}</span>
        : <span onDoubleClick={() => setEditing(true)}>{layer.name}</span>}
      {!layer.scene && layer.depth !== undefined && <span className="ed-layer-depth" title="Its depth: the smart scene covers it where the scene is nearer">{fmtDist(layer.depth, 1)}</span>}
      {layer.smart && <span className={`ed-layer-smart k${layer.smart.kind}`} title={layer.scene
        ? 'Smart scene: click to edit it' : 'Placed picture: click to place it again'}>{layer.smart.kind === '3d' ? '3D' : '2D'}</span>}
    </li>
  )
}

function FramesPanel({ project, frames, sort, onSort, openId, picked, onPick, onImport, onNew, onDelete, onMenu, onAsset, dupId, onDuplicate }: {
  project: Project | null; frames: FrameInfo[]; sort: FrameSort; onSort: (s: FrameSort) => void
  onMenu: (e: React.MouseEvent, id: string) => void; onAsset: (frameId: string, assetId: string) => void
  /** the frame the Duplicate button copies: the open one, else the one picked in the list */
  dupId: string | null; onDuplicate: (id: string) => void
  openId?: string; picked: string | null; onPick: (id: string) => void
  onImport: (f: FileList | File[]) => void; onNew: () => void; onDelete: (id: string) => void
}) {
  const [over, setOver] = useState(false)
  const shotOf = new Map(project?.timeline.map((id, i) => [id, i + 1]))
  return (
    <section className={`ed-panel ed-frames ${over ? 'drop' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); if (e.dataTransfer.files.length) { e.preventDefault(); onImport(e.dataTransfer.files) } }}>
      <div className="ed-panel-head">
        <span>Project frames <em>{frames.length}</em></span>
        <select className="ed-sort" value={sort} onChange={(e) => onSort(e.target.value as FrameSort)} title="Sort frames">
          {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <button className="ed-icon" onClick={onNew} disabled={!project} title="New blank frame"><FilePlus2 size={15} /></button>
        <button className="ed-icon" onClick={() => dupId && onDuplicate(dupId)} disabled={!dupId}
          title={dupId ? `Duplicate “${frames.find((f) => f.id === dupId)?.name ?? 'the frame'}” (the copy opens)` : 'Duplicate frame: open or pick a frame first'}>
          <Copy size={14} />
        </button>
        <label className="ed-icon" title="Import images as frames (or drop files here)">
          <ImagePlus size={15} /><input type="file" accept="image/png,image/jpeg" multiple hidden onChange={(e) => e.target.files && onImport(e.target.files)} />
        </label>
        <button className="ed-icon" onClick={() => openId && onDelete(openId)} disabled={!openId} title="Delete the open frame (moves it to .trash)"><Trash2 size={14} /></button>
      </div>
      <div className="ed-frame-grid">
        {frames.map((f) => (
          <FrameThumb key={f.id} f={f} open={f.id === openId} picked={f.id === picked} shot={shotOf.get(f.id)}
            onClick={() => onPick(f.id)} onContextMenu={(e) => onMenu(e, f.id)} onAsset={(a) => onAsset(f.id, a)}
            onDragStart={(e) => { e.dataTransfer.setData('text/frame-id', f.id); e.dataTransfer.effectAllowed = 'copy' }} />
        ))}
      </div>
      <p className="ed-hint ed-frames-hint">Click to open · arrow keys move · drag onto the timeline · drop an asset on a frame to add it as a layer</p>
    </section>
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

function FrameThumb({ f, open, picked, shot, onClick, onContextMenu, onDragStart, onAsset }: {
  f: FrameInfo; open: boolean; picked: boolean; shot?: number; onClick: () => void; onContextMenu: (e: React.MouseEvent) => void
  onDragStart: (e: React.DragEvent) => void; onAsset?: (assetId: string) => void
}) {
  const drop = useAssetDrop(onAsset)
  return (
    <figure className={`ed-thumb ${open ? 'open' : ''} ${picked ? 'picked' : ''} ${drop.hot ? 'asset-over' : ''}`} data-id={f.id} draggable onClick={onClick}
      onContextMenu={onContextMenu} onDragStart={onDragStart} {...drop.props} title={`${f.name} (drop an asset here to add it as a layer)`}>
      <div className="ed-thumb-img" style={{ aspectRatio: `${f.width} / ${f.height}` }}>
        {f.thumb && <img src={f.thumb} alt="" draggable={false} />}
      </div>
      <figcaption>{shot && <b className="ed-shot" title={`Shot ${shot} on the timeline`}>T{shot}</b>}<span>{f.name}</span></figcaption>
    </figure>
  )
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

type OnionState = { prev: boolean; next: boolean; opacity: number }
function Timeline({ project, openId, picked, onPick, onChange, onAddFrame, onMenu, onDuration, onExport, onPlay, onAsset, onion, onOnion, onTween }: {
  onion: OnionState; onOnion: (o: Partial<OnionState>) => void; onTween: (e: React.MouseEvent) => void
  project: Project | null; openId?: string; picked: number | null; onPick: (i: number) => void; onChange: (t: string[]) => void
  onAddFrame: (frameId: string, at: number) => void; onMenu: (e: React.MouseEvent, id: string) => void
  onDuration: (id: string, seconds: number) => void; onExport: () => void; onPlay: () => void; onAsset: (frameId: string, assetId: string) => void
}) {
  const [insertAt, setInsertAt] = useState<number | null>(null)
  const strip = useRef<HTMLDivElement>(null)
  const frames = new Map(project?.frames.map((f) => [f.id, f]))
  const timeline = project?.timeline ?? []
  const at = openId ? timeline.indexOf(openId) : -1
  const skinOf = (i: number) => (at < 0 ? null : onion.prev && i === at - 1 ? 'prev' : onion.next && i === at + 1 ? 'next' : null)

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
  const remove = (i: number) => { const next = [...timeline]; next.splice(i, 1); onChange(next) }

  return (
    <section className="ed-timeline">
      <div className="ed-panel-head">
        <span>Timeline <em>{timeline.length} shot{timeline.length === 1 ? '' : 's'}{project && timeline.length ? ` · ${fmtTime(runtime(project))}` : ''}</em></span>
        <span className="ed-hint">Click to open · ← → scrub · drag frames in from Project frames · drag to reorder · Delete removes · click a length to change it</span>
        <span className="ed-onion" title="Onion skins: the frames either side of the open one on the timeline, shown see-through over it">
          <button className={`ed-btn ed-onion-prev ${onion.prev ? 'on' : ''}`} aria-pressed={onion.prev} onClick={() => onOnion({ prev: !onion.prev })}
            title="Onion skin of the frame before (red)">◀ Onion</button>
          <button className={`ed-btn ed-onion-next ${onion.next ? 'on' : ''}`} aria-pressed={onion.next} onClick={() => onOnion({ next: !onion.next })}
            title="Onion skin of the frame after (green)">Onion ▶</button>
          <input type="range" min={0.1} max={0.8} step={0.05} value={onion.opacity} disabled={!onion.prev && !onion.next}
            onChange={(e) => onOnion({ opacity: Number(e.target.value) })} title={`Onion skin strength: ${Math.round(onion.opacity * 100)}%`} aria-label="Onion skin strength" />
        </span>
        <button className="ed-btn" onClick={onTween} disabled={at < 0} title="A new frame between the open one and its neighbour, to draw the in-between on">
          <ArrowLeftRight size={14} /> Insert tween
        </button>
        <button className="ed-btn ed-play" onClick={onPlay} disabled={!timeline.length} title="Play the timeline (Preview: animatic or previz, whichever you used last)">
          <Play size={14} /> Play
        </button>
        <button className="ed-btn ed-export" onClick={onExport} disabled={!timeline.length} title="Export an animatic movie or image files into the project's outputs folder">
          <Film size={14} /> Export…
        </button>
      </div>
      <div className="ed-strip" ref={strip}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('text/frame-id') && !e.dataTransfer.types.includes('text/timeline-index')) return
          e.preventDefault()
          setInsertAt(indexAt(e.clientX))
        }}
        onDragLeave={(e) => { if (!strip.current?.contains(e.relatedTarget as Node)) setInsertAt(null) }}
        onDrop={onDrop}>
        {timeline.map((id, i) => {
          const f = frames.get(id)
          return (
            <div key={`${id}-${i}`} className="ed-clip-wrap">
              {insertAt === i && <div className="ed-insert" />}
              <Clip id={id} open={id === openId} picked={picked === i} skin={skinOf(i)} onAsset={onAsset}
                onDragStart={(e) => { e.dataTransfer.setData('text/timeline-index', String(i)); e.dataTransfer.effectAllowed = 'move' }}
                onClick={() => onPick(i)} onContextMenu={(e) => onMenu(e, id)}
                onKeyDown={(e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.stopPropagation(); remove(i) } }}>
                <div className="ed-clip-img" style={{ aspectRatio: f ? `${f.width} / ${f.height}` : '16 / 9' }}>
                  {f?.thumb && <img src={f.thumb} alt="" draggable={false} />}
                </div>
                <figcaption><b>{i + 1}</b> <span>{f?.name ?? '(missing)'}</span>
                  <Duration seconds={project?.durations[id] ?? 2} onChange={(s) => onDuration(id, s)} /></figcaption>
                <button className="ed-clip-x" onClick={(e) => { e.stopPropagation(); remove(i) }} title="Remove from the timeline"><X size={11} /></button>
              </Clip>
            </div>
          )
        })}
        {insertAt === timeline.length && <div className="ed-insert" />}
        {!timeline.length && <div className="ed-strip-empty">Drag frames here to build the animatic</div>}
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
      if (!l.visible) continue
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

/** A brief flash over the panel Ctrl+V pastes into (Layers, Project frames, Project assets). */
const PASTE_PANEL: Record<PasteTo, string> = { layers: '.ed-layers', frames: '.ed-frames', assets: '.ed-assets' }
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
  return { id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, matrix: l.matrix, note: l.note, smart: l.smart, depth: l.depth,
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
  const shown = value === undefined ? '' : toUnits(value).toFixed(2)
  const commit = () => {
    const t = text
    setText(null)
    if (t === null || t === shown) return
    if (!t.trim()) { if (value !== undefined) { onStart(); onChange(undefined) } return }
    const n = parseFloat(t)
    if (!(n > 0)) return
    const m = Math.round(fromUnits(n) * 100) / 100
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
      <input type="text" inputMode="decimal" value={text ?? shown} placeholder="front" onPointerDown={scrub}
        onFocus={() => setText(shown)} onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { setText(shown); e.currentTarget.blur() } }} />
      <em>{unitLabel()}</em>
      <button className={`ed-icon ${picking ? 'on' : ''}`} onClick={onPick}
        title={picking ? 'Click in the frame on something of the scene (Esc: cancel)' : 'Take the depth from the scene: click a wall, a pillar, furniture… in the frame; the layer goes just in front of it'}>
        <Crosshair size={14} /></button>
    </div>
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
