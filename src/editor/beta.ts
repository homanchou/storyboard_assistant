/**
 * Beta: experiments switched on or off in Project settings, for this browser (kept in its storage, not the project).
 *   standInPlanes: drawings inside a character or a prop stand upright with its stand-in when the camera moves, not
 *     square to the old view (they don't lean back when the camera looks down).
 *   altCamera: in Storyboarding, Alt-drag in the frame moves its camera (orbit; Alt+Shift: pan; Alt+Ctrl: dolly) and the
 *     frame is drawn again as it goes; Alt-click still picks a colour.
 */
export type Beta = 'standInPlanes' | 'altCamera'
const KEY = 'storyboard.beta.'
const DEFAULT: Record<Beta, boolean> = { standInPlanes: false, altCamera: false } // (altCamera off: Alt combos were set off by accident)
export const BETA: { key: Beta; label: string; hint: string }[] = [
  { key: 'altCamera', label: 'Alt-drag moves the camera while drawing',
    hint: 'Storyboarding: Alt-drag orbits the frame\'s camera, Alt+Shift-drag pans, Alt+Ctrl-drag dollies; Alt-click still picks a colour' },
  { key: 'standInPlanes', label: 'Drawings stand with their stand-in',
    hint: 'Drawings inside a character or prop stay upright with it when the camera moves (they don\'t lean back when it looks down)' },
]
export function betaOn(k: Beta) {
  try { const v = localStorage.getItem(KEY + k); return v === null ? DEFAULT[k] : v === '1' } catch { return DEFAULT[k] }
}
export function setBeta(k: Beta, on: boolean) {
  try { localStorage.setItem(KEY + k, on ? '1' : '0') } catch { /* private mode: for now only */ }
}
