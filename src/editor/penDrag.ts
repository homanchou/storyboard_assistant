/**
 * Drag and drop inside the editor, the same with a mouse, a pen or a finger. The editor's drags (layers to reorder,
 * frames to the timeline, assets onto layers, frames and the canvas) are written for HTML drag and drop, which Chrome on
 * Windows does not reliably start from a Wacom pen, and whose cursor a page cannot change. So a press on a draggable
 * element is followed here instead: it sends the same drag events (dragstart, dragenter, dragover, dragleave, drop,
 * dragend) with a DataTransfer of its own, so every drop target works unchanged, and the browser's own drag is stopped.
 * The item's picture stays under the pointer where it was picked up, and a drawn cursor follows it: an open hand, a
 * no-entry sign over places that take no drop, a closed fist over places that do (let go there). Esc cancels.
 * Files dragged in from the desktop are the browser's, as before; items cannot be dragged out of the app.
 */
const THRESHOLD = 6 // px of movement before a press becomes a drag (a tap stays a click)

export function installPenDrag(): () => void {
  let s: {
    id: number; src: HTMLElement; x0: number; y0: number; started: boolean
    dt: DataTransfer; over: Element | null; accepted: boolean; ghost: HTMLElement | null; cursor: HTMLElement | null
    ox: number; oy: number // where in the item it was picked up
    last: PointerEvent
  } | null = null
  let hide: HTMLStyleElement | null = null // the system cursor, hidden while the drawn one shows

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
    g.style.cssText += `;position:fixed;left:0;top:0;width:${r.width}px;height:${r.height}px;margin:0;pointer-events:none;` +
      'z-index:100000;opacity:.6;box-sizing:border-box' 
    // canvases do not clone their pixels
    const from = src.querySelectorAll('canvas'), to = g.querySelectorAll('canvas')
    to.forEach((c, i) => { try { c.getContext('2d')?.drawImage(from[i], 0, 0) } catch { /* (a WebGL canvas: left blank) */ } })
    document.body.appendChild(g)
    return g
  }
  const place = (ev: PointerEvent) => {
    if (!s) return
    if (s.ghost) s.ghost.style.transform = `translate(${ev.clientX - s.ox}px, ${ev.clientY - s.oy}px)`
    if (s.cursor) s.cursor.style.transform = `translate(${ev.clientX}px, ${ev.clientY}px)`
  }
  // the cursor: hand (picked up), no-entry (no drop here), fist (let go to drop here); its hot spot is the pen's point
  const ICONS = {
    hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11.5v-8a1.5 1.5 0 0 1 3 0v8M14 11.5V5a1.5 1.5 0 0 1 3 0v7M17 12V8a1.5 1.5 0 0 1 3 0v6.5' +
      'a7 7 0 0 1-7 7h-1.5a6 6 0 0 1-4.6-2.2L3.6 14.6a1.6 1.6 0 0 1 2.4-2L8 15" fill="#fff" stroke="#000" stroke-width="1.4" stroke-linejoin="round"/>',
    no: '<circle cx="12" cy="12" r="8" fill="#fff" stroke="#000" stroke-width="1.4"/><circle cx="12" cy="12" r="6" fill="none" ' +
      'stroke="#c62828" stroke-width="2.4"/><path d="M7.8 16.2l8.4-8.4" stroke="#c62828" stroke-width="2.4"/>',
    fist: '<path d="M6.5 10.5V9a1.6 1.6 0 0 1 3.2 0v-.6a1.6 1.6 0 0 1 3.2 0v.2a1.6 1.6 0 0 1 3.2 0v.6a1.6 1.6 0 0 1 3.2 0V15' +
      'a6.5 6.5 0 0 1-6.5 6.5h-1.2a5.5 5.5 0 0 1-4.4-2.2l-1.9-2.6a1.6 1.6 0 0 1 2.4-2.1l.8.9z" fill="#fff" stroke="#000" ' +
      'stroke-width="1.4" stroke-linejoin="round"/><path d="M9.7 9v2.5M12.9 8.6v2.9M16.1 9.2v2.6" stroke="#000" stroke-width="1.2" ' +
      'stroke-linecap="round"/>',
  }
  const HOT: Record<keyof typeof ICONS, [number, number]> = { hand: [-12, -6], no: [-12, -12], fist: [-12, -10] }
  const cursorEl = () => {
    const c = document.createElement('div')
    c.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:100001'
    document.body.appendChild(c)
    return c
  }
  const show = (kind: keyof typeof ICONS) => {
    const c = s?.cursor
    if (!c || c.dataset.kind === kind) return
    c.dataset.kind = kind
    const [hx, hy] = HOT[kind]
    c.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" style="position:absolute;left:${hx}px;top:${hy}px;` +
      `filter:drop-shadow(0 1px 1px rgba(0,0,0,.4))">${ICONS[kind]}</svg>`
  }

  const down = (ev: PointerEvent) => {
    if (ev.button !== 0 || s) return
    const t = ev.target as HTMLElement | null
    if (!t || t.closest('input, textarea, select, [contenteditable="true"]')) return
    const src = t.closest<HTMLElement>('[draggable="true"]')
    if (!src) return
    if (ev.pointerType !== 'mouse') ev.preventDefault() // (a pen: no gesture, no selection; the click still comes)
    const r = src.getBoundingClientRect()
    s = { id: ev.pointerId, src, x0: ev.clientX, y0: ev.clientY, started: false, dt: new DataTransfer(), over: null, accepted: false,
      ghost: null, cursor: null, ox: ev.clientX - r.left, oy: ev.clientY - r.top, last: ev }
  }
  const move = (ev: PointerEvent) => {
    if (!s || ev.pointerId !== s.id) return
    s.last = ev
    if (!s.started) {
      if (Math.hypot(ev.clientX - s.x0, ev.clientY - s.y0) < THRESHOLD) return
      if (!ev.buttons) { s = null; return } // (the release was missed: it was only a hover)
      s.started = true
      if (!fire('dragstart', s.src, ev, s.dt)) { s = null; return } // the element refused to be dragged
      s.ghost = ghostOf(s.src)
      s.cursor = cursorEl()
      show('hand')
      try { s.src.setPointerCapture(s.id) } catch { /* (the window listeners follow it anyway) */ }
      hide = document.createElement('style')
      hide.textContent = '*, *::before, *::after { cursor: none !important; } ::selection { background: transparent; }'
      document.head.appendChild(hide)
    }
    ev.preventDefault()
    place(ev)
    if (!ev.buttons) return finish(ev, false) // (the pen left without a release: no drop)
    const el = under(ev)
    if (el !== s.over) {
      if (s.over) fire('dragleave', s.over, ev, s.dt)
      if (el) fire('dragenter', el, ev, s.dt)
      s.over = el
    }
    s.accepted = !!el && !fire('dragover', el, ev, s.dt)
    show(s.accepted ? 'fist' : el === s.src || s.src.contains(el) ? 'hand' : 'no')
  }
  const finish = (ev: PointerEvent, drop: boolean) => {
    const st = s
    s = null
    if (!st || !st.started) return
    st.ghost?.remove()
    st.cursor?.remove()
    hide?.remove()
    hide = null
    try { st.src.releasePointerCapture(st.id) } catch { /* already released */ }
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
  const native = (e: DragEvent) => { if (s && e.isTrusted) e.preventDefault() } // (the browser's own drag: ours instead)
  const select = (e: Event) => { if (s) e.preventDefault() } // (no text selection while pressing on an item)
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !s?.started) return
    e.preventDefault()
    e.stopImmediatePropagation()
    finish(s.last, false)
  }
  const blur = () => { if (s) finish(s.last, false) }

  window.addEventListener('pointerdown', down, true)
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('pointercancel', cancel, true)
  window.addEventListener('dragstart', native, true)
  window.addEventListener('selectstart', select, true)
  window.addEventListener('keydown', key, true)
  window.addEventListener('blur', blur)
  return () => {
    window.removeEventListener('pointerdown', down, true)
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('pointercancel', cancel, true)
    window.removeEventListener('dragstart', native, true)
    window.removeEventListener('selectstart', select, true)
    window.removeEventListener('keydown', key, true)
    window.removeEventListener('blur', blur)
    hide?.remove()
    s?.ghost?.remove()
    s?.cursor?.remove()
    s = null
  }
}
