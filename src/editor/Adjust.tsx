/**
 * Image adjustments (the Image menu): changes made to the pixels of one layer, or of an asset's image, in place.
 * They are destructive (Ctrl+Z still undoes one), so duplicate the layer or asset first to keep the original.
 *
 * While one is open its controls take the place of the tool options, the result shows in the frame instead of
 * the layer (in context, with the other layers), and Apply or Cancel (Esc) ends it. The virtual camera is one of
 * them: its own view takes the place of the frame while it is open (CameraTool's CameraView).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Loader2, Sparkles, X } from 'lucide-react'
import { aiEdit, aiBoardStyle } from './api'
import { boardSketch, SKETCH_DEFAULTS, workSize, type SceneObject, type SketchOptions } from './boardSketch'
import { toDepth, type DepthMap } from '../lab/CameraLab'
import {
  alphaMask, ctx2d, IDENTITY, imageData, invert, newCanvas, polygonPath, selectionMask, silhouette, toFrameCanvas,
  type Layer, type Mat, type Pt,
} from './doc'

export type AdjKind = 'camera' | 'levels' | 'prompt' | 'sketch'
export const ADJUSTMENTS: { kind: AdjKind; label: string; ai?: boolean }[] = [
  { kind: 'camera', label: 'Simulate camera move…', ai: true },
  { kind: 'levels', label: 'Brightness / Contrast…' },
  { kind: 'prompt', label: 'Change with AI prompt…', ai: true },
  { kind: 'sketch', label: 'Board style…', ai: true },
]
export const adjustLabel = (k: AdjKind) => ADJUSTMENTS.find((a) => a.kind === k)!.label.replace('…', '')

/** What replaces the layer's pixels: a canvas and the matrix that places it in the frame. `layers`: in a frame the
 *  result is several layers, bottom first (the layer becomes the first, the others are new layers above it);
 *  `canvas` is them all together (an asset gets that: it has no layers). */
export type Preview = {
  canvas: HTMLCanvasElement; matrix: Mat
  layers?: { canvas: HTMLCanvasElement; name: string; opacity?: number }[]
  // shown side by side with the original in the main area instead of in place (Board style's trace)
  compare?: { original: HTMLCanvasElement; title: string; status: string; busy: boolean }
}

/** The layer being adjusted, as it was when the adjustment opened. */
export type Target = {
  docId: string
  name: string // "layer “Sky”" or "asset “Street”"
  layer: Layer
  width: number; height: number // the frame's size
  selection: Pt[] | null
  alone: HTMLCanvasElement // the layer by itself in frame space (full opacity, transparent around it)
  context: HTMLCanvasElement // the layers up to and including it, on white: what it looks like in place
  opaque: boolean // it covers (nearly) the whole frame
}

/** A drawing (black, white and grey) rather than a photo or a colour picture. */
export function looksDrawn(c: HTMLCanvasElement) {
  const p = newCanvas(128, 128)
  const x = ctx2d(p)
  x.drawImage(c, 0, 0, 128, 128)
  const d = x.getImageData(0, 0, 128, 128).data
  let sum = 0, n = 0
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue
    const lo = Math.min(d[i], d[i + 1], d[i + 2]), hi = Math.max(d[i], d[i + 1], d[i + 2])
    if (lo > 235) continue // blank paper
    sum += hi - lo
    n++
  }
  return n < 64 || sum / n < 14
}

/** An AI result made into the layer's new pixels: inside the selection (all of it without one) it is the result,
 *  cut to its own outline when the layer was a cut-out; outside it the layer stays as it was. Frame space. */
async function blend(t: Target, url: string) {
  const w = t.width, h = t.height
  const res = imageData(await toFrameCanvas(url, w, h))
  const old = imageData(t.alone)
  const oldA = alphaMask(old)
  const region = t.selection ? selectionMask(t.selection, w, h, 3) : null
  const keep = t.opaque ? null : silhouette(res)
  const out = new ImageData(w, h)
  for (let i = 0; i < w * h; i++) {
    const k = i * 4, r = region ? region[i] : 1
    const wNew = r * (keep ? keep[i] : 1)
    const wOld = oldA[i] * (1 - r)
    const sum = wNew + wOld
    if (sum <= 0) continue
    for (let c = 0; c < 3; c++) out.data[k + c] = (res.data[k + c] * wNew + old.data[k + c] * wOld) / sum
    out.data[k + 3] = Math.min(1, sum) * 255
  }
  const canvas = newCanvas(w, h)
  ctx2d(canvas).putImageData(out, 0, 0)
  return canvas
}

/** What the AI is shown: an opaque layer in place (with what is under it), any other layer alone on white. */
function aiInput(t: Target) {
  if (t.opaque) return t.context.toDataURL('image/jpeg', 0.92)
  const c = newCanvas(t.width, t.height)
  const x = ctx2d(c)
  x.fillStyle = '#fff'
  x.fillRect(0, 0, c.width, c.height)
  x.drawImage(t.alone, 0, 0)
  return c.toDataURL('image/jpeg', 0.92)
}

type Option = { key: string; thumb?: string; canvas?: HTMLCanvasElement; error?: string }

export default function AdjustPanel({ kind, target, aiReady, onPreview, onApply, onCancel, camera }: {
  kind: AdjKind
  target: Target
  aiReady: boolean
  onPreview: (p: Preview | null) => void
  onApply: (p: Preview, label: string) => void
  onCancel: () => void
  camera?: React.ReactNode // the camera's moves (its view and Apply are in the main area)
}) {
  return (
    <div className="ed-adj">
      <h4>{adjustLabel(kind)}</h4>
      <p className="ed-hint">On {target.name}{target.selection && kind !== 'camera' ? ', inside the selection' : ''}.</p>
      {kind === 'camera' && camera}
      {kind === 'levels' && <Levels target={target} onPreview={onPreview} onApply={onApply} onCancel={onCancel} />}
      {kind === 'prompt' &&
        <AiAdjust kind={kind} target={target} aiReady={aiReady} onPreview={onPreview} onApply={onApply} onCancel={onCancel} />}
      {kind === 'sketch' && <BoardStyle target={target} aiReady={aiReady} onPreview={onPreview} onApply={onApply} onCancel={onCancel} />}
      {kind === 'camera' && <button className="ed-btn" onClick={onCancel}><X size={14} /> Cancel (Esc)</button>}
      {kind === 'camera' ? (
        <p className="ed-hint">Apply keeps the original: the view becomes a new {target.name.startsWith('asset') ? 'asset' : 'layer above this one'}.
          {!target.opaque ? ' Transparent parts of the layer become white paper.' : ''}</p>
      ) : (
        <p className="ed-hint ed-adj-warn">This replaces the pixels when applied: to keep the original,
          cancel and duplicate the {target.name.startsWith('asset') ? 'asset' : 'layer (Ctrl+J)'} first. Ctrl+Z undoes it.</p>
      )}
    </div>
  )
}

function Buttons({ can, onApply, onCancel, busy, label = 'Apply' }: { can: boolean; onApply: () => void; onCancel: () => void; busy?: boolean; label?: string }) {
  return (
    <div className="ed-adj-btns">
      <button className="ed-btn primary" onClick={onApply} disabled={!can || busy}><Check size={14} /> {label}</button>
      <button className="ed-btn" onClick={onCancel}><X size={14} /> Cancel</button>
    </div>
  )
}

function Levels({ target, onPreview, onApply, onCancel }: {
  target: Target; onPreview: (p: Preview | null) => void; onApply: (p: Preview, label: string) => void; onCancel: () => void
}) {
  const [b, setB] = useState(0)
  const [c, setC] = useState(0)
  const out = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    const src = target.layer.canvas
    const cv = out.current ?? (out.current = newCanvas(src.width, src.height))
    const x = ctx2d(cv)
    x.save()
    x.clearRect(0, 0, cv.width, cv.height)
    x.drawImage(src, 0, 0)
    if (target.selection) { // only inside the selection (in the layer's own pixels)
      const m = invert(target.layer.matrix)
      x.setTransform(...m)
      polygonPath(x, target.selection)
      x.clip()
      x.setTransform(1, 0, 0, 1, 0, 0)
    }
    x.clearRect(0, 0, cv.width, cv.height)
    x.filter = `brightness(${1 + b / 100}) contrast(${1 + c / 100})`
    x.drawImage(src, 0, 0)
    x.restore()
    onPreview(b || c ? { canvas: cv, matrix: target.layer.matrix } : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b, c])
  const apply = () => {
    const cv = out.current
    if (cv) onApply({ canvas: cv, matrix: target.layer.matrix }, `Brightness ${b}, contrast ${c}`)
  }
  return (
    <>
      <Range label="Brightness" value={b} onChange={setB} />
      <Range label="Contrast" value={c} onChange={setC} />
      <button className="ed-btn" onClick={() => { setB(0); setC(0) }} disabled={!b && !c}>Reset</button>
      <Buttons can={!!(b || c)} onApply={apply} onCancel={onCancel} />
    </>
  )
}

function Range({ label, value, onChange, min = -100, max = 100, reset = 0, title }: {
  label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; reset?: number; title?: string
}) {
  return (
    <label className="ed-slider" title={title}>
      <span style={{ gridArea: 'label' }}>{label}</span>
      <input style={{ gridArea: 'range' }} type="range" min={min} max={max} value={value} onChange={(e) => onChange(+e.target.value)}
        onDoubleClick={() => onChange(reset)} />
      <input style={{ gridArea: 'num' }} type="number" min={min} max={max} value={value}
        onChange={(e) => onChange(Math.max(min, Math.min(max, Math.round(+e.target.value) || 0)))} />
    </label>
  )
}

/** Board style: traced (instant, the default), or redrawn by the AI. */
function BoardStyle({ target, aiReady, onPreview, onApply, onCancel }: {
  target: Target; aiReady: boolean
  onPreview: (p: Preview | null) => void; onApply: (p: Preview, label: string) => void; onCancel: () => void
}) {
  const [mode, setMode] = useState<'trace' | 'ai'>('trace')
  const pick = (m: 'trace' | 'ai') => { if (m !== mode) { onPreview(null); setMode(m) } }
  return (
    <>
      <div className="ed-seg">
        <button className={mode === 'trace' ? 'on' : ''} onClick={() => pick('trace')} title="Flat grey shapes and a few straight strokes, worked out instantly">Trace</button>
        <button className={mode === 'ai' ? 'on' : ''} onClick={() => pick('ai')} title="The AI redraws it from an example of the artist's drawings (slower)">AI redraw</button>
      </div>
      {mode === 'trace'
        ? <Trace target={target} aiReady={aiReady} onPreview={onPreview} onApply={onApply} onCancel={onCancel} />
        : <AiAdjust kind="sketch" target={target} aiReady={aiReady} onPreview={onPreview} onApply={onApply} onCancel={onCancel} />}
    </>
  )
}

/** A canvas drawn only inside the selection (and inside the layer's own shape, for a cut-out layer). */
function within(t: Target, c: HTMLCanvasElement) {
  const out = newCanvas(t.width, t.height)
  const x = ctx2d(out)
  if (t.selection) { polygonPath(x, t.selection); x.clip() }
  x.drawImage(c, 0, 0)
  if (!t.opaque) { x.globalCompositeOperation = 'destination-in'; x.drawImage(t.alone, 0, 0) }
  return out
}

/** The picture's depth (metres), from the AI service's depth model; null when it is off. */
async function readDepth(image: string): Promise<DepthMap | null> {
  try {
    const r = await fetch('/ai/cam/depth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image, kind: 'photo' }) })
    if (!r.ok) return null
    return toDepth(await r.json())
  } catch { return null }
}

/** The things in the picture (tables, stools, lanterns…) from the AI service's object finder, with masks at the
 *  trace's working size. A string when the service is too old to have it (it needs a restart). */
async function readObjects(src: HTMLCanvasElement): Promise<SceneObject[] | string | null> {
  const { w, h } = workSize(src.width, src.height)
  const small = newCanvas(w, h)
  const sx = ctx2d(small)
  sx.imageSmoothingQuality = 'high'
  sx.drawImage(src, 0, 0, w, h)
  const RESTART = 'the object finder is new: restart pnpm dev to load it'
  try {
    // an AI service started before the object finder existed does not answer it (and may never reply): ask first
    const health = (await (await fetch('/ai/health')).json()) as { features?: string[] }
    if (!health.features?.includes('objects')) return RESTART
    const r = await fetch('/ai/objects', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: small.toDataURL('image/jpeg', 0.92), width: w, height: h }),
      signal: AbortSignal.timeout(120_000) }) // first use loads the models; a busy GPU queues it
    if (r.status === 404) return RESTART
    if (!r.ok) return null
    const j = (await r.json()) as { objects: { label: string; score: number; box: [number, number, number, number]; bits: string }[] }
    return j.objects.map((o) => {
      const [x0, y0, x1, y1] = o.box
      const n = (x1 - x0) * (y1 - y0)
      const packed = Uint8Array.from(atob(o.bits), (c) => c.charCodeAt(0))
      const mask = new Uint8Array(n)
      for (let i = 0; i < n; i++) mask[i] = (packed[i >> 3] >> (7 - (i & 7))) & 1
      return { label: o.label, score: o.score, box: o.box, mask }
    })
  } catch { return null }
}

type SceneRead = { depth: DepthMap | null; objects: SceneObject[] | string | null }
/** Depth and objects for a picture, read once and shared: reopening Board style (or React mounting the panel twice in
 *  development) reuses the same read instead of queueing more GPU work behind it. Failed reads are not kept, so they
 *  are tried again next time (after the AI service restarts, say). */
const sceneReads = new Map<string, Promise<SceneRead>>()
function readScene(src: HTMLCanvasElement): Promise<SceneRead> {
  const image = src.toDataURL('image/jpeg', 0.9)
  const hit = sceneReads.get(image)
  if (hit) return hit
  // one after the other: the service does one GPU job at a time anyway
  const p = readDepth(image).then(async (depth) => ({ depth, objects: await readObjects(src) }))
  p.then((r) => { if (!r.depth || !Array.isArray(r.objects)) sceneReads.delete(image) })
  sceneReads.set(image, p)
  while (sceneReads.size > 4) sceneReads.delete(sceneReads.keys().next().value!)
  return p
}

/** The trace's passes, in the order the artist builds a background. Each one, once switched on, is a layer of its own. */
type StepKey = 'under' | 'floor' | 'walls' | 'objects'
const STEPS: { key: StepKey; label: string; hint: string }[] = [
  { key: 'floor', label: 'Floor', hint: 'The grey base tone; the horizon, and below it the floor in its own grey with a light perspective grid' },
  { key: 'walls', label: 'Walls & ceiling', hint: 'The ceiling and walls, each a slightly different grey, with only the picture\'s strong lines that already run along their perspective' },
  { key: 'under', label: 'Desaturated original', hint: 'The picture, grey with more contrast, faintly over the room (under the objects): its detail to draw over' },
  { key: 'objects', label: 'Objects', hint: 'Tables, chairs, lights, windows, doorways… as their silhouettes, with a few quiet strokes on their strong edges' },
]
type StepState = { on: boolean; opacity: number }
const STEP_DEFAULTS: Record<StepKey, StepState> = {
  under: { on: true, opacity: 8 }, floor: { on: true, opacity: 100 }, walls: { on: true, opacity: 100 }, objects: { on: true, opacity: 100 },
}

/** Board style, traced, step by step: the original and the result side by side in the main area, and here a stack of
 *  the passes to switch on one after another (each with its opacity). Save or cancel at any step. */
function Trace({ target, aiReady, onPreview, onApply, onCancel }: {
  target: Target; aiReady: boolean; onPreview: (p: Preview | null) => void; onApply: (p: Preview, label: string) => void; onCancel: () => void
}) {
  const [o, setO] = useState<SketchOptions>(SKETCH_DEFAULTS)
  const [contrast, setContrast] = useState(60) // the under-drawing's extra contrast, %
  const [steps, setSteps] = useState(STEP_DEFAULTS)
  const [open, setOpen] = useState<StepKey>('floor')
  const [flatten, setFlatten] = useState(true) // save as one layer, or a layer per pass
  const [info, setInfo] = useState('')
  const [depth, setDepth] = useState<DepthMap | null | undefined>(undefined) // undefined: still reading
  const [objects, setObjects] = useState<SceneObject[] | string | null | undefined>(undefined)
  const [sketch, setSketch] = useState<{ base: HTMLCanvasElement; floor: HTMLCanvasElement; walls: HTMLCanvasElement; objects: HTMLCanvasElement } | null>(null)
  const result = useRef<Preview | null>(null)
  const src = useRef<HTMLCanvasElement | null>(null)
  if (!src.current) { // the picture as it looks (on white)
    const c = newCanvas(target.width, target.height)
    const x = ctx2d(c)
    x.fillStyle = '#fff'
    x.fillRect(0, 0, c.width, c.height)
    x.drawImage(target.opaque ? target.context : target.alone, 0, 0)
    src.current = c
  }
  useEffect(() => {
    if (!aiReady) { setDepth(null); setObjects(null); return }
    let live = true
    readScene(src.current!).then((r) => { if (live) { setDepth(r.depth); setObjects(r.objects) } })
    return () => { live = false }
  }, [aiReady])

  // the passes that need the AI's reads: worked out once they are in (and again when their settings change)
  const reading = depth === undefined || objects === undefined
  useEffect(() => {
    if (reading) return
    const id = window.setTimeout(() => {
      const r = boardSketch(src.current!, target.width, target.height, o, depth ?? null, Array.isArray(objects) ? objects : null)
      if (typeof objects === 'string') r.info += ` · ${objects}`
      const [base, floor, walls, objs] = r.layers.map((l) => l.canvas)
      setSketch({ base, floor, walls, objects: objs })
      setInfo(r.info)
    }, 60)
    return () => window.clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.base, o.grid, o.shapes, o.simplify, o.wallLines, o.lines, o.weight, o.lift, depth, objects])

  // the under-drawing: the picture grey, with more contrast (shown at its step's opacity over the base tone)
  const under = useMemo(() => {
    const c = newCanvas(target.width, target.height)
    const x = ctx2d(c)
    x.filter = `grayscale(1) contrast(${100 + contrast}%)`
    x.drawImage(src.current!, 0, 0)
    // it lies faintly over all the passes (the floor and walls are opaque): lightened a little, so at the step's
    // opacity it shows the picture's detail without darkening the greys much
    x.filter = 'none'
    x.globalAlpha = 0.35
    x.fillStyle = '#fff'
    x.fillRect(0, 0, c.width, c.height)
    return c
  }, [contrast, target.width, target.height])
  const baseTone = useMemo(() => { // until the sketch is worked out (the AI still reading)
    const c = newCanvas(target.width, target.height)
    const x = ctx2d(c)
    const g = Math.round(255 * (1 - o.base / 100))
    x.fillStyle = `rgb(${g},${g},${g})`
    x.fillRect(0, 0, c.width, c.height)
    return c
  }, [o.base, target.width, target.height])

  // the result: the passes switched on, each a layer at its opacity
  const ready = (k: StepKey) => k === 'under' || !!sketch
  const status = (k: StepKey) => {
    if (k === 'under') return 'ready'
    if (!aiReady) return k === 'floor' ? 'ready (AI off: no floor found)' : 'needs the AI service (depth, objects)'
    if (depth === undefined) return 'reading depth…'
    if (k === 'walls' && !depth) return 'depth failed: no walls'
    if (k === 'walls' || k === 'objects') {
      if (objects === undefined) return 'finding objects… (the first time loads the models, ~10 s)'
      if (typeof objects === 'string') return k === 'objects' ? 'no objects: ' + objects : 'ready'
      if (!objects && k === 'objects') return 'object finder failed'
    }
    return sketch ? 'ready' : 'working…'
  }
  useEffect(() => {
    // the first layer replaces the layer inside the selection (the rest of it stays); the others only exist inside
    const first = newCanvas(target.width, target.height)
    const fx = ctx2d(first)
    if (target.selection) {
      fx.drawImage(target.alone, 0, 0)
      fx.save(); polygonPath(fx, target.selection); fx.clip(); fx.clearRect(0, 0, first.width, first.height); fx.restore()
    }
    fx.drawImage(within(target, sketch?.base ?? baseTone), 0, 0)
    const layers: NonNullable<Preview['layers']> = [{ name: 'base tone', canvas: first }]
    const add = (k: StepKey, name: string, c: HTMLCanvasElement | undefined) => {
      if (steps[k].on && c && steps[k].opacity > 0) layers.push({ name, canvas: within(target, c), opacity: steps[k].opacity / 100 })
    }
    add('floor', 'floor', sketch?.floor)
    add('walls', 'walls & ceiling', sketch?.walls)
    add('under', 'desaturated original', under) // over the opaque room (it would be hidden under it), under the objects
    add('objects', 'objects', sketch?.objects)
    const all = newCanvas(target.width, target.height)
    const ax = ctx2d(all)
    for (const l of layers) { ax.globalAlpha = l.opacity ?? 1; ax.drawImage(l.canvas, 0, 0) }
    ax.globalAlpha = 1
    const waiting = STEPS.filter((s) => steps[s.key].on && !ready(s.key))
    const shown = STEPS.filter((s) => steps[s.key].on && ready(s.key)).map((s) => s.label)
    result.current = {
      canvas: all, matrix: [...IDENTITY], layers,
      compare: {
        original: src.current!, title: shown.length ? shown.join(' + ') : 'Base tone',
        status: waiting.length ? `${waiting.map((s) => s.label).join(', ')}: ${status(waiting[0].key)}` : '', busy: waiting.length > 0,
      },
    }
    onPreview(result.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sketch, under, baseTone, steps, depth, objects])

  const set = (p: Partial<SketchOptions>) => setO((x) => ({ ...x, ...p }))
  const setStep = (k: StepKey, p: Partial<StepState>) => setSteps((s) => ({ ...s, [k]: { ...s[k], ...p } }))
  const asset = target.name.startsWith('asset')
  return (
    <>
      <p className="ed-hint">Built up the way the artist does a background: switch the passes on one after another and watch the result
        beside the original. Save at any step{asset ? '' : ': flattened into the layer, or each pass on a layer of its own'}.</p>
      <div className="ed-steps">
        {STEPS.map((s, i) => {
          const st = steps[s.key], busy = st.on && !ready(s.key)
          return (
            <div key={s.key} className={`ed-step${open === s.key ? ' open' : ''}${st.on ? ' on' : ''}`}>
              <button className="ed-step-head" title={s.hint}
                onClick={() => { setOpen(s.key); if (!st.on) setStep(s.key, { on: true }) }}>
                <span className="ed-step-n">{i + 1}</span>
                <span className="ed-step-label">{s.label}</span>
                {busy ? <Loader2 size={13} className="spin" /> : st.on ? <Check size={13} /> : null}
              </button>
              {open === s.key && (
                <div className="ed-step-body">
                  <label className="ed-check"><input type="checkbox" checked={st.on} onChange={(e) => setStep(s.key, { on: e.target.checked })} /> Show</label>
                  <Range label="Opacity %" min={0} max={100} reset={STEP_DEFAULTS[s.key].opacity} value={st.opacity}
                    onChange={(v) => setStep(s.key, { opacity: v })} />
                  {s.key === 'under' &&
                    <Range label="Contrast %" min={0} max={200} reset={60} value={contrast} onChange={setContrast}
                      title="Extra contrast for the faded picture" />}
                  {s.key === 'floor' && <>
                    <Range label="Base tone %" min={10} max={20} reset={SKETCH_DEFAULTS.base} value={o.base} onChange={(v) => set({ base: v })}
                      title="The grey the whole background starts from (always under everything)" />
                    <Range label="Grid cells" min={0} max={16} reset={SKETCH_DEFAULTS.grid} value={o.grid} onChange={(v) => set({ grid: v })}
                      title="Grid cells across the bottom of the picture (0: the horizon alone)" />
                  </>}
                  {(s.key === 'walls' || s.key === 'objects') && <>
                    {s.key === 'walls'
                      ? <Range label="Lines" min={0} max={80} reset={SKETCH_DEFAULTS.wallLines} value={o.wallLines} onChange={(v) => set({ wallLines: v })}
                          title="Lines on the walls and ceiling, at most: the longest first" />
                      : <>
                        <Range label="Objects" min={0} max={60} reset={SKETCH_DEFAULTS.shapes} value={o.shapes} onChange={(v) => set({ shapes: v })}
                          title="Objects filled, at most: the biggest first" />
                        <Range label="Smooth" min={1} max={10} reset={SKETCH_DEFAULTS.simplify} value={o.simplify} onChange={(v) => set({ simplify: v })}
                          title="Smoother silhouettes" />
                        <Range label="Strokes" min={0} max={150} reset={SKETCH_DEFAULTS.lines} value={o.lines} onChange={(v) => set({ lines: v })}
                          title="Strokes on the objects, at most: the biggest objects' first" />
                      </>}
                    <Range label="Weight" min={1} max={6} reset={SKETCH_DEFAULTS.weight} value={o.weight} onChange={(v) => set({ weight: v })}
                      title="Line width (shared by walls and objects)" />
                    <Range label="Darker by %" min={2} max={20} reset={SKETCH_DEFAULTS.lift} value={o.lift} onChange={(v) => set({ lift: v })}
                      title="How much darker a line is than the grey under it (shared by walls and objects)" />
                  </>}
                  <p className="ed-hint">{s.hint}. <i>{status(s.key)}</i></p>
                </div>
              )}
            </div>
          )
        })}
      </div>
      {info && <p className="ed-hint">{info}</p>}
      {!asset && (
        <div className="ed-save-as" role="radiogroup" aria-label="Save as">
          <label className="ed-check" title="All the passes shown, at their opacities, together in the current layer">
            <input type="radio" name="sketch-save" checked={flatten} onChange={() => setFlatten(true)} /> Flatten into the current layer
          </label>
          <label className="ed-check" title="The current layer gets the base tone; each pass shown goes on a layer of its own above it, at its opacity, to tweak later">
            <input type="radio" name="sketch-save" checked={!flatten} onChange={() => setFlatten(false)} /> A layer per pass
          </label>
        </div>
      )}
      <Buttons label="Save" can={!!result.current} onCancel={onCancel}
        onApply={() => result.current && onApply(flatten ? { ...result.current, layers: undefined } : result.current,
          flatten ? 'Board style (traced)' : 'Board style (traced, a layer per pass)')} />
    </>
  )
}

const PER_RUN = { prompt: 2, sketch: 3 }

function AiAdjust({ kind, target, aiReady, onPreview, onApply, onCancel }: {
  kind: 'prompt' | 'sketch'; target: Target; aiReady: boolean
  onPreview: (p: Preview | null) => void; onApply: (p: Preview, label: string) => void; onCancel: () => void
}) {
  const [text, setText] = useState('')
  const [keepStyle, setKeepStyle] = useState(() => looksDrawn(target.alone))
  const [options, setOptions] = useState<Option[]>([])
  const [shown, setShown] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const show = (o: Option | null) => {
    setShown(o?.key ?? null)
    onPreview(o?.canvas ? { canvas: o.canvas, matrix: [...IDENTITY] } : null)
  }

  const run = async () => {
    if (busy || (kind === 'prompt' && !text.trim())) return
    setBusy(true)
    const t0 = performance.now()
    const image = aiInput(target)
    const base = Math.floor(Math.random() * 1e6)
    const keys = Array.from({ length: PER_RUN[kind] }, (_, k) => `${base}-${k}`)
    setOptions((os) => [...keys.map((key) => ({ key })), ...os])
    let first = true
    for (let k = 0; k < keys.length && alive.current; k++) {
      setStatus(`Making ${k + 1} of ${keys.length}…`)
      try {
        const r = kind === 'sketch'
          ? await aiBoardStyle(image, base + k, base + k, text.trim())
          : await aiEdit(image, text.trim(), base + k, { style: keepStyle, full: true })
        const canvas = await blend(target, r.image)
        if (!alive.current) return
        const o = { key: keys[k], canvas, thumb: canvas.toDataURL('image/jpeg', 0.7) }
        setOptions((os) => os.map((x) => (x.key === o.key ? o : x)))
        if (first) { first = false; show(o) }
      } catch (e) {
        if (!alive.current) return
        const msg = (e as Error).message
        if (/not found/i.test(msg)) { // an AI service started before this adjustment existed
          setOptions((os) => os.filter((x) => !keys.includes(x.key)))
          setBusy(false)
          return setStatus('The AI service is older than this adjustment: restart it (stop and run pnpm dev again), then try again.')
        }
        setOptions((os) => os.map((x) => (x.key === keys[k] ? { ...x, error: msg } : x)))
      }
    }
    if (!alive.current) return
    setBusy(false)
    setStatus(`${keys.length} in ${((performance.now() - t0) / 1000).toFixed(0)} s. Click one to see it in place.`)
  }
  const pick = options.find((o) => o.key === shown && o.canvas)
  return (
    <>
      {kind === 'sketch' && <p className="ed-hint">The AI redraws it as one of the artist's rough sketches, from an example of her drawings (about 20 s each).</p>}
      <textarea className="ed-adj-text" rows={kind === 'sketch' ? 2 : 4} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={kind === 'sketch' ? 'Optional: what it shows (a busy street at night)' : 'What to change, e.g. make it night, add rain, remove the car'}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) run() }} />
      {kind === 'prompt' && (
        <label className="ed-check"><input type="checkbox" checked={keepStyle} onChange={(e) => setKeepStyle(e.target.checked)} />
          Keep it a storyboard drawing</label>
      )}
      <button className="ed-btn" onClick={run} disabled={!aiReady || busy || (kind === 'prompt' && !text.trim())}
        title={aiReady ? 'Ctrl+Enter' : 'The AI service is not ready'}>
        {busy ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {busy ? 'Working…' : options.length ? 'Make more' : 'Make options'}
      </button>
      {!!options.length && (
        <div className="ed-adj-opts">
          <button className={`ed-adj-opt none ${!shown ? 'on' : ''}`} onClick={() => show(null)} title="The layer as it is">Before</button>
          {options.map((o) => (
            <button key={o.key} className={`ed-adj-opt ${o.key === shown ? 'on' : ''}`} disabled={!o.canvas} title={o.error}
              onClick={() => show(o.key === shown ? null : o)}>
              {o.thumb ? <img src={o.thumb} alt="" draggable={false} /> : o.error ? <span>!</span> : <Loader2 size={14} className="spin" />}
            </button>
          ))}
        </div>
      )}
      {status && <p className="ed-hint">{status}</p>}
      <Buttons can={!!pick} busy={false} onCancel={onCancel}
        onApply={() => pick?.canvas && onApply({ canvas: pick.canvas, matrix: [...IDENTITY] }, kind === 'sketch' ? 'Board style' : `AI: ${text.trim()}`)} />
    </>
  )
}
