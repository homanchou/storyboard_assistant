/**
 * About Storyboard Assistant: what it is for, and how far along each aim is. The list is kept by hand: update an
 * aim's status and note when a feature lands.
 */
import { useEffect, useState } from 'react'
import { RefreshCw, X } from 'lucide-react'
import { desktopApp } from './Updates'

type Status = 'ready' | 'partly' | 'planned'
const STATUS: Record<Status, string> = { ready: 'Ready', partly: 'Partly there', planned: 'Not started' }

const AIMS: { aim: string; status: Status; note: string }[] = [
  { aim: 'Less task switching: Photoshop and Bridge in one app', status: 'partly',
    note: 'Frames, assets, layers, brush, eraser, lasso, move / scale / rotate, undo and a timeline in one window. Image > Filters: Gaussian blur, sharpen (unsharp mask), hue / saturation / lightness, desaturate, brightness / contrast and find edges (dark lines on white, or lines only), previewed live and applied to the layer or inside the selection, or copied. Not yet: opening PSDs, text, shapes, fill, layer masks, blend modes, or browsing folders outside the project.' },
  { aim: 'Find shots in 3D sets and models', status: 'partly',
    note: 'Project assets are 2D pictures or 3D files (GLB, glTF with its .bin and textures, or .blend through the Blender on this computer). A 3D asset opens in the asset window, a window that can be moved and resized over the storyboard: the Maya or Blender mouse, the crew\'s moves (pan, tilt, dolly, truck, pedestal, arc, crane, zoom, dutch) and the lens, with the frame\'s shape shown as a border. Light editing: the object list, lights on and off, pick, hide, move, rotate, scale and opacity, kept with the layer or saved as a new 3D asset. Add to current frame makes it the frame\'s background; a click on that layer opens the camera again. Not yet: driving the frame\'s camera with the characters in parallax, or the frame\'s characters as sprites in the 3D scene.' },
  { aim: 'Make backgrounds look hand drawn', status: 'partly',
    note: 'Board style on 3D backgrounds, instant: grey tones, drawn edges (from the picture, from depth and between objects), flat or graded fills per object, and a ground grid on the floor that walls and furniture hide. Still to refine.' },
  { aim: 'Place reference pictures in a frame', status: 'ready',
    note: 'A 2D asset opens in the asset window: four corner handles move, scale and rotate it, and Ctrl+drag a corner for skew and perspective, inside the frame\'s border. Add to current frame; a click on that layer places it again.' },
  { aim: 'Draw inbetweens', status: 'planned',
    note: 'Not started.' },
  { aim: 'Fill characters under the artist\'s lines, so they are not just wireframes over the background', status: 'planned',
    note: 'Not started.' },
  { aim: 'Previz export: background, camera and the boards\' characters as stand-ins or sprites in 3D', status: 'planned',
    note: 'Not started. 3D backgrounds already keep their camera in the scene\'s own units for it.' },
  { aim: 'Export a storyboard, a contact sheet, an animatic, or folders of JPGs, PNGs or PSDs', status: 'ready',
    note: 'From the timeline: storyboard pages (PDF, 3 or 6 panels per page with dialogue and action), a contact sheet (PDF), an animatic movie (MP4), and folders of PNG, JPG or PSD (layers kept). Not yet: page sizes other than US Letter, or text you can select in the PDF.' },
  { aim: 'Add dialogue or screen directions to each frame', status: 'ready',
    note: 'Shot notes under the canvas: dialogue and action / screen direction for the open frame, saved as you type, copied with the frame, and printed on the storyboard pages.' },
  { aim: 'Draw in a hand-drawn style', status: 'partly',
    note: 'A pressure-sensitive brush with tips: round hard and soft, grainy pencil, charcoal, flat marker and tapering ink, with spacing, size and angle jitter, the angle following the stroke, and pressure on size and opacity. Photoshop brushes (.abr, sampled tips with their spacing and jitter) can be imported and are kept for every project. Dodge and burn lighten or darken shadows, midtones or highlights with the same tips. Not yet: Photoshop\'s texture, dual brush and other brush dynamics, a taper at the end of a stroke, line smoothing, or tidying rough lines into the artist\'s line.' },
]

export default function About({ onClose, onUpdates }: { onClose: () => void; onUpdates?: () => void }) {
  const [version, setVersion] = useState('')
  useEffect(() => { desktopApp()?.info().then((i) => setVersion(i?.version || '')).catch(() => {}) }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])
  const count = (s: Status) => AIMS.filter((a) => a.status === s).length
  return (
    <div className="ed-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="ed-dialog about" role="dialog" aria-label="About Storyboard Assistant">
        <header className="ex-head">
          <h3>About Storyboard Assistant</h3>
          <button className="ed-icon" onClick={onClose} title="Close (Esc)"><X size={16} /></button>
        </header>
        <div className="about-body">
          <p>
            Storyboard Assistant aims to make a storyboard artist more productive and save time. It keeps the work in one
            place instead of switching between apps: frames and layers, reference pictures and 3D sets to find shots in,
            the timeline and the exports. Pictures and models made elsewhere (in an AI chat, Blender, a photo) come in
            as project assets.
          </p>
          {onUpdates && <p className="about-version">
            {version && <span>Version {version}</span>}
            <button onClick={onUpdates}><RefreshCw size={13} /> Check for updates…</button>
          </p>}
          <p className="about-tally">
            <span className="about-badge ready">{count('ready')} ready</span>
            <span className="about-badge partly">{count('partly')} partly there</span>
            <span className="about-badge planned">{count('planned')} not started</span>
          </p>
          <ul className="about-aims">
            {AIMS.map((a) => (
              <li key={a.aim}>
                <div className="about-aim"><b>{a.aim}</b><span className={`about-badge ${a.status}`}>{STATUS[a.status]}</span></div>
                <p>{a.note}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
