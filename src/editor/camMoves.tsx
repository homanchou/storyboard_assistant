/**
 * The camera moves a film crew uses (pan, tilt, dolly, truck, pedestal, arc, crane, zoom and dutch), each a "scrub"
 * control: drag it left/right (or up/down) to change it. The pointer is locked while dragging, so a drag never runs out
 * at the edge of the screen (like Blender's wrapping cursor). The 3D view applies them on top of the mouse's camera.
 */
import { useRef, useState, type ReactNode } from 'react'
import { fmtDist, unitLabel } from './units'
import * as THREE from 'three'

export type CamMoves = {
  pan: number; tilt: number; roll: number // degrees
  dolly: number; truck: number; pedestal: number // metres
  arc: number // degrees around the subject, sideways
  crane: number // degrees around the subject, up/down (the camera rises and tilts down to keep it centred)
  zoom: number // focal length factor (1 = the frame's own lens)
}
export const NO_MOVE: CamMoves = { pan: 0, tilt: 0, roll: 0, dolly: 0, truck: 0, pedestal: 0, arc: 0, crane: 0, zoom: 1 }
export type CamScene = { depth: number; mm: number } // distance to the subject (m), the frame's focal length (mm)
const deg = THREE.MathUtils.degToRad

type MoveDef = {
  key: keyof CamMoves; name: string; hint: string; axis: 'x' | 'y'
  step: (v: number, d: number, depth: number) => number
  show: (v: number, s: CamScene) => string
  glyph: ReactNode
}
const signed = (v: number, unit: string, digits = 0) => `${v > 0 ? '+' : ''}${v.toFixed(digits)}${unit}`
const metres = (v: number) => `${v > 0 ? '+' : ''}${fmtDist(v)}` // (in the project's units)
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
    show: (v) => (v ? `${v > 0 ? 'In' : 'Out'} ${fmtDist(Math.abs(v))}` : `0 ${unitLabel()}`),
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

/** A pad of the camera pane: one move, or two (the drag's sideways part drives `x`, its up/down part `y`). */
export type Pad = { name: string; x?: MoveDef; y?: MoveDef; glyph: ReactNode }
const mv = (k: keyof CamMoves) => MOVES.find((d) => d.key === k)!
export const PADS: Pad[] = [
  { name: 'Pan / Tilt', x: mv('pan'), y: mv('tilt'), glyph: <>{TOP}<path d="M4 9 A9 9 0 0 1 20 9" />{head(4, 9, 115)}{head(20, 9, -115 + 360)}<path d="M12 21 V23" /></> },
  { name: 'Truck / Pedestal', x: mv('truck'), y: mv('pedestal'), glyph: <>{TOP}<path d="M2 21 H22 M21 3 V8" />{head(2, 21, 180)}{head(22, 21, 0)}{head(21, 3, -90)}</> },
  { name: 'Arc / Crane', x: mv('arc'), y: mv('crane'), glyph: mv('arc').glyph },
  { name: 'Dolly', y: mv('dolly'), glyph: mv('dolly').glyph },
  { name: 'Zoom', x: mv('zoom'), glyph: mv('zoom').glyph },
  { name: 'Dutch', x: mv('roll'), glyph: mv('roll').glyph },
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
function Scrub({ pad, moves, scene, onChange }: { pad: Pad; moves: CamMoves; scene: CamScene; onChange: (m: Partial<CamMoves>) => void }) {
  const [drag, setDrag] = useState(false)
  const latest = useRef(moves)
  latest.current = moves
  const start = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    const id = e.pointerId
    const mouse = e.pointerType === 'mouse'
    const v = { ...latest.current }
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
      const k = ev.shiftKey ? 0.2 : 1, out: Partial<CamMoves> = {}
      if (pad.x && dx) out[pad.x.key] = v[pad.x.key] = pad.x.step(v[pad.x.key], dx * k, scene.depth)
      if (pad.y && dy) out[pad.y.key] = v[pad.y.key] = pad.y.step(v[pad.y.key], -dy * k, scene.depth)
      if (Object.keys(out).length) onChange(out)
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
  const defs = [pad.x, pad.y].filter((d): d is MoveDef => !!d)
  const changed = defs.some((d) => moves[d.key] !== NO_MOVE[d.key])
  const how = pad.x && pad.y ? `drag left / right to ${pad.x.name.toLowerCase()} (${pad.x.hint}), up / down to ${pad.y.name.toLowerCase()} (${pad.y.hint}); diagonally, both`
    : `${defs[0].hint}. Drag ${pad.x ? 'left / right' : 'up / down'}`
  return (
    <button className={`ed-cam-move ${drag ? 'drag' : ''} ${changed ? 'on' : ''}`} onPointerDown={start}
      style={{ touchAction: 'none' }} // (a pen or finger drags the value; Windows Ink does not take it for a gesture)
      onDoubleClick={() => onChange(Object.fromEntries(defs.map((d) => [d.key, NO_MOVE[d.key]])))}
      title={`${pad.name}: ${how} (Shift: fine); double-click resets.`}>
      <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{pad.glyph}</svg>
      <b>{pad.name}</b>
      <span>{defs.map((d) => d.show(moves[d.key], scene)).join(' · ')}</span>
    </button>
  )
}

/** The adjustment panel's part: the moves. */
export function CameraControls({ moves, scene, onMoves }: {
  moves: CamMoves; scene: CamScene; onMoves: (m: CamMoves) => void
}) {
  const latestMoves = useRef(moves) // (two changes before a render both count)
  latestMoves.current = moves
  return (
    <>
      <div className="ed-cam-moves">
        {PADS.map((p) => (
          <Scrub key={p.name} pad={p} moves={moves} scene={scene} onChange={(m) => { latestMoves.current = { ...latestMoves.current, ...m }; onMoves(latestMoves.current) }} />
        ))}
      </div>
      <p className="ed-hint">Drag a move to change it; the cursor never hits the screen edge. Shift: fine. Double-click: reset. They go on top of where the mouse put the camera.</p>
    </>
  )
}
