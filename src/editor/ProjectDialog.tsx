/**
 * Project settings: the project-wide options in one place (name, frame shape, units, stand-ins, where it is kept).
 * Nothing changes until Save; a new frame shape resizes every frame (FrameShape.tsx says how).
 */
import { useEffect, useState } from 'react'
import { FolderOpen, Loader2, X } from 'lucide-react'
import type { Units } from './api'
import type { PegMode } from './doc'
import { SHAPES, ShapePicker, ratioText, shapeOf, type Shape } from './FrameShape'

export type ProjectChanges = { title?: string; units?: Units; pegs?: PegMode; shape?: Shape }

type Props = {
  title: string; file: string; units: Units; pegs: PegMode
  width: number; height: number; frames: number
  onSave: (c: ProjectChanges, progress: (done: number) => void) => Promise<void>
  onReveal: () => void
  onClose: () => void
}

export default function ProjectDialog({ title: title0, file, units: units0, pegs: pegs0, width, height, frames, onSave, onReveal, onClose }: Props) {
  const [title, setTitle] = useState(title0)
  const [units, setUnits] = useState<Units>(units0)
  const [pegs, setPegs] = useState<PegMode>(pegs0)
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
  if (pegs !== pegs0) changes.pegs = pegs
  if (reshape) changes.shape = shape
  const any = Object.keys(changes).length > 0
  const save = async () => {
    if (!any) return onClose()
    setError('')
    setDone(0)
    try { await onSave(changes, setDone); onClose() } catch (e) { setError((e as Error).message); setDone(null) }
  }
  const seg = <T extends string>(value: T, set: (v: T) => void, opts: [T, string, string][]) => (
    <div className="ed-seg" role="radiogroup">
      {opts.map(([v, label, hint]) => (
        <button key={v} role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} title={hint} disabled={busy} onClick={() => set(v)}>{label}</button>
      ))}
    </div>
  )
  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="ed-dialog pj" role="dialog" aria-label="Project settings">
        <header className="ex-head">
          <h3>Project settings</h3>
          <button className="ed-icon" onClick={onClose} disabled={busy} title="Close (Esc)"><X size={16} /></button>
        </header>
        <label className="pj-row"><span>Name</span>
          <input autoFocus value={title} disabled={busy} onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') save() }} /></label>
        <div className="pj-row"><span>Units</span>
          {seg(units, setUnits, [['ft', 'Feet & inches', `Heights and distances like 5' 7"`], ['m', 'Metres', 'Heights and distances like 1.70 m']])}
        </div>
        <div className="pj-row"><span>Stand-ins</span>
          {seg(pegs, setPegs, [['frame', 'Per frame', "Each frame's own: the eye in Layers"], ['on', 'All on', 'Every character and prop shows'], ['off', 'All off', 'No character or prop shows (in the frames, the player and exports)']])}
        </div>
        <div className="pj-block">
          <span>Frame shape <em>now {ratioText(width, height)} ({width} × {height})</em></span>
          <ShapePicker value={shape.key} onChange={setShape} disabled={busy} />
          {reshape && frames > 0 && (
            <p className="ed-hint">On Save, all {frames} frame{frames === 1 ? '' : 's'} become {shape.width} × {shape.height}. Their artwork is scaled to fit and centred, so nothing is cut off: bars appear {bars}. Undo history is cleared.</p>
          )}
        </div>
        <div className="pj-row pj-file"><span>Kept in</span>
          <code title={file}>{file}</code>
          <button className="ed-btn" onClick={onReveal}><FolderOpen size={14} /> Show</button>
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
