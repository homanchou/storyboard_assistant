/**
 * Characters: a project asset that is a person's size and colour, and in a frame a stand-in for them: a low-poly head
 * on a peg, tinted in the character's colour, standing on the smart scene's floor. Purposely crude (a reference for
 * perspective, scale and proportion, never a pose to trace). The frame's camera sees it as it sees the set, so it is
 * the right size wherever it stands; moving it only moves it on the floor.
 *   A character layer is drawn on through layers nested inside it (they take its distance from the camera); a tone
 * fill of those lines (toneFill) is its own nested layer.
 */
import * as THREE from 'three'
import type { CharSpec, SmartChar, SmartProp, Stance, V3 } from './api'
import { project, unproject, type Pose } from './cards'
import { ctx2d, newCanvas } from './doc'

export const DEFAULT_CHAR: CharSpec = { height: 1.7, color: '#d9895f', heads: 7.5, shoulders: 0.26, taper: 0, marks: { eye: false, front: false, hip: false } }
/** New characters' colours, in turn (one not yet used first). */
export const CHAR_COLORS = ['#d9895f', '#5f9bd9', '#7cc46a', '#c46ab8', '#d9c35f', '#5fc9c0', '#d95f6e', '#8f7cd9']

/** How tall the stand-in is in each stance: the top of the head, as a share of the standing height. */
export const STANCES: { id: Stance; label: string; k: number; hint: string }[] = [
  { id: 'stand', label: 'Stand', k: 1, hint: 'Standing or walking' },
  { id: 'sit', label: 'Sit', k: 0.77, hint: 'Sitting on a chair' },
  { id: 'kneel', label: 'Kneel', k: 0.72, hint: 'Kneeling upright' },
  { id: 'crouch', label: 'Crouch', k: 0.6, hint: 'Crouching, or sitting on the heels' },
  { id: 'floor', label: 'On floor', k: 0.53, hint: 'Sitting on the floor' },
]
export const stanceK = (s: Stance | undefined) => STANCES.find((x) => x.id === s)?.k ?? 1

type Frame = { width: number; height: number }

/** The stand-in, feet at the origin, facing +z. */
function peg(spec: CharSpec, stance: Stance) {
  const H = spec.height, top = H * stanceK(stance)
  const hh = H / spec.heads // the head's height
  const col = new THREE.Color(spec.color)
  const mat = new THREE.MeshLambertMaterial({ color: col, flatShading: true })
  const edge = new THREE.LineBasicMaterial({ color: col.clone().multiplyScalar(0.55) })
  const ink = new THREE.LineBasicMaterial({ color: 0x1d1d1d })
  const g = new THREE.Group()
  const add = (geo: THREE.BufferGeometry, at: THREE.Vector3, scale?: THREE.Vector3) => {
    const m = new THREE.Mesh(geo, mat)
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), edge)
    for (const o of [m, e]) { o.position.copy(at); if (scale) o.scale.copy(scale) }
    g.add(m, e)
  }
  // the head: a few-sided ball, taller than wide
  const rx = hh * 0.38, ry = hh * 0.5, rz = hh * 0.44, cy = top - ry
  add(new THREE.SphereGeometry(1, 8, 6), new THREE.Vector3(0, cy, 0), new THREE.Vector3(rx, ry, rz))
  // the neck, then the peg: shoulders wide, down to the floor, narrowing (to a point by default)
  const ySh = Math.max(top * 0.2, top - hh * 1.35)
  add(new THREE.CylinderGeometry(hh * 0.13, hh * 0.15, hh * 0.45, 5), new THREE.Vector3(0, top - hh * 1.12, 0))
  const hw = (spec.shoulders * H) / 2, hd = hw * 0.55, tp = Math.max(0.002, spec.taper)
  const body = new THREE.CylinderGeometry(hw * Math.SQRT2, hw * Math.SQRT2 * tp, ySh, 4, 1)
  body.rotateY(Math.PI / 4)
  body.scale(1, 1, hd / hw)
  add(body, new THREE.Vector3(0, ySh / 2, 0))
  // landmarks (off unless asked for: they can steer the drawing)
  const at = (y: number) => { const f = tp + (1 - tp) * Math.max(0, y) / ySh; return { w: hw * f, d: hd * f } }
  if (spec.marks?.eye) {
    const pts = Array.from({ length: 18 }, (_, i) => { const a = (i / 18) * Math.PI * 2; return new THREE.Vector3(Math.sin(a) * rx * 1.03, cy, Math.cos(a) * rz * 1.03) })
    g.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), ink))
  }
  if (spec.marks?.hip) {
    const y = Math.max(0.02, ySh - 0.29 * H), s = at(y), k = 1.02
    const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => new THREE.Vector3(a * s.w * k, y, b * s.d * k))
    g.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), ink))
  }
  if (spec.marks?.front) {
    const s0 = at(ySh), s1 = at(0)
    const head = Array.from({ length: 9 }, (_, i) => { const a = -Math.PI / 2 + (i / 8) * Math.PI; return new THREE.Vector3(0, cy + Math.sin(-a) * ry * 1.02, Math.cos(a) * rz * 1.03) })
    g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(head), ink))
    g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, ySh, s0.d * 1.02), new THREE.Vector3(0, 0, s1.d * 1.02)]), ink))
  }
  return g
}

function dispose(o: THREE.Object3D) {
  o.traverse((x) => {
    const m = x as THREE.Mesh
    m.geometry?.dispose()
    const mt = m.material as THREE.Material | THREE.Material[] | undefined
    if (Array.isArray(mt)) mt.forEach((y) => y.dispose()); else mt?.dispose()
  })
}

let R: THREE.WebGLRenderer | null = null
/** One small GL context for every stand-in picture (they are rendered one at a time). */
function renderer(w: number, h: number) {
  if (!R) {
    R = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), alpha: true, antialias: true, preserveDrawingBuffer: true })
    R.setPixelRatio(1)
  }
  R.setSize(w, h, false)
  return R
}

function lit(scene: THREE.Scene, cam: THREE.Camera, at: THREE.Vector3) {
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8478, 1.5))
  const key = new THREE.DirectionalLight(0xffffff, 1.6)
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion)
  key.position.copy(cam.position).addScaledVector(right, -3).add(new THREE.Vector3(0, 4, 0))
  key.target.position.copy(at)
  scene.add(key, key.target)
}

/** A character's or a prop's stand-in where it stands: its origin at its feet (the middle of its base), turned by its
 *  yaw (facing the camera when it has none). */
export function standIn(sm: SmartChar | SmartProp, cam: Pose) {
  const g = sm.kind === 'char' ? peg(sm.spec, sm.stance) : propBox(sm)
  g.position.set(...sm.pos)
  g.rotation.y = sm.yaw ?? Math.atan2(cam.position.x - sm.pos[0], cam.position.z - sm.pos[2])
  return g
}

/** The stand-in as the frame's camera sees it (frame size, clear around it), and how far from the camera it stands
 *  (m along the view: the scene hides it where the scene is nearer). */
export function renderChar(sm: SmartChar, cam: Pose, f: Frame) {
  const camera = new THREE.PerspectiveCamera(cam.vfov, f.width / f.height, 0.02, 3000)
  camera.position.copy(cam.position)
  camera.quaternion.copy(cam.quaternion)
  camera.updateMatrixWorld()
  const scene = new THREE.Scene()
  const g = standIn(sm, cam)
  scene.add(g)
  lit(scene, camera, g.position)
  const r = renderer(f.width, f.height)
  r.setClearColor(0x000000, 0)
  r.render(scene, camera)
  const canvas = newCanvas(f.width, f.height)
  ctx2d(canvas).drawImage(r.domElement, 0, 0)
  dispose(g)
  return { canvas, depth: charDepth(sm, cam, f) }
}

/** How far in front of the camera the stand-in's middle is (m). */
export function charDepth(sm: SmartChar | SmartProp, cam: Pose, f: Frame) {
  const top = sm.kind === 'char' ? sm.spec.height * stanceK(sm.stance) : sm.size[2]
  const z = project(cam, f, new THREE.Vector3(sm.pos[0], sm.pos[1] + top * 0.55, sm.pos[2])).z
  return Math.round(Math.max(0.1, z) * 100) / 100
}

/** Where the stand-in's feet (a prop's base) are in the frame (px). */
export const feetAt = (sm: { pos: V3 }, cam: Pose, f: Frame) => project(cam, f, new THREE.Vector3(...sm.pos))

/** A prop's placeholder: a see-through box (w, d, h), its base on the floor, facing the camera. */
function propBox(sm: SmartProp) {
  const [w, d, h] = sm.size
  const geo = new THREE.BoxGeometry(w, h, d)
  geo.translate(0, h / 2, 0)
  const g = new THREE.Group()
  g.add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0x9aa3ad, transparent: true, opacity: 0.35, depthWrite: false })))
  g.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0x3b4048 })))
  return g
}

/** A character's or a prop's picture as the frame's camera sees it, and its distance (m). */
export function renderAnchor(sm: SmartChar | SmartProp, cam: Pose, f: Frame) {
  if (sm.kind === 'char') return renderChar(sm, cam, f)
  const camera = new THREE.PerspectiveCamera(cam.vfov, f.width / f.height, 0.02, 3000)
  camera.position.copy(cam.position)
  camera.quaternion.copy(cam.quaternion)
  camera.updateMatrixWorld()
  const scene = new THREE.Scene()
  const g = standIn(sm, cam)
  scene.add(g)
  lit(scene, camera, g.position)
  const r = renderer(f.width, f.height)
  r.setClearColor(0x000000, 0)
  r.render(scene, camera)
  const canvas = newCanvas(f.width, f.height)
  ctx2d(canvas).drawImage(r.domElement, 0, 0)
  dispose(g)
  return { canvas, depth: charDepth(sm, cam, f) }
}

/** The floor (at height `ground`) under a point of the frame; null above the horizon or very far off. */
export function floorAt(cam: Pose, f: Frame, x: number, y: number, ground: number): V3 | null {
  const a = cam.position, d = unproject(cam, f, x, y, 1).sub(a)
  if (d.y > -1e-6) return null
  const t = (ground - a.y) / d.y
  if (t <= 0) return null
  const p = a.clone().addScaledVector(d, t)
  if (p.distanceTo(a) > 400) return null
  return [p.x, ground, p.z]
}

/** The level at height h (m) under or over a point of the frame (a stand-in up in the air slides on it); null when the
 *  ray runs level with it, behind the camera or very far off. */
export function levelAt(cam: Pose, f: Frame, x: number, y: number, h: number): V3 | null {
  const a = cam.position, d = unproject(cam, f, x, y, 1).sub(a)
  if (Math.abs(d.y) < 1e-6) return null
  const t = (h - a.y) / d.y
  if (t <= 0) return null
  const p = a.clone().addScaledVector(d, t)
  if (p.distanceTo(a) > 400) return null
  return [p.x, h, p.z]
}
/** The height on the upright line through `at` that the ray through frame point (x, y) passes nearest (lifting a
 *  stand-in straight up or down); null when the ray runs along the line. */
export function liftAt(cam: Pose, f: Frame, x: number, y: number, at: V3): number | null {
  const a = cam.position, d = unproject(cam, f, x, y, 1).sub(a).normalize()
  const w = a.clone().sub(new THREE.Vector3(...at))
  const b = d.y, den = 1 - b * b
  if (den < 1e-6) return null
  return at[1] + (w.y - b * d.dot(w)) / den
}

/** A spot on the floor straight ahead of the camera, `dist` m away (where a character goes when dropped above the
 *  horizon). */
export function floorAhead(cam: Pose, ground: number, dist: number): V3 {
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion)
  fwd.y = 0
  if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1)
  fwd.normalize()
  return [cam.position.x + fwd.x * dist, ground, cam.position.z + fwd.z * dist]
}

/** The character's tile: its stand-in, standing, from a little to the side, on paper. */
export function charTile(spec: CharSpec, size = 256): string {
  const H = spec.height
  const camera = new THREE.PerspectiveCamera(28, 1, 0.02, 100)
  const dist = (H * 1.25) / (2 * Math.tan(THREE.MathUtils.degToRad(14)))
  camera.position.set(dist * 0.42, H * 0.62, dist * 0.9)
  camera.lookAt(0, H * 0.5, 0)
  camera.updateMatrixWorld()
  const scene = new THREE.Scene()
  const g = peg(spec, 'stand')
  g.rotation.y = 0.35
  scene.add(g)
  lit(scene, camera, new THREE.Vector3(0, H / 2, 0))
  const r = renderer(size, size)
  r.setClearColor(0xf3f1ec, 1)
  r.render(scene, camera)
  const c = newCanvas(size, size)
  ctx2d(c).drawImage(r.domElement, 0, 0)
  dispose(g)
  return c.toDataURL('image/png')
}

// --- tone fill: the inside of the drawn lines, in the character's colour ----------------------------------------------

/** Any of `m` within r px (a square), as a new mask. */
function dilate(m: Uint8Array, w: number, h: number, r: number) {
  const tmp = new Uint8Array(m.length), out = new Uint8Array(m.length)
  for (let y = 0; y < h; y++) { // rows: a running count of set pixels in the window
    let n = 0
    const row = y * w
    for (let x = 0; x < Math.min(w, r); x++) n += m[row + x]
    for (let x = 0; x < w; x++) {
      if (x + r < w) n += m[row + x + r]
      if (x - r - 1 >= 0) n -= m[row + x - r - 1]
      tmp[row + x] = n > 0 ? 1 : 0
    }
  }
  for (let x = 0; x < w; x++) {
    let n = 0
    for (let y = 0; y < Math.min(h, r); y++) n += tmp[y * w + x]
    for (let y = 0; y < h; y++) {
      if (y + r < h) n += tmp[(y + r) * w + x]
      if (y - r - 1 >= 0) n -= tmp[(y - r - 1) * w + x]
      out[y * w + x] = n > 0 ? 1 : 0
    }
  }
  return out
}

/** The shapes the lines close (small gaps bridged), filled flat in `color`, tucked under the lines: frame size, clear
 *  elsewhere; null when the lines close no shape. Only the lines decide it. */
export function toneFill(lines: HTMLCanvasElement, color: string, gap = 4) {
  const w = lines.width, h = lines.height
  const px = ctx2d(lines).getImageData(0, 0, w, h).data
  const ink = new Uint8Array(w * h)
  let inked = 0
  for (let i = 0; i < ink.length; i++) if (px[i * 4 + 3] > 40) { ink[i] = 1; inked++ }
  if (!inked) return null
  const wall = dilate(ink, w, h, gap)
  // outside: everything reachable from the frame's edge without crossing a (thickened) line
  const out = new Uint8Array(w * h), stack: number[] = []
  const seed = (i: number) => { if (!wall[i] && !out[i]) { out[i] = 1; stack.push(i) } }
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x) }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1) }
  while (stack.length) {
    const i = stack.pop()!, x = i % w
    if (x > 0) seed(i - 1)
    if (x < w - 1) seed(i + 1)
    if (i >= w) seed(i - w)
    if (i < w * (h - 1)) seed(i + w)
  }
  // inside, shrunk back by the gap (the thickening grew it past the lines' outer edge)
  const fill = dilate(out, w, h, gap)
  let holes = 0 // (filled, and not under a line: what the lines enclose)
  for (let i = 0; i < fill.length; i++) { fill[i] = fill[i] ? 0 : 1; if (fill[i] && !ink[i]) holes++ }
  if (holes < Math.max(150, w * h * 0.0002)) return null // (nothing closed: only the lines themselves)
  const c = newCanvas(w, h), x = ctx2d(c), img = x.createImageData(w, h)
  const hex = /^#[0-9a-f]{6}$/i.test(color) ? color : '#808080' // (as picked: no colour management on a flat fill)
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  for (let i = 0; i < fill.length; i++) if (fill[i]) { const j = i * 4; img.data[j] = r; img.data[j + 1] = g; img.data[j + 2] = b; img.data[j + 3] = 255 }
  x.putImageData(img, 0, 0)
  return c
}

/** A small GLB of a plain floor (16 m square at height 0): the project's default smart scene, so every frame has a
 *  floor and a camera for its characters. (The board look's grid has 1 m squares on a floor this size, and goes on
 *  over the paper past its edge.) */
export async function gridGlb(): Promise<ArrayBuffer> {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js')
  const geo = new THREE.PlaneGeometry(16, 16)
  geo.rotateX(-Math.PI / 2)
  const floor = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xe8e6e0, roughness: 1 }))
  floor.name = 'Floor'
  const scene = new THREE.Scene()
  scene.add(floor)
  const out = await new GLTFExporter().parseAsync(scene, { binary: true })
  geo.dispose()
  return out as ArrayBuffer
}
