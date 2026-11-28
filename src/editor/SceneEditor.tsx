/**
 * The smart scene editor: a frame's 3D scene, edited live in the main view, with its controls in place of the drawing
 * tools (Camera, Objects, Board style). Every change goes straight into the frame (its scene picture and how far each
 * pixel of it is, so drawn layers hide behind what stands in front of them: doc.ts drawLayer); Ctrl+Z undoes it.
 * Opened from a 3D asset instead (no frame's scene), it offers a new frame from the view, or the view as the open
 * frame's scene.
 *   The mouse: Maya or Blender (a setting); the crew's moves, the lens; the objects with their lights: pick, hide,
 *   move / turn / scale, opacity; the board look.
 */
import { useEffect, useRef, useState } from 'react'
import { Box, Brush, Check, ChevronDown, ChevronRight, Eye, EyeOff, FilePlus2, Info, Layers, Lightbulb, LightbulbOff, ListTree,
  Loader2, Move3d, RotateCcw, Rotate3d, Save, Scaling, Video, X } from 'lucide-react'
import { CameraControls, NO_MOVE, type CamMoves } from './camMoves'
import { View3D, normStyle, toneSteps, DEFAULT_STYLE, type GizmoMode, type NavStyle, type SceneNode } from './view3d'
import { borderIn, store, useSize, clamp } from './AssetWindow'
import { alphaBox, isAnchor, sceneOf, shown, DEFAULT_DEPTH, type FrameDoc } from './doc'
import { plant, poseOf } from './cards'
import type { Asset, Smart3D, StyleJson, V3 } from './api'

const NAV = 'storyboard.nav3d'
const TAB = 'storyboard.tab3d'
const SHOW_LAYERS = 'storyboard.sceneShowLayers'
type Tab = 'camera' | 'objects' | 'style'
export const PRIMES = [18, 24, 35, 50, 70, 85, 100, 135]

/** A view of the scene at the frame's size: its picture, its distances, how it was made. */
export type Shot = { canvas: HTMLCanvasElement; zbuf: Float32Array; smart: Smart3D; name: string }

type Props = {
  asset: Asset
  /** live: the frame whose scene this is (every change goes into it); else the asset on its own */
  live: { doc: FrameDoc; version: number } | null
  start: Smart3D | null // the scene as it is (live: kept up to date, so an undo shows here too)
  frame: { width: number; height: number }
  openFrame: string | null // (not live) the open frame's name: the view can become its scene
  onCommit: (s: Shot) => void
  onNewFrame: (s: Shot) => void
  onUpdateFrame: (s: Shot) => void // (live) a held camera move kept in the frame itself
  onUseInFrame: (s: Shot) => void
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

/** A scene's shot rendered away from the screen (an old frame's scene that has no distances yet). */
export async function renderShot(a: Asset, smart: Smart3D, w: number, h: number) {
  const canvas = document.createElement('canvas')
  const x = new View3D(canvas)
  try {
    x.aspect = w / h
    x.setSize(64, 64)
    await x.load((await glbOf(a)).slice(0), a.scale)
    x.moves = { ...NO_MOVE, ...smart.moves }
    x.lens = smart.lens
    x.style = normStyle(smart.style)
    x.applyEdits(smart.edits ?? {}, smart.lights)
    x.setRig(smart.rig)
    const p = x.pose()
    const cam: Smart3D['cam'] = { pos: p.position.toArray() as V3, quat: p.quaternion.toArray() as [number, number, number, number], vfov: p.vfov, aspect: x.aspect }
    return { ...x.captureShot(w, h), cam, ground: x.floorY() }
  } finally { x.dispose() }
}

/** A 3D asset's first view at the frame's size, as a frame's smart scene: a three-quarter view of all of it, or for the
 *  project's floor (grid) a level view from about eye height. */
export async function defaultShot(a: Asset, w: number, h: number): Promise<Shot> {
  const canvas = document.createElement('canvas')
  const x = new View3D(canvas)
  try {
    x.aspect = w / h
    x.setSize(64, 64)
    await x.load((await glbOf(a)).slice(0), a.scale)
    x.moves = { ...NO_MOVE }
    x.lens = 35
    x.style = normStyle(undefined)
    x.home()
    if (a.role === 'grid') x.setRig({ yaw: 0, pitch: 0.06, dist: 8, target: [0, 1.15, 0] })
    const p = x.pose()
    const smart: Smart3D = { kind: '3d', asset: a.id, rig: x.rigJson(), moves: { ...NO_MOVE }, lens: x.lens, edits: {}, lights: x.lightState(),
      style: x.style, cam: { pos: p.position.toArray() as V3, quat: p.quaternion.toArray() as [number, number, number, number], vfov: p.vfov, aspect: x.aspect },
      ground: x.floorY() }
    const { canvas: pic, zbuf } = x.captureShot(w, h)
    return { canvas: pic, zbuf, smart, name: `${a.name} · ${x.lens} mm` }
  } finally { x.dispose() }
}

const grounds = new Map<string, Promise<number>>()
/** The floor's height of a scene made before it was kept with the scene (its asset and object edits). */
export function groundOf(a: Asset, smart: Smart3D) {
  const key = `${a.id}|${a.updated}|${a.scale ?? 1}|${JSON.stringify(smart.edits ?? {})}`
  let job = grounds.get(key)
  if (!job) {
    job = (async () => {
      const x = new View3D(document.createElement('canvas'))
      try {
        x.setSize(8, 8)
        await x.load((await glbOf(a)).slice(0), a.scale)
        x.applyEdits(smart.edits ?? {}, smart.lights)
        return x.floorY()
      } finally { x.dispose() }
    })()
    job.catch(() => grounds.delete(key))
    grounds.set(key, job)
  }
  return job
}

export default function SceneEditor(props: Props) {
  const { asset, live, frame } = props
  const start = props.start
  const view = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const v = useRef<View3D | null>(null)
  const size = useSize(view)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [, tick] = useState(0)
  const [moves, setMoves] = useState<CamMoves>(start ? { ...NO_MOVE, ...start.moves } : { ...NO_MOVE })
  const [lens, setLens] = useState(start?.lens ?? 35)
  const [style, setStyle] = useState<StyleJson>(() => normStyle(start?.style))
  const [tab, setTab] = useState<Tab>(() => (store.get(TAB) as Tab) || 'camera')
  useEffect(() => { store.set(TAB, tab) }, [tab])
  const [nav, setNav] = useState<NavStyle>(() => (store.get(NAV) as NavStyle) || 'maya')
  useEffect(() => { store.set(NAV, nav) }, [nav])
  const [showLayers, setShowLayers] = useState(() => store.get(SHOW_LAYERS) !== '0')
  useEffect(() => { store.set(SHOW_LAYERS, showLayers ? '1' : '0') }, [showLayers])
  const [gizmo, setGizmo] = useState<GizmoMode>('translate')
  const [nodes, setNodes] = useState<SceneNode[]>([])
  const [saving, setSaving] = useState(false)
  // (the latest of everything, for the commit that runs a moment after the last change)
  const cur = useRef({ moves, lens, style, state, props })
  cur.current = { moves, lens, style, state, props }

  const meta = (): Smart3D | null => {
    const x = v.current
    if (!x) return null
    const { moves, lens, style } = cur.current
    const p = x.pose()
    return { kind: '3d', asset: asset.id, rig: x.rigJson(), moves, lens, edits: x.edits(), lights: x.lightState(), style,
      cam: { pos: p.position.toArray() as V3, quat: p.quaternion.toArray() as [number, number, number, number], vfov: p.vfov, aspect: x.aspect },
      ground: x.floorY() }
  }
  const shot = (): Shot | null => {
    const x = v.current, m = meta()
    if (!x || !m || cur.current.state !== 'ready') return null
    const { canvas, zbuf } = x.captureShot(frame.width, frame.height)
    return { canvas, zbuf, smart: m, name: `${asset.name} · ${Math.round(m.lens * m.moves.zoom)} mm` }
  }

  // live: a moment after the last change (and not while a button is held), the frame gets the new view. A frame with
  // drawings keeps its camera: a move is held (shown live, drawings and all) until it becomes a new frame or is
  // cancelled, so the drawings are never redrawn in place.
  const committed = useRef(start ? JSON.stringify(start) : '')
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  pendingRef.current = pending
  const camKey = (m: Smart3D) => [...m.cam.pos, ...m.cam.quat, m.cam.vfov].map((n) => Math.round(n * 1e5)).join()
  // (a character's stand-in is not a drawing: it is drawn again from where it stands after a camera move)
  const drawn = (d: FrameDoc) => d.layers.some((l) => !l.scene && !isAnchor(l) && alphaBox(l.canvas))
  const timer = useRef(0)
  const held = useRef(false)
  const schedule = () => {
    if (!cur.current.props.live) return
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(commit, 300)
  }
  const commit = () => {
    if (held.current) return schedule()
    const m = meta()
    if (!m || cur.current.state !== 'ready') return
    const json = JSON.stringify(m)
    if (json === committed.current) return
    const { live: lv, start: base } = cur.current.props
    if (lv && base && camKey(m) !== camKey(base) && drawn(lv.doc)) return setPending(true)
    setPending(false)
    committed.current = json
    const s = shot()
    if (s) cur.current.props.onCommit(s)
  }
  /** The view back to the frame's scene as it is (a held camera move, and what changed with it, dropped). */
  const revert = () => {
    const x = v.current, st = cur.current.props.start
    if (!x || !st) return
    committed.current = JSON.stringify(st)
    x.resetEdits()
    x.applyEdits(st.edits ?? {}, st.lights)
    x.setRig(st.rig)
    setMoves({ ...NO_MOVE, ...st.moves })
    setLens(st.lens)
    setStyle(normStyle(st.style))
    setPending(false)
    tick((n) => n + 1)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])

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
    let stop = false
    ;(async () => {
      try {
        const buf = await glbOf(asset)
        if (stop) return
        await view3.load(buf.slice(0), asset.scale)
        if (stop) return
        view3.moves = moves
        view3.lens = lens
        view3.style = style
        if (start) { view3.applyEdits(start.edits ?? {}, start.lights); view3.setRig(start.rig) } else view3.home()
        setNodes(view3.nodes())
        cur.current.state = 'ready'
        setState('ready')
        // (a scene with no distances yet: the frame gets them now)
        if (live && !sceneOf(live.doc)?.zbuf) { committed.current = ''; commit() }
      } catch (e) { if (!stop) { setError(`Could not open the model: ${(e as Error).message}`); setState('error') } }
    })()
    return () => {
      if (pendingRef.current) cur.current.props.onStatus('The camera move was not kept: the frame keeps its view (New frame from this view keeps a move)')
      stop = true; view3.dispose(); canvas.remove(); v.current = null
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { v.current?.setSize(size.w, size.h) }, [size.w, size.h])
  useEffect(() => {
    const x = v.current
    if (!x) return
    x.moves = moves; x.lens = lens; x.style = style
    x.draw()
    schedule()
  }, [moves, lens, style]) // eslint-disable-line react-hooks/exhaustive-deps

  // the frame's scene changed elsewhere (an undo): the view follows
  useEffect(() => {
    const x = v.current
    if (!live || !start || !x || state !== 'ready') return
    if (JSON.stringify(start) === committed.current) return
    revert()
  }, [start, state]) // eslint-disable-line react-hooks/exhaustive-deps

  // the frame's drawn layers over the view, each cut (on the GPU, as the camera moves) where the scene is nearer
  const b = borderIn(size.w, size.h, frame.width / frame.height)
  useEffect(() => {
    const x = v.current
    if (!x) return
    const d = live?.doc
    const sm = d && sceneOf(d)?.smart, pose = sm?.kind === '3d' ? poseOf(sm) : null
    x.setLayers(!d || !showLayers ? [] : d.layers.filter((l) => shown(l) && !l.scene).map((l) => {
      // a picture on a card in the world, at its depth as the frame's camera sees it: a moved camera sees it in perspective
      const st = pose ? plant(l, pose, d, l.depth ?? DEFAULT_DEPTH) : null
      if (st) return { card: st, opacity: l.opacity, front: l.depth === undefined }
      const c = document.createElement('canvas')
      c.width = d.width
      c.height = d.height
      const g = c.getContext('2d')!
      g.imageSmoothingQuality = 'high'
      g.setTransform(...l.matrix)
      g.drawImage(l.canvas, 0, 0)
      return { canvas: c, depth: l.depth, opacity: l.opacity }
    }), d?.height ?? frame.height)
  }, [live?.version, live?.doc, showLayers, state]) // eslint-disable-line react-hooks/exhaustive-deps

  // the mouse
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    const x = v.current
    if (!x || state !== 'ready' || x.overGizmo()) return
    let mode = View3D.gesture(nav, e)
    if (!mode) return
    e.preventDefault()
    const el = e.currentTarget
    try { el.setPointerCapture(e.pointerId) } catch { /* (window listeners follow anyway) */ }
    const r = el.getBoundingClientRect()
    const x0 = e.clientX, y0 = e.clientY
    let lx = x0, ly = y0, moved = false
    held.current = true
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - lx, dy = ev.clientY - ly
      lx = ev.clientX; ly = ev.clientY
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return
      moved = true
      if (mode === 'pick') { if (nav === 'maya') mode = 'tumble'; else return }
      x.drag(mode as 'tumble' | 'pan' | 'dolly', dx, dy)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      held.current = false
      if (mode === 'pick' && !moved) {
        const o = x.pick(x0 - r.left, y0 - r.top)
        x.select(o)
        if (o) setTab('objects')
      }
      tick((n) => n + 1)
      if (moved) schedule()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const wheel = (e: React.WheelEvent) => { v.current?.dolly(e.deltaY * 0.0012); v.current?.draw(); tick((n) => n + 1); schedule() }

  // keys, while the pointer is over the view (they never reach the storyboard's own shortcuts then)
  const over = useRef(false)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const x = v.current
      const t = e.target as HTMLElement | null
      if (!x || !over.current || e.ctrlKey || e.metaKey || t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return
      const k = e.key.toLowerCase()
      const modes: Record<string, GizmoMode> = nav === 'maya' ? { w: 'translate', e: 'rotate', r: 'scale' } : { g: 'translate', r: 'rotate', s: 'scale' }
      let done = true
      if (modes[k]) { setGizmo(modes[k]); x.setGizmo(modes[k]) }
      else if (k === 'f' || k === '.') x.home(x.selected)
      else if (k === 'home') x.home()
      else if ((k === 'h' || k === 'delete') && x.selected) { x.setHidden(x.selected, true); x.select(null) }
      else if (k === 'escape') x.select(null)
      else done = false
      if (done) { e.preventDefault(); e.stopImmediatePropagation(); schedule() }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [nav]) // eslint-disable-line react-hooks/exhaustive-deps

  const x = v.current
  const saveAsset = async () => {
    if (!x) return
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
      <aside className="ed-tools sc-tools">
        <header className="sc-head">
          <Box size={14} />
          <b title={asset.name}>{live ? 'Smart scene' : asset.name}</b>
          <button className="ed-icon" onClick={props.onClose} title={live ? 'Back to the drawing tools (or pick a drawn layer)' : 'Close'}><X size={15} /></button>
        </header>
        <nav className="aw-tabs" role="tablist">
          {([['camera', <Video size={13} key="c" />, 'Camera'], ['objects', <ListTree size={13} key="o" />, 'Objects'], ['style', <Brush size={13} key="s" />, 'Style']] as const).map(([t, icon, label]) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)} title={t === 'style' ? 'Board style' : label}>{icon} {label}
              {t === 'objects' && edited ? <em className="aw-edited">{edited}</em> : null}</button>
          ))}
        </nav>
        <div className="aw-pane" onPointerUp={schedule} onKeyUp={schedule}>
          {tab === 'camera' && <>
            <label className="aw-row">Mouse
              <span className="aw-row">
                <select value={nav} onChange={(e) => setNav(e.target.value as NavStyle)} title="How the mouse moves the camera">
                  <option value="maya">Maya</option><option value="blender">Blender</option>
                </select>
                <span className="aw-info" title={nav === 'maya'
                  ? 'Left-drag tumble (Alt optional) · middle-drag pan · right-drag or wheel dolly · click picks · W E R move / rotate / scale · F frames the selection · Home frames everything'
                  : 'Middle-drag orbit · Shift+middle pan · Ctrl+middle or wheel zoom · Alt+left orbits too · click picks · G R S move / rotate / scale · . frames the selection · Home frames everything'}><Info size={14} /></span>
              </span>
            </label>
            <CameraControls moves={moves} scene={{ depth: x?.rig.dist ?? 5, mm: lens }} onMoves={setMoves} />
            <div className="m3-lens-wrap">
              <label className="m3-lens">Lens <input type="range" min={14} max={135} value={lens} onChange={(e) => setLens(Number(e.target.value))} /> <b>{Math.round(lens * moves.zoom)} mm</b></label>
              <div className="m3-primes">{PRIMES.map((mm) => <button key={mm} className={lens === mm ? 'on' : ''} onClick={() => setLens(mm)}>{mm}</button>)}</div>
            </div>
            <button className="ed-btn" onClick={() => x?.home()} disabled={state !== 'ready'}><RotateCcw size={14} /> Frame everything (Home)</button>
          </>}

          {tab === 'objects' && <>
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
        <div className="sc-foot">
          {live ? <>
            <label className="m3-check"><input type="checkbox" checked={showLayers} onChange={(e) => setShowLayers(e.target.checked)} /> Show the drawn layers</label>
            <p className="ed-hint">Changes go straight into the frame (Ctrl+Z undoes them). Once the frame has drawings, moving the camera makes a new frame from that view (or is cancelled): the frame keeps its view. Pick a drawn layer to draw again.</p>
          </> : <>
            <button className="ed-btn primary" onClick={() => take(props.onNewFrame)} disabled={state !== 'ready'}><FilePlus2 size={14} /> New frame from this view</button>
            {props.openFrame && <button className="ed-btn" onClick={() => take(props.onUseInFrame)} disabled={state !== 'ready'}
              title="This view becomes the open frame's smart scene (it replaces the scene it has)"><Layers size={14} /> Scene of “{props.openFrame}”</button>}
          </>}
        </div>
      </aside>
      <main className="ed-main sc-main" onPointerEnter={() => { over.current = true }} onPointerLeave={() => { over.current = false }}>
        <div className="aw-view" ref={view}>
          <div ref={host} className="aw-3d" style={{ width: size.w, height: size.h }} onPointerDown={down} onWheel={wheel}
            onContextMenu={(e) => e.preventDefault()} onAuxClick={(e) => e.preventDefault()} onMouseDown={(e) => { if (e.button === 1) e.preventDefault() }} />
          <div className="aw-border" style={{ left: b.x, top: b.y, width: b.w, height: b.h }} />
          {live && <span className="sc-badge">Live: {live.doc.name}</span>}
          {live && pending && <div className="sc-pending" role="alert">
            <span title={`“${live.doc.name}” keeps its view and drawings`}>Camera moved: the frame keeps its view</span>
            <button className="ed-btn primary" onClick={() => { const s = shot(); if (!s) return; committed.current = JSON.stringify(s.smart); setPending(false); props.onNewFrame(s) }}
              title="A new frame after this one with this view; its drawn layers redrawn as this camera sees them, flat, with new depths"><FilePlus2 size={14} /> New frame from this view</button>
            <button className="ed-btn" onClick={() => { const s = shot(); if (!s) return; committed.current = JSON.stringify(s.smart); setPending(false); props.onUpdateFrame(s) }}
              title={`Keep this view in “${live.doc.name}” itself: its drawn layers redrawn as this camera sees them (Ctrl+Z undoes it)`}><Check size={14} /> Update this frame</button>
            <button className="ed-btn" onClick={revert} title="Back to the frame's view">Cancel</button>
          </div>}
          {state !== 'ready' && <p className="aw-msg">{state === 'error' ? <span className="ex-error">{error}</span> : <><Loader2 size={18} className="ed-spin" /> Opening {asset.name}…</>}</p>}
        </div>
      </main>
    </>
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
