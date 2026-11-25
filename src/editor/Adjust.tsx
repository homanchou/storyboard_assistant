/**
 * Image adjustments (the Image menu): changes made to the pixels of one layer, or of an asset's image, in place.
 * They are destructive (Ctrl+Z still undoes one), so duplicate the layer or asset first to keep the original.
 *
 * While one is open its controls take the place of the tool options, the result shows in the frame instead of
 * the layer (in context, with the other layers), and Apply or Cancel (Esc) ends it.
 */
import { useEffect, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { ctx2d, invert, newCanvas, polygonPath, type Layer, type Mat, type Pt } from './doc'

export type AdjKind = 'levels'
export const ADJUSTMENTS: { kind: AdjKind; label: string }[] = [
  { kind: 'levels', label: 'Brightness / Contrast…' },
]
export const adjustLabel = (k: AdjKind) => ADJUSTMENTS.find((a) => a.kind === k)!.label.replace('…', '')

/** What replaces the layer's pixels: a canvas and the matrix that places it in the frame. */
export type Preview = { canvas: HTMLCanvasElement; matrix: Mat }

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

export default function AdjustPanel({ kind, target, onPreview, onApply, onCancel }: {
  kind: AdjKind
  target: Target
  onPreview: (p: Preview | null) => void
  onApply: (p: Preview, label: string) => void
  onCancel: () => void
}) {
  return (
    <div className="ed-adj">
      <h4>{adjustLabel(kind)}</h4>
      <p className="ed-hint">On {target.name}{target.selection ? ', inside the selection' : ''}.</p>
      <Levels target={target} onPreview={onPreview} onApply={onApply} onCancel={onCancel} />
      <p className="ed-hint ed-adj-warn">This replaces the pixels when applied: to keep the original,
        cancel and duplicate the {target.name.startsWith('asset') ? 'asset' : 'layer (Ctrl+J)'} first. Ctrl+Z undoes it.</p>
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
