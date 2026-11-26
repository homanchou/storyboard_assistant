/**
 * The asset window: a project asset opened in a window over the storyboard that can be dragged and resized, while the
 * frame stays usable underneath. A border in the middle shows the project's frame shape: what is inside it is what
 * "Add to current frame" puts in the frame.
 *  - a 2D picture: four corner handles, as Photoshop's free transform. Drag inside to move; drag a corner to scale
 *    (Alt: about the centre); Ctrl+drag a corner to move it alone (skew, perspective); drag just outside to rotate
 *    (Shift: 15° steps). Added above the active layer.
 *  - a 3D asset: a camera driven by the mouse (Maya or Blender, a setting) or the crew's moves, the lens, the look
 *    (board style), and light editing: the object list with its lights, pick, hide, move / turn / scale, opacity.
 *    The panel has three tabs: Camera, Objects, Board style.
 *    The edits are kept with the layer, or saved as a new 3D asset. Added as a background at the bottom of the frame.
 * Both are smart layers: a click on one in Layers opens it here again as it was.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Box, Brush, ChevronDown, ChevronRight, Eye, EyeOff, Image as ImageIcon, Info, Lightbulb, LightbulbOff, ListTree,
  Loader2, Move3d, Plus, RotateCcw, Rotate3d, Save, Scaling, Video, X } from 'lucide-react'
import { CameraControls, NO_MOVE, type CamMoves } from './camMoves'
import { View3D, normStyle, toneSteps, DEFAULT_STYLE, type GizmoMode, type NavStyle, type SceneNode, type Slice } from './view3d'
import { convex, warp } from './warp'
import type { Asset, Corners, Smart2D, Smart3D, SmartMeta, StyleJson, V3 } from './api'

export type WindowOpen = { asset: Asset; smart?: SmartMeta; layerId?: string } // layerId: opened from that smart layer
type Props = {
  open: WindowOpen
  frame: { width: number; height: number } // the project's frame size
  target: string // where Add goes: "“Frame 3”" or "a new frame"
  assetImage: (id: string) => Promise<HTMLCanvasElement>
  onAdd: (canvas: HTMLCanvasElement, smart: SmartMeta, name: string, slices?: Slice[]) => void // (slices: a 3D shot cut by depth, the frame's scene)
  onSaveModel: (name: string, glb: ArrayBuffer) => Promise<void>
  onStatus: (s: string) => void
  onClose: () => void
  onFocus: () => void
}

const GEOM = 'storyboard.assetWindow'
const NAV = 'storyboard.nav3d'
const TAB = 'storyboard.tab3d'
type Tab = 'camera' | 'objects' | 'style'
export const store = { get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* private mode */ } } }

export default function AssetWindow(props: Props) {
  const { open, onClose } = props
  const a = open.asset
  const is3d = !!a.model
  const [geom, setGeom] = useState(() => {
    const g = JSON.parse(store.get(GEOM) || 'null') as { x: number; y: number; w: number; h: number } | null
    const w = Math.min(window.innerWidth - 40, g?.w ?? 1040), h = Math.min(window.innerHeight - 40, g?.h ?? 660)
    return { w, h, x: clamp(g?.x ?? (window.innerWidth - w) / 2, 0, window.innerWidth - 120), y: clamp(g?.y ?? 60, 0, window.innerHeight - 60) }
  })
  useEffect(() => { store.set(GEOM, JSON.stringify(geom)) }, [geom])

  const grab = (e: React.PointerEvent, kind: 'move' | 'size') => {
    if (e.button !== 0) return
    e.preventDefault()
    const x0 = e.clientX, y0 = e.clientY, g0 = geom
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0
      setGeom(kind === 'move'
        ? { ...g0, x: clamp(g0.x + dx, -g0.w + 120, window.innerWidth - 120), y: clamp(g0.y + dy, 0, window.innerHeight - 40) }
        : { ...g0, w: Math.max(560, g0.w + dx), h: Math.max(380, g0.h + dy) })
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div className="aw" style={{ left: geom.x, top: geom.y, width: geom.w, height: geom.h }} role="dialog" aria-label={`Asset: ${a.name}`}
      onPointerDownCapture={props.onFocus}>
      <header className="aw-head" onPointerDown={(e) => { if ((e.target as HTMLElement).closest('button, input, select')) return; grab(e, 'move') }}>
        {is3d ? <Box size={15} /> : <ImageIcon size={15} />}
        <b>{a.name}</b>
        <span className="aw-badge">{is3d ? '3D' : `2D · ${a.width} × ${a.height}`}</span>
        {open.layerId && <span className="aw-badge aw-from">from its layer</span>}
        <span className="aw-spacer" />
        <button className="ed-icon" onClick={onClose} title="Close"><X size={16} /></button>
      </header>
      {is3d ? <Body3D key={`${a.id}|${open.layerId ?? ''}`} {...props} /> : <Body2D key={`${a.id}|${open.layerId ?? ''}`} {...props} />}
      <div className="aw-resize" onPointerDown={(e) => grab(e, 'size')} title="Resize" />
    </div>
  )
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** The frame border inside a view of w × h (css px), at the frame's shape, with a margin around it for context. */
export function borderIn(w: number, h: number, aspect: number) {
  const m = Math.max(16, Math.min(w, h) * 0.06)
  const bw = Math.min(w - 2 * m, (h - 2 * m) * aspect), bh = bw / aspect
  return { x: (w - bw) / 2, y: (h - bh) / 2, w: bw, h: bh }
}

export function useSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ w: 1, h: 1 })
  useLayoutEffect(() => {
    const el = ref.current!
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setSize({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [ref])
  return size
}

function AddBar({ props, onAdd, disabled, note }: { props: Props; onAdd: () => void; disabled?: boolean; note: string }) {
  return (
    <div className="aw-foot">
      <span className="ed-hint">{note}</span>
      <button className="ed-btn primary" onClick={onAdd} disabled={disabled}><Plus size={14} /> Add to current frame</button>
      <span className="ed-hint aw-target">→ {props.target}</span>
    </div>
  )
}

// --- 2D: four corners -------------------------------------------------------------------------------------------------
function Body2D(props: Props) {
  const { open, frame } = props
  const view = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const size = useSize(view)
  const [img, setImg] = useState<HTMLCanvasElement | null>(null)
  const [q, setQ] = useState<Corners | null>(open.smart?.kind === '2d' ? open.smart.corners : null)
  useEffect(() => {
    let stop = false
    props.assetImage(open.asset.id).then((c) => {
      if (stop) return
      setImg(c)
      setQ((x) => x ?? fitCorners(c.width, c.height, frame, 'fit'))
    }).catch((e) => props.onStatus(`Could not open the picture: ${(e as Error).message}`))
    return () => { stop = true }
  }, [open.asset.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const b = borderIn(size.w, size.h, frame.width / frame.height)
  const k = b.w / frame.width
  const toView = (p: { x: number; y: number }) => ({ x: b.x + p.x * k, y: b.y + p.y * k })
  const toFrame = (x: number, y: number) => ({ x: (x - b.x) / k, y: (y - b.y) / k })

  useEffect(() => {
    const c = canvas.current
    if (!c || !img || !q) return
    const pr = Math.min(2, window.devicePixelRatio)
    const W = Math.round(size.w * pr), H = Math.round(size.h * pr)
    const out = warp(img, q.map((p) => { const v = toView(p); return { x: v.x * pr, y: v.y * pr } }) as Corners, W, H)
    c.width = W
    c.height = H
    c.getContext('2d')!.drawImage(out, 0, 0)
  }, [img, q, size.w, size.h]) // eslint-disable-line react-hooks/exhaustive-deps

  const [cursor, setCursor] = useState('default')
  const handleAt = (x: number, y: number) => q ? q.findIndex((p) => { const v = toView(p); return Math.hypot(v.x - x, v.y - y) < 10 }) : -1
  const inside = (x: number, y: number) => !!q && pointIn(q.map(toView), { x, y })
  const local = (e: { clientX: number; clientY: number }) => { const r = view.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
  const hover = (e: React.PointerEvent) => {
    const p = local(e), h = handleAt(p.x, p.y)
    setCursor(h >= 0 ? (e.ctrlKey || e.metaKey ? 'crosshair' : 'nwse-resize') : inside(p.x, p.y) ? 'move' : nearOutside(p) ? 'alias' : 'default')
  }
  const nearOutside = (p: { x: number; y: number }) => !!q && !inside(p.x, p.y) && q.map(toView).some((v) => Math.hypot(v.x - p.x, v.y - p.y) < 60)

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 || !q) return
    const p0 = local(e), h = handleAt(p0.x, p0.y)
    const mode = h >= 0 ? (e.ctrlKey || e.metaKey ? 'corner' : 'scale') : inside(p0.x, p0.y) ? 'move' : nearOutside(p0) ? 'rotate' : null
    if (!mode) return
    e.preventDefault()
    const start = q.map((c) => ({ ...c })) as Corners
    const f0 = toFrame(p0.x, p0.y)
    const centre = { x: start.reduce((s, c) => s + c.x, 0) / 4, y: start.reduce((s, c) => s + c.y, 0) / 4 }
    const move = (ev: PointerEvent) => {
      const p = local(ev), f = toFrame(p.x, p.y)
      let next: Corners
      if (mode === 'move') next = start.map((c) => ({ x: c.x + f.x - f0.x, y: c.y + f.y - f0.y })) as Corners
      else if (mode === 'corner') { next = start.map((c) => ({ ...c })) as Corners; next[h] = f }
      else if (mode === 'scale') {
        const o = ev.altKey ? centre : start[(h + 2) % 4]
        const d0 = Math.hypot(start[h].x - o.x, start[h].y - o.y) || 1
        const s = Math.max(0.02, ((f.x - o.x) * (start[h].x - o.x) + (f.y - o.y) * (start[h].y - o.y)) / (d0 * d0))
        next = start.map((c) => ({ x: o.x + (c.x - o.x) * s, y: o.y + (c.y - o.y) * s })) as Corners
      } else {
        let ang = Math.atan2(f.y - centre.y, f.x - centre.x) - Math.atan2(f0.y - centre.y, f0.x - centre.x)
        if (ev.shiftKey) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12)
        const cs = Math.cos(ang), sn = Math.sin(ang)
        next = start.map((c) => ({ x: centre.x + (c.x - centre.x) * cs - (c.y - centre.y) * sn, y: centre.y + (c.x - centre.x) * sn + (c.y - centre.y) * cs })) as Corners
      }
      if (convex(next)) setQ(next)
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const add = () => {
    if (!img || !q) return
    const out = warp(img, q, frame.width, frame.height)
    const smart: Smart2D = { kind: '2d', asset: open.asset.id, corners: q }
    props.onAdd(out, smart, open.asset.name)
  }
  const set = (mode: 'fit' | 'fill') => img && setQ(fitCorners(img.width, img.height, frame, mode))
  const vq = q?.map(toView)
  return (
    <div className="aw-body">
      <aside className="aw-side ed-options">
        <h4>Place the picture</h4>
        <p className="ed-hint">Drag inside to move. Drag a corner to scale (Alt: from the centre). Ctrl+drag a corner to move it alone: skew and perspective. Drag just outside a corner to rotate (Shift: 15° steps).</p>
        <button className="ed-btn" onClick={() => set('fit')} disabled={!img}>Fit inside the frame</button>
        <button className="ed-btn" onClick={() => set('fill')} disabled={!img}>Fill the frame</button>
        <button className="ed-btn" onClick={() => q && setQ([q[1], q[0], q[3], q[2]])} disabled={!q}>Flip left / right</button>
      </aside>
      <section className="aw-main">
        <div className="aw-view" ref={view} style={{ cursor }} onPointerDown={down} onPointerMove={hover}>
          <canvas ref={canvas} className="aw-2d" style={{ width: size.w, height: size.h }} />
          <div className="aw-border" style={{ left: b.x, top: b.y, width: b.w, height: b.h }} />
          {vq && (
            <svg className="aw-handles" width={size.w} height={size.h}>
              <polygon points={vq.map((p) => `${p.x},${p.y}`).join(' ')} />
              {vq.map((p, i) => <rect key={i} x={p.x - 5} y={p.y - 5} width={10} height={10} />)}
            </svg>
          )}
          {!img && <p className="aw-msg"><Loader2 size={18} className="ed-spin" /> Opening…</p>}
        </div>
        <AddBar props={props} onAdd={add} disabled={!img} note="What is inside the border goes in; added above the active layer." />
      </section>
    </div>
  )
}

function fitCorners(w: number, h: number, frame: { width: number; height: number }, mode: 'fit' | 'fill'): Corners {
  const s = (mode === 'fit' ? Math.min : Math.max)(frame.width / w, frame.height / h)
  const x = (frame.width - w * s) / 2, y = (frame.height - h * s) / 2
  return [{ x, y }, { x: x + w * s, y }, { x: x + w * s, y: y + h * s }, { x, y: y + h * s }]
}
function pointIn(poly: { x: number; y: number }[], p: { x: number; y: number }) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j]
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

// --- 3D ----------------------------------------------------------------------------------------------------------------
export const PRIMES = [18, 24, 35, 50, 70, 85, 100, 135]

function Body3D(props: Props) {
  const { open, frame } = props
  const start = open.smart?.kind === '3d' ? open.smart : null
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
  const [gizmo, setGizmo] = useState<GizmoMode>('translate')
  const [nodes, setNodes] = useState<SceneNode[]>([])
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    // A canvas (and so a GL context) of its own for each view: two views sharing one context (StrictMode makes the view
    // twice) corrupt each other's cached GL state.
    const canvas = document.createElement('canvas')
    host.current!.appendChild(canvas)
    const view3 = new View3D(canvas)
    v.current = view3
    view3.aspect = frame.width / frame.height
    view3.setSize(view.current!.clientWidth, view.current!.clientHeight)
    view3.onChange = () => tick((n) => n + 1)
    let stop = false
    ;(async () => {
      try {
        const r = await fetch(open.asset.model!)
        if (!r.ok) throw new Error(`could not read the file (${r.status})`)
        const buf = await r.arrayBuffer()
        if (stop) return
        await view3.load(buf)
        view3.moves = moves
        view3.lens = lens
        view3.style = style
        if (start) { view3.applyEdits(start.edits ?? {}, start.lights); view3.setRig(start.rig) } else view3.home()
        setNodes(view3.nodes())
        setState('ready')
      } catch (e) { if (!stop) { setError(`Could not open the model: ${(e as Error).message}`); setState('error') } }
    })()
    return () => { stop = true; view3.dispose(); canvas.remove(); v.current = null }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { v.current?.setSize(size.w, size.h) }, [size.w, size.h])
  useEffect(() => {
    const x = v.current
    if (!x) return
    x.moves = moves; x.lens = lens; x.style = style
    x.draw()
  }, [moves, lens, style])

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
      if (mode === 'pick' && !moved) {
        const o = x.pick(x0 - r.left, y0 - r.top)
        x.select(o)
        if (o) setTab('objects')
      }
      tick((n) => n + 1)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const wheel = (e: React.WheelEvent) => { v.current?.dolly(e.deltaY * 0.0012); v.current?.draw(); tick((n) => n + 1) }

  // keys, while the pointer is over the window (they never reach the storyboard's own shortcuts then)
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
      if (done) { e.preventDefault(); e.stopImmediatePropagation() }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [nav])

  const x = v.current
  const meta = (): Smart3D => {
    const p = x!.pose()
    return { kind: '3d', asset: open.asset.id, rig: x!.rigJson(), moves, lens, edits: x!.edits(), lights: x!.lightState(), style,
      cam: { pos: p.position.toArray() as V3, quat: p.quaternion.toArray() as [number, number, number, number], vfov: p.vfov, aspect: x!.aspect } }
  }
  const add = () => {
    if (!x) return
    const shot = x.captureScene(frame.width, frame.height)
    props.onAdd(shot.canvas, meta(), `${open.asset.name} · ${Math.round(lens * moves.zoom)} mm`, shot.slices)
  }
  const saveAsset = async () => {
    if (!x) return
    const name = window.prompt('Name of the new 3D asset (the file with your edits; the original stays)', `${open.asset.name} edited`)
    if (!name?.trim()) return
    setSaving(true)
    try { await props.onSaveModel(name.trim(), await x.exportGlb()) } catch (e) { props.onStatus(`Could not save the 3D asset: ${(e as Error).message}`) } finally { setSaving(false) }
  }
  const b = borderIn(size.w, size.h, frame.width / frame.height)
  const sel = x?.selected ?? null
  const selPath = sel ? x!.pathOf(sel) : ''
  const edited = x ? Object.keys(x.edits()).length : 0

  return (
    <div className="aw-body">
      <aside className="aw-side ed-options">
        <nav className="aw-tabs" role="tablist">
          {([['camera', <Video size={14} key="c" />, 'Camera'], ['objects', <ListTree size={14} key="o" />, 'Objects'], ['style', <Brush size={14} key="s" />, 'Board style']] as const).map(([t, icon, label]) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{icon} {label}
              {t === 'objects' && edited ? <em className="aw-edited">{edited}</em> : null}</button>
          ))}
        </nav>
        <div className="aw-pane">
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
              title="Edits are kept with the layer when you add the shot. Saving makes a new 3D asset with them; this one stays as it is.">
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
            <p className="ed-hint">The middle of each slider is the usual board look; double-click a slider to go back to it. Edges: Strength is how much they show, Tone their grey, Detail which lines are drawn (low: only outlines and big folds; small things on screen lose their lines; high: every crease and texture line). Fills paint each object in one grey by its distance from the camera, within the Tones range (keep it light: mid greys are for the characters), as many greys as that spread can tell apart. Gradient: objects over half a metre across a little lighter toward the lights. Bleed lets the fills slip past the lines like marker. All of it goes in the shot.</p>
          </>}
        </div>
      </aside>
      <section className="aw-main" onPointerEnter={() => { over.current = true }} onPointerLeave={() => { over.current = false }}>
        <div className="aw-view" ref={view}>
          <div ref={host} className="aw-3d" style={{ width: size.w, height: size.h }} onPointerDown={down} onWheel={wheel}
            onContextMenu={(e) => e.preventDefault()} onAuxClick={(e) => e.preventDefault()} onMouseDown={(e) => { if (e.button === 1) e.preventDefault() }} />
          <div className="aw-border" style={{ left: b.x, top: b.y, width: b.w, height: b.h }} />
          {state !== 'ready' && <p className="aw-msg">{state === 'error' ? <span className="ex-error">{error}</span> : <><Loader2 size={18} className="ed-spin" /> Opening {open.asset.name}…</>}</p>}
        </div>
        <AddBar props={props} onAdd={add} disabled={state !== 'ready'}
          note={'The frame’s scene, cut into slices by depth (far walls to near objects) so drawn layers can stand between them; it replaces the frame’s scene.'} />
      </section>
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
