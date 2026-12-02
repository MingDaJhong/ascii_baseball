import { describe, expect, it } from 'vitest'
import { N, Prim } from '../src/core/prims'
import { basisFrom, norm, type V3 } from '../src/core/vec'

/** 簡單的亂數（同種子同結果） */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** 圓錐膠囊 = 沿著 a→b、半徑線性變化的一串球；在裡面嗎？（|p - c(s)| - r(s) 對 s 是凸函數，用三分搜尋找最小值） */
function insideCone(p: V3, a: V3, b: V3, ra: number, rb: number): boolean {
  const f = (s: number): number => {
    const c = [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s]
    return Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) - (ra + (rb - ra) * s)
  }
  let lo = 0
  let hi = 1
  for (let k = 0; k < 60; k++) {
    const m1 = lo + (hi - lo) / 3
    const m2 = hi - (hi - lo) / 3
    if (f(m1) < f(m2)) hi = m2
    else lo = m1
  }
  return Math.min(f(lo), f(0), f(1)) <= 0
}

/** 沿著視線一小步一小步走，第一次進到形狀裡面的 t（逐點檢查，慢但不會錯；找到之後再二分找準） */
function march(inside: (p: V3) => boolean, o: V3, d: V3, step = 0.002, far = 4): number {
  const at = (t: number): V3 => [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]
  for (let t = step; t < far; t += step) {
    if (!inside(at(t))) continue
    let lo = t - step
    let hi = t
    for (let k = 0; k < 30; k++) {
      const m = (lo + hi) / 2
      if (inside(at(m))) hi = m
      else lo = m
    }
    return hi
  }
  return -1
}

describe('圓錐膠囊的解析解', () => {
  it('跟逐點檢查算出來的距離一樣', () => {
    const r = rng(7)
    let hits = 0
    for (let n = 0; n < 160; n++) {
      const a: V3 = [r() - 0.5, r() - 0.5, r() - 0.5]
      const b: V3 = [r() - 0.5, r() - 0.5, r() - 0.5]
      const ra = 0.05 + r() * 0.15
      const rb = 0.03 + r() * 0.15
      const prim = Prim.cone(a, b, ra, rb, { mat: 0, group: 0 })
      const o: V3 = [(r() - 0.5) * 3, (r() - 0.5) * 3, -2]
      const target: V3 = [(a[0] + b[0]) / 2 + (r() - 0.5) * 0.5, (a[1] + b[1]) / 2 + (r() - 0.5) * 0.5, (a[2] + b[2]) / 2]
      const d = norm([target[0] - o[0], target[1] - o[1], target[2] - o[2]])
      const t = prim.hit(o[0], o[1], o[2], d[0], d[1], d[2])
      const ref = march((p) => insideCone(p, a, b, ra, rb), o, d)
      if (ref < 0) expect(t).toBe(-1)
      else {
        hits++
        expect(Math.abs(t - ref)).toBeLessThan(0.002)
        // 法向量：往外推一點點就在外面
        prim.normal(o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t)
        const q: V3 = [o[0] + d[0] * t + N[0] * 0.003, o[1] + d[1] * t + N[1] * 0.003, o[2] + d[2] * t + N[2] * 0.003]
        expect(insideCone(q, a, b, ra, rb)).toBe(false)
      }
    }
    expect(hits).toBeGreaterThan(40)
  })
})

describe('橢球', () => {
  it('跟逐點檢查算出來的距離一樣', () => {
    const r = rng(11)
    for (let n = 0; n < 80; n++) {
      const c: V3 = [r() - 0.5, r() - 0.5, r() - 0.5]
      const axes = basisFrom(norm([r() - 0.5, 1, r() - 0.5]), norm([r() - 0.5, r() - 0.5, 1]))
      const rad: V3 = [0.05 + r() * 0.3, 0.05 + r() * 0.3, 0.05 + r() * 0.3]
      const prim = Prim.ellipsoid(c, axes, rad, { mat: 0, group: 0 })
      const inside = (p: V3): boolean => {
        const q = [p[0] - c[0], p[1] - c[1], p[2] - c[2]]
        const lx = (q[0] * axes.x[0] + q[1] * axes.x[1] + q[2] * axes.x[2]) / rad[0]
        const ly = (q[0] * axes.y[0] + q[1] * axes.y[1] + q[2] * axes.y[2]) / rad[1]
        const lz = (q[0] * axes.z[0] + q[1] * axes.z[1] + q[2] * axes.z[2]) / rad[2]
        return lx * lx + ly * ly + lz * lz <= 1
      }
      const o: V3 = [(r() - 0.5) * 2, (r() - 0.5) * 2, -2]
      const d = norm([c[0] + (r() - 0.5) * 0.4 - o[0], c[1] + (r() - 0.5) * 0.4 - o[1], c[2] - o[2]])
      const t = prim.hit(o[0], o[1], o[2], d[0], d[1], d[2])
      const ref = march(inside, o, d)
      if (ref < 0) expect(t).toBe(-1)
      else expect(Math.abs(t - ref)).toBeLessThan(0.002)
    }
  })
})
