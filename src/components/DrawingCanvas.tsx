import { useCallback, useEffect, useRef, useState } from 'react'
import type { Stroke, Tool } from '../types'

type Props = {
  imageUrl: string
  strokes: Stroke[]
  tool: Tool
  onChange: (strokes: Stroke[]) => void
}

function renderStrokes(canvas: HTMLCanvasElement, strokes: Stroke[]) {
  const ctx = canvas.getContext('2d')!
  const rect = canvas.getBoundingClientRect()
  const dpr = window.devicePixelRatio || 1
  const width = Math.max(1, Math.round(rect.width * dpr))
  const height = Math.max(1, Math.round(rect.height * dpr))
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  ctx.clearRect(0, 0, width, height)
  for (const stroke of strokes) {
    if (!stroke.points.length) continue
    ctx.save()
    ctx.strokeStyle = stroke.role === 'mask' ? 'rgba(229, 67, 57, .24)' : '#e63c33'
    ctx.lineWidth = (stroke.role === 'mask' ? 34 : 4) * dpr
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    stroke.points.forEach((point, index) => {
      const x = point.x * width
      const y = point.y * height
      if (index === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()
    if (stroke.role === 'mask') {
      ctx.strokeStyle = 'rgba(230, 60, 51, .7)'
      ctx.lineWidth = 1.5 * dpr
      ctx.stroke()
    }
    ctx.restore()
  }
}

export function DrawingCanvas({ imageUrl, strokes, tool, onChange }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const activeStroke = useRef<Stroke | null>(null)
  const [drawing, setDrawing] = useState(false)

  const repaint = useCallback(() => {
    if (canvasRef.current) renderStrokes(canvasRef.current, strokes)
  }, [strokes])

  useEffect(() => {
    repaint()
    const observer = new ResizeObserver(repaint)
    if (canvasRef.current) observer.observe(canvasRef.current)
    return () => observer.disconnect()
  }, [repaint])

  function pointFromEvent(event: React.PointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
      pressure: event.pressure || 0.5,
    }
  }

  function start(event: React.PointerEvent<HTMLCanvasElement>) {
    if (tool === 'move') return
    event.currentTarget.setPointerCapture(event.pointerId)
    activeStroke.current = {
      id: crypto.randomUUID(),
      role: tool,
      points: [pointFromEvent(event)],
    }
    setDrawing(true)
  }

  function move(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing || !activeStroke.current) return
    activeStroke.current.points.push(pointFromEvent(event))
    renderStrokes(event.currentTarget, [...strokes, activeStroke.current])
  }

  function end(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing || !activeStroke.current) return
    const finished = activeStroke.current
    activeStroke.current = null
    setDrawing(false)
    onChange([...strokes, finished])
    event.currentTarget.releasePointerCapture(event.pointerId)
  }

  return (
    <div className="drawing-stage" data-tool={tool}>
      {imageUrl ? <img src={imageUrl} alt="Current storyboard frame" draggable={false} /> : <div className="empty-frame" />}
      <canvas
        ref={canvasRef}
        aria-label="Draw corrections"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      />
      {!imageUrl && (
        <div className="empty-frame-copy">
          <strong>No drawing yet</strong>
          <span>Import a frame or load the demo</span>
        </div>
      )}
    </div>
  )
}
