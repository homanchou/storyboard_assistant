/**
 * Layers that stand in the scene: a drawn layer as a flat cut-out card in the 3D world, its bottom (the figure's feet)
 * on the floor, turned about its upright axis to face the camera (like an old game's sprites). The layer keeps the
 * picture as it was drawn and where it stands; each view of the scene renders it into the frame afresh from that, so
 * a tumbled camera sees it in true perspective and the picture never goes soft. Painting on it (or moving it) in a
 * later view stands it again from that view.
 */
import * as THREE from 'three'
import { alphaBox, apply, contentBounds, ctx2d, newCanvas, type Layer } from './doc'
import type { Corners, Smart3D, V3 } from './api'
import { warp } from './warp'

/** A camera in the world: position, rotation, vertical fov (degrees) at the frame's shape. */
export type Pose = { position: THREE.Vector3; quaternion: THREE.Quaternion; vfov: number }
type Frame = { width: number; height: number }
/** Where a layer stands: its foot (bottom middle, on the floor; world m) and its card's corners (tl, tr, br, bl) in
 *  metres about the foot: u to the card's right as the camera sees it, v up. `src` is its picture as drawn. */
export type Stand = { foot: V3; quad: [number, number][]; src: HTMLCanvasElement }

const MAX_SIDE = 4096
const UP = new THREE.Vector3(0, 1, 0)
const STEP = 1 // m: what feet are drawn on stands them there when it is no higher than this above the floor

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

/** The card's right (as seen from `eye`) and its normal (toward `eye`, level): it turns about its upright axis. */
export function facing(foot: THREE.Vector3, eye: THREE.Vector3) {
  const n = new THREE.Vector3(eye.x - foot.x, 0, eye.z - foot.z)
  if (n.lengthSq() < 1e-8) n.set(0, 0, 1)
  n.normalize()
  return { n, r: new THREE.Vector3(n.z, 0, -n.x) }
}

/** A standing card's distance along the view at each frame pixel: k / (a x + b y + c) (the plane it stands in, facing
 *  the camera); a pixel whose ray never meets the plane gets a distance <= 0. */
export type Plane = { k: number; a: number; b: number; c: number }
export function depthPlane(s: { foot: V3 }, p: Pose, f: Frame): Plane {
  const foot = new THREE.Vector3(...s.foot)
  const { n } = facing(foot, p.position)
  const m = n.clone().applyQuaternion(p.quaternion.clone().invert()) // (the normal as the camera sees it)
  const { tx, ty } = tans(p, f)
  // a pixel's ray at distance 1 along the view is ((2x/W - 1) tx, (1 - 2y/H) ty, -1); the plane is n . (P - C) = k
  const r = (v: number) => Math.round(v * 1e9) / 1e9
  return { k: r(foot.sub(p.position).dot(n)), a: r((2 * tx * m.x) / f.width), b: r((-2 * ty * m.y) / f.height), c: r(-tx * m.x + ty * m.y - m.z) }
}

/** The card's four corners in the world, facing `eye`. */
export function standCorners(s: { foot: V3; quad: [number, number][] }, eye: THREE.Vector3) {
  const foot = new THREE.Vector3(...s.foot)
  const { r } = facing(foot, eye)
  return s.quad.map(([u, v]) => foot.clone().addScaledVector(r, u).addScaledVector(UP, v))
}

/**
 * Stand a layer in the scene as the camera `p` sees it: its feet (the bottom middle of what is drawn) go where that
 * pixel meets the floor (`floor`: its height), or what they are drawn on when that is low (a step, a platform:
 * `sceneAt` is the scene's distance at a frame pixel, null for the floor or nothing); else at `depth`: above the
 * horizon, no floor known, or the feet drawn over a wall or a tall thing. The card faces the camera; its corners are where the picture's
 * corners reach it. Returns the stand, the layer's depth (the foot's distance along the view) and whether the feet
 * are on the floor, or null when nothing is drawn.
 */
export function anchor(l: Layer, p: Pose, f: Frame, floor: number | undefined, depth: number,
  sceneAt?: (x: number, y: number) => number | null): { stand: Stand; depth: number; floored: boolean } | null {
  const card = cardOf(l)
  if (!card) return null
  const { x, y, w, h } = card.box
  const C = p.position
  const fx = x + w / 2, fy = y + h
  const dir = unproject(p, f, fx, fy, 1).sub(C)
  let foot: THREE.Vector3 | null = null
  if (floor !== undefined) {
    const under = sceneAt?.(fx, Math.max(0, Math.min(f.height - 1, fy - 1))) ?? null
    if (under !== null) { // drawn over something: stood on it when it is low (a step, a platform, a rug), else not
      const on = unproject(p, f, fx, fy, under)
      if (on.y - floor < STEP) foot = on
    } else if (dir.y < -1e-4) { // over the floor (or nothing): where the ray meets it
      const t = (floor - C.y) / dir.y
      if (t > 0.05 && t < 500) foot = C.clone().addScaledVector(dir, t)
    }
  }
  const floored = !!foot
  if (!foot) foot = unproject(p, f, fx, fy, depth)
  const { n, r } = facing(foot, C)
  const quad = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => {
    const d = unproject(p, f, px, py, 1).sub(C)
    const den = d.dot(n)
    // the plane through the foot facing the camera: where the corner's ray meets it (or, seen edge-on, at the foot's distance)
    const t = Math.abs(den) > 1e-6 ? foot!.clone().sub(C).dot(n) / den : project(p, f, foot!).z
    const P = C.clone().addScaledVector(d, Math.max(0.01, t)).sub(foot!)
    return [P.dot(r), P.y] as [number, number]
  })
  return { stand: { foot: foot.toArray() as V3, quad, src: card.canvas }, depth: project(p, f, foot).z, floored }
}

/** The layer as the camera `p` sees it: its picture warped onto the frame (null: the card is behind the camera), and
 *  its depth (the foot's). */
export function render(s: Stand, p: Pose, f: Frame): { canvas: HTMLCanvasElement | null; depth: number } {
  const foot = new THREE.Vector3(...s.foot)
  const depth = Math.max(0.01, project(p, f, foot).z)
  const q = standCorners(s, p.position).map((w) => project(p, f, w))
  if (q.some((c) => c.z < 0.01)) return { canvas: null, depth }
  return { canvas: warp(s.src, q.map(({ x, y }) => ({ x, y })) as Corners, f.width, f.height), depth }
}

/** The stand moved along the floor (toward or away from the camera, level) so that its foot is `depth` along the
 *  view; null when the camera looks straight down at it (no along-the-floor to move in). */
export function slide(s: Stand, p: Pose, depth: number): Stand | null {
  const foot = new THREE.Vector3(...s.foot)
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(p.quaternion)
  const base = new THREE.Vector3(p.position.x, foot.y, p.position.z)
  const h = foot.clone().sub(base)
  h.y = 0
  if (h.lengthSq() < 1e-8) h.set(fwd.x, 0, fwd.z)
  if (h.lengthSq() < 1e-8) return null
  h.normalize()
  const k = h.dot(fwd)
  if (k < 0.05) return null
  const t = (depth - base.clone().sub(p.position).dot(fwd)) / k
  if (t <= 0.05) return null
  return { ...s, foot: base.addScaledVector(h, t).toArray() as V3 }
}
