/**
 * Timeline outputs, saved into the project's outputs/ folder:
 *  - an animatic movie (MP4): every shot held for its duration, letterboxed to the first shot's shape;
 *  - a folder of images, one per shot: PNG, JPG, or PSD with the frame's layers kept;
 *  - storyboard pages (PDF): 3 panels per page with each shot's dialogue and action;
 *  - a contact sheet (PDF): small shots in a grid, numbered.
 * The editor renders each shot (it has the layers in memory); the local service writes the files and runs ffmpeg.
 */
import { useEffect, useRef, useState } from 'react'
import { Check, Clapperboard, FileImage, FolderOpen, Grid3x3, Layers, LayoutPanelTop, Loader2, X } from 'lucide-react'
import { writePsd } from 'ag-psd'
import { api, readFileAsDataUrl, type ExportResult, type Project } from './api'
import { composite, ctx2d, newCanvas, shown, type FrameDoc } from './doc'
import { boardPages, contactSheet, toPdf, type Shot } from './sheets'

type Kind = 'animatic' | 'png' | 'jpg' | 'psd' | 'boards' | 'contact'
const OPTIONS: { kind: Kind; title: string; hint: string; icon: React.ReactNode; soon?: boolean }[] = [
  { kind: 'animatic', title: 'Animatic movie', hint: 'MP4, each shot held for its duration', icon: <Clapperboard size={18} /> },
  { kind: 'png', title: 'PNG images', hint: 'a folder, one image per shot', icon: <FileImage size={18} /> },
  { kind: 'jpg', title: 'JPG images', hint: 'smaller files, white background', icon: <FileImage size={18} /> },
  { kind: 'psd', title: 'PSD files', hint: 'one per shot, layers kept', icon: <Layers size={18} /> },
  { kind: 'boards', title: 'Storyboard pages', hint: 'PDF, panels with their dialogue and action', icon: <LayoutPanelTop size={18} /> },
  { kind: 'contact', title: 'Contact sheet', hint: 'PDF, every shot small on a few pages', icon: <Grid3x3 size={18} /> },
]
const MAX_SIDE = 1920
const FPS = 24

const pad = (n: number, w: number) => String(n).padStart(w, '0')
const clean = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim().slice(0, 60) || 'shot'
export const runtime = (p: Project) => p.timeline.reduce((t, id) => t + (p.durations[id] ?? 2), 0)
export const fmtTime = (s: number) => (s < 60 ? `${s.toFixed(1).replace(/\.0$/, '')} s` : `${Math.floor(s / 60)}:${pad(Math.round(s % 60), 2)}`)

/** A layer drawn where it sits in the frame (its transform applied), at full opacity: PSD layers carry opacity themselves. */
function placed(d: FrameDoc, i: number) {
  const l = d.layers[i]
  const c = newCanvas(d.width, d.height)
  const x = ctx2d(c)
  x.setTransform(...l.matrix)
  x.drawImage(l.canvas, 0, 0)
  return c
}

const blobUrl = (c: HTMLCanvasElement, type: string, q?: number) => new Promise<string>((resolve, reject) =>
  c.toBlob((b) => (b ? readFileAsDataUrl(b).then(resolve, reject) : reject(new Error('Could not encode the image'))), type, q))

export default function ExportDialog({ project, getDoc, onClose }: {
  project: Project; getDoc: (id: string) => Promise<FrameDoc>; onClose: () => void
}) {
  const [kind, setKind] = useState<Kind>('animatic')
  const [rows, setRows] = useState(2) // storyboard pages: 2 rows of 3 panels, or 1 row with more room for notes
  const [progress, setProgress] = useState<{ done: number; total: number; note: string } | null>(null)
  const [result, setResult] = useState<ExportResult | null>(null)
  const [error, setError] = useState('')
  const stop = useRef(false)
  const shots = project.timeline
  const running = !!progress && !result

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !running) onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose, running])

  const run = async () => {
    setError('')
    setResult(null)
    stop.current = false
    const total = shots.length
    setProgress({ done: 0, total, note: 'Starting…' })
    const { job } = await api.exportBegin(project.slug)
    try {
      // the animatic's size: the first shot's shape, at most MAX_SIDE, even sides (H.264 needs them)
      const first = await getDoc(shots[0])
      const s = Math.min(1, MAX_SIDE / Math.max(first.width, first.height))
      const W = Math.round((first.width * s) / 2) * 2, H = Math.round((first.height * s) / 2) * 2
      const sent: { file: string; seconds: number }[] = []
      const sheet: Shot[] = []
      for (let i = 0; i < total; i++) {
        if (stop.current) throw new Error('Cancelled')
        const d = await getDoc(shots[i])
        setProgress({ done: i, total, note: `Rendering shot ${i + 1} of ${total}: ${d.name}` })
        const base = `${pad(i + 1, 3)} ${clean(d.name)}`
        let file: string, data: string
        if (kind === 'boards' || kind === 'contact') {
          // a smaller picture is plenty for a printed panel
          const text = project.frames.find((f) => f.id === shots[i])?.text ?? {}
          sheet.push({ n: i + 1, name: d.name, seconds: project.durations[shots[i]] ?? 2, dialogue: text.dialogue, action: text.action,
            image: composite(d, { background: '#ffffff', scale: Math.min(1, 1000 / Math.max(d.width, d.height)) }) })
          continue
        } else if (kind === 'animatic') {
          const c = newCanvas(W, H)
          const x = ctx2d(c)
          x.fillStyle = '#ffffff'
          x.fillRect(0, 0, W, H)
          const img = composite(d, { background: '#ffffff' })
          const k = Math.min(W / img.width, H / img.height)
          x.imageSmoothingQuality = 'high'
          x.drawImage(img, (W - img.width * k) / 2, (H - img.height * k) / 2, img.width * k, img.height * k)
          file = `${pad(i + 1, 4)}.png`
          data = await blobUrl(c, 'image/png')
          sent.push({ file, seconds: project.durations[shots[i]] ?? 2 })
        } else if (kind === 'psd') {
          const buf = writePsd({
            width: d.width, height: d.height,
            canvas: composite(d, { background: '#ffffff' }),
            children: d.layers.map((l, j) => ({ name: l.name, canvas: placed(d, j), opacity: l.opacity, hidden: !shown(l, d.layers) })),
          })
          file = `${base}.psd`
          data = await readFileAsDataUrl(new Blob([buf]))
        } else {
          file = `${base}.${kind}`
          data = kind === 'jpg' ? await blobUrl(composite(d, { background: '#ffffff' }), 'image/jpeg', 0.92) : await blobUrl(composite(d), 'image/png')
        }
        await api.exportFile(project.slug, job, file, data)
      }
      if (kind === 'boards' || kind === 'contact') {
        setProgress({ done: total, total, note: 'Laying out the pages…' })
        const info = { title: project.title, date: new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) }
        const pages = kind === 'boards' ? boardPages(sheet, info, rows) : contactSheet(sheet, info)
        setProgress({ done: total, total, note: `Saving ${pages.length} page${pages.length === 1 ? '' : 's'}…` })
        await api.exportFile(project.slug, job, 'sheets.pdf', await readFileAsDataUrl(await toPdf(pages, project.title)))
      } else setProgress({ done: total, total, note: kind === 'animatic' ? 'Encoding the movie…' : 'Saving…' })
      const r = await api.exportFinish(project.slug, job, kind === 'animatic'
        ? { kind: 'animatic', format: 'mp4', shots: sent, fps: FPS }
        : kind === 'boards' || kind === 'contact' ? { kind, format: 'pdf', shots: sent } : { kind: 'images', format: kind })
      setResult(r)
    } catch (e) {
      api.exportCancel(project.slug, job).catch(() => {})
      setProgress(null)
      setError((e as Error).message)
    }
  }

  const opt = OPTIONS.find((o) => o.kind === kind)!
  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget && !running) onClose() }}>
      <div className="ed-dialog ex">
        <header className="ex-head">
          <h3>Export the timeline</h3>
          <button className="ed-icon" onClick={onClose} disabled={running} title="Close"><X size={16} /></button>
        </header>
        <p className="ex-sub">{shots.length} shot{shots.length === 1 ? '' : 's'} · {fmtTime(runtime(project))} · saved to <code>{project.home}{project.home.includes('\\') ? '\\' : '/'}outputs</code></p>
        <div className="ex-options">
          {OPTIONS.map((o) => (
            <button key={o.kind} className={`ex-opt ${kind === o.kind ? 'on' : ''}`} disabled={o.soon || running}
              onClick={() => { setKind(o.kind); setResult(null); setProgress(null); setError('') }}>
              {o.icon}<b>{o.title}</b><span>{o.hint}</span>
            </button>
          ))}
        </div>

        {kind === 'boards' && (
          <div className="ex-layout">
            <span>Panels per page</span>
            {[2, 1].map((r) => (
              <label key={r}><input type="radio" name="ex-rows" checked={rows === r} disabled={running}
                onChange={() => { setRows(r); setResult(null) }} /> {r * 3} {r === 2 ? '(3 × 2)' : '(3 × 1, room for long notes)'}</label>
            ))}
          </div>
        )}
        {error && <p className="ex-error">{error}</p>}
        {progress && !result && (
          <div className="ex-progress">
            <div className="ex-bar"><i style={{ width: `${(100 * progress.done) / Math.max(1, progress.total)}%` }} /></div>
            <span>{progress.note}</span>
          </div>
        )}
        {result && (
          <div className="ex-done">
            <Check size={16} />
            <span>Saved <code>{result.name}</code></span>
            <button onClick={() => api.reveal(project.slug, result.rel)}><FolderOpen size={14} /> Show in folder</button>
          </div>
        )}

        <div className="ed-dialog-btns">
          {running
            ? <button onClick={() => { stop.current = true }}>Cancel</button>
            : <button onClick={onClose}>{result ? 'Done' : 'Close'}</button>}
          <button className="primary" disabled={!shots.length || running || !!opt.soon} onClick={run}>
            {running ? <Loader2 size={14} className="spin" /> : opt.icon} {result ? 'Export again' : `Export ${opt.title.toLowerCase()}`}
          </button>
        </div>
        {!shots.length && <p className="ed-hint">The timeline is empty: drag frames onto it first.</p>}
      </div>
    </div>
  )
}
