/**
 * The frame work area: draws the open frame's layers, and handles the tools.
 *   move (picker): free transform of the active layer. Drag inside = move, handles = scale (corners keep
 *     proportions, Shift = free, Alt = from the centre), Ctrl + side handle = skew, just outside a corner =
 *     rotate (Shift = 15° steps). Clicking another layer's pixels selects that layer.
 *   brush / eraser / dodge / burn: paint on, erase, lighten or darken the active layer with the brush's tip
 *     (brushes.ts), inside the lasso selection if there is one. Alt+click with the brush picks a colour.
 *   lasso: freehand selection, used by Delete, copy and the adjustments.
 * Wheel = zoom at the cursor, Space+drag or middle-drag = pan.
 */
import { useEffect, useRef, useState } from 'react'
import {
  alphaAt, apply, composite, contentBounds, ctx2d, drawLayer, invert, mul, newCanvas, rotateAbout, scaleAbout, skewAbout, translate,
  type FrameDoc, type Layer, type Mat, type Pt, shown, isAnchor, isGroup } from './doc'
import { Stroke, type Brush } from './brushes'
import { borderIn } from './AssetWindow'

export type Tool = 'move' | 'brush' | 'eraser' | 'dodge' | 'burn' | 'lasso' | 'camera'
export type { Brush }
/** The tools that paint with a brush tip. */
const SCENE_NO_DRAW = 'The smart scene is not drawn on here: drawings live inside a character (drag one from Project assets onto the frame). Click the smart scene to move its camera'

export const isPaintTool = (t: Tool): t is 'brush' | 'eraser' | 'dodge' | 'burn' => t === 'brush' || t === 'eraser' || t === 'dodge' || t === 'burn'
const STROKE_MODE = { brush: 'paint', eraser: 'erase', dodge: 'dodge', burn: 'burn' } as const
const STROKE_LABEL = { brush: 'Brush', eraser: 'Eraser', dodge: 'Dodge', burn: 'Burn' } as const

type Props = {
  doc: FrameDoc | null
  version: number
  tool: Tool
  brush: Brush
  color: string
  selection: Pt[] | null
  fitSignal: number
  onSelection: (pts: Pt[] | null) => void
  onBeforeChange: (label: string) => void
  onChanged: (layerId: string, kind: 'pixels' | 'matrix', mods?: { alt: boolean }) => void // (alt: a stand-in lifted)
  onActivate: (id: string) => void
  onPickColor: (hex: string) => void
  onStatus: (text: string) => void
  /** an asset dragged from the Assets panel and dropped at a point of the frame (frame px) */
  onDropAsset?: (assetId: string, at: Pt) => void
  /** an image adjustment's result, drawn instead of that layer's pixels until it is applied or cancelled */
  preview?: { layerId: string; canvas: HTMLCanvasElement; matrix: Mat } | null
  /** picking a depth from the scene: the next click gives its frame point instead of using the tool */
  onPickPoint?: ((at: Pt) => void) | null
  /** onion skins: timeline neighbours' drawings (frame size, already tinted), shown over the frame at `opacity` */
  onion?: { skins: { canvas: HTMLCanvasElement; alpha: number }[]; opacity: number } | null // (alpha: each one's share, the further the less)
  /** (beta) Alt-drag in the frame moves the frame's camera: orbit, Alt+Shift pan, Alt+Ctrl dolly (frame px) */
  onCamDrag?: (phase: 'start' | 'move' | 'end', mode: CamDragMode, dx?: number, dy?: number) => void
  /** the view moved or zoomed: where the frame's top left is (screen px, in the work area) and its zoom */
  onView?: (v: { x: number; y: number; z: number }) => void
  /** painting on a character layer: the layer inside it to draw on (made if need be), or null */
  onDrawOn?: (character: Layer) => Layer | null
}

export type CamDragMode = 'tumble' | 'pan' | 'dolly'

/** A layer's pixels grown to cover the whole frame, so a stroke can go anywhere in it (a drawing redrawn for a new
 *  camera keeps only the box its strokes take). Kept as it is when it covers the frame already. */
function growToFrame(l: Layer, d: FrameDoc) {
  const inv = invert(l.matrix)
  const cs = [{ x: 0, y: 0 }, { x: d.width, y: 0 }, { x: 0, y: d.height }, { x: d.width, y: d.height }].map((q) => apply(inv, q))
  const w = l.canvas.width, h = l.canvas.height
  const x0 = Math.floor(Math.min(0, ...cs.map((q) => q.x)) + 1e-6), y0 = Math.floor(Math.min(0, ...cs.map((q) => q.y)) + 1e-6)
  const x1 = Math.ceil(Math.max(w, ...cs.map((q) => q.x)) - 1e-6), y1 = Math.ceil(Math.max(h, ...cs.map((q) => q.y)) - 1e-6)
  if (x0 >= 0 && y0 >= 0 && x1 <= w && y1 <= h) return
  if ((x1 - x0) * (y1 - y0) > 40e6) return // (a layer scaled far down: kept, not made huge)
  const c = newCanvas(x1 - x0, y1 - y0)
  ctx2d(c).drawImage(l.canvas, -x0, -y0)
  l.canvas = c
  l.matrix = mul(l.matrix, translate(x0, y0))
  l.bounds = null
  l.dirty = true
}

type Handle = { id: string; fx: number; fy: number }
const HANDLES: Handle[] = [
  { id: 'nw', fx: 0, fy: 0 }, { id: 'n', fx: 0.5, fy: 0 }, { id: 'ne', fx: 1, fy: 0 }, { id: 'e', fx: 1, fy: 0.5 },
  { id: 'se', fx: 1, fy: 1 }, { id: 's', fx: 0.5, fy: 1 }, { id: 'sw', fx: 0, fy: 1 }, { id: 'w', fx: 0, fy: 0.5 },
]
type Hit = { kind: 'handle'; h: Handle } | { kind: 'move' } | { kind: 'rotate' } | { kind: 'none' }
type Drag =
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
  | { kind: 'cam'; sx: number; sy: number; lx: number; ly: number; going: boolean; at: Pt } // (Alt: the camera, or a colour picked)
  | { kind: 'paint'; layer: Layer; stroke: Stroke }
  | { kind: 'lasso' }
  | { kind: 'move'; layer: Layer; start: Pt; m0: Mat; alt?: boolean; tones: Tone[] }
  | { kind: 'scale'; layer: Layer; h: Handle; m0: Mat; tones: Tone[] }
  | { kind: 'rotate'; layer: Layer; start: Pt; m0: Mat; c: Pt; tones: Tone[] }
/** A tone fill made from the layer being transformed (`of`), and its matrix when the drag began: it moves along. */
type Tone = { layer: Layer; m0: Mat }
/** The transformed layer's tone fills given the same change it has had since the drag began. */
function follow(d: { layer: Layer; m0: Mat; tones: Tone[] }) {
  if (!d.tones.length) return
  const T = mul(d.layer.matrix, invert(d.m0))
  for (const t of d.tones) { t.layer.matrix = mul(T, t.m0); t.layer.bounds = null }
}

const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M5 12a7 7 0 1 1 3 5.7" fill="none" stroke="white" stroke-width="4"/><path d="M5 12a7 7 0 1 1 3 5.7" fill="none" stroke="black" stroke-width="1.6"/><path d="M2 9l3 4 3-4" fill="black" stroke="white" stroke-width="1"/></svg>',
)}") 12 12, crosshair`

let checkerTile: HTMLCanvasElement | null = null
function checker(x: CanvasRenderingContext2D) {
  if (!checkerTile) {
    checkerTile = document.createElement('canvas')
    checkerTile.width = checkerTile.height = 16
    const c = ctx2d(checkerTile)
    c.fillStyle = '#ffffff'
    c.fillRect(0, 0, 16, 16)
    c.fillStyle = '#cccccc'
    c.fillRect(0, 0, 8, 8)
    c.fillRect(8, 8, 8, 8)
  }
  return x.createPattern(checkerTile, 'repeat')!
}

const resizeCursor =(deg: number) => {
  const a = ((deg % 180) + 180) % 180
  return a < 22.5 || a >= 157.5 ? 'ew-resize' : a < 67.5 ? 'nwse-resize' : a < 112.5 ? 'ns-resize' : 'nesw-resize'
}

function insidePoly(p: Pt, poly: Pt[]) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j]
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

export default function Workspace(props: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const view = useRef({ z: 1, x: 0, y: 0 })
  const need = useRef(true)
  const pointer = useRef<Pt | null>(null)
  const drag = useRef<Drag | null>(null)
  const lasso = useRef<Pt[] | null>(null)
  const space = useRef(false)
  const p = useRef(props)
  p.current = props
  const [cursor, setCursor] = useState('default')

  const active = () => {
    const d = p.current.doc
    return d?.layers.find((l) => l.id === d.activeId) ?? null
  }
  const toFrame = (s: Pt): Pt => ({ x: (s.x - view.current.x) / view.current.z, y: (s.y - view.current.y) / view.current.z })
  const toScreen = (f: Pt): Pt => ({ x: f.x * view.current.z + view.current.x, y: f.y * view.current.z + view.current.y })

  const fit = () => {
    const el = wrap.current, d = p.current.doc
    if (!el || !d) return
    // (where 3D Scout has the frame's border: switching between them, the frame stays put)
    const b = borderIn(el.clientWidth, el.clientHeight, d.width / d.height)
    view.current = { z: b.w / d.width, x: b.x, y: b.y }
    need.current = true
  }

  // canvas size follows the work area; refit when a different frame opens or on request
  useEffect(() => {
    const el = wrap.current!
    const ro = new ResizeObserver(() => {
      if (!canvas.current) return // (closing: the canvas is gone before the observer is)
      const dpr = window.devicePixelRatio || 1
      canvas.current!.width = Math.round(el.clientWidth * dpr)
      canvas.current!.height = Math.round(el.clientHeight * dpr)
      fit()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useEffect(fit, [props.doc?.id, props.doc?.width, props.doc?.height, props.fitSignal])
  useEffect(() => { need.current = true }, [props.version, props.selection, props.tool, props.doc?.activeId, props.brush.size, props.preview, props.onion])
  const picking = !!props.onPickPoint
  useEffect(() => { setCursor(picking ? 'crosshair' : 'default') }, [picking])

  // --- box of the active layer for the picker ---------------------------------------------------------
  const corners = (l: Layer) => {
    const b = contentBounds(l)
    return HANDLES.map((h) => toScreen(apply(l.matrix, { x: b.x + h.fx * b.w, y: b.y + h.fy * b.h })))
  }
  const hitTest = (s: Pt): Hit => {
    const l = active()
    if (!l || !l.visible) return { kind: 'none' }
    const pts = corners(l)
    for (let i = 0; i < HANDLES.length; i++) if (Math.hypot(pts[i].x - s.x, pts[i].y - s.y) < 8) return { kind: 'handle', h: HANDLES[i] }
    const quad = [pts[0], pts[2], pts[4], pts[6]]
    if (insidePoly(s, quad)) return { kind: 'move' }
    if (quad.some((c) => Math.hypot(c.x - s.x, c.y - s.y) < 28)) return { kind: 'rotate' }
    return { kind: 'none' }
  }
  const hoverCursor = (s: Pt, e?: { altKey: boolean }) => {
    const { tool } = p.current
    if (!p.current.doc) return 'default' // nothing open: no brush circle is drawn, so keep the system cursor
    if (p.current.onPickPoint) return 'crosshair'
    if (space.current) return 'grab'
    if (isPaintTool(tool)) return e?.altKey && tool === 'brush' ? 'copy' : 'none'
    if (tool === 'lasso') return 'crosshair'
    const hit = hitTest(s)
    if (hit.kind === 'move') return 'move'
    if (hit.kind === 'rotate') return ROTATE_CURSOR
    if (hit.kind === 'handle') {
      const l = active()!
      const pts = corners(l)
      const c = { x: (pts[0].x + pts[4].x) / 2, y: (pts[0].y + pts[4].y) / 2 }
      const hp = pts[HANDLES.indexOf(hit.h)]
      return resizeCursor((Math.atan2(hp.y - c.y, hp.x - c.x) * 180) / Math.PI)
    }
    return 'default'
  }

  // --- pointer --------------------------------------------------------------------------------------------
  const local = (e: React.PointerEvent | PointerEvent): Pt => {
    const r = canvas.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  /** pen pressure 0..1 (a mouse presses fully); the brush maps it to size and opacity */
  const pressureOf = (e: PointerEvent | React.PointerEvent) => (e.pointerType === 'pen' ? e.pressure || 0.5 : 1)

  /** The colour of the frame (everything shown, on white) at frame point f becomes the brush's. */
  const pickColor = (f: Pt) => {
    const doc = p.current.doc
    if (!doc) return
    const px = composite(doc, { background: '#ffffff' })
    const d = ctx2d(px).getImageData(Math.max(0, Math.min(doc.width - 1, Math.floor(f.x))), Math.max(0, Math.min(doc.height - 1, Math.floor(f.y))), 1, 1).data
    p.current.onPickColor(`#${[d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`)
  }
  const onPointerDown = (e: React.PointerEvent) => {
    const s = local(e)
    const { doc, tool } = p.current
    try { canvas.current!.setPointerCapture(e.pointerId) } catch { /* already released */ }
    if (e.button === 1 || space.current) {
      drag.current = { kind: 'pan', sx: s.x, sy: s.y, vx: view.current.x, vy: view.current.y }
      setCursor('grabbing')
      return
    }
    if (!doc || e.button !== 0) return
    const f = toFrame(s)
    if (p.current.onPickPoint) return p.current.onPickPoint(f)
    if (e.altKey && p.current.onCamDrag && (isPaintTool(tool) || tool === 'lasso')) { // (beta) the camera; a click: a colour
      drag.current = { kind: 'cam', sx: s.x, sy: s.y, lx: s.x, ly: s.y, going: false, at: f }
      return
    }
    if (isPaintTool(tool)) {
      if (tool === 'brush' && e.altKey) return pickColor(f) // eyedropper
      let l = active()
      if (!l) return p.current.onStatus('Add a layer to draw on')
      if (l.scene) return p.current.onStatus(SCENE_NO_DRAW)
      if (isGroup(l)) { // (a character, prop or set piece is never drawn on: its drawing layer is)
        const t = p.current.onDrawOn?.(l)
        if (!t) return
        l = t
      }
      if (!shown(l, doc.layers)) return p.current.onStatus(`"${l.name}" is hidden${l.visible ? ' (its folder is)' : ''}: show it to draw on it`)
      p.current.onBeforeChange(STROKE_LABEL[tool])
      growToFrame(l, doc)
      const stroke = new Stroke(l, p.current.brush, STROKE_MODE[tool], p.current.color, p.current.selection)
      stroke.down(f, pressureOf(e))
      stroke.flush()
      l.bounds = null
      need.current = true
      drag.current = { kind: 'paint', layer: l, stroke }
      return
    }
    if (tool === 'lasso') {
      lasso.current = [f]
      drag.current = { kind: 'lasso' }
      need.current = true
      return
    }
    // picker
    let hit = hitTest(s)
    if (hit.kind === 'none') { // auto-select the layer under the cursor
      const picked = [...doc.layers].reverse().find((l) => shown(l, doc.layers) && !l.scene && alphaAt(l, f) > 10) // (never the smart scene)
      if (!picked) return
      if (picked.id !== doc.activeId) p.current.onActivate(picked.id)
      doc.activeId = picked.id
      hit = { kind: 'move' }
    }
    const l = active()!
    if (l.scene) return p.current.onStatus(SCENE_NO_DRAW)
    if (l.smart?.kind === 'set') return // (a set piece moves in 3D: the camera tool's gizmo, or its panel)
    if (isAnchor(l)) hit = { kind: 'move' } // (a character or prop only moves on the floor: its size comes from the camera)
    p.current.onBeforeChange(isAnchor(l) ? `Move ${l.name}` : 'Transform')
    const tones = doc.layers.filter((x) => x.of === l.id).map((x) => ({ layer: x, m0: [...x.matrix] as Mat }))
    if (hit.kind === 'move') drag.current = { kind: 'move', layer: l, start: f, m0: [...l.matrix], tones }
    else if (hit.kind === 'handle') drag.current = { kind: 'scale', layer: l, h: hit.h, m0: [...l.matrix], tones }
    else {
      const b = contentBounds(l)
      drag.current = { kind: 'rotate', layer: l, start: f, m0: [...l.matrix], c: apply(l.matrix, { x: b.x + b.w / 2, y: b.y + b.h / 2 }), tones }
    }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const s = local(e)
    pointer.current = s
    const d = drag.current
    if (!d) {
      const c = hoverCursor(s, e)
      if (c !== cursor) setCursor(c)
      if (isPaintTool(p.current.tool)) need.current = true
      return
    }
    const f = toFrame(s)
    if (d.kind === 'cam') {
      if (!d.going && Math.hypot(s.x - d.sx, s.y - d.sy) < 4) return
      const mode: CamDragMode = e.ctrlKey || e.metaKey ? 'dolly' : e.shiftKey ? 'pan' : 'tumble'
      if (!d.going) { d.going = true; p.current.onCamDrag?.('start', mode); setCursor('move') }
      p.current.onCamDrag?.('move', mode, s.x - d.lx, s.y - d.ly) // (screen px, as in 3D Scout)
      d.lx = s.x
      d.ly = s.y
      return
    }
    if (d.kind === 'pan') {
      view.current.x = d.vx + s.x - d.sx
      view.current.y = d.vy + s.y - d.sy
      need.current = true
    } else if (d.kind === 'paint') {
      const events = 'getCoalescedEvents' in e.nativeEvent ? e.nativeEvent.getCoalescedEvents() : []
      for (const ev of events.length ? events : [e.nativeEvent]) d.stroke.move(toFrame(local(ev)), pressureOf(ev))
      d.stroke.flush()
      d.layer.bounds = null
      need.current = true
    } else if (d.kind === 'lasso') {
      const pts = lasso.current!
      const last = pts[pts.length - 1]
      if (Math.hypot(f.x - last.x, f.y - last.y) * view.current.z > 2) pts.push(f)
      need.current = true
    } else if (d.kind === 'move') {
      let dx = f.x - d.start.x, dy = f.y - d.start.y
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0 }
      d.alt = e.altKey && isAnchor(d.layer) // (a character or prop: straight up or down)
      if (d.alt) dx = 0
      d.layer.matrix = mul(translate(dx, dy), d.m0)
      follow(d)
      need.current = true
    } else if (d.kind === 'scale') {
      const b = contentBounds(d.layer)
      const P = apply(invert(d.m0), f)
      const H = { x: b.x + d.h.fx * b.w, y: b.y + d.h.fy * b.h }
      const A = e.altKey ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : { x: b.x + (1 - d.h.fx) * b.w, y: b.y + (1 - d.h.fy) * b.h }
      const edge = d.h.fx === 0.5 || d.h.fy === 0.5
      if (edge && (e.ctrlKey || e.metaKey)) { // skew along the edge
        d.layer.matrix = d.h.fx === 0.5
          ? mul(d.m0, skewAbout((P.x - H.x) / (H.y - A.y || 1), 0, A))
          : mul(d.m0, skewAbout(0, (P.y - H.y) / (H.x - A.x || 1), A))
      } else {
        const clampS = (v: number) => (Math.abs(v) < 0.01 ? (v < 0 ? -0.01 : 0.01) : v)
        let sx = d.h.fx === 0.5 ? 1 : clampS((P.x - A.x) / (H.x - A.x || 1))
        let sy = d.h.fy === 0.5 ? 1 : clampS((P.y - A.y) / (H.y - A.y || 1))
        if (!edge && !e.shiftKey) { const k = Math.abs(sx) > Math.abs(sy) ? sx : sy; sx = sy = k }
        d.layer.matrix = mul(d.m0, scaleAbout(sx, sy, A))
      }
      follow(d)
      need.current = true
    } else if (d.kind === 'rotate') {
      let ang = Math.atan2(f.y - d.c.y, f.x - d.c.x) - Math.atan2(d.start.y - d.c.y, d.start.x - d.c.x)
      if (e.shiftKey) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12)
      d.layer.matrix = mul(rotateAbout(ang, d.c), d.m0)
      follow(d)
      need.current = true
    }
  }

  const onPointerUp = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    if (d.kind === 'cam') {
      if (d.going) { p.current.onCamDrag?.('end', 'tumble'); setCursor('default') } else if (p.current.tool === 'brush') pickColor(d.at)
    } else if (d.kind === 'pan') setCursor(space.current ? 'grab' : 'default')
    else if (d.kind === 'paint') { d.stroke.end(); p.current.onChanged(d.layer.id, 'pixels') }
    else if (d.kind === 'lasso') {
      const pts = lasso.current
      lasso.current = null
      p.current.onSelection(pts && pts.length > 2 ? pts : null)
    } else if (d.kind === 'move') p.current.onChanged(d.layer.id, 'matrix', { alt: !!d.alt })
    else if (d.kind === 'scale' || d.kind === 'rotate') p.current.onChanged(d.layer.id, 'matrix')
    need.current = true
  }

  // wheel zoom (non-passive, so the page doesn't zoom) and space-to-pan
  useEffect(() => {
    const c = canvas.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = c.getBoundingClientRect()
      const s = { x: e.clientX - r.left, y: e.clientY - r.top }
      const v = view.current
      const z = Math.min(32, Math.max(0.05, v.z * Math.exp(-e.deltaY * 0.0015)))
      v.x = s.x - ((s.x - v.x) * z) / v.z
      v.y = s.y - ((s.y - v.y) * z) / v.z
      v.z = z
      need.current = true
    }
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement
    const down = (e: KeyboardEvent) => { if (e.code === 'Space' && !typing(e)) { space.current = true; setCursor('grab'); e.preventDefault() } }
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') { space.current = false; setCursor('default') } }
    c.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => { c.removeEventListener('wheel', wheel); window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  }, [])

  // --- drawing ------------------------------------------------------------------------------------------
  useEffect(() => {
    let raf = 0
    let antsAt = 0
    const ants = (x: CanvasRenderingContext2D, pts: Pt[], t: number, closed: boolean) => {
      x.beginPath()
      pts.forEach((q, i) => { const s = toScreen(q); if (i) x.lineTo(s.x, s.y); else x.moveTo(s.x, s.y) })
      if (closed) x.closePath()
      x.lineWidth = 1
      x.setLineDash([5, 5])
      x.strokeStyle = '#fff'
      x.lineDashOffset = -t
      x.stroke()
      x.strokeStyle = '#000'
      x.lineDashOffset = -t + 5
      x.stroke()
      x.setLineDash([])
    }
    let told = { x: NaN, y: NaN, z: NaN }
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw)
      const { doc, selection, tool, brush } = p.current
      const vw = view.current
      if (vw.x !== told.x || vw.y !== told.y || vw.z !== told.z) { told = { ...vw }; p.current.onView?.(told) }
      const animate = (selection || lasso.current) && now - antsAt > 90
      if (!need.current && !animate) return
      if (animate) antsAt = now
      const c = canvas.current
      if (!c) return // (closing: the canvas is gone before the loop is stopped)
      need.current = false
      const x = ctx2d(c)
      const dpr = window.devicePixelRatio || 1
      x.setTransform(dpr, 0, 0, dpr, 0, 0)
      x.fillStyle = '#232323'
      x.fillRect(0, 0, c.width, c.height)
      if (!doc) return
      const v = view.current
      // transparency shows as a checkerboard (screen-sized squares, like Photoshop)
      x.save()
      x.shadowColor = 'rgba(0,0,0,.5)'
      x.shadowBlur = 12
      x.fillStyle = '#fff'
      x.fillRect(v.x, v.y, doc.width * v.z, doc.height * v.z)
      x.restore()
      x.fillStyle = checker(x)
      x.fillRect(v.x, v.y, doc.width * v.z, doc.height * v.z)
      x.save()
      x.setTransform(dpr * v.z, 0, 0, dpr * v.z, dpr * v.x, dpr * v.y)
      x.beginPath()
      x.rect(0, 0, doc.width, doc.height)
      x.clip()
      x.imageSmoothingQuality = 'high'
      const pv = p.current.preview
      for (const l of doc.layers) {
        if (!shown(l, doc.layers)) continue
        drawLayer(x, doc, l, pv?.layerId === l.id ? pv : l) // (cut where the smart scene stands in front of it)
      }
      const onion = p.current.onion
      if (onion?.skins.length) { // (over everything, see-through: the neighbours' poses to draw between)
        for (const s of onion.skins) { x.globalAlpha = onion.opacity * s.alpha; x.drawImage(s.canvas, 0, 0, doc.width, doc.height) }
        x.globalAlpha = 1
      }
      x.restore()
      x.setTransform(dpr, 0, 0, dpr, 0, 0)
      const t = (now / 60) % 10
      if (selection) ants(x, selection, t, true)
      if (lasso.current) ants(x, lasso.current, t, false)
      const l = active()
      if (tool === 'move' && l?.visible) {
        const pts = corners(l)
        x.strokeStyle = '#3da5ff'
        x.lineWidth = 1
        x.beginPath()
        ;[0, 2, 4, 6].forEach((i, k) => (k ? x.lineTo(pts[i].x, pts[i].y) : x.moveTo(pts[i].x, pts[i].y)))
        x.closePath()
        x.stroke()
        for (const q of pts) {
          x.fillStyle = '#fff'
          x.fillRect(q.x - 4, q.y - 4, 8, 8)
          x.strokeRect(q.x - 4, q.y - 4, 8, 8)
        }
      }
      if (isPaintTool(tool) && pointer.current && !drag.current?.kind.startsWith('pan') && !p.current.onPickPoint) {
        const r = Math.max(1, (brush.size / 2) * v.z)
        x.beginPath()
        x.arc(pointer.current.x, pointer.current.y, r, 0, Math.PI * 2)
        x.strokeStyle = 'rgba(0,0,0,.8)'
        x.lineWidth = 2
        x.stroke()
        x.strokeStyle = 'rgba(255,255,255,.9)'
        x.lineWidth = 1
        x.stroke()
      }
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <div className="ws" ref={wrap}
      onDragOver={(e) => { if (props.doc && e.dataTransfer.types.includes('text/asset-id')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } }}
      onDrop={(e) => {
        const id = e.dataTransfer.getData('text/asset-id')
        if (!id || !props.doc) return
        e.preventDefault()
        const r = wrap.current!.getBoundingClientRect()
        props.onDropAsset?.(id, toFrame({ x: e.clientX - r.left, y: e.clientY - r.top }))
      }}>
      <canvas
        ref={canvas}
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => { pointer.current = null; need.current = true }}
        onContextMenu={(e) => e.preventDefault()}
      />
      {!props.doc && <div className="ws-empty">Click a frame on the timeline to open it (or make a new one there)</div>}
    </div>
  )
}
