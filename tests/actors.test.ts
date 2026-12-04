import { describe, expect, it } from 'vitest'
import {
  BAT_LEN, BAT_SWEET, BATTER_LOOK, batterTrack, CATCHER_LOOK, catcherTrack, GRIP_VIEWS, onBat, P_DELIVERY, P_LAND_D, P_PEAK_D, P_RELEASE_D, PITCHER_LOOK, pitcherPose,
  UMP_LOOK, umpTrack, type GripView,
} from '../src/core/actors'
import { sample } from '../src/core/anim'
import { groundY, Z_PLATE_FRONT } from '../src/core/field'
import { buildFigure, handAxes, PALM_TO_WRIST, skeleton, type Pose } from '../src/core/figure'
import { MAT } from '../src/core/grid'
import { buildHand, gripByKey, type Grip } from '../src/core/hand'
import { Prim } from '../src/core/prims'
import { dist, dot, madd, norm, sub, type V3 } from '../src/core/vec'

/** buildFigure 的部位（group 16 起）：軀幹 16、頭 17、右手臂 18、左手臂 19、右腿 20、左腿 21 */
const PART: Record<number, string> = { 16: '軀幹', 17: '頭', 20: '右腿', 21: '左腿' }
const STEP = 0.008

/**
 * 投手拿球的右手（五根手指、球）和前臂，最深穿進身體多少（公尺）：手裡每隔 8 公釐取一點，看它在身體表面下多深。
 * 前臂只看靠手腕的 85%（靠手肘那頭本來就跟上臂接在一起）
 */
function deepest(w: number, view: GripView, grip: Grip): { d: number; part: string } {
  const pose = pitcherPose(w, view)
  const prims: Prim[] = []
  const sk = buildFigure(pose, PITCHER_LOOK, { group: 16, noHandR: true }, prims)
  const body = prims.filter((p) => PART[p.group] !== undefined)
  const hand: Prim[] = []
  const st = { from: grip, to: grip, mix: 1, lift: 0, release: null, flick: 0 }
  buildHand(pose.handR, handAxes(pose.handUpR, pose.handFwdR, 1), st, 23, hand, w < P_DELIVERY + P_RELEASE_D)
  hand.push(Prim.cone(madd(sk.elbowR, sub(sk.wristR, sk.elbowR), 0.15), sk.wristR, 0.041, 0.03, { mat: 0, group: 0 }))
  let d = 0
  let part = ''
  for (const a of hand) {
    const near = body.filter((q) => dist([a.bcx, a.bcy, a.bcz], [q.bcx, q.bcy, q.bcz]) < a.br + q.br)
    if (near.length === 0) continue
    const R = a.br
    for (let x = a.bcx - R; x <= a.bcx + R; x += STEP) {
      for (let y = a.bcy - R; y <= a.bcy + R; y += STEP) {
        for (let z = a.bcz - R; z <= a.bcz + R; z += STEP) {
          if (a.sdf(x, y, z) > 0) continue
          for (const q of near) {
            const k = -q.sdf(x, y, z)
            if (k > d) {
              d = k
              part = PART[q.group]
            }
          }
        }
      }
    }
  }
  return { d, part }
}

describe('投手的動作', () => {
  it('拿球的右手、球、前臂不會穿過身體和大腿：兩種拍法的選球（藏到後腰再拿回胸前、拿到胸前看），整個投球動作', () => {
    // 球握得最淺、最深的兩種
    for (const grip of [gripByKey('four'), gripByKey('change')]) {
      for (const view of GRIP_VIEWS) {
        for (let w = 0; w <= P_DELIVERY + 2.6; w += 0.02) {
          const { d, part } = deepest(w, view, grip)
          expect(d * 1000, `${view} ${grip.key} w=${w.toFixed(2)} 穿進${part}（公釐）`).toBeLessThan(4)
        }
      }
    }
  })

  it('腳都踩得到：整個動作腳踝都碰得到腳要去的地方（構不到的話腳會浮起來、腿被拉得打直）', () => {
    for (const view of GRIP_VIEWS) {
      for (let w = 0; w <= P_DELIVERY + 2.7; w += 0.01) {
        const p = pitcherPose(w, view)
        const sk = skeleton(p, PITCHER_LOOK.build)
        expect(dist(sk.ankleR, p.footR) * 1000, `${view} w=${w.toFixed(2)} 右腳（公釐）`).toBeLessThan(5)
        expect(dist(sk.ankleL, p.footL) * 1000, `${view} w=${w.toFixed(2)} 左腳（公釐）`).toBeLessThan(5)
      }
    }
  })

  it('手套不會穿進身體和腿（收手套是收到胸前、在身體外面）', () => {
    for (const view of GRIP_VIEWS) {
      for (let w = 0; w <= P_DELIVERY + 2.6; w += 0.04) {
        const prims: Prim[] = []
        buildFigure(pitcherPose(w, view), PITCHER_LOOK, { group: 16 }, prims)
        // 手套是好幾個形狀（手掌、四根手指、大拇指、網子），每一個都要看
        const gloves = prims.filter((q) => q.group === 22)
        expect(gloves.length).toBeGreaterThan(1)
        let d = 0
        const S = 0.01
        for (const gl of gloves) {
          const near = prims.filter((q) => PART[q.group] !== undefined && dist([q.bcx, q.bcy, q.bcz], [gl.bcx, gl.bcy, gl.bcz]) < q.br + gl.br)
          if (near.length === 0) continue
          for (let x = gl.bcx - gl.br; x <= gl.bcx + gl.br; x += S) {
            for (let y = gl.bcy - gl.br; y <= gl.bcy + gl.br; y += S) {
              for (let z = gl.bcz - gl.br; z <= gl.bcz + gl.br; z += S) {
                if (gl.sdf(x, y, z) > 0) continue
                for (const q of near) d = Math.max(d, -q.sdf(x, y, z))
              }
            }
          }
        }
        expect(d * 1000, `${view} w=${w.toFixed(2)}（公釐）`).toBeLessThan(5)
      }
    }
  })

  it('投球動作的關節角度跟投球生物力學研究量到的差不多', () => {
    const H = 1.91 // 投手的身高（赤腳）
    const deg = (r: number): number => (r * 180) / Math.PI
    const bend = (a: V3, b: V3, c: V3): number => 180 - deg(Math.acos(dot(sub(a, b), sub(c, b)) / dist(a, b) / dist(c, b)))
    const unit = (v: V3): V3 => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l] }
    /** 右肩的角度（相對胸口）：外展、水平外展（往背後為正）、外旋（前臂朝前 0、朝上 90、朝後 180） */
    const shoulderR = (sk: ReturnType<typeof skeleton>) => {
      const B = sk.chest
      const loc = (v: V3): V3 => unit([dot(v, B.x), dot(v, B.y), dot(v, B.z)])
      const u = loc(sub(sk.elbowR, sk.shoulderR))
      const f = loc(sub(sk.wristR, sk.elbowR))
      const a = unit(madd([0, 0, 1], u, -u[2]))
      const b: V3 = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]]
      const fp = madd(f, u, -dot(f, u))
      return { abd: deg(Math.acos(-u[1])), hab: deg(Math.atan2(-u[2], u[0])), er: deg(Math.atan2(dot(fp, b), dot(fp, a))) }
    }
    const at = (dt: number) => {
      const p = pitcherPose(P_DELIVERY + dt)
      const sk = skeleton(p, PITCHER_LOOK.build)
      const y = sk.chest.y
      return {
        p, sk,
        frontKnee: bend(sk.hipL, sk.kneeL, sk.ankleL),
        backKnee: bend(sk.hipR, sk.kneeR, sk.ankleR),
        elbow: bend(sk.shoulderR, sk.elbowR, sk.wristR),
        arm: shoulderR(sk),
        trunkFwd: deg(Math.atan2(y[2], y[1])), // 上身往本壘倒幾度
        trunkSide: deg(Math.atan2(-y[0], y[1])), // 上身往手套那側（面向本壘的左邊）倒幾度
        pelvisOpen: 90 - deg(Math.atan2(sk.pelvis.z[0], sk.pelvis.z[2])), // 骨盆從側身往本壘轉了幾度
        chestOpen: 90 - deg(Math.atan2(sk.chest.z[0], sk.chest.z[2])),
        above: (q: V3) => q[1] - groundY(q[0], q[2]),
      }
    }
    // 抬腿到最高點：上身往二壘那側多轉 15～40 度（蓄力；大谷翔平的中外野慢動作看得到胸前的字）
    const peak = at(P_PEAK_D)
    expect(peak.chestOpen).toBeGreaterThan(-40)
    expect(peak.chestOpen).toBeLessThan(-15)
    // 跨步：兩手分開之後，拿球的上臂在肩膀那條線上或後面（往下、往後甩），不會跑到胸口前面；手套往本壘那邊伸
    for (const dt of [1.5, 1.58, 1.64, 1.7, P_LAND_D]) {
      const s = at(dt)
      expect(s.arm.hab, `D+${dt} 投球手的水平外展`).toBeGreaterThan(0)
      expect(s.p.handL[2] - s.sk.shoulderL[2], `D+${dt} 手套在左肩前面多少（往本壘）`).toBeGreaterThan(0.1)
    }
    // 看暗號：站著，膝蓋微彎，不是半蹲
    const stand = at(-4)
    expect(stand.frontKnee).toBeGreaterThan(5)
    expect(stand.frontKnee).toBeLessThan(25)
    expect(stand.backKnee).toBeLessThan(25)
    // 前腳落地：跨步約身高的 78～87%（職業投手），前膝彎 45 度上下；骨盆先往本壘開、肩膀還關著（差 30～60 度）；
    // 手肘跟肩膀差不多高、前臂立起來
    const fc = at(P_LAND_D)
    const stride = (fc.sk.ankleL[2] - fc.sk.ankleR[2]) / H
    expect(stride).toBeGreaterThan(0.78)
    expect(stride).toBeLessThan(0.9)
    expect(fc.frontKnee).toBeGreaterThan(35)
    expect(fc.frontKnee).toBeLessThan(60)
    expect(fc.pelvisOpen - fc.chestOpen).toBeGreaterThan(25)
    expect(fc.pelvisOpen - fc.chestOpen).toBeLessThan(60)
    expect(dot(sub(fc.sk.elbowR, fc.sk.shoulderR), fc.sk.chest.y)).toBeGreaterThan(-0.03)
    expect(fc.sk.wristR[1]).toBeGreaterThan(fc.sk.elbowR[1] + 0.2)
    // 前腳落在後腳稍微靠三壘那側（closed，0～15 公分），不是往一壘那側開出去
    expect(fc.sk.ankleL[0] - fc.sk.ankleR[0]).toBeGreaterThan(0)
    expect(fc.sk.ankleL[0] - fc.sk.ankleR[0]).toBeLessThan(0.15)
    // 拿球的手臂：外展 90 度上下、在肩膀那條線後面一點（水平外展 10～35 度）、前臂往上立起來（外旋 30～80 度）
    expect(fc.arm.abd).toBeGreaterThan(80)
    expect(fc.arm.abd).toBeLessThan(100)
    expect(fc.arm.hab).toBeGreaterThan(10)
    expect(fc.arm.hab).toBeLessThan(35)
    expect(fc.arm.er).toBeGreaterThan(30)
    expect(fc.arm.er).toBeLessThan(80)
    // 手臂往後倒到底（最大外旋）：165 度上下
    let mer = 0
    for (let dt = P_LAND_D; dt <= P_RELEASE_D; dt += 0.005) mer = Math.max(mer, at(dt).arm.er)
    expect(mer).toBeGreaterThan(155)
    expect(mer).toBeLessThan(185)
    // 放球：前腳撐住（膝蓋 30～50 度，不是整個人蹲下去）、上身往前倒 30～45 度、手肘還留一點彎；
    // 放球點離地 1.5～1.75 公尺、在投手板前面 1.8～2 公尺
    const rel = at(P_RELEASE_D)
    expect(rel.frontKnee).toBeGreaterThan(30)
    expect(rel.frontKnee).toBeLessThan(50)
    expect(rel.trunkFwd).toBeGreaterThan(30)
    expect(rel.trunkFwd).toBeLessThan(45)
    expect(rel.elbow).toBeGreaterThan(12)
    expect(rel.elbow).toBeLessThan(35)
    // 手臂外展 90～110 度、上身往手套那側倒 15～30 度
    expect(rel.arm.abd).toBeGreaterThan(90)
    expect(rel.arm.abd).toBeLessThan(110)
    expect(rel.trunkSide).toBeGreaterThan(15)
    expect(rel.trunkSide).toBeLessThan(30)
    expect(rel.above(rel.p.handR)).toBeGreaterThan(1.5)
    expect(rel.above(rel.p.handR)).toBeLessThan(1.75)
    expect(rel.p.handR[2]).toBeGreaterThan(1.8)
    expect(rel.p.handR[2]).toBeLessThan(2.0)
    // 跟進：上身往前壓、後腳往後上方彈起來（不是跪下去）
    const ft = at(2.1)
    expect(ft.trunkFwd).toBeGreaterThan(50)
    expect(ft.above(ft.sk.ankleR)).toBeGreaterThan(0.4)
    expect(ft.frontKnee).toBeLessThan(60)
  })
})

describe('打者、捕手、主審', () => {
  // 跟遊戲裡差不多的時間（球過本壘板、進手套）；打者的手照遊戲裡一樣握在球棒上
  const people: [string, (w: number) => Pose, typeof PITCHER_LOOK][] = [
    ['打者', (w) => onBat(sample(batterTrack(9.354, 0.785), w)), BATTER_LOOK],
    ['捕手', (w) => sample(catcherTrack(9.375, [0.1, 0.8, 18.74]), w), CATCHER_LOOK],
    ['主審', (w) => sample(umpTrack(9.375), w), UMP_LOOK],
  ]
  it('手腳都碰得到要去的地方（構不到的話腳會浮起來、手跟手腕分開）', () => {
    for (const [who, pose, look] of people) {
      for (let w = 0; w <= 12; w += 0.01) {
        const p = pose(w)
        const sk = skeleton(p, look.build)
        const at = `${who} w=${w.toFixed(2)}`
        expect(dist(sk.ankleR, p.footR) * 1000, `${at} 右腳（公釐）`).toBeLessThan(5)
        expect(dist(sk.ankleL, p.footL) * 1000, `${at} 左腳（公釐）`).toBeLessThan(5)
        expect((dist(sk.wristR, p.handR) - PALM_TO_WRIST) * 1000, `${at} 右手（公釐）`).toBeLessThan(5)
        expect((dist(sk.wristL, p.handL) - PALM_TO_WRIST) * 1000, `${at} 左手（公釐）`).toBeLessThan(5)
      }
    }
  })

  it('主審蹲在捕手後面：下巴差不多在捕手頭盔頂端的高度，頭在捕手靠打者那側的肩膀後上方', () => {
    const c = skeleton(people[1][1](9), CATCHER_LOOK.build)
    const u = skeleton(people[2][1](9), UMP_LOOK.build)
    const chin = u.headC[1] - UMP_LOOK.build!.headH
    const helmetTop = c.headC[1] + CATCHER_LOOK.build!.headH + 0.02
    expect(Math.abs(chin - helmetTop)).toBeLessThan(0.08)
    expect(u.headC[0]).toBeGreaterThan(c.headC[0] + 0.1) // 靠打者那側（右打者在 +x）
    expect(u.headC[2] - c.shoulderL[2]).toBeGreaterThan(0.15)
    expect(u.headC[2] - c.shoulderL[2]).toBeLessThan(0.5)
  })
})

describe('打者的揮棒', () => {
  // 遊戲裡球過本壘板的時間、球棒揮過去的高度差不多在這個範圍（曲球最晚、四縫線最早；變速球最低、二縫線最高）
  const S = 9.355
  const deg = (r: number): number => (r * 180) / Math.PI
  const bend = (a: V3, b: V3, c: V3): number => 180 - deg(Math.acos(dot(norm(sub(a, b)), norm(sub(c, b)))))
  /** 面向哪裡（yaw）：0 = 面向捕手 +z，-π/2 = 面向本壘板，-π = 面向投手 */
  const facing = (z: V3): number => Math.atan2(z[0], z[2])
  /** 兩個角度（度）差多少，-180～180 */
  const turn = (a: number, b: number): number => ((((a - b + 180) % 360) + 360) % 360) - 180
  /** 骨盆、上身往投手那邊開了幾度（照 Fortenbaugh 2011：0 = 面向本壘板、90 = 面向投手；轉過 90 度也不會繞回去） */
  const opened = (z: V3): number => deg(Math.atan2(-z[2], -z[0]))
  const at = (batY: number, dt: number) => {
    const bp = sample(batterTrack(S, batY), S + dt)
    const p = onBat(bp)
    return { bp, p, sk: skeleton(p, BATTER_LOOK.build), d: norm(bp.batUp) }
  }

  it('球棒不會穿過自己的身體、頭、手臂（揮棒、收棒、放下來）', () => {
    for (const batY of [0.77, 0.89]) {
      for (let dt = -1; dt <= 2; dt += 0.01) {
        const { bp, p, d } = at(batY, dt)
        const prims: Prim[] = []
        buildFigure(p, BATTER_LOOK, { group: 32, fists: true }, prims)
        let deep = 0
        // 握把上雙手握的地方（離握把底端 22 公分以內）本來就貼著手、前臂，不算
        for (let t = 0.22; t <= BAT_LEN; t += 0.01) {
          const r = t < 0.42 ? 0.0145 + (0.0035 * t) / 0.42 : 0.018 + (0.015 * (t - 0.42)) / 0.44
          const q = madd(bp.bat, d, t)
          for (const b of prims) deep = Math.max(deep, r - b.sdf(q[0], q[1], q[2]))
        }
        expect(deep * 1000, `batY=${batY} dt=${dt.toFixed(2)}（公釐）`).toBeLessThan(5)
      }
    }
  })

  it('手肘彎的角度在揮棒研究量到的範圍裡（後手肘 48～134 度、前手肘 29～97 度，各留一點餘裕）', () => {
    for (const batY of [0.77, 0.89]) {
      for (let dt = -1; dt <= 0.35; dt += 0.01) {
        const { sk } = at(batY, dt)
        expect(bend(sk.shoulderR, sk.elbowR, sk.wristR), `dt=${dt.toFixed(2)} 後手肘`).toBeLessThan(140)
        expect(bend(sk.shoulderL, sk.elbowL, sk.wristL), `dt=${dt.toFixed(2)} 前手肘`).toBeLessThan(125)
      }
    }
  })

  it('前腳著地時骨盆還關著、肩膀關得更多，雙手留在後肩、球棒斜過頭盔', () => {
    const { p, sk, bp, d } = at(0.78, -0.17)
    expect(p.heelL).toBe(0)
    const pelvis = deg(facing(sk.pelvis.z)) + 90 // 正的 = 往捕手那邊關
    const chest = deg(facing(sk.chest.z)) + 90
    expect(pelvis).toBeGreaterThan(-5)
    expect(chest - pelvis).toBeGreaterThan(15) // 扭開
    expect(bp.bat[2]).toBeGreaterThan(sk.headC[2] + 0.15) // 雙手在捕手那側
    expect(deg(Math.acos(d[1]))).toBeGreaterThan(35) // 球棒斜 35 度以上
    expect(d[2]).toBeLessThan(-0.4) // 往投手那邊斜（從正面看越過頭盔）
  })

  it('下揮：骨盆先轉、肩膀跟著，擊球後肩膀追上骨盆（扭開的角度先變大再變小）', () => {
    const open = (dt: number) => {
      const { sk } = at(0.78, dt)
      return { pelvis: opened(sk.pelvis.z), chest: opened(sk.chest.z) }
    }
    const a = open(-0.11)
    const b = open(0)
    const c = open(0.05)
    expect(a.pelvis - a.chest).toBeGreaterThan(25)
    expect(b.pelvis).toBeGreaterThan(a.pelvis + 25)
    expect(b.chest).toBeGreaterThan(a.chest + 15)
    expect(c.chest - b.chest).toBeGreaterThan(c.pelvis - b.pelvis) // 擊球後上身轉得比骨盆快
    expect(c.pelvis - c.chest).toBeLessThan(15)
  })

  it('揮過好球帶：甜蜜點在本壘板前緣附近、高 batY，球棒跟球路差不多垂直、棒頭比手低；前腳撐直、後腳用腳尖轉', () => {
    for (const batY of [0.77, 0.8, 0.89]) {
      const { bp, p, sk, d } = at(batY, 0)
      const sweet = madd(bp.bat, d, BAT_SWEET)
      expect(Math.abs(sweet[1] - batY)).toBeLessThan(0.01)
      expect(Math.abs(sweet[0])).toBeLessThan(0.1) // 本壘板正上方
      expect(Math.abs(sweet[2] - Z_PLATE_FRONT)).toBeLessThan(0.2)
      expect(Math.abs(deg(Math.atan2(d[2], -d[0])))).toBeLessThan(20) // 水平方向跟球路垂直
      expect(d[1]).toBeLessThan(-0.25) // 棒頭比手低
      expect(bend(sk.hipL, sk.kneeL, sk.ankleL)).toBeLessThan(25) // 前膝約 15 度
      expect(bend(sk.hipR, sk.kneeR, sk.ankleR)).toBeGreaterThan(30) // 後膝往下壓
      expect(p.heelR).toBeGreaterThan(0.5) // 後腳跟抬起來
      // 上面的手（右手）掌心朝上、下面的手掌心朝下
      expect(p.handFwdR[1]).toBeGreaterThan(0.5)
      expect(p.handFwdL[1]).toBeLessThan(-0.5)
    }
  })

  it('收棒：骨盆轉向投手，後腳鞋帶朝投手；雙手在左肩前面，球棒繞到背後', () => {
    const { bp, p, sk, d } = at(0.78, 0.35)
    expect(Math.abs(turn(deg(facing(sk.pelvis.z)), -180))).toBeLessThan(15)
    expect(Math.abs(turn(deg(p.footYawR), -180))).toBeLessThan(20)
    const hands = madd(p.handR, sub(p.handL, p.handR), 0.5)
    const mid = madd(sk.shoulderR, sub(sk.shoulderL, sk.shoulderR), 0.5)
    expect(dot(sub(hands, mid), sk.chest.x)).toBeLessThan(-0.05) // 雙手在左半邊
    expect(dot(sub(hands, mid), sk.chest.y)).toBeGreaterThan(0.05) // 比肩膀高
    const end = madd(bp.bat, d, BAT_LEN)
    expect(dot(sub(end, sk.headC), sk.chest.z)).toBeLessThan(-0.2) // 棒頭在背後
  })

  it('預備：站在 Statcast 量到的右打者平均位置（髖中點離本壘板中線 91 公分、z 18.70，兩腳張開約 76 公分），頭轉向投手、沒有歪', () => {
    const { p, sk } = at(0.8, -0.9)
    const hip = madd(sk.hipR, sub(sk.hipL, sk.hipR), 0.5)
    expect(Math.abs(hip[0] - 0.912)).toBeLessThan(0.03)
    expect(Math.abs(hip[2] - 18.7)).toBeLessThan(0.03)
    expect(Math.hypot(p.footR[0] - p.footL[0], p.footR[2] - p.footL[2])).toBeGreaterThan(0.7)
    expect(Math.hypot(p.footR[0] - p.footL[0], p.footR[2] - p.footL[2])).toBeLessThan(0.85)
    const h = sk.head
    const rot = deg(Math.atan2(-h.z[0], -h.z[2])) // 0 = 看投手、90 = 看本壘板
    expect(rot).toBeGreaterThan(15)
    expect(rot).toBeLessThan(40)
    expect(Math.abs(deg(Math.asin(h.x[1])))).toBeLessThan(10) // 頭沒有歪
  })

  it('頭：轉得平順（每 10 毫秒轉不到 6 度）；擊球時低頭看著擊球點；擊球後 0.05 秒頭差不多留在原地', () => {
    for (const batY of [0.77, 0.89]) {
      let prev = at(batY, -1).sk.head.z
      for (let dt = -0.99; dt <= 2; dt += 0.01) {
        const z = at(batY, dt).sk.head.z
        expect(deg(Math.acos(Math.min(1, dot(z, prev)))), `batY=${batY} dt=${dt.toFixed(2)} 頭轉的角度`).toBeLessThan(6)
        prev = z
      }
      const c = at(batY, 0)
      const h = c.sk.head
      const sweet = madd(c.bp.bat, c.d, BAT_SWEET)
      const eye = madd(madd(c.sk.headC, h.z, 0.07), h.y, 0.02)
      expect(deg(Math.acos(dot(h.z, norm(sub(sweet, eye))))), `batY=${batY} 臉朝向擊球點`).toBeLessThan(15)
      expect(deg(Math.asin(-h.z[1])), `batY=${batY} 低頭`).toBeGreaterThan(20)
      const e = at(batY, 0.05)
      expect(dist(c.sk.headC, e.sk.headC), `batY=${batY} 頭移動（公尺）`).toBeLessThan(0.08)
      expect(dist(c.p.handL, e.p.handL), `batY=${batY} 雙手移動（公尺）`).toBeGreaterThan(0.3)
    }
  })

  it('手臂伸直：擊球時前手肘 25 度以內（Escamilla 2009 約 18 度），擊球後 0.04～0.06 秒兩隻手臂都伸直（送出去）', () => {
    for (const batY of [0.77, 0.8, 0.89]) {
      const { sk } = at(batY, 0)
      expect(bend(sk.shoulderL, sk.elbowL, sk.wristL), `batY=${batY} 擊球時前手肘`).toBeLessThan(25)
      for (const dt of [0.04, 0.05, 0.06]) {
        const e = at(batY, dt).sk
        expect(bend(e.shoulderR, e.elbowR, e.wristR), `batY=${batY} dt=${dt} 後手肘`).toBeLessThan(25)
        expect(bend(e.shoulderL, e.elbowL, e.wristL), `batY=${batY} dt=${dt} 前手肘`).toBeLessThan(25)
      }
    }
  })

  it('擊球點在本壘板前緣前面約 10 公分（Statcast 平均 3.8 吋）；擊球時骨盆開約 74 度、上身約 64 度（Fortenbaugh 2011）', () => {
    for (const batY of [0.77, 0.8, 0.89]) {
      const { bp, sk, d } = at(batY, 0)
      const sweet = madd(bp.bat, d, BAT_SWEET)
      expect(Math.abs(Z_PLATE_FRONT - sweet[2] - 0.1), `batY=${batY} 擊球點`).toBeLessThan(0.02)
      expect(Math.abs(opened(sk.pelvis.z) - 74), `batY=${batY} 骨盆`).toBeLessThan(10)
      expect(Math.abs(opened(sk.chest.z) - 64), `batY=${batY} 上身`).toBeLessThan(10)
    }
  })
})

describe('打者的頭盔（對照戴著打擊頭盔的照片）', () => {
  /** 從臉的正前方，在頭的座標 (x, y) 的地方往臉看，先碰到什麼材質 */
  const seen = (dt: number, x: number, y: number): number => {
    const p = onBat(sample(batterTrack(9.355, 0.8), 9.355 + dt))
    const sk = skeleton(p, BATTER_LOOK.build)
    const h = sk.head
    const prims: Prim[] = []
    buildFigure(p, BATTER_LOOK, { group: 32, fists: true }, prims)
    const o = madd(madd(madd(sk.headC, h.x, x), h.y, y), h.z, 1)
    let best = Infinity
    let mat = -1
    for (const q of prims) {
      const t = q.hit(o[0], o[1], o[2], -h.z[0], -h.z[1], -h.z[2])
      if (t > 0 && t < best) {
        best = t
        mat = q.mat
      }
    }
    return mat
  }
  it('帽簷在眉毛上面：眼睛、鼻子、嘴巴露出來（從正面看打到臉），額頭被頭盔蓋住', () => {
    for (const dt of [-0.9, -0.2, 0]) {
      for (const x of [-0.032, 0, 0.032]) expect(seen(dt, x, 0), `dt=${dt} 眼睛的高度 x=${x}`).toBe(MAT.SKIN)
      expect(seen(dt, 0, -0.05), `dt=${dt} 鼻子下面`).toBe(MAT.SKIN)
      expect(seen(dt, 0, 0.06), `dt=${dt} 額頭`).toBe(MAT.HELMET)
    }
  })
})
