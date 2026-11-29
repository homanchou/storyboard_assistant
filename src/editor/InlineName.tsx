/**
 * A name that is renamed where it is shown: double-click it to type a new one (Enter or clicking away keeps it, Esc
 * leaves it as it was). Keys typed there go no further (Delete in a timeline clip's name doesn't archive the clip).
 */
import { useState } from 'react'

export default function InlineName({ name, onRename, className, title }: {
  name: string; onRename: (name: string) => void; className?: string; title?: string
}) {
  const [editing, setEditing] = useState(false)
  if (!editing) return <span className={className} title={title ?? 'Double-click to rename'} onDoubleClick={(e) => { e.stopPropagation(); setEditing(true) }}>{name}</span>
  return (
    <input className={`inline-name ${className ?? ''}`} autoFocus defaultValue={name} aria-label="Name"
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}
      onDragStart={(e) => { e.preventDefault(); e.stopPropagation() }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') e.currentTarget.blur()
        else if (e.key === 'Escape') { e.currentTarget.value = name; e.currentTarget.blur() }
      }}
      onBlur={(e) => { setEditing(false); const v = e.target.value.trim(); if (v && v !== name) onRename(v) }} />
  )
}
