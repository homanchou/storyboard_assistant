/**
 * The original and the result side by side, in the main area, while an adjustment that asks for it is open (the artist
 * style's trace): the result updates as its passes are switched on and tuned.
 */
import { useEffect, useRef } from 'react'
import { Loader2 } from 'lucide-react'

function Pane({ canvas, caption, children }: { canvas: HTMLCanvasElement; caption: string; children?: React.ReactNode }) {
  const view = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const v = view.current
    if (!v) return
    v.width = canvas.width
    v.height = canvas.height
    v.getContext('2d')!.drawImage(canvas, 0, 0)
  }, [canvas])
  return (
    <figure className="ed-cmp-pane">
      <figcaption>{caption}</figcaption>
      <div className="ed-cmp-img">
        <canvas ref={view} />
        {children}
      </div>
    </figure>
  )
}

export default function Compare({ original, result, title, status, busy }: {
  original: HTMLCanvasElement; result: HTMLCanvasElement; title: string; status: string; busy: boolean
}) {
  return (
    <div className="ed-cmp">
      <Pane canvas={original} caption="Original" />
      <Pane canvas={result} caption={title}>
        {busy && <div className="ed-cmp-busy"><Loader2 size={36} className="spin" /><span>{status || 'Working…'}</span></div>}
        {!busy && status && <div className="ed-cmp-status"><span>{status}</span></div>}
      </Pane>
    </div>
  )
}
