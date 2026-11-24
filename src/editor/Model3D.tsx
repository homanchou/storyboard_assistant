/**
 * 3D model assets: GLB files kept in Project assets (made from a picture by the AI, or imported), turned around in
 * true 3D to find a shot, and photographed into the open frame as a layer (or as a picture asset) to draw over.
 *  - ModelMaker (Image > Make 3D model…): the picture's main subject becomes an untextured mesh (Hunyuan3D in
 *    ComfyUI, through the AI service), previewed here, then kept as an asset.
 *  - ModelStage + ModelPanel: a click on a 3D asset makes the main view a 3D camera (Maya mouse, or the camera
 *    tool's moves in the panel); the view is captured as a layer, a picture asset, or onto the clipboard.
 */
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Box, Check, Copy, Loader2, RotateCcw, X } from 'lucide-react'
import type { Asset } from './api'
import { CameraControls, NO_MOVE, type CamMoves } from './CameraTool'
import { buildSet, setStart, type Plan } from './SetPlan'

// --- the model ----------------------------------------------------------------------------------------------------
// Models are shown as their file says: nothing here repairs a mesh (flipped or missing faces are fixed where the model
// is made, or in Blender). A file without normals is shaded flat, as glTF prescribes; faces are one- or two-sided as
// its materials say.
const SIZE = 2 // models are scaled to fit a box this big, centred, standing on y = 0
const clays = new Map<string, THREE.MeshStandardMaterial>()
/** Grey clay, keeping the mesh's own sidedness, flat-shaded when the file has no normals. */
function clay(side: THREE.Side, flat: boolean) {
  const key = `${side}|${flat}`
  let m = clays.get(key)
  if (!m) clays.set(key, (m = new THREE.MeshStandardMaterial({ color: 0xc4c1bb, roughness: 0.9, metalness: 0, side, flatShading: flat })))
  return m
}

export type Model = { root: THREE.Group; coloured: boolean; triangles: number }

/** A GLB as a scene, centred and scaled to SIZE, standing on the ground. Untextured meshes (the AI's) show as clay. */
export async function loadGlb(data: ArrayBuffer): Promise<Model> {
  const gltf = await new GLTFLoader().parseAsync(data, '')
  let coloured = false, triangles = 0
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    const mats = Array.isArray(m.material) ? m.material : [m.material]
    const flat = !m.geometry.attributes.normal
    if (flat) for (const x of mats) (x as THREE.MeshStandardMaterial).flatShading = true
    triangles += (m.geometry.index?.count ?? m.geometry.attributes.position.count) / 3
    if (mats.some((x) => (x as THREE.MeshStandardMaterial).map || x.vertexColors ||
      ((x as THREE.MeshStandardMaterial).color && (x as THREE.MeshStandardMaterial).color.getHex() !== 0xffffff))) coloured = true
    m.userData.own = m.material
    m.userData.clay = clay(mats[0].side, flat)
  })
  const box = new THREE.Box3().setFromObject(gltf.scene)
  const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3())
  const k = SIZE / Math.max(size.x, size.y, size.z, 1e-6)
  gltf.scene.position.set(-centre.x, -box.min.y, -centre.z)
  const root = new THREE.Group()
  root.add(gltf.scene)
  root.scale.setScalar(k)
  const model = { root, coloured, triangles: Math.round(triangles) }
  setLook(model, coloured ? 'colour' : 'clay')
  return model
}

export function setLook(m: Model, look: 'clay' | 'colour') {
  m.root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (mesh.isMesh) mesh.material = look === 'clay' || !m.coloured ? mesh.userData.clay : mesh.userData.own
  })
}

function disposeModel(m: Model) {
  m.root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    mesh.geometry.dispose()
    const own = mesh.userData.own as THREE.Material | THREE.Material[] | undefined
    for (const x of own ? (Array.isArray(own) ? own : [own]) : []) x.dispose()
  })
}

/** Lens in mm (full-frame equivalent) to a vertical field of view, at the view's shape. */
const vfovFor = (mm: number, aspect: number) => {
  const hfov = 2 * Math.atan(36 / (2 * mm))
  return (2 * Math.atan(Math.tan(hfov / 2) / aspect) * 180) / Math.PI
}

function stage3() {
  const scene = new THREE.Scene()
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8478, 1.4))
  const camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.01, 500)
  const head = new THREE.DirectionalLight(0xffffff, 1.6) // a light by the camera, so every side shows its shape
  head.position.set(-1, 1.5, 0.5)
  camera.add(head)
  scene.add(camera)
  const ground = new THREE.Mesh(new THREE.CircleGeometry(SIZE * 2, 64), new THREE.ShadowMaterial({ opacity: 0 }))
  ground.rotation.x = -Math.PI / 2
  scene.add(ground)
  return { scene, camera }
}

/** A three-quarter view from slightly above, the whole model in frame. */
function homeView(camera: THREE.PerspectiveCamera, target: THREE.Vector3) {
  const dist = (SIZE * 0.85) / Math.tan(((camera.fov / 2) * Math.PI) / 180)
  target.set(0, SIZE * 0.4, 0)
  camera.position.set(dist * 0.6, SIZE * 0.4 + dist * 0.35, dist * 0.75)
  camera.lookAt(target)
}

/** The model photographed at w × h from `from` (or the home view), transparent around it. */
export function photograph(m: Model, w: number, h: number, from?: { camera: THREE.PerspectiveCamera }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
  renderer.setPixelRatio(1)
  renderer.setSize(w, h, false)
  renderer.setClearColor(0x000000, 0)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  const { scene, camera } = stage3()
  const parent = m.root.parent
  scene.add(m.root)
  if (from) {
    camera.position.copy(from.camera.position)
    camera.quaternion.copy(from.camera.quaternion)
    camera.fov = from.camera.fov
    camera.zoom = from.camera.zoom
    camera.near = from.camera.near // (the cutaway: walls nearer than it are not drawn)
    camera.far = Math.max(camera.far, from.camera.far)
    // the same lens across the wider of the two shapes
    const a0 = from.camera.aspect, a1 = w / h
    if (Math.abs(a0 - a1) > 1e-3) camera.fov = (2 * Math.atan(Math.tan((from.camera.fov * Math.PI) / 360) * Math.max(1, a0 / a1)) * 180) / Math.PI
  } else homeView(camera, new THREE.Vector3())
  camera.aspect = w / h
  camera.updateProjectionMatrix()
  renderer.render(scene, camera)
  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  out.getContext('2d')!.drawImage(renderer.domElement, 0, 0)
  scene.remove(m.root)
  if (parent) parent.add(m.root)
  renderer.dispose()
  renderer.forceContextLoss()
  return out
}

/** The tile picture of a model: its home view on white-ish paper, square. */
export function modelPicture(m: Model, size = 768) {
  const c = photograph(m, size, size)
  const out = document.createElement('canvas')
  out.width = out.height = size
  const x = out.getContext('2d')!
  x.fillStyle = '#eceae6'
  x.fillRect(0, 0, size, size)
  x.drawImage(c, 0, 0)
  return out
}

export const bufferToBase64 = async (buf: ArrayBuffer) => {
  const url = await new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(new Blob([buf]))
  })
  return url.slice(url.indexOf(',') + 1)
}
const base64ToBuffer = (b64: string) => {
  const bin = atob(b64)
  const u8 = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i)
  return u8.buffer
}

// --- the 3D view ----------------------------------------------------------------------------------------------------
type ViewHandle = { camera: THREE.PerspectiveCamera; reset: () => void }

/** The model on screen at `aspect`, turned with the mouse: drag orbits, right-drag pans, the wheel dollies. */
function ModelView({ model, aspect, lens, viewRef, grid }: {
  model: Model | null; aspect: number; lens: number; viewRef?: React.MutableRefObject<ViewHandle | null>; grid: boolean
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const t = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; grid: THREE.GridHelper } | null>(null)
  const draw = () => { const x = t.current; if (x) x.renderer.render(x.scene, x.camera) }

  useEffect(() => {
    const renderer = new THREE.WebGLRenderer({ canvas: canvas.current!, antialias: true, alpha: true })
    renderer.setPixelRatio(window.devicePixelRatio)
    renderer.setClearColor(0x000000, 0)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    const { scene, camera } = stage3()
    const gridHelper = new THREE.GridHelper(SIZE * 4, 16, 0x8a8f98, 0x5c6068)
    scene.add(gridHelper)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = false
    controls.screenSpacePanning = true
    controls.addEventListener('change', draw)
    homeView(camera, controls.target)
    controls.update()
    t.current = { renderer, scene, camera, controls, grid: gridHelper }
    if (viewRef) viewRef.current = { camera, reset: () => { homeView(camera, controls.target); controls.update(); draw() } }
    return () => { controls.dispose(); renderer.dispose(); t.current = null; if (viewRef) viewRef.current = null }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const x = t.current
    if (!x || !model) return
    x.scene.add(model.root)
    draw()
    return () => { x.scene.remove(model.root) }
  }, [model])

  useEffect(() => { if (t.current) { t.current.grid.visible = grid; draw() } }, [grid])

  // fit the view in its space at `aspect`, and the lens
  useEffect(() => {
    const el = wrap.current!
    const fit = () => {
      const x = t.current
      if (!x) return
      const w = el.clientWidth, h = el.clientHeight
      const cw = Math.max(64, Math.floor(Math.min(w, h * aspect)))
      x.renderer.setSize(cw, Math.floor(cw / aspect))
      x.camera.aspect = aspect
      x.camera.fov = vfovFor(lens, aspect)
      x.camera.updateProjectionMatrix()
      draw()
    }
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    fit()
    return () => ro.disconnect()
  }, [aspect, lens]) // eslint-disable-line react-hooks/exhaustive-deps

  return <div className="m3-view" ref={wrap}><canvas ref={canvas} /></div>
}

/** The usual prime lenses, one click each (full-frame equivalent). */
const PRIMES = [18, 24, 35, 50, 70, 85, 100, 135]
function LensSlider({ lens, onLens }: { lens: number; onLens: (mm: number) => void }) {
  return (
    <div className="m3-lens-wrap">
      <label className="m3-lens" title="Lens (full-frame equivalent): wide angles exaggerate depth, long lenses flatten it">
        Lens <input type="range" min={14} max={135} value={lens} onChange={(e) => onLens(Number(e.target.value))} /> <b>{lens} mm</b>
      </label>
      <div className="m3-primes">
        {PRIMES.map((mm) => (
          <button key={mm} className={lens === mm ? 'on' : ''} onClick={() => onLens(mm)}
            title={mm <= 24 ? 'Wide: big spaces, strong perspective' : mm <= 50 ? 'Normal: close to the eye' : 'Long: portraits, flattened depth'}>{mm}</button>
        ))}
      </div>
    </div>
  )
}

// --- making a model -------------------------------------------------------------------------------------------------
type MakeReply = { glb: string; front: string; label: string; ms: { cutout: number; total: number } }

/** Image > Make 3D model…: the picture goes to the AI service, the model comes back to preview and keep. */
export function ModelMaker({ source, name, onKeep, onClose }: {
  source: HTMLCanvasElement; name: string
  onKeep: (name: string, glb: string, picture: string) => Promise<void>
  onClose: () => void
}) {
  const [step, setStep] = useState('Starting')
  const [t0] = useState(() => performance.now())
  const [now, setNow] = useState(t0)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ reply: MakeReply; model: Model } | null>(null)
  const [title, setTitle] = useState(`${name} 3D`)
  const [look, setLookState] = useState<'clay' | 'colour'>('clay')
  const [lens, setLens] = useState(50)
  const [saving, setSaving] = useState(false)
  const [run, setRun] = useState(0)
  const preview = useRef('')
  if (!preview.current) preview.current = source.toDataURL('image/jpeg', 0.85)
  const busy = !result && !error

  useEffect(() => {
    const job = Math.random().toString(36).slice(2, 12)
    let stop = false
    setError('')
    setStep('Starting')
    const poll = async () => {
      try {
        const r = await (await fetch(`/ai/progress?ids=${job}`)).json() as { jobs: Record<string, { stage: string }> }
        if (!stop && r.jobs[job]?.stage) setStep(r.jobs[job].stage)
      } catch { /* the stage stays */ }
      if (!stop) timer = window.setTimeout(poll, 700)
    }
    let timer = window.setTimeout(poll, 300)
    const tick = window.setInterval(() => setNow(performance.now()), 250)
    ;(async () => {
      try {
        const s = Math.min(1, 1280 / Math.max(source.width, source.height))
        const c = document.createElement('canvas')
        c.width = Math.round(source.width * s)
        c.height = Math.round(source.height * s)
        c.getContext('2d')!.drawImage(source, 0, 0, c.width, c.height)
        const res = await fetch('/ai/model3d', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ image: c.toDataURL('image/png'), job }) })
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.detail || body.error || `The AI service answered ${res.status}`)
        if (stop) return
        setStep('Opening the model')
        const model = await loadGlb(base64ToBuffer((body as MakeReply).glb))
        if (stop) { disposeModel(model); return }
        setResult({ reply: body as MakeReply, model })
        setLookState(model.coloured ? 'colour' : 'clay')
        if ((body as MakeReply).label && !['picture', 'cut-out'].includes((body as MakeReply).label)) setTitle(`${name} ${(body as MakeReply).label} 3D`)
      } catch (e) {
        if (!stop) setError((e as Error).message)
      } finally { stop = true; window.clearTimeout(timer); window.clearInterval(tick) }
    })()
    return () => { stop = true; window.clearTimeout(timer); window.clearInterval(tick) }
  }, [run]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (result) disposeModel(result.model) }, [result])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !saving) onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose, saving])

  const keep = async () => {
    if (!result) return
    setSaving(true)
    try {
      setLook(result.model, 'clay')
      const pic = modelPicture(result.model).toDataURL('image/png')
      setLook(result.model, look)
      await onKeep(title.trim() || `${name} 3D`, result.reply.glb, pic)
    } catch (e) { setError(`Could not keep it: ${(e as Error).message}`); setSaving(false) }
  }
  const secs = Math.round((now - t0) / 1000)

  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy && !saving) onClose() }}>
      <div className="ed-dialog m3" role="dialog" aria-label="Make 3D model">
        <header className="ex-head">
          <h3><Box size={16} /> Make 3D model</h3>
          <button className="ed-icon" onClick={onClose} disabled={saving} title="Close (Esc)"><X size={16} /></button>
        </header>
        <div className="m3-body">
          <aside className="m3-side">
            <figure><img src={preview.current} alt="" /><figcaption>From {name}</figcaption></figure>
            {result && <figure><img src={result.reply.front} alt="" /><figcaption>What was modelled ({result.reply.label})</figcaption></figure>}
            <p className="ed-hint">The main subject is found and cut out, or a layer that is already cut out is used as it is. The model is smoothed and coloured from the picture (shone on from the front: the sides and back are a guess). Clay shows the shape alone.</p>
          </aside>
          <div className="m3-main">
            {result ? (
              <>
                <ModelView model={result.model} aspect={16 / 9} lens={lens} grid />
                <div className="m3-bar">
                  <span className="ed-hint">Drag to turn · right-drag to pan · wheel to move in</span>
                  <LensSlider lens={lens} onLens={setLens} />
                  {result.model.coloured && (
                    <button onClick={() => { const l = look === 'clay' ? 'colour' : 'clay'; setLook(result.model, l); setLookState(l) }}>
                      {look === 'clay' ? 'Colours' : 'Clay'}</button>
                  )}
                </div>
              </>
            ) : (
              <div className="m3-wait">
                {error ? <p className="ex-error">{error}</p> : (
                  <>
                    <Loader2 size={22} className="spin" />
                    <b>{step}</b>
                    <span>{secs} s · usually under a minute (the first time also starts ComfyUI, about 20 s more)</span>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="ed-dialog-btns m3-btns">
          {result && <label className="m3-name">Name <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} /></label>}
          {error && <button onClick={() => setRun((n) => n + 1)}><RotateCcw size={14} /> Try again</button>}
          <button onClick={onClose} disabled={saving}>{busy ? 'Cancel' : 'Close'}</button>
          <button className="primary" disabled={!result || saving} onClick={keep}>
            {saving ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Keep as a 3D asset
          </button>
        </div>
      </div>
    </div>
  )
}

// --- a 3D asset in the main view: the camera driver ---------------------------------------------------------------------
/**
 * The mouse moves the camera's base position, as in Maya (Alt is optional: nothing else uses the mouse here):
 * left-drag tumbles around the target, middle-drag pans, right-drag or the wheel dollies in and out. The panel's
 * camera moves (pan, tilt, dolly, truck, pedestal, arc, crane, zoom, dutch) go on top of that, as on a real crew.
 */
type Rig = { yaw: number; pitch: number; dist: number; target: THREE.Vector3 }
/** The rig as plain numbers (kept with a shot, to pick the camera up again later). */
export type ShotRig = { yaw: number; pitch: number; dist: number; target: number[] }
/** Where a picture taken in a 3D view came from: that plan or model asset, and the camera exactly, so "Simulate
 *  camera move" on the picture (as a layer or an asset) reopens the 3D view there instead of guessing from depth. */
export type ShotMeta = { asset: string; rig: ShotRig; moves: CamMoves; lens: number; near: number }
export type StageHandle = {
  capture: (w: number, h: number) => HTMLCanvasElement; home: () => void
  rig: () => ShotRig // the camera's base position now (the moves go on top)
}
export type Stage3D = {
  asset: Asset; moves: CamMoves; lens: number; look: 'clay' | 'colour'; grid: boolean
  dist: number; coloured: boolean; state: 'loading' | 'ready' | 'error'; error?: string
  plan?: Plan // a set built from a set plan (in metres, flown through), instead of the asset's GLB
  near: number // the cutaway: nothing nearer the camera than this (metres in a set) is drawn, so a wall behind it vanishes
  shot?: ShotMeta // start here (a picture's camera picked up again), not at the plan's start or the model's home
}
const rigFromShot = (r: ShotRig): Rig => ({ yaw: r.yaw, pitch: r.pitch, dist: r.dist, target: new THREE.Vector3(r.target[0], r.target[1], r.target[2]) })
/** A set's first lens: the picture's own when it was predicted from one (so the start view matches it), else 24 mm. */
const planLens = (plan: Plan) => plan.projection
  ? Math.round(Math.max(14, Math.min(135, 18 / Math.tan(THREE.MathUtils.degToRad(plan.projection.hfov) / 2)))) : 24
export const newStage = (asset: Asset, plan?: Plan, shot?: ShotMeta): Stage3D =>
  ({ asset, plan, moves: shot ? { ...NO_MOVE, ...shot.moves } : { ...NO_MOVE }, lens: shot?.lens ?? (plan ? planLens(plan) : 35),
    look: 'clay', grid: true, dist: 4, coloured: false, state: 'loading', near: shot?.near ?? 0, shot })

const homeRig = (lens: number, aspect: number): Rig => {
  const vfov = (vfovFor(lens, aspect) * Math.PI) / 180
  return { yaw: 0.65, pitch: 0.32, dist: (SIZE * 0.75) / Math.tan(Math.min(vfov, vfov * aspect) / 2), target: new THREE.Vector3(0, SIZE * 0.35, 0) }
}

/** The way the rig's camera looks (before the panel's moves). */
function lookDir(r: Rig) {
  return new THREE.Vector3(-Math.cos(r.pitch) * Math.sin(r.yaw), -Math.sin(r.pitch), -Math.cos(r.pitch) * Math.cos(r.yaw))
}

function pose(cam: THREE.PerspectiveCamera, r: Rig, m: CamMoves, lens: number, aspect: number, near = 0) {
  const d2r = THREE.MathUtils.degToRad
  const yaw = r.yaw + d2r(m.arc), pitch = THREE.MathUtils.clamp(r.pitch + d2r(m.crane), -1.55, 1.55)
  const dir = new THREE.Vector3(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw))
  const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
  cam.position.copy(r.target).addScaledVector(dir, r.dist)
    .addScaledVector(right, m.truck).add(new THREE.Vector3(0, m.pedestal, 0)).addScaledVector(dir, -m.dolly)
  cam.rotation.order = 'YXZ'
  cam.rotation.set(-pitch + d2r(m.tilt), yaw - d2r(m.pan), -d2r(m.roll))
  cam.aspect = aspect
  cam.fov = vfovFor(lens * m.zoom, aspect)
  cam.near = Math.max(0.005, r.dist / 500, near)
  cam.updateProjectionMatrix()
}

export function ModelStage({ stage, aspect, handle, onChange, onClose }: {
  stage: Stage3D; aspect: number
  handle: React.MutableRefObject<StageHandle | null>
  onChange: (s: Partial<Stage3D>) => void
  onClose: () => void
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const t = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; grid: THREE.GridHelper } | null>(null)
  const model = useRef<Model | null>(null)
  const rig = useRef<Rig>(stage.shot ? rigFromShot(stage.shot.rig) : stage.plan ? setStart(stage.plan) : homeRig(stage.lens, aspect))
  const latest = useRef(stage)
  latest.current = stage
  const [drag, setDrag] = useState<'' | 'tumble' | 'pan' | 'dolly'>('')
  const draw = () => {
    const x = t.current
    if (!x) return
    pose(x.camera, rig.current, latest.current.moves, latest.current.lens, aspect, latest.current.near)
    x.renderer.render(x.scene, x.camera)
  }

  useEffect(() => {
    const renderer = new THREE.WebGLRenderer({ canvas: canvas.current!, antialias: true, alpha: true })
    renderer.setPixelRatio(window.devicePixelRatio)
    renderer.setClearColor(0x000000, 0)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    const { scene, camera } = stage3()
    const grid = new THREE.GridHelper(SIZE * 6, 24, 0x8a8f98, 0x5c6068)
    scene.add(grid)
    t.current = { renderer, scene, camera, grid }
    handle.current = {
      capture: (w, h) => {
        const cam = new THREE.PerspectiveCamera()
        pose(cam, rig.current, latest.current.moves, latest.current.lens, w / h, latest.current.near)
        return model.current ? photograph(model.current, w, h, { camera: cam }) : document.createElement('canvas')
      },
      home: () => {
        const p = latest.current.plan
        rig.current = p ? setStart(p) : homeRig(latest.current.lens, aspect)
        onChange({ dist: rig.current.dist })
        draw()
      },
      rig: () => { const r = rig.current; return { yaw: r.yaw, pitch: r.pitch, dist: r.dist, target: [r.target.x, r.target.y, r.target.z] } },
    }
    return () => { renderer.dispose(); t.current = null; handle.current = null }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // the model
  useEffect(() => {
    let stop = false, loaded: Model | null = null
    ;(async () => {
      try {
        if (stage.plan) { // a set: built here, at its real size
          const set = await buildSet(stage.plan)
          loaded = { root: set.root, coloured: false, triangles: set.triangles }
          if (!stage.shot) rig.current = setStart(stage.plan)
        } else {
          const r = await fetch(stage.asset.model!)
          if (!r.ok) throw new Error(`could not read the file (${r.status})`)
          loaded = await loadGlb(await r.arrayBuffer())
        }
        if (stop) return disposeModel(loaded)
        model.current = loaded
        t.current?.scene.add(loaded.root)
        onChange({ state: 'ready', coloured: loaded.coloured, look: loaded.coloured ? 'colour' : 'clay', dist: rig.current.dist })
        draw()
      } catch (e) { if (!stop) onChange({ state: 'error', error: `Could not open the model: ${(e as Error).message}` }) }
    })()
    return () => {
      stop = true
      if (loaded) { t.current?.scene.remove(loaded.root); disposeModel(loaded) }
      model.current = null
    }
  }, [stage.asset.model, stage.plan]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (stage.plan) { // a set: the grid is on its walls and floors (and in captures, for the vanishing points)
      model.current?.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.material = stage.grid ? m.userData.clay : m.userData.plain })
      if (t.current) t.current.grid.visible = false
    } else {
      if (model.current) setLook(model.current, stage.look)
      if (t.current) t.current.grid.visible = stage.grid
    }
    draw()
  },
    [stage.look, stage.grid, stage.moves, stage.lens, stage.near]) // eslint-disable-line react-hooks/exhaustive-deps

  // fit the view in the main area at the frame's shape
  useEffect(() => {
    const el = wrap.current!
    const fit = () => {
      const x = t.current
      if (!x) return
      const w = el.clientWidth - 32, h = el.clientHeight - 32
      const cw = Math.max(64, Math.floor(Math.min(w, h * aspect)))
      x.renderer.setSize(cw, Math.floor(cw / aspect))
      draw()
    }
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    fit()
    return () => ro.disconnect()
  }, [aspect]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement | null
      if (tg instanceof HTMLInputElement || tg instanceof HTMLTextAreaElement) return
      if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey) handle.current?.home() // (Maya: F frames)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Dolly by a log step (out > 0). Orbiting a model it scales the distance; in a set it is metres, and moving in past
   *  the pivot carries the pivot forward, so the camera can travel down a hallway and through a doorway. */
  const dolly = (step: number) => {
    const r = rig.current
    if (!latest.current.plan) { r.dist = THREE.MathUtils.clamp(r.dist * Math.exp(step), 0.05, 200); return }
    const d = r.dist + step * 4
    if (d < 0.4) { r.target.addScaledVector(lookDir(r), 0.4 - d); r.dist = 0.4 } else r.dist = Math.min(d, 80)
  }

  // in a set, WASD or the arrow keys fly the camera (Q / E or Page Down / Up: down and up; Shift: faster)
  useEffect(() => {
    if (!stage.plan) return
    const held = new Set<string>()
    let fast = false, raf = 0, last = 0
    const FLY = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown']
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      const r = rig.current, speed = (fast ? 6 : 2) * dt
      const fwd = lookDir(r), right = new THREE.Vector3(Math.cos(r.yaw), 0, -Math.sin(r.yaw))
      const f = (held.has('KeyW') || held.has('ArrowUp') ? 1 : 0) - (held.has('KeyS') || held.has('ArrowDown') ? 1 : 0)
      const s = (held.has('KeyD') || held.has('ArrowRight') ? 1 : 0) - (held.has('KeyA') || held.has('ArrowLeft') ? 1 : 0)
      const u = (held.has('KeyE') || held.has('PageUp') ? 1 : 0) - (held.has('KeyQ') || held.has('PageDown') ? 1 : 0)
      r.target.addScaledVector(fwd, f * speed).addScaledVector(right, s * speed)
      r.target.y += u * speed
      draw()
      raf = held.size ? requestAnimationFrame(tick) : 0
    }
    const typing = (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement | null
      return tg instanceof HTMLInputElement || tg instanceof HTMLTextAreaElement || tg instanceof HTMLSelectElement
    }
    const down = (e: KeyboardEvent) => {
      if (!FLY.includes(e.code) || e.ctrlKey || e.metaKey || e.altKey || typing(e)) return
      e.preventDefault()
      e.stopImmediatePropagation() // (not the editor's own shortcuts: E is the eraser, the arrows step through assets)
      fast = e.shiftKey
      held.add(e.code)
      if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick) }
    }
    const up = (e: KeyboardEvent) => { if (held.delete(e.code)) e.stopImmediatePropagation(); fast = e.shiftKey }
    const clear = () => held.clear()
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', clear)
      cancelAnimationFrame(raf)
    }
  }, [stage.plan]) // eslint-disable-line react-hooks/exhaustive-deps

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const mode = e.button === 0 ? 'tumble' : e.button === 1 ? 'pan' : e.button === 2 ? 'dolly' : ''
    if (!mode || !t.current) return
    e.preventDefault()
    const el = e.currentTarget
    try { el.setPointerCapture(e.pointerId) } catch { /* (the window listeners below follow the drag anyway) */ }
    setDrag(mode)
    let lx = e.clientX, ly = e.clientY
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - lx, dy = ev.clientY - ly
      lx = ev.clientX
      ly = ev.clientY
      const r = rig.current, cam = t.current!.camera
      if (mode === 'tumble') {
        r.yaw -= dx * 0.008
        r.pitch = THREE.MathUtils.clamp(r.pitch + dy * 0.008, -1.5, 1.5)
      } else if (mode === 'pan') {
        const k = (2 * (latest.current.plan ? Math.max(r.dist, 3) : r.dist) * Math.tan((cam.fov * Math.PI) / 360)) / el.clientHeight
        const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0)
        const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1)
        r.target.addScaledVector(right, -dx * k).addScaledVector(up, dy * k)
      } else dolly((dy - dx) * 0.006)
      draw()
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      setDrag('')
      onChange({ dist: rig.current.dist })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  const wheel = (e: React.WheelEvent) => {
    dolly(e.deltaY * 0.0012)
    draw()
    onChange({ dist: rig.current.dist })
  }

  return (
    <div className="m3-stage" ref={wrap}>
      <canvas ref={canvas} className={drag ? `drag-${drag}` : ''} onPointerDown={down} onWheel={wheel}
        onContextMenu={(e) => e.preventDefault()} onAuxClick={(e) => e.preventDefault()}
        onMouseDown={(e) => { if (e.button === 1) e.preventDefault() }} />
      {stage.state !== 'ready' && (
        <div className="m3-stage-note">
          {stage.state === 'error' ? <p className="ex-error">{stage.error}</p> : <><Loader2 size={20} className="spin" /> Opening {stage.asset.name}…</>}
        </div>
      )}
      <div className="m3-stage-hud">
        <Box size={13} /> {stage.asset.name}{stage.plan ? ' (3D set)' : ''} · {Math.round(stage.lens * stage.moves.zoom)} mm
        <span>{stage.plan
          ? 'Left-drag look round · middle-drag pan · right-drag or wheel dolly · WASD / arrows fly, Q E down / up, Shift faster · F back to the start'
          : 'Left-drag tumble · middle-drag pan · right-drag or wheel dolly · F frames it'}</span>
      </div>
    </div>
  )
}

/** The left panel of a 3D view: the crew's moves and the look. The lens, the cutaway and taking the shot are in the
 *  bar under the view (ShotBar). */
export function ModelPanel({ stage, onChange, handle }: {
  stage: Stage3D
  onChange: (s: Partial<Stage3D>) => void
  handle: React.MutableRefObject<StageHandle | null>
}) {
  const ready = stage.state === 'ready'
  return (
    <div className="m3-panel">
      <h4>{stage.plan ? '3D set camera' : '3D camera'}</h4>
      <p className="ed-hint">Mouse in the view, as in Maya: left-drag tumbles, middle-drag pans, right-drag or the wheel dollies. Or drag the moves below.
        {stage.plan && ' WASD or the arrow keys fly the camera; Q and E go down and up; Shift goes faster.'}</p>
      <CameraControls moves={stage.moves} scene={{ depth: stage.dist, mm: stage.lens }} onMoves={(moves) => onChange({ moves })} />
      <label className="m3-check"><input type="checkbox" checked={stage.grid} onChange={(e) => onChange({ grid: e.target.checked })} />
        {stage.plan ? ' Wall looks and the 1 m floor grid (off: plain grey; shows in shots)' : ' Ground grid (not in shots)'}</label>
      {stage.coloured && (
        <button className="ed-btn" onClick={() => onChange({ look: stage.look === 'clay' ? 'colour' : 'clay' })}>{stage.look === 'clay' ? 'Show colours' : 'Show as clay'}</button>
      )}
      <button className="ed-btn" onClick={() => handle.current?.home()} disabled={!ready}><RotateCcw size={14} /> {stage.plan ? 'Back to the start (F)' : 'Frame the model (F)'}</button>
    </div>
  )
}

/** Under a 3D view: the lens, the cutaway (sets), and Copy: the shot goes on the clipboard, to paste where it is
 *  wanted (Layers: a new layer; Project frames: a new frame; Project assets: a new picture asset). */
export function ShotBar({ stage, onChange, onCopy, copied }: {
  stage: Stage3D; onChange: (s: Partial<Stage3D>) => void; onCopy: () => void; copied: boolean
}) {
  const ready = stage.state === 'ready'
  return (
    <div className="m3-shotbar">
      <LensSlider lens={stage.lens} onLens={(lens) => onChange({ lens })} />
      {stage.plan && (
        <label className="m3-near" title="Walls nearer the camera than this are not drawn: back the camera out through a wall and cut it away">
          <span>Cut away walls nearer than</span>
          <input type="range" min={0} max={60} value={Math.round(stage.near * 10)} onChange={(e) => onChange({ near: Number(e.target.value) / 10 })} />
          <b>{stage.near ? `${stage.near.toFixed(1)} m` : 'off'}</b>
        </label>
      )}
      <button className={`ed-btn primary m3-copy ${copied ? 'done' : ''}`} onClick={onCopy} disabled={!ready}
        title="Copy the shot (at the frame's shape). Then click Layers, Project frames or Project assets and press Ctrl+V">
        {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy shot'}
      </button>
    </div>
  )
}
