/**
 * Project settings: the project-wide options in one place (name, units, frame shape, where it is kept). Nothing
 * changes until Save; a new frame shape resizes every frame (FrameShape.tsx says how). A new project is made with the
 * same fields (ProjectFields), plus where it goes.
 */
import { useEffect, useState } from 'react'
import { FolderOpen, Loader2, X } from 'lucide-react'
import type { Units } from './api'
import { SHAPES, ShapePicker, ratioText, shapeOf, type Shape } from './FrameShape'
import { BETA, betaOn, setBeta } from './beta'

export type ProjectChanges = { title?: string; units?: Units; shape?: Shape }

const seg = <T extends string>(value: T, set: (v: T) => void, opts: [T, string, string][], disabled?: boolean) => (
  <div className="ed-seg" role="radiogroup">
    {opts.map(([v, label, hint]) => (
      <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} title={hint} disabled={disabled} onClick={() => set(v)}>{label}</button>
    ))}
  </div>
)

/** A project's name, units and frame shape: the same fields for a new project and in Project settings. */
export function ProjectFields({ name, onName, units, onUnits, shape, onShape, disabled, onEnter, shapeNote, placeholder }: {
  name: string; onName: (s: string) => void; units: Units; onUnits: (u: Units) => void; shape: Shape; onShape: (s: Shape) => void
  disabled?: boolean; onEnter?: () => void; shapeNote?: React.ReactNode; placeholder?: string
}) {
  return (
    <>
      <label className="pj-row"><span>Name</span>
        <input autoFocus value={name} disabled={disabled} placeholder={placeholder} onChange={(e) => onName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') onEnter?.() }} /></label>
      <div className="pj-row"><span>Units</span>
        {seg(units, onUnits, [['ft', 'Feet & inches', `Heights and distances like 5' 7"`], ['m', 'Metres', 'Heights and distances like 1.70 m']], disabled)}
      </div>
      <div className="pj-block">
        <span>Frame shape {shapeNote}</span>
        <ShapePicker value={shape.key} onChange={onShape} disabled={disabled} />
      </div>
    </>
  )
}

type Props = {
  title: string; file: string; units: Units
  width: number; height: number; frames: number
  onSave: (c: ProjectChanges, progress: (done: number) => void) => Promise<void>
  onReveal: () => void
  onClose: () => void
  onBeta?: () => void // (a beta switch changed: at once, not on Save)
}

export default function ProjectDialog({ title: title0, file, units: units0, width, height, frames, onSave, onReveal, onClose, onBeta }: Props) {
  const [beta, setBetaState] = useState(() => Object.fromEntries(BETA.map((b) => [b.key, betaOn(b.key)])) as Record<string, boolean>)
  const [title, setTitle] = useState(title0)
  const [units, setUnits] = useState<Units>(units0)
  const [shape, setShape] = useState<Shape>(shapeOf(width, height) ?? SHAPES[0])
  const [done, setDone] = useState<number | null>(null)
  const [error, setError] = useState('')
  const busy = done !== null
  const reshape = Math.abs(shape.width / shape.height - width / height) >= 0.01
  const bars = shape.width / shape.height > width / height ? 'at the sides' : 'at the top and bottom'
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onClose, busy])
  const changes: ProjectChanges = {}
  if (title.trim() && title.trim() !== title0) changes.title = title.trim()
  if (units !== units0) changes.units = units
  if (reshape) changes.shape = shape
  const any = Object.keys(changes).length > 0
  const save = async () => {
    if (!any) return onClose()
    setError('')
    setDone(0)
    try { await onSave(changes, setDone); onClose() } catch (e) { setError((e as Error).message); setDone(null) }
  }
  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="ed-dialog pj" role="dialog" aria-label="Project settings">
        <header className="ex-head">
          <h3>Project settings</h3>
          <button className="ed-icon" onClick={onClose} disabled={busy} title="Close (Esc)"><X size={16} /></button>
        </header>
        <ProjectFields name={title} onName={setTitle} units={units} onUnits={setUnits} shape={shape} onShape={setShape} disabled={busy} onEnter={save}
          shapeNote={<em>now {ratioText(width, height)} ({width} × {height})</em>} />
        {reshape && frames > 0 && (
          <p className="ed-hint">On Save, all {frames} frame{frames === 1 ? '' : 's'} become {shape.width} × {shape.height}. Their artwork is scaled to fit and centred, so nothing is cut off: bars appear {bars}. Undo history is cleared.</p>
        )}
        <div className="pj-row pj-file"><span>Kept in</span>
          <code title={file}>{file}</code>
          <button className="ed-btn" onClick={onReveal}><FolderOpen size={14} /> Show</button>
        </div>
        <div className="pj-block pj-beta">
          <span>Beta <em>experiments: they change at once, in this browser</em></span>
          {BETA.map((b) => (
            <label key={b.key} className="m3-check" title={b.hint}>
              <input type="checkbox" checked={!!beta[b.key]} disabled={busy}
                onChange={(e) => { setBeta(b.key, e.target.checked); setBetaState((x) => ({ ...x, [b.key]: e.target.checked })); onBeta?.() }} /> {b.label}
            </label>
          ))}
        </div>
        {error && <p className="ex-error">{error}</p>}
        {busy && <p className="ed-hint"><Loader2 size={12} className="spin" /> {changes.shape ? `Resizing frame ${Math.min(done! + 1, frames)} of ${frames}…` : 'Saving…'}</p>}
        <div className="ed-dialog-btns">
          <button onClick={onClose} disabled={busy}>Cancel</button>
          <button className="primary" disabled={busy} onClick={save}>{any ? 'Save' : 'Done'}</button>
        </div>
      </div>
    </div>
  )
}
