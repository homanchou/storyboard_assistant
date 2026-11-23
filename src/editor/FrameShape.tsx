/**
 * The project's frame shape (aspect ratio): picked when a project is made, changeable later (Project menu > Frame
 * shape). Changing it resizes every frame; each frame's artwork is scaled to fit and centred, never cut off, so bars
 * appear at the sides or at the top and bottom.
 */
import { useEffect, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import { IDENTITY, type FrameDoc, type Mat } from './doc'

export type Shape = { key: string; label: string; hint: string; width: number; height: number }
export const SHAPES: Shape[] = [
  { key: '16:9', label: '16:9', hint: 'HD, TV and most animation', width: 1280, height: 720 },
  { key: '1.85', label: '1.85 : 1', hint: 'flat widescreen cinema', width: 1332, height: 720 },
  { key: '2.39', label: '2.39 : 1', hint: 'scope cinema', width: 1720, height: 720 },
  { key: '4:3', label: '4:3', hint: 'classic TV', width: 960, height: 720 },
  { key: '1:1', label: '1:1', hint: 'square, social', width: 720, height: 720 },
  { key: '9:16', label: '9:16', hint: 'vertical, phones', width: 720, height: 1280 },
]
export const shapeOf = (w: number, h: number) => SHAPES.find((s) => Math.abs(s.width / s.height - w / h) < 0.01)
export const ratioText = (w: number, h: number) => shapeOf(w, h)?.label ?? `${(w / h).toFixed(2)} : 1`

/** The shapes to pick from, each drawn at its proportions. */
export function ShapePicker({ value, onChange, disabled }: { value: string; onChange: (s: Shape) => void; disabled?: boolean }) {
  return (
    <div className="fs-shapes" role="radiogroup" aria-label="Frame shape">
      {SHAPES.map((s) => {
        const k = 34 / Math.max(s.width, s.height)
        return (
          <button key={s.key} role="radio" aria-checked={value === s.key} className={`fs-shape ${value === s.key ? 'on' : ''}`}
            disabled={disabled} onClick={() => onChange(s)} title={`${s.label}: ${s.hint} (${s.width} × ${s.height})`}>
            <i style={{ width: s.width * k, height: s.height * k }} />
            <b>{s.label}</b>
            <span>{s.hint}</span>
          </button>
        )
      })}
    </div>
  )
}

/** The frame resized to w × h: every layer scaled to fit and centred (nothing is cut off). */
export function refit(d: FrameDoc, w: number, h: number) {
  const s = Math.min(w / d.width, h / d.height)
  const tx = (w - s * d.width) / 2, ty = (h - s * d.height) / 2
  for (const l of d.layers) {
    const [a, b, c, dd, e, f] = l.matrix ?? IDENTITY
    l.matrix = [s * a, s * b, s * c, s * dd, s * e + tx, s * f + ty] as Mat
  }
  d.width = w
  d.height = h
}

/** Project > Frame shape…: pick a new shape for every frame. */
export function FrameShapeDialog({ width, height, frames, onApply, onClose }: {
  width: number; height: number; frames: number
  onApply: (s: Shape, progress: (done: number) => void) => Promise<void>
  onClose: () => void
}) {
  const [pick, setPick] = useState<Shape>(shapeOf(width, height) ?? SHAPES[0])
  const [done, setDone] = useState<number | null>(null)
  const [error, setError] = useState('')
  const busy = done !== null
  const same = Math.abs(pick.width / pick.height - width / height) < 0.01
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose, busy])
  const bars = pick.width / pick.height > width / height ? 'at the sides' : 'at the top and bottom'
  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="ed-dialog fs" role="dialog" aria-label="Frame shape">
        <header className="ex-head">
          <h3>Frame shape</h3>
          <button className="ed-icon" onClick={onClose} disabled={busy} title="Close (Esc)"><X size={16} /></button>
        </header>
        <p className="ex-sub">Now {ratioText(width, height)} ({width} × {height}). New frames take this shape; pictures brought in are fitted inside it.</p>
        <ShapePicker value={pick.key} onChange={setPick} disabled={busy} />
        {!same && frames > 0 && (
          <p className="ed-hint">All {frames} frame{frames === 1 ? '' : 's'} become {pick.width} × {pick.height}. Their artwork is scaled to fit and centred, so nothing is cut off: bars appear {bars}. Undo history is cleared.</p>
        )}
        {error && <p className="ex-error">{error}</p>}
        {busy && <p className="ed-hint"><Loader2 size={12} className="spin" /> Resizing frame {Math.min(done! + 1, frames)} of {frames}…</p>}
        <div className="ed-dialog-btns">
          <button onClick={onClose} disabled={busy}>Cancel</button>
          <button className="primary" disabled={busy || (same && pick.width === width)} onClick={async () => {
            setError('')
            setDone(0)
            try { await onApply(pick, setDone); onClose() } catch (e) { setError((e as Error).message); setDone(null) }
          }}>Change to {pick.label}</button>
        </div>
      </div>
    </div>
  )
}
