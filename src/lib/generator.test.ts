import { describe, expect, it } from 'vitest'
import { inferCameraIntent } from './generator'

describe('inferCameraIntent', () => {
  it('recognizes a tighter camera instruction', () => {
    expect(inferCameraIntent('Push in for a close-up')).toMatchObject({ zoom: 1.14 })
  })

  it('recognizes direction and framing together', () => {
    expect(inferCameraIntent('Pan camera right and make it wider')).toEqual({
      zoom: 0.9,
      panX: 0.1,
      panY: 0,
    })
  })

  it('recognizes explicit 2D recrop controls', () => {
    expect(inferCameraIntent('recrop left; recrop higher')).toEqual({
      zoom: 1,
      panX: -0.1,
      panY: -0.08,
    })
  })

  it('leaves unknown acting notes camera-neutral', () => {
    expect(inferCameraIntent('extend her left arm')).toEqual({ zoom: 1, panX: 0, panY: 0 })
  })
})
