/**
 * 一球的劇本（Plan）：從哪種握法換成哪種、在哪裡放球、球怎麼飛、什麼時候過本壘板、什麼時候進手套；
 * 還有「比賽時間 w」跟「畫面時間 t」的對照（慢動作）。
 *
 * 球的路線：放球點 R 到手套 T 的直線，加上等加速度造成的彎曲（重力 + 旋轉的馬格努斯力）：
 *   P(u) = R + (T - R)·u + ½·A·(u² - u)      u = 0～1 是飛行的進度，A = 加速度 × 飛行時間²
 * 頭尾固定，中間往加速度的反方向鼓起來（曲球先往上飄再掉下來），跟真的拋物線一樣。
 */
import { P_DELIVERY, P_RELEASE_D, pitcherPose, type GripView } from './actors'
import { handAxes } from './figure'
import { Z_PLATE_FRONT } from './field'
import type { Grip } from './hand'
import { gripBasis } from './hand'
import { add, dist, lerp, madd, norm, rotate, scale, smooth, span, sub, toWorld, type Basis, type V3 } from './vec'

const G = 9.8

/** 換握法（S2 特寫）的時間點：指尖抬起 → 球在手裡轉 → 指尖放回去 */
export const GRIP_LIFT = 3.75
export const GRIP_TURN = 4.12
export const GRIP_SET = 4.95
export const GRIP_DOWN = 5.3

/** 各種球進手套的位置（x、y；z 都一樣） */
const TARGET: Record<string, [number, number]> = {
  four: [-0.04, 0.92],
  two: [0.12, 0.66],
  curve: [-0.08, 0.5],
  slider: [-0.26, 0.62],
  change: [0.04, 0.52],
}
const MITT_Z = 18.74

export interface Plan {
  from: Grip
  to: Grip
  /** 選球（S2）的拍法：投手視角或正面（見 core/actors.ts 的 GripView） */
  view: GripView
  wRelease: number
  release: V3 // 放球時球心的位置
  target: V3 // 進手套的位置
  flight: number // 飛行時間（秒）
  accel: V3 // ½·A 裡的 A（公尺 / u²）
  wCross: number // 球過本壘板前緣
  wCatch: number // 進手套
  w23: number // 飛到三分之二的地方
  wStop: number // 跟著球的鏡頭停下來（S5 → S6）
  wEnd: number
  batY: number // 打者的球棒揮過去的高度
  /** 畫面時間的對照表：w = k·DW 的時候 t 是多少 */
  tOfW: Float64Array
  duration: number // 整段幾秒（畫面時間）
}

const DW = 0.0005

/** 時間 w 的時候，投手手上的球心在哪裡（照握法 grip；選球時手在哪裡看 view） */
export function heldBall(w: number, grip: Grip, view: GripView = 'pov'): { pos: V3; hand: Basis } {
  const p = pitcherPose(w, view)
  const hand = handAxes(p.handUpR, p.handFwdR, 1)
  return { pos: add(p.handR, toWorld(hand, grip.ball)), hand }
}

export function makePlan(from: Grip, to: Grip, view: GripView = 'pov'): Plan {
  const wRelease = P_DELIVERY + P_RELEASE_D
  const release = heldBall(wRelease, to, view).pos
  const [tx, ty] = TARGET[to.key] ?? [0, 0.7]
  const target: V3 = [tx, ty, MITT_Z]
  const flight = dist(release, target) / to.speed
  const accel: V3 = [to.breakX * flight * flight, (to.breakY - G) * flight * flight, 0]
  const uCross = (Z_PLATE_FRONT - release[2]) / (target[2] - release[2])
  const wCross = wRelease + flight * uCross
  const wCatch = wRelease + flight
  const w23 = wRelease + flight * (2 / 3)
  const wStop = wRelease + flight * 0.72
  const wEnd = wCatch + 3.1
  const plan: Plan = {
    from, to, view, wRelease, release, target, flight, accel, wCross, wCatch, w23, wStop, wEnd,
    batY: 0, tOfW: new Float64Array(0), duration: 0,
  }
  // 揮空：會掉的球從球棒下面過去、高的速球從球棒上面過去
  const yCross = ballPos(plan, uCross)[1]
  plan.batY = to.key === 'four' ? yCross - 0.17 : yCross + 0.16
  // 畫面時間的對照表
  const n = Math.ceil(wEnd / DW) + 1
  const tOfW = new Float64Array(n)
  for (let k = 1; k < n; k++) tOfW[k] = tOfW[k - 1] + DW / rate(plan, (k - 0.5) * DW)
  plan.tOfW = tOfW
  plan.duration = tOfW[n - 1]
  return plan
}

/**
 * 比賽時間走多快（1 = 正常，0.04 = 慢 25 倍）：放球前慢下來看手指、球飛的時候慢動作、
 * 揮棒時稍微快一點、進手套之後回到正常速度看主審判決。
 */
/** 放球那一瞬間的播放速度（1/80） */
export const SUPER_SLOW = 0.0125

export function rate(p: Plan, w: number): number {
  const r = p.wRelease
  const ease = (x: number, a: number, b: number, from: number, to: number): number => from + (to - from) * smooth(span(x, a, b))
  if (w < r - 0.17) return 1
  if (w < r - 0.015) return ease(w, r - 0.17, r - 0.015, 1, 0.035)
  // 球離開指尖的那一瞬間再放慢（超慢動作），看得到球從手指滾出去
  if (w < r - 0.003) return ease(w, r - 0.015, r - 0.003, 0.035, SUPER_SLOW)
  if (w < r + 0.006) return SUPER_SLOW
  if (w < p.w23) return ease(w, r + 0.006, r + 0.05, SUPER_SLOW, 0.1)
  if (w < p.wCatch + 0.04) return ease(w, p.w23, p.wCross - 0.1, 0.1, 0.22)
  return ease(w, p.wCatch + 0.04, p.wCatch + 0.4, 0.22, 1)
}

/** 畫面時間 t → 比賽時間 w */
export function wAt(p: Plan, t: number): number {
  const a = p.tOfW
  if (t <= 0) return 0
  if (t >= p.duration) return (a.length - 1) * DW
  let lo = 0
  let hi = a.length - 1
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1
    if (a[m] <= t) lo = m
    else hi = m
  }
  return (lo + (t - a[lo]) / (a[hi] - a[lo])) * DW
}

/** 比賽時間 w → 畫面時間 t */
export function tAt(p: Plan, w: number): number {
  const k = Math.min(p.tOfW.length - 1, Math.max(0, w / DW))
  const i = Math.floor(k)
  const j = Math.min(p.tOfW.length - 1, i + 1)
  return p.tOfW[i] + (p.tOfW[j] - p.tOfW[i]) * (k - i)
}

/** 飛行進度 u 的球心位置 */
export function ballPos(p: Plan, u: number): V3 {
  const base = lerp(p.release, p.target, u)
  return madd(base, p.accel, 0.5 * (u * u - u))
}

/** 飛行方向（u 的地方，單位向量） */
export function ballDir(p: Plan, u: number): V3 {
  const d = add(sub(p.target, p.release), scale(p.accel, 0.5 * (2 * u - 1)))
  return norm(d)
}

/** 時間 w 的飛行進度（還沒放球是負的，進手套之後大於 1） */
export function flightU(p: Plan, w: number): number {
  return (w - p.wRelease) / p.flight
}

/** 飛行中球的方向：放球時的握法方向，繞轉軸轉 */
export function ballOrient(p: Plan, w: number, hand: Basis): Basis {
  const g = gripBasis(p.to)
  const b0: Basis = { x: toWorld(hand, g.x), y: toWorld(hand, g.y), z: toWorld(hand, g.z) }
  const ang = 2 * Math.PI * p.to.spin * Math.max(0, w - p.wRelease)
  const ax = norm(p.to.spinAxis)
  return { x: rotate(b0.x, ax, ang), y: rotate(b0.y, ax, ang), z: rotate(b0.z, ax, ang) }
}
