/**
 * Storyboard editor: a Photoshop-like work area for one frame at a time, with
 *   left    tools (picker / brush / eraser / lasso), their options and the two colour swatches
 *   centre  the open frame (Workspace)
 *   right   layers (+ AI actions on the active layer) and every frame in the project
 *   bottom  the timeline: the frames picked for the animatic, in order
 * Frames are saved to the project folder as they change (server/editor-store.mjs).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Box, Brush as BrushIcon, Camera, ChevronDown as Caret, Copy, Eraser, Eye, EyeOff, FilePlus2, Film, FolderOpen, ImagePlus, Lasso, LogOut, MousePointer2,
  Info, PenLine, Plus, RectangleHorizontal, Redo2, RotateCcw, Sparkles, SunMedium, Trash2, Undo2, Wand2, X, ArrowLeftRight, ChevronUp, ChevronDown, House, Loader2 } from 'lucide-react'
import AdjustPanel, { ADJUSTMENTS, type AdjKind, type Preview, type Target } from './Adjust'
import AssetGenerator from './AssetGenerator'
import { CameraControls, CameraView, NO_MOVE, type CamMoves, type CamScene } from './CameraTool'
import Compare from './Compare'
import '../lab/lab.css'
import { aiEdit, aiHealth, api, readFileAsDataUrl, type Asset, type DocKind, type FrameInfo, type FrameJson, type FrameText, type Project } from './api'
import ShotNotes from './ShotNotes'
import { FrameShapeDialog, ratioText, refit, type Shape } from './FrameShape'
import { ModelMaker, bufferToBase64, loadGlb, modelPicture, type ShotMeta } from './Model3D'
import AssetManager, { type AmOpen } from './AssetManager'
import ProjectPicker from './ProjectPicker'
import { fromPrediction, newPlan, planPicture, type PredictedPlan } from './SetPlan'
import ExportDialog, { fmtTime, runtime } from './ExportDialog'
import About from './About'
import Filters from './Filters'
import {
  alphaMask, changedMask, cloneLayer, composite, ctx2d, IDENTITY, silhouette, imageData, loadImage, newCanvas, newLayer,
  polygonPath, selectionMask, toFrameCanvas, uid, alphaBox, cloneCanvas, type FrameDoc, type Layer, type Pt,

} from './doc'
import Workspace, { dabAlpha, dabStep, makeStamp, type Brush, type Tool } from './Workspace'
import './editor.css'

type Snapshot = { layers: Layer[]; activeId: string | null; label: string }
/** Copied pixels and where they were in their frame (frame px). */
type Clip = { canvas: HTMLCanvasElement; x: number; y: number; name: string; shot?: ShotMeta }
/** Where Ctrl+V puts what was copied: the panel clicked last (the canvas counts as Layers). */
type PasteTo = 'layers' | 'frames' | 'assets'
const HISTORY = 40
const OPEN_PROJECT = 'storyboard.openProject' // (sessionStorage: this tab's project, so a reload stays in it)

const FRAME_SORT = 'storyboard.frameSort'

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

export default function Editor() {
  // --- project ----------------------------------------------------------------------------------------
  const [project, setProject] = useState<Project | null>(null)
  const [ready, setReady] = useState(false) // false while a reload reopens this tab's project (no picker flash)
  const [pickerError, setPickerError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [about, setAbout] = useState(false)
  const [filtering, setFiltering] = useState(false) // Image > Filters…
  const [shaping, setShaping] = useState(false) // Project > Frame shape…
  const [maker, setMaker] = useState<{ canvas: HTMLCanvasElement; name: string } | null>(null) // Make 3D model…
  // the asset manager (a modal over the storyboard): a project asset open to look at, change, or take shots from
  const [am, setAm] = useState<AmOpen | null>(null)
  const closeAm = useCallback(() => setAm(null), [])
  const [pasteTo, setPasteTo] = useState<PasteTo>('layers')
  const newSetPlan = async () => {
    const p = projectRef.current
    if (!p) return
    try {
      const plan = newPlan()
      const r = await api.addPlanAsset(p.slug, 'Floor plan', plan, planPicture(plan).toDataURL('image/png'))
      setAssets(r.assets)
      const a = r.assets.find((x) => x.id === r.id)
      if (a) { setNav({ where: 'assets', id: a.id }); setAm({ asset: a, tab: 'plan' }) }
      setStatus('New floor plan: draw rooms, put in doors and windows, then the 3D view (top right) to fly through it')
    } catch (e) { setStatus(`Could not make a floor plan: ${(e as Error).message}`) }
  }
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
  const closeMenu = useCallback(() => setMenu(null), [])
  const [gen, setGen] = useState<{ source: Asset | null } | null>(null) // the AI modal: from scratch, or from an asset
  const closeGen = useCallback(() => setGen(null), [])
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
  // image adjustments (the Image menu), and the virtual camera's state while it is the one open
  const [adjust, setAdjust] = useState<{ kind: AdjKind; target: Target } | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [camMoves, setCamMoves] = useState<CamMoves>({ ...NO_MOVE })
  const [camScene, setCamScene] = useState<CamScene>({ depth: 3, mm: 31 })
  const [camSource, setCamSource] = useState<{ key: string; canvas: HTMLCanvasElement } | null>(null)
  const [brush, setBrush] = useState<Brush>({ size: 6, softness: 0.15, flow: 1 })
  const [eraser, setEraser] = useState<Brush>({ size: 24, softness: 0.3, flow: 1 })
  const [fg, setFg] = useState('#1a1a1a')
  const [bg, setBg] = useState('#ffffff')
  const [status, setStatus] = useState('')

  // --- AI -------------------------------------------------------------------------------------------------
  const [ai, setAi] = useState<'checking' | 'ready' | 'off'>('checking')
  const [aiLoading, setAiLoading] = useState('') // what the AI service is loading while it starts
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState('')
  const [busyStage, setBusyStage] = useState('') // what the AI service says a busy job is doing now (watchJob)

  useEffect(() => {
    let stop = false
    const check = async () => {
      const h = await aiHealth()
      if (stop) return
      setAi(!h ? 'off' : h.ready && h.engine === 'edit' ? 'ready' : 'checking')
      setAiLoading(h && !h.ready ? h.loading ?? 'Starting' : '')
      window.setTimeout(check, h?.ready ? 15000 : 1500)
    }
    check()
    return () => { stop = true }
  }, [])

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
        const layers: Layer[] = await Promise.all(f.layers.map(async (l) => {
          let canvas: HTMLCanvasElement
          if (l.url) {
            const img = await loadImage(l.url)
            canvas = newCanvas(img.naturalWidth, img.naturalHeight)
            ctx2d(canvas).drawImage(img, 0, 0)
          } else canvas = newCanvas(f.width, f.height)
          return { id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, matrix: l.matrix ?? [...IDENTITY], canvas, dirty: false, note: l.note, shot: l.shot }
        }))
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
    setAm(null)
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
    if (docRef.current?.id === id) return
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
    const body: FrameJson = {
      id: d.id, name: d.name, width: d.width, height: d.height, activeLayer: d.activeId,
      layers: d.layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, matrix: l.matrix,
        note: l.note, shot: l.shot, image: l.dirty ? l.canvas.toDataURL('image/png') : undefined })),
    }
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
  const insertAbove = (layer: Layer, ref: Layer | null) => {
    const d = docRef.current!
    if (d.kind === 'assets') throw new Error(NO_ASSET_LAYERS)
    const i = ref ? d.layers.indexOf(ref) : d.layers.length - 1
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
    if (!d || !active || d.layers.length < 2) return
    pushUndo('Delete layer')
    const i = d.layers.indexOf(active)
    d.layers.splice(i, 1)
    d.activeId = d.layers[Math.max(0, i - 1)].id
    changed()
  }
  const moveLayer = (dir: 1 | -1) => {
    const d = docRef.current
    if (!d || !active) return
    const i = d.layers.indexOf(active), j = i + dir
    if (j < 0 || j >= d.layers.length) return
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
    setClip({ canvas, x: b.x, y: b.y, name: merged ? `${short(d.name, 20)} (merged)` : d.kind === 'assets' ? d.name : active!.name,
      shot: !merged && !selection ? active!.shot : undefined })
    try { // the system clipboard too, for other programs (needs the page focused; never essential)
      const png = new Promise<Blob>((res, rej) => canvas.toBlob((bl) => (bl ? res(bl) : rej(new Error('png'))), 'image/png'))
      navigator.clipboard?.write([new ClipboardItem({ 'image/png': png })]).catch(() => {})
    } catch { /* no clipboard access */ }
    if (cut) clearSelection('Cut')
    setStatus(`${cut ? 'Cut' : merged ? 'Copied everything visible' : 'Copied'} ${b.w}×${b.h} px${merged ? '' : ` from ${from}`}: Ctrl+V pastes it into the panel clicked last (Layers, Project frames or Project assets)`)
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
      canvas: cloneCanvas(c.canvas), dirty: true, note: c.shot ? '3D shot' : 'pasted', ...(c.shot ? { shot: c.shot } : {}) }
    insertAbove(l, active)
    setSelection(null)
    changed(l)
    setStatus(`Pasted as a new layer${s < 1 ? ` (scaled to ${Math.round(s * 100)}%)` : ''}: the Picker (V) moves it`)
  }
  /** Copied pixels as a new frame (fitted into the project's frame shape, after the open one), which opens. */
  const pasteFrame = async (c: Clip) => {
    const p = projectRef.current
    if (!p) return
    try {
      const after = docRef.current?.kind === 'frames' ? docRef.current.id : undefined
      const f = await api.addFrame(p.slug, { name: short(c.name, 40), image: c.canvas.toDataURL('image/png'), after, shot: c.shot })
      const fresh = await api.project(p.slug)
      setProject(fresh)
      projectRef.current = fresh
      pickFrame(f.id)
      setStatus(`Pasted as a new frame "${f.name}"`)
    } catch (e) { setStatus(`Could not make a frame: ${(e as Error).message}`) }
  }
  /** Copied pixels as a new picture asset. */
  const pasteAsset = async (c: Clip) => {
    const p = projectRef.current
    if (!p) return
    try {
      setAssets(await api.addAsset(p.slug, short(c.name, 60), c.canvas.toDataURL('image/png'), c.shot))
      setStatus(`Pasted as a new asset "${short(c.name, 40)}"${c.shot ? ' (it keeps its 3D camera)' : ''}`)
    } catch (e) { setStatus(`Could not add the asset: ${(e as Error).message}`) }
  }
  const pasteInto = (c: Clip) => (pasteTo === 'frames' ? pasteFrame(c) : pasteTo === 'assets' ? pasteAsset(c) : pasteClip(c))
  /** Ctrl+V: an image another program put on the system clipboard, else (or if it is this app's own copy) the copy,
   *  into the panel clicked last: Layers (or the canvas) a new layer, Project frames a new frame, Project assets an asset. */
  const onPaste = useRef<(e: ClipboardEvent | null) => void>(() => {})
  const pasteSeen = useRef(true)
  onPaste.current = async (e: ClipboardEvent | null) => {
    pasteSeen.current = true
    const t = (e?.target ?? document.activeElement) as HTMLElement | null
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t?.isContentEditable) return
    if (am || adjust || document.querySelector('.ed-modal')) return // (a modal is open: nothing changes underneath it)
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

  /** While an AI request with this job id runs: what the service says it is doing (loading a model, waiting for the
   *  GPU, a step of the work) shows on the busy card. Returns the stop function. */
  const watchJob = (job: string) => {
    let live = true
    const poll = async () => {
      try {
        const r = await (await fetch(`/ai/progress?ids=${job}`)).json() as {
          ready: boolean; service: { stage: string } | null; jobs: Record<string, { stage: string; frac: number | null }> }
        if (!live) return
        const j = r.jobs[job]
        setBusyStage(!r.ready && r.service ? `The AI is starting: ${r.service.stage}` : j?.stage
          ? `${j.stage}${j.frac != null ? ` (${Math.round(j.frac * 100)}%)` : ''}` : 'Sending the picture to the AI')
      } catch { if (live) setBusyStage('Waiting for the AI service') }
    }
    poll()
    const t = window.setInterval(poll, 700)
    return () => { live = false; window.clearInterval(t); setBusyStage('') }
  }

  /** An AI request started from the asset manager: the busy card (with the service's stages) until done() is called;
   *  null while another request runs. */
  const busyJob = (label: string) => {
    if (busy) return null
    const job = Math.random().toString(36).slice(2, 12)
    setBusy(label)
    const stop = watchJob(job)
    return { job, done: () => { stop(); setBusy(''); setBusyStage('') } }
  }

  // --- AI on the active layer ------------------------------------------------------------------------------------------
  const runAi = async (label: string, job: () => Promise<string>) => {
    if (busy) return
    const t0 = performance.now()
    setBusy(label)
    try {
      const msg = await job()
      setStatus(`${msg} (${((performance.now() - t0) / 1000).toFixed(1)} s)`)
    } catch (e) {
      setStatus(`${label.replace(/…$/, '')} failed: ${(e as Error).message}`)
    } finally {
      setBusy('')
    }
  }

  /** Something new drawn into the frame by a prompt, kept as its own layer (only what changed). */
  const aiAdd = () => runAi('Adding a layer…', async () => {
    const d = docRef.current!
    const text = prompt.trim()
    const w = d.width, h = d.height
    const before = composite(d, { background: '#ffffff' })
    const instr = /^(add|put|place|draw|insert|give|show)\b/i.test(text) ? text : `Add ${text}`
    const r = await aiEdit(before.toDataURL('image/jpeg', 0.92), instr)
    const res = imageData(await toFrameCanvas(r.image, w, h))
    const ch = changedMask(imageData(before), res)
    const sel = selection ? selectionMask(selection, w, h, 3) : null
    let total = 0
    for (let i = 0; i < w * h; i++) {
      const a = sel ? ch[i] * sel[i] : ch[i]
      res.data[i * 4 + 3] = a * 255
      total += a
    }
    if (total < w * h * 0.0008) throw new Error('nothing visible was added; try describing it differently')
    const canvas = newCanvas(w, h)
    ctx2d(canvas).putImageData(res, 0, 0)
    pushUndo('AI layer')
    const l: Layer = { id: uid(), name: short(text, 30), visible: true, opacity: 1, matrix: [...IDENTITY], canvas, dirty: true, note: instr }
    insertAbove(l, active)
    changed(l)
    return `Added "${short(text, 30)}" as a new layer (${((total / (w * h)) * 100).toFixed(1)}% of the frame)`
  })

  // --- image adjustments (the Image menu) -----------------------------------------------------------------------------
  // One at a time, on the active layer (or the asset's image), in place. The result shows instead of the layer until
  // Apply; Cancel (or Esc, or opening another frame) leaves the layer as it was.
  const startAdjust = (kind: AdjKind) => {
    const d = docRef.current
    const layer = d?.layers.find((l) => l.id === d.activeId)
    if (!d || !layer) return setStatus('Pick a layer to adjust first')
    if (!layer.visible) return setStatus(`"${layer.name}" is hidden: show it to adjust it`)
    if (kind === 'camera' && layer.shot) { // taken in a 3D view: pick that camera up again (copy the new shot back)
      const from = assetsRef.current.find((x) => x.id === layer.shot!.asset && (x.plan || x.model))
      if (from) {
        setAm({ asset: from, tab: '3d', shot: layer.shot })
        return setStatus(`"${short(layer.name, 24)}" was taken in the 3D view of "${short(from.name, 24)}": move the camera, Copy shot, then Ctrl+V on Layers`)
      }
      setStatus(`The 3D asset this layer was taken in is gone: simulating the move from the picture's depth instead`)
    }
    if (ADJUSTMENTS.find((a) => a.kind === kind)?.ai && kind !== 'camera' && ai !== 'ready')
      return setStatus(ai === 'off' ? 'The AI service is not running' : `The AI service is still loading: ${aiLoading || 'starting'}`)
    const alone = composite(d, { only: { ...layer, opacity: 1 } })
    const a = alphaMask(imageData(alone))
    const opaque = a.reduce((s, v) => s + v, 0) / a.length > 0.97
    const below = { ...d, layers: d.layers.slice(0, d.layers.indexOf(layer) + 1).map((l) => (l === layer ? { ...l, opacity: 1 } : l)) }
    const context = composite(below, { background: '#ffffff' })
    const target: Target = { docId: d.id, layer, width: d.width, height: d.height, selection, alone, context, opaque,
      name: d.kind === 'assets' ? `asset “${short(d.name, 24)}”` : `layer “${short(layer.name, 24)}”` }
    setPreview(null)
    setAdjust({ kind, target })
    if (kind === 'camera') {
      setCamMoves({ ...NO_MOVE })
      // the camera films the layer on white paper (on its own: an opaque layer hides what is below it anyway)
      const c = newCanvas(d.width, d.height)
      const x = ctx2d(c)
      x.fillStyle = '#fff'
      x.fillRect(0, 0, c.width, c.height)
      x.drawImage(alone, 0, 0)
      setCamSource({ key: `${d.id}|${layer.id}|${Date.now()}`, canvas: c })
    }
  }
  const cancelAdjust = () => {
    setAdjust(null)
    setPreview(null)
    setCamSource(null)
  }
  const applyAdjust = (p: Preview, label: string) => {
    const d = docRef.current, a = adjust
    const layer = a && d?.id === a.target.docId ? d.layers.find((l) => l.id === a.target.layer.id) : null
    cancelAdjust()
    if (!d || !layer) return setStatus('The layer is gone: nothing was changed')
    pushUndo(label.length > 40 ? `${label.slice(0, 39)}…` : label)
    layer.matrix = [...p.matrix]
    if (p.layers && d.kind === 'frames') { // several layers: the layer becomes the first, the others go above it
      const [first, ...rest] = p.layers
      layer.canvas = first.canvas
      let below = layer
      for (const r of rest) {
        const l: Layer = { id: uid(), name: `${short(layer.name, 24)} ${r.name}`, visible: true, opacity: r.opacity ?? 1,
          matrix: [...p.matrix], canvas: r.canvas, dirty: true, note: label }
        insertAbove(l, below)
        changed(l)
        below = l
      }
    } else layer.canvas = p.canvas // (an asset has no layers: all of them together)
    changed(layer)
    setStatus(`${short(label, 40)}: applied to ${a!.target.name}. Ctrl+Z undoes it`)
  }
  /** The camera never replaces what it filmed: from an asset it makes a new asset, in a frame a new layer above the
   *  one it filmed (so the original stays to compare and to go back to). */
  const applyCamera = async (url: string, label: string) => {
    const t = adjust?.target, d = docRef.current, p = projectRef.current
    if (!t || !d || !p || d.id !== t.docId) return
    const canvas = await toFrameCanvas(url, t.width, t.height)
    const name = `${short(d.kind === 'assets' ? d.name : t.layer.name, 24)} · ${short(label, 32)}`
    if (d.kind === 'assets') {
      try {
        const list = await api.addAsset(p.slug, name, canvas.toDataURL('image/png'))
        setAssets(list)
        cancelAdjust()
        setStatus(`Simulated camera move: saved as a new asset "${name}"; the original is unchanged`)
      } catch (e) { setStatus(`Could not save the new asset: ${(e as Error).message}`) }
      return
    }
    const below = d.layers.find((l) => l.id === t.layer.id) ?? null
    cancelAdjust()
    pushUndo('Simulated camera move')
    const l: Layer = { id: uid(), name, visible: true, opacity: 1, matrix: [...IDENTITY], canvas, dirty: true, note: `camera: ${label}` }
    insertAbove(l, below)
    changed(l)
    setStatus(`Simulated camera move: added as a new layer "${name}" above "${short(t.layer.name, 24)}". Ctrl+Z undoes it`)
  }
  // another frame opened (or the project closed): the adjustment ends, unapplied
  useEffect(() => { if (adjust && doc?.id !== adjust.target.docId) cancelAdjust() }, [doc?.id, adjust])
  const imageMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const d = docRef.current
    const layer = d?.layers.find((l) => l.id === d.activeId)
    const on = !d || !layer ? 'nothing (pick a layer)' : d.kind === 'assets' ? `asset “${short(d.name, 22)}”` : `layer “${short(layer.name, 22)}”`
    // the camera tool opens before the AI service is up: it shows the picture and what it is waiting for
    const waits = (a: (typeof ADJUSTMENTS)[number]) => !!a.ai && a.kind !== 'camera' && ai !== 'ready'
    setMenu({ x: r.left, y: r.bottom + 4, title: adjust ? 'Apply or cancel the open adjustment first' : `Adjust ${on}`, items: [...ADJUSTMENTS.map((a) => ({
      label: a.label + (!a.ai || ai === 'ready' ? '' : ai === 'off' ? ' (AI off)' : a.kind === 'camera' ? ' (AI still loading)'
        : ` (AI loading: ${aiLoading.replace(/ \(.*\)$/, '') || 'starting'})`),
      icon: { camera: <Camera size={14} />, levels: <SunMedium size={14} />, prompt: <Sparkles size={14} />, sketch: <PenLine size={14} /> }[a.kind],
      disabled: !layer || !!adjust || waits(a),
      run: () => startAdjust(a.kind),
    })), { label: 'Filters… (blur, sharpen, hue, find edges…)', icon: <Wand2 size={14} />, disabled: !layer || !!adjust, run: () => setFiltering(true) }] })
  }
  /** Predict floor plan (a picture asset): the AI sketches a floor plan around the picture's camera (measured from its
   *  depth indoors), kept as a new floor plan asset and opened; the 3D view starts where the picture was taken. */
  const predictPlan = async (src: HTMLCanvasElement, assetName: string) => {
    const p = projectRef.current
    if (!p || busy) return
    const name = short(assetName, 30)
    const scale = Math.min(1, 1280 / Math.max(src.width, src.height))
    const sized = newCanvas(Math.round(src.width * scale), Math.round(src.height * scale))
    ctx2d(sized).drawImage(src, 0, 0, sized.width, sized.height)
    const picture = sized.toDataURL('image/jpeg', 0.9)
    const small = newCanvas(Math.min(640, sized.width), Math.round(Math.min(640, sized.width) * sized.height / sized.width))
    ctx2d(small).drawImage(sized, 0, 0, small.width, small.height)
    const job = Math.random().toString(36).slice(2, 12)
    const t0 = performance.now()
    setBusy(`Predicting a set plan from "${name}" (usually 15–60 s)`)
    let stop = watchJob(job)
    try {
      const res = await fetch('/ai/setplan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image: picture, job }) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.detail || body.error || `The AI service answered ${res.status}`)
      stop(); stop = () => {}
      setBusyStage('Saving the plan to Project assets')
      const r = body as PredictedPlan
      const plan = { ...fromPrediction(r), source: small.toDataURL('image/jpeg', 0.8) }
      if (!plan.rooms.length) throw new Error('the AI drew no rooms')
      const added = await api.addPlanAsset(p.slug, `${r.summary || name} plan`, plan, planPicture(plan).toDataURL('image/png'))
      setAssets(added.assets)
      const a = added.assets.find((x) => x.id === added.id)
      if (a) { setNav({ where: 'assets', id: a.id }); setAm({ asset: a, tab: 'plan' }) }
      setStatus(`Predicted "${a?.name}": ${plan.rooms.length} spaces, ${plan.openings.length} openings. A guess: change it, then the 3D view (it starts where the picture was taken)`)
    } catch (e) {
      setStatus(`Could not predict a plan: ${(e as Error).message}`)
    } finally {
      stop()
      setBusy('')
      setBusyStage('')
      void t0
    }
  }
  /** Make 3D model… (a picture asset): the picture, cropped to what it covers, goes to the model maker. */
  const makeModel = (src: HTMLCanvasElement, name: string) => {
    const b = alphaBox(src)
    if (!b) return setStatus(`"${name}" is empty: nothing to model`)
    const canvas = newCanvas(b.w, b.h)
    ctx2d(canvas).drawImage(src, -b.x, -b.y)
    setMaker({ canvas, name: short(name, 30) })
  }
  const keepModel = async (name: string, glb: string, picture: string) => {
    const p = projectRef.current
    if (!p) return
    const list = await api.addModelAsset(p.slug, name, glb, picture)
    setAssets(list)
    setMaker(null)
    const made = list.filter((x) => x.model).sort((x, y) => (y.created || 0) - (x.created || 0))[0]
    if (made) setAm({ asset: made })
    setStatus(`Kept "${name}" as a 3D asset: click it in Project assets to turn it and find a shot`)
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
      const body: FrameJson = {
        id: d.id, name: d.name, width: d.width, height: d.height, activeLayer: d.activeId,
        layers: d.layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, matrix: l.matrix,
          note: l.note, image: l.dirty ? l.canvas.toDataURL('image/png') : undefined })),
      }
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

  // --- the asset manager's Copy: on the clipboard (this app's, with its 3D camera, and the system's) ---------------------
  const copyFromAsset = (canvas: HTMLCanvasElement, name: string, shot?: ShotMeta) => {
    setClip({ canvas, x: -1, y: -1, name, shot })
    try {
      const png = new Promise<Blob>((res, rej) => canvas.toBlob((bl) => (bl ? res(bl) : rej(new Error('png'))), 'image/png'))
      navigator.clipboard?.write([new ClipboardItem({ 'image/png': png })]).catch(() => {})
    } catch { /* this app's copy still pastes */ }
    setStatus(`Copied "${short(name, 40)}": close the asset, click Layers, Project frames or Project assets, and press Ctrl+V`)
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
    setMenu({ x: e.clientX, y: e.clientY, title: f?.name, items: [
      { label: 'Duplicate frame', icon: <Copy size={14} />, run: () => duplicateFrame(id, onTimeline) },
      { label: 'Delete frame…', icon: <Trash2 size={14} />, danger: true, run: () => deleteFrame(id) },
    ] })
  }

  // --- assets ------------------------------------------------------------------------------------------------------------
  const importAssets = async (files: FileList | File[]) => {
    const p = projectRef.current
    if (!p) return
    const imgs = Array.from(files).filter((f) => /image\/(png|jpeg)/.test(f.type))
    const glbs = Array.from(files).filter((f) => /\.glb$/i.test(f.name))
    if (!imgs.length && !glbs.length) return setStatus('Only PNG and JPEG images, or GLB 3D models, can be added as assets')
    let list = assets
    for (const f of imgs) list = await api.addAsset(p.slug, f.name.replace(/\.\w+$/, ''), await readFileAsDataUrl(f))
    for (const f of glbs) {
      try {
        setStatus(`Opening the 3D model "${f.name}"…`)
        const buf = await f.arrayBuffer()
        const m = await loadGlb(buf)
        list = await api.addModelAsset(p.slug, f.name.replace(/\.\w+$/, ''), await bufferToBase64(buf), modelPicture(m).toDataURL('image/png'))
      } catch (e) { setStatus(`Could not add "${f.name}": ${(e as Error).message}`); return setAssets(list) }
    }
    setAssets(list)
    const n = imgs.length + glbs.length
    setStatus(`Added ${n} asset${n === 1 ? '' : 's'}${glbs.length ? ` (${glbs.length} 3D: click to turn and find a shot)` : ''}`)
  }
  const keepGenerated = async (images: { image: string; name: string }[]) => {
    const p = projectRef.current
    if (!p) return
    let list = assets
    for (const g of images) list = await api.addAsset(p.slug, g.name, g.image)
    setAssets(list)
    setStatus(`Kept ${images.length} new asset${images.length === 1 ? '' : 's'}`)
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
    const canvas = await assetImage(id)
    if (docRef.current !== d) return // another frame opened meanwhile
    const s = Math.min(1, (0.9 * d.width) / canvas.width, (0.9 * d.height) / canvas.height)
    const c = at ?? { x: d.width / 2, y: d.height / 2 }
    pushUndo('Add asset')
    const l: Layer = { id: uid(), name: a.name, visible: true, opacity: 1, matrix: [s, 0, 0, s, c.x - (s * canvas.width) / 2, c.y - (s * canvas.height) / 2],
      canvas, dirty: true, note: `asset: ${a.name}` }
    if (ref === null) { d.layers.unshift(l); d.activeId = l.id } // under everything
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
      { label: open?.kind === 'frames' ? `Add to “${short(open.name, 18)}” as a layer` : 'Add to a frame as a layer (open a frame first)',
        icon: <Plus size={14} />, run: () => addAssetLayer(a.id), disabled: open?.kind !== 'frames' },
      { label: 'New frame from this asset', icon: <FilePlus2 size={14} />, run: () => frameFromAsset(a.id) },
      { label: 'Change with AI…', icon: <Sparkles size={14} />, run: () => setGen({ source: a }) },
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
      if (am?.asset.id === a.id) setAm(null)
      setAssets(await api.deleteAsset(p.slug, a.id))
      setStatus(`Deleted "${a.name}" (moved to the project's .trash folder)`)
    } catch (e) {
      setStatus(`Could not delete "${a.name}": ${(e as Error).message}`)
    }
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
    if (adjust) return setStatus('Apply or cancel the open adjustment first')
    setAm({ asset: a })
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
    if (am) return // (the asset manager has its own keys)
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
    if (k.startsWith('arrow') && nav) { e.preventDefault(); return step(k.slice(5) as 'left' | 'right' | 'up' | 'down') }
    if (k === 'v') setTool('move')
    else if (k === 'b') setTool('brush')
    else if (k === 'e') setTool('eraser')
    else if (k === 'l') setTool('lasso')
    else if (k === 'x') { setFg(bg); setBg(fg) }
    else if (k === 'd') { setFg('#1a1a1a'); setBg('#ffffff') }
    else if (k === '[' || k === ']') {
      const f = k === ']' ? 1.2 : 1 / 1.2
      if (tool === 'eraser') setEraser((b) => ({ ...b, size: Math.max(1, Math.min(400, Math.round(b.size * f) || 1)) }))
      else setBrush((b) => ({ ...b, size: Math.max(1, Math.min(400, Math.round(b.size * f) || 1)) }))
    } else if (k === 'delete' || k === 'backspace') { if (selection) { e.preventDefault(); clearSelection() } }
    else if (k === 'escape') setSelection(null)
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])

  const curBrush = tool === 'eraser' ? eraser : brush
  const setCurBrush = (b: Partial<Brush>) => (tool === 'eraser' ? setEraser((x) => ({ ...x, ...b })) : setBrush((x) => ({ ...x, ...b })))
  // (the AI actions — aiChange, aiAdd, openCamera — are kept but have no buttons for now)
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
    <div className={`ed paste-${pasteTo} ${clip ? 'has-clip' : ''}`} onPointerDownCapture={(e) => {
      const t = e.target as HTMLElement
      const to: PasteTo | null = t.closest('.ed-assets') ? 'assets' : t.closest('.ed-frames, .ed-timeline') ? 'frames'
        : t.closest('.ed-layers, .ed-main, .ed-tools') ? 'layers' : null
      if (to && to !== pasteTo) setPasteTo(to)
    }}>
      <header className="ed-top">
        <button className="ed-logo" onClick={() => setAbout(true)} title="About Storyboard Assistant: what it is for, what works so far">Storyboard</button>
        <button className="ed-project" onClick={projectMenu} title={`${project.file}\nClick for project options`}>
          {project.title} <Caret size={13} />
        </button>
        <button className="ed-project" onClick={imageMenu} disabled={!doc}
          title="Image adjustments for the active layer (or the asset): simulated camera move, 3D model, brightness / contrast, AI prompt, Board style">
          Image <Caret size={13} />
        </button>
        <span className="ed-sep" />
        {doc && <input className="ed-frame-name" key={doc.id} defaultValue={doc.name} onBlur={(e) => renameFrame(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} title="Frame name" />}
        <button className="ed-icon" onClick={undo} disabled={!undoStack.current.length} title="Undo (Ctrl+Z)"><Undo2 size={16} /></button>
        <button className="ed-icon" onClick={redo} disabled={!redoStack.current.length} title="Redo (Ctrl+Shift+Z)"><Redo2 size={16} /></button>
        <span className="ed-status">{busy ? '' : status}</span>
        <span className={`ed-pill ${saveState}`}>{{ saved: 'Saved', saving: 'Saving…', unsaved: 'Unsaved', error: 'Not saved' }[saveState]}</span>
        <span className={`ed-pill ai-${ai}`} title={`Local AI service (ai/server.py)${aiLoading ? `: ${aiLoading}` : ''}`}>
          {ai === 'ready' ? 'AI ready' : ai === 'checking' ? `AI loading${aiLoading ? `: ${aiLoading.replace(/ \(.*\)$/, '')}` : '…'}` : 'AI off'}
        </span>
      </header>
      {busy && <BusyCard label={busy} stage={busyStage} />}

      <aside className="ed-tools">
        <div className="ed-toolgrid">
          <ToolButton on={tool === 'move'} onClick={() => setTool('move')} label="Picker: move, scale, rotate, skew (V)"><MousePointer2 size={18} /></ToolButton>
          <ToolButton on={tool === 'brush'} onClick={() => setTool('brush')} label="Pen / brush (B)"><BrushIcon size={18} /></ToolButton>
          <ToolButton on={tool === 'eraser'} onClick={() => setTool('eraser')} label="Eraser (E)"><Eraser size={18} /></ToolButton>
          <ToolButton on={tool === 'lasso'} onClick={() => setTool('lasso')} label="Lasso (L)"><Lasso size={18} /></ToolButton>
        </div>
        <div className="ed-options">
          {(tool === 'brush' || tool === 'eraser') && (
            <>
              <h4>{tool === 'brush' ? 'Brush' : 'Eraser'}</h4>
              <Slider label="Size" value={curBrush.size} min={1} max={200} unit="px" onChange={(v) => setCurBrush({ size: v })} />
              <Slider label="Softness" value={Math.round(curBrush.softness * 100)} min={0} max={100} unit="%" onChange={(v) => setCurBrush({ softness: v / 100 })} />
              <Slider label="Flow" value={Math.round(curBrush.flow * 100)} min={1} max={100} unit="%" onChange={(v) => setCurBrush({ flow: v / 100 })} />
              <BrushPreview brush={curBrush} color={tool === 'eraser' ? '#888888' : fg} />
              <p className="ed-hint">[ ] size{tool === 'brush' ? ' · Alt+click picks a colour' : ''}{selection ? ' · paints inside the selection only' : ''}</p>
            </>
          )}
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
              <p className="ed-hint">Draw around an area. Copy and cut, the brush and the AI actions then work inside it.</p>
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
          onChanged={(id, kind) => changed(docRef.current?.layers.find((l) => l.id === id), kind === 'pixels')}
          onActivate={setActive}
          onPickColor={setFg}
          onStatus={setStatus}
          onDropAsset={addAssetLayer}
          preview={null}
        />
      </main>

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
                onSelect={() => setActive(l.id)} onToggle={() => toggleVisible(l)}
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
          {active && (
            <div className="ed-opacity">
              <Slider label="Opacity" value={Math.round(active.opacity * 100)} min={0} max={100} unit="%"
                onChange={(v) => { active.opacity = v / 100; changed(active, false) }} />
            </div>
          )}
        </section>
        )}
        <FramesPanel project={project} frames={frames} sort={sort} onSort={setSort} openId={doc?.id} picked={nav?.where === 'frames' ? nav.id : null} onPick={pickFrame}
          onImport={importFiles} onNew={newFrame} onDelete={deleteFrame} onMenu={(e, id) => frameMenu(e, id, false)} onAsset={addAssetToFrame}
          dupId={doc?.kind === 'frames' ? doc.id : nav?.where === 'frames' ? nav.id : null}
          onDuplicate={(id) => duplicateFrame(id, false, true).catch((e) => setStatus(`Could not duplicate: ${(e as Error).message}`))} />
        <AssetsPanel assets={assets} openId={am?.asset.id ?? null} picked={nav?.where === 'assets' ? nav.id : null}
          onPick={pickAsset} onImport={importAssets} onMenu={assetMenu} onNewPlan={newSetPlan}
          onGenerate={(a) => setGen({ source: a })} />
      </aside>

      <Timeline project={project} openId={doc?.id} picked={nav?.where === 'timeline' ? nav.index : null} onPick={pickTimeline} onAsset={addAssetToFrame}
        onChange={(t) => { setTimeline(t); if (nav?.where === 'timeline') setNav(null) }} onAddFrame={addToTimeline}
        onMenu={(e, id) => frameMenu(e, id, true)} onDuration={setDuration} onExport={() => setExporting(true)} />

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
                <AdjustPanel key={`${adjust.kind}|${adjust.target.layer.id}`} kind={adjust.kind} target={adjust.target} aiReady={ai === 'ready'}
                  onPreview={setPreview} onApply={applyAdjust} onCancel={cancelAdjust}
                  camera={<CameraControls moves={camMoves} scene={camScene} onMoves={setCamMoves} />} />
              </aside>
              <section className="am-center"><div className="am-view">
                {adjust.kind === 'camera'
                  ? <CameraView source={camSource} moves={camMoves} onMoves={setCamMoves} aiReady={ai === 'ready'} aiWait={ai === 'off' ? 'off' : aiLoading}
                      onScene={setCamScene} onApply={applyCamera} onCancel={cancelAdjust} />
                  : <AdjustPreview doc={doc} layerId={adjust.target.layer.id} preview={preview} />}
                {preview?.compare && (
                  <Compare original={preview.compare.original} result={preview.canvas} title={preview.compare.title}
                    status={preview.compare.status} busy={preview.compare.busy} />
                )}
              </div></section>
            </div>
          </div>
        </div>
      )}
      {am && (
        <AssetManager open={am} slug={project.slug} frame={{ width: project.frameWidth, height: project.frameHeight }} assets={assets}
          aiReady={ai === 'ready'} aiWait={ai === 'off' ? 'off' : aiLoading} onClose={closeAm} onAssets={setAssets}
          onOpen={setAm} onCopy={copyFromAsset} onPredict={predictPlan} onMakeModel={makeModel}
          onGenerate={(a) => setGen({ source: a })} onDelete={setDelAsk} onStatus={setStatus}
          assetImage={(id) => assetImage(id)} onBusy={busyJob} />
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
      {maker && <ModelMaker source={maker.canvas} name={maker.name} onKeep={keepModel} onClose={() => setMaker(null)} />}

      {exporting && <ExportDialog project={project} onClose={() => setExporting(false)}
        getDoc={async (id) => { if (docRef.current?.id === id) await flushSave(); return loadDoc(project.slug, id) }} />}
      {gen && <AssetGenerator source={gen.source} aiReady={ai === 'ready'} onKeep={keepGenerated} onClose={closeGen}
        sourceImage={async (id) => (await assetImage(id, '#ffffff')).toDataURL('image/png')} />}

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

/** The project's assets: documents like frames (usually one layer). A click opens one in the main view; dragging
 *  one into the main view adds it to whatever is open as a new layer. */
function AssetsPanel({ assets, openId, picked, onPick, onImport, onMenu, onGenerate, onNewPlan }: {
  onNewPlan: () => void
  assets: Asset[]; openId: string | null; picked: string | null; onPick: (id: string) => void
  onImport: (f: FileList | File[]) => void; onMenu: (e: React.MouseEvent, a: Asset) => void
  onGenerate: (from: Asset | null) => void
}) {
  const [over, setOver] = useState(false)
  return (
    <section className={`ed-panel ed-assets ${over ? 'drop' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); if (e.dataTransfer.files.length) { e.preventDefault(); onImport(e.dataTransfer.files) } }}>
      <div className="ed-panel-head">
        <span>Project assets <em>{assets.length}</em></span>
      </div>
      <div className="ed-asset-actions">
        <label className="ed-btn" title="Add images (character turnarounds, backgrounds…) or GLB 3D models (or drop files here)">
          <ImagePlus size={14} /> Import…<input type="file" accept="image/png,image/jpeg,.glb,model/gltf-binary" multiple hidden onChange={(e) => { if (e.target.files) onImport(e.target.files); e.target.value = '' }} />
        </label>
        <button className="ed-btn" onClick={onNewPlan} title="New floor plan: draw rooms, hallways and courtyards from above, then fly a camera through it in 3D">
          <House size={14} /> Floor plan
        </button>
        <button className="ed-btn" onClick={() => onGenerate(null)} title="New picture assets made by the AI from a prompt">
          <Sparkles size={14} /> Gen AI
        </button>
      </div>
      <div className="ed-asset-grid">
        {assets.map((a) => (
          <figure key={a.id} className={`ed-asset ${a.id === openId ? 'open' : ''} ${a.id === picked ? 'picked' : ''}`} data-id={a.id}
            draggable title={a.plan ? `${a.name} (floor plan: click to edit it and fly through it in 3D)`
              : a.model ? `${a.name} (3D model: click to turn it and take shots)` : `${a.name} (${a.width}×${a.height}: click for tools; drag onto a frame to add it as a layer)`}
            onDragStart={(e) => { e.dataTransfer.setData('text/asset-id', a.id); e.dataTransfer.effectAllowed = 'copy' }}
            onClick={() => onPick(a.id)} onContextMenu={(e) => onMenu(e, a)}>
            <div className="ed-asset-img"><img src={a.url} alt="" draggable={false} /></div>
            {a.model && <span className="ed-asset-3d">3D</span>}
            {a.plan && <span className="ed-asset-3d">Plan</span>}
            {a.shot && <span className="ed-asset-3d ed-asset-shot" title="A shot from a 3D view: Simulate camera move picks that camera up again">Shot</span>}
            <figcaption>{a.name}</figcaption>
          </figure>
        ))}
        {!assets.length && <div className="ed-assets-empty">Drop character turnarounds, backgrounds and other reference images here</div>}
      </div>
      {!!assets.length && <p className="ed-hint ed-frames-hint">Click to open its tools · drag onto a frame to add as a layer · right-click for more</p>}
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

/** A sample stroke, painted with the same dabs, spacing and flow as the real brush: one rising stroke that
 *  loops over itself in the middle. A single pass shows what one stroke lays down at this flow; where the loop
 *  crosses, the second pass builds up darker, as it would on the canvas. At 100% flow it is solid throughout.
 *  Softness shows on the edges; the ends taper slightly. Big brushes are drawn smaller. */
function BrushPreview({ brush, color }: { brush: Brush; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!
    const x = ctx2d(c)
    const W = c.width, H = c.height, k = W / 160 // canvas px per CSS px
    x.clearRect(0, 0, W, H)
    const size = Math.max(1, Math.min(brush.size, 14) * k)
    const stamp = makeStamp(size, brush.softness, color)
    // a prolate cycloid: moving right, it runs backwards for a moment at t = 0.5, which makes the loop;
    // the slope makes it a rising stroke rather than a symmetric curve
    const raw = (t: number) => {
      const a = t * Math.PI * 2
      return { x: t + 0.32 * Math.sin(a), y: -0.3 * Math.cos(a) - 0.35 * t }
    }
    const N = 400
    const pts = Array.from({ length: N + 1 }, (_, i) => raw(i / N))
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y)
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
    const pad = size / 2 + 3 * k
    const fit = (p: { x: number; y: number }) => ({
      x: pad + ((p.x - x0) / (x1 - x0)) * (W - 2 * pad),
      y: pad + ((p.y - y0) / (y1 - y0)) * (H - 2 * pad),
    })
    let prev = fit(pts[0]), rest = 0
    for (let i = 0; i <= N; i++) {
      const t = i / N
      const q = fit(pts[i])
      const pressure = Math.max(0.35, Math.min(1, t / 0.08, (1 - t) / 0.12))
      const r = Math.max(0.5, (size / 2) * pressure)
      const step = dabStep(r)
      x.globalAlpha = dabAlpha(brush.flow, r)
      const dist = Math.hypot(q.x - prev.x, q.y - prev.y)
      let s = i === 0 ? 0 : step - rest
      for (; s <= dist; s += step) {
        const f = dist ? s / dist : 0
        x.drawImage(stamp, prev.x + (q.x - prev.x) * f - r, prev.y + (q.y - prev.y) * f - r, 2 * r, 2 * r)
      }
      rest = dist - (s - step)
      prev = q
    }
    x.globalAlpha = 1
  }, [brush, color])
  return <canvas ref={ref} width={320} height={100} className="ed-brush-preview" />
}

function LayerRow({ layer, active, dropMark, onSelect, onToggle, onRename, onDragOverRow, onDrop, onAsset, onDragEnd }: {
  layer: Layer; active: boolean; version: number; dropMark: 'above' | 'below' | null; onSelect: () => void; onToggle: () => void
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
    <li className={`ed-layer ${active ? 'on' : ''} ${layer.visible ? '' : 'hidden'} ${dropMark ? `drop-${dropMark}` : ''}`} onClick={onSelect} draggable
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
      title={layer.note ? `Made by: ${layer.note}` : undefined}>
      <button className="ed-eye" onClick={(e) => { e.stopPropagation(); onToggle() }} title={layer.visible ? 'Hide' : 'Show'}>
        {layer.visible ? <Eye size={14} /> : <EyeOff size={14} />}
      </button>
      <canvas ref={thumb} width={44} height={28} className="ed-layer-thumb" />
      {editing
        ? <input autoFocus defaultValue={layer.name} onClick={(e) => e.stopPropagation()}
            onBlur={(e) => { setEditing(false); if (e.target.value.trim()) onRename(e.target.value.trim()) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur() }} />
        : <span onDoubleClick={() => setEditing(true)}>{layer.name}</span>}
      {layer.note && <Sparkles size={11} className="ed-layer-ai" />}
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
function Clip({ id, open, picked, onAsset, children, ...rest }: {
  id: string; open: boolean; picked: boolean; onAsset: (frameId: string, assetId: string) => void; children: React.ReactNode
  onDragStart: (e: React.DragEvent) => void; onClick: () => void; onContextMenu: (e: React.MouseEvent) => void
  onKeyDown: (e: React.KeyboardEvent) => void
}) {
  const drop = useAssetDrop((a) => onAsset(id, a))
  return (
    <figure className={`ed-clip ${open ? 'open' : ''} ${picked ? 'picked' : ''} ${drop.hot ? 'asset-over' : ''}`} draggable tabIndex={0}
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

function Timeline({ project, openId, picked, onPick, onChange, onAddFrame, onMenu, onDuration, onExport, onAsset }: {
  project: Project | null; openId?: string; picked: number | null; onPick: (i: number) => void; onChange: (t: string[]) => void
  onAddFrame: (frameId: string, at: number) => void; onMenu: (e: React.MouseEvent, id: string) => void
  onDuration: (id: string, seconds: number) => void; onExport: () => void; onAsset: (frameId: string, assetId: string) => void
}) {
  const [insertAt, setInsertAt] = useState<number | null>(null)
  const strip = useRef<HTMLDivElement>(null)
  const frames = new Map(project?.frames.map((f) => [f.id, f]))
  const timeline = project?.timeline ?? []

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
              <Clip id={id} open={id === openId} picked={picked === i} onAsset={onAsset}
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
      const parts = sub ? (preview.layers ?? [{ canvas: preview.canvas, opacity: 1 }]) : [{ canvas: l.canvas, opacity: 1 }]
      const m = sub ? preview.matrix : l.matrix
      for (const q of parts) {
        x.globalAlpha = l.opacity * (q.opacity ?? 1)
        x.setTransform(m[0], m[1], m[2], m[3], m[4], m[5])
        x.drawImage(q.canvas, 0, 0)
      }
    }
    x.setTransform(1, 0, 0, 1, 0, 0)
    x.globalAlpha = 1
  }, [doc, layerId, preview])
  return <div className="am-picture"><canvas ref={ref} /></div>
}
