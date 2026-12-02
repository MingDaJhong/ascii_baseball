import { afterEach, describe, expect, it } from 'vitest'
import { BALL_R, SEAM, SEAM_LEN, ballPrim, seamAt, seamPoint } from '../src/core/ball'
import { ASPECT, MAT } from '../src/core/grid'
import { SHADE } from '../src/core/prims'
import { type Basis, type V3 } from '../src/core/vec'

/** 簡單的亂數（同種子同結果） */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** 縫線上經度 ph 那一點 */
function pt(ph: number): V3 {
  const o = [0, 0, 0]
  seamPoint(ph, o)
  return o as V3
}

// 暴力算離縫線多遠：把縫線切成很多小段，找最近的一段
const N = 2048
const POLY = Array.from({ length: N }, (_, i) => pt((i / N) * 2 * Math.PI))
function seamDist(p: V3): number {
  let best = Infinity
  for (let i = 0; i < N; i++) {
    const a = POLY[i]
    const b = POLY[(i + 1) % N]
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const t = Math.max(
      0,
      Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2)),
    )
    const q = [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]
    const c = (p[0] * q[0] + p[1] * q[1] + p[2] * q[2]) / Math.hypot(q[0], q[1], q[2])
    best = Math.min(best, Math.acos(Math.min(1, c)))
  }
  return best
}

/** 縫線上經度 ph 那一點，往縫線外面（g 的方向）沿著球面走 d 弧度 */
function off(ph: number, d: number): V3 {
  const p = pt(ph)
  seamAt(p[0], p[1], p[2])
  const s = Math.sin(d)
  const c = Math.cos(d)
  return [p[0] * c + SEAM.gx * s, p[1] * c + SEAM.gy * s, p[2] * c + SEAM.gz * s]
}

describe('縫線的形狀', () => {
  it('在球面上、上下擺到緯度 55 度左右，比大圓長', () => {
    let ymax = 0
    for (let i = 0; i < 1000; i++) {
      const p = pt((i / 1000) * 2 * Math.PI)
      expect(Math.hypot(p[0], p[1], p[2])).toBeCloseTo(1, 12)
      ymax = Math.max(ymax, Math.abs(p[1]))
    }
    const lat = (Math.asin(ymax) * 180) / Math.PI
    expect(lat).toBeGreaterThan(50)
    expect(lat).toBeLessThan(60)
    expect(SEAM_LEN).toBeGreaterThan(2 * Math.PI)
    expect(SEAM_LEN).toBeLessThan(4 * Math.PI)
  })

  it('兩塊皮面一樣：繞 z 軸轉半圈，縫線兩側剛好對調', () => {
    const r = rng(1)
    for (let n = 0; n < 200; n++) {
      const p = off(r() * 2 * Math.PI, (r() * 2 - 1) * 0.3)
      expect(seamAt(p[0], p[1], p[2])).toBe(true)
      const d = SEAM.d
      expect(seamAt(-p[0], -p[1], p[2])).toBe(true)
      expect(SEAM.d).toBeCloseTo(-d, 12)
    }
  })
})

describe('seamAt', () => {
  it('縫線上 d = 0；沿著縫線走一圈，第幾針 u 從 0 加到 108，t 一直是往前的方向', () => {
    let prev = -1
    for (let i = 0; i < 1000; i++) {
      const ph = ((i + 0.5) / 1000) * 2 * Math.PI
      const a = pt(ph)
      const b = pt(ph + 1e-5)
      expect(seamAt(a[0], a[1], a[2])).toBe(true)
      expect(Math.abs(SEAM.d)).toBeLessThan(1e-9)
      expect(SEAM.u).toBeGreaterThan(prev)
      prev = SEAM.u
      const step = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
      expect((SEAM.tx * (b[0] - a[0]) + SEAM.ty * (b[1] - a[1]) + SEAM.tz * (b[2] - a[2])) / step).toBeGreaterThan(0.999)
      // t、g、球面的法向量互相垂直
      expect(SEAM.tx * SEAM.gx + SEAM.ty * SEAM.gy + SEAM.tz * SEAM.gz).toBeCloseTo(0, 9)
      expect(SEAM.gx * a[0] + SEAM.gy * a[1] + SEAM.gz * a[2]).toBeCloseTo(0, 9)
    }
    expect(prev).toBeGreaterThan(107.5)
    expect(prev).toBeLessThan(108)
  })

  it('離縫線多遠：跟暴力算的距離差不到一成多（紅帶寬度以內）', () => {
    const r = rng(2)
    for (let n = 0; n < 300; n++) {
      const p = off(r() * 2 * Math.PI, (r() * 2 - 1) * 0.15)
      expect(seamAt(p[0], p[1], p[2])).toBe(true)
      const ref = seamDist(p)
      expect(Math.abs(Math.abs(SEAM.d) - ref)).toBeLessThan(0.12 * ref + 0.001)
    }
  })

  it('皮面正中間離縫線很遠，回傳 false', () => {
    expect(seamAt(Math.SQRT1_2, 0, Math.SQRT1_2)).toBe(false)
    expect(seamAt(-Math.SQRT1_2, 0, -Math.SQRT1_2)).toBe(false)
  })
})

describe('縫線的畫法', () => {
  const screen0 = SHADE.screen
  afterEach(() => {
    SHADE.screen = screen0
  })

  /** 往 −z 看的正交鏡頭，球的半徑在畫面上 rows 列 */
  function camera(rows: number): void {
    const S = (rows * ASPECT) / BALL_R // 每公尺幾個字元寬
    SHADE.cell = 1 / S
    SHADE.screen = (_px, _py, _pz, ax, ay) => {
      SHADE.sx = ax * S
      SHADE.sy = ay * S
    }
  }

  /** 球的方向：縫線上經度 ph 那一點正對鏡頭，縫線在畫面上往 (sx, sy) 走，d > 0 那一側在畫面的 (sy, −sx) */
  function facing(ph: number, sx: number, sy: number): Basis {
    const p = pt(ph)
    seamAt(p[0], p[1], p[2])
    const t = [SEAM.tx, SEAM.ty, SEAM.tz]
    const g = [SEAM.gx, SEAM.gy, SEAM.gz]
    const axis = (k: number): V3 => [sx * t[k] + sy * g[k], sy * t[k] - sx * g[k], p[k]]
    return { x: axis(0), y: axis(1), z: axis(2) }
  }

  /** 球面上世界座標方向 q 那一點畫成什麼：'.' = 皮面、'#' = 只上紅色、其他 = 針腳的字 */
  function shade(b: Basis, rows: number, q: V3): string {
    camera(rows)
    const ball = ballPrim([0, 0, 0], b, 0)
    SHADE.k = 1
    SHADE.mat = -1
    SHADE.gloss = -1
    SHADE.glyph = 0
    ball.tex!(ball, q[0] * BALL_R, q[1] * BALL_R, q[2] * BALL_R)
    if (SHADE.mat !== MAT.SEAM) return '.'
    expect(SHADE.k).toBeLessThan(0.6) // 比皮面暗
    return SHADE.glyph ? String.fromCharCode(SHADE.glyph) : '#'
  }

  /** 正對鏡頭的那段縫線，橫過去離縫線 d 弧度那一點 */
  function across(ph: number, sx: number, sy: number, rows: number, d: number): string {
    return shade(facing(ph, sx, sy), rows, [Math.sin(d) * sy, -Math.sin(d) * sx, Math.cos(d)])
  }

  it('球太小不畫縫線，不大只上紅色，夠大才畫針腳的字', () => {
    for (const ph of [0.4, 1.3, 2.9, 4.4, 5.8]) {
      expect(across(ph, 0, 1, 2, 0)).toBe('.')
      expect(across(ph, 0, 1, 3, 0)).toBe('#')
      expect(across(ph, 0, 1, 6, 0)).not.toMatch(/[.#]/)
    }
  })

  it('往上走的縫線畫成 /^\\、往下走 \\v/，橫的一段畫成一排尖端，斜的一段照最接近的方向排', () => {
    for (const ph of [0.4, 1.3, 2.9, 4.4, 5.8]) {
      // 往上：d < 0 在左邊；往下：d < 0 在右邊
      expect([-0.05, 0, 0.05].map((d) => across(ph, 0, 1, 10, d)).join('')).toBe('/^\\')
      expect([0.05, 0, -0.05].map((d) => across(ph, 0, -1, 10, d)).join('')).toBe('\\v/')
      // 紅帶只有一列高：每一格都是朝縫線走向的尖端
      expect([-0.03, 0, 0.03].map((d) => across(ph, -1, 0, 10, d)).join('')).toBe('<<<')
      expect([-0.03, 0, 0.03].map((d) => across(ph, 1, 0, 10, d)).join('')).toBe('>>>')
      // 斜的：斜線字排不出歪一邊的 V，往右上 60 度當成往上（/^\），往左下 30 度當成往左（<<<）
      const c = Math.cos(Math.PI / 3)
      const s = Math.sin(Math.PI / 3)
      expect([-0.05, 0, 0.05].map((d) => across(ph, c, s, 10, d)).join('')).toBe('/^\\')
      expect([-0.05, 0, 0.05].map((d) => across(ph, -s, -c, 10, d)).join('')).toBe('<<<')
      // 紅帶外面是皮面
      expect(across(ph, 0, 1, 10, 0.2)).toBe('.')
    }
  })

  it('球非常大才一針一針畫，針跟針之間露出皮面', () => {
    const id: Basis = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }
    const gaps = (rows: number): number => {
      let leather = 0
      for (let i = 0; i < 400; i++) if (shade(id, rows, pt(Math.PI / 2 + (i / 400 - 0.5) * 0.3)) === '.') leather++
      return leather / 400
    }
    expect(gaps(10)).toBe(0)
    expect(gaps(80)).toBeGreaterThan(0.3)
    expect(gaps(80)).toBeLessThan(0.6)
  })
})
