/**
 * The camera moves a film crew uses (pan, tilt, dolly, truck, pedestal, arc, crane, zoom and dutch), in pairs: a mode.
 * Click a mode, then drag in the 3D view to do it (left / right drives one move, up / down the other). The 3D view
 * applies them on top of the frame's camera.
 */
import { type ReactNode } from 'react'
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

/** A camera mode's change for a drag in the view (px; y down). The step is capped, so a jump of the pointer (a missed
 *  release, a window coming back into focus) never throws the camera far; slides stay within `reach` (m) of where the
 *  shot began, and `depth` (how fast slides go) is capped by it too. */
const MAX_STEP = 40 // (px per pointer event)
const VIEW_K = 0.4 // (a drag across the view: about the view's width of slide, a wide lens's width of turn)
export function stepPad(pad: Pad, m: CamMoves, dx: number, dy: number, depth: number, reach: number, fine = false): Partial<CamMoves> {
  const cap = (v: number) => THREE.MathUtils.clamp(v, -MAX_STEP, MAX_STEP) * VIEW_K * (fine ? 0.2 : 1)
  const d = Math.min(Math.max(depth, 0.1), reach), out: Partial<CamMoves> = {}
  // (a dolly in goes up to the pivot, then on across the whole scene: through a room to its far side; out, twice the
  // scene's size. Truck and pedestal: the scene's size either way)
  const keep = (k: keyof CamMoves, v: number) => {
    out[k] = k === 'dolly' ? THREE.MathUtils.clamp(v, -2 * reach, Math.max(depth, 0) + reach)
      : k === 'truck' || k === 'pedestal' ? THREE.MathUtils.clamp(v, -reach, reach) : v
  }
  if (pad.x && dx) keep(pad.x.key, pad.x.step(m[pad.x.key], cap(dx), d))
  if (pad.y && dy) keep(pad.y.key, pad.y.step(m[pad.y.key], -cap(dy), d))
  return out
}

/** One camera mode: a click picks it (then a drag in the view does it), a double-click resets its moves. */
function ModeButton({ pad, on, moves, scene, disabled, onPick, onReset }: {
  pad: Pad; on: boolean; moves: CamMoves; scene: CamScene; disabled?: boolean; onPick: () => void; onReset: () => void
}) {
  const defs = [pad.x, pad.y].filter((d): d is MoveDef => !!d)
  const how = pad.x && pad.y ? `drag left / right to ${pad.x.name.toLowerCase()} (${pad.x.hint}), up / down to ${pad.y.name.toLowerCase()} (${pad.y.hint})`
    : `${defs[0].hint}: drag ${pad.x ? 'left / right' : 'up / down'}`
  return (
    <button className={`ed-cam-move ${on && !disabled ? 'on' : ''}`} aria-pressed={on && !disabled} disabled={disabled} onClick={onPick} onDoubleClick={onReset}
      title={`${pad.name}: click, then drag in the view: ${how} (Shift: fine). Double-click resets it.`}>
      <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{pad.glyph}</svg>
      <b>{pad.name}</b>
      <span>{defs.map((d) => d.show(moves[d.key], scene)).join(' · ')}</span>
    </button>
  )
}

/** The camera pane's moves: pick one, then drag in the view. */
export function CameraControls({ moves, scene, mode, off, onMode, onMoves }: {
  moves: CamMoves; scene: CamScene; mode: string; off?: string; onMode: (name: string) => void; onMoves: (m: CamMoves) => void
}) {
  return (
    <>
      <div className="ed-cam-moves">
        {PADS.map((p) => (
          <ModeButton key={p.name} pad={p} on={mode === p.name} moves={moves} scene={scene} disabled={!!off} onPick={() => onMode(p.name)}
            onReset={() => onMoves({ ...moves, ...Object.fromEntries([p.x, p.y].filter((d): d is MoveDef => !!d).map((d) => [d.key, NO_MOVE[d.key]])) })} />
        ))}
      </div>
      <p className="ed-hint">{off ? `The mouse moves the camera as in ${off} (ⓘ: how). Choose Camera buttons to use these.`
        : 'Pick a move, then drag in the view. Shift: fine. Double-click a move: reset it.'}</p>
    </>
  )
}
