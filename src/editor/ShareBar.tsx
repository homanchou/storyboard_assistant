/**
 * Under the 3D view after an object is moved: it moved in this frame only (the usual way: duplicate a frame, move
 * things in the copy). The bar offers the same move in the other frames that have the object, without stopping
 * anything: keep moving, the bar just follows the latest move. Earlier moves of this session stay in its list and
 * can still be carried over.
 */
import { useState } from 'react'
import { Check, ChevronDown, ChevronUp, Copy, Loader2, X } from 'lucide-react'
import type { V3 } from './api'

export type MoveEntry = {
  id: string
  at: number // when (ms)
  kind: 'part' | 'set' // objects of sets (the anvil; Shift-click: several), or a whole set piece
  objects: string[] // the scene objects (objects.ts) it belongs to
  frame: string; frameName: string // the frame it was moved in
  name: string // what moved ("Anvil", "3 objects")
  set: string // the set piece's name
  parts?: { object: string; path: string; pos: V3; quat: [number, number, number, number] }[] // (part) each object: its path in its set's file, its place in its parent
  pos?: V3; yaw?: number; tilt?: [number, number] // (set) its place on the floor
  others: number | null // other frames with the object (null: not known yet)
  shared?: number // carried over to this many frames
}

const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000)
  return s < 50 ? 'just now' : s < 3000 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`
}
const frames = (n: number) => `${n} other frame${n === 1 ? '' : 's'}`

export default function ShareBar({ log, working, onShare }: { log: MoveEntry[]; working: string | null; onShare: (e: MoveEntry) => void }) {
  const [hidden, setHidden] = useState<string | null>(null) // (the latest move's id when closed: the next move shows it again)
  const [open, setOpen] = useState(false)
  const last = log[0]
  if (!last || hidden === last.id) return null
  const action = (e: MoveEntry, short = false) => e.shared !== undefined
    ? <span className="sb-done"><Check size={13} /> {e.shared ? `Also moved in ${frames(e.shared)}` : 'No other frame has it'}</span>
    : e.others === 0 ? <span className="sb-dim">No other frame has {e.set}</span>
    : <button className="ed-btn sb-share" disabled={!!working} onClick={() => onShare(e)}
      title={`Move ${e.name} the same way in every other frame that has ${e.set} (Undo in each frame takes it back)`}>
      {working === e.id ? <Loader2 size={13} className="ed-spin" /> : <Copy size={13} />}
      {short ? ' Other frames' : e.others ? ` Also in the ${frames(e.others)}` : ' Also in the other frames'}</button>
  return (
    <div className="sb-bar" role="status">
      <div className="sb-row">
        <span className="sb-what">Moved <b>{last.name}</b> in {last.frameName} only.</span>
        {action(last)}
        {log.length > 1 && <button className="ed-icon sb-more" onClick={() => setOpen((o) => !o)} aria-expanded={open}
          title="Earlier moves (this session): carry one over to the other frames">
          Earlier ({log.length - 1}) {open ? <ChevronDown size={13} /> : <ChevronUp size={13} />}</button>}
        <button className="ed-icon" onClick={() => { setHidden(last.id); setOpen(false) }} title="Close (it comes back with the next move)"><X size={14} /></button>
      </div>
      {open && <ul className="sb-list">
        {log.slice(1).map((e) => (
          <li key={e.id}><span><b>{e.name}</b> in {e.frameName} <em>{ago(e.at)}</em></span>{action(e, true)}</li>
        ))}
      </ul>}
    </div>
  )
}
