/**
 * The virtual camera (Image > Simulate camera move…). The layer (or asset image) becomes a surface pushed out by
 * its estimated depth; a three.js camera moves through it. The moves are the ones a film crew uses —
 * pan, tilt, dolly, truck, pedestal, arc, crane, zoom and dutch — each a "scrub" control: drag it
 * left/right (or up/down) to change it. The pointer is locked while dragging, so a drag never runs out
 * at the edge of the screen (like Blender's wrapping cursor).
 *
 * What the original view never saw is a gap (checkerboard). Apply makes the view the layer's new pixels:
 * as it is, gaps transparent for the artist to draw into, or "Attempt to fill gap" first has the AI paint
 * the gaps in (several options, with different seeds) and the picked one is used.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { Box, Check, Image as ImageIcon, Layers, Loader2, RotateCcw, Sparkles, Wand2, X } from 'lucide-react'
import { disposeGroup, median, surfaceMesh, toDepth, type DepthMap } from '../lab/CameraLab'
import { buildGreyBox, buildRoom, worldToRoom, type GreySet, type RoomBox, type RoomData, type RoomLayout, type RoomSet } from './roomScene'
import { RoomMap } from './RoomMap'

export type CamMoves = {
  pan: number; tilt: number; roll: number // degrees
  dolly: number; truck: number; pedestal: number // metres
  arc: number // degrees around the subject, sideways
  crane: number // degrees around the subject, up/down (the camera rises and tilts down to keep it centred)
  zoom: number // focal length factor (1 = the frame's own lens)
}
export const NO_MOVE: CamMoves = { pan: 0, tilt: 0, roll: 0, dolly: 0, truck: 0, pedestal: 0, arc: 0, crane: 0, zoom: 1 }
export type CamScene = { depth: number; mm: number } // distance to the subject (m), the frame's focal length (mm)

const HFOV = 60 // assumed horizontal field of view of a storyboard frame
const deg = THREE.MathUtils.degToRad
const sensorMm = (hfovDeg: number) => 18 / Math.tan(deg(hfovDeg) / 2) // 36 mm wide sensor

// --- depth, made ready for meshing --------------------------------------------------------------------------
const MESH_W = 768 // mesh resolution (the AI's depth is ~512 wide; edges are placed at this finer grid)
const SPLIT = 1.12 // a window whose depths differ by more than this ratio may hold an outline (smaller steps barely part)
const STEP = 2.5 // ...and holds one when its near and far groups are this many spreads apart (a slanted plane is not)
const SWITCH = 0.5 // a pixel joins the other group when its colour is this much closer to that group's

/** Bilinear resize of a depth map to `w` wide (same aspect). */
function resizeDepth(d: DepthMap, w: number): DepthMap {
  const h = Math.max(2, Math.round((w * d.height) / d.width))
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const fy = (y * (d.height - 1)) / (h - 1), y0 = Math.floor(fy), y1 = Math.min(d.height - 1, y0 + 1), ty = fy - y0
    for (let x = 0; x < w; x++) {
      const fx = (x * (d.width - 1)) / (w - 1), x0 = Math.floor(fx), x1 = Math.min(d.width - 1, x0 + 1), tx = fx - x0
      const a = d.data[y0 * d.width + x0], b = d.data[y0 * d.width + x1], c = d.data[y1 * d.width + x0], e = d.data[y1 * d.width + x1]
      out[y * w + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty
    }
  }
  return { width: w, height: h, data: out }
}

/**
 * Depth models blur the jump at an object's outline into a ramp a few pixels wide. Meshed as it is, the ramp
 * is a rubber sheet that stretches between the object and what is behind it once the camera moves (the
 * "slime"), and the AI then fills around that smear. Here every ramp becomes a clean step placed on the
 * picture's own colour edge, so the mesh cuts there: the object comes away crisply and a true gap opens.
 *
 * In each small window, the inverse depths (disparity) are split into a near and a far group. Where the two
 * groups are tight and far apart it is an outline: each pixel takes the depth of the group whose colour it
 * matches. A slanted plane (a floor going away) is linear in disparity, so its window does not split into two
 * tight groups and it is left smooth.
 */
export function sharpenDepth(d: DepthMap, rgb: Uint8ClampedArray, r = 4): DepthMap {
  const { width: w, height: h, data } = d
  const s = new Float32Array(w * h)
  for (let i = 0; i < s.length; i++) s[i] = 1 / Math.max(1e-3, data[i])
  const out = new Float32Array(data)
  const zone = new Uint8Array(w * h) // pixels on an outline
  for (let y = 0; y < h; y++) {
    const ya = Math.max(0, y - r), yb = Math.min(h - 1, y + r)
    for (let x = 0; x < w; x++) {
      const xa = Math.max(0, x - r), xb = Math.min(w - 1, x + r)
      let lo = Infinity, hi = -Infinity
      for (let yy = ya; yy <= yb; yy++) for (let xx = xa; xx <= xb; xx++) {
        const v = s[yy * w + xx]
        if (v < lo) lo = v
        if (v > hi) hi = v
      }
      if (hi / lo < SPLIT) continue
      const mid = (lo + hi) / 2
      let nN = 0, sN = 0, qN = 0, rN = 0, gN = 0, bN = 0
      let nF = 0, sF = 0, qF = 0, rF = 0, gF = 0, bF = 0
      for (let yy = ya; yy <= yb; yy++) for (let xx = xa; xx <= xb; xx++) {
        const j = yy * w + xx, v = s[j], k = j * 4
        if (v > mid) { nN++; sN += v; qN += v * v; rN += rgb[k]; gN += rgb[k + 1]; bN += rgb[k + 2] }
        else { nF++; sF += v; qF += v * v; rF += rgb[k]; gF += rgb[k + 1]; bF += rgb[k + 2] }
      }
      if (nN < 3 || nF < 3) continue
      const mN = sN / nN, mF = sF / nF
      const sdN = Math.sqrt(Math.max(0, qN / nN - mN * mN)), sdF = Math.sqrt(Math.max(0, qF / nF - mF * mF))
      if (mN - mF < STEP * (sdN + sdF)) continue // a smooth slope, not an outline
      const i = y * w + x, k = i * 4
      const dN = (rgb[k] - rN / nN) ** 2 + (rgb[k + 1] - gN / nN) ** 2 + (rgb[k + 2] - bN / nN) ** 2
      const dF = (rgb[k] - rF / nF) ** 2 + (rgb[k + 1] - gF / nF) ** 2 + (rgb[k + 2] - bF / nF) ** 2
      let near = s[i] > mid
      if (near ? dF < SWITCH * SWITCH * dN : dN < SWITCH * SWITCH * dF) near = !near
      out[i] = 1 / (near ? mN : mF)
      zone[i] = 1
    }
  }
  // single pixels that went the other way (texture, noise) would leave specks and spikes along the cut:
  // on the outlines, each pixel takes the median of its 3x3 neighbourhood
  const clean = new Float32Array(out)
  const nb = new Float32Array(9)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      if (!zone[i]) continue
      let n = 0
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) nb[n++] = out[i + dy * w + dx]
      nb.sort()
      clean[i] = nb[4]
    }
  }
  return { width: w, height: h, data: clean }
}

/** The picture's pixels at the depth map's size, to place depth edges on colour edges. */
function pixelsAt(src: HTMLCanvasElement, w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const x = c.getContext('2d', { willReadFrequently: true })!
  x.imageSmoothingQuality = 'high'
  x.drawImage(src, 0, 0, w, h)
  return x.getImageData(0, 0, w, h).data
}

/** The original picture for a re-render, at most `longSide` px, as a JPEG data URL. */
function sourceImage(src: HTMLCanvasElement, longSide: number) {
  const s = Math.min(1, longSide / Math.max(src.width, src.height))
  if (s === 1) return src.toDataURL('image/jpeg', 0.92)
  const c = document.createElement('canvas')
  c.width = Math.round(src.width * s)
  c.height = Math.round(src.height * s)
  const x = c.getContext('2d')!
  x.imageSmoothingQuality = 'high'
  x.drawImage(src, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.92)
}

// Depth already read for a picture (by its content), so coming back to an asset or frame is instant.
/** /ai/cam/depth: the depth, and the picture's lens and level when the service could read them (ai/spike/calib.py). */
type DepthReply = {
  width: number; height: number; depth: string
  calib?: { hfov: number; vfov: number; pitch: number; roll: number; up: number[] } | null
}
const depthCache = new Map<string, DepthReply>()
const depthPending = new Map<string, { job: Promise<DepthReply>; id: string }>() // one request per picture, however often the tool opens
// GeoCalib's roll against three.js's (camera rotation about its view axis)
const ROLL_SIGN = -1
function hashString(s: string) {
  let h1 = 0x811c9dc5, h2 = 0
  for (let i = 0; i < s.length; i += 7) { h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619); h2 = (h2 * 31 + s.charCodeAt(i)) | 0 }
  return `${s.length}:${h1 >>> 0}:${h2 >>> 0}`
}

type MoveDef = {
  key: keyof CamMoves; name: string; hint: string; axis: 'x' | 'y'
  step: (v: number, d: number, depth: number) => number
  show: (v: number, s: CamScene) => string
  glyph: ReactNode
}
const signed = (v: number, unit: string, digits = 0) => `${v > 0 ? '+' : ''}${v.toFixed(digits)}${unit}`
const metres = (v: number) => signed(v, ' m', Math.abs(v) < 10 ? 2 : 1)
const angle = (lo: number, hi: number) => (v: number, d: number) => THREE.MathUtils.clamp(v + d * 0.25, lo, hi)
const dist = (v: number, d: number, depth: number) => v + d * depth * 0.004

// Glyphs in the usual camera-move diagram style: the camera (seen from above, the side or the front)
// and the arrow it moves along. 24 x 24, stroke = currentColor.
const TOP = <><rect x="9" y="12" width="6" height="7" rx="1" /><path d="M10 12 L9 9 H15 L14 12" /></> // from above, lens up
const SIDE = <><rect x="5" y="10" width="9" height="7" rx="1" /><path d="M14 12 L18 10.5 V16.5 L14 15" /></> // from the side, lens right
const head = (x: number, y: number, a: number) => { // an arrow head at (x, y) pointing along angle a (degrees)
  const r = deg(a), l = 2.6
  const p = (da: number) => `${x - l * Math.cos(r + deg(da))} ${y - l * Math.sin(r + deg(da))}`
  return <path d={`M${p(35)} L${x} ${y} L${p(-35)}`} />
}
export const MOVES: MoveDef[] = [
  { key: 'pan', name: 'Pan', hint: 'turn the camera left or right on its head', axis: 'x', step: angle(-180, 180),
    show: (v) => (v ? `${v > 0 ? 'R' : 'L'} ${Math.abs(v).toFixed(0)}°` : '0°'),
    glyph: <>{TOP}<path d="M4 9 A9 9 0 0 1 20 9" />{head(4, 9, 115)}{head(20, 9, -115 + 360)}</> },
  { key: 'tilt', name: 'Tilt', hint: 'turn the camera up or down on its head', axis: 'y', step: angle(-85, 85),
    show: (v) => (v ? `${v > 0 ? 'Up' : 'Dn'} ${Math.abs(v).toFixed(0)}°` : '0°'),
    glyph: <>{SIDE}<path d="M20 5 A8 8 0 0 1 20 21" />{head(20, 5, 200)}{head(20, 21, 160)}</> },
  { key: 'dolly', name: 'Dolly', hint: 'move the camera in or out along the lens', axis: 'y', step: dist,
    show: (v) => (v ? `${v > 0 ? 'In' : 'Out'} ${Math.abs(v).toFixed(2)} m` : '0 m'),
    glyph: <>{TOP}<path d="M12 2 V7 M12 20 V23" />{head(12, 2, -90)}{head(12, 23, 90)}</> },
  { key: 'truck', name: 'Truck', hint: 'slide the camera sideways', axis: 'x', step: dist,
    show: metres,
    glyph: <>{TOP}<path d="M2 21 H22" />{head(2, 21, 180)}{head(22, 21, 0)}</> },
  { key: 'pedestal', name: 'Pedestal', hint: 'raise or lower the camera', axis: 'y', step: dist,
    show: metres,
    glyph: <>{SIDE}<path d="M21 3 V21" />{head(21, 3, -90)}{head(21, 21, 90)}</> },
  { key: 'arc', name: 'Arc', hint: 'orbit the camera around the subject', axis: 'x', step: angle(-180, 180),
    show: (v) => (v ? `${v > 0 ? 'R' : 'L'} ${Math.abs(v).toFixed(0)}°` : '0°'),
    glyph: <><circle cx="12" cy="6" r="1.6" fill="currentColor" /><rect x="9.5" y="16" width="5" height="5" rx="1" /><path d="M10.5 16 L10 14 H14 L13.5 16" /><path d="M3 12 A10 10 0 0 0 21 12" />{head(3, 12, -105)}{head(21, 12, -75)}</> },
  { key: 'crane', name: 'Crane', hint: 'raise or lower the camera around the subject, tilting to keep it centred', axis: 'y',
    step: angle(-80, 80),
    show: (v) => (v ? `${v > 0 ? 'Up' : 'Dn'} ${Math.abs(v).toFixed(0)}°` : '0°'),
    glyph: <><circle cx="18" cy="12" r="1.6" fill="currentColor" /><rect x="3" y="10" width="5" height="4" rx="1" /><path d="M8 11 L10 10 V14 L8 13" /><path d="M7 3 A10 10 0 0 0 7 21" />{head(7, 3, -15)}{head(7, 21, 15)}</> },
  { key: 'zoom', name: 'Zoom', hint: 'change the lens: longer (tele) or wider', axis: 'x',
    step: (v, d) => THREE.MathUtils.clamp(v * Math.exp(d * 0.004), 0.3, 8),
    show: (v, s) => `${(s.mm * v).toFixed(0)} mm`,
    glyph: <><path d="M4 8 V4 H8 M16 4 H20 V8 M20 16 V20 H16 M8 20 H4 V16" /><rect x="9" y="9" width="6" height="6" rx="1" /></> },
  { key: 'roll', name: 'Dutch', hint: 'roll the camera: a dutch angle', axis: 'x', step: angle(-90, 90),
    show: (v) => signed(v, '°'),
    glyph: <><circle cx="12" cy="12" r="3.5" /><rect x="7" y="7" width="10" height="10" rx="2" /><path d="M5 8 A8.5 8.5 0 0 1 16 4" />{head(16, 4, 20)}</> },
]

export const isMoved = (m: CamMoves) => MOVES.some((d) => m[d.key] !== NO_MOVE[d.key])

/** The moves in crew language, e.g. "dolly in 0.40 m, pan R 12°" (for names and the HUD). */
export function describeMoves(m: CamMoves, s: CamScene) {
  const words: Record<string, string> = { R: 'right', L: 'left', Up: 'up', Dn: 'down', In: 'in', Out: 'out' } // (for the HUD and names)
  return MOVES.filter((d) => m[d.key] !== NO_MOVE[d.key])
    .map((d) => `${d.name.toLowerCase()} ${d.show(m[d.key], s).replace(/^(R|L|Up|Dn|In|Out) /, (_, w: string) => `${words[w]} `)}`)
    .join(', ')
}

/** One drag-to-change camera move: press, drag, release. With a mouse the pointer is locked while dragging (no edge,
 *  no end); a pen or touch drags normally (a pen is absolute: locking it gives no movement and can lose the release). */
function Scrub({ def, value, scene, onChange }: { def: MoveDef; value: number; scene: CamScene; onChange: (v: number) => void }) {
  const [drag, setDrag] = useState(false)
  const latest = useRef(value)
  latest.current = value
  const start = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    const id = e.pointerId
    const mouse = e.pointerType === 'mouse'
    let v = latest.current
    let lx = e.clientX, ly = e.clientY
    setDrag(true)
    try { el.setPointerCapture(id) } catch { /* (the window listeners below follow the drag anyway) */ }
    if (mouse) try { Promise.resolve(el.requestPointerLock()).catch(() => {}) } catch { /* not supported: a normal drag */ }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return
      const locked = document.pointerLockElement === el
      const dx = locked ? ev.movementX : ev.clientX - lx, dy = locked ? ev.movementY : ev.clientY - ly
      lx = ev.clientX
      ly = ev.clientY
      if (!mouse && !ev.buttons) return end() // (a release that was missed: hovering never changes the value)
      const d = (def.axis === 'x' ? dx : -dy) * (ev.shiftKey ? 0.2 : 1)
      if (!d) return
      v = def.step(v, d, scene.depth)
      onChange(v)
    }
    const end = (ev?: PointerEvent) => {
      if (ev && ev.pointerId !== id) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('blur', blur)
      try { el.releasePointerCapture(id) } catch { /* already released */ }
      if (document.pointerLockElement) document.exitPointerLock()
      setDrag(false)
    }
    const blur = () => end()
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', blur)
  }
  const changed = value !== NO_MOVE[def.key]
  return (
    <button className={`ed-cam-move ${drag ? 'drag' : ''} ${changed ? 'on' : ''} axis-${def.axis}`} onPointerDown={start}
      style={{ touchAction: 'none' }} // (a pen or finger drags the value; Windows Ink does not take it for a gesture)
      onDoubleClick={() => onChange(NO_MOVE[def.key])}
      title={`${def.name}: ${def.hint}. Drag ${def.axis === 'x' ? 'left / right' : 'up / down'} (Shift: fine); double-click resets.`}>
      <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{def.glyph}</svg>
      <b>{def.name}</b>
      <span>{def.show(value, scene)}</span>
    </button>
  )
}

/** The adjustment panel's part: the moves. */
export function CameraControls({ moves, scene, onMoves }: {
  moves: CamMoves; scene: CamScene; onMoves: (m: CamMoves) => void
}) {
  return (
    <>
      <div className="ed-cam-moves">
        {MOVES.map((d) => (
          <Scrub key={d.key} def={d} value={moves[d.key]} scene={scene} onChange={(v) => onMoves({ ...moves, [d.key]: v })} />
        ))}
      </div>
      <button className="ed-btn" onClick={() => onMoves({ ...NO_MOVE })} disabled={!isMoved(moves)}><RotateCcw size={14} /> Reset camera</button>
      <p className="ed-hint">Drag a move to change it; the cursor never hits the screen edge. Shift: fine. Double-click: reset. Or use the mouse in the view, as in Maya: left-drag tumbles, middle-drag pans, right-drag or the wheel dollies.</p>
    </>
  )
}

type Option = { key: string; url?: string; error?: string; label: string; redraw?: boolean }
const OPTIONS = 3
const CLIENT = `camtool-${Math.random().toString(36).slice(2)}`
let request = 0
const OUT_MAX = 2048 // longest side of a view made into a new frame (without a fill)
/** A move that shows sides of things the picture did not (pan, tilt, zoom and dutch show nothing new). Its re-render
 *  works from the view alone, the original only in words: given the original as a picture, the AI copies its angle back. */
const reveals = (m: CamMoves, depth: number) => Math.abs(m.arc) >= 3 || Math.abs(m.crane) >= 3 ||
  Math.abs(m.truck) >= 0.03 * depth || Math.abs(m.pedestal) >= 0.03 * depth || Math.abs(m.dolly) >= 0.08 * depth
/** The subject: the median depth in the middle of the frame (what the camera is pointed at), not of the whole
 *  picture, whose far backdrop would put the orbit's pivot behind the subject. */
function subjectDepth(d: DepthMap) {
  const v: number[] = []
  for (let y = Math.floor(d.height * 0.3); y < d.height * 0.7; y += 2) for (let x = Math.floor(d.width * 0.3); x < d.width * 0.7; x += 2) v.push(d.data[y * d.width + x])
  return median(v)
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) {
    const text = await r.text()
    let detail = text
    try { detail = JSON.parse(text).detail ?? text } catch { /* not JSON */ }
    throw new Error(String(detail) || `${r.status}`)
  }
  return r.json()
}

/** The starting camera's tilt and roll against true level (degrees, from the picture's calibration). */
type Level = { pitch: number; roll: number }
const LEVEL: Level = { pitch: 0, roll: 0 }
/** The world is level (y up): the picture's content sits in a group turned by the starting camera's tilt and roll,
 *  so pan turns about true up, and truck, dolly and pedestal run level and upright, like a tripod on a dolly. */
function levelRotation(l: Level) { return new THREE.Euler(deg(l.pitch), 0, deg(l.roll), 'YXZ') }

/** The camera's pose for a set of moves, around a subject `depth` metres straight ahead of the starting camera. */
function placeCamera(c: THREE.PerspectiveCamera, m: CamMoves, depth: number, vfov: number, l: Level = LEVEL) {
  const p0 = deg(l.pitch), a = deg(m.arc), k = deg(m.crane) - p0
  // arc and crane orbit the subject: the camera keeps pointing at it (crane 0: the starting camera's own tilt)
  const subject = new THREE.Vector3(0, Math.sin(p0) * depth, -Math.cos(p0) * depth)
  const orbit = new THREE.Vector3(Math.cos(k) * Math.sin(a), Math.sin(k), Math.cos(k) * Math.cos(a)).multiplyScalar(depth)
  const right = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a))
  const fwd = new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a))
  c.position.copy(subject).add(orbit)
    .addScaledVector(right, m.truck).add(new THREE.Vector3(0, m.pedestal, 0)).addScaledVector(fwd, m.dolly)
  c.rotation.set(deg(m.tilt) - k, a - deg(m.pan), deg(l.roll) - deg(m.roll))
  c.fov = (2 * Math.atan(Math.tan(deg(vfov) / 2) / m.zoom) * 180) / Math.PI
}

const SKY = 0xe4e6e9 // the grey box's background: a pale sky

/** Work the camera tool waits on, with how long it took last time (for its progress bar). */
type JobKind = 'depth' | 'layout'
/** A request in flight: id goes with it to the AI service, whose /ai/progress says what it is waiting on (stage). */
type Job = { kind: JobKind; label: string; t0: number; id: string; stage?: string }
const jobId = () => Math.random().toString(36).slice(2, 12)
const EXPECT: Record<JobKind, number> = { depth: 2500, layout: 3000 }


/** The picture's surface see-through (over the grey box); its meshes share one material. */
function setOpacity(g: THREE.Object3D, a: number) {
  g.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined
    if (!m || !(o as THREE.Mesh).isMesh) return
    const tr = a < 1
    if (m.transparent !== tr) { m.transparent = tr; m.needsUpdate = true }
    m.opacity = a
  })
}

/** A sample of the depth's points (camera space: x right, y down, z forward), about n of them, for the map. */
function samplePoints(d: DepthMap, hfov: number, n = 2500) {
  const { width: w, height: h, data } = d
  const f = w / 2 / Math.tan(deg(hfov) / 2)
  const step = Math.max(1, Math.round(Math.sqrt((w * h) / n)))
  const out: number[] = []
  for (let v = step / 2; v < h; v += step) {
    for (let u = step / 2; u < w; u += step) {
      const z = data[Math.floor(v) * w + Math.floor(u)]
      out.push(((u - w / 2) / f) * z, ((v - h / 2) / f) * z, z)
    }
  }
  return new Float32Array(out)
}

/** The camera's view over the frame area, the AI gap fill, and Apply (the view replaces the layer) / Cancel. */
export function CameraView({ source, moves, aiReady, aiWait = '', onScene, onMoves, onApply, onCancel }: {
  source: { key: string; canvas: HTMLCanvasElement } | null
  /** the mouse in the view changes the moves, as in Maya (see mouseDown) */
  onMoves?: (m: CamMoves) => void
  /** aiWait: while the AI service starts, what it is loading; 'off' when it does not answer */
  moves: CamMoves; aiReady: boolean; aiWait?: string
  onScene: (s: CamScene) => void
  onApply: (image: string, label: string) => Promise<void>
  onCancel: () => void
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  // level: everything from the picture goes in here, turned by the starting camera's tilt and roll (levelRotation)
  const three = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; level: THREE.Group } | null>(null)
  // hfov: the picture's lens (calibrated, else HFOV); pts: a sample of its points (camera space) for the map
  const set = useRef<{ group: THREE.Group; depth: number; vfov: number; hfov: number; aspect: number; level: Level; pts: Float32Array } | null>(null)
  const [size, setSize] = useState<[number, number]>([0, 0])
  const [status, setStatus] = useState('')
  const [ready, setReady] = useState(false)
  const [options, setOptions] = useState<Option[]>([])
  const [shown, setShown] = useState<string | null>(null)
  const [filling, setFilling] = useState(false)
  const [keeping, setKeeping] = useState(false)
  const [sceneInfo, setSceneInfo] = useState<CamScene>({ depth: 3, mm: sensorMm(HFOV) })  // "surface": the picture pushed out by its depth; "grey": an interior as an untextured box (the picture itself at
  // the starting view); "room": the same box textured from the picture, with the furniture as pieces (roomScene.ts)
  const [kind, setKind] = useState<'surface' | 'grey' | 'room'>('surface')
  const chosen = useRef(false) // the artist picked a kind: the grey box no longer switches itself on when it is ready
  const layout = useRef<{ key: string; data: RoomLayout; set: GreySet } | null>(null)
  const room = useRef<{ key: string; data: RoomData; set: RoomSet } | null>(null)
  const [roomBox, setRoomBox] = useState<RoomBox | null>(null)
  const [building, setBuilding] = useState(false)
  const [laying, setLaying] = useState(false)
  const [photo, setPhoto] = useState(1) // how much of the picture shows over the grey shapes (0: grey alone)
  const [open, setOpen] = useState(false) // grey box outdoors: open ground to the horizon instead of a room
  // what is being worked on, for the progress bars (ticking while anything runs)
  const [jobs, setJobs] = useState<Job[]>([])
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    if (!jobs.length) return
    const id = window.setInterval(() => setNow(performance.now()), 200)
    return () => window.clearInterval(id)
  }, [jobs.length])
  const startJob = (kind: JobKind, label: string, id = jobId()) => {
    const t0 = performance.now()
    setNow(t0)
    setJobs((js) => [...js.filter((j) => j.kind !== kind), { kind, label, t0, id }])
    const done = (ok: boolean) => {
      if (ok) EXPECT[kind] = Math.max(300, performance.now() - t0)
      setJobs((js) => js.filter((j) => !(j.kind === kind && j.t0 === t0)))
    }
    return { id, done }
  }
  // what each running job is waiting on, from the AI service (loading a model, starting ComfyUI, step 5 of 20…)
  const jobIds = jobs.map((j) => j.id).join(',')
  useEffect(() => {
    if (!jobIds) return
    let stop = false
    const poll = async () => {
      try {
        const r = await (await fetch(`/ai/progress?ids=${jobIds}`)).json() as { jobs: Record<string, { stage: string }> }
        if (!stop) setJobs((js) => js.map((j) => (r.jobs[j.id]?.stage ? { ...j, stage: r.jobs[j.id].stage } : j)))
      } catch { /* the bars keep their time estimate */ }
      if (!stop) timer = window.setTimeout(poll, 700)
    }
    let timer = window.setTimeout(poll, 300)
    return () => { stop = true; window.clearTimeout(timer) }
  }, [jobIds])
  const fraction = (j: Job) => Math.min(0.97, 1 - Math.exp(-(now - j.t0) / EXPECT[j.kind])) // eases towards the end
  const sourceUrl = useMemo(() => source?.canvas.toDataURL('image/jpeg', 0.85) ?? '', [source?.key]) // eslint-disable-line react-hooks/exhaustive-deps
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  useEffect(() => {
    // alpha: gaps (what the original view never saw) stay transparent
    const renderer = new THREE.WebGLRenderer({ canvas: canvas.current!, preserveDrawingBuffer: true, antialias: true, alpha: true, premultipliedAlpha: false })
    renderer.setPixelRatio(1)
    renderer.setClearColor(0x000000, 0)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.05, 6000) // far: the open ground's horizon
    camera.rotation.order = 'YXZ'
    const level = new THREE.Group()
    scene.add(level)
    three.current = { renderer, scene, camera, level }
    return () => { renderer.dispose(); three.current = null }
  }, [])

  // the view fits the space at the source's shape
  const aspect = source ? source.canvas.width / source.canvas.height : 16 / 9
  useEffect(() => {
    const el = wrap.current!
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth - 32, h = el.clientHeight - 32
      const cw = Math.max(64, Math.floor(Math.min(w, h * aspect)))
      setSize([cw, Math.floor(cw / aspect)])
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [aspect])

  /** Draw the current moves at w x h; gaps are transparent, or magenta for the AI. */
  const drawAt = (w: number, h: number, holes: 'clear' | 'magenta', m: CamMoves = moves) => {
    const t = three.current!, s = set.current!
    placeCamera(t.camera, m, s.depth, s.vfov, s.level)
    const inRoom = kind === 'room' && !!room.current && !!roomBox
    const inGrey = kind === 'grey' && !!layout.current && !!roomBox
    if (room.current) room.current.set.group.visible = inRoom
    // cut edges are exact only where the view was taken from (turning and zooming there reveal nothing)
    const home = t.camera.position.length() < 0.005
    s.group.traverse((o) => { if (o.userData.edges) o.visible = home })
    t.renderer.setSize(w, h, false)
    t.camera.aspect = w / h
    t.camera.updateProjectionMatrix()
    // for a gap fill (holes: magenta) the grey box stays out: under the picture it would hide the gaps (nothing to
    // fill). A re-render takes the view as shown instead, told what the grey grid is (fillGaps)
    if (!inGrey || holes === 'magenta') {
      s.group.visible = !inRoom
      if (layout.current) layout.current.set.group.visible = false
      setOpacity(s.group, 1)
      t.scene.background = holes === 'magenta' ? new THREE.Color(0xff00ff) : null
      t.renderer.render(t.scene, t.camera)
      return
    }
    // grey box: the grey shapes first, then the picture over them wherever it has something (its own depth order
    // only), so every landmark it shows stays and the grey fills only what it never saw
    t.scene.background = new THREE.Color(SKY)
    t.renderer.autoClear = false
    t.renderer.clear()
    s.group.visible = false
    layout.current!.set.group.visible = true
    t.renderer.render(t.scene, t.camera)
    if (photo > 0) {
      t.renderer.clearDepth()
      t.scene.background = null
      s.group.visible = true
      layout.current!.set.group.visible = false
      setOpacity(s.group, photo)
      t.renderer.render(t.scene, t.camera)
    }
    t.renderer.autoClear = true
  }
  const drawScreen = () => { if (three.current && set.current && size[0]) drawAt(size[0], size[1], 'clear') }
  /** The view as an image, at the source's size (capped), then the screen view is drawn again. */
  const snapshot = (holes: 'clear' | 'magenta', longSide: number, m: CamMoves = moves) => {
    const s = set.current!
    const w = Math.round(s.aspect >= 1 ? longSide : longSide * s.aspect), h = Math.round(s.aspect >= 1 ? longSide / s.aspect : longSide)
    drawAt(w, h, holes, m)
    const el = three.current!.renderer.domElement
    const url = el.toDataURL('image/png')
    let unseen = 0
    if (holes === 'magenta') {
      const probe = document.createElement('canvas')
      probe.width = 128
      probe.height = Math.max(1, Math.round(128 / s.aspect))
      const px = probe.getContext('2d')!
      px.drawImage(el, 0, 0, probe.width, probe.height)
      const d = px.getImageData(0, 0, probe.width, probe.height).data
      for (let i = 0; i < d.length; i += 4) if (d[i] > 220 && d[i + 1] < 40 && d[i + 2] > 220) unseen++
      unseen /= d.length / 4
    }
    drawScreen()
    return { url, unseen }
  }

  // build the set when the source changes: depth from the AI service, the source as the texture
  useEffect(() => {
    const t = three.current
    if (!t || !source) return
    let cancelled = false
    setReady(false)
    setOptions([])
    setShown(null)
    if (!aiReady) { setStatus('Waiting for the AI service…'); return }
    setStatus('Reading depth…')
    const t0 = performance.now()
    const image = source.canvas.toDataURL('image/jpeg', 0.92)
    const key = hashString(image)
    const cached = depthCache.get(key)
    let pending = cached ? null : depthPending.get(key)
    if (!cached && !pending) {
      const id = jobId()
      pending = { id, job: post<DepthReply>('/ai/cam/depth', { image, job: id }).finally(() => depthPending.delete(key)) }
      depthPending.set(key, pending)
    }
    const done = pending ? startJob('depth', 'Reading depth, lens and horizon', pending.id).done : null
    const job = cached ? Promise.resolve(cached) : pending!.job
    job
      .then((r) => {
        done?.(true)
        if (cancelled || !three.current) return
        depthCache.set(key, r)
        if (depthCache.size > 12) depthCache.delete(depthCache.keys().next().value!)
        const raw: DepthMap = toDepth(r)
        const mw = Math.min(MESH_W, Math.max(raw.width, source.canvas.width))
        const fine = mw === raw.width ? raw : resizeDepth(raw, mw)
        const d = sharpenDepth(fine, pixelsAt(source.canvas, fine.width, fine.height), Math.max(2, Math.round((4 * fine.width) / 512)))
        const tex = new THREE.CanvasTexture(source.canvas)
        tex.colorSpace = THREE.SRGBColorSpace
        const asp = source.canvas.width / source.canvas.height
        // the picture's own lens and level when the service could read them (calib.py), else the usual guess
        const cal = r.calib
        const hfov = cal ? Math.min(120, Math.max(10, cal.hfov)) : HFOV
        const lvl: Level = cal ? { pitch: cal.pitch, roll: ROLL_SIGN * cal.roll } : LEVEL
        const vfov = (2 * Math.atan(Math.tan(deg(hfov) / 2) / asp) * 180) / Math.PI
        const group = surfaceMesh(d, tex, vfov)
        if (set.current) { t.level.remove(set.current.group); disposeGroup(set.current.group) }
        if (room.current && room.current.key !== source.key) {
          t.level.remove(room.current.set.group)
          room.current.set.dispose()
          room.current = null
        }
        if (layout.current && layout.current.key !== source.key) {
          t.level.remove(layout.current.set.group)
          layout.current.set.dispose()
          layout.current = null
        }
        if (!layout.current && !room.current) { setRoomBox(null); setKind('surface'); chosen.current = false }
        t.level.add(group)
        t.level.rotation.copy(levelRotation(lvl))
        const depth = subjectDepth(d)
        set.current = { group, depth, vfov, hfov, aspect: asp, level: lvl, pts: samplePoints(d, hfov) }
        const info = { depth, mm: sensorMm(hfov) }
        setSceneInfo(info)
        onScene(info)
        setReady(true)
        setStatus(`Depth in ${((performance.now() - t0) / 1000).toFixed(1)} s${cached ? ' (already read)' : ''} · subject about ${depth.toFixed(1)} m away` +
          (cal ? ` · lens ${hfov.toFixed(0)}°, looking ${Math.abs(cal.pitch) < 1 ? 'level' : `${Math.abs(cal.pitch).toFixed(0)}° ${cal.pitch > 0 ? 'up' : 'down'}`}` : ''))
      })
      .catch((e) => { done?.(false); if (!cancelled) setStatus(`Could not read depth: ${(e as Error).message}`) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source?.key, aiReady])

  /** Grey box: the AI service fits the room's walls once per picture (seconds); it is fitted as soon as the depth is
   *  read, and shown on its own unless the artist already picked another view. */
  const showGrey = async (auto = false) => {
    if (!source || !ready || laying) return
    if (!auto) chosen.current = true
    if (layout.current?.key === source.key) { setKind('grey'); return }
    setLaying(true)
    const t0 = performance.now()
    const { id, done } = startJob('layout', 'Fitting the room, or the ground outdoors')
    let ok = false
    try {
      const s = set.current!
      const up = depthCache.get(hashString(source.canvas.toDataURL('image/jpeg', 0.92)))?.calib?.up
      const data = await post<RoomLayout>('/ai/cam/room', { image: sourceImage(source.canvas, 1280), hfov: s.hfov, layout: true, up, job: id })
      ok = true
      if (!alive.current || !three.current) return
      const built = buildGreyBox(data)
      const box = roomBox ?? data.box
      built.setOpen(!data.indoor)
      built.setBox(box)
      three.current.level.add(built.group)
      layout.current = { key: source.key, data, set: built }
      setOpen(!data.indoor)
      setRoomBox(box)
      if (!auto || !chosen.current) {
        setKind('grey')
        setStatus(`Grey box in ${((performance.now() - t0) / 1000).toFixed(1)} s: ` + (data.indoor
          ? `a room ${(box.right - box.left).toFixed(1)} × ${(box.back - box.front).toFixed(1)} × ${(box.ceiling - box.floor).toFixed(1)} m; drag the walls on the map.`
          : `open ground, the camera ${(-box.floor).toFixed(1)} m above it.`) + ' The picture stays over it wherever it shows something.')
      }
    } catch (e) {
      if (alive.current && !auto) setStatus(`Could not fit the room: ${(e as Error).message}`)
    } finally { done(ok); if (alive.current) setLaying(false) }
  }

  useEffect(() => { if (ready && aiReady && source && layout.current?.key !== source.key) showGrey(true) }, [ready]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Room view: the AI service fits the room once per picture (about 20 s); switching back and forth is instant. */
  const showRoom = async () => {
    if (!source || !ready || building) return
    chosen.current = true
    if (room.current?.key === source.key) { setKind('room'); return }
    setBuilding(true)
    setStatus('Building the room: walls, the empty room behind the furniture, the furniture as pieces (about 20 s)…')
    const t0 = performance.now()
    try {
      const up = depthCache.get(hashString(source.canvas.toDataURL('image/jpeg', 0.92)))?.calib?.up
      const data = await post<RoomData>('/ai/cam/room', { image: sourceImage(source.canvas, 1280), hfov: set.current!.hfov, up })
      const b = roomBox ?? data.box // walls already moved on the grey box's map stay where they are
      const built = await buildRoom(data, b)
      if (!alive.current || !three.current) { built.dispose(); return }
      three.current.level.add(built.group)
      room.current = { key: source.key, data, set: built }
      setRoomBox(b)
      setKind('room')
      setStatus(`Room in ${((performance.now() - t0) / 1000).toFixed(0)} s: ${(b.right - b.left).toFixed(1)} × ${(b.back - b.front).toFixed(1)} m, ` +
        `${data.pieces.length} pieces. Drag the walls on the map; the wall behind the camera is a guess.`)
    } catch (e) {
      if (alive.current) setStatus(`Could not build the room: ${(e as Error).message}`)
    } finally { if (alive.current) setBuilding(false) }
  }
  useEffect(() => {
    layout.current?.set.setOpen(open)
    if (roomBox) { room.current?.set.setBox(roomBox); layout.current?.set.setBox(roomBox) }
  }, [roomBox, open])
  // where the moved camera stands and looks, on the map (room axes: the level world turned back into the picture's)
  const axes = kind === 'room' ? room.current?.data : kind === 'grey' ? layout.current?.data : undefined
  const toRoom = (p: THREE.Vector3, dir = false) => {
    const q = three.current!.level.quaternion.clone().invert()
    return worldToRoom(axes!, dir ? p.clone().applyQuaternion(q) : three.current!.level.worldToLocal(p.clone()))
  }
  const mapCam = (() => {
    const s = set.current
    if (!axes || !s || !three.current) return null
    const c = new THREE.PerspectiveCamera()
    c.rotation.order = 'YXZ'
    placeCamera(c, moves, s.depth, s.vfov, s.level)
    three.current.level.updateMatrixWorld()
    const p = toRoom(c.position), d = toRoom(c.getWorldDirection(new THREE.Vector3()), true)
    return { X: p.X, Z: p.Z, dirX: d.X, dirZ: d.Z }
  })()
  const cam0 = (() => {
    if (!axes || !three.current) return null
    const d = worldToRoom(axes, new THREE.Vector3(0, 0, -1)) // the starting camera's forward (camera space)
    return { X: 0, Z: 0, dirX: d.X, dirZ: d.Z }
  })()
  // the picture's points seen from above, as a plan: only what stands between the floor and the ceiling
  const mapPts = (() => {
    const s = set.current
    if (!axes || !s || !roomBox) return null
    const M = axes.M, P = s.pts, out: number[] = []
    const lo = roomBox.floor + 0.15, hi = open ? Infinity : roomBox.ceiling - 0.15
    for (let i = 0; i < P.length; i += 3) {
      const x = P[i], y = P[i + 1], z = P[i + 2]
      const U = M[3] * x + M[4] * y + M[5] * z
      if (U < lo || U > hi) continue
      out.push(M[0] * x + M[1] * y + M[2] * z, M[6] * x + M[7] * y + M[8] * z)
    }
    return out
  })()

  // redraw on every move (no animation loop: nothing changes in between); a fill belongs to the view it was made for
  useEffect(() => { if (ready) drawScreen() })
  useEffect(() => { setShown(null) }, [moves])

  /** "fill": paint only the gaps, keeping every other pixel of the view. "redraw": draw the whole view again
   *  from the original picture, the view giving only the camera and layout (its smears go too). */
  const askAI = async (m: CamMoves, mode: 'fill' | 'redraw', view: string, src: string | undefined, seed: number, k: number,
    grey = false) => {
    // retry: magenta the AI left (or only tinted purple) is smoothed over and painted again;
    // variant: each option of a turned re-render is told to watch something else, so they differ
    return post<{ image?: string; skipped?: boolean }>('/ai/cam/fill', {
      client: CLIENT, request: ++request, image: view, style: 'auto', seed, source: src,
      turned: grey || reveals(m, set.current!.depth), retry: true, variant: k, grey,
    })
  }
  // development: window.__camTest.run(moves, mode, seeds) makes a view and its AI options without the UI
  useEffect(() => {
    if (!import.meta.env.DEV) return
    ;(window as unknown as { __camTest: unknown }).__camTest = {
      ready: () => ready && !!set.current,
      depth: () => set.current?.depth,
      kind: (k: 'surface' | 'grey' | 'room') => setKind(k),
      grey: () => (layout.current?.key === source?.key ? layout.current?.data : undefined),
      view: (m: Partial<CamMoves>) => snapshot('magenta', 1024, { ...NO_MOVE, ...m }).url,
      run: async (m: Partial<CamMoves>, mode: 'fill' | 'redraw', seeds: number[]) => {
        const mm = { ...NO_MOVE, ...m }
        const v = snapshot('magenta', 1024, mm)
        const src = mode === 'redraw' ? sourceImage(source!.canvas, 1280) : undefined
        const outs: (string | undefined)[] = []
        for (let k = 0; k < seeds.length; k++) outs.push((await askAI(mm, mode, v.url, src, seeds[k], k)).image)
        return { view: v.url, unseen: v.unseen, outs }
      },
    }
  })

  const fillGaps = async (mode: 'fill' | 'redraw' = 'fill') => {
    if (filling || !ready) return
    const v = snapshot('magenta', 1024)
    if (mode === 'fill' && v.unseen < 0.003) { setStatus('No gaps in this view: nothing to fill'); return }
    const label = `${mode === 'redraw' ? 'Re-render: ' : ''}${describeMoves(moves, sceneInfo) || 'same view'}`
    const base = Math.floor(Math.random() * 1e6)
    setFilling(true)
    const keys = Array.from({ length: OPTIONS }, (_, k) => `${base}-${k}`)
    setOptions((os) => [...keys.map((key) => ({ key, label, redraw: mode === 'redraw' })), ...os])
    const t0 = performance.now()
    const src = mode === 'redraw' ? sourceImage(source!.canvas, 1280) : undefined
    // a re-render with the grey box on is given the view as shown: the box lays out the walls the picture never saw
    // (with flat magenta there instead, the model has nothing to place and copies the original as it was)
    const grey = mode === 'redraw' && kind === 'grey' && !!layout.current
    const view = grey ? snapshot('clear', 1024).url : v.url
    for (let k = 0; k < OPTIONS && alive.current; k++) {
      try {
        const r = await askAI(moves, mode, view, src, base + k, k, grey)
        if (!alive.current) return
        setOptions((os) => os.map((o) => (o.key === keys[k] ? { ...o, url: r.image, error: r.skipped ? 'skipped' : undefined } : o)))
        if (k === 0 && r.image) setShown(keys[0])
      } catch (e) {
        if (!alive.current) return
        setOptions((os) => os.map((o) => (o.key === keys[k] ? { ...o, error: (e as Error).message } : o)))
      }
    }
    if (alive.current) {
      setFilling(false)
      setStatus(mode === 'redraw'
        ? `${OPTIONS} re-renders in ${((performance.now() - t0) / 1000).toFixed(0)} s. Pick one, or none to keep the view as it is.`
        : `${OPTIONS} fills in ${((performance.now() - t0) / 1000).toFixed(0)} s (${(v.unseen * 100).toFixed(0)}% of the view). Pick one, or none to keep the gaps.`)
    }
  }

  const pick = options.find((o) => o.key === shown && o.url)
  /** The picked fill, or the view as it is with transparent gaps. */
  const keep = async () => {
    if (!ready || keeping) return
    setKeeping(true)
    try {
      const label = pick?.label ?? (describeMoves(moves, sceneInfo) || 'same view')
      const src = source!.canvas
      const url = pick?.url ?? snapshot('clear', Math.min(OUT_MAX, Math.max(src.width, src.height))).url
      await onApply(url, label)
    } finally { if (alive.current) setKeeping(false) }
  }

  /**
   * The mouse in the view, as in Maya (Alt optional): left-drag tumbles round the subject (arc and crane), middle-drag
   * pans (truck and pedestal, so the picture follows the mouse), right-drag or the wheel dollies. They set the same
   * moves as the panel, so the two always agree.
   */
  const movesRef = useRef(moves)
  movesRef.current = moves
  const [mouse, setMouse] = useState('')
  const metresPerPixel = () => {
    const s = set.current!
    return (2 * s.depth * Math.tan(deg(s.vfov) / 2)) / Math.max(1, size[1]) / movesRef.current.zoom
  }
  const nudge = (m: CamMoves) => { movesRef.current = m; onMoves?.(m) }
  const dollyBy = (m: CamMoves, d: number) => ({ ...m, dolly: THREE.MathUtils.clamp(m.dolly + d, -set.current!.depth * 5, set.current!.depth * 0.9) })
  const mouseDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const mode = e.button === 0 ? 'tumble' : e.button === 1 ? 'pan' : e.button === 2 ? 'dolly' : ''
    if (!mode || !ready || !set.current || !onMoves) return
    e.preventDefault()
    const el = e.currentTarget
    try { el.setPointerCapture(e.pointerId) } catch { /* (the window listeners below follow the drag anyway) */ }
    setMouse(mode)
    let lx = e.clientX, ly = e.clientY
    const move = (ev: PointerEvent) => {
      const k = ev.shiftKey ? 0.2 : 1 // Shift: fine, as in the panel
      const dx = (ev.clientX - lx) * k, dy = (ev.clientY - ly) * k
      lx = ev.clientX
      ly = ev.clientY
      const m = movesRef.current, depth = set.current!.depth
      if (mode === 'tumble') nudge({ ...m, arc: THREE.MathUtils.clamp(m.arc - dx * 0.25, -180, 180), crane: THREE.MathUtils.clamp(m.crane + dy * 0.25, -80, 80) })
      else if (mode === 'pan') { const mpp = metresPerPixel(); nudge({ ...m, truck: m.truck - dx * mpp, pedestal: m.pedestal + dy * mpp }) }
      else nudge(dollyBy(m, (dx - dy) * depth * 0.003))
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      setMouse('')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  const wheel = (e: React.WheelEvent) => {
    if (!ready || !set.current || !onMoves) return
    nudge(dollyBy(movesRef.current, -e.deltaY * set.current.depth * 0.0008))
  }

  return (
    <div className="ed-cam">
      <div className="ed-cam-hud">
        <Sparkles size={13} /> {describeMoves(moves, sceneInfo) || 'Drag in the view (left: tumble, middle: pan, right or wheel: dolly) or the moves on the left'}
      </div>
      <div className="ed-cam-stage" ref={wrap}>
        <div className={`ed-cam-view ${onMoves && ready ? 'mouse' : ''} ${mouse ? `drag-${mouse}` : ''}`} style={{ width: size[0], height: size[1] }}
          onPointerDown={mouseDown} onWheel={wheel} onContextMenu={(e) => e.preventDefault()}
          onMouseDown={(e) => { if (e.button === 1) e.preventDefault() }}>
          <canvas ref={canvas} style={{ width: size[0], height: size[1] }} />
          {pick && <img src={pick.url} alt="" draggable={false} />}
          {!ready && sourceUrl && <img src={sourceUrl} alt="" draggable={false} />}
          {!ready && (
            <div className="ed-cam-wait">
              {!aiReady && source ? (
                <div className="ed-cam-job">
                  {aiWait === 'off'
                    ? <span>The AI service is not answering. Start it (pnpm dev) and the depth is read as soon as it is up.</span>
                    : <>
                        <span>Waiting for the AI service to start (about 30 s after launch)</span>
                        <small>{aiWait || 'Starting'}…</small>
                        <div className="ed-cam-bar-track busy"><i /></div>
                      </>}
                </div>
              ) : (
                <div className="ed-cam-job">
                  <span>{jobs.find((j) => j.kind === 'depth')?.label ?? (status || 'Open a frame')}</span>
                  {jobs.filter((j) => j.kind === 'depth').map((j) => (
                    <Fragment key={j.t0}>
                      {j.stage && <small>{j.stage}… {((now - j.t0) / 1000).toFixed(0)} s</small>}
                      <div className="ed-cam-bar-track"><i style={{ width: `${fraction(j) * 100}%` }} /></div>
                    </Fragment>
                  ))}
                </div>
              )}
            </div>
          )}
          {ready && jobs.length > 0 && (
            <div className="ed-cam-jobs">
              {jobs.map((j) => (
                <div key={j.kind} className="ed-cam-job" title={`About ${Math.round(EXPECT[j.kind] / 1000)} s last time`}>
                  <span>{j.label} · {((now - j.t0) / 1000).toFixed(0)} s</span>
                  {j.stage && j.stage !== j.label && <small>{j.stage}</small>}
                  <div className="ed-cam-bar-track"><i style={{ width: `${fraction(j) * 100}%` }} /></div>
                </div>
              ))}
            </div>
          )}
          <div className="ed-cam-thirds" />
        </div>
        {axes && roomBox && (
          <RoomMap key={source?.key} box={roomBox} onBox={setRoomBox} cam={mapCam} cam0={cam0} points={mapPts}
            hfov={set.current?.hfov ?? HFOV} open={kind === 'grey' && open}
            onOpen={kind === 'grey' ? setOpen : undefined}
            photo={kind === 'grey' ? { value: photo, onChange: setPhoto } : undefined} />
        )}
      </div>
      <div className="ed-cam-bar">
        <div className="ed-cam-kind" role="group" aria-label="What the camera moves through">
          <button className={kind === 'surface' ? 'on' : ''} onClick={() => { chosen.current = true; setKind('surface') }} disabled={!ready}
            title="The picture pushed out by its depth: exact near the start, gaps where the camera sees new things">
            <Layers size={14} /> Depth
          </button>
          <button className={kind === 'grey' ? 'on' : ''} onClick={() => showGrey()} disabled={!ready || !aiReady || (laying && kind !== 'grey')}
            title="The picture over simple grey shapes: a room (walls, floor grid, ceiling) or open ground to the horizon. Real time from anywhere, including a full turn; the grey shows only where the picture has nothing">
            {laying ? <Loader2 size={14} className="spin" /> : <Box size={14} />} Grey box
          </button>
          <button className={kind === 'room' ? 'on' : ''} onClick={showRoom} disabled={!ready || building || !aiReady}
            title="The room textured from the picture, with the furniture as cut-out pieces (about 20 s to build). Walls the picture never saw stay flat colour">
            {building ? <Loader2 size={14} className="spin" /> : <ImageIcon size={14} />} Textured
          </button>
        </div>
        <button onClick={() => fillGaps('fill')} disabled={!ready || filling || !aiReady}
          title="Have the AI paint in the gaps (checkerboard): what the original view never saw. Everything else stays exactly as it is.">
          {filling ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {filling ? 'Working…' : 'Attempt to fill gap'}
        </button>
        <button onClick={() => fillGaps('redraw')} disabled={!ready || filling || !aiReady}
          title="Have the AI draw the whole view again from the original picture: no smears or stretching, gaps filled. Small details may change.">
          <Wand2 size={14} /> Re-render view
        </button>
        {!!options.length && (
          <div className="ed-cam-options">
            <button className={`ed-cam-opt none ${!shown ? 'on' : ''}`} onClick={() => setShown(null)} title="No fill: keep the gaps transparent">Gaps</button>
            {options.map((o) => (
              <button key={o.key} className={`ed-cam-opt ${o.key === shown ? 'on' : ''} ${o.redraw ? 'redraw' : ''}`} disabled={!o.url} title={o.error ?? o.label}
                onClick={() => setShown(o.key === shown ? null : o.key)}>
                {o.url ? <img src={o.url} alt="" draggable={false} /> : o.error ? <span>!</span> : <Loader2 size={14} className="spin" />}
              </button>
            ))}
          </div>
        )}
        <span className="ed-hint ed-cam-status">{ready ? status : ''}</span>
        <div className="ed-cam-keep">
          <button onClick={onCancel} title="Leave the layer as it was (Esc)"><X size={14} /> Cancel</button>
          <button className="primary" onClick={keep} disabled={!ready || keeping}
            title={pick ? `Keep the view with the picked ${pick.redraw ? 're-render' : 'fill'} (a new layer, or a new asset)` : 'Keep the view as it is (a new layer, or a new asset); gaps stay transparent'}>
            {keeping ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Apply{pick ? ' (filled)' : ''}
          </button>
        </div>
      </div>
    </div>
  )
}
