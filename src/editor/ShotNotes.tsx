/**
 * Shot notes: the dialogue and the action (screen direction) of the open frame, under the canvas. They go on the
 * storyboard pages when exported. Saved as they are typed (the editor waits a moment before sending them).
 */
import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { FrameText } from './api'

const HIDE = 'storyboard.notesHidden'

export default function ShotNotes({ name, shot, seconds, text, onChange }: {
  name: string
  shot: number | null // place on the timeline (1-based), if it is on it
  seconds: number | null
  text: FrameText
  onChange: (text: FrameText) => void
}) {
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(HIDE) === '1' } catch { return false } })
  useEffect(() => { try { localStorage.setItem(HIDE, hidden ? '1' : '0') } catch { /* (not kept) */ } }, [hidden])
  const filled = [text.dialogue && 'dialogue', text.action && 'action'].filter(Boolean).join(' and ')
  if (hidden) {
    return (
      <section className="ed-notes collapsed">
        <button className="ed-notes-toggle" onClick={() => setHidden(false)} title="Show the dialogue and action of this frame">
          <ChevronUp size={12} /> Shot notes{filled ? ` (has ${filled})` : ''}
        </button>
      </section>
    )
  }
  return (
    <section className="ed-notes" aria-label="Shot notes">
      <div className="ed-notes-head">
        <button className="ed-notes-toggle" onClick={() => setHidden(true)} title="Hide shot notes"><ChevronDown size={12} /> Shot notes</button>
        <b title={name}>{shot ? `Shot ${shot}` : name}</b>
        <span>{shot ? [name !== `Shot ${shot}` && name, seconds && `${seconds}s`].filter(Boolean).join(' · ') : 'not on the timeline'}</span>
      </div>
      <label>Dialogue
        <textarea value={text.dialogue ?? ''} placeholder="Who says what, e.g. SAM: Over here!" spellCheck
          onChange={(e) => onChange({ ...text, dialogue: e.target.value })} />
      </label>
      <label>Action / screen direction
        <textarea value={text.action ?? ''} placeholder="What happens, camera moves, sound, e.g. Pan left as she runs in." spellCheck
          onChange={(e) => onChange({ ...text, action: e.target.value })} />
      </label>
    </section>
  )
}
