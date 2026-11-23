/**
 * The painting tools' options (brush, eraser, dodge, burn): the tip picker with thumbnails, "Import brushes…"
 * for Photoshop .abr files, size / softness / flow (exposure for dodge and burn), the tip dynamics, and a
 * sample stroke. Each tool keeps its own settings, remembered in this browser (localStorage). Imported tips
 * are kept with the app by the local service (server/brush-store.mjs), so every project can use them.
 */
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FolderInput, X } from 'lucide-react'
import { parseAbr } from './abr'
import { Stroke, TIPS, isRound, registerTip, tipCanvas, tipImage, unregisterTip, type Brush, type Range, type Tip } from './brushes'
import { ctx2d, IDENTITY, loadImage } from './doc'
import './brushes.css'

export type BrushTool = 'brush' | 'eraser' | 'dodge' | 'burn'
const SETTINGS = 'storyboard.brushTools'
const MAX_TIP = 1024 // px: bigger imported tips are scaled down when stored

const DEFAULTS: Record<BrushTool, Brush> = {
  brush: { ...TIPS[0].preset, tip: 'round-hard', size: 6, softness: 0.15, flow: 1 },
  eraser: { ...TIPS[0].preset, tip: 'round-soft', size: 24, softness: 0.3, flow: 1 },
  dodge: { ...TIPS[1].preset, tip: 'round-soft', size: 60, softness: 0.85, flow: 0.3, pressureOpacity: true, range: 'midtones' },
  burn: { ...TIPS[1].preset, tip: 'round-soft', size: 60, softness: 0.85, flow: 0.3, pressureOpacity: true, range: 'midtones' },
}

type Stored = { id: string; name: string; set: string; spacing: number; sizeJitter: number; angleJitter: number; angle: number; size: number; url: string }

const call = async <T,>(method: string, url: string, body?: unknown): Promise<T> => {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
  const v = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(v?.error || `${url}: ${r.status}`)
  return v as T
}

async function toTip(b: Stored): Promise<Tip> {
  const img = await loadImage(b.url)
  const c = document.createElement('canvas')
  c.width = img.naturalWidth
  c.height = img.naturalHeight
  ctx2d(c).drawImage(img, 0, 0)
  return {
    id: `abr:${b.id}`, name: b.name, image: c, set: b.set,
    preset: {
      size: Math.max(1, Math.min(400, Math.round(b.size))), spacing: b.spacing, sizeJitter: b.sizeJitter, angleJitter: b.angleJitter, angle: b.angle,
      follow: false, pressureSize: true, pressureOpacity: false, taper: 0,
    },
  }
}

/** Every painting tool's settings, the tips to pick from, and importing / deleting tips. */
export function useBrushTools() {
  const [tools, setTools] = useState<Record<BrushTool, Brush>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS) || '{}')
      return Object.fromEntries((Object.keys(DEFAULTS) as BrushTool[]).map((k) => [k, { ...DEFAULTS[k], ...saved[k] }])) as Record<BrushTool, Brush>
    } catch { return DEFAULTS }
  })
  useEffect(() => { try { localStorage.setItem(SETTINGS, JSON.stringify(tools)) } catch { /* private mode */ } }, [tools])
  const [imported, setImported] = useState<Tip[]>([])

  const show = async (list: Stored[]) => {
    const tips = (await Promise.all(list.map((b) => toTip(b).catch(() => null)))).filter((t): t is Tip => !!t)
    tips.forEach(registerTip)
    setImported(tips)
    return tips
  }
  useEffect(() => { call<Stored[]>('GET', '/api/ed/brushes').then(show).catch(() => { /* service off: built-ins only */ }) }, [])

  const set = (tool: BrushTool, b: Partial<Brush>) => setTools((t) => ({ ...t, [tool]: { ...t[tool], ...b } }))
  const pick = (tool: BrushTool, tip: Tip) => {
    const preset: Partial<Brush> = { ...tip.preset }
    if (tool !== 'brush') { delete preset.size; delete preset.flow } // keep the eraser's size, dodge's exposure
    set(tool, { ...preset, tip: tip.id })
  }
  const scale = (tool: BrushTool, f: number) => setTools((t) => ({ ...t, [tool]: { ...t[tool], size: Math.max(1, Math.min(400, Math.round(t[tool].size * f) || 1)) } }))

  /** Reads .abr files, stores their tips, and picks the first one for `tool`. Returns a line for the person. */
  const importFiles = async (files: File[], tool: BrushTool) => {
    const lines: string[] = []
    let first: Tip | null = null
    const known = new Set(imported.map((t) => t.id))
    for (const file of files) {
      try {
        const abr = parseAbr(await file.arrayBuffer())
        const set = file.name.replace(/\.abr$/i, '')
        const brushes = abr.brushes.map((b) => {
          let c = tipCanvas(b.width, b.height, b.data)
          const m = Math.max(c.width, c.height)
          if (m > MAX_TIP) {
            const s = document.createElement('canvas')
            s.width = Math.max(1, Math.round((c.width * MAX_TIP) / m))
            s.height = Math.max(1, Math.round((c.height * MAX_TIP) / m))
            const x = ctx2d(s)
            x.imageSmoothingQuality = 'high'
            x.drawImage(c, 0, 0, s.width, s.height)
            c = s
          }
          return { name: b.name, set, png: c.toDataURL('image/png'), spacing: b.spacing, sizeJitter: b.sizeJitter ?? 0, angleJitter: b.angleJitter ?? 0, angle: b.angle ?? 0, size: b.diameter ?? Math.max(b.width, b.height) }
        })
        const tips = await show(await call<Stored[]>('POST', '/api/ed/brushes', { brushes }))
        first ??= tips.find((t) => !known.has(t.id)) ?? null
        tips.forEach((t) => known.add(t.id))
        lines.push(`${brushes.length} from ${file.name} (Photoshop brush file version ${abr.version}${abr.subversion ? `.${abr.subversion}` : ''})`)
      } catch (e) {
        lines.push(`${file.name}: ${e instanceof Error ? e.message : 'could not be read'}`)
      }
    }
    if (first) pick(tool, first)
    return `Imported ${lines.join('; ')}`
  }

  const remove = async (tip: Tip) => {
    const list = await call<Stored[]>('POST', '/api/ed/brushes/delete', { ids: [tip.id.replace(/^abr:/, '')] })
    unregisterTip(tip.id)
    await show(list)
  }

  return { tools, get: (tool: BrushTool) => tools[tool], set, pick, scale, tips: [...TIPS, ...imported], importFiles, remove }
}
export type BrushTools = ReturnType<typeof useBrushTools>

const LABEL: Record<BrushTool, string> = { brush: 'Brush', eraser: 'Eraser', dodge: 'Dodge', burn: 'Burn' }

function Slider({ label, value, min, max, unit, onChange, title }: { label: string; value: number; min: number; max: number; unit: string; onChange: (v: number) => void; title?: string }) {
  return (
    <label className="ed-slider" title={title}>
      <span>{label}</span>
      <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <input type="number" min={min} max={max} value={value} onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))} />
      <em>{unit}</em>
    </label>
  )
}

function TipThumb({ tip, softness }: { tip: Tip; softness: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!
    const x = ctx2d(c)
    x.clearRect(0, 0, c.width, c.height)
    const src = tipImage(tip, isRound(tip) ? (tip.preset.softness ?? softness) : softness)
    const m = Math.max(src.width, src.height)
    const box = c.width - 8
    const w = (src.width * box) / m, h = (src.height * box) / m
    x.imageSmoothingQuality = 'high'
    x.drawImage(src, (c.width - w) / 2, (c.height - h) / 2, w, h)
    x.globalCompositeOperation = 'source-in'
    x.fillStyle = '#1e1e1e'
    x.fillRect(0, 0, c.width, c.height)
    x.globalCompositeOperation = 'source-over'
  }, [tip, softness])
  return <canvas ref={ref} width={64} height={64} />
}

function TipPicker({ tips, current, softness, onPick, onDelete }: { tips: Tip[]; current: string; softness: number; onPick: (t: Tip) => void; onDelete: (t: Tip) => void }) {
  const groups: { name: string; tips: Tip[] }[] = []
  for (const t of tips) {
    const name = t.set ?? 'Built in'
    let g = groups.find((x) => x.name === name)
    if (!g) groups.push((g = { name, tips: [] }))
    g.tips.push(t)
  }
  return (
    <div className="br-picker">
      {groups.map((g) => (
        <div key={g.name}>
          {groups.length > 1 && <div className="br-set">{g.name}</div>}
          <div className="br-grid">
            {g.tips.map((t) => (
              <button key={t.id} className={`br-tip ${t.id === current ? 'on' : ''}`} title={t.name} onClick={() => onPick(t)}>
                <TipThumb tip={t} softness={softness} />
                {t.set && (
                  <span className="br-del" title={`Delete "${t.name}"`} role="button"
                    onClick={(e) => { e.stopPropagation(); if (confirm(`Delete the brush "${t.name}"?`)) onDelete(t) }}><X size={10} /></span>
                )}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/** A sample stroke with the real engine: one rising stroke that loops over itself, thin at the ends as with
 *  a pen. Dodge and burn are shown over a black-to-white ramp, so the range shows. Big brushes are drawn smaller. */
function BrushPreview({ brush, tool, color }: { brush: Brush; tool: BrushTool; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!
    const x = ctx2d(c)
    const W = c.width, H = c.height, k = W / 160
    x.clearRect(0, 0, W, H)
    const tone = tool === 'dodge' || tool === 'burn'
    if (tone) {
      const g = x.createLinearGradient(0, 0, W, 0)
      g.addColorStop(0, '#000')
      g.addColorStop(1, '#fff')
      x.fillStyle = g
      x.fillRect(0, 0, W, H)
    }
    const size = Math.max(1, Math.min(brush.size, tone ? 30 : 22) * k)
    const raw = (t: number) => { const a = t * Math.PI * 2; return { x: t + 0.32 * Math.sin(a), y: -0.3 * Math.cos(a) - 0.35 * t } }
    const N = 400
    const pts = Array.from({ length: N + 1 }, (_, i) => raw(i / N))
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y)
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
    const pad = size / 2 + 3 * k
    const fit = (p: { x: number; y: number }) => ({ x: pad + ((p.x - x0) / (x1 - x0)) * (W - 2 * pad), y: pad + ((p.y - y0) / (y1 - y0)) * (H - 2 * pad) })
    const stroke = new Stroke({ canvas: c, matrix: IDENTITY }, { ...brush, size }, tone ? tool : 'paint', tool === 'eraser' ? '#888888' : color, null)
    const pressure = (t: number) => Math.max(0.35, Math.min(1, t / 0.08, (1 - t) / 0.12))
    stroke.down(fit(pts[0]), pressure(0))
    for (let i = 1; i <= N; i++) {
      stroke.move(fit(pts[i]), pressure(i / N))
      if (i % 25 === 0) stroke.flush()
    }
    stroke.end()
  }, [brush, tool, color])
  return <canvas ref={ref} width={320} height={100} className="ed-brush-preview" />
}

/** The options panel for a painting tool. */
export function BrushOptions({ tool, tools, color, selection, onStatus }: { tool: BrushTool; tools: BrushTools; color: string; selection: boolean; onStatus: (s: string) => void }) {
  const b = tools.get(tool)
  const set = (v: Partial<Brush>) => tools.set(tool, v)
  const tip = tools.tips.find((t) => t.id === b.tip) ?? tools.tips[0]
  const tone = tool === 'dodge' || tool === 'burn'
  const file = useRef<HTMLInputElement>(null)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <>
      <h4>{LABEL[tool]} <span className="br-name">{tip.name}</span></h4>
      <TipPicker tips={tools.tips} current={tip.id} softness={b.softness} onPick={(t) => tools.pick(tool, t)}
        onDelete={(t) => tools.remove(t).catch((e) => onStatus(e instanceof Error ? e.message : 'Could not delete the brush'))} />
      <button className="ed-btn" disabled={busy} onClick={() => file.current?.click()}
        title="Add brushes from Photoshop brush files (.abr): sampled tips with their spacing and jitter">
        <FolderInput size={14} /> {busy ? 'Importing…' : 'Import brushes…'}
      </button>
      <input ref={file} type="file" accept=".abr" multiple hidden onChange={async (e) => {
        const files = [...(e.target.files ?? [])]
        e.target.value = ''
        if (!files.length) return
        setBusy(true)
        try { onStatus(await tools.importFiles(files, tool)) } finally { setBusy(false) }
      }} />
      <Slider label="Size" value={b.size} min={1} max={400} unit="px" onChange={(v) => set({ size: v })} />
      {isRound(tip) && <Slider label="Softness" value={Math.round(b.softness * 100)} min={0} max={100} unit="%" onChange={(v) => set({ softness: v / 100 })} />}
      <Slider label={tone ? 'Exposure' : 'Flow'} value={Math.round(b.flow * 100)} min={1} max={100} unit="%" onChange={(v) => set({ flow: v / 100 })} />
      {tone && (
        <label className="br-row">
          <span>Range</span>
          <select value={b.range ?? 'midtones'} onChange={(e) => set({ range: e.target.value as Range })}>
            <option value="shadows">Shadows</option>
            <option value="midtones">Midtones</option>
            <option value="highlights">Highlights</option>
          </select>
        </label>
      )}
      <Slider label="Spacing" value={Math.round((b.spacing ?? 0.1) * 100)} min={1} max={200} unit="%" onChange={(v) => set({ spacing: v / 100 })}
        title="Distance between dabs, as a share of the size" />
      <button className="br-more" onClick={() => setMore(!more)}>{more ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Tip dynamics</button>
      {more && (
        <div className="br-dyn">
          <Slider label="Size jitter" value={Math.round((b.sizeJitter ?? 0) * 100)} min={0} max={100} unit="%" onChange={(v) => set({ sizeJitter: v / 100 })} />
          <Slider label="Angle" value={Math.round(b.angle ?? 0)} min={-180} max={180} unit="°" onChange={(v) => set({ angle: v })} />
          <Slider label="Angle jitter" value={Math.round((b.angleJitter ?? 0) * 100)} min={0} max={100} unit="%" onChange={(v) => set({ angleJitter: v / 100 })} />
          <Slider label="Taper in" value={Math.round((b.taper ?? 0) * 10) / 10} min={0} max={20} unit="×" onChange={(v) => set({ taper: v })}
            title="The stroke starts thin and reaches full size after this many sizes of travel (0 = off)" />
          <label className="br-check"><input type="checkbox" checked={!!b.follow} onChange={(e) => set({ follow: e.target.checked })} /> Angle follows the stroke</label>
          <label className="br-check"><input type="checkbox" checked={b.pressureSize !== false} onChange={(e) => set({ pressureSize: e.target.checked })} /> Pen pressure: size</label>
          <label className="br-check"><input type="checkbox" checked={!!b.pressureOpacity} onChange={(e) => set({ pressureOpacity: e.target.checked })} /> Pen pressure: opacity</label>
        </div>
      )}
      <BrushPreview brush={b} tool={tool} color={color} />
      <p className="ed-hint">
        [ ] size
        {tool === 'brush' ? ' · Alt+click picks a colour' : ''}
        {tone ? ` · ${tool === 'dodge' ? 'lightens' : 'darkens'} the active layer · O switches dodge / burn` : ''}
        {selection ? ' · works inside the selection only' : ''}
      </p>
    </>
  )
}
