import { describe, expect, it } from 'vitest'
import { BALL_R } from '../src/core/ball'
import { FINGERS, GRIPS, gripByKey, gripPoses, handPoses, seamNear, type FingerName, type Grip } from '../src/core/hand'
import { add, dot, len, lerp, norm, scale, sub, type V3 } from '../src/core/vec'

/** 握法 g 的手指 f：指尖離目標多遠、穿進球裡多深（公釐）、指尖離縫線多遠、手指跟縫線的夾角（|cos|，1 = 順著，0 = 橫跨） */
function finger(g: Grip, f: FingerName) {
  const { pts } = gripPoses(g)[f]
  const n = norm(g.tips[f])
  const reach = len(sub(pts[3], add(g.ball, scale(n, BALL_R + 0.0085)))) * 1000
  const dig = Math.max(...pts.slice(1, 3).map((q) => (BALL_R + 0.0085 - len(sub(q, g.ball))) * 1000))
  const s = seamNear(g, n)
  const run = norm(sub(pts[3], pts[2]))
  const tan = norm(sub(run, scale(n, dot(run, n))))
  return { reach, dig, n, mm: s ? Math.abs(s.mm) : Infinity, cos: s ? Math.abs(dot(tan, s.run)) : 0 }
}

describe('握法（選球時看得出來的差別）', () => {
  it('每根手指都碰得到該放的地方，關節不穿進球裡', () => {
    for (const g of GRIPS) {
      for (const f of FINGERS) {
        const r = finger(g, f)
        expect(r.reach, `${g.key} ${f} 指尖差`).toBeLessThan(2.5)
        expect(r.dig, `${g.key} ${f} 穿進球裡`).toBeLessThan(2.5)
      }
    }
  })

  it('四縫線：食指、中指的指尖扣在縫線上，手指橫跨縫線', () => {
    const g = gripByKey('four')
    for (const f of ['index', 'middle'] as const) {
      const r = finger(g, f)
      expect(r.mm, f).toBeLessThan(6)
      expect(r.cos, f).toBeLessThan(0.4)
    }
  })

  it('二縫線：食指、中指各順著一條縫線（兩條不同的縫線）', () => {
    const g = gripByKey('two')
    const a = finger(g, 'index')
    const b = finger(g, 'middle')
    for (const r of [a, b]) {
      expect(r.mm).toBeLessThan(6)
      expect(r.cos).toBeGreaterThan(0.8)
    }
    // 兩個指尖分開一指寬以上：壓的是兩條縫線，不是同一條
    expect(len(sub(a.n, b.n)) * (BALL_R + 0.0085) * 1000).toBeGreaterThan(18)
  })

  it('曲球：中指順著縫線', () => {
    const r = finger(gripByKey('curve'), 'middle')
    expect(r.mm).toBeLessThan(3)
    expect(r.cos).toBeGreaterThan(0.9)
  })

  it('滑球：兩根手指併攏偏到球的外側（小指那側），中指順著外側的縫線', () => {
    const g = gripByKey('slider')
    const r = finger(g, 'middle')
    expect(r.mm).toBeLessThan(4)
    expect(r.cos).toBeGreaterThan(0.8)
    const off = (k: Grip) => (finger(k, 'index').n[0] + finger(k, 'middle').n[0]) / 2
    expect(off(g)).toBeGreaterThan(off(gripByKey('four')) + 0.1)
  })

  it('變速球：中指、無名指橫跨縫線；食指和大拇指在球的側面碰在一起（OK 圈）；球握得比較深', () => {
    const g = gripByKey('change')
    for (const f of ['middle', 'ring'] as const) {
      const r = finger(g, f)
      expect(r.mm, f).toBeLessThan(3)
      expect(r.cos, f).toBeLessThan(0.4)
    }
    const p = gripPoses(g)
    const gap = len(sub(p.index.pts[3], p.thumb.pts[3])) * 1000
    expect(gap).toBeLessThan(22) // 兩個指尖的中心：差不多是兩根手指的粗細，碰在一起
    expect(p.index.pts[3][0]).toBeLessThan(g.ball[0] - 0.03) // 在食指那側
    expect(g.ball[2]).toBeLessThan(gripByKey('four').ball[2]) // 離掌心比較近
  })

  it('換握法：手指平順地滑過去，不會一格跳很多、不會穿進球裡', () => {
    const N = 50
    for (const from of GRIPS) {
      for (const to of GRIPS) {
        if (from === to) continue
        let prev: ReturnType<typeof handPoses> | null = null
        for (let i = 0; i <= N; i++) {
          const mix = i / N
          const p = handPoses({ from, to, mix, lift: 1, release: null, flick: 0 })
          const ball: V3 = lerp(from.ball, to.ball, mix)
          for (const f of FINGERS) {
            if (prev) {
              const a = p[f].pose
              const b = prev[f].pose
              const jump = Math.max(Math.abs(a.abd - b.abd), ...a.a.map((x, k) => Math.abs(x - b.a[k])))
              expect((jump * 180) / Math.PI, `${from.key}→${to.key} ${f} mix ${mix}`).toBeLessThan(8)
            }
            for (const q of p[f].pts.slice(1)) {
              expect((BALL_R + 0.0085 - len(sub(q, ball))) * 1000, `${from.key}→${to.key} ${f} mix ${mix}`).toBeLessThan(3)
            }
          }
          prev = p
        }
      }
    }
  })
})
