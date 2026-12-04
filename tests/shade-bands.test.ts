import { describe, expect, it } from 'vitest'
import { Camera } from '../src/core/camera'
import { direct, makeCast } from '../src/core/director'
import { EDGE_STYLES, type EdgeStyle } from '../src/core/edge'
import { GRIPS, gripByKey } from '../src/core/hand'
import { makePlan } from '../src/core/pitch'
import { render, shade, SUBS, toGrid } from '../src/core/raycast'
import { cutBand, ShadedFrame, splitByCost, splitRows, type Band } from '../src/core/shade-bands'

const W = 150
const H = 48
const plan = makePlan(GRIPS[0], gripByKey('curve'))
const cast = makeCast(plan)
const cam = new Camera()
// 投手背面、握球特寫、跟著球飛、揮棒落空（各種東西都有：人、平滑的身體、手指、球、細的球棒、景深）
const SHOTS = [1.5, 4.6, 8.9, 13]

/** 整張一起算（複製一份，shade() 的結果是共用的暫存） */
function whole(w: number, edges: EdgeStyle | 'none'): Band {
  const cut = direct(plan, cast, w, cam, W, H, 0)
  return cutBand(shade(cam, cut.world, edges), 0, H)
}

/** 分 k 段算再拼起來（每一段像 worker 一樣自己重建場景） */
function banded(w: number, edges: EdgeStyle | 'none', k: number): ShadedFrame {
  const f = new ShadedFrame()
  f.reset(W, H)
  for (const [j0, j1] of splitRows(H, k).reverse()) {
    const cut = direct(plan, cast, w, cam, W, H, 0)
    f.put(cutBand(shade(cam, cut.world, edges, new Uint8Array(W * H), [j0, j1]), j0, j1))
  }
  return f
}

describe('多執行緒分段打光（shade-bands）', () => {
  it('splitRows 不漏列、不重疊', () => {
    for (const [h, k] of [[48, 5], [137, 14], [3, 8], [1, 1]]) {
      const parts = splitRows(h, k)
      expect(parts[0][0]).toBe(0)
      expect(parts[parts.length - 1][1]).toBe(h)
      for (let s = 1; s < parts.length; s++) expect(parts[s][0]).toBe(parts[s - 1][1])
    }
  })

  for (const edges of ['none', ...EDGE_STYLES] as const) {
    it(`分段算再拼起來，跟整張一起算一模一樣（輪廓 ${edges}）`, () => {
      for (const w of SHOTS) {
        const a = whole(w, edges)
        const b = banded(w, edges, 5)
        expect(b.val).toEqual(a.val)
        expect(b.mat).toEqual(a.mat)
        expect(b.glyph).toEqual(a.glyph)
        expect(b.solid).toEqual(a.solid)
        expect(b.oid).toEqual(a.oid)
        expect(b.gid).toEqual(a.gid)
        expect(b.depth).toEqual(a.depth)
        // 細分的取樣點：編號不一樣，同一格的內容要一樣
        let subdivided = 0
        for (let q = 0; q < W * H; q++) {
          expect(b.slot[q] >= 0).toBe(a.slot[q] >= 0)
          if (a.slot[q] < 0) continue
          subdivided++
          const x = a.slot[q] * SUBS
          const y = b.slot[q] * SUBS
          for (let s = 0; s < SUBS; s++) {
            expect(b.sv[y + s]).toBe(a.sv[x + s])
            expect(b.sm[y + s]).toBe(a.sm[x + s])
            expect(b.so[y + s]).toBe(a.so[x + s])
            expect(b.sg[y + s]).toBe(a.sg[x + s])
            expect(b.sd[y + s]).toBe(a.sd[x + s])
          }
        }
        expect(subdivided).toBeGreaterThan(0)
      }
    })
  }

  it('原本的畫質：拼起來再換成字，跟 render() 一樣', () => {
    for (const w of SHOTS) {
      const cut = direct(plan, cast, w, cam, W, H, 0)
      const g = render(cam, cut.world, true, 'ascii')
      const chars = g.chars.slice()
      const tone = g.tone!.slice()
      const mat = g.mat.slice()
      const out = toGrid(banded(w, 'ascii', 4), true)
      expect(out.chars).toEqual(chars)
      expect(out.tone).toEqual(tone)
      expect(out.mat).toEqual(mat)
    }
  })
})

describe('照成本切段（splitByCost）', () => {
  const check = (parts: [number, number][], H: number, n: number): void => {
    expect(parts.length).toBe(Math.min(n, H))
    expect(parts[0][0]).toBe(0)
    expect(parts[parts.length - 1][1]).toBe(H)
    for (let s = 0; s < parts.length; s++) {
      expect(parts[s][1]).toBeGreaterThan(parts[s][0])
      if (s > 0) expect(parts[s][0]).toBe(parts[s - 1][1])
    }
  }

  it('成本一樣：切成差不多一樣多列', () => {
    const parts = splitByCost(new Float64Array(70).fill(1), 7)
    check(parts, 70, 7)
    for (const [a, b] of parts) expect(b - a).toBe(10)
  })

  it('中間很貴：貴的地方切得細、便宜的地方切得粗，每段成本差不多', () => {
    const cost = new Float64Array(100).fill(1)
    for (let j = 40; j < 60; j++) cost[j] = 20 // 手指特寫那幾列
    const parts = splitByCost(cost, 6)
    check(parts, 100, 6)
    const sums = parts.map(([a, b]) => cost.slice(a, b).reduce((x, y) => x + y, 0))
    const total = sums.reduce((x, y) => x + y, 0)
    for (const s of sums) expect(s).toBeLessThan((total / 6) * 1.35)
  })

  it('列比段少、成本全是 0：每段至少一列', () => {
    check(splitByCost(new Float64Array(3), 8), 3, 8)
    check(splitByCost(new Float64Array(50), 7), 50, 7)
    check(splitByCost(new Float64Array(1).fill(5), 4), 1, 4)
  })
})
