/**
 * 3D sets (experimental): a set is a flat list of pieces, each a primitive (box, cylinder, cone, sphere, ...) or a
 * parametric piece (a wall with door and window openings, stairs, an arch, a table, a stand-in figure, ...).
 *
 * Units are metres. World axes: x to the right (east), y up, z toward the viewer (south). Every piece is placed by
 * the centre of its BASE (`pos`: where it stands), turned by `rot` (degrees, applied as yaw y, then pitch x, then
 * roll z) and sized by `size` = [width along its x, height along y, depth along z]. A piece with a `parent` is placed
 * in its parent's frame (relative to the parent's base centre, turned with it), so a group moves with all its parts.
 *
 * Pieces are edited by hand in the 3D view (SetEditor.tsx) and by the local language model, which answers with a
 * list of operations (add / set / delete, see applyOps) that are cleaned here, so a bad answer can only make an odd
 * set, never a broken one.
 */
export type V3 = [number, number, number]

export const KINDS = {
  // primitives (a unit shape stretched to `size`)
  box: { label: 'Box', size: [1, 1, 1], color: '#b9b3a8' },
  cylinder: { label: 'Cylinder', size: [1, 1, 1], color: '#b9b3a8' },
  cone: { label: 'Cone', size: [1, 1, 1], color: '#b9b3a8' },
  sphere: { label: 'Sphere / ellipsoid', size: [1, 1, 1], color: '#b9b3a8' },
  dome: { label: 'Dome (half sphere)', size: [1, 0.5, 1], color: '#b9b3a8' },
  wedge: { label: 'Wedge / ramp', size: [1, 1, 1], color: '#b9b3a8' },
  roof: { label: 'Gable roof', size: [4, 1.5, 4], color: '#8a5a44' },
  pyramid: { label: 'Pyramid', size: [1, 1, 1], color: '#b9b3a8' },
  torus: { label: 'Ring (torus)', size: [1, 0.2, 1], color: '#b9b3a8' },
  // ground and architecture
  ground: { label: 'Ground (flat, to the horizon)', size: [400, 0, 400], color: '#8d9a7a' },
  terrain: { label: 'Hills (terrain)', size: [60, 6, 60], color: '#7f8f68' },
  floor: { label: 'Floor slab', size: [4, 0.1, 4], color: '#a68b6a' },
  wall: { label: 'Wall (with openings)', size: [4, 2.7, 0.15], color: '#e4ddd0' },
  stairs: { label: 'Stairs', size: [1, 2.7, 4], color: '#a68b6a' },
  spiral_stairs: { label: 'Spiral stairs', size: [2.4, 3, 2.4], color: '#a68b6a' },
  arch: { label: 'Archway', size: [2.4, 3, 0.5], color: '#c9c1b2' },
  column: { label: 'Column', size: [0.5, 3, 0.5], color: '#d6d0c4' },
  door: { label: 'Door', size: [0.9, 2.05, 0.05], color: '#7a5636' },
  window: { label: 'Window', size: [1.2, 1.2, 0.08], color: '#f2f2f2' },
  // furniture and things
  table: { label: 'Table', size: [1.6, 0.75, 0.9], color: '#8b6a4a' },
  chair: { label: 'Chair', size: [0.45, 0.9, 0.5], color: '#8b6a4a' },
  bed: { label: 'Bed', size: [1.6, 0.55, 2.1], color: '#d9d2c6' },
  sofa: { label: 'Sofa', size: [2.1, 0.85, 0.9], color: '#6f7c8c' },
  shelf: { label: 'Shelf / bookcase', size: [1.2, 2, 0.35], color: '#8b6a4a' },
  figure: { label: 'Stand-in figure', size: [0.5, 1.75, 0.3], color: '#d07a4a' },
  tree: { label: 'Tree', size: [3, 6, 3], color: '#5d7f4a' },
  rock: { label: 'Rock', size: [1.5, 1, 1.2], color: '#8a857c' },
  cloud: { label: 'Cloud', size: [6, 2, 3], color: '#f4f4f4' },
  group: { label: 'Group (empty)', size: [1, 1, 1], color: '#ffffff' },
} as const
export type Kind = keyof typeof KINDS
export const isKind = (k: unknown): k is Kind => typeof k === 'string' && k in KINDS

export type OpeningKind = 'door' | 'window' | 'arch'
/** A hole in a wall: `at` is its centre along the wall from the wall's middle (metres, + toward the wall's local +x). */
export type Opening = { kind: OpeningKind; at: number; w: number; h: number; sill: number }

export type SetObj = {
  id: string; name: string; kind: Kind
  pos: V3; rot: V3; size: V3; color: string
  parent?: string
  hidden?: boolean
  openings?: Opening[] // walls
  steps?: number // stairs, spiral stairs, shelves (shelf count)
  turns?: number // spiral stairs
  seed?: number // rocks, clouds, terrain
  open?: number // doors: degrees open
  pose?: 'stand' | 'sit' // figures
}

export type SetDoc = {
  version: 1
  objects: SetObj[]
  sky: string // background colour
  camera?: { pos: V3; target: V3; fov: number } // where the view was left
}

// --- cleaning -------------------------------------------------------------------------------------------------------
const num = (v: unknown, d: number, lo = -1e4, hi = 1e4) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d
}
const v3 = (v: unknown, d: V3, lo = -1e4, hi = 1e4): V3 =>
  Array.isArray(v) ? [num(v[0], d[0], lo, hi), num(v[1], d[1], lo, hi), num(v[2], d[2], lo, hi)] : [...d]
const COLOR_NAMES: Record<string, string> = {
  white: '#f2f2f2', black: '#2a2a2a', grey: '#8c8c8c', gray: '#8c8c8c', red: '#b04a3c', green: '#5d8a4a', blue: '#4a6fa5',
  yellow: '#d8c25a', orange: '#d0843c', brown: '#7a5636', wood: '#8b6a4a', stone: '#a8a296', brick: '#9a5444', sand: '#d8c8a0',
  purple: '#7a5a9a', pink: '#d891a6', gold: '#c9a640', silver: '#b8bcc0', cream: '#e8e0cc', beige: '#d9cbb0', teal: '#3f8a86',
}
export function cleanColor(c: unknown, d: string) {
  if (typeof c !== 'string') return d
  const s = c.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(s)) return s
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`
  return COLOR_NAMES[s] ?? d
}
let counter = 0
export const uid = () => `p${Date.now().toString(36).slice(-4)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 4)}`

function cleanOpening(o: unknown): Opening | null {
  if (!o || typeof o !== 'object') return null
  const x = o as Record<string, unknown>
  const kind: OpeningKind = x.kind === 'window' ? 'window' : x.kind === 'arch' ? 'arch' : 'door'
  const w = num(x.w ?? x.width, kind === 'window' ? 1.2 : kind === 'arch' ? 1.4 : 0.9, 0.1, 50)
  const h = num(x.h ?? x.height, kind === 'window' ? 1.2 : kind === 'arch' ? 2.4 : 2.05, 0.1, 50)
  const sill = kind === 'window' ? num(x.sill, 0.9, 0, 50) : 0
  return { kind, at: num(x.at, 0), w, h, sill }
}

/** One piece from anything (the model's answer, a file): unknown kinds become boxes, numbers are clamped. */
export function cleanObj(x: unknown, fallbackId?: string): SetObj | null {
  if (!x || typeof x !== 'object') return null
  const o = x as Record<string, unknown>
  const kind: Kind = isKind(o.kind) ? o.kind : 'box'
  const def = KINDS[kind]
  const out: SetObj = {
    id: typeof o.id === 'string' && o.id ? o.id.slice(0, 40) : fallbackId ?? uid(),
    name: typeof o.name === 'string' && o.name ? o.name.slice(0, 60) : def.label,
    kind,
    pos: v3(o.pos, [0, 0, 0]),
    rot: v3(o.rot, [0, 0, 0], -3600, 3600),
    size: v3(o.size, [...def.size] as V3, 0, 5000),
    color: cleanColor(o.color, def.color),
  }
  if (kind !== 'ground') out.size = out.size.map((s) => Math.max(s, 0.01)) as V3
  const mm = (n: number) => Math.round(n * 1000) / 1000 || 0
  out.pos = out.pos.map(mm) as V3
  out.size = out.size.map(mm) as V3
  out.rot = out.rot.map((a) => { const r = ((a % 360) + 540) % 360 - 180; return mm(r === -180 ? 180 : r) }) as V3
  if (typeof o.parent === 'string' && o.parent) out.parent = o.parent
  if (o.hidden === true) out.hidden = true
  if (kind === 'wall' && Array.isArray(o.openings)) out.openings = o.openings.map(cleanOpening).filter((q): q is Opening => !!q).slice(0, 40)
  if (o.steps !== undefined) out.steps = Math.round(num(o.steps, 12, 1, 200))
  if (o.turns !== undefined) out.turns = num(o.turns, 1, 0.1, 10)
  if (o.seed !== undefined) out.seed = Math.round(num(o.seed, 1, 0, 1e6))
  if (o.open !== undefined) out.open = num(o.open, 0, -180, 180)
  if (o.pose === 'sit' || o.pose === 'stand') out.pose = o.pose
  return out
}

/** A whole set from a file: pieces cleaned, ids made unique, parents that do not exist (or loop) dropped. */
export function cleanSet(x: unknown): SetDoc {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
  const seen = new Set<string>()
  const objects: SetObj[] = []
  for (const r of Array.isArray(o.objects) ? o.objects : []) {
    const p = cleanObj(r)
    if (!p) continue
    if (seen.has(p.id)) p.id = uid()
    seen.add(p.id)
    objects.push(p)
  }
  const doc: SetDoc = { version: 1, objects: fixParents(objects), sky: cleanColor(o.sky, '#cfd8e3') }
  const c = o.camera as Record<string, unknown> | undefined
  if (c && typeof c === 'object') doc.camera = { pos: v3(c.pos, [0, 10, 12]), target: v3(c.target, [0, 0, 0]), fov: num(c.fov, 50, 5, 120) }
  return doc
}

function fixParents(objects: SetObj[]) {
  const byId = new Map(objects.map((p) => [p.id, p]))
  for (const p of objects) {
    if (!p.parent) continue
    if (!byId.has(p.parent) || p.parent === p.id) { delete p.parent; continue }
    // a loop (a is b's parent and b is a's): cut it here
    let q: SetObj | undefined = byId.get(p.parent), n = 0
    while (q && n++ < 100) { if (q.id === p.id) { delete p.parent; break } q = q.parent ? byId.get(q.parent) : undefined }
  }
  return objects
}

/** Every piece under `ids` (their children, grandchildren, ...), the pieces themselves included. */
export function withDescendants(doc: SetDoc, ids: string[]) {
  const out = new Set(ids)
  let grew = true
  while (grew) {
    grew = false
    for (const p of doc.objects) if (p.parent && out.has(p.parent) && !out.has(p.id)) { out.add(p.id); grew = true }
  }
  return out
}

// --- operations (from the model, or the editor's buttons) ----------------------------------------------------------
export type Op =
  | { op: 'add'; obj: Record<string, unknown>; copies?: { count?: number; offset?: number[]; rotate?: number[] } }
  | { op: 'set'; id: string; changes: Record<string, unknown> }
  | { op: 'delete'; id: string }

export type OpsResult = { doc: SetDoc; added: string[]; changed: string[]; deleted: string[]; skipped: string[] }

/** Apply operations in order. A `set` merges its changes into the piece (and cleans the result); `delete` takes the
 *  piece's descendants too; `add` with `copies` makes a row or ring of copies (each further one moved by `offset` and
 *  turned by `rotate` more than the one before, turning about the first copy's parent origin when rotate is given). */
export function applyOps(doc: SetDoc, ops: unknown[]): OpsResult {
  let objects = doc.objects.map((p) => ({ ...p }))
  const added: string[] = [], changed: string[] = [], deleted: string[] = [], skipped: string[] = []
  const ids = new Set(objects.map((p) => p.id))
  const fresh = (want: unknown) => {
    let id = typeof want === 'string' && want ? want.replace(/[^\w-]/g, '_').slice(0, 40) : uid()
    while (ids.has(id)) id = `${id}_${Math.random().toString(36).slice(2, 5)}`
    ids.add(id)
    return id
  }
  for (const raw of ops.slice(0, 600)) {
    if (!raw || typeof raw !== 'object') continue
    const op = raw as Record<string, unknown>
    const kind = op.op ?? op.action
    if (kind === 'add') {
      const src = (op.obj ?? op.object ?? op.piece) as Record<string, unknown> | undefined
      if (!src || typeof src !== 'object') { skipped.push('add without obj'); continue }
      const c = (op.copies ?? src.copies) as Record<string, unknown> | undefined
      const count = c ? Math.round(num(c.count, 1, 1, 200)) : 1
      const off = c ? v3(c.offset, [0, 0, 0]) : [0, 0, 0]
      const turn = c ? v3(c.rotate, [0, 0, 0]) : [0, 0, 0]
      const ctr = c ? v3(c.center, [0, 0, 0]) : [0, 0, 0]
      for (let i = 0; i < count; i++) {
        const base = cleanObj({ ...src, id: undefined })
        if (!base) break
        base.id = fresh(i === 0 ? src.id : `${src.id ?? 'p'}_${i + 1}`)
        if (i && count > 1 && typeof src.name === 'string') base.name = `${src.name} ${i + 1}`
        if (turn.some((t) => t)) {
          // a ring: turn the copy's position about `center` (else the parent's origin) by i * rotate (yaw only for the position)
          const a = (turn[1] * i * Math.PI) / 180
          const x = base.pos[0] - ctr[0], y = base.pos[1], z = base.pos[2] - ctr[2]
          base.pos = [ctr[0] + x * Math.cos(a) + z * Math.sin(a), y, ctr[2] - x * Math.sin(a) + z * Math.cos(a)]
          base.rot = [base.rot[0] + turn[0] * i, base.rot[1] + turn[1] * i, base.rot[2] + turn[2] * i]
        }
        base.pos = [base.pos[0] + off[0] * i, base.pos[1] + off[1] * i, base.pos[2] + off[2] * i]
        objects.push(base)
        added.push(base.id)
      }
    } else if (kind === 'set' || kind === 'change' || kind === 'update') {
      const id = String(op.id ?? '')
      const i = objects.findIndex((p) => p.id === id)
      const ch = (op.changes ?? op.set ?? op.obj) as Record<string, unknown> | undefined
      if (i < 0 || !ch || typeof ch !== 'object') { skipped.push(`set ${id}`); continue }
      const merged = cleanObj({ ...objects[i], ...ch, id })
      if (!merged) { skipped.push(`set ${id}`); continue }
      if (ch.parent === null || ch.parent === '') delete merged.parent
      objects[i] = merged
      changed.push(id)
    } else if (kind === 'delete' || kind === 'remove') {
      const id = String(op.id ?? '')
      if (!ids.has(id)) { skipped.push(`delete ${id}`); continue }
      const gone = withDescendants({ ...doc, objects }, [id])
      objects = objects.filter((p) => !gone.has(p.id))
      gone.forEach((g) => { ids.delete(g); deleted.push(g) })
    } else skipped.push(`unknown op ${String(kind)}`)
  }
  return { doc: { ...doc, objects: fixParents(objects) }, added, changed, deleted, skipped }
}

// --- checking the model's work ------------------------------------------------------------------------------------------
type Mat = number[] // 4x4, column-major (as three.js)
const mul = (a: Mat, b: Mat): Mat => {
  const o = new Array(16).fill(0)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]
  return o
}
/** A piece's own transform: translate(pos) · rotY · rotX · rotZ (three.js Euler order 'YXZ'). */
function local(p: SetObj): Mat {
  const [x, y, z] = p.rot.map((d) => (d * Math.PI) / 180)
  const ry: Mat = [Math.cos(y), 0, -Math.sin(y), 0, 0, 1, 0, 0, Math.sin(y), 0, Math.cos(y), 0, 0, 0, 0, 1]
  const rx: Mat = [1, 0, 0, 0, 0, Math.cos(x), Math.sin(x), 0, 0, -Math.sin(x), Math.cos(x), 0, 0, 0, 0, 1]
  const rz: Mat = [Math.cos(z), Math.sin(z), 0, 0, -Math.sin(z), Math.cos(z), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const t: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, p.pos[0], p.pos[1], p.pos[2], 1]
  return mul(t, mul(ry, mul(rx, rz)))
}
export type Aabb = { min: V3; max: V3 }
/** Every piece's box in world space (its size box, turned and placed with its parents). Groups have none. */
export function worldBoxes(doc: SetDoc): Map<string, Aabb> {
  const byId = new Map(doc.objects.map((o) => [o.id, o]))
  const mats = new Map<string, Mat>()
  const world = (p: SetObj, depth = 0): Mat => {
    const m = mats.get(p.id)
    if (m) return m
    const par = p.parent ? byId.get(p.parent) : undefined
    const w = par && depth < 50 ? mul(world(par, depth + 1), local(p)) : local(p)
    mats.set(p.id, w)
    return w
  }
  const out = new Map<string, Aabb>()
  for (const p of doc.objects) {
    if (p.kind === 'group') continue
    const m = world(p), [w, h, d] = p.size
    const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity]
    for (const cx of [-w / 2, w / 2]) for (const cy of [0, h]) for (const cz of [-d / 2, d / 2]) {
      const v = [m[0] * cx + m[4] * cy + m[8] * cz + m[12], m[1] * cx + m[5] * cy + m[9] * cz + m[13], m[2] * cx + m[6] * cy + m[10] * cz + m[14]]
      for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], v[i]); max[i] = Math.max(max[i], v[i]) }
    }
    out.set(p.id, { min, max })
  }
  return out
}

const SOLID_FURNITURE = new Set<Kind>(['table', 'chair', 'bed', 'sofa', 'shelf', 'box', 'stairs', 'spiral_stairs', 'column', 'cylinder'])
const STANDS = new Set<Kind>(['table', 'chair', 'bed', 'sofa', 'shelf', 'stairs', 'spiral_stairs', 'column'])
const NEVER_CLASH = new Set<Kind>(['ground', 'terrain', 'floor', 'group', 'cloud', 'door', 'window'])

/** Plain problems with the pieces in `ids` (added or changed by the model): furniture overlapping furniture or walls,
 *  furniture floating in the air or sunk into the floor. Parts of one group may overlap each other. */
export function checkPieces(doc: SetDoc, ids: Iterable<string>): string[] {
  const boxes = worldBoxes(doc)
  const byId = new Map(doc.objects.map((o) => [o.id, o]))
  const rootOf = (id: string) => { let p = byId.get(id), n = 0; while (p?.parent && n++ < 50) p = byId.get(p.parent); return p?.id ?? id }
  const name = (p: SetObj) => `"${p.name}" (${p.id})`
  const out: string[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    const p = byId.get(id), a = boxes.get(id)
    if (!p || !a || NEVER_CLASH.has(p.kind) || p.hidden) continue
    // overlaps
    if (SOLID_FURNITURE.has(p.kind) || p.kind === 'wall') {
      for (const q of doc.objects) {
        if (q.id === p.id || NEVER_CLASH.has(q.kind) || q.hidden || rootOf(q.id) === rootOf(p.id)) continue
        if (p.kind === 'wall' && q.kind === 'wall') continue // (walls meet at corners)
        if ((p.kind === 'chair' && q.kind === 'table') || (p.kind === 'table' && q.kind === 'chair')) continue // (tucked in)
        if (!(SOLID_FURNITURE.has(q.kind) || q.kind === 'wall' || q.kind === 'sofa')) continue
        const b = boxes.get(q.id)
        if (!b) continue
        const ov = [0, 1, 2].map((i) => Math.min(a.max[i], b.max[i]) - Math.max(a.min[i], b.min[i]))
        if (ov.some((v) => v <= 0.03)) continue
        const vol = ov[0] * ov[1] * ov[2]
        const va = (a.max[0] - a.min[0]) * (a.max[1] - a.min[1]) * (a.max[2] - a.min[2])
        const vb = (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2])
        if (vol < 0.01 || vol < 0.12 * Math.min(va, vb)) continue
        // a wall through furniture: allowed if the furniture stands in one of its openings
        if (q.kind === 'wall' || p.kind === 'wall') {
          const wall = q.kind === 'wall' ? q : p
          if (wall.openings?.length && ov[1] < 2.2 && Math.min(ov[0], ov[2]) < 0.5) continue
        }
        const key = [p.id, q.id].sort().join('|')
        if (seen.has(key)) continue
        seen.add(key)
        out.push(`${name(p)} overlaps ${name(q)} by ${ov[0].toFixed(2)} x ${ov[2].toFixed(2)} m (x by z)`)
      }
    }
    // a stand-in buried in something solid (its own group's body included: riders inside the whale)
    if (p.kind === 'figure') {
      const va = (a.max[0] - a.min[0]) * (a.max[1] - a.min[1]) * (a.max[2] - a.min[2])
      for (const q of doc.objects) {
        if (q.id === p.id || NEVER_CLASH.has(q.kind) || q.kind === 'figure' || q.hidden || q.parent === p.id) continue
        const b = boxes.get(q.id)
        if (!b) continue
        const ov = [0, 1, 2].map((i) => Math.min(a.max[i], b.max[i]) - Math.max(a.min[i], b.min[i]))
        if (ov.some((v) => v <= 0)) continue
        if (ov[0] * ov[1] * ov[2] > 0.5 * va && b.max[1] - a.min[1] > 0.5) {
          out.push(q.parent === p.parent
            ? `${name(p)} is buried inside ${name(q)}: stand it on top, pos y = ${(q.pos[1] + q.size[1]).toFixed(2)} (${q.id}'s pos y + size y; both have the same parent)`
            : `${name(p)} is buried inside ${name(q)}: stand it on top (${q.id}'s top is ${b.max[1].toFixed(2)} m up in world space)`)
          break
        }
      }
    }
    // floating or sunk (furniture standing directly in the set)
    // (pieces inside a group count when the group stands on the ground: a cafe, not a balloon or a whale)
    const root = byId.get(rootOf(p.id))
    const grounded = !p.parent || (root && root.kind === 'group' && Math.abs(root.pos[1]) < 0.3)
    if ((STANDS.has(p.kind) || p.kind === 'wall' || p.kind === 'arch') && grounded) {
      const base = a.min[1]
      if (base < -0.05) out.push(`${name(p)} is sunk ${(-base).toFixed(2)} m into the floor (its pos y should be the height of what it stands on)`)
      else if (base > 0.08) {
        const held = doc.objects.some((q) => {
          const b = boxes.get(q.id)
          return q.id !== p.id && b && Math.abs(b.max[1] - base) < 0.15 &&
            Math.min(a.max[0], b.max[0]) > Math.max(a.min[0], b.min[0]) && Math.min(a.max[2], b.max[2]) > Math.max(a.min[2], b.min[2])
        })
        if (!held) out.push(`${name(p)} floats ${base.toFixed(2)} m above the floor with nothing under it${p.parent ? ' (pos is the BASE of a piece, not its middle: on the floor its pos y is 0)' : ''}`)
      }
    }
    if (out.length >= 25) break
  }
  return out
}

/** Pieces the model placed by their MIDDLE instead of their base (or the other way round): a standing piece that floats
 *  or sinks by about half its own height, where moving it by that much lands its base on something (the floor, a
 *  landing, a table), is snapped onto it. No model round needed. Pieces of groups up in the air are left alone. */
const SETTLES = new Set<Kind>([...STANDS, 'wall', 'box', 'arch', 'cylinder'])
const PLACED = new Set<Kind>([...STANDS, 'wall', 'arch'])
export function settle(doc: SetDoc, ids: Iterable<string>): { doc: SetDoc; settled: string[] } {
  const boxes = worldBoxes(doc)
  const byId = new Map(doc.objects.map((o) => [o.id, o]))
  const rootOf = (id: string) => { let p = byId.get(id), n = 0; while (p?.parent && n++ < 50) p = byId.get(p.parent); return p }
  const want = new Map<string, number>()
  for (const id of ids) {
    const p = byId.get(id), a = boxes.get(id)
    if (!p || !a || !SETTLES.has(p.kind) || Math.abs(p.rot[0]) > 1 || Math.abs(p.rot[2]) > 1) continue
    const root = rootOf(id)
    // (inside a group only whole pieces of furniture and building: a car body resting on its wheels stays put)
    if (p.parent && (!PLACED.has(p.kind) || !(root && root.kind === 'group' && Math.abs(root.pos[1]) < 0.3))) continue
    const half = p.size[1] / 2
    if (half < 0.1) continue
    const mine = withDescendants(doc, [id])
    const tops = doc.objects.flatMap((q) => {
      const b = boxes.get(q.id)
      if (!b || mine.has(q.id) || q.hidden || q.kind === 'cloud' || q.kind === 'figure') return []
      return Math.min(a.max[0], b.max[0]) > Math.max(a.min[0], b.min[0]) && Math.min(a.max[2], b.max[2]) > Math.max(a.min[2], b.min[2]) ? [b.max[1]] : []
    })
    const near = (y: number) => tops.filter((t) => Math.abs(t - y) < 0.15).sort((x, y2) => Math.abs(x - y) - Math.abs(y2 - y))[0]
    if (near(a.min[1]) !== undefined) continue
    for (const cand of [a.min[1] - half, a.min[1] + half, a.min[1] - 2 * half]) { // (placed by its middle, or by its top)
      const t = near(cand)
      if (t !== undefined) { want.set(id, t - a.min[1]); break }
    }
  }
  if (!want.size) return { doc, settled: [] }
  return { doc: { ...doc, objects: doc.objects.map((p) => want.has(p.id) ? { ...p, pos: [p.pos[0], Math.round((p.pos[1] + want.get(p.id)!) * 1000) / 1000, p.pos[2]] as V3 } : p) },
    settled: [...want.keys()] }
}

// --- one request to the model, checked and (once) fixed ----------------------------------------------------------------
export type AskPayload = { prompt: string; set: string; selected: string }
export type AskAnswer = { say?: string; ops?: unknown[]; ms?: number; error?: string; tokens?: { prompt?: number; answer?: number } }
export type Round = { prompt: string; say: string; ms: number; added: number; changed: number; deleted: number; skipped: string[]; problems: string[]; tokens?: AskAnswer['tokens'] }
export type EditResult = { doc: SetDoc; rounds: Round[]; added: string[]; error?: string }

/** Ask for a change; apply it; check the pieces it touched (checkPieces); if there are problems, ask up to `fixes`
 *  more times for just those to be fixed. The set after every round that changed something is kept. */
export async function aiEdit(doc: SetDoc, prompt: string, sel: string[], ask: (p: AskPayload) => Promise<AskAnswer>, fixes = 1): Promise<EditResult> {
  const rounds: Round[] = []
  const focus = sel.length ? withDescendants(doc, sel) : null
  let res = await ask({ prompt, set: compactSet(doc), selected: focus ? compactSet(doc, focus) : '' })
  if (res.error) return { doc, rounds, added: [], error: res.error }
  let r = applyOps(doc, res.ops ?? [])
  if (!r.added.length && !r.changed.length && !r.deleted.length) return { doc, rounds, added: [], error: `the model made no usable change${res.say ? ` (it said: ${res.say})` : ''}` }
  const touched = new Set([...r.added, ...r.changed])
  r.doc = settle(r.doc, touched).doc
  let problems = checkPieces(r.doc, touched)
  rounds.push({ prompt, say: res.say ?? '', ms: res.ms ?? 0, added: r.added.length, changed: r.changed.length, deleted: r.deleted.length, skipped: r.skipped, problems, tokens: res.tokens })
  let cur = r.doc
  const added = [...r.added]
  for (let i = 0; i < fixes && problems.length; i++) {
    const fix = `FIX: your change for the request "${prompt}" left these problems:\n${problems.map((p) => `- ${p}`).join('\n')}\n` +
      'Answer with "set" ops that fix only these problems: move, turn or resize the pieces named (only the ones you added or changed), ' +
      'using the walls\' and furniture\'s positions in the SET to find free space. Delete a piece only if it cannot fit anywhere sensible. Keep everything else.'
    res = await ask({ prompt: fix, set: compactSet(cur), selected: '' })
    if (res.error) break
    r = applyOps(cur, res.ops ?? [])
    if (!r.added.length && !r.changed.length && !r.deleted.length) break
    r.added.forEach((id) => { touched.add(id); added.push(id) })
    r.changed.forEach((id) => touched.add(id))
    cur = settle(r.doc, touched).doc
    problems = checkPieces(cur, [...touched].filter((id) => cur.objects.some((o) => o.id === id)))
    rounds.push({ prompt: fix, say: res.say ?? '', ms: res.ms ?? 0, added: r.added.length, changed: r.changed.length, deleted: r.deleted.length, skipped: r.skipped, problems, tokens: res.tokens })
  }
  return { doc: cur, rounds, added: added.filter((id) => cur.objects.some((o) => o.id === id)) }
}

/** The set as the model reads it: one line per piece, defaults left out, numbers to the centimetre. */
export function compactSet(doc: SetDoc, only?: Set<string>) {
  const r = (n: number) => Math.round(n * 100) / 100
  const boxes = worldBoxes(doc)
  return doc.objects.filter((p) => !only || only.has(p.id)).map((p) => {
    const o: Record<string, unknown> = { id: p.id, name: p.name, kind: p.kind, pos: p.pos.map(r), size: p.size.map(r) }
    if (p.rot.some((x) => x)) o.rot = p.rot.map(r)
    if (p.color !== KINDS[p.kind].color) o.color = p.color
    if (p.parent) o.parent = p.parent
    if (p.hidden) o.hidden = true
    if (p.openings?.length) o.openings = p.openings.map((q) => ({ ...q, at: r(q.at) }))
    for (const k of ['steps', 'turns', 'seed', 'open', 'pose'] as const) if (p[k] !== undefined) o[k] = p[k]
    // where it really is (read only, worked out for the model): world x and z extents and its top
    const b = boxes.get(p.id)
    if (b && !p.parent && p.kind !== 'ground') o.spans = { x: [r(b.min[0]), r(b.max[0])], z: [r(b.min[2]), r(b.max[2])], top: r(b.max[1]) }
    return JSON.stringify(o)
  }).join('\n')
}

// --- new sets -------------------------------------------------------------------------------------------------------
export function newPiece(kind: Kind, at: V3 = [0, 0, 0]): SetObj {
  return cleanObj({ kind, pos: at, id: uid() })!
}

export function emptySet(): SetDoc {
  return { version: 1, sky: '#cfd8e3', objects: [cleanObj({ id: 'ground', name: 'Ground', kind: 'ground', pos: [0, -0.01, 0] })!],
    camera: { pos: [8, 6, 10], target: [0, 1, 0], fov: 50 } }
}

/** A generic one-storey flat, 10 × 8 m: living room and kitchen to the north, bedroom, entry hall and bathroom to the
 *  south (front door on the south wall), furnished, with a stand-in figure for scale. Its ceiling starts hidden. */
export function starterApartment(): SetDoc {
  const H = 2.7, T = 0.15
  const o: Record<string, unknown>[] = []
  const add = (x: Record<string, unknown>) => o.push(x)
  add({ id: 'ground', name: 'Ground', kind: 'ground', pos: [0, -0.12, 0] })
  add({ id: 'floor', name: 'Floor', kind: 'floor', pos: [0, -0.1, 0], size: [10.15, 0.1, 8.15] })
  add({ id: 'ceiling', name: 'Ceiling', kind: 'floor', pos: [0, H, 0], size: [10.15, 0.1, 8.15], color: '#f0ede6', hidden: true })
  // walls along x (rot 0): `at` runs with world x; walls along z (rot 90): local +x is world -z, so at = centreZ - z
  const wx = (id: string, name: string, x0: number, x1: number, z: number, openings: unknown[] = []) =>
    add({ id, name, kind: 'wall', pos: [(x0 + x1) / 2, 0, z], size: [x1 - x0, H, T], openings })
  const wz = (id: string, name: string, z0: number, z1: number, x: number, openings: unknown[] = []) =>
    add({ id, name, kind: 'wall', pos: [x, 0, (z0 + z1) / 2], rot: [0, 90, 0], size: [z1 - z0, H, T], openings })
  wx('wall_n', 'North wall', -5, 5, -4, [{ kind: 'window', at: -2, w: 1.8, h: 1.4, sill: 0.8 }, { kind: 'window', at: 3, w: 1.2, h: 1.1, sill: 1.1 }])
  wx('wall_s', 'South wall (front)', -5, 5, 4, [{ kind: 'window', at: -2.5, w: 1.4, h: 1.2, sill: 0.9 }, { kind: 'door', at: 1.25, w: 1, h: 2.1 },
    { kind: 'window', at: 3.75, w: 0.6, h: 0.6, sill: 1.6 }])
  wz('wall_w', 'West wall', -4, 4, -5, [{ kind: 'window', at: 1.5, w: 1.4, h: 1.4, sill: 0.8 }])
  wz('wall_e', 'East wall', -4, 4, 5, [{ kind: 'window', at: 1.5, w: 1.2, h: 1.1, sill: 1.1 }])
  wx('wall_mid', 'Wall: living room / bedroom and hall', -5, 5, 1, [{ kind: 'door', at: -1, w: 0.9, h: 2.05 }, { kind: 'arch', at: 1.25, w: 1.2, h: 2.2 }])
  wz('wall_lk', 'Wall: living room / kitchen', -4, 1, 1, [{ kind: 'arch', at: 0, w: 2, h: 2.3 }])
  wz('wall_bh', 'Wall: bedroom / hall', 1, 4, 0)
  wz('wall_hb', 'Wall: hall / bathroom', 1, 4, 2.5, [{ kind: 'door', at: 0, w: 0.8, h: 2.05 }])
  // a door's pos is the middle of its closed panel (in its opening); it swings on its left edge by `open` degrees
  add({ id: 'front_door', name: 'Front door', kind: 'door', pos: [1.25, 0, 4], size: [1, 2.1, 0.05], open: -30 })
  add({ id: 'bed_door', name: 'Bedroom door', kind: 'door', pos: [-1, 0, 1], size: [0.9, 2.05, 0.05], open: 70 })
  add({ id: 'bath_door', name: 'Bathroom door', kind: 'door', pos: [2.5, 0, 2.5], rot: [0, 90, 0], size: [0.8, 2.05, 0.05], open: -60 })
  // living room
  add({ id: 'sofa', name: 'Sofa', kind: 'sofa', pos: [-2.2, 0, 0.1], rot: [0, 180, 0] })
  add({ id: 'coffee_table', name: 'Coffee table', kind: 'table', pos: [-2.2, 0, -1.2], size: [1.1, 0.42, 0.6] })
  add({ id: 'tv', name: 'TV cabinet', kind: 'box', pos: [-2.2, 0, -3.65], size: [1.8, 0.5, 0.45], color: '#4a4440' })
  add({ id: 'armchair', name: 'Armchair', kind: 'sofa', pos: [-4.2, 0, -1.5], rot: [0, 90, 0], size: [0.9, 0.85, 0.85], color: '#8c6f5a' })
  add({ id: 'bookcase', name: 'Bookcase', kind: 'shelf', pos: [-0.2, 0, -3.75], size: [1.2, 2, 0.35], steps: 5 })
  // kitchen
  add({ id: 'counter_e', name: 'Kitchen counter', kind: 'box', pos: [4.6, 0, -1.6], size: [0.65, 0.9, 4.6], color: '#d9d4cb' })
  add({ id: 'counter_n', name: 'Kitchen counter (north)', kind: 'box', pos: [2.6, 0, -3.6], size: [3.3, 0.9, 0.65], color: '#d9d4cb' })
  add({ id: 'fridge', name: 'Fridge', kind: 'box', pos: [1.5, 0, -3.6], size: [0.75, 1.85, 0.7], color: '#e9ecef' })
  add({ id: 'kitchen_table', name: 'Kitchen table', kind: 'table', pos: [2.8, 0, -1.2], size: [1.2, 0.75, 0.8] })
  add({ id: 'kchair', name: 'Kitchen chair', kind: 'chair', pos: [2.8, 0, -0.45], rot: [0, 180, 0] })
  add({ id: 'kchair2', name: 'Kitchen chair 2', kind: 'chair', pos: [2.8, 0, -1.95] })
  // bedroom
  add({ id: 'bed', name: 'Bed', kind: 'bed', pos: [-3.9, 0, 2.7], rot: [0, 90, 0] })
  add({ id: 'wardrobe', name: 'Wardrobe', kind: 'box', pos: [-1.1, 0, 3.6], size: [1.4, 2.1, 0.6], color: '#8b6a4a' })
  // bathroom
  add({ id: 'bathtub', name: 'Bathtub', kind: 'box', pos: [4.6, 0, 2.5], size: [0.75, 0.55, 1.7], color: '#f4f4f4' })
  add({ id: 'basin', name: 'Wash basin', kind: 'box', pos: [3.2, 0, 3.7], size: [0.6, 0.85, 0.45], color: '#f4f4f4' })
  // scale
  add({ id: 'figure', name: 'Stand-in (1.75 m)', kind: 'figure', pos: [-0.8, 0, -1.6], rot: [0, 210, 0] })
  return cleanSet({ version: 1, sky: '#cfd8e3', objects: o, camera: { pos: [7, 11, 12], target: [0, 0, 0], fov: 45 } })
}
