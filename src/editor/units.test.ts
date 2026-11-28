import { describe, expect, it } from 'vitest'
import { editDist, fmtDist, parseDist, setUnits } from './units'

const near = (a: number | null, b: number) => { expect(a).not.toBeNull(); expect(Math.abs((a as number) - b)).toBeLessThan(0.002) }

describe('distances in feet and inches', () => {
  it('shows feet and inches', () => {
    setUnits('ft')
    expect(fmtDist(1.7018)).toBe('5′ 7″')
    expect(fmtDist(1.524)).toBe('5′')
    expect(fmtDist(0.1778)).toBe('7″')
    expect(fmtDist(1.79)).toBe('5′ 10″')
    expect(fmtDist(1.8288 - 0.005)).toBe('6′') // (11.8″ rounds up to the next foot)
    expect(editDist(1.7018)).toBe(`5' 7"`)
  })
  it('reads what people type', () => {
    setUnits('ft')
    near(parseDist(`5' 7"`), 1.7018)
    near(parseDist(`5'7`), 1.7018)
    near(parseDist('5 ft 7 in'), 1.7018)
    near(parseDist('5 7'), 1.7018)
    near(parseDist('67"'), 1.7018)
    near(parseDist('5.5'), 1.6764)
    near(parseDist('170 cm'), 1.7)
    near(parseDist('1.7 m'), 1.7)
    expect(parseDist('tall')).toBeNull()
    expect(parseDist('')).toBeNull()
  })
  it('keeps metres in a metric project', () => {
    setUnits('m')
    expect(fmtDist(1.7)).toBe('1.70 m')
    near(parseDist('1.7'), 1.7)
    near(parseDist(`5' 7"`), 1.7018)
    setUnits('m')
  })
})
