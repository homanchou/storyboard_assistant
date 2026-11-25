/**
 * The 3D view of a 3D asset (a GLB): the scene at its own size (glTF is in metres), a camera the artist drives, and the
 * look a shot is taken in (as the file is, or Board style: grey tones and drawn edges, a GPU pass so it is instant).
 *
 * The camera is a rig (orbit around a target: yaw, pitch, distance) with the crew's moves on top (camMoves.ts), and a
 * lens in mm. `cameraPose` turns that into a world pose; a shot keeps both, so later work can place the frame's camera
 * (and the frame's characters as sprites) in the same scene.
 *
 * The view shows more than the shot: the shot is the frame-shaped border in the middle (`border()`); the rest is
 * context. Mouse: Maya (Alt optional: left tumble, middle pan, right dolly) or Blender (middle orbit, Shift+middle pan,
 * Ctrl+middle or wheel zoom; Alt+left orbits too). A left click picks an object; the gizmo moves, turns or scales it.
 *
 * Edits (hidden, moved, turned, scaled, opacity) are kept by each object's path in the file's scene (child indices from
 * the root), so they can be stored with a layer and applied again to the same file, or baked into a new GLB.
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { NO_MOVE, type CamMoves } from './camMoves'
import type { CamRig, NodeEdit, SceneEdits, StyleJson, V3 } from './api'

export type NavStyle = 'maya' | 'blender'
export type GizmoMode = 'translate' | 'rotate' | 'scale'
export const DEFAULT_STYLE: StyleJson = { sketch: true, lines: 60, tone: 30 }
export const STUDIO_LIGHTS = [
  { key: 'studio-sky', name: 'Studio: sky light' },
  { key: 'studio-head', name: 'Studio: light at the camera' },
]

/** A node of the file's scene, for the object list. */
export type SceneNode = { path: string; name: string; kind: 'mesh' | 'group' | 'light' | 'other'; depth: number; children: number }

type Rig = { yaw: number; pitch: number; dist: number; target: THREE.Vector3 }
const d2r = THREE.MathUtils.degToRad

/** Lens in mm (full-frame equivalent, 36 mm wide) to a vertical field of view in degrees, at an aspect. */
export const vfovFor = (mm: number, aspect: number) => {
  const hfov = 2 * Math.atan(36 / (2 * mm))
  return (2 * Math.atan(Math.tan(hfov / 2) / aspect) * 180) / Math.PI
}

/** The camera's world pose for a rig, the moves on top, and a lens: position, rotation (quaternion), vertical fov
 *  at `aspect`. Shared by the 3D window and (later) anything that places this camera elsewhere. */
export function cameraPose(r: CamRig, m: CamMoves, lens: number, aspect: number) {
  const target = new THREE.Vector3(...r.target)
  const yaw = r.yaw + d2r(m.arc), pitch = THREE.MathUtils.clamp(r.pitch + d2r(m.crane), -1.55, 1.55)
  const dir = new THREE.Vector3(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw))
  const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
  const position = target.clone().addScaledVector(dir, r.dist)
    .addScaledVector(right, m.truck).add(new THREE.Vector3(0, m.pedestal, 0)).addScaledVector(dir, -m.dolly)
  const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch + d2r(m.tilt), yaw - d2r(m.pan), -d2r(m.roll), 'YXZ'))
  return { position, quaternion, vfov: vfovFor(lens * m.zoom, aspect) }
}

// --- the Board style pass: grey tones, edges from the picture and from depth, far things fade to paper -------------------
const STYLE_VERT = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`
const STYLE_FRAG = `
uniform sampler2D tColor; uniform sampler2D tDepth; uniform vec2 texel; uniform float near; uniform float far;
uniform float sketch; uniform float lines; uniform float tone; uniform float focus; uniform vec3 paper;
varying vec2 vUv;
float lum(vec2 uv) { vec4 c = texture2D(tColor, uv); return mix(1.0, dot(c.rgb, vec3(0.299, 0.587, 0.114)), c.a); }
float viewZ(vec2 uv) { float d = texture2D(tDepth, uv).x; float z = d * 2.0 - 1.0; return 2.0 * near * far / (far + near - z * (far - near)); }
float ldep(vec2 uv) { return log(viewZ(uv)); }
void main() {
  vec4 c = texture2D(tColor, vUv);
  if (sketch < 0.5) { gl_FragColor = vec4(mix(paper, c.rgb, c.a), 1.0); return; }
  vec2 t = texel;
  float tl = lum(vUv + vec2(-t.x, t.y)), tc = lum(vUv + vec2(0.0, t.y)), tr = lum(vUv + vec2(t.x, t.y));
  float ml = lum(vUv + vec2(-t.x, 0.0)), mr = lum(vUv + vec2(t.x, 0.0));
  float bl = lum(vUv - t), bc = lum(vUv - vec2(0.0, t.y)), br = lum(vUv + vec2(t.x, -t.y));
  float gx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl), gy = (tl + 2.0 * tc + tr) - (bl + 2.0 * bc + br);
  float e = length(vec2(gx, gy));
  float dl = ldep(vUv + vec2(-t.x, 0.0)), dr = ldep(vUv + vec2(t.x, 0.0)), du = ldep(vUv + vec2(0.0, t.y)), dd = ldep(vUv - vec2(0.0, t.y));
  float de = max(abs(dr - dl), abs(du - dd));
  float bg = step(0.9999, texture2D(tDepth, vUv).x);
  float k = lines / 100.0;
  float ink = clamp(smoothstep(0.25, 0.9, e) * k + smoothstep(0.02, 0.08, de) * (0.4 + 0.6 * k), 0.0, 1.0);
  float g = lum(vUv);
  g = mix(g, 1.0, tone / 100.0 * 0.8); // lighter overall: a drawing's tones, not a photo's
  float far01 = clamp((log(viewZ(vUv)) - log(focus)) / 2.5, 0.0, 1.0);
  g = mix(g, 1.0, far01 * 0.55 * (1.0 - bg)); // depth: far things fade towards the paper
  g = mix(g, 1.0, bg);
  float v = g * (1.0 - 0.85 * ink);
  gl_FragColor = vec4(mix(paper, vec3(v), 1.0 - bg * (1.0 - ink)), 1.0);
}`

function makeTarget(w: number, h: number) {
  const rt = new THREE.WebGLRenderTarget(w, h, { samples: 0 })
  rt.texture.colorSpace = THREE.SRGBColorSpace
  rt.depthTexture = new THREE.DepthTexture(w, h)
  rt.depthTexture.type = THREE.UnsignedIntType
  return rt
}

// --- the view ------------------------------------------------------------------------------------------------------------
export class View3D {
  readonly renderer: THREE.WebGLRenderer
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera(30, 1, 0.01, 1000)
  root: THREE.Group | null = null // the file's scene
  readonly extras = new THREE.Group() // things placed beside the file's scene (later: the frame's characters as sprites)
  private sky = new THREE.HemisphereLight(0xffffff, 0x8a8478, 1.4)
  private head = new THREE.DirectionalLight(0xffffff, 1.6)
  private grid = new THREE.GridHelper(10, 10, 0x8a8f98, 0x5c6068)
  private box = new THREE.Box3Helper(new THREE.Box3(), 0x3da5ff)
  private gizmo: TransformControls
  private rt: THREE.WebGLRenderTarget
  private quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  private quadScene = new THREE.Scene()
  private overlay = new THREE.Scene() // the gizmo and the selection box: drawn over the styled picture, never in a shot
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private bounds = new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 2, 1))
  rig: Rig = { yaw: 0.65, pitch: 0.3, dist: 5, target: new THREE.Vector3(0, 1, 0) }
  moves: CamMoves = { ...NO_MOVE }
  lens = 35
  aspect = 16 / 9 // the frame's shape (the shot)
  style: StyleJson = { ...DEFAULT_STYLE }
  showGrid = true
  selected: THREE.Object3D | null = null
  onChange: () => void = () => {} // the camera, selection or an object changed (for the panel)
  private size = { w: 1, h: 1 }
  private queued = 0
  private dragging = false // the gizmo is being dragged

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true })
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.sky.userData.lightKey = 'studio-sky'
    this.head.userData.lightKey = 'studio-head'
    this.head.position.set(-1, 1.5, 0.5)
    this.camera.add(this.head)
    this.scene.add(this.sky, this.camera, this.grid, this.extras)
    this.overlay.add(this.box)
    this.box.visible = false
    this.gizmo = new TransformControls(this.camera, canvas)
    this.gizmo.setSpace('local')
    this.gizmo.addEventListener('change', () => this.draw())
    this.gizmo.addEventListener('dragging-changed', (e) => {
      this.dragging = !!(e as unknown as { value: boolean }).value
      if (!this.dragging) { this.updateBox(); this.onChange() }
    })
    this.overlay.add(this.gizmo.getHelper())
    this.rt = makeTarget(2, 2)
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      vertexShader: STYLE_VERT, fragmentShader: STYLE_FRAG, depthTest: false, depthWrite: false,
      uniforms: { tColor: { value: null }, tDepth: { value: null }, texel: { value: new THREE.Vector2() }, near: { value: 0.1 },
        far: { value: 100 }, sketch: { value: 1 }, lines: { value: 60 }, tone: { value: 30 }, focus: { value: 5 },
        paper: { value: new THREE.Color(0xffffff) } },
    }))
    this.quadScene.add(this.quad)
  }

  dispose() {
    cancelAnimationFrame(this.queued)
    this.queued = -1 // (never draws again)
    this.gizmo.detach()
    this.gizmo.dispose()
    if (this.root) disposeTree(this.root)
    this.rt.dispose()
    this.quad.geometry.dispose()
    this.quad.material.dispose()
    this.renderer.dispose()
  }

  /** The file, at its own size. The camera goes to a three-quarter view of all of it. */
  async load(data: ArrayBuffer) {
    const gltf = await new GLTFLoader().parseAsync(data, '')
    if (this.root) { this.scene.remove(this.root); disposeTree(this.root) }
    const root = new THREE.Group()
    root.add(gltf.scene)
    this.root = root
    gltf.scene.traverse((o) => {
      o.userData.orig = { pos: o.position.toArray(), quat: o.quaternion.toArray(), scale: o.scale.toArray(), visible: o.visible }
      const m = o as THREE.Mesh
      if (m.isMesh && !m.geometry.attributes.normal) for (const x of mats(m)) (x as THREE.MeshStandardMaterial).flatShading = true
      if ((o as THREE.Light).isLight) (o as THREE.Light).userData.lightKey = this.pathOf(o)
    })
    this.scene.add(root)
    this.bounds = new THREE.Box3().setFromObject(gltf.scene)
    if (this.bounds.isEmpty()) this.bounds.set(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 2, 1))
    const size = this.bounds.getSize(new THREE.Vector3()).length()
    this.scene.remove(this.grid)
    this.grid.dispose()
    const step = Math.pow(10, Math.floor(Math.log10(Math.max(0.1, size / 4))))
    const cells = Math.min(200, Math.ceil((size * 1.5) / step / 2) * 2)
    this.grid = new THREE.GridHelper(cells * step, cells, 0x8a8f98, 0x5c6068)
    this.grid.position.y = this.bounds.min.y
    this.scene.add(this.grid)
    this.home()
  }

  /** A three-quarter view from slightly above with the whole file (or the picked object) in the shot. */
  home(obj?: THREE.Object3D | null) {
    const b = obj ? new THREE.Box3().setFromObject(obj) : this.bounds
    const sphere = b.getBoundingSphere(new THREE.Sphere())
    const v = d2r(vfovFor(this.lens * this.moves.zoom, this.aspect))
    const fit = Math.min(v, 2 * Math.atan(Math.tan(v / 2) * this.aspect))
    this.rig = { yaw: obj ? this.rig.yaw : 0.65, pitch: obj ? this.rig.pitch : 0.3,
      dist: Math.max(0.05, (sphere.radius * 1.1) / Math.sin(fit / 2)), target: sphere.center.clone() }
    this.moves = { ...this.moves, pan: 0, tilt: 0, dolly: 0, truck: 0, pedestal: 0 }
    this.draw()
    this.onChange()
  }

  rigJson(): CamRig { const r = this.rig; return { yaw: r.yaw, pitch: r.pitch, dist: r.dist, target: [r.target.x, r.target.y, r.target.z] } }
  setRig(r: CamRig) { this.rig = { yaw: r.yaw, pitch: r.pitch, dist: r.dist, target: new THREE.Vector3(...r.target) }; this.draw() }
  /** The shot's camera in the world: position, rotation, vertical fov at the frame's shape. */
  pose() { return cameraPose(this.rigJson(), this.moves, this.lens, this.aspect) }

  setSize(w: number, h: number) {
    this.size = { w: Math.max(1, w), h: Math.max(1, h) }
    this.renderer.setSize(this.size.w, this.size.h, false)
    const pr = this.renderer.getPixelRatio()
    this.rt.setSize(Math.round(this.size.w * pr), Math.round(this.size.h * pr))
    this.rt.depthTexture!.image.width = Math.round(this.size.w * pr)
    this.rt.depthTexture!.image.height = Math.round(this.size.h * pr)
    this.draw()
  }

  /** The shot inside the view (css px): the frame's shape, as big as fits with a margin around it. */
  border() {
    const { w, h } = this.size
    const m = Math.max(16, Math.min(w, h) * 0.06)
    const bw = Math.min(w - 2 * m, (h - 2 * m) * this.aspect), bh = bw / this.aspect
    return { x: (w - bw) / 2, y: (h - bh) / 2, w: bw, h: bh }
  }

  /** Point `cam` along the shot; `outer` is how much taller than the shot the picture is (the view's context). */
  private place(cam: THREE.PerspectiveCamera, aspect: number, outer = 1) {
    const p = this.pose()
    cam.position.copy(p.position)
    cam.quaternion.copy(p.quaternion)
    cam.fov = (2 * Math.atan(Math.tan(d2r(p.vfov) / 2) * outer) * 180) / Math.PI
    cam.aspect = aspect
    const size = this.bounds.getSize(new THREE.Vector3()).length() || 1
    const toCentre = cam.position.distanceTo(this.bounds.getCenter(new THREE.Vector3()))
    cam.near = Math.max(size / 20000, 0.002, Math.min(this.rig.dist / 200, (toCentre - size) / 2))
    cam.far = Math.max(cam.near * 1000, toCentre + size * 2)
    cam.updateProjectionMatrix()
  }

  /** Redraw on the next animation frame. */
  draw() {
    if (this.queued) return
    this.queued = requestAnimationFrame(() => { this.queued = 0; this.render() })
  }

  private styled(target: THREE.WebGLRenderTarget, out: THREE.WebGLRenderTarget | null, cam: THREE.PerspectiveCamera) {
    const r = this.renderer
    r.setRenderTarget(target)
    r.setClearColor(0xffffff, 0)
    r.clear()
    r.render(this.scene, cam)
    const u = this.quad.material.uniforms
    u.tColor.value = target.texture
    u.tDepth.value = target.depthTexture
    u.texel.value.set(1 / target.width, 1 / target.height)
    u.near.value = cam.near
    u.far.value = cam.far
    u.sketch.value = this.style.sketch ? 1 : 0
    u.lines.value = this.style.lines
    u.tone.value = this.style.tone
    u.focus.value = Math.max(cam.near * 2, this.rig.dist - this.moves.dolly)
    ;(u.paper.value as THREE.Color).set(this.style.sketch ? 0xffffff : 0xe9ebee)
    r.setRenderTarget(out)
    r.render(this.quadScene, this.quadCam)
    r.setRenderTarget(null)
  }

  render() {
    const b = this.border()
    this.place(this.camera, this.size.w / this.size.h, this.size.h / b.h)
    this.grid.visible = this.showGrid
    this.styled(this.rt, null, this.camera)
    const r = this.renderer
    r.autoClear = false
    r.render(this.overlay, this.camera)
    r.autoClear = true
  }

  /** The shot at w × h (the frame's size), without the grid, the gizmo or the selection box. */
  capture(w: number, h: number): HTMLCanvasElement {
    const cam = new THREE.PerspectiveCamera()
    this.place(cam, w / h)
    cam.add(this.head) // (the head light follows whichever camera renders)
    const keepGrid = this.grid.visible
    this.grid.visible = false
    const a = makeTarget(w, h), b = new THREE.WebGLRenderTarget(w, h)
    b.texture.colorSpace = THREE.SRGBColorSpace
    this.styled(a, b, cam)
    const px = new Uint8Array(w * h * 4)
    this.renderer.readRenderTargetPixels(b, 0, 0, w, h, px)
    a.dispose(); b.dispose()
    this.camera.add(this.head)
    this.grid.visible = keepGrid
    const out = document.createElement('canvas')
    out.width = w
    out.height = h
    const img = new ImageData(w, h)
    for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4) // (GL rows are bottom-up)
    out.getContext('2d')!.putImageData(img, 0, 0)
    this.draw()
    return out
  }

  // --- the mouse -------------------------------------------------------------------------------------------------------
  /** Dolly by a log step (out > 0); moving in past the pivot carries it forward, so the camera can go through a room. */
  dolly(step: number) {
    const r = this.rig
    const d = r.dist * Math.exp(step)
    const min = Math.max(0.05, this.bounds.getSize(new THREE.Vector3()).length() / 400)
    if (d < min) {
      const p = this.pose()
      r.target.addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(p.quaternion), min - d)
      r.dist = min
    } else r.dist = Math.min(d, 1e5)
  }

  /** What a pointer press does, by the navigation style; null: nothing (a left click picks when it ends without moving). */
  static gesture(nav: NavStyle, e: { button: number; altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }):
    'tumble' | 'pan' | 'dolly' | 'pick' | null {
    if (nav === 'maya') {
      if (e.button === 0) return e.altKey ? 'tumble' : 'pick' // (a left drag that moves tumbles too)
      if (e.button === 1) return 'pan'
      if (e.button === 2) return 'dolly'
      return null
    }
    if (e.button === 1) return e.shiftKey ? 'pan' : e.ctrlKey || e.metaKey ? 'dolly' : 'tumble'
    if (e.button === 0) return e.altKey ? (e.shiftKey ? 'pan' : e.ctrlKey ? 'dolly' : 'tumble') : 'pick'
    return null
  }

  /** The gizmo is under the pointer (its own drag comes first). */
  overGizmo() { return !!this.selected && this.gizmo.axis !== null }

  drag(mode: 'tumble' | 'pan' | 'dolly', dx: number, dy: number) {
    const r = this.rig
    if (mode === 'tumble') {
      r.yaw -= dx * 0.008
      r.pitch = THREE.MathUtils.clamp(r.pitch + dy * 0.008, -1.55, 1.55)
    } else if (mode === 'pan') {
      const k = (2 * r.dist * Math.tan(d2r(this.camera.fov) / 2)) / this.size.h
      const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0)
      const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1)
      r.target.addScaledVector(right, -dx * k).addScaledVector(up, dy * k)
    } else this.dolly((dy - dx) * 0.006)
    this.draw()
  }

  /** The object under a point of the view (css px), or null; picks the mesh hit. */
  pick(x: number, y: number) {
    if (!this.root) return null
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2((x / this.size.w) * 2 - 1, -(y / this.size.h) * 2 + 1), this.camera)
    const hit = ray.intersectObject(this.root, true).find((h) => isShown(h.object))
    return hit?.object ?? null
  }

  // --- objects -------------------------------------------------------------------------------------------------------
  pathOf(o: THREE.Object3D) {
    const parts: number[] = []
    let x: THREE.Object3D | null = o
    while (x && x.parent && x !== this.root) { parts.unshift(x.parent.children.indexOf(x)); x = x.parent }
    return parts.join('/')
  }
  byPath(path: string): THREE.Object3D | null {
    let x: THREE.Object3D | undefined = this.root ?? undefined
    for (const i of path.split('/').filter(Boolean).map(Number)) x = x?.children[i]
    return x && x !== this.root ? x : null
  }

  /** Every node of the file's scene, depth-first, for the object list. */
  nodes(): SceneNode[] {
    const out: SceneNode[] = []
    const walk = (o: THREE.Object3D, depth: number) => {
      for (const c of o.children) {
        const kind = (c as THREE.Light).isLight ? 'light' : (c as THREE.Mesh).isMesh ? 'mesh' : c.children.length ? 'group' : 'other'
        out.push({ path: this.pathOf(c), name: c.name || ({ light: 'Light', mesh: 'Mesh', group: 'Group', other: 'Object' }[kind]), kind, depth, children: c.children.length })
        walk(c, depth + 1)
      }
    }
    if (this.root) walk(this.root, 0)
    return out
  }

  select(o: THREE.Object3D | null) {
    this.selected = o
    if (o) this.gizmo.attach(o)
    else this.gizmo.detach()
    this.updateBox()
    this.draw()
    this.onChange()
  }
  setGizmo(mode: GizmoMode) { this.gizmo.setMode(mode); this.draw() }
  private updateBox() {
    const o = this.selected
    this.box.visible = !!o
    if (o) this.box.box.setFromObject(o)
  }

  setHidden(o: THREE.Object3D, hidden: boolean) { o.visible = !hidden; this.updateBox(); this.draw(); this.onChange() }
  /** Opacity 0..1 for an object and everything under it (its materials are its own from the first change). */
  setOpacity(o: THREE.Object3D, a: number) {
    o.userData.opacity = a
    o.traverse((x) => {
      const m = x as THREE.Mesh
      if (!m.isMesh) return
      if (!m.userData.ownMats) {
        m.userData.baseOpacity = mats(m).map((q) => q.opacity)
        m.material = Array.isArray(m.material) ? m.material.map((q) => q.clone()) : m.material.clone()
        m.userData.ownMats = true
      }
      const k = opacityAbove(m, this.root)
      mats(m).forEach((q, i) => { q.opacity = (m.userData.baseOpacity[i] ?? 1) * k; q.transparent = q.opacity < 1; q.needsUpdate = true })
    })
    this.draw()
    this.onChange()
  }
  /** The scene's lights: the studio's two, then the file's, with whether each is on. */
  lights() {
    const out: { key: string; name: string; on: boolean }[] = STUDIO_LIGHTS.map((l) => ({ ...l, on: (l.key === 'studio-sky' ? this.sky : this.head).visible }))
    this.root?.traverse((o) => { if ((o as THREE.Light).isLight) out.push({ key: o.userData.lightKey, name: o.name || 'Light', on: o.visible }) })
    return out
  }
  setLight(key: string, on: boolean) {
    const l = key === 'studio-sky' ? this.sky : key === 'studio-head' ? this.head : this.byPath(key)
    if (l) { l.visible = on; this.draw(); this.onChange() }
  }

  /** What differs from the file: per object, only what changed. */
  edits(): SceneEdits {
    const out: SceneEdits = {}
    const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6)
    this.root?.traverse((o) => {
      const orig = o.userData.orig
      if (!orig || (o as THREE.Light).isLight) return
      const e: NodeEdit = {}
      if (o.visible !== orig.visible) e.hidden = !o.visible
      if (!near(o.position.toArray(), orig.pos)) e.pos = o.position.toArray() as V3
      if (!near(o.quaternion.toArray(), orig.quat)) e.quat = o.quaternion.toArray() as [number, number, number, number]
      if (!near(o.scale.toArray(), orig.scale)) e.scale = o.scale.toArray() as V3
      if (o.userData.opacity != null && o.userData.opacity !== 1) e.opacity = o.userData.opacity
      if (Object.keys(e).length) out[this.pathOf(o)] = e
    })
    return out
  }
  lightState(): Record<string, boolean> { return Object.fromEntries(this.lights().map((l) => [l.key, l.on])) }
  applyEdits(edits: SceneEdits, lights?: Record<string, boolean>) {
    for (const [path, e] of Object.entries(edits)) {
      const o = this.byPath(path)
      if (!o) continue
      if (e.hidden != null) o.visible = !e.hidden
      if (e.pos) o.position.fromArray(e.pos)
      if (e.quat) o.quaternion.fromArray(e.quat)
      if (e.scale) o.scale.fromArray(e.scale)
      if (e.opacity != null) this.setOpacity(o, e.opacity)
    }
    for (const [k, on] of Object.entries(lights ?? {})) this.setLight(k, on)
    this.updateBox()
    this.draw()
  }

  /** The file's scene as it is now (hidden objects left out) as a new GLB. */
  async exportGlb(): Promise<ArrayBuffer> {
    if (!this.root) throw new Error('Nothing loaded')
    // (the file's scene's children, so they stay at the top of the new file instead of nesting a level deeper each save)
    const out = await new GLTFExporter().parseAsync([...this.root.children[0].children], { binary: true, onlyVisible: true })
    return out as ArrayBuffer
  }
}

function mats(m: THREE.Mesh): THREE.Material[] { return Array.isArray(m.material) ? m.material : [m.material] }
function isShown(o: THREE.Object3D | null): boolean { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true }
function opacityAbove(o: THREE.Object3D, root: THREE.Object3D | null) {
  let k = 1
  for (let x: THREE.Object3D | null = o; x && x !== root; x = x.parent) k *= x.userData.opacity ?? 1
  return k
}
function disposeTree(g: THREE.Object3D) {
  g.traverse((o) => {
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    m.geometry.dispose()
    for (const x of mats(m)) x.dispose()
  })
}

/** A tile picture of a GLB: its three-quarter view, as the file looks, square. */
export async function modelTile(data: ArrayBuffer, size = 512) {
  const canvas = document.createElement('canvas')
  const v = new View3D(canvas)
  try {
    v.aspect = 1
    v.style = { ...DEFAULT_STYLE, sketch: false }
    v.setSize(size, size)
    await v.load(data)
    return v.capture(size, size).toDataURL('image/png')
  } finally { v.dispose() }
}

/** glTF files (a .gltf with its .bin and textures, picked together) as GLBs, one per .gltf. */
export async function gltfToGlb(files: File[]) {
  const byName = new Map(files.map((f) => [f.name.toLowerCase(), f]))
  const urls: string[] = []
  const out: { name: string; glb: ArrayBuffer }[] = []
  try {
    const manager = new THREE.LoadingManager()
    manager.setURLModifier((url) => {
      if (/^(data|blob):/.test(url)) return url
      const f = byName.get(decodeURIComponent(url.split(/[\\/]/).pop() ?? '').toLowerCase())
      if (!f) return url
      const u = URL.createObjectURL(f)
      urls.push(u)
      return u
    })
    for (const f of files.filter((x) => /\.gltf$/i.test(x.name))) {
      const gltf = await new GLTFLoader(manager).parseAsync(await f.text(), '')
      out.push({ name: f.name.replace(/\.gltf$/i, ''), glb: (await new GLTFExporter().parseAsync(gltf.scene, { binary: true })) as ArrayBuffer })
    }
  } finally { urls.forEach((u) => URL.revokeObjectURL(u)) }
  return out
}
