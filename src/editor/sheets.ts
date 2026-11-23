/**
 * Printable storyboard sheets, made in the browser:
 *  - board pages: 3 panels across a landscape page (one or two rows), each with its shot number, name, duration, dialogue and action;
 *  - a contact sheet: a grid of small shots with their numbers and names.
 * Pages are drawn on canvases (US Letter, landscape, 150 dpi) and packed into a PDF, one JPEG per page.
 */
import { ctx2d, newCanvas } from './doc'

export const PAGE_W = 1650, PAGE_H = 1275 // 11 × 8.5 in at 150 dpi
const PT_W = 792, PT_H = 612 // the same page in PDF points
const MARGIN = 75
const FONT = 'Helvetica, Arial, sans-serif'
const INK = '#1d1f23', DIM = '#6b7079', LINE = '#c9ccd2'

export type Shot = { n: number; name: string; seconds: number; image: HTMLCanvasElement; dialogue?: string; action?: string }
export type SheetInfo = { title: string; date: string }

/** Lines of `text` that fit `width` (it keeps the writer's line breaks; a too-long word is split). */
function wrap(x: CanvasRenderingContext2D, text: string, width: number) {
  const out: string[] = []
  for (const para of text.replace(/\r/g, '').split('\n')) {
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      let w = word
      while (x.measureText(w).width > width) { // a word wider than the column: break it
        let k = w.length - 1
        while (k > 1 && x.measureText(w.slice(0, k)).width > width) k--
        if (line) { out.push(line); line = '' }
        out.push(w.slice(0, k))
        w = w.slice(k)
      }
      const next = line ? `${line} ${w}` : w
      if (x.measureText(next).width > width && line) { out.push(line); line = w } else line = next
    }
    out.push(line)
  }
  while (out.length && !out[out.length - 1]) out.pop()
  return out
}

/** Text in a box from `y`, at most `maxY`; cut with an ellipsis if it does not fit. Returns where it ended. */
function block(x: CanvasRenderingContext2D, text: string, left: number, y: number, width: number, maxY: number, size: number) {
  x.font = `${size}px ${FONT}`
  const lh = Math.round(size * 1.3)
  const lines = wrap(x, text, width)
  for (let i = 0; i < lines.length; i++) {
    if (y + lh > maxY) break
    let s = lines[i]
    if (i < lines.length - 1 && y + 2 * lh > maxY) { // the last line that fits, with more to come
      while (s && x.measureText(`${s}…`).width > width) s = s.slice(0, -1)
      s += '…'
    }
    x.fillText(s, left, y)
    y += lh
  }
  return y
}

function fit(x: CanvasRenderingContext2D, img: HTMLCanvasElement, left: number, top: number, w: number, h: number) {
  x.fillStyle = '#ffffff'
  x.fillRect(left, top, w, h)
  const k = Math.min(w / img.width, h / img.height)
  const dw = img.width * k, dh = img.height * k
  x.imageSmoothingQuality = 'high'
  x.drawImage(img, left + (w - dw) / 2, top + (h - dh) / 2, dw, dh)
  x.strokeStyle = INK
  x.lineWidth = 2
  x.strokeRect(left + 1, top + 1, w - 2, h - 2)
}

const secs = (s: number) => `${Number(s.toFixed(2))}s`

function page(info: SheetInfo, n: number, of: number, what: string) {
  const c = newCanvas(PAGE_W, PAGE_H)
  const x = ctx2d(c)
  x.fillStyle = '#ffffff'
  x.fillRect(0, 0, PAGE_W, PAGE_H)
  x.textBaseline = 'top'
  x.fillStyle = INK
  x.font = `bold 30px ${FONT}`
  x.fillText(info.title, MARGIN, MARGIN - 20, PAGE_W * 0.6)
  x.font = `20px ${FONT}`
  x.fillStyle = DIM
  const right = `${what} · ${info.date} · page ${n} of ${of}`
  x.fillText(right, PAGE_W - MARGIN - x.measureText(right).width, MARGIN - 12)
  x.strokeStyle = LINE
  x.lineWidth = 2
  x.beginPath(); x.moveTo(MARGIN, MARGIN + 26); x.lineTo(PAGE_W - MARGIN, MARGIN + 26); x.stroke()
  return { c, x, top: MARGIN + 50 }
}

/** Board pages: `cols` panels across and `rows` down each page, the text under each picture. */
export function boardPages(shots: Shot[], info: SheetInfo, rows = 2, cols = 3) {
  const gap = 40, rowGap = 30
  const per = rows * cols
  const colW = (PAGE_W - 2 * MARGIN - (cols - 1) * gap) / cols
  const aspect = shots[0] ? shots[0].image.width / shots[0].image.height : 16 / 9
  const top0 = MARGIN + 50, end = PAGE_H - MARGIN + 20
  const rowH = (end - top0 - (rows - 1) * rowGap) / rows
  const imgH = Math.min(colW / aspect, rowH * (rows > 1 ? 0.62 : 0.5))
  const pages: HTMLCanvasElement[] = []
  const count = Math.max(1, Math.ceil(shots.length / per))
  for (let p = 0; p < count; p++) {
    const { c, x } = page(info, p + 1, count, 'Storyboard')
    shots.slice(p * per, p * per + per).forEach((s, i) => {
      const left = MARGIN + (i % cols) * (colW + gap)
      const top = top0 + Math.floor(i / cols) * (rowH + rowGap)
      const bottom = top + rowH
      // header: shot number, name, duration
      x.fillStyle = INK
      x.font = `bold 24px ${FONT}`
      const num = `${s.n}`
      x.fillText(num, left, top)
      const nw = x.measureText(num).width
      x.font = `20px ${FONT}`
      x.fillStyle = DIM
      const dur = secs(s.seconds)
      const dw = x.measureText(dur).width
      let name = s.name
      while (name && x.measureText(name).width > colW - nw - dw - 36) name = name.slice(0, -1)
      x.fillText(name === s.name ? name : `${name}…`, left + nw + 14, top + 3)
      x.fillText(dur, left + colW - dw, top + 3)
      fit(x, s.image, left, top + 34, colW, imgH)
      // dialogue, then action
      let y = top + 34 + imgH + 18
      for (const [label, text] of [['DIALOGUE', s.dialogue], ['ACTION', s.action]] as const) {
        x.fillStyle = DIM
        x.font = `bold 15px ${FONT}`
        x.fillText(label, left, y)
        y += 20
        x.fillStyle = text ? INK : LINE
        y = block(x, text || '—', left, y, colW, label === 'DIALOGUE' && s.action ? y + (bottom - y) * 0.55 : bottom, rows > 1 ? 18 : 20) + 10
      }
    })
    pages.push(c)
  }
  return pages
}

/** A contact sheet: as many small shots per page as fit, numbered, with names and durations. */
export function contactSheet(shots: Shot[], info: SheetInfo) {
  const gapX = 24, gapY = 22, cap = 52
  const aspect = shots[0] ? shots[0].image.width / shots[0].image.height : 16 / 9
  const cols = aspect < 1 ? 7 : aspect < 1.4 ? 6 : 5
  const cellW = (PAGE_W - 2 * MARGIN - (cols - 1) * gapX) / cols
  const imgH = cellW / aspect
  const top0 = MARGIN + 50
  const rows = Math.max(1, Math.floor((PAGE_H - MARGIN + 20 - top0 + gapY) / (imgH + cap + gapY)))
  const per = cols * rows
  const count = Math.max(1, Math.ceil(shots.length / per))
  const pages: HTMLCanvasElement[] = []
  for (let p = 0; p < count; p++) {
    const { c, x, top } = page(info, p + 1, count, `Contact sheet · ${shots.length} shots`)
    shots.slice(p * per, p * per + per).forEach((s, i) => {
      const left = MARGIN + (i % cols) * (cellW + gapX)
      const y = top + Math.floor(i / cols) * (imgH + cap + gapY)
      fit(x, s.image, left, y, cellW, imgH)
      x.fillStyle = INK
      x.font = `bold 18px ${FONT}`
      const num = `${s.n}`
      x.fillText(num, left, y + imgH + 8)
      const nw = x.measureText(num).width
      x.font = `16px ${FONT}`
      x.fillStyle = DIM
      const dur = secs(s.seconds)
      const dw = x.measureText(dur).width
      x.fillText(dur, left + cellW - dw, y + imgH + 10)
      let name = s.name
      while (name && x.measureText(name).width > cellW - nw - dw - 24) name = name.slice(0, -1)
      x.fillText(name === s.name ? name : `${name}…`, left + nw + 10, y + imgH + 10)
      if (s.dialogue) {
        x.fillStyle = INK
        x.font = `italic 14px ${FONT}`
        let d = s.dialogue.replace(/\s+/g, ' ')
        while (d && x.measureText(`“${d}…”`).width > cellW) d = d.slice(0, -1)
        x.fillText(d === s.dialogue.replace(/\s+/g, ' ') ? `“${d}”` : `“${d}…”`, left, y + imgH + 31)
      }
    })
    pages.push(c)
  }
  return pages
}

const jpeg = (c: HTMLCanvasElement) => new Promise<Uint8Array>((resolve, reject) =>
  c.toBlob((b) => (b ? b.arrayBuffer().then((a) => resolve(new Uint8Array(a)), reject) : reject(new Error('Could not encode a page'))), 'image/jpeg', 0.9))

/** A PDF with one full-page JPEG per canvas (PDF 1.4, written by hand: it only needs pages, images and offsets). */
export async function toPdf(pages: HTMLCanvasElement[], title: string) {
  const enc = new TextEncoder()
  const parts: Uint8Array[] = []
  const offsets: number[] = []
  let size = 0
  const put = (b: Uint8Array | string) => { const u = typeof b === 'string' ? enc.encode(b) : b; parts.push(u); size += u.length }
  const obj = (n: number, body: () => void) => { offsets[n] = size; put(`${n} 0 obj\n`); body(); put('\nendobj\n') }
  const n = pages.length
  // objects: 1 catalog, 2 page tree, 3 info, then per page: page, contents, image
  const pageObj = (i: number) => 4 + i * 3
  put('%PDF-1.4\n')
  obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'))
  obj(2, () => put(`<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ')}] >>`))
  const pdfText = (s: string) => `(${s.replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1')})`
  obj(3, () => put(`<< /Title ${pdfText(title)} /Producer (Storyboard Assistant) >>`))
  for (let i = 0; i < n; i++) {
    const img = await jpeg(pages[i])
    const p = pageObj(i)
    const draw = `q ${PT_W} 0 0 ${PT_H} 0 0 cm /Im0 Do Q`
    obj(p, () => put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PT_W} ${PT_H}] /Resources << /XObject << /Im0 ${p + 2} 0 R >> >> /Contents ${p + 1} 0 R >>`))
    obj(p + 1, () => put(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`))
    obj(p + 2, () => {
      put(`<< /Type /XObject /Subtype /Image /Width ${pages[i].width} /Height ${pages[i].height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`)
      put(img)
      put('\nendstream')
    })
  }
  const count = 4 + n * 3
  const xref = size
  put(`xref\n0 ${count}\n0000000000 65535 f \n`)
  for (let i = 1; i < count; i++) put(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`)
  put(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  return new Blob(parts as BlobPart[], { type: 'application/pdf' })
}
