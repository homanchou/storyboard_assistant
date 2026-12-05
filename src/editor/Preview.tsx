/**
 * Preview: the timeline played in a window, each shot for its duration.
 *  - Animatic: each shot's frame as drawn, cut to the next.
 *  - Previz: the shots' 3D sets drawn live. The camera holds on each shot, then flies to the next over the end of it
 *    (when both are views of the same sets); the drawn layers are on
 *    cards at their depths (cards.ts), fading out and in as it goes. Seen through the shot's camera, or from a free
 *    camera (the mouse moves it, as in the scene editor) that sees the shot's camera as a model with its frustum. A shot
 *    with no 3D scene, or on another set, is a cut, its frame shown as drawn.
 * Each set is loaded once, before playing.
 */
import { useEffect, useRef, useState } from 'react'
import { Box, Camera, ChevronLeft, ChevronRight, Loader2, Pause, Play, X } from 'lucide-react'
import type { Asset, Project, SceneEdits, Smart3D } from './api'
import { composite, ctx2d, sceneOf, shown, DEFAULT_DEPTH, type FrameDoc } from './doc'
import { plant, planeOf, poseOf, type Pose } from './cards'
import { View3D, normStyle, type LiveLayer } from './view3d'
import { loadSets, piecesOf, setsKey, type SetPiece } from './SceneEditor'
import { useSize } from './AssetWindow'
import { fmtTime } from './ExportDialog'

export type PreviewMode = 'animatic' | 'previz'
type ShotData = {
  id: string; n: number; name: string; start: number; seconds: number; pic: HTMLCanvasElement
  smart: Smart3D | null; set: string; pieces: SetPiece[]; moved: Record<string, SceneEdits> // (each set's objects moved in this frame: they glide to the next's)
  pose: Pose | null; cards: LiveLayer[]; first: number // (its first card among its set's)
  dialogue?: string; action?: string
}
const FLY = 1 // s: the camera's flight to the next shot, over the end of a shot (at most half of it)
const ease = (k: number) => k * k * (3 - 2 * k)

export default function Preview({ project, assets, getDoc, startAt, mode: mode0, onMode, onClose, embedded, goTo, playSignal, onShot }: {
  project: Project; assets: Asset[]; getDoc: (id: string) => Promise<FrameDoc>; startAt: number
  mode: PreviewMode; onMode: (m: PreviewMode) => void; onClose: () => void
  embedded?: boolean // (the Preview workspace: in the page, not over it)
  goTo?: string | null // (a frame: show its shot, when it is not the one shown)
  playSignal?: number // (it changed: play from the shot shown)
  onShot?: (id: string) => void // (the shot shown, when it is not playing)
}) {
  const [mode, setModeState] = useState<PreviewMode>(mode0)
  const setMode = (m: PreviewMode) => { setModeState(m); onMode(m) }
  const [through, setThrough] = useState(true)
  const [shots, setShots] = useState<ShotData[] | null>(null)
  const [loading, setLoading] = useState('Loading the shots…')
  const [error, setError] = useState('')
  const [t, setT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const flat = useRef<HTMLCanvasElement>(null)
  const size = useSize(stage)
  const views = useRef(new Map<string, View3D>()) // one per 3D set
  const homed = useRef(new Set<string>())
  const frame = { width: project.frameWidth, height: project.frameHeight }
  const total = shots?.length ? shots[shots.length - 1].start + shots[shots.length - 1].seconds : 0

  // load every shot (its picture as drawn; for previz its camera and its layers' cards), then each set once
  useEffect(() => {
    let stop = false
    ;(async () => {
      try {
        const out: ShotData[] = []
        let at = 0
        for (let i = 0; i < project.timeline.length; i++) {
          const id = project.timeline[i]
          setLoading(`Loading shot ${i + 1} of ${project.timeline.length}…`)
          const d = await getDoc(id)
          if (stop) return
          const sm = sceneOf(d)?.smart
          const pieces = piecesOf(d)
          const smart = sm?.kind === '3d' && pieces.some((p) => p.visible && assets.some((a) => a.id === p.smart.asset && a.model)) ? sm : null
          const set = smart ? setsKey(pieces, assets) : ''
          const moved = Object.fromEntries(pieces.map((p) => [p.key, p.smart.moved ?? {}]))
          const pose = smart && poseOf(smart)
          const cards: LiveLayer[] = []
          if (pose) for (const l of d.layers) {
            if (l.scene || !shown(l, d.layers) || l.smart?.kind === 'set') continue
            const c = plant(l, pose, d, l.depth ?? DEFAULT_DEPTH, planeOf(d.layers, l, pose))
            if (c) cards.push({ card: c, opacity: l.opacity, front: l.depth === undefined })
          }
          const text = project.frames.find((f) => f.id === id)?.text ?? {}
          const seconds = project.durations[id] ?? 2
          out.push({ id, n: i + 1, name: d.name, start: at, seconds, pic: composite(d, { background: '#ffffff' }), smart, set, pieces, moved, pose, cards, first: 0,
            dialogue: text.dialogue, action: text.action })
          at += seconds
        }
        const sets = [...new Set(out.flatMap((s) => (s.smart ? [s.set] : [])))]
        for (let k = 0; k < sets.length; k++) {
          const key = sets[k], first = out.find((s) => s.set === key)!
          setLoading(`Opening the 3D sets of “${first.name}” (${k + 1} of ${sets.length})…`)
          const canvas = document.createElement('canvas')
          const x = new View3D(canvas)
          x.fill = true
          x.aspect = frame.width / frame.height
          await loadSets(x, first.pieces, assets)
          if (stop) { x.dispose(); return }
          const list: LiveLayer[] = []
          for (const s of out) if (s.smart && s.set === key) { s.first = list.length; list.push(...s.cards) }
          x.setLayers(list, frame.height)
          views.current.set(key, x)
        }
        if (stop) return
        setShots(out)
        setT(out[Math.min(out.length - 1, Math.max(0, startAt))]?.start ?? 0)
        setLoading('')
      } catch (e) { if (!stop) setError(`Could not load the preview: ${(e as Error).message}`) }
    })()
    const vs = views.current
    return () => { stop = true; for (const x of vs.values()) { x.dispose(); x.renderer.domElement.remove() } vs.clear() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // the shot's box in the stage: the frame's shape, as big as fits
  const aspect = frame.width / frame.height
  const bw = Math.max(1, Math.min(size.w - 24, (size.h - 24) * aspect)), bh = bw / aspect
  const box = { x: (size.w - bw) / 2, y: (size.h - bh) / 2, w: bw, h: bh }

  useEffect(() => {
    const h = host.current
    if (!h || !shots) return
    for (const x of views.current.values()) {
      const c = x.renderer.domElement
      if (c.parentElement !== h) h.appendChild(c)
      x.setSize(Math.round(box.w), Math.round(box.h))
    }
  }, [shots, box.w, box.h]) // eslint-disable-line react-hooks/exhaustive-deps

  const shotAt = (time: number) => {
    if (!shots?.length) return -1
    const i = shots.findIndex((s) => time < s.start + s.seconds)
    return i < 0 ? shots.length - 1 : i
  }
  const cur = shotAt(t)

  // a shot's length changed on the timeline: the times follow (the pictures stay loaded)
  const lengths = JSON.stringify(project.timeline.map((id) => project.durations[id] ?? 2))
  useEffect(() => {
    if (!shots) return
    let at = 0, moved = false
    const out = shots.map((s) => {
      const seconds = project.durations[s.id] ?? 2
      const z = s.start === at && s.seconds === seconds ? s : (moved = true, { ...s, start: at, seconds })
      at += seconds
      return z
    })
    if (moved) { const i = cur; setShots(out); if (i >= 0) setT(out[i].start) }
  }, [lengths]) // eslint-disable-line react-hooks/exhaustive-deps
  // another frame opened (a shot clicked on the timeline): it is shown
  useEffect(() => {
    if (!shots || !goTo || shots[cur]?.id === goTo) return
    const i = shots.findIndex((s) => s.id === goTo)
    if (i >= 0) { setPlaying(false); setT(shots[i].start) }
  }, [goTo, shots]) // eslint-disable-line react-hooks/exhaustive-deps
  // Play pressed on the timeline (now or before the shots were loaded)
  const played = useRef(0)
  useEffect(() => {
    if (!shots || !playSignal || played.current === playSignal) return
    played.current = playSignal
    setPlaying(true)
  }, [playSignal, shots])
  // the shot shown, once it stays (not while it plays): its frame opens, for its notes
  const shownId = shots && cur >= 0 ? shots[cur].id : null
  useEffect(() => { if (shownId && !playing) onShot?.(shownId) }, [shownId, playing]) // eslint-disable-line react-hooks/exhaustive-deps

  // the picture at time t
  useEffect(() => {
    if (!shots?.length) return
    const i = shotAt(t), s = shots[i], next = shots[i + 1]
    const show3d = mode === 'previz' && !!s.smart
    let live: View3D | null = null
    if (show3d) {
      const x = views.current.get(s.set)!
      live = x
      const u = t - s.start, fly = Math.min(FLY, s.seconds / 2)
      let to = s, k = 0
      if (next?.smart && next.set === s.set && u > s.seconds - fly) { to = next; k = ease(Math.min(1, (u - (s.seconds - fly)) / fly)) }
      const a = s.pose!, b = to.pose!
      x.shotPose = { position: a.position.clone().lerp(b.position, k), quaternion: a.quaternion.clone().slerp(b.quaternion, k), vfov: a.vfov + (b.vfov - a.vfov) * k }
      x.throughShot = through
      x.blendMoved(s.moved, to.moved, k)
      if (!through && !homed.current.has(s.set)) { homed.current.add(s.set); x.home() }
      x.style = normStyle((k < 0.5 ? s : to).smart!.style)
      const alphas = new Array<number>(shots.filter((z) => z.smart && z.set === s.set).reduce((n, z) => n + z.cards.length, 0)).fill(0)
      const put = (z: ShotData, v: number) => { for (let j = 0; j < z.cards.length; j++) alphas[z.first + j] = v }
      if (to === s) put(s, 1)
      else { put(s, k < 0.5 ? 1 - 2 * k : 0); put(to, k > 0.5 ? 2 * k - 1 : 0) }
      x.fadeLayers(alphas)
    }
    for (const x of views.current.values()) x.renderer.domElement.style.display = x === live ? 'block' : 'none'
    const c = flat.current
    if (c) {
      c.style.display = show3d ? 'none' : 'block'
      if (!show3d) {
        const W = Math.round(box.w), H = Math.round(box.h)
        if (c.width !== W || c.height !== H) { c.width = W; c.height = H }
        const g = ctx2d(c)
        g.fillStyle = '#ffffff'
        g.fillRect(0, 0, W, H)
        const k = Math.min(W / s.pic.width, H / s.pic.height)
        g.imageSmoothingQuality = 'high'
        g.drawImage(s.pic, (W - s.pic.width * k) / 2, (H - s.pic.height * k) / 2, s.pic.width * k, s.pic.height * k)
      }
    }
  }, [t, mode, through, shots, box.w, box.h]) // eslint-disable-line react-hooks/exhaustive-deps

  // the clock
  useEffect(() => {
    if (!playing || !shots) return
    const t0 = t >= total - 1e-3 ? 0 : t, p0 = performance.now()
    let raf = 0
    const step = () => {
      const now = t0 + (performance.now() - p0) / 1000
      if (now >= total) { setT(total); setPlaying(false); return }
      setT(now)
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [playing, shots]) // eslint-disable-line react-hooks/exhaustive-deps

  const goShot = (i: number) => { if (!shots?.length) return; setPlaying(false); setT(shots[Math.max(0, Math.min(shots.length - 1, i))].start) }
  const prev = () => { if (shots && cur >= 0) goShot(t - shots[cur].start > 0.3 ? cur : cur - 1) }
  const next = () => goShot(cur + 1)

  // keys: space plays or pauses, arrows step shots, Escape closes
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement || (e.target as HTMLElement)?.isContentEditable) return
      if (embedded && (e.ctrlKey || e.metaKey || e.altKey)) return
      let done = true
      if (e.key === ' ') setPlaying((p) => !p)
      else if (e.key === 'ArrowLeft') prev()
      else if (e.key === 'ArrowRight') next()
      else if (e.key === 'Home') goShot(0)
      else if (e.key === 'Escape' && !embedded) onClose()
      else done = false
      if (done) { e.preventDefault(); e.stopImmediatePropagation() }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }) // (fresh each render: the handlers read the current shot)

  // the free camera: the mouse as in the scene editor
  const live = mode === 'previz' && !through && cur >= 0 && shots?.[cur]?.smart ? views.current.get(shots[cur].set) ?? null : null
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!live) return
    const m = View3D.orbitGesture(e) // (no Alt combos)
    if (!m) return
    e.preventDefault()
    let lx = e.clientX, ly = e.clientY
    const move = (ev: PointerEvent) => { live.drag(m, ev.clientX - lx, ev.clientY - ly); lx = ev.clientX; ly = ev.clientY }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const s = cur >= 0 ? shots![cur] : null
  const text = s ? project.frames.find((f) => f.id === s.id)?.text ?? {} : {} // (as now: edited under the player)
  const any3d = !!shots?.some((z) => z.smart)
  const body = (
      <div className={`pv-body ${embedded ? 'pv-embed' : ''}`} role={embedded ? 'region' : 'dialog'} aria-label="Preview">
        <div className="pv-head">
          <b>Preview</b>
          <div className="ed-seg pv-seg" role="radiogroup" aria-label="What plays">
            <button role="radio" aria-checked={mode === 'animatic'} className={mode === 'animatic' ? 'on' : ''} onClick={() => setMode('animatic')}
              title="Each shot's frame as drawn, held for its duration, cut to the next">Animatic</button>
            <button role="radio" aria-checked={mode === 'previz'} className={mode === 'previz' ? 'on' : ''} onClick={() => setMode('previz')}
              title="The 3D sets live: the camera flies from shot to shot, the drawings fade over on cards in the set">Previz</button>
          </div>
          {mode === 'previz' && <div className="ed-seg pv-seg" role="radiogroup" aria-label="How to look">
            <button role="radio" aria-checked={through} className={through ? 'on' : ''} onClick={() => setThrough(true)} title="See what the shot's camera sees"><Camera size={13} /> Through the camera</button>
            <button role="radio" aria-checked={!through} className={!through ? 'on' : ''} onClick={() => setThrough(false)}
              title="Look around the set while it plays (drag to orbit, as in the scene editor), the shot's camera shown flying through it"><Box size={13} /> Free view</button>
          </div>}
          {mode === 'previz' && shots && !any3d && <span className="ed-hint">No shot has a 3D scene: they play as drawn.</span>}
          {!embedded && <button className="ed-icon pv-close" onClick={onClose} title="Close (Esc)"><X size={16} /></button>}
        </div>
        <div className="pv-stage" ref={stage}>
          <div className="pv-shot" ref={host} style={{ left: box.x, top: box.y, width: box.w, height: box.h }} onPointerDown={down}
            onWheel={(e) => { if (live) { live.dolly(e.deltaY * 0.0012); live.draw() } }} onContextMenu={(e) => e.preventDefault()}>
            <canvas ref={flat} />
          </div>
          {(loading || error) && <p className="pv-msg">{error ? <span className="ex-error">{error}</span> : <><Loader2 size={18} className="ed-spin" /> {loading}</>}</p>}
        </div>
        <div className="pv-foot">
          <button className="ed-icon" onClick={prev} disabled={!shots} title="Previous shot (←)"><ChevronLeft size={18} /></button>
          <button className="ed-icon pv-play" onClick={() => setPlaying((p) => !p)} disabled={!shots} title="Play / pause (Space)">{playing ? <Pause size={18} /> : <Play size={18} />}</button>
          <button className="ed-icon" onClick={next} disabled={!shots} title="Next shot (→)"><ChevronRight size={18} /></button>
          <div className="pv-scrub">
            {shots?.slice(1).map((z) => <i key={z.id} style={{ left: `${(z.start / Math.max(1e-6, total)) * 100}%` }} />)}
            <input type="range" min={0} max={total || 1} step={0.01} value={t} disabled={!shots} aria-label="Time"
              onChange={(e) => { setPlaying(false); setT(Number(e.target.value)) }} />
          </div>
          <span className="pv-time">{fmtTime(t)} / {fmtTime(total)}</span>
        </div>
        <div className="pv-notes">
          {s && <><b>{s.n} · {s.name}</b>{text.dialogue && <span>{text.dialogue}</span>}{text.action && <em>{text.action}</em>}</>}
        </div>
      </div>
  )
  if (embedded) return body
  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      {body}
    </div>
  )
}
