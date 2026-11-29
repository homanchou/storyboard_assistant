/** Icons drawn for this app, in the lucide style (24 × 24, round strokes) so they sit with lucide's. */

/** Duplicate: a page with its copy coming out of it (an arrow from the front page into the one behind). */
export function DuplicateIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8.4 10.6V5.3a2 2 0 0 1 2-2H17l3 3v8.4a2 2 0 0 1-2 2h-5.2" />
      <path d="M17 3.3v3h3" />
      <path d="M8.4 7.3h-2a2 2 0 0 0-2 2v9.8a2 2 0 0 0 2 2h7.7a2 2 0 0 0 2-2v-2.4" />
      <path d="M8.4 15.6l6.3-6.1" />
      <path d="M11.7 9.5h3v3" />
    </svg>
  )
}
