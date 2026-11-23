// Imported brush tips (from Photoshop .abr files), kept with the app rather than in a project, like
// Photoshop's brush presets: a brush set is the artist's tool, used in every project, and painted strokes are
// plain pixels, so a project never depends on a brush.
//
//   <app data>/brushes/brushes.json   the list: id, name, set (the .abr file), spacing and dynamics, size
//   <app data>/brushes/<id>.png       the tip: white, the shape in the alpha
//   <app data>/brushes/.trash/        deleted tips are moved here, not erased
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const newId = () => crypto.randomBytes(5).toString('hex')
const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : d)

export class BrushStore {
  constructor({ appData }) {
    this.dir = path.join(appData, 'brushes')
    this.index = path.join(this.dir, 'brushes.json')
  }

  read() {
    try { return JSON.parse(fs.readFileSync(this.index, 'utf8')) } catch { return [] }
  }

  write(list) {
    fs.mkdirSync(this.dir, { recursive: true })
    const tmp = `${this.index}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2))
    fs.renameSync(tmp, this.index)
  }

  list() {
    return this.read().map((b) => ({ ...b, url: `/api/ed/brushes/file?id=${b.id}` }))
  }

  /** Adds tips: [{ name, set, png (data URL), spacing, sizeJitter, angleJitter, angle, size }]. */
  add(items) {
    if (!Array.isArray(items) || !items.length) throw new Error('No brushes to add')
    fs.mkdirSync(this.dir, { recursive: true })
    const list = this.read()
    for (const it of items) {
      const m = /^data:image\/png;base64,(.*)$/s.exec(it.png || '')
      if (!m) throw new Error('A brush tip must be a PNG data URL')
      const id = newId()
      fs.writeFileSync(path.join(this.dir, `${id}.png`), Buffer.from(m[1], 'base64'))
      list.push({
        id,
        name: String(it.name || 'Brush').slice(0, 80),
        set: String(it.set || 'Imported').slice(0, 80),
        spacing: num(it.spacing, 0.01, 10, 0.25),
        sizeJitter: num(it.sizeJitter, 0, 1, 0),
        angleJitter: num(it.angleJitter, 0, 1, 0),
        angle: num(it.angle, -360, 360, 0),
        size: num(it.size, 1, 5000, 30),
        added: Date.now(),
      })
    }
    this.write(list)
    return this.list()
  }

  remove(ids) {
    const drop = new Set(Array.isArray(ids) ? ids : [ids])
    const list = this.read()
    const trash = path.join(this.dir, '.trash')
    for (const b of list) {
      if (!drop.has(b.id)) continue
      fs.mkdirSync(trash, { recursive: true })
      try { fs.renameSync(path.join(this.dir, `${b.id}.png`), path.join(trash, `${b.id}.png`)) } catch { /* already gone */ }
    }
    this.write(list.filter((b) => !drop.has(b.id)))
    return this.list()
  }

  file(id) {
    if (!/^[a-f0-9]{10}$/.test(id || '')) throw new Error('No such brush')
    return path.join(this.dir, `${id}.png`)
  }
}
