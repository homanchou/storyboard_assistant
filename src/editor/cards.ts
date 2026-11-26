/**
 * Drawn layers seen from another camera. A frame's drawn layers are flat, square to its view, each at its depth. While
 * the smart scene's camera is moved, each is shown as a picture on an invisible card the frame's shape at its depth in
 * the world, seen from the moved camera in perspective (the live view: view3d.ts). A new frame from that view gets
 * each layer redrawn as the new camera sees its card: flat again, with its new depth (bake). The frame it came from is
 * left as it was.
 */
import * as THREE from 'three'
import { alphaBox, apply, contentBounds, ctx2d, newCanvas, type Layer, type Mat } from './doc'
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

/** The layer's card as the camera `p` sees it: square to the view, `depth` m in front of it; null when nothing is
 *  drawn. */
export function plant(l: Layer, p: Pose, f: Frame, depth: number): Card | null {
  const card = cardOf(l)
  if (!card) return null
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
export function bake(l: Layer, from: Pose, to: Pose, f: Frame, depth: number): { canvas: HTMLCanvasElement; matrix: Mat; depth: number } | null {
  const s = plant(l, from, f, depth)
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
