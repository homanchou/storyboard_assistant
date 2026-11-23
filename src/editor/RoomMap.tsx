/**
 * The set seen from above, like a radar (Simulate camera move > Grey box / Textured): the camera always at the same spot
 * facing up the map, the set turning around it as it pans. It shows what the picture saw as a plan (its points
 * between floor and ceiling: walls, furniture, a castle's footprint), the room's walls to drag when the AI's guess
 * is off (the wall behind the camera is always a guess), where the picture was taken from, and the heights:
 * the ceiling indoors, the camera's height above the ground outdoors. Room axes: X right, Z forward.
 */
import { useMemo, useRef, useState } from 'react'
import type { RoomBox } from './roomScene'

type Cam = { X: number; Z: number; dirX: number; dirZ: number }
const SIZE = 200
const CX = SIZE / 2, CY = SIZE * 0.68 // where the camera sits on the map

export function RoomMap({ box, onBox, cam, cam0, points, hfov, open, onOpen, photo }: {
  box: RoomBox; onBox: (b: RoomBox) => void
  cam: Cam | null; cam0: Cam | null
  points: number[] | null // X, Z pairs (room axes)
  hfov: number
  open: boolean // outdoors: open ground, no walls
  onOpen?: (open: boolean) => void
  // how much of the picture shows over the grey shapes (0: grey alone, for a clean screen grab)
  photo?: { value: number; onChange: (v: number) => void }
}) {
  const c = cam ?? cam0 ?? { X: 0, Z: 0, dirX: 0, dirZ: 1 }
  const len = Math.hypot(c.dirX, c.dirZ)
  // looking straight up or down: keep the map's heading as it was
  const heading = useRef(0)
  if (len > 0.05) heading.current = Math.atan2(c.dirX, c.dirZ)
  const th = heading.current
  const fwd = { x: Math.sin(th), z: Math.cos(th) }, right = { x: Math.cos(th), z: -Math.sin(th) }

  // the scale is fixed per picture: most of what it saw fits, from where it was taken
  const scale = useMemo(() => {
    const ds: number[] = []
    if (points) for (let i = 0; i < points.length; i += 2) ds.push(Math.hypot(points[i], points[i + 1]))
    if (!open) ds.push(Math.hypot(box.left, box.back), Math.hypot(box.right, box.back), Math.hypot(box.left, box.front), Math.hypot(box.right, box.front))
    ds.sort((a, b) => a - b)
    const r = Math.max(2, ds.length ? ds[Math.floor(ds.length * 0.9)] : 5)
    return (SIZE * 0.6) / r
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points?.length, open])

  const sx = (X: number, Z: number) => CX + ((X - c.X) * right.x + (Z - c.Z) * right.z) * scale
  const sy = (X: number, Z: number) => CY - ((X - c.X) * fwd.x + (Z - c.Z) * fwd.z) * scale
  const pt = (X: number, Z: number) => `${sx(X, Z).toFixed(1)},${sy(X, Z).toFixed(1)}`
  const toRoom = (x: number, y: number) => {
    const a = (x - CX) / scale, b = -(y - CY) / scale
    return { X: c.X + a * right.x + b * fwd.x, Z: c.Z + a * right.z + b * fwd.z }
  }

  const [drag, setDrag] = useState<keyof RoomBox | null>(null)
  const start = (side: keyof RoomBox) => (e: React.PointerEvent) => {
    e.preventDefault()
    ;(e.target as Element).setPointerCapture(e.pointerId)
    setDrag(side)
  }
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drag) return
    const r = e.currentTarget.getBoundingClientRect()
    const { X, Z } = toRoom(e.clientX - r.left, e.clientY - r.top)
    const b = { ...box }
    if (drag === 'left') b.left = Math.min(X, -0.3)
    if (drag === 'right') b.right = Math.max(X, 0.3)
    if (drag === 'back') b.back = Math.max(Z, 0.5)
    if (drag === 'front') b.front = Math.min(Z, -0.3)
    onBox(b)
  }
  const end = () => setDrag(null)

  /** A camera's field of view from (X, Z) looking along d. */
  const wedge = (k: Cam, reach: number) => {
    const a = Math.atan2(k.dirX, k.dirZ), h = (hfov * Math.PI) / 360
    const p = (t: number) => pt(k.X + Math.sin(t) * reach, k.Z + Math.cos(t) * reach)
    return `${pt(k.X, k.Z)} ${p(a - h)} ${p(a + h)}`
  }
  const reach = (SIZE * 0.22) / scale
  const edge = (side: keyof RoomBox, x1: number, z1: number, x2: number, z2: number, label: string) => (
    <g className={`ed-room-edge ${drag === side ? 'on' : ''}`} onPointerDown={start(side)}>
      <line x1={sx(x1, z1)} y1={sy(x1, z1)} x2={sx(x2, z2)} y2={sy(x2, z2)} className="hit" />
      <line x1={sx(x1, z1)} y1={sy(x1, z1)} x2={sx(x2, z2)} y2={sy(x2, z2)} className="wall" />
      <title>{label}: drag to move this wall</title>
    </g>
  )
  // the plan: one path of small squares
  const dots = useMemo(() => {
    if (!points) return ''
    let d = ''
    for (let i = 0; i < points.length; i += 2) {
      const x = sx(points[i], points[i + 1]), y = sy(points[i], points[i + 1])
      if (x < -2 || y < -2 || x > SIZE + 2 || y > SIZE + 2) continue
      d += `M${x.toFixed(1)} ${y.toFixed(1)}h1.6v1.6h-1.6z`
    }
    return d
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, c.X, c.Z, th, scale])
  const height = box.ceiling - box.floor
  // the room's corners, for its floor
  const floor = [pt(box.left, box.front), pt(box.right, box.front), pt(box.right, box.back), pt(box.left, box.back)].join(' ')
  return (
    <div className="ed-room-map" onPointerDown={(e) => e.stopPropagation()}>
      <svg width={SIZE} height={SIZE} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
        {!open && <polygon points={floor} className="floor" />}
        <path d={dots} className="plan" />
        {cam0 && <polygon points={wedge(cam0, reach)} className="cam0"><title>Where the picture was taken from</title></polygon>}
        {!open && <>
          {edge('back', box.left, box.back, box.right, box.back, 'Back wall')}
          {edge('front', box.left, box.front, box.right, box.front, 'Wall behind the starting camera (a guess)')}
          {edge('left', box.left, box.front, box.left, box.back, 'Left wall')}
          {edge('right', box.right, box.front, box.right, box.back, 'Right wall')}
        </>}
        <polygon points={`${CX},${CY} ${CX - reach * scale * Math.tan((hfov * Math.PI) / 360)},${CY - reach * scale} ${CX + reach * scale * Math.tan((hfov * Math.PI) / 360)},${CY - reach * scale}`} className="cam" />
        <circle cx={CX} cy={CY} r={3} className="cam-dot" />
      </svg>
      <div className="ed-room-dims">
        {onOpen && (
          <div className="ed-room-kind" role="group" aria-label="Room or open ground">
            <button className={!open ? 'on' : ''} onClick={() => onOpen(false)} title="Indoors: a room with walls and a ceiling">Room</button>
            <button className={open ? 'on' : ''} onClick={() => onOpen(true)} title="Outdoors: open ground out to the horizon">Open</button>
          </div>
        )}
        {!open && <span>{(box.right - box.left).toFixed(1)} × {(box.back - box.front).toFixed(1)} m</span>}
        {open ? (
          <label title="How high the starting camera is above the ground">
            camera <input type="range" min={0.2} max={60} step={0.1} value={-box.floor}
              onChange={(e) => onBox({ ...box, floor: -Number(e.target.value) })} /> {(-box.floor).toFixed(1)} m up
          </label>
        ) : (
          <label title="Ceiling height above the floor">
            ceiling <input type="range" min={1.8} max={8} step={0.1} value={height}
              onChange={(e) => onBox({ ...box, ceiling: box.floor + Number(e.target.value) })} /> {height.toFixed(1)} m
          </label>
        )}
        {photo && (
          <label title="How much of the picture shows over the grey shapes: 0 for the grey alone (a clean screen grab)">
            picture <input type="range" min={0} max={1} step={0.05} value={photo.value}
              onChange={(e) => photo.onChange(Number(e.target.value))} /> {Math.round(photo.value * 100)}%
          </label>
        )}
      </div>
    </div>
  )
}
