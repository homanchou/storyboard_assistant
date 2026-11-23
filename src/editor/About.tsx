/**
 * About Storyboard Assistant: what it is for, and how far along each aim is. The list is kept by hand: update an
 * aim's status and note when a feature lands.
 */
import { useEffect } from 'react'
import { X } from 'lucide-react'

type Status = 'ready' | 'partly' | 'planned'
const STATUS: Record<Status, string> = { ready: 'Ready', partly: 'Partly there', planned: 'Not started' }

const AIMS: { aim: string; status: Status; note: string }[] = [
  { aim: 'Less task switching: Photoshop and Bridge in one app', status: 'partly',
    note: 'Frames, assets, layers, brush, eraser, lasso, move / scale / rotate, undo and a timeline in one window. Not yet: opening PSDs, text, shapes, fill, layer masks, blend modes, or browsing folders outside the project.' },
  { aim: 'Change the camera angle to find shots for backgrounds', status: 'ready',
    note: 'Image > Simulate camera move: pan, tilt, dolly, truck, pedestal, arc, crane, zoom and dutch on a photo or painting, with a grey box of the room (outdoors: open ground) to steer by; the AI fills what the new view shows. Big moves are still rough: for a true 3D view, make a 3D model instead.' },
  { aim: 'Make backgrounds look hand drawn', status: 'ready',
    note: 'Board style: Trace (instant flat greys and perspective lines, as layers) or AI redraw from examples of the artist\'s own panels.' },
  { aim: 'Draw inbetweens', status: 'planned',
    note: 'Only early experiments outside the editor so far.' },
  { aim: 'Fill characters under the artist\'s lines, so they are not just wireframes over the background', status: 'planned',
    note: 'Not started.' },
  { aim: 'Import small 3D interiors or models to find shots', status: 'partly',
    note: 'GLB models can be added to Project assets, or made from a picture (Image > Make 3D model: shape only, grey clay). A click turns one in true 3D with a lens slider, and the view goes into the open frame as a layer to draw over. Interiors: a set plan (the house button in Project assets, or Image > Predict set plan from a picture) is drawn from above in feet or metres: rooms of any shape, courtyards, doorways and windows; walls as a grid, brick, shoji or a grey texture from the picture. From an interior picture, the room is measured from its depth (alcoves and rooms beyond found the same way, windows by the AI), the picture is shone back onto the set\'s walls from where it was taken (a strength slider), and the 3D view starts at that camera\'s spot and lens. Generate 3D set builds it to fly through with the Maya mouse or WASD. Not yet: OBJ or FBX files, colours on the AI\'s models, tracing a plan picture, props in a set, or exporting a set to Blender.' },
  { aim: 'Move the camera slightly in a still background', status: 'ready',
    note: 'The camera tool reads the picture\'s depth, lens and horizon, so small moves show real parallax.' },
  { aim: 'Move the camera on a frame with several layers', status: 'partly',
    note: 'Works on one layer or asset at a time. Not yet: the frame\'s layers moving together, each at its own depth.' },
  { aim: 'Grab an object or character onto its own layer and repair the background behind it', status: 'partly',
    note: 'The pieces exist separately: lasso cut and paste, the object finder, and AI repainting inside a selection. Not yet: one step that finds the object, lifts it to a layer and fills the gap.' },
  { aim: 'Export a storyboard, a contact sheet, an animatic, or folders of JPGs, PNGs or PSDs', status: 'ready',
    note: 'From the timeline: storyboard pages (PDF, 3 or 6 panels per page with dialogue and action), a contact sheet (PDF), an animatic movie (MP4), and folders of PNG, JPG or PSD (layers kept). Not yet: page sizes other than US Letter, or text you can select in the PDF.' },
  { aim: 'Add dialogue or screen directions to each frame', status: 'ready',
    note: 'Shot notes under the canvas: dialogue and action / screen direction for the open frame, saved as you type, copied with the frame, and printed on the storyboard pages.' },
  { aim: 'Use reference images (characters, settings) in AI prompts: lasso fixes, inbetweens', status: 'partly',
    note: 'An asset can be the starting picture for new AI assets (edits, turnarounds, the room next door). Not yet: picking character or setting references for a fix under the lasso or an inbetween.' },
  { aim: 'Draw in a hand-drawn style', status: 'partly',
    note: 'A pressure-sensitive brush with tips: round hard and soft, grainy pencil, charcoal, flat marker and tapering ink, with spacing, size and angle jitter, the angle following the stroke, and pressure on size and opacity. Photoshop brushes (.abr, sampled tips with their spacing and jitter) can be imported and are kept for every project. Dodge and burn lighten or darken shadows, midtones or highlights with the same tips. Board style for backgrounds. Not yet: Photoshop\'s texture, dual brush and other brush dynamics, a taper at the end of a stroke, line smoothing, or tidying rough lines into the artist\'s line.' },
]

export default function About({ onClose }: { onClose: () => void }) {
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
            place instead of switching between apps, and it does the slow, repetitive parts of boarding with AI that
            runs on this computer: finding shots in reference pictures, making backgrounds look hand drawn, and
            preparing frames so the artist can concentrate on drawing.
          </p>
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
          <p className="ed-hint">All AI runs locally (on the GPU of this computer): no accounts, and the artwork stays here.</p>
        </div>
      </div>
    </div>
  )
}
