/**
 * The 3D set's viewport: three.js with orbit (left drag turns, right drag pans, wheel zooms), WASD / QE to fly, a
 * move / rotate / scale gizmo on the selected piece, picking by click and by a drawn loop, and GLB export.
 * The React side (SetEditor.tsx) owns the set; this only shows it and reports what the artist did.
 */
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { CUT, applyTransform, buildPiece, shapeKey } from './setBuild'
import type { SetDoc, SetObj, V3 } from './setModel'

export type GizmoMode = 'translate' | 'rotate' | 'scale'
type Entry = { node: THREE.Group; body: THREE.Group; key: string; obj: SetObj }
type Hooks = {
  onPick: (id: string | null, additive: boolean, exact: boolean) => void
  onCommit: (id: string, change: { pos?: V3; rot?: V3; size?: V3 }) => void
}

const R2D = 180 / Math.PI
const round = (n: number, s = 1000) => Math.round(n * s) / s

export class SetView {
  renderer: THREE.WebGLRenderer
  scene = new THREE.Scene()
  camera = new THREE.PerspectiveCamera(50, 1, 0.05, 5000)
  orbit: OrbitControls
  gizmo: TransformControls
  root = new THREE.Group()
  entries = new Map<string, Entry>()
  doc: SetDoc | null = null
  selected: string[] = []
  boxes: THREE.Box3Helper[] = []
  keys = new Set<string>()
  raf = 0
  last = performance.now()
  dirty = true
  private ro: ResizeObserver
  private down: { x: number; y: number } | null = null

  constructor(public host: HTMLElement, public hooks: Hooks) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.localClippingEnabled = true
    host.appendChild(this.renderer.domElement)
    this.renderer.domElement.tabIndex = 0
    this.renderer.domElement.style.outline = 'none'

    const hemi = new THREE.HemisphereLight(0xffffff, 0x8d8a80, 1.6)
    const sun = new THREE.DirectionalLight(0xffffff, 1.9)
    sun.position.set(12, 22, 9)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048)
    Object.assign(sun.shadow.camera, { left: -25, right: 25, top: 25, bottom: -25, near: 1, far: 80 })
    sun.shadow.bias = -0.0005
    this.scene.add(hemi, sun, sun.target, this.root)

    this.orbit = new OrbitControls(this.camera, this.renderer.domElement)
    this.orbit.enableDamping = true
    this.orbit.dampingFactor = 0.12
    this.orbit.screenSpacePanning = true
    this.orbit.addEventListener('change', () => { this.dirty = true })

    this.gizmo = new TransformControls(this.camera, this.renderer.domElement)
    this.gizmo.setSpace('local')
    this.gizmo.setTranslationSnap(0.05)
    this.gizmo.setRotationSnap(THREE.MathUtils.degToRad(5))
    this.gizmo.addEventListener('dragging-changed', (e) => {
      this.orbit.enabled = !e.value
      if (!e.value) this.commitGizmo()
    })
    this.gizmo.addEventListener('change', () => { this.dirty = true })
    this.scene.add(this.gizmo.getHelper())

    const el = this.renderer.domElement
    el.addEventListener('pointerdown', this.pointerDown)
    el.addEventListener('pointerup', this.pointerUp)
    el.addEventListener('keydown', this.keyDown)
    el.addEventListener('keyup', this.keyUp)
    el.addEventListener('blur', () => this.keys.clear())
    el.addEventListener('pointerenter', () => el.focus({ preventScroll: true }))

    this.ro = new ResizeObserver(() => this.resize())
    this.ro.observe(host)
    this.resize()
    this.loop()
  }

  // --- the set --------------------------------------------------------------------------------------------------------
  /** Show this set: pieces whose shape changed are rebuilt, the rest only moved. */
  sync(doc: SetDoc, selected: string[]) {
    const first = !this.doc
    this.doc = doc
    this.scene.background = new THREE.Color(doc.sky)
    this.scene.fog = new THREE.Fog(doc.sky, 120, 420)
    const live = new Set(doc.objects.map((o) => o.id))
    for (const [id, e] of this.entries) if (!live.has(id)) { this.disposeEntry(e); this.entries.delete(id) }
    for (const o of doc.objects) {
      let e = this.entries.get(o.id)
      const key = shapeKey(o)
      if (!e) {
        const node = new THREE.Group()
        node.userData.setId = o.id
        e = { node, body: buildPiece(o), key, obj: o }
        node.add(e.body)
        this.entries.set(o.id, e)
      } else if (e.key !== key) {
        e.node.remove(e.body)
        disposeGroup(e.body)
        e.body = buildPiece(o)
        e.node.add(e.body)
        e.key = key
      }
      e.obj = o
      applyTransform(e.node, o)
      e.node.visible = !o.hidden // (its children too)
    }
    // parents (after every node exists)
    for (const o of doc.objects) {
      const e = this.entries.get(o.id)!
      const want = (o.parent && this.entries.get(o.parent)?.node) || this.root
      if (e.node.parent !== want) want.add(e.node)
    }
    if (first && doc.camera) {
      this.camera.position.set(...doc.camera.pos)
      this.orbit.target.set(...doc.camera.target)
      this.camera.fov = doc.camera.fov
      this.camera.updateProjectionMatrix()
      this.orbit.update()
    }
    this.select(selected)
    this.dirty = true
  }

  select(ids: string[]) {
    this.selected = ids.filter((id) => this.entries.has(id))
    for (const b of this.boxes) { this.scene.remove(b); b.dispose() }
    this.boxes = []
    for (const id of this.selected) {
      const box = new THREE.Box3().setFromObject(this.entries.get(id)!.node)
      if (box.isEmpty()) continue
      const h = new THREE.Box3Helper(box, 0xff8a00)
      h.raycast = () => {}
      this.boxes.push(h)
      this.scene.add(h)
    }
    const one = this.selected.length === 1 ? this.entries.get(this.selected[0]) : undefined
    if (one && one.obj.kind !== 'ground') this.gizmo.attach(one.node)
    else this.gizmo.detach()
    this.dirty = true
  }

  setMode(m: GizmoMode) { this.gizmo.setMode(m); this.dirty = true }
  /** The cutaway: walls cut off at `height` metres (null: whole walls). */
  setCut(height: number | null) { CUT.constant = height ?? 1e6; this.dirty = true }

  private commitGizmo() {
    const node = this.gizmo.object
    const id = node?.userData.setId as string | undefined
    if (!node || !id) return
    const e = this.entries.get(id)!
    if (this.gizmo.mode === 'scale') {
      const s = node.scale
      const size = e.obj.size.map((v, i) => round(Math.max(0.01, v * Math.abs([s.x, s.y, s.z][i])))) as V3
      node.scale.set(1, 1, 1)
      this.hooks.onCommit(id, { size })
    } else if (this.gizmo.mode === 'rotate') {
      const r = new THREE.Euler().setFromQuaternion(node.quaternion, 'YXZ')
      this.hooks.onCommit(id, { rot: [round(r.x * R2D, 10), round(r.y * R2D, 10), round(r.z * R2D, 10)] })
    } else {
      this.hooks.onCommit(id, { pos: [round(node.position.x), round(node.position.y), round(node.position.z)] })
    }
  }

  // --- picking ------------------------------------------------------------------------------------------------------
  private pointerDown = (e: PointerEvent) => { this.down = { x: e.clientX, y: e.clientY } }
  private pointerUp = (e: PointerEvent) => {
    const d = this.down
    this.down = null
    if (!d || e.button !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4 || this.gizmo.dragging) return
    const id = this.pickAt(e.clientX, e.clientY)
    this.hooks.onPick(id, e.shiftKey || e.ctrlKey || e.metaKey, e.altKey)
  }
  /** The piece under a screen point (the pieces hit, nearest first, skipping the ground unless nothing else). */
  pickAt(cx: number, cy: number): string | null {
    const r = this.renderer.domElement.getBoundingClientRect()
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), this.camera)
    const hits = ray.intersectObject(this.root, true).filter((h) => h.object.visible && (h.object as THREE.Mesh).isMesh)
    let ground: string | null = null
    for (const h of hits) {
      const mat = (h.object as THREE.Mesh).material as THREE.Material
      if (mat.clippingPlanes?.length && h.point.y > CUT.constant) continue // (cut away)
      const id = this.ownerOf(h.object)
      if (!id || this.hiddenUp(id)) continue
      const k = this.entries.get(id)!.obj.kind
      if (k === 'ground' || k === 'terrain') { ground ??= id; continue }
      return id
    }
    return ground
  }
  /** Hidden itself, or inside a hidden piece. */
  hiddenUp(id: string) {
    let e = this.entries.get(id), n = 0
    while (e && n++ < 100) { if (e.obj.hidden) return true; e = e.obj.parent ? this.entries.get(e.obj.parent) : undefined }
    return false
  }
  ownerOf(o: THREE.Object3D | null): string | null {
    while (o) { if (o.userData.setId) return o.userData.setId as string; o = o.parent }
    return null
  }
  /** Pieces whose middle (on screen) is inside a loop drawn in client pixels. */
  pickInLoop(loop: { x: number; y: number }[]): string[] {
    const r = this.renderer.domElement.getBoundingClientRect()
    const inside = (x: number, y: number) => {
      let c = false
      for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        const a = loop[i], b = loop[j]
        if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c
      }
      return c
    }
    const out: string[] = []
    for (const [id, e] of this.entries) {
      if (e.obj.kind === 'ground' || e.obj.kind === 'terrain' || e.obj.hidden || e.obj.kind === 'group') continue
      const box = new THREE.Box3().setFromObject(e.body)
      if (box.isEmpty()) continue
      const c = box.getCenter(new THREE.Vector3()).project(this.camera)
      if (c.z > 1) continue
      if (inside(r.left + ((c.x + 1) / 2) * r.width, r.top + ((1 - c.y) / 2) * r.height)) out.push(id)
    }
    return out
  }

  // --- camera -------------------------------------------------------------------------------------------------------
  /** Turn the view to show these pieces (or everything). */
  frame(ids?: string[]) {
    const box = new THREE.Box3()
    const list = ids?.length ? ids : [...this.entries.keys()]
    for (const id of list) {
      const e = this.entries.get(id)
      if (!e || e.obj.kind === 'ground') continue
      // when framing everything, skip huge flat pieces (400 m roads, terrain): frame what stands on them
      const s = e.obj.size
      if (!ids?.length && Math.max(s[0], s[2]) > 60 && s[1] < 3) continue
      box.expandByObject(e.node)
    }
    if (box.isEmpty()) return
    const c = box.getCenter(new THREE.Vector3()), r = Math.max(0.5, box.getSize(new THREE.Vector3()).length() / 2)
    const dir = this.camera.position.clone().sub(this.orbit.target).normalize()
    const dist = r / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 0.9
    this.orbit.target.copy(c)
    this.camera.position.copy(c).addScaledVector(dir, dist)
    this.orbit.update()
    this.dirty = true
  }
  cameraState() {
    return { pos: this.camera.position.toArray().map((n) => round(n, 100)) as V3,
      target: this.orbit.target.toArray().map((n) => round(n, 100)) as V3, fov: this.camera.fov }
  }
  setFov(fov: number) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); this.dirty = true }

  private keyDown = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase()
    if (['w', 'a', 's', 'd', 'q', 'e'].includes(k) && !e.ctrlKey && !e.metaKey) { this.keys.add(k); e.preventDefault() }
  }
  private keyUp = (e: KeyboardEvent) => { this.keys.delete(e.key.toLowerCase()) }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop)
    const now = performance.now(), dt = Math.min(0.05, (now - this.last) / 1000)
    this.last = now
    if (this.keys.size && !this.gizmo.dragging) {
      const speed = Math.max(1.5, this.camera.position.distanceTo(this.orbit.target) * 0.8) * dt
      const fwd = new THREE.Vector3()
      this.camera.getWorldDirection(fwd)
      fwd.y = 0
      fwd.normalize()
      const right = new THREE.Vector3().crossVectors(fwd, this.camera.up).normalize()
      const m = new THREE.Vector3()
      if (this.keys.has('w')) m.add(fwd)
      if (this.keys.has('s')) m.sub(fwd)
      if (this.keys.has('d')) m.add(right)
      if (this.keys.has('a')) m.sub(right)
      if (this.keys.has('e')) m.y += 1
      if (this.keys.has('q')) m.y -= 1
      m.multiplyScalar(speed)
      this.camera.position.add(m)
      this.orbit.target.add(m)
      this.dirty = true
    }
    if (this.orbit.update()) this.dirty = true
    if (this.dirty) {
      for (const b of this.boxes) {
        const id = this.selected[this.boxes.indexOf(b)]
        const e = id ? this.entries.get(id) : undefined
        if (e) b.box.setFromObject(e.node)
      }
      this.renderer.render(this.scene, this.camera)
      this.dirty = false
    }
  }

  resize() {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight)
    this.renderer.setSize(w, h)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.dirty = true
  }

  /** Two pictures framing `ids` (or everything) from two sides, for the vision critic; the camera is put back after. */
  reviewShots(ids: string[], w = 640, h = 400): string[] {
    const pos = this.camera.position.clone(), tgt = this.orbit.target.clone()
    const shots: string[] = []
    for (const d of [[1, 0.75, 1.3], [-1.3, 0.55, 0.7]] as const) {
      this.camera.position.copy(this.orbit.target).add(new THREE.Vector3(...d))
      this.orbit.update()
      this.frame(ids)
      shots.push(this.capture(w, h, true).toDataURL('image/jpeg', 0.85))
    }
    this.camera.position.copy(pos)
    this.orbit.target.copy(tgt)
    this.orbit.update()
    this.dirty = true
    return shots
  }

  // --- output -------------------------------------------------------------------------------------------------------
  /** A picture of the set from the view's camera at this size (no gizmo, no selection boxes). */
  capture(w: number, h: number, keepCut = false): HTMLCanvasElement {
    const helper = this.gizmo.getHelper()
    const was = helper.visible
    helper.visible = false
    this.boxes.forEach((b) => (b.visible = false))
    const cut = CUT.constant
    if (!keepCut) CUT.constant = 1e6 // (a shot shows whole walls)
    const size = this.renderer.getSize(new THREE.Vector2()), ratio = this.renderer.getPixelRatio()
    this.renderer.setPixelRatio(1)
    this.renderer.setSize(w, h, false)
    const aspect = this.camera.aspect
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.render(this.scene, this.camera)
    const out = document.createElement('canvas')
    out.width = w
    out.height = h
    out.getContext('2d')!.drawImage(this.renderer.domElement, 0, 0, w, h)
    this.camera.aspect = aspect
    this.camera.updateProjectionMatrix()
    this.renderer.setPixelRatio(ratio)
    this.renderer.setSize(size.x, size.y)
    helper.visible = was
    CUT.constant = cut
    this.boxes.forEach((b) => (b.visible = true))
    this.dirty = true
    return out
  }

  /** The set as one GLB (named nodes, outlines and helpers left out), for Blender, Maya, Unreal, ... */
  async exportGlb(): Promise<ArrayBuffer> {
    const copy = this.root.clone(true)
    const drop: THREE.Object3D[] = []
    copy.traverse((o) => {
      if (o.userData.edge) drop.push(o)
      const id = o.userData.setId as string | undefined
      if (id) {
        const e = this.entries.get(id)
        o.name = e?.obj.name ?? id
        if (e?.obj.hidden) o.children.forEach((c) => { if (!c.userData.setId) drop.push(c) })
      }
    })
    drop.forEach((o) => o.removeFromParent())
    const out = await new GLTFExporter().parseAsync(copy, { binary: true, onlyVisible: true })
    return out as ArrayBuffer
  }

  private disposeEntry(e: Entry) {
    if (this.gizmo.object === e.node) this.gizmo.detach()
    for (const c of [...e.node.children]) if (c.userData.setId) this.root.add(c) // (re-parented on the next sync)
    e.node.removeFromParent()
    disposeGroup(e.body)
  }
  dispose() {
    cancelAnimationFrame(this.raf)
    this.ro.disconnect()
    this.gizmo.detach()
    this.gizmo.dispose()
    this.orbit.dispose()
    for (const e of this.entries.values()) disposeGroup(e.body)
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}

function disposeGroup(g: THREE.Object3D) {
  g.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose() })
}
