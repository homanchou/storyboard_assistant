/**
 * The virtual camera's cards: each of the frame's drawn layers stands in the 3D scene as a flat card, square to the
 * camera the frame was drawn from, at the layer's depth (metres from that camera). Seen through a moved camera, the
 * cards move with true parallax: a far card moves less than a near one, and a turn of the camera turns them in
 * perspective. Taking the shot projects each card's four corners through the new camera and warps the layer there.
 */
import * as THREE from 'three'
import { alphaBox, apply, contentBounds, ctx2d, newCanvas, type Layer } from './doc'
import type { Corners } from './api'

/** A camera in the world: position, rotation, vertical fov (degrees) at the frame's shape. */
export type Pose = { position: THREE.Vector3; quaternion: THREE.Quaternion; vfov: number }
type Frame = { width: number; height: number }

/** A layer as a card: its pixels cut to what it covers (in frame px, past the frame's edges too), and that box. */
export type Card = { layer: Layer; canvas: HTMLCanvasElement; box: { x: number; y: number; w: number; h: number } }

const MAX_SIDE = 4096

/** The layer's content, transformed into frame space, cut to its box; null when it has nothing drawn. */
export function cardOf(l: Layer): Card | null {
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
  return { layer: l, canvas, box: { x: x0, y: y0, w, h } }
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

/** The card's corners in the world (tl, tr, br, bl), standing at `depth` from the camera it was drawn from. */
export function cardCorners(c: Card, from: Pose, f: Frame, depth: number) {
  const { x, y, w, h } = c.box
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => unproject(from, f, px, py, depth))
}

/** Where the card lands in the new camera's frame, or null when it is (partly) behind the camera. */
export function shotCorners(world: THREE.Vector3[], to: Pose, f: Frame): Corners | null {
  const q = world.map((w) => project(to, f, w))
  if (q.some((p) => p.z < 0.01)) return null
  return q.map(({ x, y }) => ({ x, y })) as Corners
}

/** The card's distance in front of the new camera (its centre): the layer's depth in the new frame. */
export function depthFrom(world: THREE.Vector3[], to: Pose, f: Frame) {
  const c = world.reduce((s, w) => s.add(w), new THREE.Vector3()).multiplyScalar(1 / world.length)
  return project(to, f, c).z
}

/** A mesh for the card: a quad through its four world corners, its picture on it, drawn as the layer is (opacity). */
export function cardMesh(c: Card, world: THREE.Vector3[], order: number) {
  const g = new THREE.BufferGeometry()
  const [tl, tr, br, bl] = world
  g.setAttribute('position', new THREE.Float32BufferAttribute([...tl.toArray(), ...tr.toArray(), ...br.toArray(), ...bl.toArray()], 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 0], 2))
  g.setIndex([0, 3, 1, 1, 3, 2])
  const tex = new THREE.CanvasTexture(c.canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: c.layer.opacity, side: THREE.DoubleSide,
    depthWrite: false, toneMapped: false })
  const m = new THREE.Mesh(g, mat)
  m.renderOrder = order
  m.userData.layerId = c.layer.id
  return m
}

/** Move a card's mesh to new corners (its depth changed). */
export function moveMesh(m: THREE.Mesh, world: THREE.Vector3[]) {
  const a = m.geometry.getAttribute('position') as THREE.BufferAttribute
  world.forEach((w, i) => a.setXYZ(i, w.x, w.y, w.z))
  a.needsUpdate = true
  m.geometry.computeBoundingSphere()
}

export function disposeMesh(m: THREE.Mesh) {
  m.geometry.dispose()
  const mat = m.material as THREE.MeshBasicMaterial
  mat.map?.dispose()
  mat.dispose()
}
