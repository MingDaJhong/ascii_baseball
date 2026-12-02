/**
 * 活著的感覺：真人站著不動的時候也會呼吸、重心慢慢左右換、頭和手微微動。完全靜止的人看起來就像機器人。
 *
 * 加在關鍵影格算出來的姿勢上。腳踩在地上不動，骨盆和手一起晃，所以手腳不會被拉長。
 * 做大動作（投球、揮棒、接球）的時候 amount 調成 0，不要干擾動作。
 * 每個人給不同的 seed，大家不會一起晃。
 */
import type { Pose } from './figure'
import { add, type V3 } from './vec'

const TAU = Math.PI * 2

/** 幾個不同週期的正弦波疊起來，比單一正弦波自然（不會一看就知道在規律擺動） */
function drift(w: number, seed: number, period: number): number {
  return 0.62 * Math.sin((TAU * w) / period + seed * 1.7)
    + 0.28 * Math.sin((TAU * w) / (period * 0.43) + seed * 4.1)
    + 0.1 * Math.sin((TAU * w) / (period * 0.19) + seed * 9.3)
}

export function alive<T extends Pose>(p: T, w: number, seed: number, amount: number, extra: (keyof T)[] = []): T {
  if (amount <= 0) return p
  const a = Math.min(1, amount)
  // 呼吸：約 3.6 秒一次。吸氣時胸口挺起來（上身往後一點）、肩膀和手跟著抬一點
  const breath = Math.sin((TAU * w) / 3.6 + seed)
  // 重心：幾秒一次慢慢往左右腳換
  const weight = drift(w, seed, 6.8)
  const fwd = drift(w, seed + 3, 9.1)
  // 骨盆往旁邊移（照這個人面對的方向算「旁邊」）
  const cy = Math.cos(p.yaw)
  const sy = Math.sin(p.yaw)
  const sway: V3 = [
    a * (0.013 * weight * cy + 0.006 * fwd * sy),
    a * (0.003 * breath - 0.004 * Math.abs(weight)), // 重心換到一邊時，骨盆稍微沉一點
    a * (-0.013 * weight * sy + 0.006 * fwd * cy),
  ]
  const handLift: V3 = [sway[0], sway[1] + a * 0.005 * breath, sway[2]]
  const out: T = {
    ...p,
    root: add(p.root, sway),
    tilt: p.tilt + a * 0.03 * weight, // 重心在哪隻腳，那邊的骨盆就高
    lean: p.lean - a * 0.012 * breath,
    twist: p.twist + a * 0.02 * drift(w, seed + 7, 7.7),
    headYaw: p.headYaw + a * 0.05 * drift(w, seed + 11, 5.3),
    headPitch: p.headPitch + a * 0.03 * drift(w, seed + 13, 4.4),
    handR: add(p.handR, add(handLift, [0, a * 0.006 * drift(w, seed + 17, 3.1), 0])),
    handL: add(p.handL, add(handLift, [0, a * 0.006 * drift(w, seed + 19, 3.4), 0])),
    elbowR: add(p.elbowR, sway),
    elbowL: add(p.elbowL, sway),
  }
  for (const k of extra) out[k] = add(p[k] as V3, handLift) as T[keyof T]
  return out
}
