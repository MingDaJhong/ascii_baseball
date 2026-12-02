/**
 * 特寫用的右手：手掌、五根手指（各三節）、握著的球。握法（Grip）決定球怎麼轉、指尖放在球的哪裡，
 * 之後做遊戲的「選球」就是換握法。
 *
 * 手的座標（core/figure.ts 的 handAxes()）：
 *   x 往小指那側、y 手指伸直的方向、z 掌心朝向（球在掌心前面）
 *
 * 手指不是一節一節轉角度擺的：給指根和指尖的位置，中間兩個關節沿著球面繞過去（離球心的距離從指根慢慢變到指尖），
 * 看起來就是包著球。換握法時指尖先離開球面（lift）、球在手裡轉到新的方向、指尖再放回去。
 */
import { BALL_R, ballPrim } from './ball'
import { MAT } from './grid'
import { Prim } from './prims'
import { add, lerp, madd, norm, rotate, scale, sub, toWorld, type Basis, type V3, len, dot, cross } from './vec'

export type FingerName = 'index' | 'middle' | 'ring' | 'pinky' | 'thumb'
export const FINGERS: FingerName[] = ['index', 'middle', 'ring', 'pinky', 'thumb']

/** 指根的位置（手的座標）、三節的長度、粗細 */
const FINGER: Record<FingerName, { base: V3; lens: [number, number, number]; r: number }> = {
  index: { base: [-0.026, 0.047, 0.006], lens: [0.046, 0.027, 0.021], r: 0.0095 },
  middle: { base: [-0.006, 0.051, 0.006], lens: [0.05, 0.031, 0.022], r: 0.01 },
  ring: { base: [0.014, 0.048, 0.006], lens: [0.047, 0.029, 0.021], r: 0.0093 },
  pinky: { base: [0.032, 0.039, 0.006], lens: [0.037, 0.022, 0.019], r: 0.0082 },
  thumb: { base: [-0.034, -0.01, 0.014], lens: [0.044, 0.033, 0.027], r: 0.0115 },
}

/** 一種握法 */
export interface Grip {
  key: string
  name: string // 中文名稱
  en: string // 英文（畫面上的小字）
  /** 球在手裡的方向：縫線的座標軸（手的座標），用 [yaw, pitch, roll]（度）表示 */
  ballRot: [number, number, number]
  /** 球心（手的座標） */
  ball: V3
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

export const GRIPS: Grip[] = [
  {
    key: 'four', name: '四縫線速球', en: 'FOUR-SEAM',
    ballRot: [0, 0, 90],
    ball: [0, 0.062, 0.048],
    tips: {
      index: [-0.3, 0.82, 0.5], middle: [0.05, 0.84, 0.54], ring: [0.86, 0.12, 0.5],
      pinky: [0.78, -0.35, 0.5], thumb: [-0.08, -0.88, 0.47],
    },
    speed: 42.5, mph: 95, spin: 38, spinAxis: [-1, 0, 0], breakX: 0.8, breakY: 4.8,
  },
  {
    key: 'two', name: '二縫線速球', en: 'TWO-SEAM',
    ballRot: [90, 0, 0],
    ball: [0, 0.062, 0.048],
    tips: {
      index: [-0.18, 0.84, 0.52], middle: [0.12, 0.84, 0.52], ring: [0.86, 0.1, 0.5],
      pinky: [0.78, -0.36, 0.5], thumb: [-0.05, -0.88, 0.47],
    },
    speed: 41.5, mph: 93, spin: 36, spinAxis: norm([-1, -0.45, 0]), breakX: 4.0, breakY: 2.4,
  },
  {
    key: 'curve', name: '曲球', en: 'CURVEBALL',
    ballRot: [35, 0, 60],
    ball: [0.004, 0.06, 0.05],
    tips: {
      index: [-0.42, 0.72, 0.55], middle: [-0.12, 0.8, 0.58], ring: [0.84, 0.05, 0.52],
      pinky: [0.75, -0.4, 0.5], thumb: [0.12, -0.86, 0.5],
    },
    speed: 35.5, mph: 79, spin: 46, spinAxis: norm([1, 0.35, 0]), breakX: -2.6, breakY: -4.6,
  },
  {
    key: 'slider', name: '滑球', en: 'SLIDER',
    ballRot: [-30, 20, 80],
    ball: [-0.004, 0.06, 0.049],
    tips: {
      index: [0.12, 0.84, 0.5], middle: [0.42, 0.74, 0.5], ring: [0.88, 0.0, 0.48],
      pinky: [0.76, -0.42, 0.48], thumb: [-0.25, -0.84, 0.46],
    },
    speed: 38.5, mph: 86, spin: 42, spinAxis: norm([0.3, 1, -0.2]), breakX: -4.6, breakY: -0.6,
  },
  {
    key: 'change', name: '變速球', en: 'CHANGEUP',
    ballRot: [10, 10, 100],
    ball: [0, 0.048, 0.045],
    tips: {
      index: [-0.86, 0.22, 0.46], middle: [-0.2, 0.84, 0.5], ring: [0.3, 0.8, 0.52],
      pinky: [0.86, 0.12, 0.48], thumb: [-0.72, -0.5, 0.48],
    },
    speed: 37.5, mph: 84, spin: 30, spinAxis: norm([-1, -0.6, 0]), breakX: 3.0, breakY: 1.0,
  },
]

export function gripByKey(key: string): Grip {
  return GRIPS.find((g) => g.key === key) ?? GRIPS[0]
}

/** [yaw, pitch, roll]（度）→ 座標軸（在手的座標裡） */
export function eulerBasis([yaw, pitch, roll]: [number, number, number]): Basis {
  const d = Math.PI / 180
  let b: Basis = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }
  const rot = (axis: V3, a: number): void => {
    b = { x: rotate(b.x, axis, a), y: rotate(b.y, axis, a), z: rotate(b.z, axis, a) }
  }
  rot([0, 1, 0], yaw * d)
  rot([1, 0, 0], pitch * d)
  rot([0, 0, 1], roll * d)
  return b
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

/** 手的狀態：兩種握法之間（mix 0 = from，1 = to）、指尖離開球面多少、球在不在手上 */
export interface HandState {
  from: Grip
  to: Grip
  mix: number // 球的方向、指尖的位置從 from 到 to
  lift: number // 0 = 指尖貼著球，1 = 抬起來
  /** 放球之後：球心離開手多遠（手的座標，null = 還在手上） */
  release: V3 | null
  /** 放球之後手指往前甩（0～1） */
  flick: number
  /** 球在飛的時候自己的方向（世界座標）；還在手上就照握法 */
  ballOrient?: Basis
}

/**
 * 有手指的右手（加到 out）。o = 掌心中心（世界座標），b = 手的座標軸。
 * 回傳球心（世界座標）和球的方向，球的形狀也會加進去（ball = false 就不加，例如球已經飛走、另外畫）。
 */
export function buildHand(o: V3, b: Basis, st: HandState, group: number, out: Prim[], withBall = true): { ball: V3; orient: Basis } {
  const W = (p: V3): V3 => add(o, toWorld(b, p))
  const skin = { mat: MAT.SKIN, albedo: 0.8, group }
  // 手掌、大拇指根部的肉、手腕
  out.push(Prim.ellipsoid(W([0.003, 0.006, -0.002]), b, [0.044, 0.05, 0.016], skin))
  out.push(Prim.ellipsoid(W([-0.022, -0.016, 0.006]), b, [0.02, 0.028, 0.014], skin))
  out.push(Prim.cone(W([0, -0.04, -0.004]), W([0, -0.075, -0.008]), 0.03, 0.032, skin))

  const m = st.mix
  const ballLocal = lerp(st.from.ball, st.to.ball, m)
  const orientLocal = slerpBasis(eulerBasis(st.from.ballRot), eulerBasis(st.to.ballRot), m)
  const held = st.release === null
  const ballC = held ? ballLocal : add(ballLocal, st.release!)
  const ballW = W(ballC)
  const orient: Basis = st.ballOrient ?? { x: toWorld(b, orientLocal.x), y: toWorld(b, orientLocal.y), z: toWorld(b, orientLocal.z) }

  for (const f of FINGERS) {
    const spec = FINGER[f]
    const K = spec.base
    const dir = norm(slerp(norm(st.from.tips[f]), norm(st.to.tips[f]), m))
    let pts: V3[]
    if (held || st.flick <= 0) {
      pts = wrap(K, ballLocal, dir, spec.r, spec.lens, st.lift)
    } else {
      // 放球之後：手指從包著球的樣子慢慢伸直、再往前甩下去
      const grip = wrap(K, ballLocal, dir, spec.r, spec.lens, 0)
      const straight = f === 'thumb'
        ? chain(K, norm([-0.5, -0.3, 0.6]), spec.lens)
        : chain(K, norm([0, 0.88 - 0.5 * st.flick, 0.3 + 0.6 * st.flick]), spec.lens)
      const k = Math.min(1, st.flick * 1.6)
      pts = grip.map((p, i) => lerp(p, straight[i], k))
    }
    for (let s = 0; s < 3; s++) {
      const r0 = spec.r * (1 - 0.1 * s)
      const r1 = spec.r * (0.92 - 0.1 * s)
      out.push(Prim.cone(W(pts[s]), W(pts[s + 1]), r0, r1, skin))
    }
  }
  if (withBall) out.push(ballPrim(ballW, orient, group + 1))
  return { ball: ballW, orient }
}

/** 伸直的手指：從 K 往 dir 一節一節排 */
function chain(K: V3, dir: V3, lens: [number, number, number]): V3[] {
  const p1 = madd(K, dir, lens[0])
  const d2 = norm(add(dir, [0, 0, 0.15]))
  const p2 = madd(p1, d2, lens[1])
  const p3 = madd(p2, norm(add(d2, [0, 0, 0.15])), lens[2])
  return [K, p1, p2, p3]
}

/**
 * 包著球的手指：指根 K、球心 C、指尖在球面上 dir 的方向，中間的關節沿著球面繞過去。
 * lift：指尖離開球面多少（0～1）。
 */
function wrap(K: V3, C: V3, dir: V3, r: number, lens: [number, number, number], lift: number): V3[] {
  const total = lens[0] + lens[1] + lens[2]
  const u0v = sub(K, C)
  const r0 = len(u0v)
  const u0 = scale(u0v, 1 / r0)
  const r3 = BALL_R + r * 0.85 + lift * 0.032
  const s1 = lens[0] / total
  const s2 = (lens[0] + lens[1]) / total
  const at = (s: number): V3 => {
    const rr = r0 + (r3 - r0) * s + Math.sin(Math.PI * s) * (0.006 + lift * 0.018)
    return add(C, scale(slerp(u0, dir, s), rr))
  }
  return [K, at(s1), at(s2), add(C, scale(dir, r3))]
}
