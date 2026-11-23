/**
 * Props and character stand-ins in a set plan (SetPlan.tsx): grey boxes for tables, benches and crates, dragged out as
 * rectangles; and posable mannequins (standing, sitting, crouching, reaching) at a height, facing a direction. Both are
 * drawn from above in the plan view, kept in the plan (`plan.props`, `plan.figures`, metres), and built into the 3D set,
 * so they show in its captures.
 */
import * as THREE from 'three'
import { X } from 'lucide-react'
import { UNITS, fmtLen, type Plan, type PlanSel, type PlanState, type Pt, type Units } from './SetPlan'

// --- the data ----------------------------------------------------------------------------------------------------------
/** A box: x, y its north-west corner and w × d its size on the plan; `elev` above its room's floor. */
export type Prop = { id: string; name: string; x: number; y: number; w: number; d: number; height: number; elev: number }
export type Pose = 'stand' | 'sit' | 'crouch' | 'reach'
export const POSES: Record<Pose, string> = { stand: 'Standing', sit: 'Sitting', crouch: 'Crouching', reach: 'Reaching' }
/** A stand-in at x, y (its feet, or its seat when sitting), facing `angle` degrees clockwise from north. */
export type Figure = { id: string; name: string; x: number; y: number; angle: number; height: number; pose: Pose; elev: number }

const uid = () => Math.random().toString(36).slice(2, 9)
export const newProp = (name: string, x: number, y: number, w: number, d: number): Prop => ({ id: uid(), name, x, y, w, d, height: 0.75, elev: 0 })
export const newFigure = (name: string, x: number, y: number, angle = 180): Figure =>
  ({ id: uid(), name, x, y, angle, height: 1.7, pose: 'stand', elev: 0 })

/** The props and figures of a plan file as read (missing ones: none). */
export function cleanProps(p: { props?: unknown; figures?: unknown }): { props?: Prop[]; figures?: Figure[] } {
  const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d)
  const props = Array.isArray(p.props) ? (p.props as Partial<Prop>[]).filter((q) => q && typeof q === 'object').map((q, i) => ({
    id: String(q.id || uid()), name: String(q.name ?? `Prop ${i + 1}`), x: num(q.x, 0), y: num(q.y, 0),
    w: Math.max(0.05, num(q.w, 1)), d: Math.max(0.05, num(q.d, 1)), height: Math.max(0.02, num(q.height, 0.75)), elev: num(q.elev, 0),
  })) : []
  const figures = Array.isArray(p.figures) ? (p.figures as Partial<Figure>[]).filter((q) => q && typeof q === 'object').map((q, i) => ({
    id: String(q.id || uid()), name: String(q.name ?? `Stand-in ${i + 1}`), x: num(q.x, 0), y: num(q.y, 0), angle: num(q.angle, 180),
    height: Math.min(3, Math.max(0.3, num(q.height, 1.7))), pose: (q.pose && q.pose in POSES ? q.pose : 'stand') as Pose, elev: num(q.elev, 0),
  })) : []
  return { ...(props.length ? { props } : {}), ...(figures.length ? { figures } : {}) }
}

/** A plan without the selected prop or figure (null when the selection is neither). */
export function removeSelected(plan: Plan, sel: PlanSel): Plan | null {
  if (sel?.kind === 'prop') return { ...plan, props: (plan.props ?? []).filter((q) => q.id !== sel.id) }
  if (sel?.kind === 'figure') return { ...plan, figures: (plan.figures ?? []).filter((q) => q.id !== sel.id) }
  return null
}
export const isPropSel = (sel: PlanSel) => sel?.kind === 'prop' || sel?.kind === 'figure'

// --- editing (the same undo as the rest of the plan) ---------------------------------------------------------------------
type SetPS = React.Dispatch<React.SetStateAction<PlanState | null>>
const edit = (set: SetPS, fn: (p: Plan) => Plan, record = true) =>
  set((s) => s && { ...s, plan: fn(s.plan), past: record ? [...s.past.slice(-80), s.plan] : s.past, future: record ? [] : s.future })
const checkpoint = (set: SetPS) => set((s) => s && { ...s, past: [...s.past.slice(-80), s.plan], future: [] })
const select = (set: SetPS, sel: PlanSel) => set((s) => s && { ...s, sel })
const mapProp = (p: Plan, id: string, fn: (q: Prop) => Prop): Plan => ({ ...p, props: (p.props ?? []).map((q) => (q.id === id ? fn(q) : q)) })
const mapFigure = (p: Plan, id: string, fn: (q: Figure) => Figure): Plan => ({ ...p, figures: (p.figures ?? []).map((q) => (q.id === id ? fn(q) : q)) })
const snapTo = (v: number, step: number) => Math.round(v / step) * step
/** Degrees clockwise from north, from `from` towards `to` (plan y runs south). */
const bearing = (from: Pt, to: Pt) => ((THREE.MathUtils.radToDeg(Math.atan2(to[0] - from[0], -(to[1] - from[1]))) % 360) + 360) % 360

/** What the plan view lends the props: its pointer → plan conversion and its snapping, and one screen pixel in metres. */
export type PropCtx = {
  state: PlanState; set: SetPS
  toPlan: (e: { clientX: number; clientY: number }) => Pt
  snapPt: (p: Pt, free: boolean) => Pt
  px: number
}

/** Follow a drag on the window until the button comes up. */
function follow(e: React.PointerEvent, move: (ev: PointerEvent) => void, done?: () => void) {
  e.stopPropagation()
  e.preventDefault()
  const up = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    done?.()
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}

/** The prop tool drags out a box; the stand-in tool places a figure (drag to turn it). Then back to the picker. */
export function propToolDown(e: React.PointerEvent, c: PropCtx) {
  const { state, set } = c
  const tool = state.tool
  const from = c.snapPt(c.toPlan(e), e.shiftKey)
  if (tool === 'prop') {
    const q = newProp(`Prop ${(state.plan.props?.length ?? 0) + 1}`, from[0], from[1], 0, 0)
    edit(set, (p) => ({ ...p, props: [...(p.props ?? []), q] }))
    follow(e, (ev) => {
      const b = c.snapPt(c.toPlan(ev), ev.shiftKey)
      edit(set, (p) => mapProp(p, q.id, (x) => ({ ...x, x: Math.min(from[0], b[0]), y: Math.min(from[1], b[1]), w: Math.abs(b[0] - from[0]), d: Math.abs(b[1] - from[1]) })), false)
    }, () => set((s) => {
      if (!s) return s
      const made = s.plan.props?.find((x) => x.id === q.id)
      if (!made || made.w < 0.1 || made.d < 0.1) // a click without a drag: a 2 × 3 ft (60 × 90 cm) box there
        return { ...s, plan: mapProp(s.plan, q.id, (x) => ({ ...x, w: 0.9, d: 0.6 })), tool: 'select', sel: { kind: 'prop', id: q.id } }
      return { ...s, tool: 'select', sel: { kind: 'prop', id: q.id } }
    }))
    return
  }
  if (tool === 'figure') {
    const f = newFigure(`Stand-in ${(state.plan.figures?.length ?? 0) + 1}`, from[0], from[1])
    edit(set, (p) => ({ ...p, figures: [...(p.figures ?? []), f] }))
    const x0 = e.clientX, y0 = e.clientY
    follow(e, (ev) => {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8) return
      const a = bearing(from, c.toPlan(ev))
      edit(set, (p) => mapFigure(p, f.id, (x) => ({ ...x, angle: ev.shiftKey ? Math.round(a) : snapTo(a, 15) })), false)
    }, () => set((s) => s && { ...s, tool: 'select', sel: { kind: 'figure', id: f.id } }))
  }
}

// --- the plan view: drawn above the rooms, picked and dragged with the picker ------------------------------------------
export function PropsLayer({ c }: { c: PropCtx }) {
  const { state, set, px } = c
  const { plan, sel, tool } = state
  const picking = tool === 'select'
  const step = UNITS[plan.units].step
  const label = (text: string, sub: string, x: number, y: number) => (
    <g className="sp-label sp-prop-label" transform={`translate(${x} ${y}) scale(${px})`}>
      <text y={-3}>{text}</text>
      <text y={10} className="dim">{sub}</text>
    </g>
  )
  return (
    <g className="sp-props-layer">
      {(plan.props ?? []).map((q) => {
        const on = sel?.kind === 'prop' && sel.id === q.id
        const corners: Pt[] = [[q.x, q.y], [q.x + q.w, q.y], [q.x + q.w, q.y + q.d], [q.x, q.y + q.d]]
        return (
          <g key={q.id} className={`sp-prop ${on ? 'sel' : ''}`}>
            <rect x={q.x} y={q.y} width={q.w} height={q.d}
              onPointerDown={(e) => {
                if (!picking || e.button !== 0) return
                select(set, { kind: 'prop', id: q.id })
                checkpoint(set)
                const p0 = c.toPlan(e)
                follow(e, (ev) => {
                  const p = c.toPlan(ev)
                  const dx = ev.shiftKey ? p[0] - p0[0] : snapTo(p[0] - p0[0], step), dy = ev.shiftKey ? p[1] - p0[1] : snapTo(p[1] - p0[1], step)
                  edit(set, (pl) => mapProp(pl, q.id, (x) => ({ ...x, x: q.x + dx, y: q.y + dy })), false)
                })
              }} />
            {label(q.name, `${fmtLen(q.height + q.elev, plan.units)} high`, q.x + q.w / 2, q.y + q.d / 2)}
            {on && picking && corners.map((pt, i) => { // a corner: resize, the opposite one stays
              const fixed = corners[(i + 2) % 4]
              return (
                <circle key={i} cx={pt[0]} cy={pt[1]} r={5 * px} className="sp-corner mine"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return
                    checkpoint(set)
                    follow(e, (ev) => {
                      const b = c.snapPt(c.toPlan(ev), ev.shiftKey)
                      edit(set, (pl) => mapProp(pl, q.id, (x) => ({ ...x, x: Math.min(fixed[0], b[0]), y: Math.min(fixed[1], b[1]),
                        w: Math.max(0.05, Math.abs(b[0] - fixed[0])), d: Math.max(0.05, Math.abs(b[1] - fixed[1])) })), false)
                    })
                  }} />
              )
            })}
          </g>
        )
      })}
      {(plan.figures ?? []).map((f) => {
        const on = sel?.kind === 'figure' && sel.id === f.id
        const s = f.height / 1.75
        return (
          <g key={f.id} className={`sp-figure ${f.pose} ${on ? 'sel' : ''}`}>
            <g transform={`translate(${f.x} ${f.y}) rotate(${f.angle})`}
              onPointerDown={(e) => {
                if (!picking || e.button !== 0) return
                select(set, { kind: 'figure', id: f.id })
                checkpoint(set)
                const p0 = c.toPlan(e)
                follow(e, (ev) => {
                  const p = c.toPlan(ev)
                  const dx = ev.shiftKey ? p[0] - p0[0] : snapTo(p[0] - p0[0], step), dy = ev.shiftKey ? p[1] - p0[1] : snapTo(p[1] - p0[1], step)
                  edit(set, (pl) => mapFigure(pl, f.id, (x) => ({ ...x, x: f.x + dx, y: f.y + dy })), false)
                })
              }}>
              {/* from above, facing up the page before the turn: legs (when sitting or crouching), shoulders, head, nose */}
              {(f.pose === 'sit' || f.pose === 'crouch') && <rect x={-0.17 * s} y={-0.45 * s} width={0.34 * s} height={0.42 * s} rx={0.06 * s} className="legs" />}
              <ellipse cx={0} cy={0} rx={0.23 * s} ry={0.12 * s} className="body" />
              <circle cx={0} cy={0} r={0.1 * s} className="head" />
              <path d={`M ${-0.06 * s} ${-0.08 * s} L 0 ${-0.19 * s} L ${0.06 * s} ${-0.08 * s} Z`} className="nose" />
              {f.pose === 'reach' && <rect x={0.13 * s} y={-0.62 * s} width={0.07 * s} height={0.55 * s} rx={0.03 * s} className="legs" />}
            </g>
            {label(f.name, `${POSES[f.pose]} · ${fmtLen(f.height, plan.units)}`, f.x, f.y + 0.34 * s + 12 * px)}
            {on && picking && (() => { // the turning handle, in front of the face
              const r = 0.65 * s, a = THREE.MathUtils.degToRad(f.angle)
              const hx = f.x + Math.sin(a) * r, hy = f.y - Math.cos(a) * r
              return (
                <>
                  <line x1={f.x} y1={f.y} x2={hx} y2={hy} className="sp-turn-line" />
                  <circle cx={hx} cy={hy} r={6 * px} className="sp-corner sel sp-turn"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return
                      checkpoint(set)
                      follow(e, (ev) => {
                        const b = bearing([f.x, f.y], c.toPlan(ev))
                        edit(set, (pl) => mapFigure(pl, f.id, (x) => ({ ...x, angle: ev.shiftKey ? Math.round(b) : snapTo(b, 15) % 360 })), false)
                      })
                    }}><title>Drag to turn (Shift: free, else 15° steps)</title></circle>
                </>
              )
            })()}
          </g>
        )
      })}
    </g>
  )
}

// --- the panel (left): the selected prop or stand-in --------------------------------------------------------------------
function Len({ label, value, min, max, units, onChange }: { label: string; value: number; min: number; max: number; units: Units; onChange: (v: number) => void }) {
  const k = UNITS[units].size
  return (
    <label className="sp-num">
      <span>{label}</span>
      <input type="number" value={Math.round((value / k) * 100) / 100} step={units === 'ft' ? 0.25 : 0.05}
        min={Math.round((min / k) * 100) / 100} max={Math.round((max / k) * 100) / 100}
        onChange={(e) => { const n = Number(e.target.value) * k; if (Number.isFinite(n) && e.target.value !== '') onChange(Math.max(min, Math.min(max, n))) }} />
      <em>{UNITS[units].label}</em>
    </label>
  )
}

export function PropsPanel({ state, set }: { state: PlanState; set: SetPS }) {
  const { plan, sel } = state
  const u = plan.units
  const prop = sel?.kind === 'prop' ? plan.props?.find((q) => q.id === sel.id) : null
  const fig = sel?.kind === 'figure' ? plan.figures?.find((q) => q.id === sel.id) : null
  const remove = () => set((s) => {
    const next = s && removeSelected(s.plan, s.sel)
    return s && next ? { ...s, plan: next, sel: null, past: [...s.past.slice(-80), s.plan], future: [] } : s
  })
  if (prop) {
    const ch = (fn: (q: Prop) => Prop) => edit(set, (p) => mapProp(p, prop.id, fn))
    return (
      <div className="sp-props">
        <input className="sp-name" value={prop.name} maxLength={40} onChange={(e) => ch((q) => ({ ...q, name: e.target.value }))} />
        <Len units={u} label="Width" value={prop.w} min={0.05} max={50} onChange={(n) => ch((q) => ({ ...q, w: n }))} />
        <Len units={u} label="Depth" value={prop.d} min={0.05} max={50} onChange={(n) => ch((q) => ({ ...q, d: n }))} />
        <Len units={u} label="Height" value={prop.height} min={0.02} max={20} onChange={(n) => ch((q) => ({ ...q, height: n }))} />
        <Len units={u} label="Raised" value={prop.elev} min={0} max={20} onChange={(n) => ch((q) => ({ ...q, elev: n }))} />
        <div className="sp-quick" title="Usual heights">
          {([['Bench', 0.45], ['Table', 0.75], ['Counter', 0.9], ['Low table', 0.35]] as const).map(([n, h]) => (
            <button key={n} className={Math.abs(prop.height - h) < 0.01 ? 'on' : ''} onClick={() => ch((q) => ({ ...q, height: h }))}>{n}</button>
          ))}
        </div>
        <p className="ed-hint">Drag it to move, a corner to resize. A grey box in the 3D set.</p>
        <button className="ed-btn" onClick={remove}><X size={14} /> Delete prop</button>
      </div>
    )
  }
  if (fig) {
    const ch = (fn: (q: Figure) => Figure) => edit(set, (p) => mapFigure(p, fig.id, fn))
    return (
      <div className="sp-props">
        <input className="sp-name" value={fig.name} maxLength={40} onChange={(e) => ch((q) => ({ ...q, name: e.target.value }))} />
        <div className="sp-quick sp-poses">
          {(Object.keys(POSES) as Pose[]).map((p) => (
            <button key={p} className={fig.pose === p ? 'on' : ''} onClick={() => ch((q) => ({ ...q, pose: p }))}>{POSES[p]}</button>
          ))}
        </div>
        <Len units={u} label="Height" value={fig.height} min={0.3} max={3} onChange={(n) => ch((q) => ({ ...q, height: n }))} />
        <label className="sp-num">
          <span>Facing</span>
          <input type="number" value={Math.round(fig.angle)} step={15} onChange={(e) => {
            const n = Number(e.target.value)
            if (Number.isFinite(n) && e.target.value !== '') ch((q) => ({ ...q, angle: ((n % 360) + 360) % 360 }))
          }} />
          <em>°</em>
        </label>
        <Len units={u} label="Raised" value={fig.elev} min={0} max={20} onChange={(n) => ch((q) => ({ ...q, elev: n }))} />
        <p className="ed-hint">Drag it to move; drag the dot in front of it to turn it (0° faces up the plan). Sitting on a box prop sits on top of it; else the seat is at chair height.</p>
        <button className="ed-btn" onClick={remove}><X size={14} /> Delete stand-in</button>
      </div>
    )
  }
  return null
}

// --- the 3D set -----------------------------------------------------------------------------------------------------------
const mats = new Map<string, THREE.Material>()
const mat = (key: string, color: number) => {
  let m = mats.get(key)
  if (!m) mats.set(key, (m = new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0 })))
  return m
}
const edgeMat = () => {
  let m = mats.get('edge')
  if (!m) mats.set('edge', (m = new THREE.LineBasicMaterial({ color: 0x3b3934 })))
  return m
}
/** A mesh the 3D view's texture switch leaves as it is (it swaps userData.clay / userData.plain). */
const solid = (g: THREE.BufferGeometry, m: THREE.Material) => {
  const mesh = new THREE.Mesh(g, m)
  mesh.userData.clay = m
  mesh.userData.plain = m
  return mesh
}

function insidePoly(p: Pt, pts: Pt[]) {
  let c = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j]
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}
const floorAt = (plan: Plan, p: Pt) => plan.rooms.find((r) => insidePoly(p, r.pts))?.floor ?? 0

// The mannequin, 1.75 m tall before scaling: joints as groups, so a pose is a few rotations.
// Local axes: up y, facing +z, its left +x. A rotation.x < 0 swings a limb forward (+z); > 0 back (a knee bending).
const H = { hip: 0.92, thigh: 0.44, shin: 0.43, foot: 0.05, hipX: 0.095, shoulderY: 0.5, shoulderX: 0.19, upper: 0.3, fore: 0.27 }
type Joints = { lean: number; hip: [number, number]; knee: [number, number]; sh: [number, number]; el: [number, number]; out: [number, number] }
const POSE: Record<Pose, Joints> = { // [left, right], degrees
  stand: { lean: 0, hip: [0, 0], knee: [0, 0], sh: [0, 0], el: [-8, -8], out: [6, -6] },
  sit: { lean: -4, hip: [-90, -90], knee: [90, 90], sh: [-18, -18], el: [-62, -62], out: [8, -8] },
  crouch: { lean: 32, hip: [-100, -100], knee: [128, 128], sh: [-35, -35], el: [-45, -45], out: [12, -12] },
  reach: { lean: -4, hip: [0, 0], knee: [0, 0], sh: [-62, -165], el: [-20, -6], out: [8, -6] },
}
const SEAT = 0.05 // the hip joint sits this far above the seat (at 1.75 m)

function limb(radius: number, length: number, m: THREE.Material) {
  const g = new THREE.CapsuleGeometry(radius, Math.max(0.001, length - 2 * radius), 4, 10)
  g.translate(0, -length / 2, 0)
  return solid(g, m)
}

/** A stand-in mannequin in its pose, at the plan's scale and place. */
export function buildFigure(f: Figure, plan: Plan): THREE.Group {
  const skin = mat('figure', 0xb3a594), dark = mat('figure-dark', 0x7d7267)
  const j = POSE[f.pose]
  const d2r = THREE.MathUtils.degToRad
  const body = new THREE.Group()
  const pelvis = new THREE.Group()
  pelvis.position.y = H.hip
  body.add(pelvis)
  const hips = solid(new THREE.BoxGeometry(0.32, 0.16, 0.2), dark)
  pelvis.add(hips)
  // legs
  ;[0, 1].forEach((side) => {
    const sx = side === 0 ? H.hipX : -H.hipX
    const hip = new THREE.Group()
    hip.position.set(sx, -0.04, 0)
    hip.rotation.x = d2r(j.hip[side])
    pelvis.add(hip)
    hip.add(limb(0.075, H.thigh, dark))
    const knee = new THREE.Group()
    knee.position.y = -H.thigh
    knee.rotation.x = d2r(j.knee[side])
    hip.add(knee)
    knee.add(limb(0.055, H.shin, dark))
    const ankle = new THREE.Group()
    ankle.position.y = -H.shin
    ankle.rotation.x = -d2r(j.hip[side] + j.knee[side]) // the foot flat on the ground
    knee.add(ankle)
    const foot = solid(new THREE.BoxGeometry(0.09, H.foot, 0.25), dark)
    foot.position.set(0, -H.foot / 2, 0.06)
    ankle.add(foot)
  })
  // torso, head, arms
  const spine = new THREE.Group()
  spine.rotation.x = d2r(j.lean)
  pelvis.add(spine)
  const chest = solid(new THREE.BoxGeometry(0.36, 0.46, 0.21), skin)
  chest.position.y = 0.3
  spine.add(chest)
  const neck = limb(0.045, 0.1, skin)
  neck.position.y = 0.62
  spine.add(neck)
  const head = solid(new THREE.SphereGeometry(0.11, 16, 12), skin)
  head.scale.set(0.9, 1.05, 1)
  head.position.y = 0.7
  spine.add(head)
  const nose = solid(new THREE.BoxGeometry(0.03, 0.04, 0.05), skin) // so the way it faces reads
  nose.position.set(0, 0.69, 0.11)
  spine.add(nose)
  ;[0, 1].forEach((side) => {
    const shoulder = new THREE.Group()
    shoulder.position.set(side === 0 ? H.shoulderX : -H.shoulderX, H.shoulderY, 0)
    shoulder.rotation.set(d2r(j.sh[side]), 0, d2r(j.out[side]))
    spine.add(shoulder)
    shoulder.add(limb(0.05, H.upper, skin))
    const elbow = new THREE.Group()
    elbow.position.y = -H.upper
    elbow.rotation.x = d2r(j.el[side])
    shoulder.add(elbow)
    elbow.add(limb(0.042, H.fore, skin))
    const hand = solid(new THREE.SphereGeometry(0.048, 10, 8), skin)
    hand.position.y = -H.fore - 0.04
    elbow.add(hand)
  })
  // stand it on the ground: its lowest point at 0
  body.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(body)
  body.position.y = -box.min.y
  const root = new THREE.Group()
  root.add(body)
  const s = f.height / 1.75
  root.scale.setScalar(s)
  root.rotation.y = Math.PI - THREE.MathUtils.degToRad(f.angle) // 0° (north, -z) … 90° (east, +x)
  let y = floorAt(plan, [f.x, f.y]) + f.elev
  if (f.pose === 'sit') { // on a box prop under it (a bench, a crate) when there is one at a seat's height
    const seatH = (body.position.y + H.hip - SEAT) * s
    const under = (plan.props ?? []).find((q) => f.x >= q.x && f.x <= q.x + q.w && f.y >= q.y && f.y <= q.y + q.d)
    const top = under && under.elev + under.height
    if (top && top > 0.2 && top < 1.3) y = floorAt(plan, [f.x, f.y]) + top - seatH + f.elev
  }
  root.position.set(f.x, y, f.y)
  root.name = `figure ${f.name}`
  return root
}

/** A prop as a grey box, with its edges drawn so its shape reads in a capture. */
export function buildProp(q: Prop, plan: Plan): THREE.Group {
  const g = new THREE.BoxGeometry(q.w, q.height, q.d)
  const root = new THREE.Group()
  root.add(solid(g, mat('prop', 0x9b968e)))
  root.add(new THREE.LineSegments(new THREE.EdgesGeometry(g), edgeMat()))
  root.position.set(q.x + q.w / 2, floorAt(plan, [q.x + q.w / 2, q.y + q.d / 2]) + q.elev + q.height / 2, q.y + q.d / 2)
  root.name = `prop ${q.name}`
  return root
}

/** Every prop and stand-in of the plan, added to the set. */
export function addPropsToSet(root: THREE.Group, plan: Plan) {
  for (const q of plan.props ?? []) root.add(buildProp(q, plan))
  for (const f of plan.figures ?? []) root.add(buildFigure(f, plan))
}

// --- the asset's picture --------------------------------------------------------------------------------------------------
export function drawPropsPicture(x: CanvasRenderingContext2D, plan: Plan, P: (p: Pt) => [number, number], k: number) {
  x.save()
  x.lineWidth = 1.5
  for (const q of plan.props ?? []) {
    const [px, py] = P([q.x, q.y])
    x.fillStyle = '#d6d2ca'
    x.strokeStyle = '#6b665e'
    x.fillRect(px, py, q.w * k, q.d * k)
    x.strokeRect(px, py, q.w * k, q.d * k)
  }
  for (const f of plan.figures ?? []) {
    const [px, py] = P([f.x, f.y])
    const s = (f.height / 1.75) * k
    x.save()
    x.translate(px, py)
    x.rotate(THREE.MathUtils.degToRad(f.angle))
    x.fillStyle = '#b3a594'
    x.strokeStyle = '#5a5249'
    x.beginPath()
    x.ellipse(0, 0, 0.23 * s, 0.12 * s, 0, 0, Math.PI * 2)
    x.fill()
    x.stroke()
    x.beginPath()
    x.moveTo(-0.06 * s, -0.08 * s)
    x.lineTo(0, -0.22 * s)
    x.lineTo(0.06 * s, -0.08 * s)
    x.fill()
    x.stroke()
    x.restore()
  }
  x.restore()
}
