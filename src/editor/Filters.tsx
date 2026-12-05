/**
 * Image > Filters…: blur, radial blur (spin / zoom round a centre clicked on the preview), sharpen, hue / saturation / lightness, desaturate, brightness / contrast and find edges on
 * the active layer (inside the lasso selection, when there is one), in a modal with a live preview of the frame.
 *
 * Apply replaces the layer's pixels (one undo step); Copy puts the result on the clipboard as a PNG (Ctrl+V pastes it
 * as a new layer); Cancel, Esc or a click outside leaves everything as it was. While it is open the editor's own
 * shortcuts wait, so nothing behind it (the frame, the layer, the selection) changes.
 *
 * The preview is worked out on a downscaled copy of the layer in a worker (filters.worker.ts); Apply and Copy redo
 * it at full size.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Loader2, RotateCcw, X } from 'lucide-react'
import { alphaBox, composite, ctx2d, imageData, invert, mul, newCanvas, polygonPath, type FrameDoc, type Layer, type Mat, type Pt } from './doc'
import { changes, defaults, describe, FILTERS, filterLabel, runFilter, type FilterKind, type Params } from './filterOps'
import type { FilterDone, FilterJob } from './filters.worker'
import './filters.css'

const PREVIEW_PX = 1600 // the preview works on at most this many pixels across (layer and frame)

/** The filters, off the page when a worker starts (else on it). */
class Runner {
  private worker: Worker | null = null
  private seq = 0
  private waiting = new Map<number, { res: (b: ArrayBuffer) => void; rej: (e: Error) => void }>()
  constructor() {
    try {
      this.worker = new Worker(new URL('./filters.worker.ts', import.meta.url), { type: 'module' })
      this.worker.onmessage = (e: MessageEvent<FilterDone>) => {
        const w = this.waiting.get(e.data.id)
        this.waiting.delete(e.data.id)
        if (e.data.buffer) w?.res(e.data.buffer)
        else w?.rej(new Error(e.data.error || 'the filter failed'))
      }
      this.worker.onerror = () => { // it never started: the rest run on the page
        this.worker?.terminate()
        this.worker = null
        for (const w of this.waiting.values()) w.rej(new Error('retry'))
        this.waiting.clear()
      }
    } catch { this.worker = null }
  }
  async run(kind: FilterKind, src: ImageData, params: Params): Promise<ImageData> {
    const { width, height } = src
    if (this.worker) {
      try {
        const buffer = src.data.slice().buffer // a copy: the original stays for the next run
        const id = ++this.seq
        const out = await new Promise<ArrayBuffer>((res, rej) => {
          this.waiting.set(id, { res, rej })
          this.worker!.postMessage({ id, kind, params, width, height, buffer } satisfies FilterJob, [buffer])
        })
        return new ImageData(new Uint8ClampedArray(out), width, height)
      } catch (e) { if ((e as Error).message !== 'retry') throw e }
    }
    return new ImageData(runFilter(kind, src.data, width, height, params) as Uint8ClampedArray<ArrayBuffer>, width, height)
  }
  /** Stops the worker; a job still waiting on it finishes on the page instead. */
  dispose() {
    this.worker?.terminate()
    this.worker = null
    for (const w of this.waiting.values()) w.rej(new Error('retry'))
    this.waiting.clear()
  }
}

// the last filter and settings used, to start from next time
let last: { kind: FilterKind; params: Partial<Record<FilterKind, Params>> } = { kind: 'blur', params: {} }

const toCanvas = (img: ImageData) => {
  const c = newCanvas(img.width, img.height)
  ctx2d(c).putImageData(img, 0, 0)
  return c
}

/** The layer with the filtered pixels inside the selection, as it was outside it. `toLayer`: frame px → these px. */
function within(orig: HTMLCanvasElement, filtered: HTMLCanvasElement, selection: Pt[] | null, toLayer: Mat) {
  if (!selection) return filtered
  const out = newCanvas(orig.width, orig.height)
  const x = ctx2d(out)
  x.drawImage(orig, 0, 0)
  x.save()
  x.setTransform(...toLayer)
  polygonPath(x, selection)
  x.clip()
  x.setTransform(1, 0, 0, 1, 0, 0)
  x.clearRect(0, 0, out.width, out.height)
  x.drawImage(filtered, 0, 0)
  x.restore()
  return out
}

/** The radial blur's centre (frame px) in the pixels a filter runs on (`toPx`: frame px → those px), as px / py. */
function withCentre(kind: FilterKind, p: Params, at: Pt, toPx: Mat) {
  if (kind !== 'radial') return p
  const [a, b, c, d, e, f] = toPx
  return { ...p, px: a * at.x + c * at.y + e, py: b * at.x + d * at.y + f }
}

/** Lengths in the layer's pixels, scaled for a copy of the layer `s` times its size. */
function scaled(kind: FilterKind, p: Params, s: number) {
  const out = { ...p }
  for (const c of FILTERS.find((f) => f.kind === kind)!.controls) if (c.px) out[c.key] = p[c.key] * s
  return out
}

export default function Filters({ doc, layer, selection, onApply, onCopy, onClose }: {
  doc: FrameDoc
  layer: Layer // the active layer when it opened (it stays the one filtered)
  selection: Pt[] | null
  onApply: (layer: Layer, canvas: HTMLCanvasElement, label: string) => void
  onCopy?: (canvas: HTMLCanvasElement, x: number, y: number, name: string) => void // the app's own clipboard (frame px)
  onClose: () => void
}) {
  const [kind, setKind] = useState<FilterKind>(last.kind)
  const [all, setAll] = useState<Partial<Record<FilterKind, Params>>>(last.params)
  const params = useMemo(() => ({ ...defaults(kind), ...all[kind] }), [kind, all])
  const [alone, setAlone] = useState(false) // the layer by itself, or the frame
  const [original, setOriginal] = useState(false) // holding the mouse on the preview
  const [busy, setBusy] = useState<'' | 'apply' | 'copy'>('')
  const [working, setWorking] = useState(false)
  const [note, setNote] = useState('')
  const runnerRef = useRef<Runner | null>(null)
  const runner = () => (runnerRef.current ??= new Runner())
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; runnerRef.current?.dispose(); runnerRef.current = null }
  }, [])
  useEffect(() => { last = { kind, params: all } }, [kind, all])

  // the layer, smaller, to preview on; and the frame's other layers at the preview's size
  const src = useMemo(() => {
    const c = layer.canvas
    const s = Math.min(1, PREVIEW_PX / Math.max(c.width, c.height))
    const small = newCanvas(Math.max(1, Math.round(c.width * s)), Math.max(1, Math.round(c.height * s)))
    const x = ctx2d(small)
    x.imageSmoothingQuality = 'high'
    x.drawImage(c, 0, 0, small.width, small.height)
    const sx = small.width / c.width, sy = small.height / c.height
    const ps = Math.min(1, PREVIEW_PX / Math.max(doc.width, doc.height))
    const i = doc.layers.indexOf(layer)
    const below = composite({ ...doc, layers: doc.layers.slice(0, Math.max(0, i)) }, { background: '#ffffff', scale: ps })
    const above = composite({ ...doc, layers: doc.layers.slice(i + 1) }, { scale: ps })
    return { small, data: imageData(small), s: Math.min(sx, sy), toSmall: mul([sx, 0, 0, sy, 0, 0], invert(layer.matrix)), ps, below, above }
  }, [doc, layer])
  const [result, setResult] = useState<HTMLCanvasElement | null>(null) // the small layer, filtered (in the selection)
  // the radial blur's centre (frame px): where it was clicked, else the selection's middle, else the frame's
  const centre = useMemo((): Pt => {
    if (params.cx >= 0 && params.cy >= 0) return { x: params.cx * doc.width, y: params.cy * doc.height }
    if (selection?.length) {
      const xs = selection.map((q) => q.x), ys = selection.map((q) => q.y)
      return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
    }
    return { x: doc.width / 2, y: doc.height / 2 }
  }, [params.cx, params.cy, selection, doc.width, doc.height])

  // the preview: the newest settings only (a slider dragged while one runs waits for it, then jumps to the latest)
  const latest = useRef({ kind, params, src, centre })
  latest.current = { kind, params, src, centre }
  const queue = useRef({ running: false, dirty: false })
  useEffect(() => {
    const q = queue.current
    q.dirty = true
    if (q.running) return
    ;(async () => {
      q.running = true
      setWorking(true)
      while (q.dirty && alive.current) {
        q.dirty = false
        const { kind: k, params: p, src: s, centre: at } = latest.current
        try {
          const out = changes(k, p) ? toCanvas(await runner().run(k, s.data, withCentre(k, scaled(k, p, s.s), at, s.toSmall))) : s.small
          if (alive.current) setResult(within(s.small, out, selection, s.toSmall))
        } catch (e) { if (alive.current) setNote(`Preview failed: ${(e as Error).message}`) }
      }
      q.running = false
      if (alive.current) setWorking(false)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, params, src])

  // draw the preview
  const view = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const cv = view.current
    if (!cv) return
    const { ps, below, above, small } = src
    cv.width = Math.round(doc.width * ps)
    cv.height = Math.round(doc.height * ps)
    const x = ctx2d(cv)
    x.clearRect(0, 0, cv.width, cv.height)
    if (!alone) x.drawImage(below, 0, 0)
    x.save()
    x.imageSmoothingQuality = 'high'
    x.setTransform(ps, 0, 0, ps, 0, 0)
    x.transform(...layer.matrix)
    x.scale(layer.canvas.width / small.width, layer.canvas.height / small.height)
    x.globalAlpha = alone ? 1 : layer.opacity
    x.drawImage(original || !result ? small : result, 0, 0)
    x.restore()
    if (!alone) x.drawImage(above, 0, 0)
    if (kind === 'radial') { // the centre: a ring and a cross
      const cx = centre.x * ps, cy = centre.y * ps, r = Math.max(6, cv.width / 90)
      for (const [col, lw] of [['rgba(0,0,0,0.6)', 4], ['#ffb020', 2]] as const) {
        x.strokeStyle = col; x.lineWidth = lw
        x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2)
        x.moveTo(cx - r * 2, cy); x.lineTo(cx - r * 0.5, cy); x.moveTo(cx + r * 0.5, cy); x.lineTo(cx + r * 2, cy)
        x.moveTo(cx, cy - r * 2); x.lineTo(cx, cy - r * 0.5); x.moveTo(cx, cy + r * 0.5); x.lineTo(cx, cy + r * 2)
        x.stroke()
      }
    }
  }, [src, result, alone, original, doc.width, doc.height, layer, kind, centre])

  // full size, for Apply and Copy (kept, so Copy then Apply works it out once)
  const full = useRef<{ key: string; canvas: Promise<HTMLCanvasElement> } | null>(null)
  const fullResult = () => {
    const key = `${kind}|${JSON.stringify(params)}|${centre.x},${centre.y}`
    if (full.current?.key !== key) {
      const k = kind, p = withCentre(kind, params, centre, invert(layer.matrix))
      const canvas = (async () => {
        if (!changes(k, p)) return layer.canvas
        const out = toCanvas(await runner().run(k, imageData(layer.canvas), p))
        return within(layer.canvas, out, selection, invert(layer.matrix))
      })()
      full.current = { key, canvas }
      canvas.catch(() => { if (full.current?.key === key) full.current = null })
    }
    return full.current.canvas
  }

  const apply = async () => {
    if (busy || !changes(kind, params)) return
    setBusy('apply')
    try {
      const canvas = await fullResult()
      onApply(layer, canvas, describe(kind, params) + (selection ? ' (in the selection)' : ''))
    } catch (e) {
      setNote(`Could not apply: ${(e as Error).message}`)
      setBusy('')
    }
  }

  /** The result as it sits in the frame, inside the selection, cropped to what is there: a PNG on the clipboard. */
  const copy = () => {
    if (busy) return
    setBusy('copy')
    let size = ''
    const png = (async () => {
      const res = await fullResult()
      const f = newCanvas(doc.width, doc.height)
      const x = ctx2d(f)
      if (selection) { polygonPath(x, selection); x.clip() }
      x.transform(...layer.matrix)
      x.drawImage(res, 0, 0)
      const b = alphaBox(f)
      if (!b) throw new Error(`the ${selection ? 'selected area' : 'layer'} is empty`)
      const crop = newCanvas(b.w, b.h)
      ctx2d(crop).drawImage(f, -b.x, -b.y)
      size = `${b.w}×${b.h} px`
      onCopy?.(crop, b.x, b.y, `${layer.name} · ${filterLabel(kind).toLowerCase()}`) // the app's own copy: pastes in place
      return new Promise<Blob>((res, rej) => crop.toBlob((bl) => (bl ? res(bl) : rej(new Error('could not make the PNG'))), 'image/png'))
    })()
    // the system clipboard is asked straight away (while the click still counts), and given the picture when ready
    let write: Promise<void>
    try { write = navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]) } catch (e) { write = Promise.reject(e) }
    png.then(
      () => write.then(
        () => setNote(`Copied ${size}: Ctrl+V pastes it as a new layer (or into another program)`),
        (e) => setNote(onCopy ? `Copied ${size} in this app: Ctrl+V pastes it as a new layer (the system clipboard refused it: ${(e as Error).message || 'no access'})`
          : `Could not copy: ${(e as Error).message || 'no clipboard access'}`)),
      (e) => setNote(`Could not copy: ${(e as Error).message}`),
    ).finally(() => setBusy(''))
  }

  // while it is open the editor's shortcuts (and paste) wait: Esc cancels, Enter applies, Ctrl+C copies
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    e.stopImmediatePropagation()
    const k = e.key.toLowerCase()
    if (k === 'escape') { e.preventDefault(); onClose() }
    else if (k === 'enter' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); apply() }
    else if ((e.ctrlKey || e.metaKey) && k === 'c' && !window.getSelection()?.toString()) { e.preventDefault(); copy() }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => keys.current(e)
    const stop = (e: Event) => e.stopImmediatePropagation()
    window.addEventListener('keydown', key, true)
    window.addEventListener('paste', stop, true)
    window.addEventListener('cut', stop, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('paste', stop, true)
      window.removeEventListener('cut', stop, true)
    }
  }, [])

  const set = (key: string, v: number) => setAll((a) => ({ ...a, [kind]: { ...defaults(kind), ...a[kind], [key]: v } }))
  const info = FILTERS.find((f) => f.kind === kind)!
  const isDefault = info.controls.every((c) => params[c.key] === c.def)
  const radial = kind === 'radial'
  /** (radial) The centre where the preview was pressed or dragged. */
  const aim = (e: React.PointerEvent<HTMLDivElement>) => {
    const cv = view.current
    if (!cv) return
    const r = cv.getBoundingClientRect()
    if (!r.width || !r.height) return
    const fx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), fy = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
    setAll((a) => ({ ...a, radial: { ...defaults('radial'), ...a.radial, cx: +fx.toFixed(4), cy: +fy.toFixed(4) } }))
  }
  const asset = doc.kind === 'assets'
  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="ed-dialog flt" role="dialog" aria-label="Filters">
        <header className="ex-head">
          <h3>Filters</h3>
          <button className="ed-icon" onClick={onClose} title="Cancel (Esc)"><X size={16} /></button>
        </header>
        <div className="flt-body">
          <div className="flt-side">
            <div className="flt-list" role="listbox" aria-label="Filter">
              {FILTERS.map((f) => (
                <button key={f.kind} role="option" aria-selected={f.kind === kind} className={f.kind === kind ? 'on' : ''}
                  onClick={() => setKind(f.kind)}>{f.label}</button>
              ))}
            </div>
            <p className="ed-hint">{info.hint}</p>
            <div className="flt-controls">
              {info.controls.filter((c) => !c.hidden && (!c.when || c.when(params))).map((c) => c.check ? (
                <label key={c.key} className="ed-check" title={c.title}>
                  <input type="checkbox" checked={!!params[c.key]} onChange={(e) => set(c.key, e.target.checked ? 1 : 0)} /> {c.label}
                </label>
              ) : (
                <label key={c.key} className="ed-slider" title={c.title}>
                  <span>{c.label}</span>
                  <input type="range" min={c.min} max={c.max} step={c.step ?? 1} value={params[c.key]}
                    onChange={(e) => set(c.key, +e.target.value)} onDoubleClick={() => set(c.key, c.def)} />
                  <input type="number" min={c.min} max={c.max} step={c.step ?? 1} value={params[c.key]}
                    onChange={(e) => set(c.key, Math.max(c.min ?? -Infinity, Math.min(c.max ?? Infinity, +e.target.value || 0)))} />
                  <em>{c.unit}</em>
                </label>
              ))}
            </div>
            {radial && <div className="flt-centre">
              <span>Centre: {params.cx >= 0 ? `${Math.round(params.cx * 100)}% across, ${Math.round(params.cy * 100)}% down` : selection ? 'the middle of the selection' : 'the middle of the frame'}.
                {' '}Click or drag on the picture to move it.</span>
              {params.cx >= 0 && <button className="ed-btn" onClick={() => setAll((a) => ({ ...a, radial: { ...defaults('radial'), ...a.radial, cx: -1, cy: -1 } }))}
                title={`Back to the middle of the ${selection ? 'selection' : 'frame'}`}>Middle</button>}
            </div>}
            <button className="ed-btn" onClick={() => setAll((a) => ({ ...a, [kind]: defaults(kind) }))} disabled={isDefault}
              title="Back to this filter's starting settings (double-click a slider resets just that one)"><RotateCcw size={14} /> Reset</button>
            <p className="ed-hint">
              On {asset ? 'the asset' : <>layer “{layer.name}”</>}{selection ? ', inside the selection' : ''}.
              {!layer.visible && ' The layer is hidden.'} Apply replaces its pixels; Ctrl+Z undoes it.
            </p>
            {note && <p className="ed-hint flt-note">{note}</p>}
            <div className="flt-btns">
              <button className="ed-btn" onClick={copy} disabled={!!busy} title="The result on the clipboard as a PNG (Ctrl+C); the layer stays as it is">
                {busy === 'copy' ? <Loader2 size={14} className="spin" /> : <Copy size={14} />} Copy</button>
              <button className="ed-btn" onClick={onClose} disabled={busy === 'apply'}><X size={14} /> Cancel</button>
              <button className="ed-btn primary" onClick={apply} disabled={!!busy || !changes(kind, params)} title="Apply (Enter)">
                {busy === 'apply' ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Apply</button>
            </div>
          </div>
          <div className="flt-main">
            <div className={`flt-view ${radial ? 'flt-aim' : ''}`} title={radial ? 'Click or drag to put the blur\'s centre' : 'Hold the mouse down to see the original'}
              onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); if (radial) aim(e); else setOriginal(true) }}
              onPointerMove={(e) => { if (radial && e.buttons) aim(e) }}
              onPointerUp={() => setOriginal(false)} onPointerCancel={() => setOriginal(false)}>
              <canvas ref={view} aria-label={`Preview: ${filterLabel(kind)}`} />
              {working && <Loader2 size={16} className="spin flt-working" />}
              {original && <span className="flt-tag">Original</span>}
            </div>
            <div className="flt-viewbar">
              <label className="ed-check"><input type="checkbox" checked={alone} onChange={(e) => setAlone(e.target.checked)} /> The layer alone</label>
              {radial ? <button className="ed-btn" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setOriginal(true) }}
                onPointerUp={() => setOriginal(false)} onPointerCancel={() => setOriginal(false)} title="Hold to see the original">Hold: original</button>
                : <span className="ed-hint">Hold the mouse on the picture to see the original</span>}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
