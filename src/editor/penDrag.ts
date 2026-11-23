/**
 * Drag and drop with a pen (or a finger). The editor's drags (layers to reorder, frames to the timeline, assets onto
 * layers, frames and the canvas) use the browser's HTML drag and drop, which a mouse starts but Chrome on Windows does
 * not reliably start from a Wacom pen. For a pen or touch press on a draggable element this follows the pointer itself
 * and sends the same drag events (dragstart, dragenter, dragover, dragleave, drop, dragend) with a DataTransfer of its
 * own, so every drop target works unchanged. A mouse is left to the browser.
 */
const THRESHOLD = 6 // px of movement before a press becomes a drag (a tap stays a click)

export function installPenDrag(): () => void {
  let s: {
    id: number; src: HTMLElement; x0: number; y0: number; started: boolean
    dt: DataTransfer; over: Element | null; accepted: boolean; ghost: HTMLElement | null
  } | null = null

  const fire = (type: string, target: Element, ev: PointerEvent, dt: DataTransfer) => {
    const e = new DragEvent(type, { bubbles: true, cancelable: type !== 'dragleave' && type !== 'dragend', composed: true,
      clientX: ev.clientX, clientY: ev.clientY, screenX: ev.screenX, screenY: ev.screenY, shiftKey: ev.shiftKey,
      ctrlKey: ev.ctrlKey, altKey: ev.altKey, metaKey: ev.metaKey, dataTransfer: dt })
    return target.dispatchEvent(e) // false: a handler called preventDefault (for dragover: "drop here")
  }
  const under = (ev: PointerEvent) => document.elementFromPoint(ev.clientX, ev.clientY)

  const ghostOf = (src: HTMLElement) => {
    const r = src.getBoundingClientRect()
    const g = src.cloneNode(true) as HTMLElement
    const k = Math.min(1, 160 / Math.max(1, r.width))
    g.style.cssText += `;position:fixed;left:0;top:0;width:${r.width}px;height:${r.height}px;margin:0;pointer-events:none;` +
      `z-index:100000;opacity:.75;transform-origin:0 0;box-shadow:0 4px 14px rgba(0,0,0,.45)`
    g.dataset.k = String(k)
    // canvases do not clone their pixels
    const from = src.querySelectorAll('canvas'), to = g.querySelectorAll('canvas')
    to.forEach((c, i) => { try { c.getContext('2d')?.drawImage(from[i], 0, 0) } catch { /* (a WebGL canvas: left blank) */ } })
    document.body.appendChild(g)
    return g
  }
  const place = (g: HTMLElement, ev: PointerEvent) => {
    g.style.transform = `translate(${ev.clientX + 8}px, ${ev.clientY + 8}px) scale(${g.dataset.k})`
  }

  const down = (ev: PointerEvent) => {
    if (ev.pointerType === 'mouse' || ev.button !== 0 || s) return
    const t = ev.target as HTMLElement | null
    if (!t || t.closest('input, textarea, select, [contenteditable="true"]')) return
    const src = t.closest<HTMLElement>('[draggable="true"]')
    if (!src) return
    ev.preventDefault() // (no native drag, no text selection; the click still comes)
    s = { id: ev.pointerId, src, x0: ev.clientX, y0: ev.clientY, started: false, dt: new DataTransfer(), over: null, accepted: false, ghost: null }
  }
  const move = (ev: PointerEvent) => {
    if (!s || ev.pointerId !== s.id) return
    if (!s.started) {
      if (Math.hypot(ev.clientX - s.x0, ev.clientY - s.y0) < THRESHOLD) return
      if (!ev.buttons) { s = null; return } // (the release was missed: it was only a hover)
      s.started = true
      if (!fire('dragstart', s.src, ev, s.dt)) { s = null; return } // the element refused to be dragged
      s.ghost = ghostOf(s.src)
    }
    ev.preventDefault()
    if (s.ghost) place(s.ghost, ev)
    if (!ev.buttons) return finish(ev, false) // (the pen left without a release: no drop)
    const el = under(ev)
    if (el !== s.over) {
      if (s.over) fire('dragleave', s.over, ev, s.dt)
      if (el) fire('dragenter', el, ev, s.dt)
      s.over = el
    }
    s.accepted = !!el && !fire('dragover', el, ev, s.dt)
  }
  const finish = (ev: PointerEvent, drop: boolean) => {
    const st = s
    s = null
    if (!st || !st.started) return
    st.ghost?.remove()
    const el = under(ev) ?? st.over
    if (drop && el && st.accepted) fire('drop', el, ev, st.dt)
    else if (st.over) fire('dragleave', st.over, ev, st.dt)
    fire('dragend', st.src, ev, st.dt)
    // the click that follows a drag is not a click
    const eat = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault() }
    window.addEventListener('click', eat, { capture: true, once: true })
    window.setTimeout(() => window.removeEventListener('click', eat, true), 0)
  }
  const up = (ev: PointerEvent) => { if (s && ev.pointerId === s.id) finish(ev, true) }
  const cancel = (ev: PointerEvent) => { if (s && ev.pointerId === s.id) finish(ev, false) }
  const native = (e: DragEvent) => { if (s && e.isTrusted) e.preventDefault() } // (the browser's own drag, should it start too)

  window.addEventListener('pointerdown', down, true)
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('pointercancel', cancel, true)
  window.addEventListener('dragstart', native, true)
  return () => {
    window.removeEventListener('pointerdown', down, true)
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('pointercancel', cancel, true)
    window.removeEventListener('dragstart', native, true)
    s?.ghost?.remove()
    s = null
  }
}
