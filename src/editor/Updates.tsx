/**
 * Check for updates: asks the desktop app (electron/preload.cjs → updater.cjs) for the latest release on GitHub, shows
 * what changed in it, and on "Download and install" downloads it, swaps it in and restarts. Only in the desktop app:
 * in a browser there is no window.storyboardApp and the entry points are not shown.
 */
import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Download, Loader2, X } from 'lucide-react'

export type UpdateInfo = {
  current: string
  latest: string
  newer: boolean
  notes: string
  page: string
  published?: string
  asset: { name: string; size: number; url: string; sha256: string | null } | null
}
type AppBridge = {
  info(): Promise<{ version: string; canInstall: boolean } | null>
  checkForUpdates(): Promise<UpdateInfo | null>
  installUpdate(): Promise<boolean>
  onUpdateProgress(callback: (p: { got: number; total: number }) => void): () => void
}
declare global {
  interface Window { storyboardApp?: AppBridge }
}

export const desktopApp = (): AppBridge | undefined => window.storyboardApp

// one quiet check a session (the first screen's button says when there is a newer version)
let quiet: Promise<UpdateInfo | null> | null = null
export function quietCheck(): Promise<UpdateInfo | null> {
  const app = desktopApp()
  if (!app) return Promise.resolve(null)
  quiet ??= app.checkForUpdates().catch(() => null)
  return quiet
}

/** The newer version found by the quiet check, or null. */
export function useNewerVersion(): string | null {
  const [v, setV] = useState<string | null>(null)
  useEffect(() => { let live = true; quietCheck().then((i) => { if (live && i?.newer) setV(i.latest) }); return () => { live = false } }, [])
  return v
}

const MB = (n: number) => `${n > 0 ? Math.max(1, Math.round(n / 1e6)) : 0} MB`

type Phase = 'checking' | 'ready' | 'error' | 'downloading' | 'restarting'

export default function Updates({ onClose }: { onClose: () => void }) {
  const app = desktopApp()
  const [phase, setPhase] = useState<Phase>('checking')
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [canInstall, setCanInstall] = useState(true)
  const [error, setError] = useState('')
  const [got, setGot] = useState(0)

  const check = async () => {
    if (!app) return
    setPhase('checking'); setError('')
    try {
      const [i, about] = await Promise.all([app.checkForUpdates(), app.info()])
      if (!i) throw new Error('No answer from the app')
      quiet = Promise.resolve(i)
      setInfo(i); setCanInstall(!!about?.canInstall); setPhase('ready')
    } catch (e) { setError(clean(e)); setPhase('error') }
  }
  useEffect(() => { void check() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => app?.onUpdateProgress((p) => setGot(p.got)), [app])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && phase !== 'downloading' && phase !== 'restarting') onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose, phase])

  const install = async () => {
    if (!app) return
    setPhase('downloading'); setGot(0); setError('')
    try { if (await app.installUpdate()) setPhase('restarting'); else setPhase('ready') } catch (e) { setError(clean(e)); setPhase('ready') }
  }

  const total = info?.asset?.size || 0
  const working = phase === 'downloading' || phase === 'restarting'
  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget && !working) onClose() }}>
      <div className="ed-dialog up" role="dialog" aria-label="Check for updates">
        <header className="ex-head">
          <h3>Check for updates</h3>
          {!working && <button className="ed-icon" onClick={onClose} title="Close (Esc)"><X size={16} /></button>}
        </header>

        {phase === 'checking' && <p className="up-line"><Loader2 size={14} className="spin" /> Looking for a newer version…</p>}

        {phase === 'error' && <>
          <p className="up-line bad"><AlertTriangle size={14} /> Could not check: {error}</p>
          <div className="ed-dialog-btns"><button onClick={onClose}>Close</button><button className="primary" onClick={check}>Try again</button></div>
        </>}

        {info && phase !== 'checking' && phase !== 'error' && !info.newer && <>
          <p className="up-line ok"><CheckCircle2 size={14} /> You have the latest version, {info.current}.</p>
          <div className="ed-dialog-btns"><button className="primary" onClick={onClose}>OK</button></div>
        </>}

        {info?.newer && phase !== 'checking' && phase !== 'error' && <>
          <p className="up-line">Version <b>{info.latest}</b> is ready to install. You have {info.current}.</p>
          <div className="up-notes"><Notes text={info.notes} /></div>
          {phase === 'downloading' && <div className="up-progress">
            <progress max={total || 1} value={got} />
            <span>{got && got >= total ? 'Unpacking…' : `Downloading… ${MB(got)} of ${MB(total)}`}</span>
          </div>}
          {phase === 'restarting' && <p className="up-line"><Loader2 size={14} className="spin" /> Restarting with version {info.latest}…</p>}
          {error && <p className="up-line bad"><AlertTriangle size={14} /> {error}</p>}
          {!info.asset && <p className="up-line bad"><AlertTriangle size={14} /> This release has no download for this computer yet.</p>}
          {!canInstall && <p className="up-line bad"><AlertTriangle size={14} /> This copy runs from the source code, so it cannot install updates.</p>}
          <p className="up-small">The app closes and opens again on the new version. Your projects and settings are kept.
            {' '}<a href={info.page} target="_blank" rel="noreferrer">Release page</a></p>
          {!working && <div className="ed-dialog-btns">
            <button onClick={onClose}>Not now</button>
            <button className="primary" disabled={!info.asset || !canInstall} onClick={install}>
              <Download size={14} /> Download and install{info.asset ? ` (${MB(info.asset.size)})` : ''}
            </button>
          </div>}
        </>}
      </div>
    </div>
  )
}

const clean = (e: unknown) => String((e as Error)?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** The release notes (the CHANGELOG.md section): ### headings, - bullets and **bold**; anything else as paragraphs. */
function Notes({ text }: { text: string }) {
  const blocks: React.ReactNode[] = []
  let items: string[] = []
  const flush = () => { if (items.length) blocks.push(<ul key={blocks.length}>{items.map((t, i) => <li key={i}>{bold(t)}</li>)}</ul>); items = [] }
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (t.startsWith('- ') || t.startsWith('* ')) { items.push(t.slice(2)); continue }
    flush()
    if (!t) continue
    const h = t.match(/^#+\s+(.*)/)
    blocks.push(h ? <h4 key={blocks.length}>{h[1]}</h4> : <p key={blocks.length}>{bold(t)}</p>)
  }
  flush()
  return blocks.length ? <>{blocks}</> : <p>No notes for this release.</p>
}
const bold = (t: string) => t.split(/\*\*(.+?)\*\*/).map((s, i) => i % 2 ? <b key={i}>{s}</b> : s)
