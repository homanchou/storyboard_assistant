/**
 * Every shot on the timeline in one list (the Preview workspace): each one's picture, then its dialogue and action to
 * type straight in, so a whole board can be gone through at once. "Only shots without dialogue" keeps the ones that had
 * none when it was ticked (typing in one does not make it vanish).
 */
import { useState } from 'react'
import type { FrameText, Project } from './api'

export default function ShotList({ project, openId, onText, onOpen }: {
  project: Project
  openId: string | null
  onText: (id: string, text: FrameText) => void
  onOpen: (id: string) => void // (to draw on it)
}) {
  const [only, setOnly] = useState<Set<string> | null>(null)
  const shots = project.timeline.flatMap((id, i) => {
    const f = project.frames.find((x) => x.id === id)
    return f ? [{ f, n: i + 1 }] : []
  })
  const without = shots.filter(({ f }) => !f.text?.dialogue?.trim())
  const rows = only ? shots.filter(({ f }) => only.has(f.id)) : shots
  const ratio = `${project.frameWidth} / ${project.frameHeight}`
  return (
    <div className="sl">
      <div className="sl-head">
        <b>Shots</b>
        <em>{shots.length} on the timeline · {without.length} without dialogue</em>
        <label className="m3-check" title="Only the shots that had no dialogue when this was ticked">
          <input type="checkbox" checked={!!only} onChange={(e) => setOnly(e.target.checked ? new Set(without.map(({ f }) => f.id)) : null)} />
          Only shots without dialogue</label>
      </div>
      <div className="sl-list">
        {!shots.length && <p className="sl-empty">Put frames on the timeline: they are listed here, to add their dialogue and action.</p>}
        {only && !rows.length && <p className="sl-empty">Every shot has dialogue.</p>}
        {rows.map(({ f, n }) => {
          const text = f.text ?? {}
          return (
            <div key={f.id} className={`sl-row ${f.id === openId ? 'on' : ''}`}>
              <div className="sl-shot">
                <button className="sl-thumb" style={{ aspectRatio: ratio }} onClick={() => onOpen(f.id)} title={`Draw on “${f.name}” (Storyboarding)`}>
                  {f.thumb && <img src={f.thumb} alt="" draggable={false} />}
                </button>
                <span><b>{n}</b> {f.name} · {project.durations[f.id] ?? 2}s</span>
              </div>
              <label>Dialogue
                <textarea value={text.dialogue ?? ''} placeholder="Who says what, e.g. SAM: Over here!" spellCheck
                  onChange={(e) => onText(f.id, { ...text, dialogue: e.target.value })} />
              </label>
              <label>Action / screen direction
                <textarea value={text.action ?? ''} placeholder="What happens, camera moves, sound" spellCheck
                  onChange={(e) => onText(f.id, { ...text, action: e.target.value })} />
              </label>
            </div>
          )
        })}
      </div>
    </div>
  )
}
