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
    note: 'Frames, assets, layers, brush, eraser, lasso, move / scale / rotate, undo and a timeline in one window. Image > Filters: Gaussian blur, sharpen (unsharp mask), hue / saturation / lightness, desaturate, brightness / contrast and find edges (dark lines on white, or lines only), previewed live and applied to the layer or inside the selection, or copied. Not yet: opening PSDs, text, shapes, fill, layer masks, blend modes, or browsing folders outside the project.' },
  { aim: 'Change the camera angle to find shots for backgrounds', status: 'ready',
    note: 'Image > Simulate camera move: pan, tilt, dolly, truck, pedestal, arc, crane, zoom and dutch on a photo or painting, with a grey box of the room (outdoors: open ground) to steer by. Attempt to fill gap paints only what the picture never showed; Re-render view draws the whole view again in the picture\'s own look, the walls of the grey box included. Big moves are still rough: for a true 3D view, make a 3D model instead.' },
  { aim: 'Make backgrounds look hand drawn', status: 'ready',
    note: 'Board style: Trace (instant flat greys and perspective lines, as layers) or AI redraw from examples of the artist\'s own panels.' },
  { aim: 'Draw inbetweens', status: 'planned',
    note: 'Only early experiments outside the editor so far.' },
  { aim: 'Fill characters under the artist\'s lines, so they are not just wireframes over the background', status: 'planned',
    note: 'Not started.' },
  { aim: 'Import small 3D interiors or models to find shots', status: 'partly',
    note: 'Project assets open in the asset manager, over the storyboard (the open frame and layer stay as they were). GLB models can be imported, or made from a picture asset (Make 3D model: a rough smoothed shape coloured from the picture, its sides and back a guess; Clay shows the shape alone), and turned in true 3D. Floor plans (the Floor plan button, or Predict floor plan on a picture asset) are drawn from above in feet or metres: rooms of any shape, courtyards, doorways, windows, box props and posed stand-ins; walls as a grid, brick, shoji or a texture from the picture. The 3D view (top right) flies through it with the Maya mouse or WASD; a cutaway hides walls near the camera. From an interior picture, the room is measured from its depth, the picture is shone back onto the walls, and the 3D view starts at its camera and lens. Copy shot, then Ctrl+V on Layers, Project frames or Project assets; a shot keeps its camera, so Simulate camera move on it picks the 3D view up again. Change with AI (experimental): a plan takes words ("add a kitchen to the south through a doorway", "brick walls", "a table with four chairs"), undone with Ctrl+Z; a 3D model is photographed as turned, the picture changed by the words and a new model made from it (its back is a guess). Not yet: OBJ or FBX files, painted sides and backs on the AI\'s models, tracing a plan picture, or exporting a set to Blender.' },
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
          <p className="ed-hint">The AI runs on the GPU of this computer, so the artwork stays here. One exception, for ideas only:
            once a Cloudflare token is set up, New asset with AI makes two of its four options on Cloudflare (the prompt,
            and the picture being extended, are sent there).</p>
        </div>
      </div>
    </div>
  )
}
