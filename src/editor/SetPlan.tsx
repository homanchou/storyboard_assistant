/**
 * Set plans: a floor plan the artist draws from above (rooms, hallways, courtyards, doors, arches, windows, in metres),
 * kept as a project asset (assets/<id>/plan.json beside a picture of it). "Generate 3D set" builds walls, floors and
 * ceilings from it, gridded so the vanishing points read; the 3D view (Model3D's ModelStage) then flies a camera
 * through it with the Maya mouse or WASD / the arrow keys.
 *
 * A room is a closed outline. Its walls stand on its own edges, on the inside, so two rooms drawn edge to edge share a
 * wall. An opening is a point on a wall: every wall through that point gets the gap, both sides of a shared wall too.
 */
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { AppWindow, Box, DoorOpen, House, Maximize, MousePointer2, Package, PersonStanding, Redo2, Square, Undo2, X } from 'lucide-react'
import { PropsLayer, PropsPanel, addPropsToSet, cleanProps, drawPropsPicture, isPropSel, propToolDown, removeSelected, type Figure, type Prop, type PropCtx } from './SetProps'
import type { Asset } from './api'

// --- the plan ----------------------------------------------------------------------------------------------------------
export type Pt = [number, number] // metres: x to the right (east), y down the plan (south; z in 3D)
export type WallStyle = 'grid' | 'brick' | 'shoji' | 'plain' | 'photo'
export const WALL_STYLES: Record<WallStyle, string> = {
  grid: '1 m grid', brick: 'Brick', shoji: 'Japanese paper (shoji)', plain: 'Plain', photo: 'From the picture (grey)',
}
export type WindowStyle = 'glass' | 'open'
export type Room = { id: string; name: string; pts: Pt[]; floor: number; height: number; ceiling: boolean
  walls?: WallStyle // else the plan's
}
// (a doorway and an arch are the same thing in the set: a gap in the wall, floor to its top)
export type OpeningKind = 'arch' | 'window'
export type Opening = { id: string; kind: OpeningKind; at: Pt; width: number; height: number; sill: number
  style?: WindowStyle // windows: framed glass (the default) or an empty opening
}
export type Plan = { version: 1; wall: number; rooms: Room[]; openings: Opening[]
  walls: WallStyle // every room's walls, unless a room says otherwise
  units: Units // how lengths show and snap (stored in metres either way)
  photo?: { image: string; metres: number } // a grey wall tile from the picture a plan was predicted from, and its width
  // where the 3D view starts: a spot, facing (degrees clockwise from north), tilted (degrees up) at a height (above its floor)
  start?: { x: number; y: number; angle: number; pitch?: number; height?: number }
  projection?: Projection // the picture a plan was predicted from, shone back onto the set from where it was taken
  source?: string // that picture (a small JPEG data URL), shown beside the plan and the 3D view to compare
  props?: Prop[] // grey boxes: tables, benches, crates (SetProps.tsx)
  figures?: Figure[] // posed stand-ins for characters (SetProps.tsx)
}

/** A picture projected onto the set like a slide projector: from (x, y) at `height` above that floor, along the camera's
 *  axes in the 3D view's world (x east, y up, z south; the camera looks along -back), `hfov` degrees wide. */
export type Projection = { image: string; x: number; y: number; height: number; hfov: number; aspect: number
  right: number[]; up: number[]; back: number[]; strength: number }

export type Units = 'ft' | 'm'
/** Feet (the default) or metres: the size of one unit, the snap step, the grid's lines (minor, and every 5th major). */
export const UNITS: Record<Units, { size: number; step: number; label: string }> = {
  ft: { size: 0.3048, step: 0.1524, label: 'ft' }, // half a foot
  m: { size: 1, step: 0.1, label: 'm' },
}
/** A length for the artist: 12′ 6″, or 3.8 m. */
export function fmtLen(m: number, units: Units) {
  if (units === 'm') return `${Math.round(m * 100) / 100} m`
  const inches = Math.round(m / 0.0254)
  const ft = Math.floor(inches / 12), inch = inches - ft * 12
  return inch ? `${ft}′ ${inch}″` : `${ft}′`
}

export const OPENING: Record<OpeningKind, { label: string; width: number; height: number; sill: number }> = {
  arch: { label: 'Doorway / arch', width: 1.0, height: 2.2, sill: 0 },
  window: { label: 'Window', width: 1.2, height: 1.2, sill: 0.9 },
}
const uid = () => Math.random().toString(36).slice(2, 9)
const rect = (x: number, y: number, w: number, h: number): Pt[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
export const newRoom = (name: string, pts: Pt[], ceiling = true): Room => ({ id: uid(), name, pts, floor: 0, height: 2.7, ceiling })
export const newOpening = (kind: OpeningKind, at: Pt): Opening => ({ id: uid(), kind, at, width: OPENING[kind].width, height: OPENING[kind].height, sill: OPENING[kind].sill })

/** A starting plan: a room, a hallway beside it and a doorway between them, to change. */
export function newPlan(): Plan {
  return {
    version: 1, wall: 0.15, walls: 'grid', units: 'ft',
    rooms: [newRoom('Room', rect(0, 0, 5, 4)), newRoom('Hallway', rect(5, 0, 1.6, 6))],
    openings: [newOpening('arch', [5, 2]), newOpening('window', [2.5, 0])],
  }
}

/** What the AI service's /ai/setplan answers: rooms as rectangles, openings as points on their walls. */
export type PredictedPlan = {
  summary: string; walls: WallStyle; windows: WindowStyle
  rooms: { name: string; x: number; y: number; w: number; d: number; height: number; open: boolean }[]
  openings: { kind: OpeningKind; at: Pt; width: number; height: number; sill: number }[]
  start: { x: number; y: number; angle: number; pitch?: number; height?: number }; photo: { image: string; metres: number } | null
  projection?: Projection | null
}
export function fromPrediction(p: PredictedPlan): Plan {
  return cleanPlan({
    version: 1, wall: 0.15, walls: p.walls, units: 'ft', photo: p.photo ?? undefined, start: p.start, projection: p.projection ?? undefined,
    rooms: p.rooms.map((r) => ({ ...newRoom(r.name, rect(r.x, r.y, r.w, r.d), !r.open), height: r.height })),
    openings: p.openings.map((o) => ({ ...newOpening(o.kind, o.at), width: o.width, height: o.height, sill: o.sill,
      ...(o.kind === 'window' ? { style: p.windows } : {}) })),
  })
}

function cleanProjection(q: Projection, num: (v: unknown, d: number) => number): Projection {
  const vec = (v: unknown, d: number[]) => (Array.isArray(v) && v.length === 3 ? v.map((c, i) => num(c, d[i])) : d)
  return { image: q.image, x: num(q.x, 0), y: num(q.y, 0), height: num(q.height, 1.6), hfov: num(q.hfov, 60), aspect: num(q.aspect, 1.5),
    right: vec(q.right, [1, 0, 0]), up: vec(q.up, [0, 1, 0]), back: vec(q.back, [0, 0, 1]), strength: Math.max(0, Math.min(1, num(q.strength, 0.75))) }
}

/** A plan file as read: anything missing gets its default. */
export function cleanPlan(x: unknown): Plan {
  const p = (x ?? {}) as Partial<Plan>
  const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d)
  const style = (v: unknown): WallStyle | undefined => (typeof v === 'string' && v in WALL_STYLES ? (v as WallStyle) : undefined)
  const photo = p.photo && typeof p.photo.image === 'string' ? { image: p.photo.image, metres: num(p.photo.metres, 2) } : undefined
  return {
    version: 1, wall: num(p.wall, 0.15), walls: style(p.walls) ?? 'grid', units: p.units === 'm' ? 'm' : 'ft', ...(photo ? { photo } : {}),
    ...(p.start ? { start: { x: num(p.start.x, 0), y: num(p.start.y, 0), angle: num(p.start.angle, 0),
      ...(p.start.pitch !== undefined ? { pitch: num(p.start.pitch, 0) } : {}), ...(p.start.height !== undefined ? { height: num(p.start.height, 1.6) } : {}) } } : {}),
    ...(p.projection && typeof p.projection.image === 'string' ? { projection: cleanProjection(p.projection, num) } : {}),
    ...(typeof p.source === 'string' && p.source.startsWith('data:image/') ? { source: p.source } : {}),
    ...cleanProps(p),
    rooms: (p.rooms ?? []).filter((r) => Array.isArray(r?.pts) && r.pts.length >= 3).map((r, i) => ({
      id: String(r.id || uid()), name: String(r.name ?? `Room ${i + 1}`), pts: r.pts.map(([a, b]) => [num(a, 0), num(b, 0)] as Pt),
      floor: num(r.floor, 0), height: num(r.height, 2.7), ceiling: r.ceiling !== false, ...(style(r.walls) ? { walls: style(r.walls) } : {}),
    })),
    openings: (p.openings ?? []).map((o) => (o && (o.kind as string) === 'door' ? { ...o, kind: 'arch' as const } : o)) // (doors were arches)
      .filter((o) => o && OPENING[o.kind]).map((o) => ({
        id: String(o.id || uid()), kind: o.kind, at: [num(o.at?.[0], 0), num(o.at?.[1], 0)] as Pt,
        width: num(o.width, OPENING[o.kind].width), height: num(o.height, OPENING[o.kind].height), sill: o.kind === 'window' ? num(o.sill, OPENING[o.kind].sill) : 0,
        ...(o.kind === 'window' ? { style: o.style === 'open' ? 'open' as const : 'glass' as const } : {}),
      })),
  }
}

// --- geometry ----------------------------------------------------------------------------------------------------------
const area = (pts: Pt[]) => pts.reduce((s, [x, y], i) => { const [u, v] = pts[(i + 1) % pts.length]; return s + x * v - u * y }, 0) / 2
export function centroid(pts: Pt[]): Pt {
  const a = area(pts)
  if (Math.abs(a) < 1e-9) return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length]
  let cx = 0, cy = 0
  pts.forEach(([x, y], i) => { const [u, v] = pts[(i + 1) % pts.length]; const k = x * v - u * y; cx += (x + u) * k; cy += (y + v) * k })
  return [cx / (6 * a), cy / (6 * a)]
}
const bounds = (pts: Pt[]) => pts.reduce((b, [x, y]) => ({ x0: Math.min(b.x0, x), y0: Math.min(b.y0, y), x1: Math.max(b.x1, x), y1: Math.max(b.y1, y) }),
  { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity })
const planBounds = (plan: Plan) => {
  const all = plan.rooms.flatMap((r) => r.pts)
  return all.length ? bounds(all) : { x0: 0, y0: 0, x1: 6, y1: 4 }
}
function inside(p: Pt, pts: Pt[]) {
  let c = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j]
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}
type WallHit = { room: Room; i: number; t: number; d: number; point: Pt; angle: number }
/** The wall (room edge) nearest p, within `max` metres. */
function nearestWall(plan: Plan, p: Pt, max: number, only?: string): WallHit | null {
  let best: WallHit | null = null
  for (const room of plan.rooms) {
    if (only && room.id !== only) continue
    room.pts.forEach((a, i) => {
      const b = room.pts[(i + 1) % room.pts.length]
      const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy
      if (L2 < 1e-9) return
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2))
      const point: Pt = [a[0] + dx * t, a[1] + dy * t]
      const d = Math.hypot(p[0] - point[0], p[1] - point[1])
      if (d <= max && (!best || d < best.d)) best = { room, i, t, d, point, angle: Math.atan2(dy, dx) }
    })
  }
  return best
}

// --- the 3D set --------------------------------------------------------------------------------------------------------
// Every texture is a tile one metre square (UVs are in metres), so the set's scale reads in any picture of it.
function tile(draw: (x: CanvasRenderingContext2D, S: number) => void) {
  const c = document.createElement('canvas')
  c.width = c.height = 256
  draw(c.getContext('2d')!, 256)
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}
/** A line along two edges, so repeated it draws a 1 m grid (and faint half metres). */
const gridTile = (base: string, line: string) => tile((x, S) => {
  x.fillStyle = base
  x.fillRect(0, 0, S, S)
  x.fillStyle = line
  x.fillRect(0, 0, S, 5)
  x.fillRect(0, 0, 5, S)
  x.globalAlpha = 0.35
  x.fillRect(0, S / 2 - 1, S, 2)
  x.fillRect(S / 2 - 1, 0, 2, S)
})
/** Stretcher bond: 16 courses a metre, four bricks each, every other course half a brick along; greys only. */
const brickTile = () => tile((x, S) => {
  x.fillStyle = '#d2cfc9' // mortar
  x.fillRect(0, 0, S, S)
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const h = S / 16, w = S / 4, m = 2
  for (let r = 0; r < 16; r++) for (let i = -1; i < 4; i++) {
    const g = 128 + Math.round(rnd() * 34)
    x.fillStyle = `rgb(${g},${g - 3},${g - 6})`
    x.fillRect(i * w + (r % 2 ? w / 2 : 0) + m / 2, r * h + m / 2, w - m, h - m)
  }
})
/** Shoji: pale paper in a wooden lattice (kumiko), a stout frame every metre. */
const shojiTile = () => tile((x, S) => {
  x.fillStyle = '#f1eee5'
  x.fillRect(0, 0, S, S)
  x.fillStyle = '#5b5248'
  for (let i = 1; i < 3; i++) x.fillRect((i * S) / 3 - 1.5, 0, 3, S)
  for (let j = 1; j < 4; j++) x.fillRect(0, (j * S) / 4 - 1.5, S, 3)
  x.fillRect(0, 0, S, 5) // the frame (half of it here, half on the next tile)
  x.fillRect(0, S - 5, S, 5)
  x.fillRect(0, 0, 5, S)
  x.fillRect(S - 5, 0, 5, S)
})

type Surface = 'wall' | 'floor' | 'ceiling'
const BASE: Record<Surface, [string, string]> = { wall: ['#d8d5cf', '#8f8b84'], floor: ['#b9b4aa', '#6f6b64'], ceiling: ['#e6e4df', '#a3a09a'] }
const matCache = new Map<string, THREE.Material>()
const cached = (key: string, make: () => THREE.Material) => { let m = matCache.get(key); if (!m) matCache.set(key, (m = make())); return m }
const surface = (map: THREE.Texture | null, color: string, side: THREE.Side = THREE.DoubleSide) =>
  new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, side, ...(map ? { map } : { color }) })
/** A surface's look (`grid` on) and its plain grey (`plain`). Ceilings face down only: seen from inside looking up,
 *  never from above, so a bird's-eye view looks into the rooms. */
function surfaceMats(s: Surface, style: WallStyle, photo: THREE.Texture | null) {
  const side = s === 'ceiling' ? THREE.FrontSide : THREE.DoubleSide
  const plain = cached(`${s}:plain`, () => surface(null, BASE[s][0], side))
  if (s !== 'wall' || style === 'grid') return { look: cached(`${s}:grid`, () => surface(gridTile(...BASE[s]), '', side)), plain }
  if (style === 'brick') return { look: cached('wall:brick', () => surface(brickTile(), '')), plain }
  if (style === 'shoji') return { look: cached('wall:shoji', () => surface(shojiTile(), '')), plain }
  if (style === 'photo' && photo) return { look: surface(photo, ''), plain }
  return { look: plain, plain }
}
const frameMat = () => cached('frame', () => new THREE.MeshStandardMaterial({ color: 0x5a554e, roughness: 0.8, metalness: 0 }))
const glassMat = () => cached('glass', () => new THREE.MeshStandardMaterial({ color: 0xc6dbe8, roughness: 0.05, metalness: 0,
  transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }))

/** A block on edge a→b of a room: s0 to s1 metres along it, y0 to y1 up, z0 to z0 + thick into the room. UVs in metres. */
function block(a: Pt, u: Pt, n: Pt, s0: number, s1: number, y0: number, y1: number, thick: number, z0 = 0) {
  const g = new THREE.BoxGeometry(s1 - s0, y1 - y0, thick)
  const pos = g.attributes.position, uv = g.attributes.uv
  for (let v = 0; v < pos.count; v++) {
    const lx = pos.getX(v) + (s0 + s1) / 2, ly = pos.getY(v) + (y0 + y1) / 2, lz = pos.getZ(v) + thick / 2 + z0
    pos.setXYZ(v, a[0] + u[0] * lx + n[0] * lz, ly, a[1] + u[1] * lx + n[1] * lz)
    const face = Math.floor(v / 4) // BoxGeometry: ±x, ±y, ±z faces, four corners each
    if (face < 2) uv.setXY(v, lz, ly)
    else if (face < 4) uv.setXY(v, lx, lz)
    else uv.setXY(v, lx, ly)
  }
  g.computeVertexNormals()
  return g.toNonIndexed()
}
/** The way into a room from edge i of its outline (a unit vector). */
function inward(room: Room, i: number): { a: Pt; u: Pt; n: Pt; len: number } {
  const a = room.pts[i], b = room.pts[(i + 1) % room.pts.length]
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
  const u: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len]
  return { a, u, n: area(room.pts) > 0 ? [-u[1], u[0]] : [u[1], -u[0]], len }
}

const loadPicture = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const i = new Image()
  i.onload = () => resolve(i)
  i.onerror = () => reject(new Error('the wall picture would not load'))
  i.src = src
})

/** The set as meshes, in metres (y up, the plan's y as z), standing on y = 0. Each mesh keeps its look in
 *  userData.clay and a plain grey in userData.plain (the 3D view's texture switch). */
export async function buildSet(plan: Plan): Promise<{ root: THREE.Group; triangles: number }> {
  let photo: THREE.Texture | null = null
  if (plan.photo) {
    try {
      photo = new THREE.Texture(await loadPicture(plan.photo.image))
      photo.wrapS = photo.wrapT = THREE.MirroredRepeatWrapping // (seamless without making the tile tile)
      photo.repeat.set(1 / plan.photo.metres, 1 / plan.photo.metres)
      photo.colorSpace = THREE.SRGBColorSpace
      photo.anisotropy = 8
      photo.needsUpdate = true
    } catch { photo = null }
  }
  const groups = new Map<THREE.Material, { plain: THREE.Material; geos: THREE.BufferGeometry[] }>()
  const add = (m: { look: THREE.Material; plain: THREE.Material }, g: THREE.BufferGeometry) => {
    let e = groups.get(m.look)
    if (!e) groups.set(m.look, (e = { plain: m.plain, geos: [] }))
    e.geos.push(g)
  }
  const T = Math.max(0.02, plan.wall)
  for (const room of plan.rooms) {
    const pts = room.pts
    if (pts.length < 3) continue
    const style = room.walls ?? plan.walls
    const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)))
    const floor = new THREE.ShapeGeometry(shape)
    floor.rotateX(Math.PI / 2) // (x, y) → (x, 0, y); seen from above it is the back face, lit as facing up
    floor.translate(0, room.floor, 0)
    add(surfaceMats('floor', style, photo), floor.toNonIndexed())
    if (room.ceiling) {
      const ceil = new THREE.ShapeGeometry(shape)
      ceil.rotateX(Math.PI / 2) // (x, y) → (x, 0, y), facing down
      ceil.translate(0, room.floor + room.height, 0)
      add(surfaceMats('ceiling', style, photo), ceil.toNonIndexed())
    }
    const walls = surfaceMats('wall', style === 'photo' && !photo ? 'grid' : style, photo)
    pts.forEach((_, i) => {
      const { a, u, n, len } = inward(room, i)
      if (len < 1e-3) return
      const H = room.height
      const gaps = plan.openings.map((o) => {
        const vx = o.at[0] - a[0], vy = o.at[1] - a[1]
        const t = vx * u[0] + vy * u[1], d = vx * n[0] + vy * n[1]
        if (t < -0.01 || t > len + 0.01 || Math.abs(d) > T + 0.06) return null
        return { s0: Math.max(0, t - o.width / 2), s1: Math.min(len, t + o.width / 2), sill: Math.min(H, Math.max(0, o.sill)), top: Math.min(H, o.sill + o.height) }
      }).filter((g): g is NonNullable<typeof g> => !!g && g.s1 > g.s0).sort((p, q) => p.s0 - q.s0)
      let at = 0
      const wall = (s0: number, s1: number, y0: number, y1: number) => {
        if (s1 - s0 > 1e-3 && y1 - y0 > 1e-3) add(walls, block(a, u, n, s0, s1, room.floor + y0, room.floor + y1, T))
      }
      for (const g of gaps) {
        wall(at, g.s0, 0, H)
        wall(g.s0, g.s1, 0, g.sill) // below a window
        wall(g.s0, g.s1, g.top, H) // above the opening
        at = Math.max(at, g.s1)
      }
      wall(at, len, 0, H)
    })
  }
  // glazed windows: a frame with a cross bar, and a pane, once per window (in the wall it was put in)
  const frame = { look: frameMat(), plain: frameMat() }, glass = { look: glassMat(), plain: glassMat() }
  for (const o of plan.openings) {
    if (o.kind !== 'window' || o.style === 'open') continue
    const hit = nearestWall(plan, o.at, T + 0.1)
    if (!hit) continue
    const { u, n } = inward(hit.room, hit.i)
    const y0 = hit.room.floor + o.sill, y1 = hit.room.floor + Math.min(hit.room.height, o.sill + o.height)
    const a: Pt = [hit.point[0] - (u[0] * o.width) / 2, hit.point[1] - (u[1] * o.width) / 2], w = o.width, f = 0.05
    if (y1 - y0 < 2 * f || w < 2 * f) continue
    for (const [s0, s1, b0, b1] of [[0, f, y0, y1], [w - f, w, y0, y1], [f, w - f, y0, y0 + f], [f, w - f, y1 - f, y1],
      [w / 2 - f / 3, w / 2 + f / 3, y0 + f, y1 - f], [f, w - f, (y0 + y1) / 2 - f / 3, (y0 + y1) / 2 + f / 3]] as const) {
      add(frame, block(a, u, n, s0, s1, b0, b1, T * 0.7, T * 0.15))
    }
    add(glass, block(a, u, n, f, w - f, y0 + f, y1 - f, 0.006, T / 2))
  }
  const root = new THREE.Group()
  let triangles = 0
  for (const [look, { plain, geos }] of groups) {
    const geo = mergeGeometries(geos)
    for (const g of geos) g.dispose()
    if (!geo) continue
    triangles += geo.attributes.position.count / 3
    const mesh = new THREE.Mesh(geo, look)
    mesh.userData.clay = look // (the 3D view shows "clay": here, the set's own look)
    mesh.userData.plain = plain
    if ((look as THREE.MeshStandardMaterial).transparent) mesh.renderOrder = 1
    root.add(mesh)
  }
  await projectPhoto(root, plan) // (before the props: they would cast holes in it)
  addPropsToSet(root, plan) // props and stand-ins (SetProps.tsx)
  return { root, triangles: Math.round(triangles) }
}

// --- the picture, projected --------------------------------------------------------------------------------------------
// The picture a plan was predicted from, shone back onto the set's surfaces from where it was taken, mixed over their
// look: a guide to what the room should be. Only what the camera saw directly gets it: a depth map rendered from the
// projector (distance from it, per pixel) keeps it off the backs of walls and the rooms behind them.
let depthRenderer: THREE.WebGLRenderer | null = null
const DEPTH_VERT = `varying vec3 vW;
void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`
const DEPTH_FRAG = `uniform vec3 uP; uniform float uFar; varying vec3 vW;
void main() { gl_FragColor = vec4(distance(vW, uP) / uFar, 0.0, 0.0, 1.0); }`
const PROJ_FRAG = `#include <map_fragment>
{
  vec4 pc = uProjMatrix * vec4(vProjW, 1.0);
  if (pc.w > 0.0) {
    vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
    if (puv.x >= 0.0 && puv.x <= 1.0 && puv.y >= 0.0 && puv.y <= 1.0) {
      float d = distance(vProjW, uProjPos);
      if (d <= texture2D(uProjDepth, puv).r * uProjFar + 0.04 + 0.02 * d) {
        vec2 e = min(puv, 1.0 - puv);
        diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(uProjTex, puv).rgb, uProjStrength * smoothstep(0.0, 0.015, min(e.x, e.y)));
      }
    }
  }
}`
async function projectPhoto(root: THREE.Group, plan: Plan) {
  const pr = plan.projection
  if (!pr || pr.strength <= 0) return
  let img: HTMLImageElement
  try { img = await loadPicture(pr.image) } catch { return }
  const tex = new THREE.Texture(img)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true
  // the projector: the picture's camera
  const far = 80, aspect = pr.aspect || img.width / img.height
  const room = plan.rooms.find((r) => inside([pr.x, pr.y], r.pts))
  const vfov = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(pr.hfov) / 2) / aspect)
  const cam = new THREE.PerspectiveCamera(THREE.MathUtils.radToDeg(vfov), aspect, 0.05, far)
  cam.position.set(pr.x, (room?.floor ?? 0) + pr.height, pr.y)
  const v = (a: number[]) => new THREE.Vector3(a[0], a[1], a[2]).normalize()
  cam.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(v(pr.right), v(pr.up), v(pr.back)))
  cam.updateMatrixWorld(true)
  cam.updateProjectionMatrix()
  // what it sees: distance per pixel
  const W = 512, H = Math.max(16, Math.round(W / aspect))
  depthRenderer ??= new THREE.WebGLRenderer({ antialias: false })
  const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: true })
  const scene = new THREE.Scene()
  scene.overrideMaterial = new THREE.ShaderMaterial({ vertexShader: DEPTH_VERT, fragmentShader: DEPTH_FRAG, side: THREE.DoubleSide,
    uniforms: { uP: { value: cam.position.clone() }, uFar: { value: far } } })
  const solid = root.children.filter((m) => m instanceof THREE.Mesh && !(m.material as THREE.Material).transparent)
  const glazed = root.children.filter((m) => !solid.includes(m))
  for (const m of glazed) m.visible = false
  scene.add(root)
  depthRenderer.setRenderTarget(rt)
  depthRenderer.setClearColor(0xffffff, 1)
  depthRenderer.clear()
  depthRenderer.render(scene, cam)
  const px = new Float32Array(W * H * 4)
  depthRenderer.readRenderTargetPixels(rt, 0, 0, W, H, px)
  depthRenderer.setRenderTarget(null)
  scene.remove(root)
  for (const m of glazed) m.visible = true
  rt.dispose()
  ;(scene.overrideMaterial as THREE.Material).dispose()
  const depth = new THREE.DataTexture(px, W, H, THREE.RGBAFormat, THREE.FloatType)
  depth.minFilter = depth.magFilter = THREE.NearestFilter
  depth.needsUpdate = true
  const uniforms = {
    uProjTex: { value: tex }, uProjDepth: { value: depth }, uProjFar: { value: far }, uProjStrength: { value: pr.strength },
    uProjPos: { value: cam.position.clone() }, uProjMatrix: { value: new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse) },
  }
  for (const mesh of solid as THREE.Mesh[]) {
    const look = mesh.userData.clay as THREE.Material
    if (!(look instanceof THREE.MeshStandardMaterial) || look === frameMat()) continue
    const m = look.clone()
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uniforms)
      sh.vertexShader = 'varying vec3 vProjW;\n' + sh.vertexShader.replace('#include <project_vertex>',
        '#include <project_vertex>\n  vProjW = (modelMatrix * vec4(transformed, 1.0)).xyz;')
      sh.fragmentShader = 'uniform sampler2D uProjTex;\nuniform sampler2D uProjDepth;\nuniform mat4 uProjMatrix;\nuniform vec3 uProjPos;\n' +
        'uniform float uProjFar;\nuniform float uProjStrength;\nvarying vec3 vProjW;\n' + sh.fragmentShader.replace('#include <map_fragment>', PROJ_FRAG)
    }
    m.customProgramCacheKey = () => 'proj'
    mesh.material = m
    mesh.userData.clay = m
  }
}

/** Where the 3D view starts: the plan's start spot (at its height and tilt: where a picture was taken from), else in
 *  the first room at eye height, looking across it. */
export function setStart(plan: Plan) {
  if (plan.start) {
    const p: Pt = [plan.start.x, plan.start.y]
    const room = plan.rooms.find((r) => inside(p, r.pts))
    // the camera on the spot, its pivot a metre ahead (the rig's pitch is positive looking down)
    const yaw = -THREE.MathUtils.degToRad(plan.start.angle), pitch = -THREE.MathUtils.degToRad(plan.start.pitch ?? 0), dist = 1
    const eye = (room?.floor ?? 0) + (plan.start.height ?? 1.6)
    const look = new THREE.Vector3(-Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch), -Math.cos(pitch) * Math.cos(yaw))
    return { target: new THREE.Vector3(p[0], eye, p[1]).addScaledVector(look, dist), dist, yaw, pitch }
  }
  const room = plan.rooms[0]
  if (!room) return { target: new THREE.Vector3(0, 1.6, 0), dist: 3, yaw: 0, pitch: 0 }
  const [cx, cy] = centroid(room.pts), b = bounds(room.pts)
  return { target: new THREE.Vector3(cx, room.floor + 1.6, cy), dist: Math.max(0.6, 0.4 * (b.y1 - b.y0)), yaw: 0, pitch: 0 }
}

// --- the picture (the asset's tile, and what dragging it into a frame adds) ---------------------------------------------
export function planPicture(plan: Plan, W = 1024, H = 768) {
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const x = c.getContext('2d')!
  x.fillStyle = '#eceae6'
  x.fillRect(0, 0, W, H)
  const b = planBounds(plan)
  const k = Math.min((W - 80) / Math.max(1, b.x1 - b.x0), (H - 80) / Math.max(1, b.y1 - b.y0))
  const ox = (W - (b.x1 - b.x0) * k) / 2 - b.x0 * k, oy = (H - (b.y1 - b.y0) * k) / 2 - b.y0 * k
  const P = ([px, py]: Pt): [number, number] => [ox + px * k, oy + py * k]
  x.strokeStyle = '#dcd9d3'
  x.lineWidth = 1
  for (let gx = Math.floor(b.x0 - 2); gx <= b.x1 + 2; gx++) { x.beginPath(); x.moveTo(ox + gx * k, 0); x.lineTo(ox + gx * k, H); x.stroke() }
  for (let gy = Math.floor(b.y0 - 2); gy <= b.y1 + 2; gy++) { x.beginPath(); x.moveTo(0, oy + gy * k); x.lineTo(W, oy + gy * k); x.stroke() }
  const path = (pts: Pt[]) => { x.beginPath(); pts.forEach((p, i) => (i ? x.lineTo(...P(p)) : x.moveTo(...P(p)))); x.closePath() }
  for (const r of plan.rooms) { path(r.pts); x.fillStyle = r.ceiling ? '#ffffff' : '#dde7d2'; x.fill() }
  x.strokeStyle = '#2b2b2b'
  x.lineWidth = Math.max(2, plan.wall * k)
  x.lineJoin = 'miter'
  for (const r of plan.rooms) { path(r.pts); x.stroke() }
  for (const o of plan.openings) {
    const w = nearestWall(plan, o.at, plan.wall + 0.1)
    if (!w) continue
    const [px, py] = P(o.at)
    x.save()
    x.translate(px, py)
    x.rotate(w.angle)
    x.fillStyle = o.kind === 'window' ? '#bcd3e6' : '#ffffff'
    x.fillRect((-o.width / 2) * k, -plan.wall * k, o.width * k, plan.wall * 2 * k)
    if (o.kind === 'window' && o.style !== 'open') { x.strokeStyle = '#2b2b2b'; x.lineWidth = 1.5; x.beginPath(); x.moveTo((-o.width / 2) * k, 0); x.lineTo((o.width / 2) * k, 0); x.stroke() }
    x.restore()
  }
  drawPropsPicture(x, plan, P, k)
  x.fillStyle = '#444'
  x.textAlign = 'center'
  x.textBaseline = 'middle'
  x.font = `600 ${Math.round(Math.max(12, Math.min(26, k * 0.38)))}px system-ui, sans-serif`
  for (const r of plan.rooms) { const [px, py] = P(centroid(r.pts)); x.fillText(r.name, px, py) }
  return c
}

// --- editing state (kept by the editor; the plan view and its panel share it) ------------------------------------------
export type PlanTool = 'select' | 'room' | 'shape' | OpeningKind | 'prop' | 'figure'
export type PlanSel = { kind: 'room'; id: string } | { kind: 'corner'; id: string; i: number } | { kind: 'opening'; id: string }
  | { kind: 'prop'; id: string } | { kind: 'figure'; id: string } | null
export type PlanState = { asset: Asset; plan: Plan; sel: PlanSel; tool: PlanTool; past: Plan[]; future: Plan[] }
type SetPlanState = React.Dispatch<React.SetStateAction<PlanState | null>>

/** Change the plan; `record` keeps the plan before it for undo (a drag records once, when it starts). */
const edit = (set: SetPlanState, fn: (p: Plan) => Plan, record = true) =>
  set((s) => s && { ...s, plan: fn(s.plan), past: record ? [...s.past.slice(-80), s.plan] : s.past, future: record ? [] : s.future })
const checkpoint = (set: SetPlanState) => set((s) => s && { ...s, past: [...s.past.slice(-80), s.plan], future: [] })
export const planUndo = (set: SetPlanState) =>
  set((s) => (s && s.past.length ? { ...s, plan: s.past[s.past.length - 1], past: s.past.slice(0, -1), future: [s.plan, ...s.future], sel: null } : s))
export const planRedo = (set: SetPlanState) =>
  set((s) => (s && s.future.length ? { ...s, plan: s.future[0], future: s.future.slice(1), past: [...s.past, s.plan], sel: null } : s))
const mapRoom = (p: Plan, id: string, fn: (r: Room) => Room): Plan => ({ ...p, rooms: p.rooms.map((r) => (r.id === id ? fn(r) : r)) })
const mapOpening = (p: Plan, id: string, fn: (o: Opening) => Opening): Plan => ({ ...p, openings: p.openings.map((o) => (o.id === id ? fn(o) : o)) })

function deleteSelected(set: SetPlanState) {
  set((s) => {
    if (!s?.sel) return s
    const sel = s.sel
    let plan = s.plan
    if (sel.kind === 'room') plan = { ...plan, rooms: plan.rooms.filter((r) => r.id !== sel.id) }
    else if (sel.kind === 'opening') plan = { ...plan, openings: plan.openings.filter((o) => o.id !== sel.id) }
    else if (sel.kind === 'prop' || sel.kind === 'figure') plan = removeSelected(plan, sel) ?? plan
    else {
      const r = plan.rooms.find((x) => x.id === sel.id)
      if (!r || r.pts.length <= 3) return s
      plan = mapRoom(plan, sel.id, (x) => ({ ...x, pts: x.pts.filter((_, i) => i !== sel.i) }))
    }
    return { ...s, plan, sel: null, past: [...s.past.slice(-80), s.plan], future: [] }
  })
}

// --- the plan view (the main area) -------------------------------------------------------------------------------------
type View = { cx: number; cy: number; k: number } // the plan point at the middle, pixels per metre
type Drag =
  | { mode: 'pan'; x: number; y: number; view: View }
  | { mode: 'corner'; id: string; i: number; attached: { id: string; edge: number; t: number }[] }
  | { mode: 'room'; id: string; from: Pt; pts: Pt[]; attached: { id: string; at: Pt }[] }
  | { mode: 'opening'; id: string }
  | { mode: 'new'; from: Pt; id: string }

const snap = (v: number, step = 0.1) => Math.round(v / step) * step

export function PlanView({ state, set, onGenerate }: { state: PlanState; set: SetPlanState; onGenerate: () => void }) {
  const { plan, sel, tool } = state
  const wrap = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 800, h: 500 })
  const [view, setView] = useState<View | null>(null)
  const drag = useRef<Drag | null>(null)
  const planRef = useRef(plan)
  planRef.current = plan
  const [dragging, setDragging] = useState('')
  const [draft, setDraft] = useState<Pt[]>([]) // the shape tool: corners clicked so far
  const [hover, setHover] = useState<Pt | null>(null)
  useEffect(() => { setDraft([]); setHover(null) }, [tool])

  useEffect(() => {
    const el = wrap.current!
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setSize({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])
  const fit = () => {
    const b = planBounds(planRef.current)
    const el = wrap.current!
    const k = Math.min((el.clientWidth - 120) / Math.max(2, b.x1 - b.x0), (el.clientHeight - 120) / Math.max(2, b.y1 - b.y0))
    setView({ cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, k: Math.max(8, Math.min(400, k)) })
  }
  useEffect(() => { if (!view && size.w > 50) fit() }, [size]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { fit() }, [state.asset.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const v = view ?? { cx: 3, cy: 2, k: 60 }
  const toPlan = (e: { clientX: number; clientY: number }): Pt => {
    const r = wrap.current!.getBoundingClientRect()
    return [v.cx + (e.clientX - r.left - size.w / 2) / v.k, v.cy + (e.clientY - r.top - size.h / 2) / v.k]
  }
  const unit = UNITS[plan.units]
  /** Snapped: onto another corner when near one, else lined up with one, else to the unit's step. Shift: no snapping. */
  const snapPt = (p: Pt, skip: (room: string, i: number) => boolean, free: boolean): Pt => {
    if (free) return p
    const tol = 10 / v.k
    let best: Pt | null = null, bd = tol
    let x = snap(p[0], unit.step), y = snap(p[1], unit.step), bx = tol * 0.8, by = tol * 0.8
    for (const r of planRef.current.rooms) r.pts.forEach((q, i) => {
      if (skip(r.id, i)) return
      const d = Math.hypot(q[0] - p[0], q[1] - p[1])
      if (d < bd) { bd = d; best = q }
      if (Math.abs(q[0] - p[0]) < bx) { bx = Math.abs(q[0] - p[0]); x = q[0] }
      if (Math.abs(q[1] - p[1]) < by) { by = Math.abs(q[1] - p[1]); y = q[1] }
    })
    return best ? [best[0], best[1]] : [x, y]
  }
  const select = (s: PlanSel) => set((x) => x && { ...x, sel: s })
  const propCtx: PropCtx = { state, set, toPlan, snapPt: (p, free) => snapPt(p, () => false, free), px: 1 / v.k }

  const begin = (e: React.PointerEvent, d: Drag) => {
    e.stopPropagation()
    e.preventDefault()
    drag.current = d
    setDragging(d.mode)
    const move = (ev: PointerEvent) => onMove(ev)
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      const dd = drag.current
      drag.current = null
      setDragging('')
      if (dd?.mode === 'new') { // a click without a drag makes no room
        const r = planRef.current.rooms.find((x) => x.id === dd.id)
        if (r) {
          const b = bounds(r.pts)
          if (b.x1 - b.x0 < 0.3 || b.y1 - b.y0 < 0.3) set((s) => s && { ...s, plan: { ...s.plan, rooms: s.plan.rooms.filter((x) => x.id !== dd.id) }, past: s.past.slice(0, -1), sel: null })
          else set((s) => s && { ...s, tool: 'select', sel: { kind: 'room', id: dd.id } })
        }
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  const onMove = (ev: PointerEvent) => {
    const d = drag.current
    if (!d) return
    const free = ev.shiftKey
    if (d.mode === 'pan') {
      setView({ ...d.view, cx: d.view.cx - (ev.clientX - d.x) / d.view.k, cy: d.view.cy - (ev.clientY - d.y) / d.view.k })
      return
    }
    const p = toPlan(ev)
    if (d.mode === 'corner') {
      const q = snapPt(p, (r, i) => r === d.id && i === d.i, free)
      edit(set, (pl) => {
        const room = pl.rooms.find((r) => r.id === d.id)
        if (!room) return pl
        const pts = room.pts.map((x, i) => (i === d.i ? q : x))
        const moved = new Map(d.attached.map((a) => {
          const A = pts[a.edge], B = pts[(a.edge + 1) % pts.length]
          return [a.id, [A[0] + (B[0] - A[0]) * a.t, A[1] + (B[1] - A[1]) * a.t] as Pt]
        }))
        return { ...mapRoom(pl, d.id, (r) => ({ ...r, pts })), openings: pl.openings.map((o) => (moved.has(o.id) ? { ...o, at: moved.get(o.id)! } : o)) }
      }, false)
    } else if (d.mode === 'room') {
      let dx = p[0] - d.from[0], dy = p[1] - d.from[1]
      if (!free) { // a corner onto another room's corner, else the move to 10 cm
        const tol = 10 / v.k
        let hit: [number, number] | null = null, bd = tol
        for (const q of d.pts) for (const r of planRef.current.rooms) {
          if (r.id === d.id) continue
          for (const c of r.pts) { const dist = Math.hypot(q[0] + dx - c[0], q[1] + dy - c[1]); if (dist < bd) { bd = dist; hit = [c[0] - q[0], c[1] - q[1]] } }
        }
        if (hit) [dx, dy] = hit
        else { dx = snap(dx, unit.step); dy = snap(dy, unit.step) }
      }
      const at = new Map(d.attached.map((a) => [a.id, [a.at[0] + dx, a.at[1] + dy] as Pt]))
      edit(set, (pl) => ({ ...mapRoom(pl, d.id, (r) => ({ ...r, pts: d.pts.map(([x, y]) => [x + dx, y + dy] as Pt) })),
        openings: pl.openings.map((o) => (at.has(o.id) ? { ...o, at: at.get(o.id)! } : o)) }), false)
    } else if (d.mode === 'opening') {
      const w = nearestWall(planRef.current, p, 40 / v.k)
      if (w) {
        const point: Pt = free ? w.point : (() => { // 5 cm steps along the wall
          const r = w.room, A = r.pts[w.i], B = r.pts[(w.i + 1) % r.pts.length], L = Math.hypot(B[0] - A[0], B[1] - A[1])
          const t = Math.max(0, Math.min(1, snap(w.t * L, unit.step / 2) / L))
          return [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t]
        })()
        edit(set, (pl) => mapOpening(pl, d.id, (o) => ({ ...o, at: point })), false)
      }
    } else if (d.mode === 'new') {
      const a = d.from, b = snapPt(p, () => false, free)
      edit(set, (pl) => mapRoom(pl, d.id, (r) => ({ ...r, pts: rect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) })), false)
    }
  }

  /** Openings on a room's edges, so they follow it. */
  const attachedTo = (roomId: string) => {
    const pl = planRef.current
    const out: { id: string; edge: number; t: number; at: Pt }[] = []
    for (const o of pl.openings) {
      const w = nearestWall(pl, o.at, pl.wall + 0.1, roomId)
      if (w) out.push({ id: o.id, edge: w.i, t: w.t, at: o.at })
    }
    return out
  }

  const bgDown = (e: React.PointerEvent) => {
    if (e.button === 1 || e.button === 2) return begin(e, { mode: 'pan', x: e.clientX, y: e.clientY, view: v })
    if (e.button !== 0) return
    if (tool === 'prop' || tool === 'figure') return propToolDown(e, propCtx)
    const p = toPlan(e)
    if (tool === 'room') {
      const from = snapPt(p, () => false, e.shiftKey)
      const room = newRoom(`Room ${plan.rooms.length + 1}`, rect(from[0], from[1], 0, 0))
      edit(set, (pl) => ({ ...pl, rooms: [...pl.rooms, room] }))
      return begin(e, { mode: 'new', from, id: room.id })
    }
    if (tool === 'arch' || tool === 'window') { // placed, then the picker, to slide it into place
      const w = nearestWall(plan, p, 16 / v.k)
      if (!w) return
      const o = newOpening(tool, w.point)
      edit(set, (pl) => ({ ...pl, openings: [...pl.openings, o] }))
      set((x) => x && { ...x, tool: 'select', sel: { kind: 'opening', id: o.id } })
      return
    }
    if (tool === 'shape') { // a corner per click; back on the first corner (or double-click, or Enter) closes it
      const q = snapPt(p, () => false, e.shiftKey)
      if (draft.length >= 3 && Math.hypot(q[0] - draft[0][0], q[1] - draft[0][1]) < 10 / v.k) return finishDraft()
      const last = draft[draft.length - 1]
      if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) > 1e-6) setDraft([...draft, q])
      return
    }
    // the select tool: a click inside a room picks it (and drags it); outside, nothing
    const hit = [...plan.rooms].reverse().find((r) => inside(p, r.pts))
    if (!hit) return select(null)
    select({ kind: 'room', id: hit.id })
    checkpoint(set)
    begin(e, { mode: 'room', id: hit.id, from: p, pts: hit.pts, attached: attachedTo(hit.id) })
  }
  const finishDraft = () => {
    if (draft.length < 3) return setDraft([])
    const room = newRoom(`Room ${plan.rooms.length + 1}`, draft)
    edit(set, (pl) => ({ ...pl, rooms: [...pl.rooms, room] }))
    set((x) => x && { ...x, tool: 'select', sel: { kind: 'room', id: room.id } })
    setDraft([])
  }
  /** Double-click: on a wall, a new corner there (then drag it); with the shape tool, close the shape. */
  const dblClick = (e: React.MouseEvent) => {
    if (tool === 'shape') return finishDraft()
    if (tool !== 'select') return
    const hit = nearestWall(plan, toPlan(e), 12 / v.k)
    if (!hit) return
    const r = hit.room, A = r.pts[hit.i], B = r.pts[(hit.i + 1) % r.pts.length], L = Math.hypot(B[0] - A[0], B[1] - A[1])
    const t = Math.max(0.02, Math.min(0.98, snap(hit.t * L, unit.step) / L))
    const q: Pt = [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t]
    edit(set, (pl) => mapRoom(pl, r.id, (x) => ({ ...x, pts: [...x.pts.slice(0, hit.i + 1), q, ...x.pts.slice(hit.i + 1)] })))
    select({ kind: 'corner', id: r.id, i: hit.i + 1 })
  }
  const wheel = (e: React.WheelEvent) => {
    const p = toPlan(e)
    const k = Math.max(8, Math.min(400, v.k * Math.exp(-e.deltaY * 0.0015)))
    const r = wrap.current!.getBoundingClientRect()
    setView({ k, cx: p[0] - (e.clientX - r.left - size.w / 2) / k, cy: p[1] - (e.clientY - r.top - size.h / 2) / k })
  }

  // keys: tools, delete, undo (before the editor's own shortcuts, which would act on the frame underneath)
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {})
  keyRef.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey
    let done = true
    if (mod && k === 'z') (e.shiftKey ? planRedo : planUndo)(set)
    else if (mod && k === 'y') planRedo(set)
    else if (mod) done = false
    else if (tool === 'shape' && draft.length && (k === 'delete' || k === 'backspace')) setDraft(draft.slice(0, -1))
    else if (tool === 'shape' && k === 'enter') finishDraft()
    else if (tool === 'shape' && draft.length && k === 'escape') setDraft([])
    else if (k === 'delete' || k === 'backspace') deleteSelected(set)
    else if (k === 'escape') set((s) => s && (s.tool !== 'select' ? { ...s, tool: 'select' } : { ...s, sel: null }))
    else if (k === 'v') set((s) => s && { ...s, tool: 'select' })
    else if (k === 'r') set((s) => s && { ...s, tool: 'room' })
    else if (k === 'p') set((s) => s && { ...s, tool: 'shape' })
    else if (k === 'd' || k === 'a') set((s) => s && { ...s, tool: 'arch' })
    else if (k === 'w') set((s) => s && { ...s, tool: 'window' })
    else if (k === 'b') set((s) => s && { ...s, tool: 'prop' })
    else if (k === 'c') set((s) => s && { ...s, tool: 'figure' })
    else if (k === 'f') fit()
    else if (k === 'g') onGenerate()
    else done = false
    if (done) { e.preventDefault(); e.stopImmediatePropagation() }
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyRef.current(e)
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [])

  // grid lines in view
  const x0 = v.cx - size.w / 2 / v.k, x1 = v.cx + size.w / 2 / v.k, y0 = v.cy - size.h / 2 / v.k, y1 = v.cy + size.h / 2 / v.k
  const lines: React.ReactNode[] = []
  const g = unit.size // a line every foot (or metre), every 5th darker
  for (let i = Math.floor(x0 / g); i * g <= x1; i++) lines.push(<line key={`x${i}`} x1={i * g} x2={i * g} y1={y0} y2={y1} className={i % 5 ? 'sp-g1' : 'sp-g5'} />)
  for (let i = Math.floor(y0 / g); i * g <= y1; i++) lines.push(<line key={`y${i}`} y1={i * g} y2={i * g} x1={x0} x2={x1} className={i % 5 ? 'sp-g1' : 'sp-g5'} />)
  const px = 1 / v.k // one screen pixel, in metres
  const selRoom = sel && sel.kind !== 'opening' ? plan.rooms.find((r) => r.id === sel.id) : null

  return (
    <div className={`sp-stage tool-${tool} ${dragging ? `drag-${dragging}` : ''}`} ref={wrap} onPointerDown={bgDown} onWheel={wheel} onDoubleClick={dblClick}
      onPointerMove={(e) => { if (tool === 'shape') setHover(snapPt(toPlan(e), () => false, e.shiftKey)) }}
      onContextMenu={(e) => e.preventDefault()} onMouseDown={(e) => { if (e.button === 1) e.preventDefault() }}>
      <svg width={size.w} height={size.h}>
        <g transform={`translate(${size.w / 2 - v.cx * v.k} ${size.h / 2 - v.cy * v.k}) scale(${v.k})`}>
          {lines}
          {plan.rooms.map((r) => (
            <polygon key={r.id} points={r.pts.map((p) => p.join(',')).join(' ')}
              className={`sp-room ${r.ceiling ? '' : 'open'} ${sel?.id === r.id ? 'sel' : ''}`} style={{ strokeWidth: plan.wall }} />
          ))}
          {plan.openings.map((o) => {
            const w = nearestWall(plan, o.at, plan.wall + 0.1)
            const on = sel?.kind === 'opening' && sel.id === o.id
            return (
              <g key={o.id} transform={`translate(${o.at[0]} ${o.at[1]}) rotate(${w ? (w.angle * 180) / Math.PI : 0})`}
                className={`sp-open ${o.kind} ${on ? 'sel' : ''} ${w ? '' : 'loose'}`}
                onPointerDown={(e) => { if (e.button !== 0 || tool !== 'select') return; select({ kind: 'opening', id: o.id }); checkpoint(set); begin(e, { mode: 'opening', id: o.id }) }}>
                <rect x={-o.width / 2} y={-plan.wall * 1.2} width={o.width} height={plan.wall * 2.4} />
                {o.kind === 'window' && o.style !== 'open' && <line x1={-o.width / 2} x2={o.width / 2} y1={0} y2={0} className="pane" />}
              </g>
            )
          })}
          {plan.rooms.map((r) => {
            const [cx, cy] = centroid(r.pts), b = bounds(r.pts)
            return (
              <g key={`t${r.id}`} className="sp-label" transform={`translate(${cx} ${cy}) scale(${px})`}>
                <text y={-7}>{r.name}</text>
                <text y={9} className="dim">{fmtLen(b.x1 - b.x0, plan.units)} × {fmtLen(b.y1 - b.y0, plan.units)}{r.ceiling ? '' : ' · open to the sky'}</text>
              </g>
            )
          })}
          {plan.start && ( // where the 3D view starts (from a predicted plan)
            <g className="sp-start" transform={`translate(${plan.start.x} ${plan.start.y}) rotate(${plan.start.angle}) scale(${px})`}>
              <path d="M 0 -14 L 8 6 L 0 2 L -8 6 Z" /><title>The 3D view starts here, facing this way</title>
            </g>
          )}
          <PropsLayer c={propCtx} />
          {tool === 'shape' && draft.length > 0 && (
            <g className="sp-draft">
              <polyline points={[...draft, ...(hover ? [hover] : [])].map((p) => p.join(',')).join(' ')} />
              {draft.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r={(i === 0 && draft.length >= 3 ? 7 : 4) * px} className={i === 0 ? 'first' : ''} />)}
            </g>
          )}
          {tool === 'select' && plan.rooms.map((r) => r.pts.map((p, i) => (
            <circle key={`${r.id}${i}`} cx={p[0]} cy={p[1]} r={(sel?.kind === 'corner' && sel.id === r.id && sel.i === i ? 7 : 5) * px}
              className={`sp-corner ${selRoom?.id === r.id ? 'mine' : ''} ${sel?.kind === 'corner' && sel.id === r.id && sel.i === i ? 'sel' : ''}`}
              onPointerDown={(e) => {
                if (e.button !== 0) return
                select({ kind: 'corner', id: r.id, i })
                checkpoint(set)
                const n = r.pts.length
                begin(e, { mode: 'corner', id: r.id, i, attached: attachedTo(r.id).filter((a) => a.edge === i || a.edge === (i - 1 + n) % n) })
              }} />
          )))}
          {tool === 'select' && selRoom && selRoom.pts.map((p, i) => { // midpoints: drag one to add a corner there
            const q = selRoom.pts[(i + 1) % selRoom.pts.length], m: Pt = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]
            return (
              <rect key={`m${i}`} x={m[0] - 4 * px} y={m[1] - 4 * px} width={8 * px} height={8 * px} className="sp-mid"
                onPointerDown={(e) => {
                  if (e.button !== 0) return
                  const attached = attachedTo(selRoom.id)
                  edit(set, (pl) => mapRoom(pl, selRoom.id, (r) => ({ ...r, pts: [...r.pts.slice(0, i + 1), m, ...r.pts.slice(i + 1)] })))
                  select({ kind: 'corner', id: selRoom.id, i: i + 1 })
                  // openings on the split edge keep their place: re-measured on the two new edges as the corner moves
                  const near = attached.filter((a) => a.edge === i).map((a) => {
                    const t2 = a.t < 0.5 ? a.t * 2 : (a.t - 0.5) * 2
                    return { id: a.id, edge: a.t < 0.5 ? i : i + 1, t: t2 }
                  })
                  begin(e, { mode: 'corner', id: selRoom.id, i: i + 1, attached: near })
                }} />
            )
          })}
        </g>
      </svg>
      <div className="m3-stage-hud sp-hud">
        <House size={13} /> {state.asset.name}
        <span>{{
          select: 'Drag a room, a corner, a doorway or window · double-click a wall (or drag a blue midpoint) to add a corner · Del deletes · Shift: no snapping',
          room: `Drag out a rectangular room (snaps to ${plan.units === 'ft' ? 'half a foot' : '10 cm'} and to other rooms’ corners)`,
          shape: draft.length ? `${draft.length} corner${draft.length > 1 ? 's' : ''}: click the next · click the first corner, double-click or Enter to finish · Backspace undoes a corner · Esc cancels` : 'Click the corners of a room of any shape, one by one',
          arch: 'Click a wall to open a doorway or arch in it', window: 'Click a wall to put a window in it',
          prop: 'Drag out a box: a table, bench or crate (a click makes a 3 × 2 ft one)',
          figure: 'Click to place a stand-in, or drag to turn it to face that way',
        }[tool]} · wheel zooms, middle/right-drag pans · F fits</span>
      </div>
    </div>
  )
}

const styleOptions = (plan: Plan) => (Object.keys(WALL_STYLES) as WallStyle[]).filter((k) => k !== 'photo' || plan.photo)
  .map((k) => <option key={k} value={k}>{WALL_STYLES[k]}</option>)

// --- the panel (left) --------------------------------------------------------------------------------------------------
/** A length, shown and typed in the plan's units (min and max in metres). */
function Num({ label, value, min, max, units, fine, onChange }: { label: string; value: number; min: number; max: number; units: Units; fine?: boolean; onChange: (v: number) => void }) {
  const k = UNITS[units].size
  return (
    <label className="sp-num">
      <span>{label}</span>
      <input type="number" value={Math.round((value / k) * 100) / 100} min={Math.round((min / k) * 100) / 100} max={Math.round((max / k) * 100) / 100}
        step={units === 'ft' ? (fine ? 0.05 : 0.25) : (fine ? 0.01 : 0.05)}
        onChange={(e) => { const n = Number(e.target.value) * k; if (Number.isFinite(n) && e.target.value !== '') onChange(Math.max(min, Math.min(max, n))) }} />
      <em>{UNITS[units].label}</em>
    </label>
  )
}

/** The plan's left panel (in the asset manager; its Floor plan / 3D view switch is at the top right). */
export function PlanPanel({ state, set }: { state: PlanState; set: SetPlanState }) {
  const { plan, sel, tool } = state
  const room = sel && sel.kind !== 'opening' ? plan.rooms.find((r) => r.id === sel.id) : null
  const opening = sel?.kind === 'opening' ? plan.openings.find((o) => o.id === sel.id) : null
  const setTool = (t: PlanTool) => set((s) => s && { ...s, tool: t })
  const tools: [PlanTool, React.ReactNode, string][] = [
    ['select', <MousePointer2 size={16} />, 'Select and drag (V)'],
    ['room', <Square size={16} />, 'Rectangular room: drag it out (R)'],
    ['shape', <span className="sp-arch">⬠</span>, 'Room of any shape: click its corners (P)'],
    ['arch', <DoorOpen size={16} />, 'Doorway or arch: click a wall (D)'],
    ['window', <AppWindow size={16} />, 'Window: click a wall (W)'],
    ['prop', <Package size={16} />, 'Box prop (a table, bench, crate): drag it out (B)'],
    ['figure', <PersonStanding size={16} />, 'Character stand-in: click, or drag to face it (C)'],
  ]
  return (
    <div className="m3-panel sp-panel">
      <h4>Set plan
        <span className="sp-units" title="Lengths in feet or metres">
          {(['ft', 'm'] as Units[]).map((u) => (
            <button key={u} className={plan.units === u ? 'on' : ''} onClick={() => edit(set, (p) => ({ ...p, units: u }))}>{u}</button>
          ))}
        </span>
      </h4>
      <div className="sp-tools">
        {tools.map(([t, icon, label]) => (
          <button key={t} className={`ed-tool ${tool === t ? 'on' : ''}`} title={label} aria-label={label} aria-pressed={tool === t} onClick={() => setTool(t)}>{icon}</button>
        ))}
        <button className="ed-tool" title="Undo (Ctrl+Z)" disabled={!state.past.length} onClick={() => planUndo(set)}><Undo2 size={16} /></button>
        <button className="ed-tool" title="Redo (Ctrl+Shift+Z)" disabled={!state.future.length} onClick={() => planRedo(set)}><Redo2 size={16} /></button>
      </div>
      {room && (
        <div className="sp-props">
          <input className="sp-name" value={room.name} maxLength={40} onChange={(e) => edit(set, (p) => mapRoom(p, room.id, (r) => ({ ...r, name: e.target.value })))} />
          <Num units={plan.units} label="Ceiling height" value={room.height} min={1.8} max={30} onChange={(n) => edit(set, (p) => mapRoom(p, room.id, (r) => ({ ...r, height: n })))} />
          <Num units={plan.units} label="Floor level" value={room.floor} min={-10} max={50} onChange={(n) => edit(set, (p) => mapRoom(p, room.id, (r) => ({ ...r, floor: n })))} />
          <label className="m3-check"><input type="checkbox" checked={!room.ceiling}
            onChange={(e) => edit(set, (p) => mapRoom(p, room.id, (r) => ({ ...r, ceiling: !e.target.checked })))} /> Courtyard (open to the sky)</label>
          <label className="sp-sel">Walls <select value={room.walls ?? ''}
            onChange={(e) => edit(set, (p) => mapRoom(p, room.id, (r) => { const { walls: _, ...rest } = r; return e.target.value ? { ...rest, walls: e.target.value as WallStyle } : rest }))}>
            <option value="">Same as the plan ({WALL_STYLES[plan.walls]})</option>
            {styleOptions(plan)}
          </select></label>
          {sel?.kind === 'corner' && <p className="ed-hint">Corner {sel.i + 1} of {room.pts.length}: drag it; Del removes it{room.pts.length <= 3 ? ' (a room needs three)' : ''}.</p>}
          <button className="ed-btn" onClick={() => { set((s) => s && { ...s, sel: { kind: 'room', id: room.id } }); deleteSelected(set) }}><X size={14} /> Delete room</button>
        </div>
      )}
      {opening && (
        <div className="sp-props">
          <select value={opening.kind} onChange={(e) => {
            const kind = e.target.value as OpeningKind
            edit(set, (p) => mapOpening(p, opening.id, (o) => ({ ...o, kind, width: OPENING[kind].width, height: OPENING[kind].height, sill: OPENING[kind].sill })))
          }}>
            {(Object.keys(OPENING) as OpeningKind[]).map((k) => <option key={k} value={k}>{OPENING[k].label}</option>)}
          </select>
          <Num units={plan.units} label="Width" value={opening.width} min={0.3} max={20} onChange={(n) => edit(set, (p) => mapOpening(p, opening.id, (o) => ({ ...o, width: n })))} />
          <Num units={plan.units} label="Height" value={opening.height} min={0.2} max={30} onChange={(n) => edit(set, (p) => mapOpening(p, opening.id, (o) => ({ ...o, height: n })))} />
          {opening.kind === 'window' && (
            <label className="sp-sel">Window <select value={opening.style ?? 'glass'}
              onChange={(e) => edit(set, (p) => mapOpening(p, opening.id, (o) => ({ ...o, style: e.target.value as WindowStyle })))}>
              <option value="glass">Glass in a frame</option><option value="open">Empty opening</option>
            </select></label>
          )}
          {opening.kind === 'window' && <Num units={plan.units} label="Sill" value={opening.sill} min={0} max={10} onChange={(n) => edit(set, (p) => mapOpening(p, opening.id, (o) => ({ ...o, sill: n })))} />}
          <button className="ed-btn" onClick={() => deleteSelected(set)}><X size={14} /> Delete {OPENING[opening.kind].label.toLowerCase()}</button>
        </div>
      )}
      <PropsPanel state={state} set={set} />
      {!room && !opening && !isPropSel(sel) && <p className="ed-hint">Click a room, a corner, a door or window, a prop or a stand-in to change it. Rooms drawn edge to edge share a wall; a door on it opens both sides.</p>}
      <label className="sp-sel">Walls <select value={plan.walls} onChange={(e) => edit(set, (p) => ({ ...p, walls: e.target.value as WallStyle }))}>
        {styleOptions(plan)}
      </select></label>
      {plan.photo && <div className="sp-photo"><img src={plan.photo.image} alt="" /> <span className="ed-hint">The wall from the picture, about {fmtLen(plan.photo.metres, plan.units)} across</span></div>}
      {plan.projection && <label className="sp-num" title="The picture this plan came from, shone onto the set's walls from where it was taken (0: off)">
        <span>Picture on the walls</span>
        <input type="range" min={0} max={100} value={Math.round(plan.projection.strength * 100)}
          onChange={(e) => { const v = Number(e.target.value) / 100; edit(set, (p) => p.projection ? { ...p, projection: { ...p.projection, strength: v } } : p) }} />
        <em>{Math.round(plan.projection.strength * 100)}%</em>
      </label>}
      <Num units={plan.units} label="Wall thickness" value={plan.wall} min={0.05} max={1} fine onChange={(n) => edit(set, (p) => ({ ...p, wall: n }))} />
      <button className="ed-btn" onClick={() => { const r = newRoom(`Courtyard ${plan.rooms.length + 1}`, rect(planBounds(plan).x1 + 1, 0, 6, 6), false); edit(set, (p) => ({ ...p, rooms: [...p.rooms, r] })); set((s) => s && { ...s, sel: { kind: 'room', id: r.id } }) }}>
        <Maximize size={14} /> Add a courtyard
      </button>
      <p className="ed-hint">3D view (top right, or G) builds the set to fly through: the Maya mouse, or WASD / the arrow keys (Q and E down and up).</p>
    </div>
  )
}
