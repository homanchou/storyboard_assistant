/**
 * Drawn layers seen from another camera. A frame's drawn layers are flat, square to its view, each at its depth. While
 * the smart scene's camera is moved, each is shown as a picture on an invisible card the frame's shape at its depth in
 * the world, seen from the moved camera in perspective (the live view: view3d.ts). A new frame from that view gets
 * each layer redrawn as the new camera sees its card: flat again, with its new depth (bake). The frame it came from is
 * left as it was.
 */
import * as THREE from 'three'
import { alphaBox, apply, contentBounds, ctx2d, isAnchor, newCanvas, type DrawPlane, type Layer, type Mat, type Pt } from './doc'
import type { Smart3D, V3 } from './api'
import { inverse3, warpBy } from './warp'

/** A camera in the world: position, rotation, vertical fov (degrees) at the frame's shape. */
export type Pose = { position: THREE.Vector3; quaternion: THREE.Quaternion; vfov: number }
type Frame = { width: number; height: number }
/** A layer's card in the world: its corners (top-left, top-right, bottom-right, bottom-left; m) with its picture
 *  (`src`) spanning them. */
export type Card = { corners: V3[]; src: HTMLCanvasElement }

const MAX_SIDE = 4096
const vec = (v: V3) => new THREE.Vector3(...v)

export const poseOf = (s: Smart3D): Pose => ({ position: new THREE.Vector3(...s.cam.pos), quaternion: new THREE.Quaternion(...s.cam.quat), vfov: s.cam.vfov })

/** The layer's content, transformed into frame space, cut to its box; null when it has nothing drawn. */
export function cardOf(l: Layer) {
  if (!alphaBox(l.canvas)) return null
  const b = contentBounds(l)
  const pts = [{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y }, { x: b.x + b.w, y: b.y + b.h }, { x: b.x, y: b.y + b.h }].map((p) => apply(l.matrix, p))
  const x0 = Math.floor(Math.min(...pts.map((p) => p.x))), y0 = Math.floor(Math.min(...pts.map((p) => p.y)))
  const x1 = Math.ceil(Math.max(...pts.map((p) => p.x))), y1 = Math.ceil(Math.max(...pts.map((p) => p.y)))
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0)
  const s = Math.min(1, MAX_SIDE / Math.max(w, h))
  const canvas = newCanvas(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)))
  const c = ctx2d(canvas)
  c.imageSmoothingQuality = 'high'
  c.setTransform(s, 0, 0, s, -x0 * s, -y0 * s)
  c.transform(...l.matrix)
  c.drawImage(l.canvas, 0, 0)
  return { canvas, box: { x: x0, y: y0, w, h } }
}

const tans = (p: Pose, f: Frame) => { const ty = Math.tan(THREE.MathUtils.degToRad(p.vfov) / 2); return { tx: ty * (f.width / f.height), ty } }

/** A point of the frame (px) at `depth` metres in front of the camera, in the world. */
export function unproject(p: Pose, f: Frame, x: number, y: number, depth: number) {
  const { tx, ty } = tans(p, f)
  const v = new THREE.Vector3(((2 * x) / f.width - 1) * tx * depth, (1 - (2 * y) / f.height) * ty * depth, -depth)
  return v.applyQuaternion(p.quaternion).add(p.position)
}

/** A world point in the frame (px), and how far in front of the camera it is (m; <= 0: behind it). */
export function project(p: Pose, f: Frame, w: THREE.Vector3) {
  const { tx, ty } = tans(p, f)
  const v = w.clone().sub(p.position).applyQuaternion(p.quaternion.clone().invert())
  const z = -v.z
  return { x: ((v.x / z / tx + 1) / 2) * f.width, y: ((1 - v.y / z / ty) / 2) * f.height, z }
}

// --- drawing planes: what a drawn layer lies on in the world ---------------------------------------------------------
const UP = new THREE.Vector3(0, 1, 0)
/** An upright plane through world point o, turned to face the camera (square to the floor, not leaning back with a
 *  camera that looks down). */
export function uprightAt(at: V3, p: Pose): DrawPlane {
  const o = vec(at), n = p.position.clone().sub(o)
  n.y = 0
  if (n.lengthSq() < 1e-8) n.set(0, 0, 1)
  n.normalize()
  return { o: o.toArray() as V3, n: n.toArray() as V3, on: 'upright' }
}
/** The plane a drawn layer lies on, seen from camera p: its own, its tone fill's layer's, or (inside a character or a
 *  prop) upright through the stand-in's feet; null: square to the view at its depth. */
export function planeOf(layers: Layer[], l: Layer, p: Pose): DrawPlane | null {
  if (l.plane === 'view') return null
  if (l.plane) return l.plane
  if (l.of) { const s = layers.find((x) => x.id === l.of); return s && s !== l ? planeOf(layers, s, p) : null }
  const a = l.parent ? layers.find((x) => x.id === l.parent) : undefined
  if (a && isAnchor(a) && a.smart && 'pos' in a.smart) return uprightAt(a.smart.pos, p)
  return null
}
/** Two directions along the plane: u across (right as the camera sees it), v down. */
function planeAxes(pl: DrawPlane, p: Pose) {
  const n = vec(pl.n).normalize()
  let u = UP.clone().cross(n)
  if (u.lengthSq() < 1e-6) u = new THREE.Vector3(1, 0, 0).applyQuaternion(p.quaternion).projectOnPlane(n) // (a floor)
  u.normalize()
  if (u.dot(new THREE.Vector3(1, 0, 0).applyQuaternion(p.quaternion)) < 0) u.negate()
  const v = u.clone().cross(n).normalize()
  if (v.dot(new THREE.Vector3(0, -1, 0).applyQuaternion(p.quaternion)) < 0) v.negate()
  return { n, u, v }
}
/** Where the camera's ray through frame point (x, y) meets the plane; null: it doesn't (in front, within 500 m). */
export function onPlaneAt(pl: DrawPlane, p: Pose, f: Frame, x: number, y: number) {
  const n = vec(pl.n), d = unproject(p, f, x, y, 1).sub(p.position)
  const den = d.dot(n)
  if (Math.abs(den) < 1e-9) return null
  const t = vec(pl.o).sub(p.position).dot(n) / den
  if (t <= 0 || t * d.length() > 500) return null
  return p.position.clone().addScaledVector(d, t)
}
/** The plane moved with what it is drawn on: from `from` to `to`, turned `turn` radians about the vertical. */
export function movePlane(pl: DrawPlane, from: V3, to: V3, turn: number): DrawPlane {
  const q = new THREE.Quaternion().setFromAxisAngle(UP, turn)
  return { ...pl, o: vec(pl.o).sub(vec(from)).applyQuaternion(q).add(vec(to)).toArray() as V3, n: vec(pl.n).applyQuaternion(q).toArray() as V3 }
}
/** The plane's grid as camera p sees it (frame px): lines half a metre apart around its point (an upright plane: a
 *  person's width and height above its feet), none below the floor (at height `ground`). */
export function planeGrid(pl: DrawPlane, p: Pose, f: Frame, ground = 0): Pt[][] {
  const { u, v } = planeAxes(pl, p), o = vec(pl.o)
  const up = pl.on === 'upright'
  const [a0, a1, b0] = up ? [-1, 1, -2.5] : [-4, 4, -4]
  const down = -v.y // (how far down a step along v goes)
  const b1 = up ? 0 : down > 0.3 ? Math.max(0, Math.min(4, (o.y - ground) / down)) : 4
  const lines: Pt[][] = []
  const line = (pa: [number, number], pb: [number, number]) => {
    let run: Pt[] = []
    for (let i = 0; i <= 24; i++) {
      const t = i / 24, a = pa[0] + (pb[0] - pa[0]) * t, b = pa[1] + (pb[1] - pa[1]) * t
      const q = project(p, f, o.clone().addScaledVector(u, a).addScaledVector(v, b))
      if (q.z > 0.05) run.push({ x: q.x, y: q.y })
      else { if (run.length > 1) lines.push(run); run = [] }
    }
    if (run.length > 1) lines.push(run)
  }
  for (let a = a0; a <= a1 + 1e-6; a += 0.5) line([a, b0], [a, b1])
  for (let b = b0; b <= b1 + 1e-6; b += 0.5) line([a0, b], [a1, b])
  return lines
}
/** The layer's card on plane pl, as camera p sees it: the frame's picture of it straightened onto a rectangle of the
 *  plane; null when part of it misses the plane (above a floor's horizon, say). */
function planeCard(card: { canvas: HTMLCanvasElement; box: { x: number; y: number; w: number; h: number } }, pl: DrawPlane, p: Pose, f: Frame): Card | null {
  const { x, y, w, h } = card.box
  const { u, v } = planeAxes(pl, p), o = vec(pl.o)
  const hits = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => onPlaneAt(pl, p, f, px, py))
  if (hits.some((q) => !q)) return null
  const ab = hits.map((q) => { const r = q!.clone().sub(o); return [r.dot(u), r.dot(v)] })
  const a0 = Math.min(...ab.map((q) => q[0])), a1 = Math.max(...ab.map((q) => q[0]))
  const b0 = Math.min(...ab.map((q) => q[1])), b1 = Math.max(...ab.map((q) => q[1]))
  if (a1 - a0 < 1e-4 || b1 - b0 < 1e-4 || (a1 - a0) * (b1 - b0) > 20000) return null
  const at = (a: number, b: number) => o.clone().addScaledVector(u, a).addScaledVector(v, b).toArray() as V3
  const corners = [at(a0, b0), at(a1, b0), at(a1, b1), at(a0, b1)]
  const S = Math.min(MAX_SIDE, Math.round(1.5 * Math.max(card.canvas.width, card.canvas.height)))
  const ar = (a1 - a0) / (b1 - b0)
  const PW = Math.max(1, ar >= 1 ? S : Math.round(S * ar)), PH = Math.max(1, ar >= 1 ? Math.round(S / ar) : S)
  const M = toFrame({ corners, src: card.canvas }, p, f) // (the rectangle's 0..1 -> frame px)
  const A = [1 / w, 0, -x / w, 0, 1 / h, -y / h, 0, 0, 1] // (frame px -> the picture's 0..1)
  const H = mul3(mul3(A, M), [1 / PW, 0, 0, 0, 1 / PH, 0, 0, 0, 1])
  if (!H.every(Number.isFinite)) return null
  const src = warpBy(card.canvas, H, PW, PH)
  return alphaBox(src) ? { corners, src } : null
}

/** The layer's card as the camera `p` sees it: on its plane (planeOf) when it has one, else square to the view,
 *  `depth` m in front of it; null when nothing is drawn. */
export function plant(l: Layer, p: Pose, f: Frame, depth: number, plane?: DrawPlane | null): Card | null {
  const card = cardOf(l)
  if (!card) return null
  if (plane) { const c = planeCard(card, plane, p, f); if (c) return c }
  const { x, y, w, h } = card.box
  const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => unproject(p, f, px, py, depth).toArray() as V3)
  return { corners, src: card.canvas }
}

/** The card's distance from the camera `p` (at its middle, along the view). */
export function depthOf(s: { corners: V3[] }, p: Pose, f: Frame) {
  const c = s.corners.reduce((a, q) => a.add(vec(q)), new THREE.Vector3()).multiplyScalar(1 / s.corners.length)
  return project(p, f, c).z
}

/** The projective map from the card's picture (0..1, y down) to the frame (px, homogeneous: w > 0 in front). */
function toFrame(s: Card, p: Pose, f: Frame) {
  const [tl, tr, , bl] = s.corners.map(vec)
  const { tx, ty } = tans(p, f)
  const inv = p.quaternion.clone().invert()
  const hom = (v: THREE.Vector3) => { const c = v.applyQuaternion(inv), z = -c.z; return [((c.x / tx + z) * f.width) / 2, ((z - c.y / ty) * f.height) / 2, z] }
  const a = hom(tr.clone().sub(tl)), b = hom(bl.clone().sub(tl)), o = hom(tl.clone().sub(p.position))
  return [a[0], b[0], o[0], a[1], b[1], o[1], a[2], b[2], o[2]]
}

/**
 * A drawn layer of the frame seen from camera `from`, redrawn as camera `to` sees it: its picture on its card (at
 * `depth` from `from`), flat on the new frame, and its new depth (the card's middle). The picture keeps what falls
 * outside the new frame, up to a frame's width and height beyond each edge, so a later frame panning back finds it.
 * Null: nothing drawn, or the card is behind the new camera.
 */
export function bake(l: Layer, from: Pose, to: Pose, f: Frame, depth: number, plane?: DrawPlane | null): { canvas: HTMLCanvasElement; matrix: Mat; depth: number } | null {
  const s = plant(l, from, f, depth, plane)
  if (!s) return null
  const pts = s.corners.map((q) => project(to, f, vec(q)))
  if (pts.every((q) => q.z < 0.01)) return null
  let x0 = -f.width, y0 = -f.height, x1 = 2 * f.width, y1 = 2 * f.height
  if (pts.every((q) => q.z > 0.01)) { // (all in front: just its box)
    x0 = Math.max(x0, Math.floor(Math.min(...pts.map((q) => q.x)))); x1 = Math.min(x1, Math.ceil(Math.max(...pts.map((q) => q.x))))
    y0 = Math.max(y0, Math.floor(Math.min(...pts.map((q) => q.y)))); y1 = Math.min(y1, Math.ceil(Math.max(...pts.map((q) => q.y))))
  }
  if (x1 - x0 < 1 || y1 - y0 < 1) return null
  const T = inverse3(toFrame(s, to, f)) // frame px -> the card's picture
  if (!T.every(Number.isFinite)) return null // (seen edge-on)
  const H = mul3(T, [1, 0, x0, 0, 1, y0, 0, 0, 1])
  const canvas = warpBy(s.src, H, x1 - x0, y1 - y0)
  if (!alphaBox(canvas)) return null
  return { canvas, matrix: [1, 0, 0, 1, x0, y0], depth: Math.max(0.05, depthOf(s, to, f)) }
}
const mul3 = (a: number[], b: number[]) => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]))
