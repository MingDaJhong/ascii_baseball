import { describe, expect, it } from 'vitest'
import { brailleChar, GLYPH_INDEX, GLYPHS, HiFrame, HiStyle, presetByKey, procCover, SN } from '../src/core/hifi'
import type { Shaded } from '../src/core/raycast'

/** 自己畫的字直接算形狀；字型的字在 Node 裡量不到（當成 0，跟瀏覽器沒有那個字一樣） */
function covers(): Float32Array {
  const out = new Float32Array(GLYPHS.length * SN)
  GLYPHS.forEach((g, k) => {
    if (g.proc) out.set(procCover(g.proc), k * SN)
  })
  return out
}

/** 假的打光結果：W × H 格，亮度 v、每格都是同一個東西的同一個部位、1 公尺遠，沒有細分的格子 */
function fake(W: number, H: number, v: number): Shaded {
  const n = W * H
  return {
    W, H, cellK: 0.001,
    val: new Float32Array(n).fill(v),
    mat: new Uint8Array(n).fill(1),
    glyph: new Uint16Array(n),
    solid: new Uint8Array(n).fill(v > 0 ? 1 : 0),
    oid: new Int32Array(n).fill(1),
    gid: new Int32Array(n).fill(10),
    depth: new Float64Array(n).fill(1),
    slot: new Int32Array(n).fill(-1),
    sv: new Float32Array(0), sm: new Uint8Array(0), so: new Int32Array(0), sg: new Int32Array(0), sd: new Float64Array(0),
  }
}

const PAL = new Uint8Array(256 * 3).fill(200)
const OCT = new Map<number, number>() // 第幾個字 → 方塊的圖樣
for (let p = 1; p < 256; p++) OCT.set(GLYPH_INDEX.get(`oct${p}`)!, p)
const bits = (p: number): number => {
  let c = 0
  for (let s = 0; s < SN; s++) if (p & (1 << s)) c++
  return c
}

describe('精緻模式（hifi）', () => {
  it('點字：第 sy * 2 + sx 個取樣點對到點字的哪個點（1 4 / 2 5 / 3 6 / 7 8）', () => {
    expect(brailleChar(1)).toBe('⠁') // 左上 = 第 1 點
    expect(brailleChar(1 << 1)).toBe('⠈') // 右上 = 第 4 點
    expect(brailleChar(1 << 2)).toBe('⠂') // 左邊第二列 = 第 2 點
    expect(brailleChar(1 << 6)).toBe('⡀') // 左下 = 第 7 點
    expect(brailleChar(1 << 7)).toBe('⢀') // 右下 = 第 8 點
    expect(brailleChar(255)).toBe('⣿')
  })

  it('方塊的形狀：亮的那幾格是滿的，其他是空的', () => {
    const one = procCover(GLYPHS[GLYPH_INDEX.get('oct1')!].proc!)
    expect(one[0]).toBeCloseTo(1)
    for (let s = 1; s < SN; s++) expect(one[s]).toBe(0)
    const full = procCover(GLYPHS[GLYPH_INDEX.get('oct255')!].proc!)
    for (let s = 0; s < SN; s++) expect(full[s]).toBeCloseTo(1)
  })

  it('方塊：一樣亮的一片，抖色亮的點的比例跟亮度差不多', () => {
    const st = new HiStyle(presetByKey('octant')!, covers())
    for (const [v, lo, hi] of [[0.5, 0.5, 0.62], [0.25, 0.2, 0.36], [0.9, 0.95, 1]] as const) {
      const f = new HiFrame(8, 4)
      st.paint(fake(8, 4, v), PAL, 'color', f)
      let on = 0
      for (const g of f.glyph) on += bits(OCT.get(g) ?? 0)
      const ratio = on / (8 * 4 * SN)
      expect(ratio).toBeGreaterThanOrEqual(lo)
      expect(ratio).toBeLessThanOrEqual(hi)
    }
    // 全黑、不是實心的東西：空白
    const f = new HiFrame(4, 2)
    st.paint(fake(4, 2, 0), PAL, 'color', f)
    expect([...f.glyph].every((g) => g === 0)).toBe(true)
  })

  it('接觸陰影：貼著比較近的別的部位（手指縫）變暗，旁邊是很遠的背景就不變', () => {
    const st = new HiStyle(presetByKey('octant')!, covers())
    /** 中間那格細分過（8 個取樣點都很亮），右邊那格是 near 公尺遠的另一個部位；回傳中間那格亮了幾個點 */
    const lit = (near: number): number => {
      const sh = fake(3, 1, 0.9)
      sh.depth[0] = 5 // 左邊：很遠的背景
      sh.oid[0] = 2
      sh.gid[0] = 2
      sh.depth[2] = near
      sh.gid[2] = 11
      sh.slot[1] = 0
      sh.sv = new Float32Array(SN).fill(0.9)
      sh.sm = new Uint8Array(SN).fill(1)
      sh.so = new Int32Array(SN).fill(1)
      sh.sg = new Int32Array(SN).fill(10)
      sh.sd = new Float64Array(SN).fill(1)
      const f = new HiFrame(3, 1)
      st.paint(sh, PAL, 'color', f)
      return bits(OCT.get(f.glyph[1]) ?? 0)
    }
    expect(lit(5)).toBe(8) // 右邊也在後面：不暗
    expect(lit(0.99)).toBeLessThan(8) // 右邊的手指近 1 公分：靠右邊那一行變暗
    expect(lit(0.99)).toBeGreaterThanOrEqual(4) // 左邊那一行不受影響
  })
})
