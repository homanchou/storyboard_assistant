/**
 * The asset window: a project asset opened in a window over the storyboard that can be dragged and resized, while the
 * frame stays usable underneath. A border in the middle shows the project's frame shape: what is inside it is what
 * "Add to current frame" puts in the frame.
 *  - a 2D picture: four corner handles, as Photoshop's free transform. Drag inside to move; drag a corner to scale
 *    (Alt: about the centre); Ctrl+drag a corner to move it alone (skew, perspective); drag just outside to rotate
 *    (Shift: 15° steps). Added above the active layer.
 * It is a smart layer: a click on it in Layers opens it here again as it was. (A 3D asset opens in the main view
 * instead, as a frame's smart scene: SceneEditor.tsx.)
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Image as ImageIcon, Loader2, Plus, X } from 'lucide-react'
import { convex, warp } from './warp'
import type { Asset, Corners, Smart2D, SmartMeta } from './api'

export type WindowOpen = { asset: Asset; smart?: SmartMeta; layerId?: string } // layerId: opened from that smart layer
type Props = {
  open: WindowOpen
  frame: { width: number; height: number } // the project's frame size
  target: string // where Add goes: "“Frame 3”" or "a new frame"
  assetImage: (id: string) => Promise<HTMLCanvasElement>
  onAdd: (canvas: HTMLCanvasElement, smart: SmartMeta, name: string) => void
  onSaveModel: (name: string, glb: ArrayBuffer) => Promise<void>
  onStatus: (s: string) => void
  onClose: () => void
  onFocus: () => void
}

const GEOM = 'storyboard.assetWindow'
export const store = { get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* private mode */ } } }

export default function AssetWindow(props: Props) {
  const { open, onClose } = props
  const a = open.asset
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
        <ImageIcon size={15} />
        <b>{a.name}</b>
        <span className="aw-badge">{`2D · ${a.width} × ${a.height}`}</span>
        {open.layerId && <span className="aw-badge aw-from">from its layer</span>}
        <span className="aw-spacer" />
        <button className="ed-icon" onClick={onClose} title="Close"><X size={16} /></button>
      </header>
      <Body2D key={`${a.id}|${open.layerId ?? ''}`} {...props} />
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
