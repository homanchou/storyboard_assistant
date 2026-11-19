import type { Stroke, Variant } from '../types'

export type CameraIntent = {
  zoom: number
  panX: number
  panY: number
}

export function inferCameraIntent(instruction: string): CameraIntent {
  const text = instruction.toLowerCase()
  let zoom = 1
  let panX = 0
  let panY = 0

  if (/push|closer|close[- ]?up|zoom in|tighter/.test(text)) zoom = 1.14
  if (/pull|wider|wide shot|zoom out|more room/.test(text)) zoom = 0.9
  if (/camera (?:to the )?left|pan left|move left|recrop left/.test(text)) panX = -0.1
  if (/camera (?:to the )?right|pan right|move right|recrop right/.test(text)) panX = 0.1
  if (/camera (?:up|higher)|tilt up|recrop higher/.test(text)) panY = -0.08
  if (/camera (?:down|lower)|tilt down|recrop lower/.test(text)) panY = 0.08

  return { zoom, panX, panY }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('The current frame could not be read. Re-import it and try again.'))
    image.src = src
  })
}

function drawStrokes(ctx: CanvasRenderingContext2D, strokes: Stroke[], width: number, height: number) {
  for (const stroke of strokes) {
    if (stroke.points.length < 1) continue
    ctx.save()
    ctx.strokeStyle = stroke.role === 'mask' ? 'rgba(225, 63, 55, .18)' : 'rgba(218, 48, 41, .88)'
    ctx.lineWidth = stroke.role === 'mask' ? Math.max(22, width * 0.035) : Math.max(3, width * 0.004)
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
    ctx.restore()
  }
}

export async function createProofVariants(
  source: string,
  instruction: string,
  strokes: Stroke[],
): Promise<Variant[]> {
  const image = await loadImage(source)
  const width = 960
  const height = 540
  const intent = inferCameraIntent(instruction)
  const recipes = [
    { label: 'A', description: 'Directed 2D recrop', zoom: intent.zoom, x: intent.panX, y: intent.panY, contrast: 1 },
    { label: 'B', description: 'Tighter 2D crop', zoom: intent.zoom * 1.1, x: intent.panX - 0.025, y: intent.panY, contrast: 1.06 },
    { label: 'C', description: 'Wider 2D crop', zoom: intent.zoom * 0.86, x: intent.panX + 0.025, y: intent.panY, contrast: 0.96 },
    { label: 'D', description: 'Graphic 2D alternate', zoom: intent.zoom * 1.02, x: -intent.panX, y: intent.panY - 0.025, contrast: 1.18 },
  ]

  return recipes.map((recipe, index) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#e7e0d4'
    ctx.fillRect(0, 0, width, height)
    ctx.save()
    ctx.filter = `contrast(${recipe.contrast}) ${index === 3 ? 'grayscale(.28)' : ''}`
    const scale = Math.max(width / image.width, height / image.height) * recipe.zoom
    const dw = image.width * scale
    const dh = image.height * scale
    const dx = (width - dw) / 2 + recipe.x * width
    const dy = (height - dh) / 2 + recipe.y * height
    ctx.drawImage(image, dx, dy, dw, dh)
    ctx.restore()

    if (strokes.length) {
      ctx.save()
      ctx.globalAlpha = index === 0 ? 0.38 : 0.16
      drawStrokes(ctx, strokes.filter((s) => s.role === 'redline'), width, height)
      ctx.restore()
    }

    ctx.fillStyle = 'rgba(25, 26, 23, .82)'
    ctx.fillRect(18, height - 48, 38, 30)
    ctx.fillStyle = '#f1ecdf'
    ctx.font = '600 16px Arial'
    ctx.textAlign = 'center'
    ctx.fillText(recipe.label, 37, height - 27)
    return {
      id: crypto.randomUUID(),
      label: recipe.label,
      description: recipe.description,
      imageUrl: canvas.toDataURL('image/jpeg', 0.9),
    }
  })
}
