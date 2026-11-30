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
import { toneMask } from './tonemask'

export const DEFAULT_CHAR: CharSpec = { height: 1.7, color: '#d9895f', heads: 7.5, shoulders: 0.26, taper: 0, marks: { eye: false, front: false, hip: false } }
/** New characters' colours, in turn (one not yet used first). */
export const CHAR_COLORS = ['#d9895f', '#5f9bd9', '#7cc46a', '#c46ab8', '#d9c35f', '#5fc9c0', '#d95f6e', '#8f7cd9']

/** The stances of a character's stand-in (its panel's buttons, in order). */
export const STANCES: { id: Stance; label: string; hint: string }[] = [
  { id: 'stand', label: 'Stand', hint: 'Standing or walking' },
  { id: 'sit', label: 'Sit', hint: 'Sitting: bent at the hips and the knees, as on a chair' },
  { id: 'kneel', label: 'Kneel', hint: 'Kneeling, leaning a little forward' },
  { id: 'crouch', label: 'Crouch', hint: 'Crouching low, leaning forward' },
  { id: 'lie', label: 'Lying', hint: 'Lying face down, as for a push-up' },
]
/** A stance as the stand-in takes it (an older frame's 'On floor': sitting). */
export const stanceOf = (s: Stance | undefined): Stance => (s === 'floor' ? 'sit' : s && STANCES.some((x) => x.id === s) ? s : 'stand')

const DEG = Math.PI / 180
/** Each stance's lean of the shins, the thighs and the body above the hips (radians from upright; +: toward the front),
 *  from the feet up. */
const POSES: Record<string, [number, number, number]> = {
  stand: [0, 0, 0], lie: [0, 0, 0],
  sit: [0, -90 * DEG, 3 * DEG], // (shins down, thighs level back to the hips, as on a chair nobody drew)
  kneel: [90 * DEG, 0, 15 * DEG], // (shins along the floor, thighs up, leaning forward a little)
  crouch: [40 * DEG, -105 * DEG, 35 * DEG], // (knees forward, hips down behind them, leaning well forward)
}

type Frame = { width: number; height: number }

/** The stand-in in its stance, facing +z, its origin on the floor under its hips (a standing one: at its feet). The
 *  body is the old peg broken at the hips and the knees: its width at each height is what the standing peg has there. */
function peg(spec: CharSpec, stance: Stance) {
  const st = stanceOf(stance)
  const H = spec.height
  const hh = H / spec.heads // the head's height
  const col = new THREE.Color(spec.color)
  const mat = new THREE.MeshLambertMaterial({ color: col, flatShading: true })
  const edge = new THREE.LineBasicMaterial({ color: col.clone().multiplyScalar(0.55) })
  const ink = new THREE.LineBasicMaterial({ color: 0x1d1d1d })
  const g = new THREE.Group(), body = new THREE.Group()
  g.add(body)
  const add = (to: THREE.Object3D, geo: THREE.BufferGeometry, at?: THREE.Vector3, scale?: THREE.Vector3) => {
    const m = new THREE.Mesh(geo, mat)
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), edge)
    for (const o of [m, e]) { if (at) o.position.copy(at); if (scale) o.scale.copy(scale) }
    to.add(m, e)
  }
  const line = (to: THREE.Object3D, pts: THREE.Vector3[], loop = false) =>
    to.add(new (loop ? THREE.LineLoop : THREE.Line)(new THREE.BufferGeometry().setFromPoints(pts), ink))
  // heights on the standing figure: the head over the shoulders with a gap where the neck goes (no neck drawn), the
  // hips, the knees
  const rx = hh * 0.38, ry = hh * 0.5, rz = hh * 0.44, cy = H - ry
  const ySh = H - ry * 2 - hh * 0.12, yHip = H * 0.5, yKnee = H * 0.27, yMark = Math.max(0.02, ySh - 0.29 * H)
  const hw = (spec.shoulders * H) / 2, hd = hw * 0.55, tp = Math.max(0.002, spec.taper)
  const bent = st !== 'stand' && st !== 'lie'
  const wAt = (y: number, leg: boolean) => { const f = tp + (1 - tp) * Math.max(0, y) / ySh; return bent && leg ? Math.max(f, 0.3) : f } // (× the shoulders; bent legs: blocks)
  const [a1, a2, a3] = POSES[st]
  // the pieces, each over a stretch of the standing height; pieces at the same lean are one
  const segs: { y0: number; y1: number; a: number; at: THREE.Vector3 }[] = []
  for (const x of [{ y0: 0, y1: yKnee, a: a1 }, { y0: yKnee, y1: yHip, a: a2 }, { y0: yHip, y1: ySh, a: a3 }]) {
    const last = segs.at(-1)
    if (last && Math.abs(last.a - x.a) < 1e-6) last.y1 = x.y1
    else segs.push({ ...x, at: new THREE.Vector3() })
  }
  const joint = new THREE.Vector3()
  for (const sg of segs) {
    sg.at.copy(joint)
    const len = sg.y1 - sg.y0, leg = sg.y1 <= yHip + 1e-6
    const part = new THREE.Group()
    part.position.copy(joint)
    part.rotation.x = sg.a
    body.add(part)
    const wb = wAt(sg.y0, leg), wt = wAt(sg.y1, leg)
    const geo = new THREE.CylinderGeometry(hw * Math.SQRT2 * wt, hw * Math.SQRT2 * wb, len, 4, 1)
    geo.rotateY(Math.PI / 4)
    geo.scale(1, 1, hd / hw)
    geo.translate(0, len / 2, 0)
    add(part, geo)
    // landmarks (off unless asked for: they can steer the drawing)
    if (spec.marks?.hip && yMark >= sg.y0 && yMark <= sg.y1) {
      const f = wAt(yMark, leg), y = yMark - sg.y0, k = 1.02
      line(part, [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => new THREE.Vector3(a * hw * f * k, y, b * hd * f * k)), true)
    }
    if (spec.marks?.front) line(part, [new THREE.Vector3(0, 0, hd * wb * 1.02), new THREE.Vector3(0, len, hd * wt * 1.02)])
    joint.add(new THREE.Vector3(0, Math.cos(sg.a), Math.sin(sg.a)).multiplyScalar(len))
  }
  // the head, on the shoulders, leaning with the body
  const head = new THREE.Group()
  head.position.copy(joint)
  head.rotation.x = a3
  body.add(head)
  const hy = cy - ySh
  add(head, new THREE.SphereGeometry(1, 8, 6), new THREE.Vector3(0, hy, 0), new THREE.Vector3(rx, ry, rz))
  if (spec.marks?.eye)
    line(head, Array.from({ length: 18 }, (_, i) => { const a = (i / 18) * Math.PI * 2; return new THREE.Vector3(Math.sin(a) * rx * 1.03, hy, Math.cos(a) * rz * 1.03) }), true)
  if (spec.marks?.front)
    line(head, Array.from({ length: 9 }, (_, i) => { const a = -Math.PI / 2 + (i / 8) * Math.PI; return new THREE.Vector3(0, hy + Math.sin(-a) * ry * 1.02, Math.cos(a) * rz * 1.03) }))
  // lying: the standing figure tipped onto its front, head forward; then on the floor, the hips over the origin
  if (st === 'lie') body.rotation.x = Math.PI / 2
  body.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(body)
  const hs = segs.find((x) => yHip >= x.y0 - 1e-6 && yHip <= x.y1 + 1e-6)!
  const hip = hs.at.clone().add(new THREE.Vector3(0, Math.cos(hs.a), Math.sin(hs.a)).multiplyScalar(yHip - hs.y0)).applyEuler(body.rotation)
  body.position.set(0, -box.min.y, -hip.z)
  return g
}

const mids = new Map<string, THREE.Vector3>()
/** The point of the stand-in its distance is taken at, from its origin (not yet turned): over the middle of its box,
 *  a little above half its height. */
function pegMid(spec: CharSpec, stance: Stance) {
  const k = JSON.stringify([spec.height, spec.heads, spec.shoulders, spec.taper, stanceOf(stance)])
  let m = mids.get(k)
  if (!m) {
    const g = peg({ ...spec, marks: { eye: false, front: false, hip: false } }, stance)
    g.updateMatrixWorld(true)
    const b = new THREE.Box3().setFromObject(g), c = b.getCenter(new THREE.Vector3())
    m = new THREE.Vector3(c.x, b.min.y + (b.max.y - b.min.y) * 0.55, c.z)
    dispose(g)
    mids.set(k, m)
  }
  return m.clone()
}

/** How a character or a prop is turned: its yaw (else facing the camera), then its tilt. */
export const turnOf = (sm: { pos: V3; yaw?: number; tilt?: [number, number] }, cam: Pose) =>
  new THREE.Euler(sm.tilt?.[0] ?? 0, sm.yaw ?? Math.atan2(cam.position.x - sm.pos[0], cam.position.z - sm.pos[2]), sm.tilt?.[1] ?? 0, 'YXZ')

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
  g.rotation.copy(turnOf(sm, cam))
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
  const m = sm.kind === 'char' ? pegMid(sm.spec, sm.stance) : new THREE.Vector3(0, sm.size[2] * 0.55, 0)
  const z = project(cam, f, m.applyEuler(turnOf(sm, cam)).add(new THREE.Vector3(...sm.pos))).z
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

/** The shapes the lines close (small gaps bridged), filled flat in `color`, tucked under the lines: frame size, clear
 *  elsewhere; null when the lines close no shape. Only the lines decide it; a big gap they close off between parts (a
 *  hand on the hip) stays empty (tonemask.ts). */
export function toneFill(lines: HTMLCanvasElement, color: string, gap = 4) {
  const w = lines.width, h = lines.height
  const px = ctx2d(lines).getImageData(0, 0, w, h).data
  const ink = new Uint8Array(w * h)
  for (let i = 0; i < ink.length; i++) if (px[i * 4 + 3] > 40) ink[i] = 1
  const fill = toneMask(ink, w, h, gap)
  if (!fill) return null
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
