/**
 * Archived frames: every frame of the project that is not on the timeline (the timeline is where frames live; taking
 * one off it archives it). A window of its own, resizable, to find them again: search by name or by what the shot
 * notes say, narrow by when they were made or last changed, sort; then put them back on the timeline (after the open
 * frame, or at the end), open one, or delete it.
 */
import { useEffect, useMemo, useState } from 'react'
import { Archive, FolderOpen, ListPlus, Search, Trash2, X } from 'lucide-react'
import type { FrameInfo } from './api'

type Sort = 'edited' | 'created-desc' | 'created' | 'name'
type When = 'any' | 'day' | 'week' | 'month' | 'older'
const SORTS: { value: Sort; label: string }[] = [
  { value: 'edited', label: 'Last changed' },
  { value: 'created-desc', label: 'Newest first' },
  { value: 'created', label: 'Oldest first' },
  { value: 'name', label: 'Name A–Z' },
]
const WHENS: { value: When; label: string }[] = [
  { value: 'any', label: 'Any time' },
  { value: 'day', label: 'Today' },
  { value: 'week', label: 'Past 7 days' },
  { value: 'month', label: 'Past 30 days' },
  { value: 'older', label: 'Older than 30 days' },
]
const DAY = 86400000
const SIZE = 'storyboard.archiveSize'

const fmtWhen = (t: number) => {
  if (!t) return ''
  const d = new Date(t), now = new Date()
  const same = d.toDateString() === now.toDateString()
  return same ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })
}

type Props = {
  frames: FrameInfo[] // the archived ones
  openName: string | null // the open frame, when it is on the timeline (archived frames go back after it)
  onAdd: (ids: string[], where: 'after' | 'end') => void
  onOpen: (id: string) => void
  onDelete: (id: string) => void
  onClose: () => void
}

export default function ArchiveDialog({ frames, openName, onAdd, onOpen, onDelete, onClose }: Props) {
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<Sort>('edited')
  const [when, setWhen] = useState<When>('any')
  const [byChange, setByChange] = useState(false) // (when: made, or last changed)
  const [sel, setSel] = useState<string[]>([])
  const [last, setLast] = useState<string | null>(null)
  const size = useMemo(() => { try { return JSON.parse(localStorage.getItem(SIZE) || 'null') as { w: number; h: number } | null } catch { return null } }, [])

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onClose])

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const now = Date.now()
    const out = frames.filter((f) => {
      const text = `${f.name} ${f.text?.dialogue ?? ''} ${f.text?.action ?? ''}`.toLowerCase()
      if (!words.every((w) => text.includes(w))) return false
      const t = (byChange ? f.updated : f.created) || 0, age = now - t
      if (when === 'day') return new Date(t).toDateString() === new Date().toDateString()
      if (when === 'week') return age <= 7 * DAY
      if (when === 'month') return age <= 30 * DAY
      if (when === 'older') return age > 30 * DAY
      return true
    })
    const byName = (a: FrameInfo, b: FrameInfo) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    out.sort((a, b) => sort === 'name' ? byName(a, b) : sort === 'created' ? (a.created || 0) - (b.created || 0)
      : sort === 'created-desc' ? (b.created || 0) - (a.created || 0) : (b.updated || 0) - (a.updated || 0))
    return out
  }, [frames, q, sort, when, byChange])
  // (what is picked but filtered away is not acted on)
  const picked = shown.filter((f) => sel.includes(f.id)).map((f) => f.id)

  const click = (e: React.MouseEvent, id: string) => {
    if (e.shiftKey && last) {
      const a = shown.findIndex((f) => f.id === last), b = shown.findIndex((f) => f.id === id)
      if (a >= 0 && b >= 0) {
        const range = shown.slice(Math.min(a, b), Math.max(a, b) + 1).map((f) => f.id)
        setSel((s) => [...new Set([...s, ...range])])
        return
      }
    }
    if (e.ctrlKey || e.metaKey) setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
    else setSel([id])
    setLast(id)
  }
  const add = (where: 'after' | 'end') => { if (picked.length) { onAdd(picked, where); setSel([]) } }
  const one = picked.length === 1 ? frames.find((f) => f.id === picked[0]) : null

  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="ar-box" role="dialog" aria-label="Archived frames" style={size ? { width: size.w, height: size.h } : undefined}
        onMouseUp={(e) => { const r = e.currentTarget.getBoundingClientRect(); try { localStorage.setItem(SIZE, JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height) })) } catch { /* (kept for this time only) */ } }}>
        <header className="ar-head">
          <Archive size={15} />
          <b>Archived frames</b>
          <em>{frames.length}</em>
          <span className="ar-spacer" />
          <button className="ed-icon" onClick={onClose} title="Close (Esc)"><X size={16} /></button>
        </header>
        <div className="ar-bar">
          <label className="ar-search"><Search size={14} />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search names and shot notes" aria-label="Search" />
            {q && <button className="ed-icon" onClick={() => setQ('')} title="Clear the search"><X size={12} /></button>}
          </label>
          <select value={when} onChange={(e) => setWhen(e.target.value as When)} aria-label="When">
            {WHENS.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
          </select>
          <select value={byChange ? 'changed' : 'made'} onChange={(e) => setByChange(e.target.value === 'changed')} aria-label="Made or changed" disabled={when === 'any'}>
            <option value="made">made</option>
            <option value="changed">changed</option>
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
            {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </div>
        <div className="ar-grid" onMouseDown={(e) => { if (e.target === e.currentTarget) setSel([]) }}>
          {shown.map((f) => (
            <figure key={f.id} className={`ar-item ${sel.includes(f.id) ? 'on' : ''}`} onClick={(e) => click(e, f.id)}
              onDoubleClick={() => onOpen(f.id)} title={`${f.name}\nMade ${new Date(f.created).toLocaleString()}\nChanged ${new Date(f.updated).toLocaleString()}${f.text?.dialogue ? `\n“${f.text.dialogue}”` : ''}`}>
              <div className="ar-img" style={{ aspectRatio: `${f.width} / ${f.height}` }}>{f.thumb && <img src={f.thumb} alt="" draggable={false} />}</div>
              <figcaption><span>{f.name}</span><em>{fmtWhen(sort === 'edited' || byChange ? f.updated : f.created)}</em></figcaption>
            </figure>
          ))}
          {!shown.length && <p className="ar-empty">{frames.length ? 'No archived frame matches.' : 'Nothing is archived. A frame taken off the timeline (its ✕, or Delete) comes here.'}</p>}
        </div>
        <footer className="ar-foot">
          <span className="ed-hint">{picked.length ? `${picked.length} picked` : 'Click to pick (Ctrl adds, Shift a range); double-click opens'}</span>
          <span className="ar-spacer" />
          <button className="ed-btn" disabled={!one} onClick={() => one && onDelete(one.id)} title="Delete the picked frame (moves it to the project's .trash folder)"><Trash2 size={14} /> Delete…</button>
          <button className="ed-btn" disabled={!one} onClick={() => one && onOpen(one.id)} title="Open it to look or draw (it stays archived)"><FolderOpen size={14} /> Open</button>
          <button className="ed-btn" disabled={!picked.length} onClick={() => add('end')}><ListPlus size={14} /> At the end</button>
          <button className="ed-btn primary" disabled={!picked.length || !openName} onClick={() => add('after')}
            title={openName ? undefined : 'Open a frame that is on the timeline to put these after it'}>
            <ListPlus size={14} /> {openName ? `After “${openName}”` : 'After the open frame'}</button>
        </footer>
      </div>
    </div>
  )
}
