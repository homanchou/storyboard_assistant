/**
 * A set piece as three.js geometry. Every piece is built at its own size, standing on y = 0 and centred on x and z
 * (its base centre is its origin), facing +z (a chair's back, a bed's headboard and a shelf's back are toward -z).
 * Floors, the ground and terrain get a 1 m world grid so the vanishing points read.
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { Opening, SetObj } from './setModel'

type Part = { g: THREE.BufferGeometry; color?: string; opacity?: number }

const D2R = Math.PI / 180
const prep = (g: THREE.BufferGeometry) => {
  const n = g.index ? g.toNonIndexed() : g
  if (!n.attributes.uv) n.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((n.attributes.position.count) * 2), 2))
  return n
}
/** A box by its centre. */
const boxC = (w: number, h: number, d: number, x: number, y: number, z: number) =>
  new THREE.BoxGeometry(Math.max(w, 0.001), Math.max(h, 0.001), Math.max(d, 0.001)).translate(x, y, z)

// --- a small seeded noise (rocks, clouds, terrain) -------------------------------------------------------------------
function rng(seed: number) {
  let s = (seed >>> 0) || 1
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000 }
}
function valueNoise2(seed: number) {
  const r = rng(seed), N = 64, t = Array.from({ length: N * N }, () => r())
  const at = (i: number, j: number) => t[((j % N) + N) % N * N + ((i % N) + N) % N]
  return (x: number, y: number) => {
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy)
    const a = at(i, j) + (at(i + 1, j) - at(i, j)) * sx, b = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * sx
    return a + (b - a) * sy
  }
}

// --- walls -----------------------------------------------------------------------------------------------------------
/** The solid parts of an arch's top: from the spring line `s` to `top`, between x0 and x1, under a half circle. */
function archTop(x0: number, x1: number, s: number, top: number, depth: number) {
  const r = (x1 - x0) / 2, cx = (x0 + x1) / 2
  s = Math.min(s, top - r - 0.02) // the crown stays under the top
  const sh = new THREE.Shape()
  sh.moveTo(x0, s)
  sh.lineTo(x0, top)
  sh.lineTo(x1, top)
  sh.lineTo(x1, s)
  sh.absarc(cx, s, r, 0, Math.PI, false)
  const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: false, curveSegments: 20 })
  return g.translate(0, 0, -depth / 2)
}

function wallParts(o: SetObj): Part[] {
  const [W, H, T] = o.size
  const half = W / 2
  const ops = (o.openings ?? [])
    .map((q) => ({ ...q, x0: Math.max(-half, q.at - q.w / 2), x1: Math.min(half, q.at + q.w / 2) }))
    .filter((q) => q.x1 - q.x0 > 0.02)
    .sort((a, b) => a.x0 - b.x0)
  const parts: Part[] = []
  let x = -half
  const solid = (a: number, b: number, y0: number, y1: number) => {
    if (b - a > 1e-3 && y1 - y0 > 1e-3) parts.push({ g: boxC(b - a, y1 - y0, T, (a + b) / 2, (y0 + y1) / 2, 0) })
  }
  for (const q of ops) {
    const a = Math.max(x, q.x0)
    solid(x, a, 0, H)
    const top = Math.min(H, q.sill + q.h)
    if (q.kind === 'arch') {
      const r = (q.x1 - q.x0) / 2, s = Math.max(q.sill, top - r)
      if (H - s > 1e-3) parts.push({ g: archTop(a, q.x1, s, H, T) })
    } else {
      solid(a, q.x1, top, H)
      if (q.kind === 'window') {
        solid(a, q.x1, 0, q.sill)
        parts.push(...windowFrame(q.x1 - a, top - q.sill, T * 0.6, (a + q.x1) / 2, q.sill))
      }
    }
    x = Math.max(x, q.x1)
  }
  solid(x, half, 0, H)
  return parts
}

function windowFrame(w: number, h: number, d: number, cx: number, y0: number): Part[] {
  const f = Math.min(0.06, w / 6, h / 6)
  const frame = [
    boxC(w, f, d, cx, y0 + f / 2, 0), boxC(w, f, d, cx, y0 + h - f / 2, 0),
    boxC(f, h, d, cx - w / 2 + f / 2, y0 + h / 2, 0), boxC(f, h, d, cx + w / 2 - f / 2, y0 + h / 2, 0),
    boxC(f * 0.6, h, d * 0.8, cx, y0 + h / 2, 0),
  ]
  return [{ g: mergeGeometries(frame.map(prep)), color: '#f2f2f2' },
    { g: boxC(w - 2 * f, h - 2 * f, 0.01, cx, y0 + h / 2, 0), color: '#a9c6d8', opacity: 0.35 }]
}

// --- every kind ------------------------------------------------------------------------------------------------------
export function pieceParts(o: SetObj): Part[] {
  const [w, h, d] = o.size
  switch (o.kind) {
    case 'box': return [{ g: boxC(w, h, d, 0, h / 2, 0) }]
    case 'cylinder': return [{ g: new THREE.CylinderGeometry(0.5, 0.5, 1, 32).scale(w, h, d).translate(0, h / 2, 0) }]
    case 'cone': return [{ g: new THREE.ConeGeometry(0.5, 1, 32).scale(w, h, d).translate(0, h / 2, 0) }]
    case 'sphere': return [{ g: new THREE.SphereGeometry(0.5, 32, 16).scale(w, h, d).translate(0, h / 2, 0) }]
    case 'dome': return [{ g: new THREE.SphereGeometry(0.5, 32, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(w, h * 2, d) }]
    case 'pyramid': return [{ g: new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4).scale(w, h, d).translate(0, h / 2, 0) }]
    case 'wedge': {
      const sh = new THREE.Shape([new THREE.Vector2(d / 2, 0), new THREE.Vector2(-d / 2, 0), new THREE.Vector2(-d / 2, h)])
      return [{ g: new THREE.ExtrudeGeometry(sh, { depth: w, bevelEnabled: false }).rotateY(-Math.PI / 2).translate(w / 2, 0, 0) }]
    }
    case 'roof': {
      const sh = new THREE.Shape([new THREE.Vector2(-w / 2, 0), new THREE.Vector2(w / 2, 0), new THREE.Vector2(0, h)])
      return [{ g: new THREE.ExtrudeGeometry(sh, { depth: d, bevelEnabled: false }).translate(0, 0, -d / 2) }]
    }
    case 'torus': {
      const tube = Math.max(0.005, h / 2), R = Math.max(tube, w / 2 - tube)
      return [{ g: new THREE.TorusGeometry(R, tube, 12, 48).rotateX(Math.PI / 2).scale(1, 1, d / Math.max(w, 1e-3)).translate(0, tube, 0) }]
    }
    case 'ground': return [{ g: new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2) }]
    case 'terrain': {
      const seg = 96, g = new THREE.PlaneGeometry(w, d, seg, seg).rotateX(-Math.PI / 2)
      const n = valueNoise2(o.seed ?? 1), p = g.attributes.position
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), z = p.getZ(i)
        const e = Math.min(1, Math.min(w / 2 - Math.abs(x), d / 2 - Math.abs(z)) / (Math.min(w, d) * 0.15)) // edges fall to 0
        const v = n(x / w * 4, z / d * 4) * 0.65 + n(x / w * 9 + 7, z / d * 9 + 3) * 0.35
        p.setY(i, h * Math.max(0, e) * v)
      }
      g.computeVertexNormals()
      return [{ g }]
    }
    case 'floor': return [{ g: boxC(w, h, d, 0, h / 2, 0) }]
    case 'wall': return wallParts(o)
    case 'stairs': {
      const n = o.steps ?? Math.max(3, Math.round(h / 0.18)), run = d / n, rise = h / n
      return [{ g: mergeGeometries(Array.from({ length: n }, (_, i) =>
        prep(boxC(w, rise * (i + 1), run, 0, rise * (i + 1) / 2, d / 2 - run * (i + 0.5))))) }]
    }
    case 'spiral_stairs': {
      const R = w / 2, n = o.steps ?? Math.max(6, Math.round(h / 0.2)), turns = o.turns ?? 1, rise = h / n
      const tread = Math.min(R, (2 * Math.PI * R * 0.7 * turns) / n + 0.05)
      const steps = Array.from({ length: n }, (_, i) =>
        prep(boxC(R, 0.06, tread, R / 2, rise * (i + 1) - 0.03, 0).rotateY((i / n) * turns * Math.PI * 2)))
      steps.push(prep(new THREE.CylinderGeometry(0.08, 0.08, h + 1, 16).translate(0, (h + 1) / 2, 0)))
      return [{ g: mergeGeometries(steps).scale(1, 1, d / Math.max(w, 1e-3)) }]
    }
    case 'arch': {
      const p = Math.min(w * 0.22, 0.7), ow = w - 2 * p, c = Math.max(0.2, h * 0.08)
      const s = Math.max(0, h - c - ow / 2)
      return [{ g: mergeGeometries([prep(boxC(p, h, d, -w / 2 + p / 2, h / 2, 0)), prep(boxC(p, h, d, w / 2 - p / 2, h / 2, 0)),
        prep(archTop(-ow / 2, ow / 2, s, h, d))]) }]
    }
    case 'column': {
      const b = Math.min(0.12 * h, 0.3)
      return [{ g: mergeGeometries([prep(boxC(w, b, d, 0, b / 2, 0)), prep(boxC(w, b, d, 0, h - b / 2, 0)),
        prep(new THREE.CylinderGeometry(0.38, 0.42, 1, 24).scale(w, h - 2 * b, d).translate(0, h / 2, 0))]) }]
    }
    case 'door': {
      const a = (o.open ?? 0) * D2R
      const swing = (g: THREE.BufferGeometry) => g.translate(w / 2, 0, 0).rotateY(a).translate(-w / 2, 0, 0)
      return [{ g: swing(boxC(w, h, d, 0, h / 2, 0)) },
        { g: swing(new THREE.SphereGeometry(0.035, 10, 8).translate(w / 2 - 0.08, 1.0, d / 2 + 0.03)), color: '#c9a640' }]
    }
    case 'window': return windowFrame(w, h, d, 0, 0)
    case 'table': {
      const t = Math.min(0.06, h * 0.1), l = Math.min(0.07, w * 0.08, d * 0.08), ix = w / 2 - l, iz = d / 2 - l
      const legs = [[-ix, -iz], [ix, -iz], [-ix, iz], [ix, iz]].map(([x, z]) => prep(boxC(l, h - t, l, x, (h - t) / 2, z)))
      return [{ g: mergeGeometries([prep(boxC(w, t, d, 0, h - t / 2, 0)), ...legs]) }]
    }
    case 'chair': {
      const s = h * 0.5, t = 0.05, l = 0.04, ix = w / 2 - l / 2, iz = d / 2 - l / 2
      const legs = [[-ix, -iz], [ix, -iz], [-ix, iz], [ix, iz]].map(([x, z]) => prep(boxC(l, s - t, l, x, (s - t) / 2, z)))
      return [{ g: mergeGeometries([prep(boxC(w, t, d, 0, s - t / 2, 0)), prep(boxC(w, h - s, 0.05, 0, s + (h - s) / 2, -d / 2 + 0.025)), ...legs]) }]
    }
    case 'bed': {
      const base = h * 0.55
      return [{ g: mergeGeometries([prep(boxC(w, base, d, 0, base / 2, 0)), prep(boxC(w, h + 0.45, 0.08, 0, (h + 0.45) / 2, -d / 2 + 0.04))]) },
        { g: boxC(w - 0.06, h - base, d - 0.12, 0, base + (h - base) / 2, 0.04), color: '#f3f0ea' },
        { g: boxC(w * 0.8, 0.12, 0.4, 0, h + 0.06, -d / 2 + 0.32), color: '#ffffff' }]
    }
    case 'sofa': {
      const seat = h * 0.5, a = Math.min(0.2, w * 0.12), back = Math.min(0.25, d * 0.3)
      return [{ g: mergeGeometries([prep(boxC(w, seat, d, 0, seat / 2, 0)), prep(boxC(w, h, back, 0, h / 2, -d / 2 + back / 2)),
        prep(boxC(a, h * 0.72, d, -w / 2 + a / 2, h * 0.36, 0)), prep(boxC(a, h * 0.72, d, w / 2 - a / 2, h * 0.36, 0))]) }]
    }
    case 'shelf': {
      const t = 0.03, n = o.steps ?? 4
      const g = [boxC(t, h, d, -w / 2 + t / 2, h / 2, 0), boxC(t, h, d, w / 2 - t / 2, h / 2, 0), boxC(w, h, 0.02, 0, h / 2, -d / 2 + 0.01)]
      for (let i = 0; i <= n; i++) g.push(boxC(w, t, d, 0, Math.min(h - t / 2, t / 2 + (i * (h - t)) / n), 0))
      return [{ g: mergeGeometries(g.map(prep)) }]
    }
    case 'figure': return figureParts(o)
    case 'tree': {
      return [{ g: new THREE.CylinderGeometry(0.5, 0.65, 1, 10).scale(w * 0.1, h * 0.45, d * 0.1).translate(0, h * 0.225, 0), color: '#6b4f36' },
        { g: new THREE.IcosahedronGeometry(0.5, 1).scale(w, h * 0.68, d).translate(0, h * 0.66, 0) }]
    }
    case 'rock': {
      const g = new THREE.IcosahedronGeometry(0.5, 2), p = g.attributes.position, r = rng(o.seed ?? 7)
      const n = new Map<string, number>()
      for (let i = 0; i < p.count; i++) {
        const k = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`
        if (!n.has(k)) n.set(k, 0.78 + r() * 0.4)
        const f = n.get(k)!
        p.setXYZ(i, p.getX(i) * f, Math.max(-0.42, p.getY(i) * f), p.getZ(i) * f)
      }
      const out = g.toNonIndexed().scale(w, h, d).translate(0, h * 0.42, 0)
      out.computeVertexNormals()
      return [{ g: out }]
    }
    case 'cloud': {
      const r = rng(o.seed ?? 3), parts: THREE.BufferGeometry[] = []
      const n = 6 + Math.floor(r() * 4)
      for (let i = 0; i < n; i++) {
        const s = 0.35 + r() * 0.35, x = (r() - 0.5) * (1 - s), z = (r() - 0.5) * (1 - s) * 0.8
        parts.push(prep(new THREE.IcosahedronGeometry(0.5, 2).scale(s * w, s * h * 1.6, s * d * 1.3).translate(x * w, h * 0.45 * s + r() * h * 0.2, z * d)))
      }
      return [{ g: mergeGeometries(parts) }]
    }
    case 'group': return []
  }
  return [{ g: boxC(w, h, d, 0, h / 2, 0) }]
}

function figureParts(o: SetObj): Part[] {
  const [w, H, d] = o.size
  const sit = o.pose === 'sit'
  const s = H / 1.75 // proportions of a 1.75 m figure
  const hip = sit ? 0.45 * s : 0.9 * s, leg = 0.11 * s, lx = 0.1 * s * (w / 0.5)
  const body: THREE.BufferGeometry[] = []
  if (sit) {
    for (const x of [-lx, lx]) {
      body.push(boxC(leg, leg, 0.45 * s, x, hip, 0.2 * s)) // thighs, forward
      body.push(boxC(leg, hip, leg, x, hip / 2, 0.42 * s)) // shins, down
    }
  } else for (const x of [-lx, lx]) body.push(boxC(leg, hip, leg, x, hip / 2, 0))
  const torso = 0.62 * s
  body.push(boxC(0.38 * s * (w / 0.5), torso, 0.22 * s * (d / 0.3), 0, hip + torso / 2, 0))
  for (const x of [-1, 1]) body.push(boxC(0.08 * s, 0.6 * s, 0.08 * s, x * 0.24 * s * (w / 0.5), hip + torso - 0.3 * s, 0))
  const head = 0.22 * s, top = sit ? hip + torso + 0.04 * s + head : H
  return [{ g: mergeGeometries(body.map(prep)) },
    { g: new THREE.SphereGeometry(head / 2, 16, 12).translate(0, top - head / 2, 0), color: '#e0b394' },
    { g: boxC(0.04 * s, 0.04 * s, 0.05 * s, 0, top - head / 2, head / 2), color: '#7a4a32' }] // a nose: which way it faces
}

// --- materials ---------------------------------------------------------------------------------------------------------
const GRIDDED = new Set(['ground', 'terrain', 'floor'])
/** The cutaway: walls are cut off above this plane's height (far above everything when the cutaway is off). */
export const CUT = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6)
const CUT_KINDS = new Set(['wall'])
const matCache = new Map<string, THREE.Material>()
/** A plain material, or (floors, the ground, terrain) one with a 1 m grid in world space; `cut`: cut by the cutaway. */
export function material(color: string, opacity = 1, grid = false, cut = false) {
  const key = `${color}|${opacity}|${grid}|${cut}`
  let m = matCache.get(key)
  if (m) return m
  const std = new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, transparent: opacity < 1, opacity,
    depthWrite: opacity >= 1, side: opacity < 1 || cut ? THREE.DoubleSide : THREE.FrontSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    clippingPlanes: cut ? [CUT] : null })
  if (grid) {
    std.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWorldGrid;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWorldGrid = (modelMatrix * vec4(transformed, 1.0)).xyz;')
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWorldGrid;')
        .replace('#include <dithering_fragment>', `#include <dithering_fragment>
          vec2 gc = vWorldGrid.xz; vec2 gw = fwidth(gc);
          vec2 gl = abs(fract(gc - 0.5) - 0.5) / max(gw, vec2(1e-4));
          float line = 1.0 - min(min(gl.x, gl.y), 1.0);
          float fade = clamp(1.0 - max(gw.x, gw.y) * 2.0, 0.0, 1.0);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * 0.72, line * fade);`)
    }
    std.customProgramCacheKey = () => 'grid'
  }
  matCache.set(key, std)
  return std
}
const EDGE = new THREE.LineBasicMaterial({ color: 0x2b2b2b, transparent: true, opacity: 0.55 })
const EDGE_CUT = new THREE.LineBasicMaterial({ color: 0x2b2b2b, transparent: true, opacity: 0.55, clippingPlanes: [CUT] })

/** The piece's meshes (and outline edges), in its own frame. */
export function buildPiece(o: SetObj): THREE.Group {
  const g = new THREE.Group()
  const grid = GRIDDED.has(o.kind), cut = CUT_KINDS.has(o.kind)
  for (const part of pieceParts(o)) {
    const geo = prep(part.g)
    geo.computeVertexNormals()
    const mesh = new THREE.Mesh(geo, material(part.color ?? o.color, part.opacity ?? 1, grid, cut))
    mesh.castShadow = o.kind !== 'ground' && o.kind !== 'terrain' && (part.opacity ?? 1) >= 1
    mesh.receiveShadow = true
    g.add(mesh)
    if (o.kind !== 'ground' && o.kind !== 'terrain' && (part.opacity ?? 1) >= 1) {
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 35), cut ? EDGE_CUT : EDGE)
      e.userData.edge = true
      e.raycast = () => {} // outlines are not picked
      g.add(e)
    }
  }
  return g
}

/** The key a piece's geometry depends on (not where it is). */
export const shapeKey = (o: SetObj) => JSON.stringify([o.kind, o.size, o.color, o.openings, o.steps, o.turns, o.seed, o.open, o.pose])
export const applyTransform = (node: THREE.Object3D, o: SetObj) => {
  node.position.set(o.pos[0], o.pos[1], o.pos[2])
  node.rotation.set(o.rot[0] * D2R, o.rot[1] * D2R, o.rot[2] * D2R, 'YXZ')
  node.scale.set(1, 1, 1)
}
export type { Opening }
