import { describe, expect, it } from 'vitest'
import { Blend, smin } from '../src/core/blend'
import { Camera } from '../src/core/camera'
import { ASPECT } from '../src/core/grid'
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

const LOOK = { mat: 0, group: 0 }

/** 圓錐膠囊 = 沿著 a→b、半徑線性變化的一串球；外面的點到它的距離就是到每一顆球距離的最小值（對 s 是凸函數，三分搜尋） */
function coneDist(p: V3, a: V3, b: V3, ra: number, rb: number): number {
  const f = (s: number): number => {
    const c = [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s]
    return Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) - (ra + (rb - ra) * s)
  }
  let lo = 0
  let hi = 1
  for (let k = 0; k < 80; k++) {
    const m1 = lo + (hi - lo) / 3
    const m2 = hi - (hi - lo) / 3
    if (f(m1) < f(m2)) hi = m2
    else lo = m1
  }
  return Math.min(f(lo), f(0), f(1))
}

/** 沿著視線一小步一小步走，第一次進到裡面的 t（逐點檢查，慢但不會錯；找到之後再二分找準） */
function firstInside(inside: (p: V3) => boolean, o: V3, d: V3, t0: number, t1: number, step = 0.002): number {
  const at = (t: number): V3 => [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]
  if (inside(at(t0))) return t0
  for (let t = t0 + step; t < t1; t += step) {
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

/** 沿著視線取樣，距離場最小到多少（負的 = 有穿進去） */
function minAlong(field: (p: V3) => number, o: V3, d: V3, t0: number, t1: number, step = 0.001): number {
  let lo = Infinity
  for (let t = t0; t < t1; t += step) lo = Math.min(lo, field([o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]))
  return lo
}

const randomCone = (r: () => number): { a: V3; b: V3; ra: number; rb: number; prim: Prim } => {
  const a: V3 = [r() - 0.5, r() - 0.5, r() - 0.5]
  const b: V3 = [r() - 0.5, r() - 0.5, r() - 0.5]
  const ra = 0.04 + r() * 0.12
  const rb = 0.03 + r() * 0.12
  return { a, b, ra, rb, prim: Prim.cone(a, b, ra, rb, LOOK) }
}

describe('距離場 sdf', () => {
  it('圓錐膠囊：外面的距離是準的，裡面是負的', () => {
    const r = rng(3)
    for (let n = 0; n < 60; n++) {
      const { a, b, ra, rb, prim } = randomCone(r)
      for (let q = 0; q < 20; q++) {
        const p: V3 = [(r() - 0.5) * 1.6, (r() - 0.5) * 1.6, (r() - 0.5) * 1.6]
        const ref = coneDist(p, a, b, ra, rb)
        const d = prim.sdf(p[0], p[1], p[2])
        if (ref > 1e-3) expect(Math.abs(d - ref)).toBeLessThan(1e-6)
        else if (ref < -1e-3) expect(d).toBeLessThan(0)
      }
    }
  })

  it('橢球：正負號跟「在不在裡面」一致，表面附近接近真的距離', () => {
    const r = rng(5)
    for (let n = 0; n < 60; n++) {
      const c: V3 = [r() - 0.5, r() - 0.5, r() - 0.5]
      const axes = basisFrom(norm([r() - 0.5, 1, r() - 0.5]), norm([r() - 0.5, r() - 0.5, 1]))
      const rad: V3 = [0.03 + r() * 0.25, 0.03 + r() * 0.25, 0.03 + r() * 0.25]
      const prim = Prim.ellipsoid(c, axes, rad, LOOK)
      const level = (p: V3): number => {
        const q = [p[0] - c[0], p[1] - c[1], p[2] - c[2]]
        const lx = (q[0] * axes.x[0] + q[1] * axes.x[1] + q[2] * axes.x[2]) / rad[0]
        const ly = (q[0] * axes.y[0] + q[1] * axes.y[1] + q[2] * axes.y[2]) / rad[1]
        const lz = (q[0] * axes.z[0] + q[1] * axes.z[1] + q[2] * axes.z[2]) / rad[2]
        return lx * lx + ly * ly + lz * lz - 1
      }
      for (let q = 0; q < 20; q++) {
        const p: V3 = [c[0] + (r() - 0.5) * 0.8, c[1] + (r() - 0.5) * 0.8, c[2] + (r() - 0.5) * 0.8]
        const l = level(p)
        if (Math.abs(l) < 1e-3) continue
        expect(prim.sdf(p[0], p[1], p[2]) < 0).toBe(l < 0)
      }
      // 從表面沿法向量往外 5 公釐：距離大約 5 公釐
      const o: V3 = [c[0], c[1], c[2] - 2]
      const t = prim.hit(o[0], o[1], o[2], 0, 0, 1)
      if (t < 0) continue
      prim.normal(o[0], o[1], o[2] + t)
      const d = prim.sdf(o[0] + N[0] * 0.005, o[1] + N[1] * 0.005, o[2] + t + N[2] * 0.005)
      expect(Math.abs(d - 0.005)).toBeLessThan(0.0015)
    }
  })
})

describe('往外胖 m 的進入點 enter', () => {
  it('圓錐膠囊、球：跟逐點檢查「距離 < m」一樣', () => {
    const r = rng(9)
    let hits = 0
    for (let n = 0; n < 120; n++) {
      let prim: Prim
      let aim: V3
      if (n % 4 === 0) {
        aim = [r() - 0.5, r() - 0.5, r() - 0.5]
        prim = Prim.sphere(aim, 0.05 + r() * 0.2, LOOK)
      } else {
        const c = randomCone(r)
        prim = c.prim
        aim = [(c.a[0] + c.b[0]) / 2, (c.a[1] + c.b[1]) / 2, (c.a[2] + c.b[2]) / 2]
      }
      const m = 0.005 + r() * 0.06
      const o: V3 = [(r() - 0.5) * 2, (r() - 0.5) * 2, -2]
      // 大約對準形狀的中間，偏一點（有的碰得到、有的擦過去）
      const d = norm([aim[0] + (r() - 0.5) * 0.5 - o[0], aim[1] + (r() - 0.5) * 0.5 - o[1], aim[2] - o[2]])
      const t = prim.enter(o[0], o[1], o[2], d[0], d[1], d[2], m)
      const ref = firstInside((p) => prim.sdf(p[0], p[1], p[2]) <= m, o, d, 0, 4)
      if (ref < 0) expect(t).toBe(-1)
      else {
        hits++
        expect(Math.abs(t - ref)).toBeLessThan(0.002)
      }
    }
    expect(hits).toBeGreaterThan(30)
  })

  it('起點已經在胖過的範圍裡：回傳 0', () => {
    const prim = Prim.cone([0, 0, 0], [0, 0.4, 0], 0.08, 0.05, LOOK)
    expect(prim.enter(0.1, 0.2, 0, 0, 0, 1, 0.05)).toBe(0)
    const e = Prim.ellipsoid([0, 0, 0], basisFrom([0, 1, 0], [0, 0, 1]), [0.2, 0.1, 0.1], LOOK)
    expect(e.enter(0, 0.12, 0, 0, 0, 1, 0.05)).toBe(0)
  })
})

describe('平滑的最小值 smin', () => {
  it('不會比 min 大、差超過 k 就是 min、最多補 k / 4', () => {
    const r = rng(13)
    for (let n = 0; n < 500; n++) {
      const a = r() - 0.5
      const b = r() - 0.5
      const k = 0.01 + r() * 0.2
      const s = smin(a, b, k)
      expect(s).toBeLessThanOrEqual(Math.min(a, b))
      expect(s).toBeGreaterThanOrEqual(Math.min(a, b) - k / 4 - 1e-12)
      if (Math.abs(a - b) >= k) expect(s).toBe(Math.min(a, b))
    }
    expect(smin(0.1, 0.1, 0.08)).toBeCloseTo(0.1 - 0.02, 12)
  })
})

/**
 * 一個簡化的「軀幹＋肩膀＋手臂」：兩個重疊的橢球（腰、胸）、肩頭的球、上臂的圓錐，
 * 另外一顆不在任何鏈裡的球（只跟別人取最小值）。
 */
function torso(): { blend: Blend; field: (p: V3) => number } {
  const up = basisFrom([0, 1, 0], [0, 0, 1])
  const waist = Prim.ellipsoid([0, 1.0, 0], up, [0.15, 0.2, 0.11], LOOK)
  const chest = Prim.ellipsoid([0, 1.3, 0], up, [0.19, 0.18, 0.12], LOOK)
  const delt = Prim.sphere([0.2, 1.42, 0], 0.07, LOOK)
  const arm = Prim.cone([0.22, 1.4, 0], [0.34, 1.08, 0.06], 0.06, 0.045, LOOK)
  const lone = Prim.sphere([-0.32, 1.05, 0.02], 0.05, LOOK)
  const chains: [Prim[], number[]][] = [
    [[waist, chest, delt], [0, 0.08, 0.05]],
    [[delt, arm], [0, 0.035]],
  ]
  const blend = new Blend(1)
  for (const p of [waist, chest, delt, arm, lone]) blend.add(p)
  for (const [m, k] of chains) blend.chain(m, k)
  blend.finalize()
  // 對照用：全部形狀都算（不篩選），平滑最小值自己寫一份
  const sm = (a: number, b: number, k: number): number => {
    const h = Math.max(k - Math.abs(a - b), 0) / k
    return Math.min(a, b) - h * h * k * 0.25
  }
  const field = (p: V3): number => {
    let F = lone.sdf(p[0], p[1], p[2])
    for (const [m, k] of chains) {
      let v = m[0].sdf(p[0], p[1], p[2])
      for (let e = 1; e < m.length; e++) v = sm(v, m[e].sdf(p[0], p[1], p[2]), k[e])
      F = Math.min(F, v)
    }
    return F
  }
  return { blend, field }
}

describe('平滑接起來的身體 Blend', () => {
  const W = 48
  const H = 36
  const cam = new Camera()
  cam.set(W, H, { pos: [0.5, 1.35, -2.4], look: [0, 1.22, 0], box: [0.45, 0.42] })
  const cellK = 1 / (cam.focal * ASPECT)
  const epsK = cellK * 0.2
  const { blend, field } = torso()

  it('每一格的視線碰到的地方，跟逐點檢查算出來的一樣；法向量跟距離場的斜率一致', () => {
    expect(blend.prepare(cam)).toBe(true)
    let hits = 0
    let linked = 0
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const idx = j * W + i
        const d: V3 = [cam.rays[3 * idx], cam.rays[3 * idx + 1], cam.rays[3 * idx + 2]]
        const o: V3 = [cam.ox, cam.oy, cam.oz]
        const t = blend.trace(d[0], d[1], d[2], i, j, Infinity, epsK)
        const ref = firstInside((p) => field(p) <= 0, o, d, 1.6, 3.4, 0.001)
        // 容許的誤差：篩掉的遠處形狀最多讓表面差 k 的 1.6%（這裡 k ≤ 8 公分，約 1.3 公釐）
        const tol = 0.002
        if (t < 0) {
          // 沒碰到：對照組也沒碰到，或只是擦到一點點
          if (ref >= 0) expect(minAlong(field, o, d, 1.6, 3.4)).toBeGreaterThan(-tol)
          continue
        }
        const px = o[0] + d[0] * t
        const py = o[1] + d[1] * t
        const pz = o[2] + d[2] * t
        // 停下來的點離表面夠近（側面擦過去的視線，沿視線的深度可能差比較多，但點本身一定貼著表面）
        const f = field([px, py, pz])
        expect(f).toBeLessThan(0.0008 + epsK * t + tol)
        expect(f).toBeGreaterThan(-tol)
        // 沒有跳過更前面的表面
        if (ref >= 0) expect(ref).toBeGreaterThan(t - tol)
        hits++
        if (blend.analytic) continue
        linked++
        blend.surface(px, py, pz, 1)
        const h = 1e-4
        const g = norm([
          field([px + h, py, pz]) - field([px - h, py, pz]),
          field([px, py + h, pz]) - field([px, py - h, pz]),
          field([px, py, pz + h]) - field([px, py, pz - h]),
        ])
        expect(N[0] * g[0] + N[1] * g[1] + N[2] * g[2]).toBeGreaterThan(0.97)
      }
    }
    expect(hits).toBeGreaterThan(300)
    expect(linked).toBeGreaterThan(100)
  })

  it('前面已經有東西（tMax）：表面在它後面就算被擋住，在它前面才算碰到', () => {
    blend.prepare(cam)
    let checked = 0
    for (let j = 4; j < H; j += 3) {
      for (let i = 2; i < W; i += 3) {
        const idx = j * W + i
        const d: V3 = [cam.rays[3 * idx], cam.rays[3 * idx + 1], cam.rays[3 * idx + 2]]
        const t = blend.trace(d[0], d[1], d[2], i, j, Infinity, epsK)
        if (t < 0) continue
        // 表面在 t 和 t + 停止距離之間；前面的東西比這更近 → 擋住
        expect(blend.trace(d[0], d[1], d[2], i, j, t - 0.002, epsK)).toBe(-1)
        // 前面的東西比表面遠一點 → 還是碰得到
        const t2 = blend.trace(d[0], d[1], d[2], i, j, t + 0.004 + epsK * t, epsK)
        expect(Math.abs(t2 - t)).toBeLessThan(0.002)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(30)
  })

  it('手腳伸到畫面外面（一端、或兩端整顆在畫面外）：畫面裡的那一段照樣畫到畫面邊緣', () => {
    // 大腿＋小腿：膝蓋在畫面裡、腳踝在畫面下緣外面（投手抬腳時鏡頭只拍到膝蓋附近，就是這樣）；
    // 另一根從畫面上緣外面穿到下緣外面的棍子，兩端都看不到
    const thigh = Prim.cone([0.12, 1.25, 0], [0.1, 0.95, 0.05], 0.08, 0.06, LOOK)
    const shin = Prim.cone([0.1, 0.95, 0.05], [0.12, 0.1, 0], 0.06, 0.045, LOOK)
    const pole = Prim.cone([-0.25, 2.6, 0], [-0.25, -0.2, 0], 0.04, 0.04, LOOK)
    const b = new Blend(1)
    for (const p of [thigh, shin, pole]) b.add(p)
    b.chain([thigh, shin], [0, 0.03])
    b.finalize()
    const at = (p: V3): number => Math.min(smin(thigh.sdf(p[0], p[1], p[2]), shin.sdf(p[0], p[1], p[2]), 0.03), pole.sdf(p[0], p[1], p[2]))
    expect(b.prepare(cam)).toBe(true)
    const o: V3 = [cam.ox, cam.oy, cam.oz]
    const rows = [0, 0, 0] // 第一列、中間、最後一列各碰到幾格
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const idx = j * W + i
        const d: V3 = [cam.rays[3 * idx], cam.rays[3 * idx + 1], cam.rays[3 * idx + 2]]
        const t = b.trace(d[0], d[1], d[2], i, j, Infinity, epsK)
        if (minAlong(at, o, d, 1.6, 3.4) < -0.002) expect(t, `第 ${j} 列第 ${i} 欄`).toBeGreaterThan(0)
        if (t >= 0) rows[j === 0 ? 0 : j === H - 1 ? 2 : 1]++
      }
    }
    // 棍子在第一列、棍子和小腿在最後一列都要有
    expect(rows[0]).toBeGreaterThanOrEqual(1)
    expect(rows[2]).toBeGreaterThanOrEqual(3)
  })
})
