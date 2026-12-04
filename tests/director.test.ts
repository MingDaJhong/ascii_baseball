import { describe, expect, it } from 'vitest'
import { P_DELIVERY, pitcherPose } from '../src/core/actors'
import { Camera, P } from '../src/core/camera'
import { direct, makeCast } from '../src/core/director'
import { Z_BACK } from '../src/core/field'
import { handAxes } from '../src/core/figure'
import { MAT } from '../src/core/grid'
import { GRIPS, gripByKey, gripPoses, type Grip } from '../src/core/hand'
import { makePlan } from '../src/core/pitch'
import { render } from '../src/core/raycast'
import { add, dist, madd, norm, sub, toLocal, toWorld, type V3 } from '../src/core/vec'

/** S2 握球特寫（投手視角）的一格：鏡頭、場上的東西 */
function grip(from: Grip, to: Grip, w: number, W = 64, H = 24) {
  const plan = makePlan(from, to, 'pov')
  const cam = new Camera()
  const cut = direct(plan, makeCast(plan), w, cam, W, H, 0)
  expect(cut.shot.id).toBe(2)
  return { plan, cam, cut }
}

const S2_TIMES = [3.0, 3.9, 4.3, 4.55, 4.8, 5.3, 6.2]

/** 畫面上每一格是什麼材質 */
function mats(from: Grip, to: Grip, w: number, W: number, H: number): number[] {
  const { cam, cut } = grip(from, to, w, W, H)
  return Array.from(render(cam, cut.world, false).mat, (m) => m & 0x7f)
}

describe('握球特寫：投手視角（投手低頭看胸前的球，看到的是手背）', () => {
  it('手背朝鏡頭：眼睛在手背、大拇指那側（不是掌心那側）', () => {
    for (const g of GRIPS) {
      for (const w of S2_TIMES) {
        const { cam } = grip(g, g, w)
        const pose = pitcherPose(w, 'pov')
        const hb = handAxes(pose.handUpR, pose.handFwdR, 1)
        const ball = add(pose.handR, toWorld(hb, g.ball))
        const [x, , z] = toLocal(hb, norm(sub([cam.ox, cam.oy, cam.oz], ball)))
        expect(z, `${g.key} w=${w} 鏡頭在手背那側`).toBeLessThan(-0.4)
        expect(x, `${g.key} w=${w} 偏大拇指那側`).toBeLessThan(-0.3)
      }
    }
  })

  it('球沒有被手指擋住：每種握法都看得到球和縫線（變速球握得深，露得最少）', () => {
    for (const [W, H, ball, seam] of [[64, 26, 45, 10], [40, 40, 30, 6]]) {
      for (const g of GRIPS) {
        for (const w of [3.0, 4.5, 6.2]) {
          const m = mats(g, g, w, W, H)
          expect(m.filter((k) => k === MAT.BALL).length, `${g.key} ${W}x${H} w=${w} 球`).toBeGreaterThan(ball)
          expect(m.filter((k) => k === MAT.SEAM).length, `${g.key} ${W}x${H} w=${w} 縫線`).toBeGreaterThan(seam)
        }
      }
    }
  })

  it('不看字也分得出是哪一種球：兩兩比較，縫線在畫面上的位置有一大半不一樣', () => {
    const seams = GRIPS.map((g) => new Set(mats(g, g, 4.5, 64, 26).flatMap((k, i) => (k === MAT.SEAM ? [i] : []))))
    for (let i = 0; i < GRIPS.length; i++) {
      for (let j = i + 1; j < GRIPS.length; j++) {
        const both = [...seams[i]].filter((k) => seams[j].has(k)).length
        const diff = 1 - both / (seams[i].size + seams[j].size - both)
        expect(diff, `${GRIPS[i].key} / ${GRIPS[j].key}`).toBeGreaterThan(0.6)
      }
    }
  })

  it('手是正的：鏡頭不轉，畫面上手腕在下、指尖在上', () => {
    for (const g of GRIPS) {
      for (const w of [3.0, 4.5, 6.2]) {
        const { cam } = grip(g, g, w)
        expect(Math.abs(cam.ry), `${g.key} 鏡頭沒有歪`).toBeLessThan(1e-9)
        const pose = pitcherPose(w, 'pov')
        const hb = handAxes(pose.handUpR, pose.handFwdR, 1)
        const at = (p: V3): [number, number] => {
          expect(cam.project(p[0], p[1], p[2])).toBe(true)
          return [P[0] / 2, P[1]] // 欄的寬度是列的一半：換成一樣的單位
        }
        const wrist = at(madd(pose.handR, hb.y, -0.055))
        const tip = at(add(pose.handR, toWorld(hb, gripPoses(g).middle.pts[3])))
        const dx = tip[0] - wrist[0]
        const up = wrist[1] - tip[1]
        expect(up, `${g.key} 指尖在手腕上面`).toBeGreaterThan(0)
        expect((Math.atan2(Math.abs(dx), up) * 180) / Math.PI, `${g.key} 手指差不多是直的`).toBeLessThan(35)
      }
    }
  })

  it('背景單純：球和手後面沒有球衣（白色的球衣會跟球搶戲；正面的拍法後面是褲子）', () => {
    const jersey = (view: 'pov' | 'front', g: Grip, w: number, W: number, H: number): number => {
      const plan = makePlan(g, g, view)
      const cam = new Camera()
      const grid = render(cam, direct(plan, makeCast(plan), w, cam, W, H, 0).world, false)
      let n = 0
      for (let k = 0; k < grid.mat.length; k++) if ((grid.mat[k] & 0x7f) === MAT.JERSEY) n++
      return n / grid.mat.length
    }
    for (const g of GRIPS) {
      for (const [W, H] of [[64, 24], [40, 40]]) {
        for (const w of [3.0, 4.5, 6.2]) expect(jersey('pov', g, w, W, H), `${g.key} ${W}x${H} w=${w}`).toBe(0)
      }
    }
    expect(jersey('front', gripByKey('four'), 5.9, 64, 24)).toBeGreaterThan(0.2)
  })

  it('手套張開在球的後面：換握法、兩隻手微微晃的時候也不會碰到手、球、右手臂（至少留 2 公釐）', () => {
    const pairs: [string, string][] = [['four', 'four'], ['two', 'two'], ['curve', 'curve'], ['slider', 'slider'], ['change', 'change'],
      ['four', 'change'], ['change', 'two'], ['two', 'slider'], ['slider', 'curve']]
    const S = 0.005
    const M = 0.002 // 兩邊都往外長 2 公釐再看有沒有碰到
    for (const [a, b] of pairs) {
      for (const w of S2_TIMES) {
        const { cut } = grip(gripByKey(a), gripByKey(b), w, 40, 20)
        const prims = cut.world.prims
        // 手套是好幾個形狀（手掌、四根手指、大拇指、網子），每一個都要看
        const gloves = prims.filter((p) => p.mat === MAT.GLOVE)
        expect(gloves.length).toBeGreaterThan(1)
        // 投手的右手臂（群組 16 + 2）、特寫的手和球（16 + 7 起，球是 16 + 8）
        const hand = prims.filter((p) => p.group === 18 || (p.group >= 23 && p.group < 31))
        let worst = 0
        for (const glove of gloves) {
          const near = hand.filter((p) => dist([p.bcx, p.bcy, p.bcz], [glove.bcx, glove.bcy, glove.bcz]) < p.br + glove.br + 2 * M)
          if (near.length === 0) continue
          for (let x = glove.bcx - glove.br; x <= glove.bcx + glove.br; x += S) {
            for (let y = glove.bcy - glove.br; y <= glove.bcy + glove.br; y += S) {
              for (let z = glove.bcz - glove.br; z <= glove.bcz + glove.br; z += S) {
                const dg = glove.sdf(x, y, z)
                if (dg > M) continue
                for (const p of near) {
                  const dh = p.sdf(x, y, z)
                  if (dh < M) worst = Math.max(worst, Math.min(M - dg, M - dh))
                }
              }
            }
          }
        }
        expect(worst * 1000, `${a}→${b} w=${w} 手套跟手重疊（公釐）`).toBe(0)
      }
    }
  })

  it('開始投球之後兩種拍法一模一樣（放球點、球路不受影響）', () => {
    for (let w = P_DELIVERY + 0.35; w < P_DELIVERY + 3.5; w += 0.25) expect(pitcherPose(w, 'pov')).toEqual(pitcherPose(w, 'front'))
    for (const g of GRIPS) {
      const a = makePlan(GRIPS[0], g, 'pov')
      const b = makePlan(GRIPS[0], g, 'front')
      expect(a.release).toEqual(b.release)
      expect(a.wCatch).toBe(b.wCatch)
    }
  })
})

describe('S5、S6 跟著球的鏡頭', () => {
  it('景深：球、打者、捕手、主審、投手都在景深裡（清楚、有描邊），本壘後方的護牆、觀眾席在景深外（變暗）', () => {
    for (const g of GRIPS) {
      const plan = makePlan(GRIPS[0], g)
      const cast = makeCast(plan)
      for (const dt of [-0.3, 0, 0.5]) {
        const cam = new Camera()
        const cut = direct(plan, cast, plan.wCross + dt, cam, 160, 54, 0)
        expect([5, 6]).toContain(cut.shot.id)
        const eye: V3 = [cam.ox, cam.oy, cam.oz]
        const far = Math.max(...cut.world.prims.map((q) => dist(eye, [q.bcx, q.bcy, q.bcz]) + q.br))
        expect(cut.world.focus, `${g.key} dt=${dt}`).toBeGreaterThan(far)
        expect(cut.world.focus, `${g.key} dt=${dt}`).toBeLessThan(Z_BACK - cam.oz)
      }
    }
  })
})
