/**
 * 特寫用的右手：手掌、五根手指、握著的球。握法（Grip）決定指尖放在球的哪裡、縫線朝哪裡，
 * 之後做遊戲的「選球」就是換握法：每種球握的縫線位置不一樣，不看字也分得出是哪一種球。
 *
 * 手的座標（core/figure.ts 的 handAxes()）：
 *   x 往小指那側、y 手指伸直的方向、z 掌心朝向（球在掌心前面）
 *
 * 手指是真的關節：每一節長度固定（成年男性的手，稍微粗一點：ASCII 一格很大，照真的比例反而顯得細），只在關節彎。
 * 每種握法給指尖要碰到球的哪裡，用反向運動學（IK）算關節各彎多少：第三節跟著第二節彎（真的手指是連動的），
 * 第一節彎多少用試的，挑「手指不穿進球裡、彎得最自然」的那個。
 * （第一版讓手指沿著球面整條繞過去，長度會伸縮、整根是一條平滑的弧，看起來像觸手、像機器爪子。）
 *
 * 球的方向也不是手調角度：每種握法說「縫線上哪一點要在哪根手指底下、縫線往哪裡走」（Grip.seat），
 * 從縫線的式子（core/ball.ts）直接算出來，所以四縫線的指尖一定扣在縫線上、二縫線的手指一定順著兩條縫線。
 *
 * 換握法（選球）：指尖只離開球面 1.5 公釐、球在手裡轉到新的方向、手指從原本的姿勢平順地滑到新的位置再握緊；
 * 不會整隻手張開（見 handPoses()）。
 */
import { BALL_R, ballPrim, SEAM, seamAt } from './ball'
import { Blend } from './blend'
import { MAT } from './grid'
import { N, Prim, SHADE, type TexFn } from './prims'
import { add, clamp, cross, dot, lerp, lerp1, madd, norm, scale, sub, toWorld, type Basis, type V3 } from './vec'

export type FingerName = 'index' | 'middle' | 'ring' | 'pinky' | 'thumb'
export const FINGERS: FingerName[] = ['index', 'middle', 'ring', 'pinky', 'thumb']

/** 一根手指（或大拇指）的骨架 */
interface Digit {
  /** 第一個關節：手指是指根（MCP），大拇指是手腕旁邊的掌骨根部（CMC，藏在大拇指根部的肉裡） */
  base: V3
  /** 三節的長度（手指：近節、中節、遠節；大拇指：掌骨、近節、遠節） */
  lens: [number, number, number]
  /** 粗細（半徑）：第一個關節、第二、第三、指尖 */
  r: [number, number, number, number]
  /** 伸直時指向哪裡（y）、往哪裡彎（z，彎向掌心那一面，跟 y 垂直） */
  y: V3
  z: V3
  /** 往兩側擺的範圍（弧度，正的往 y × z 那一側；手指是往小指那側） */
  abd: [number, number]
  /** 第一個關節彎的範圍、最自然的角度（IK 在範圍裡挑） */
  f1: [number, number, number]
  /** 第三個關節跟著第二個關節彎多少（真的手指 DIP 大約是 PIP 的 2/3） */
  couple: number
}

const splay = (a: number): V3 => [Math.sin(a), Math.cos(a), 0]
const Z: V3 = [0, 0, 1]
/** 大拇指：伸直時往上、往食指那側、往掌心前面斜出去；彎的時候指腹朝球（往上、往小指、往後） */
const THUMB_Y = norm([-0.25, 0.55, 0.8])
const THUMB_Z = (() => {
  const a: V3 = [0.45, 0.6, -0.65]
  return norm(sub(a, scale(THUMB_Y, dot(a, THUMB_Y))))
})()

const DIGITS: Record<FingerName, Digit> = {
  index: { base: [-0.0265, 0.047, 0.004], lens: [0.039, 0.0225, 0.017], r: [0.0104, 0.0098, 0.0092, 0.0087], y: splay(-0.06), z: Z, abd: [-0.35, 0.25], f1: [-0.15, 1.5, 0.45], couple: 0.7 },
  middle: { base: [-0.0065, 0.0505, 0.004], lens: [0.0425, 0.026, 0.018], r: [0.0107, 0.0101, 0.0095, 0.009], y: splay(0), z: Z, abd: [-0.3, 0.3], f1: [-0.15, 1.5, 0.45], couple: 0.7 },
  ring: { base: [0.0125, 0.048, 0.004], lens: [0.04, 0.0245, 0.017], r: [0.0101, 0.0096, 0.009, 0.0085], y: splay(0.06), z: Z, abd: [-0.25, 0.5], f1: [-0.15, 1.6, 0.6], couple: 0.7 },
  pinky: { base: [0.0295, 0.0405, 0.004], lens: [0.032, 0.019, 0.0155], r: [0.0091, 0.0086, 0.0081, 0.0076], y: splay(0.14), z: Z, abd: [-0.2, 0.6], f1: [-0.15, 1.6, 0.7], couple: 0.7 },
  // 大拇指照照片量的比例（近節、遠節大約是食指的 1.1 倍粗）：原本粗兩成，打直的時候像一根香腸
  thumb: { base: [-0.019, -0.036, 0.003], lens: [0.041, 0.031, 0.0235], r: [0.0165, 0.0114, 0.0106, 0.0096], y: THUMB_Y, z: THUMB_Z, abd: [-0.7, 0.7], f1: [-0.6, 1.0, 0.1], couple: 0.8 },
}

/** 縫線對到手上：球自己的座標裡的 ball 點，放在手的 at 方向（從球心看）；球在那一點沿 along 的方向，朝手的 to 方向 */
interface Seat {
  ball: V3
  along: V3
  at: V3
  /** 不給就是「手指從後面繞過球頂往前」的方向 */
  to?: V3
}

/** 一種握法 */
export interface Grip {
  key: string
  name: string // 中文名稱
  en: string // 英文（畫面上的小字）
  /** 握法的重點（給之後的選球畫面用） */
  how: string
  /** 球心（手的座標）：速球放在指尖上、跟掌心之間留空隙；變速球塞深一點 */
  ball: V3
  /** 縫線放在哪根手指底下 */
  seat: Seat
  /** 每根手指的指尖：從球心往哪個方向（手的座標，會正規化） */
  tips: Record<FingerName, V3>
  /** 投出去的球：初速（公尺／秒）、球速顯示（mph） */
  speed: number
  mph: number
  /** 轉速（每秒幾圈）、轉軸（世界座標，往本壘飛的時候）：四縫線是往後轉（上旋的反方向） */
  spin: number
  spinAxis: V3
  /** 除了重力以外的加速度（公尺／秒²，旋轉造成的馬格努斯力）：x 往三壘側、y 往上 */
  breakX: number
  breakY: number
}

// ── 縫線上的幾個地標（球自己的座標；縫線是球面跟 y = −5xz 的交線，見 core/ball.ts） ──
/** 縫線穿過赤道的地方（四個之一）：這裡的縫線幾乎是南北走向 */
const CROSS: V3 = [0, 0, 1]
/** CROSS 那裡縫線的走向 */
const CROSS_RUN: V3 = norm([1, -5, 0])
/** 兩條縫線靠最近的地方（二縫線的手指放這裡）的正中間，兩條縫線都往 NARROW_RUN 走，往左右各 35 度 */
const NARROW: V3 = [0, 1, 0]
const NARROW_RUN: V3 = norm([1, 0, 1])
/** 縫線轉彎的頂點（二縫線那兩條其中一條）：這裡縫線往 NARROW_RUN 走 */
const TURN: V3 = norm([Math.SQRT1_2 * 0.5735, 0.8192, -Math.SQRT1_2 * 0.5735])

const d = (x: number, y: number, z: number): V3 => norm([x, y, z])
/** 從球頂往前（指尖那邊）φ 度、往小指那側 s（-1～1） */
const top = (phi: number, s = 0): V3 => {
  const a = (phi * Math.PI) / 180
  const c = Math.sqrt(1 - s * s)
  return [s, c * Math.cos(a), c * Math.sin(a)]
}
/** 球在食指那側：從正側面往前（往掌心外）轉 az 度、往上 el 度 */
const side = (az: number, el: number): V3 => {
  const a = (az * Math.PI) / 180
  const e = (el * Math.PI) / 180
  return [-Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)]
}
/** 兩個方向的正中間 */
const mid = (a: V3, b: V3): V3 => norm(add(norm(a), norm(b)))

const FOUR_TIPS = { index: top(8, -0.27), middle: top(14, 0.25) }
const TWO_TIPS = { index: top(8, -0.5), middle: top(14, 0.48) }
const CURVE_TIPS = { index: top(8, -0.1), middle: top(14, 0.17) }
const SLIDER_TIPS = { index: top(6, -0.06), middle: top(12, 0.35) }
const CHANGE_TIPS = { middle: top(14, -0.1), ring: top(10, 0.33) }
/** 速球、曲球、滑球：無名指彎著靠在球的側面（指尖在側面偏前、比球心高一點：指根跟球心差不多高，再低就得彎成鉤子），小指縮在下面 */
const SIDE = { ring: d(0.85, 0.25, 0.45), pinky: d(0.925, -0.342, 0.163) }

export const GRIPS: Grip[] = [
  {
    key: 'four', name: '四縫線速球', en: 'FOUR-SEAM',
    how: '食指、中指橫跨馬蹄形的縫線，指尖扣在縫線上；大拇指在正下方的皮面上',
    ball: [-0.018, 0.05, 0.05],
    seat: { ball: CROSS, along: [1, 0, 0], at: mid(FOUR_TIPS.index, FOUR_TIPS.middle) },
    tips: { ...FOUR_TIPS, ...SIDE, thumb: d(-0.06, -0.9, 0.43) },
    speed: 42.5, mph: 95, spin: 38, spinAxis: [-1, 0, 0], breakX: 0.8, breakY: 4.8,
  },
  {
    key: 'two', name: '二縫線速球', en: 'TWO-SEAM',
    how: '食指、中指順著兩條靠最近的縫線放，各壓一條；大拇指在正下方',
    ball: [-0.018, 0.05, 0.05],
    seat: { ball: NARROW, along: NARROW_RUN, at: mid(top(0, -0.5), top(0, 0.48)) },
    tips: { ...TWO_TIPS, ...SIDE, thumb: d(-0.04, -0.9, 0.43) },
    speed: 41.5, mph: 93, spin: 36, spinAxis: norm([-1, -0.45, 0]), breakX: 4.0, breakY: 2.4,
  },
  {
    key: 'curve', name: '曲球', en: 'CURVEBALL',
    how: '中指順著馬蹄形下緣那條縫線，食指併在旁邊；大拇指扣在後面的縫線上',
    ball: [-0.018, 0.05, 0.05],
    seat: { ball: CROSS, along: CROSS_RUN, at: top(-8, 0.17) },
    tips: { ...CURVE_TIPS, ...SIDE, thumb: d(0.05, -0.93, 0.36) },
    speed: 35.5, mph: 79, spin: 46, spinAxis: norm([1, 0.35, 0]), breakX: -2.6, breakY: -4.6,
  },
  {
    key: 'slider', name: '滑球', en: 'SLIDER',
    how: '食指、中指併攏偏到球的外側，中指壓著外側那條縫線；大拇指在下面偏內側',
    ball: [-0.02, 0.05, 0.05],
    seat: { ball: TURN, along: NARROW_RUN, at: top(-8, 0.35) },
    tips: { ...SLIDER_TIPS, ...SIDE, thumb: d(-0.28, -0.86, 0.42) },
    speed: 38.5, mph: 86, spin: 42, spinAxis: norm([0.3, 1, -0.2]), breakX: -4.6, breakY: -0.6,
  },
  {
    key: 'change', name: '變速球', en: 'CHANGEUP',
    how: '大拇指和食指在側面圍成一個圈（OK 手勢），中指、無名指橫跨縫線；球塞深一點',
    // 球塞深一點、偏小指那側（中指、無名指在球頂，食指在側面）。圈照握法照片（Wikipedia、教學網站，從大拇指那側拍）
    // 和真人的手（低頭看自己比 OK 的手）擺：食指拱起來，中間那個關節（PIP）彎最多、像一個角（PIP 70 度，指根 MCP
    // 40 度左右），指尖壓在大拇指的指尖上；大拇指幾乎是直的（MCP、IP 各微彎 10 度左右），指甲朝外。圈在球的側面偏前、
    // 赤道下面一點，從大拇指那側看是一個圈，圈裡是球。投手低頭看的時候圈是斜的：大拇指貼在食指旁邊，被食指擋住一部分，
    // 指尖靠在食指末節旁邊（真人的手也是這樣）。
    // 試過的：大拇指尖再往後、往下（side(30, -30)）圍不緊，從眼睛看過去圈裡是球後面的手套，像一個破洞；
    // 圈移到球的正側面、大拇指彎多一點（MCP 40 度），投手視角的大拇指往外凸出一塊，反而不像；
    // 食指拱到跟照片一樣彎（PIP 85～90 度），指尖離指根只剩 4 公分多，圈得移到球的正側面，又變成大拇指凸出來；
    // 食指尖高一點（side(22, 10)），跟大拇指尖差半公釐沒碰到，正面拍的時候兩根手指中間透出一條縫
    ball: [0.012, 0.044, 0.04],
    seat: { ball: CROSS, along: [1, 0, 0], at: mid(CHANGE_TIPS.middle, CHANGE_TIPS.ring) },
    tips: { ...CHANGE_TIPS, index: side(22, 8), thumb: side(33, -11), pinky: d(0.9, 0.45, 0.25) },
    speed: 37.5, mph: 84, spin: 30, spinAxis: norm([-1, -0.6, 0]), breakX: 3.0, breakY: 1.0,
  },
]

export function gripByKey(key: string): Grip {
  return GRIPS.find((g) => g.key === key) ?? GRIPS[0]
}

/** 握法的球在手裡的方向（球自己的座標軸，用手的座標表示）：照 seat 把縫線對到手指底下 */
const BASIS = new Map<string, Basis>()
export function gripBasis(g: Grip): Basis {
  let b = BASIS.get(g.key)
  if (!b) {
    const s = g.seat
    const at = norm(s.at)
    const to = norm(s.to ?? [0, -at[2], at[1]])
    b = align(norm(s.ball), norm(s.along), at, to)
    BASIS.set(g.key, b)
  }
  return b
}

/** 轉動：p → q，而且 p 那裡的切線 u 轉到 q 那裡的切線 v。回傳轉完之後原本的三個座標軸 */
function align(p: V3, u: V3, q: V3, v: V3): Basis {
  const frame = (a: V3, t: V3): [V3, V3, V3] => {
    const t2 = norm(sub(t, scale(a, dot(t, a))))
    return [a, t2, cross(a, t2)]
  }
  const [a0, a1, a2] = frame(p, u)
  const [b0, b1, b2] = frame(q, v)
  const map = (e: V3): V3 => add(add(scale(b0, dot(e, a0)), scale(b1, dot(e, a1))), scale(b2, dot(e, a2)))
  return { x: map([1, 0, 0]), y: map([0, 1, 0]), z: map([0, 0, 1]) }
}

/** 兩個方向之間的球面內插 */
function slerp(a: V3, b: V3, t: number): V3 {
  const c = Math.max(-1, Math.min(1, dot(a, b)))
  const om = Math.acos(c)
  if (om < 1e-4) return norm(lerp(a, b, t))
  const s = Math.sin(om)
  return add(scale(a, Math.sin((1 - t) * om) / s), scale(b, Math.sin(t * om) / s))
}

/** 兩組座標軸之間的旋轉內插（用每個軸的球面內插，再正交化；換握法時球在手裡轉） */
export function slerpBasis(a: Basis, b: Basis, t: number): Basis {
  const y = slerp(a.y, b.y, t)
  const z0 = slerp(a.z, b.z, t)
  const x = norm(cross(y, z0))
  return { x, y, z: cross(x, y) }
}

// ── 關節 ──────────────────────────────────────────────────────────
/** 一根手指的姿勢：往兩側擺多少、三個關節各彎多少（弧度） */
export interface DigitPose {
  abd: number
  a: [number, number, number]
}

/** 姿勢 → 四個點（第一個關節、第二、第三、指尖），手的座標 */
function digitPts(dg: Digit, p: DigitPose): V3[] {
  const e1 = add(scale(dg.y, Math.cos(p.abd)), scale(cross(dg.y, dg.z), Math.sin(p.abd)))
  const dir = (t: number): V3 => add(scale(e1, Math.cos(t)), scale(dg.z, Math.sin(t)))
  const t1 = p.a[0]
  const t2 = t1 + p.a[1]
  const t3 = t2 + p.a[2]
  const p1 = madd(dg.base, dir(t1), dg.lens[0])
  const p2 = madd(p1, dir(t2), dg.lens[1])
  return [dg.base, p1, p2, madd(p2, dir(t3), dg.lens[2])]
}

/**
 * 反向運動學：指尖（最後一節的末端）放到 T，球心 c、半徑 R（null = 不管球）；near = 只在這個姿勢附近找。
 * 手指在一個平面裡彎，平面可以往兩側擺。往兩側擺多少、第一節彎多少用試的（先粗後細），其他兩節照 T 解出來；
 * 挑的標準：碰得到 T、不穿進球裡、第三節跟第二節的比例像真的手指、第一節和往兩側擺不要太奇怪。
 * （捲起來的手指，指尖會跑到指根的後面，只看「往哪邊偏」決定不了平面，所以平面也用試的。）
 */
export function solveDigit(dg: Digit, T: V3, c: V3 | null, R: number, near?: DigitPose): DigitPose {
  const xd = cross(dg.y, dg.z)
  const [vx, vy, vz] = sub(T, dg.base)
  const [L1, L2, L3] = dg.lens
  const [bx, by, bz] = dg.base
  const [zx, zy, zz] = dg.z
  const cx = c ? c[0] : 0
  const cy = c ? c[1] : 0
  const cz = c ? c[2] : 0
  // 穿進球裡多少（以 1 公分為單位的平方）：點 (px, py, pz)，手指在那裡的粗細 r
  const dig = (px: number, py: number, pz: number, r: number): number => {
    const pen = (R + r * 0.95 - Math.hypot(px - cx, py - cy, pz - cz)) / 0.01
    return pen > 0 ? pen * pen : 0
  }
  let A2 = 0
  let A3 = 0
  const cost = (abd: number, t1: number): number => {
    const ca = Math.cos(abd)
    const sa = Math.sin(abd)
    const e1x = dg.y[0] * ca + xd[0] * sa
    const e1y = dg.y[1] * ca + xd[1] * sa
    const e1z = dg.y[2] * ca + xd[2] * sa
    // 平面的法向量（e1 × z）：T 偏離平面多少就碰不到
    const off = vx * (e1y * zz - e1z * zy) + vy * (e1z * zx - e1x * zz) + vz * (e1x * zy - e1y * zx)
    const tx = vx * e1x + vy * e1y + vz * e1z
    const ty = vx * zx + vy * zy + vz * zz
    const qx = tx - L1 * Math.cos(t1)
    const qy = ty - L1 * Math.sin(t1)
    const dq = Math.hypot(qx, qy)
    let a2: number
    let a3: number
    let e = (off / 0.002) ** 2
    if (dq >= L2 + L3) {
      a3 = 0
      a2 = Math.atan2(qy, qx) - t1
      e += ((dq - L2 - L3) / 0.002) ** 2
    } else {
      const cc = (L2 * L2 + L3 * L3 - dq * dq) / (2 * L2 * L3)
      a3 = Math.PI - Math.acos(clamp(cc, -1, 1))
      a2 = Math.atan2(qy, qx) - Math.atan2(L3 * Math.sin(a3), L2 + L3 * Math.cos(a3)) - t1
    }
    A2 = a2
    A3 = a3
    e += 3 * (a3 - dg.couple * a2) ** 2 + 0.4 * (t1 - dg.f1[2]) ** 2 + 0.6 * abd * abd
    if (near) e += 5 * ((abd - near.abd) ** 2 + (t1 - near.a[0]) ** 2)
    if (a2 < -0.05) e += 60 * (a2 + 0.05) ** 2
    if (a2 > 1.85) e += 60 * (a2 - 1.85) ** 2
    if (a3 > 1.35) e += 60 * (a3 - 1.35) ** 2
    // 第二個關節彎、第三個關節打直（指尖翹起來）：真的手指做不太到，看起來像機器人
    if (a3 < 0.35 * a2) e += 40 * (0.35 * a2 - a3) ** 2
    if (c) {
      // 各關節、每一節的中間、指尖
      const d1x = e1x * Math.cos(t1) + zx * Math.sin(t1)
      const d1y = e1y * Math.cos(t1) + zy * Math.sin(t1)
      const d1z = e1z * Math.cos(t1) + zz * Math.sin(t1)
      const t2 = t1 + a2
      const d2x = e1x * Math.cos(t2) + zx * Math.sin(t2)
      const d2y = e1y * Math.cos(t2) + zy * Math.sin(t2)
      const d2z = e1z * Math.cos(t2) + zz * Math.sin(t2)
      const t3 = t2 + a3
      const d3x = e1x * Math.cos(t3) + zx * Math.sin(t3)
      const d3y = e1y * Math.cos(t3) + zy * Math.sin(t3)
      const d3z = e1z * Math.cos(t3) + zz * Math.sin(t3)
      const p1x = bx + d1x * L1
      const p1y = by + d1y * L1
      const p1z = bz + d1z * L1
      const p2x = p1x + d2x * L2
      const p2y = p1y + d2y * L2
      const p2z = p1z + d2z * L2
      let s = dig(bx + d1x * L1 * 0.5, by + d1y * L1 * 0.5, bz + d1z * L1 * 0.5, dg.r[0])
      s += dig(p1x, p1y, p1z, dg.r[1])
      s += dig(p1x + d2x * L2 * 0.5, p1y + d2y * L2 * 0.5, p1z + d2z * L2 * 0.5, dg.r[1])
      s += dig(p2x, p2y, p2z, dg.r[2])
      s += dig(p2x + d3x * L3 * 0.4, p2y + d3y * L3 * 0.4, p2z + d3z * L3 * 0.4, dg.r[2])
      // 指尖：碰不到 T 的時候（換握法途中）也不能陷進球裡，寧可停在球的表面
      s += dig(p2x + d3x * L3, p2y + d3y * L3, p2z + d3z * L3, dg.r[3] * 0.9)
      e += 25 * s
    }
    return e
  }
  // 給了 near：只在它附近找（換握法時每一格都接著上一個姿勢，不會跳到另一種彎法）
  const alo = near ? Math.max(dg.abd[0], near.abd - 0.25) : dg.abd[0]
  const ahi = near ? Math.min(dg.abd[1], near.abd + 0.25) : dg.abd[1]
  const lo = near ? Math.max(dg.f1[0], near.a[0] - 0.35) : dg.f1[0]
  const hi = near ? Math.min(dg.f1[1], near.a[0] + 0.35) : dg.f1[1]
  const NA = near ? 6 : 12
  const N = near ? 8 : 30
  let ba = 0
  let bt = lo
  let bestE = Infinity
  for (let i = 0; i <= NA; i++) {
    const a = alo + ((ahi - alo) * i) / NA
    for (let k = 0; k <= N; k++) {
      const t = lo + ((hi - lo) * k) / N
      const e = cost(a, t)
      if (e < bestE) {
        bestE = e
        ba = a
        bt = t
      }
    }
  }
  // 在最好的那一格附近再找細一點：兩個方向輪流用黃金分割
  let sa = (ahi - alo) / NA
  let st = (hi - lo) / N
  const g = 0.618
  for (let round = 0; round < 3; round++) {
    let a = Math.max(alo, ba - sa)
    let b = Math.min(ahi, ba + sa)
    for (let k = 0; k < 10; k++) {
      const m1 = b - g * (b - a)
      const m2 = a + g * (b - a)
      if (cost(m1, bt) < cost(m2, bt)) b = m2
      else a = m1
    }
    ba = (a + b) / 2
    a = Math.max(lo, bt - st)
    b = Math.min(hi, bt + st)
    for (let k = 0; k < 10; k++) {
      const m1 = b - g * (b - a)
      const m2 = a + g * (b - a)
      if (cost(ba, m1) < cost(ba, m2)) b = m2
      else a = m1
    }
    bt = (a + b) / 2
    sa *= 0.5
    st *= 0.5
  }
  cost(ba, bt)
  return { abd: ba, a: [bt, A2, A3] }
}

/** 指尖貼在球上的位置：指腹稍微壓扁一點（0.9），lift 時離開球面 LIFT（再多手指就得伸直才搆得到，看起來像張開） */
const LIFT = 0.0015
function tipTarget(f: FingerName, c: V3, n: V3, lift: number): V3 {
  return madd(c, n, BALL_R + DIGITS[f].r[3] * 0.9 + lift * LIFT)
}

export type HandPoses = Record<FingerName, { pose: DigitPose; pts: V3[] }>

/** 每種握法握好的時候（指尖貼著球）每根手指的姿勢：整個範圍找一次記起來 */
const POSES = new WeakMap<Grip, HandPoses>()
export function gripPoses(g: Grip): HandPoses {
  let out = POSES.get(g)
  if (!out) {
    out = {} as HandPoses
    for (const f of FINGERS) {
      const pose = solveDigit(DIGITS[f], tipTarget(f, g.ball, norm(g.tips[f]), 0), g.ball, BALL_R)
      out[f] = { pose, pts: digitPts(DIGITS[f], pose) }
    }
    POSES.set(g, out)
  }
  return out
}

const lerpPose = (a: DigitPose, b: DigitPose, t: number): DigitPose => ({
  abd: lerp1(a.abd, b.abd, t),
  a: [lerp1(a.a[0], b.a[0], t), lerp1(a.a[1], b.a[1], t), lerp1(a.a[2], b.a[2], t)],
})

/**
 * 手的狀態 st 的每根手指：姿勢、四個點（手的座標）。球心在手的座標的 ball。
 * 換握法的時候，從兩種握法各自的姿勢內插，再在附近找指尖碰得到的姿勢：
 * 每一格都只在上一格附近，手指平順地滑過去（整個範圍重新找的話，兩種彎法差不多好時會在兩格之間跳來跳去）
 */
export function handPoses(st: HandState, ball = lerp(st.from.ball, st.to.ball, st.mix)): HandPoses {
  const A = gripPoses(st.from)
  const B = gripPoses(st.to)
  const held = st.release === null
  const out = {} as HandPoses
  for (const f of FINGERS) {
    const dg = DIGITS[f]
    const n = norm(slerp(norm(st.from.tips[f]), norm(st.to.tips[f]), st.mix))
    const near = lerpPose(A[f].pose, B[f].pose, st.mix)
    let pose = solveDigit(dg, tipTarget(f, ball, n, held ? st.lift : 0), ball, BALL_R, near)
    if (!held && st.flick > 0) pose = flicked(f, pose, st.flick)
    out[f] = { pose, pts: digitPts(dg, pose) }
  }
  return out
}

/** 球上一點（手的座標的方向 n）離縫線多遠（公釐）、那裡的縫線往哪裡走（手的座標）；離很遠回傳 null */
export function seamNear(g: Grip, n: V3): { mm: number; run: V3 } | null {
  const b = gripBasis(g)
  const u = norm(n)
  if (!seamAt(dot(u, b.x), dot(u, b.y), dot(u, b.z))) return null
  return { mm: SEAM.d * BALL_R * 1000, run: norm(toWorld(b, [SEAM.tx, SEAM.ty, SEAM.tz])) }
}

/** 手的狀態：兩種握法之間（mix 0 = from，1 = to）、指尖離開球面多少、球在不在手上 */
export interface HandState {
  from: Grip
  to: Grip
  mix: number // 球的方向、指尖的位置從 from 到 to
  lift: number // 0 = 指尖貼著球，1 = 放鬆（只離開 1.5 公釐）
  /** 放球之後：球心離開手多遠（手的座標，null = 還在手上） */
  release: V3 | null
  /** 放球之後手指往前甩（0～1） */
  flick: number
  /** 球在飛的時候自己的方向（世界座標）；還在手上就照握法 */
  ballOrient?: Basis
}

/** 放球之後：手指伸直，再順著揮臂往前、往下甩（大拇指往外張開） */
function flicked(f: FingerName, p: DigitPose, flick: number): DigitPose {
  const k = Math.min(1, flick * 1.6)
  const to: [number, number, number] = f === 'thumb' ? [-0.15, 0.1, 0.05] : [0.2 + 0.55 * flick, 0.12, 0.06]
  return { abd: p.abd * (1 - 0.4 * k), a: [lerp1(p.a[0], to[0], k), lerp1(p.a[1], to[1], k), lerp1(p.a[2], to[2], k)] }
}

/**
 * 手平滑接起來的半徑（公尺）：手掌各塊之間、手指從指根長出來、大拇指的關節。
 * 不同手指不在同一條鏈裡，不會黏成蹼；指甲不接（另外一塊，才看得出來）
 */
const HK = { palm: 0.013, knuckle: 0.009, thenar: 0.012, root: 0.008, joint: 0.0045 }

/**
 * 關節的皺褶（圓錐膠囊的紋理）：關節前後 half 以內暗一點，手背和指腹那兩面最暗、側面淡一點（side 倍）。
 * 真的大拇指 MCP、IP 關節上有一圈皺紋，ASCII 的一格比皺紋粗，畫出來是一條橫過手指的暗線，看得出關節在哪裡；
 * 沒有的話，大拇指伸得比較直的時候（變速球）整根是一條平滑的香腸。側面也要有：投手視角看到的是大拇指的側面。
 * a、b：這一節的哪一端是有皺褶的關節；dorsal：手背的方向（世界座標，跟這一節垂直）
 */
const CREASE = { half: 0.003, dark: 0.55, side: 0.75 }
function crease(a: boolean, b: boolean, dorsal: V3): TexFn {
  return (p, px, py, pz) => {
    const ax = p.bx - p.cx
    const ay = p.by - p.cy
    const az = p.bz - p.cz
    const L = Math.hypot(ax, ay, az)
    const s = ((px - p.cx) * ax + (py - p.cy) * ay + (pz - p.cz) * az) / L // 從 a 端沿著這一節走多遠
    const d = Math.min(a ? Math.abs(s) : Infinity, b ? Math.abs(L - s) : Infinity)
    if (d >= CREASE.half) return
    const face = Math.abs(N[0] * dorsal[0] + N[1] * dorsal[1] + N[2] * dorsal[2]) // 1 = 正對手背或指腹，0 = 側面
    SHADE.k *= 1 - (1 - CREASE.dark) * (1 - d / CREASE.half) * (CREASE.side + (1 - CREASE.side) * Math.min(1, face / 0.7))
  }
}

/**
 * 有手指的右手（加到 out）。o = 掌心中心（世界座標），b = 手的座標軸。
 * 回傳球心（世界座標）和球的方向，球的形狀也會加進去（ball = false 就不加，例如球已經飛走、另外畫）。
 * group：手掌（含虎口）；group + 1：球；group + 3 ～ group + 7：五根手指（同一個東西，前後有落差才描邊，手指疊在一起分得開）
 * blends：給了就把手掌、拇指球、手指用距離場平滑接起來（見 core/blend.ts），不然一塊一塊硬接（比較快）
 */
export function buildHand(o: V3, b: Basis, st: HandState, group: number, out: Prim[], withBall = true, blends?: Blend[]): { ball: V3; orient: Basis } {
  const W = (p: V3): V3 => add(o, toWorld(b, p))
  const Bd = (v: V3): Basis['x'] => toWorld(b, v)
  const skin = (g: number, albedo = 0.8) => ({ mat: MAT.SKIN, albedo, group: g, obj: group })
  const palm = skin(group)
  const axes = (x: V3, y: V3, z: V3): Basis => ({ x: Bd(x), y: Bd(y), z: Bd(z) })
  const H: Basis = axes([1, 0, 0], [0, 1, 0], [0, 0, 1])
  const bl = blends ? new Blend(group) : null
  const put = (p: Prim, join = true): Prim => {
    out.push(p)
    if (join) bl?.add(p)
    return p
  }

  // ── 手掌：掌心、指根那一段（手最厚、最寬的地方）、指根關節那一排、小指那側的肉、手腕 ──
  const I = DIGITS.index.base
  const P = DIGITS.pinky.base
  const core = put(Prim.ellipsoid(W([0.002, 0.0, -0.002]), H, [0.039, 0.045, 0.0145], palm))
  const upper = put(Prim.ellipsoid(W([0.001, 0.031, -0.001]), H, [0.04, 0.022, 0.0135], palm))
  const knuckle = put(Prim.cone(W(add(I, [-0.002, 0, -0.002])), W(add(P, [0.002, 0, -0.002])), 0.0115, 0.0098, palm))
  const hypo = put(Prim.ellipsoid(W([0.027, -0.014, 0.005]), H, [0.0145, 0.032, 0.0125], palm))
  const wrist = put(Prim.ellipsoid(W([0.0, -0.056, -0.003]), H, [0.026, 0.028, 0.018], palm))
  bl?.chain([core, upper, knuckle, hypo, wrist], [0, HK.palm, HK.knuckle, HK.palm, HK.palm])

  // ── 球 ──
  const m = st.mix
  const ballLocal = lerp(st.from.ball, st.to.ball, m)
  const orientLocal = slerpBasis(gripBasis(st.from), gripBasis(st.to), m)
  const held = st.release === null
  const ballC = held ? ballLocal : add(ballLocal, st.release!)
  const ballW = W(ballC)
  const orient: Basis = st.ballOrient ?? { x: Bd(orientLocal.x), y: Bd(orientLocal.y), z: Bd(orientLocal.z) }

  // ── 手指 ──
  const poses = handPoses(st, ballLocal)
  FINGERS.forEach((f, k) => {
    const dg = DIGITS[f]
    const { pts } = poses[f]
    const look = skin(group + 3 + k)
    // 只有指根那一節（大拇指是到第一節）跟手掌接起來；再過去的關節，前後兩節在關節那裡一樣粗，本來就接得很順，
    // 不放進距離場：手佔滿畫面時（S2）沿著視線逼近表面的形狀少一半，快很多
    const joined = f === 'thumb' ? 2 : 1
    const segs = [0, 1, 2].map((s) => put(Prim.cone(W(pts[s]), W(pts[s + 1]), dg.r[s], dg.r[s + 1], look), s < joined))
    if (f === 'thumb') {
      // MCP、IP 關節的皺褶（掌骨的 MCP 那端、近節的兩端、遠節的 IP 那端）
      segs.forEach((p, s) => {
        const along = norm(sub(pts[s + 1], pts[s]))
        p.tex = crease(s > 0, s < 2, Bd(norm(sub(scale(along, dot(dg.z, along)), dg.z))))
      })
      // 大拇指根部的肉（拇指球）：包著掌骨，比掌骨胖、往掌心那邊鼓，跟掌心接起來
      const along = norm(sub(pts[1], pts[0]))
      const c = madd(madd(lerp(pts[0], pts[1], 0.42), [0, 0, 1], 0.003), [1, 0, 0], 0.007)
      const side = norm(cross(along, [0, 0, 1]))
      const thenar = put(Prim.ellipsoid(W(c), axes(side, along, norm(cross(side, along))), [0.018, 0.027, 0.0145], palm))
      // 虎口：大拇指跟食指之間的那片皮（食指根部 → 大拇指第一節的根部）。沒有的話從食指那側看，球底下是一個大洞
      const web = put(Prim.cone(W(add(DIGITS.index.base, [-0.003, -0.009, 0.004])), W(lerp(pts[1], pts[2], 0.2)), 0.0075, 0.0085, palm))
      bl?.chain([core, thenar, web, segs[0], segs[1]], [0, HK.thenar, HK.thenar, HK.thenar, HK.joint])
      bl?.chain([knuckle, web], [0, HK.root])
    } else {
      bl?.chain([knuckle, segs[0]], [0, HK.root])
    }
    // 指甲：最後一節的手背那一面，亮一點、有一點光澤（從正面看得到指尖彎過球頂）
    const s3 = norm(sub(pts[3], pts[2]))
    const dorsal = norm(sub(scale(s3, dot(dg.z, s3)), dg.z))
    const across = norm(cross(s3, dorsal))
    const r3 = dg.r[3]
    put(Prim.ellipsoid(W(madd(lerp(pts[2], pts[3], 0.62), dorsal, r3 * 0.66)), axes(across, s3, dorsal), [r3 * 0.74, dg.lens[2] * 0.42, r3 * 0.42], { ...look, albedo: 0.98, gloss: 0.35 }), false)
  })
  if (bl && blends) blends.push(bl.finalize())

  if (withBall) out.push(ballPrim(ballW, orient, group + 1))
  return { ball: ballW, orient }
}
