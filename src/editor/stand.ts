/**
 * Drawn layers in the smart scene's world. A layer is drawn over the frame as the scene's camera sees it; when the
 * camera moves, the layer stays where it was in the world: its picture on an invisible flat card the frame's shape,
 * square to the view it was drawn in, at its depth (the camera's distance to it then). From anywhere else the card is
 * seen in perspective, like a picture hung in the room; it never turns. The layer keeps its picture as drawn, and each
 * new view renders it into the frame afresh from that. (A layer pinned to the camera does none of this: it stays put
 * in the frame.)
 */
import * as THREE from 'three'
import { alphaBox, apply, contentBounds, ctx2d, newCanvas, type Layer } from './doc'
import type { Smart3D, V3 } from './api'
import { inverse3, warpBy } from './warp'

/** A camera in the world: position, rotation, vertical fov (degrees) at the frame's shape. */
export type Pose = { position: THREE.Vector3; quaternion: THREE.Quaternion; vfov: number }
type Frame = { width: number; height: number }
/** A layer's card in the world: its corners (top-left, top-right, bottom-right, bottom-left; m) with its picture as
 *  drawn (`src`) spanning them, and where the camera was that it is square to (`eye`). */
export type Stand = { eye: V3; corners: V3[]; src: HTMLCanvasElement }

const MAX_SIDE = 4096
const vec = (v: V3) => new THREE.Vector3(...v)
const arr = (v: THREE.Vector3) => v.toArray() as V3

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
const forward = (p: Pose) => new THREE.Vector3(0, 0, -1).applyQuaternion(p.quaternion)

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

/** The card's top-left corner, its right and down (unit), its size (m) and its normal. */
export function cardAxes(s: { corners: V3[] }) {
  const [tl, tr, , bl] = s.corners.map(vec)
  const right = tr.clone().sub(tl), down = bl.clone().sub(tl)
  const w = right.length(), h = down.length()
  right.normalize()
  down.normalize()
  return { tl, right, down, w, h, n: right.clone().cross(down).normalize() }
}

/** The layer put in the world as the camera `p` sees it: its card square to the view, `depth` m in front of it; null
 *  when nothing is drawn. */
export function plant(l: Layer, p: Pose, f: Frame, depth: number): Stand | null {
  const card = cardOf(l)
  if (!card) return null
  const { x, y, w, h } = card.box
  const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => arr(unproject(p, f, px, py, depth)))
  return { eye: arr(p.position), corners, src: card.canvas }
}

/** The card's distance from the camera `p` (at its middle, along the view). */
export function depthOf(s: { corners: V3[] }, p: Pose, f: Frame) {
  const c = s.corners.reduce((a, q) => a.add(vec(q)), new THREE.Vector3()).multiplyScalar(1 / s.corners.length)
  return project(p, f, c).z
}

/** The camera is where the card was drawn from, looking square at it. */
export function sameView(s: Stand, p: Pose) {
  return vec(s.eye).distanceTo(p.position) < 1e-3 && Math.abs(cardAxes(s).n.dot(forward(p))) > 0.99999
}

/** The projective map from the card's picture (0..1, y down) to the frame (px, homogeneous: w > 0 in front). */
function toFrame(s: Stand, p: Pose, f: Frame) {
  const { tl, right, down, w, h } = cardAxes(s)
  const { tx, ty } = tans(p, f)
  const inv = p.quaternion.clone().invert()
  const hom = (v: THREE.Vector3) => { const c = v.applyQuaternion(inv), z = -c.z; return [((c.x / tx + z) * f.width) / 2, ((z - c.y / ty) * f.height) / 2, z] }
  const a = hom(right.multiplyScalar(w)), b = hom(down.multiplyScalar(h)), o = hom(tl.sub(p.position))
  return [a[0], b[0], o[0], a[1], b[1], o[1], a[2], b[2], o[2]]
}

/** The layer as the camera `p` sees it: its picture on its card, drawn into the frame (null: not in view), and its
 *  depth. */
export function render(s: Stand, p: Pose, f: Frame): { canvas: HTMLCanvasElement | null; depth: number } {
  const depth = Math.max(0.01, depthOf(s, p, f))
  if (s.corners.every((q) => project(p, f, vec(q)).z < 0.01)) return { canvas: null, depth }
  const H = inverse3(toFrame(s, p, f))
  if (!H.every(Number.isFinite)) return { canvas: null, depth } // (seen edge-on)
  return { canvas: warpBy(s.src, H, f.width, f.height), depth }
}

/** A standing card's distance along the view at each frame pixel: k / (a x + b y + c); a pixel whose ray never meets
 *  the card's plane gets a distance <= 0 (or not finite). */
export type Plane = { k: number; a: number; b: number; c: number }
export function depthPlane(s: { corners: V3[] }, p: Pose, f: Frame): Plane {
  const { tl, n } = cardAxes(s)
  const m = n.clone().applyQuaternion(p.quaternion.clone().invert()) // (the normal as the camera sees it)
  const { tx, ty } = tans(p, f)
  // a pixel's ray at distance 1 along the view is ((2x/W - 1) tx, (1 - 2y/H) ty, -1); the plane is n . (P - C) = k
  const r = (v: number) => Math.round(v * 1e9) / 1e9
  return { k: r(tl.sub(p.position).dot(n)), a: r((2 * tx * m.x) / f.width), b: r((-2 * ty * m.y) / f.height), c: r(-tx * m.x + ty * m.y - m.z) }
}

/** The card moved toward or away from where it was drawn from (bigger or smaller with it, so that view still sees
 *  it the same) until it is `depth` from the camera `p`; null when that cannot be (seen side-on from here). */
export function slide(s: Stand, p: Pose, f: Frame, depth: number): Stand | null {
  const e = vec(s.eye)
  const ze = project(p, f, e).z, zc = depthOf(s, p, f)
  if (Math.abs(zc - ze) < 1e-4) return null
  const k = (depth - ze) / (zc - ze)
  if (!(k > 0.01) || !Number.isFinite(k)) return null
  return { ...s, corners: s.corners.map((q) => arr(e.clone().add(vec(q).sub(e).multiplyScalar(k)))) }
}

/**
 * The card after the layer was drawn on (or moved, or erased) as the camera `p` sees it: the part of the card in view
 * now takes what the frame shows there; the rest of it (out of the frame, behind the camera) keeps its picture. The
 * card grows to hold what was drawn beyond it. From where it was drawn, with the card all in view, its picture is
 * taken as is; otherwise the view is unwarped onto it (a little softer). Null: nothing is left on it.
 */
export function repaint(s: Stand, l: Layer, p: Pose, f: Frame): Stand | null {
  const inView = s.corners.every((q) => { const c = project(p, f, vec(q)); return c.z > 0 && c.x >= -1 && c.y >= -1 && c.x <= f.width + 1 && c.y <= f.height + 1 })
  if (inView && sameView(s, p)) return plant(l, p, f, depthOf(s, p, f))
  const { tl, right, down, w, h, n } = cardAxes(s)
  // the card grows to hold what is drawn now (where that meets its plane)
  let u0 = 0, u1 = w, v0 = 0, v1 = h
  const card = cardOf(l)
  if (card) {
    const C = p.position, k = tl.clone().sub(C).dot(n)
    const { x, y, w: bw, h: bh } = card.box
    for (const [px, py] of [[x, y], [x + bw, y], [x + bw, y + bh], [x, y + bh]]) {
      const d = unproject(p, f, px, py, 1).sub(C)
      const t = k / d.dot(n)
      if (!(t > 0.01) || !Number.isFinite(t)) continue // (that corner is off the plane: the card keeps its size that way)
      const P = C.clone().addScaledVector(d, t).sub(tl)
      u0 = Math.min(u0, P.dot(right)); u1 = Math.max(u1, P.dot(right)); v0 = Math.min(v0, P.dot(down)); v1 = Math.max(v1, P.dot(down))
    }
    u0 = Math.max(-w, u0); u1 = Math.min(2 * w, u1); v0 = Math.max(-h, v0); v1 = Math.min(2 * h, v1)
  }
  let ppm = s.src.width / Math.max(1e-6, w) // (px per m: the picture keeps its sharpness)
  ppm *= Math.min(1, MAX_SIDE / (Math.max(u1 - u0, v1 - v0) * ppm))
  const W = Math.max(1, Math.round((u1 - u0) * ppm)), H = Math.max(1, Math.round((v1 - v0) * ppm))
  // new card px -> the frame (px) -> the frame's 0..1: what the frame shows at each point of the card
  const T = toFrame(s, p, f)
  const S = [1 / (ppm * w), 0, u0 / w, 0, 1 / (ppm * h), v0 / h, 0, 0, 1]
  const D = [1 / f.width, 0, 0, 0, 1 / f.height, 0, 0, 0, 1]
  const toView = mul3(D, mul3(T, S))
  const view = newCanvas(f.width, f.height)
  const vc = ctx2d(view)
  vc.setTransform(...l.matrix)
  vc.drawImage(l.canvas, 0, 0)
  const full = newCanvas(f.width, f.height)
  ctx2d(full).fillRect(0, 0, f.width, f.height)
  const out = newCanvas(W, H)
  const o = ctx2d(out)
  o.imageSmoothingQuality = 'high'
  o.drawImage(s.src, -u0 * ppm, -v0 * ppm, w * ppm, h * ppm) // the picture it had
  o.globalCompositeOperation = 'destination-out'
  o.drawImage(warpBy(full, toView, W, H), 0, 0) // less the part in view now
  o.globalCompositeOperation = 'source-over'
  o.drawImage(warpBy(view, toView, W, H), 0, 0) // and what the view shows there
  if (!alphaBox(out)) return null
  const at = (u: number, v: number) => arr(tl.clone().addScaledVector(right, u).addScaledVector(down, v))
  return { eye: s.eye, corners: [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)], src: out }
}
const mul3 = (a: number[], b: number[]) => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]))
