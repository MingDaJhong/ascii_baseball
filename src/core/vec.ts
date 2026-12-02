/**
 * 3D 向量的小工具。座標（公尺）：
 *
 *   x  從中外野往本壘看的右手邊（三壘那一側）
 *   y  往上
 *   z  往本壘的方向。投手板前緣在 z = 0，本壘板的尖端在 z = 18.44（60.5 呎）
 *
 * 跟保齡球版一樣是「x 右、y 上、z 往前」，cross() 照一般的公式算：cross(y, z) = x。
 * 每一格的迴圈裡不要用這些函式（會配置陣列），那裡直接用純量算。
 */
export type V3 = [number, number, number]

export const v3 = (x: number, y: number, z: number): V3 => [x, y, z]
export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s]
/** a + b * s */
export const madd = (a: V3, b: V3, s: number): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const len = (a: V3): number => Math.hypot(a[0], a[1], a[2])
export const dist = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
export function norm(a: V3): V3 {
  const l = len(a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}
export const lerp = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
export const lerp1 = (a: number, b: number, t: number): number => a + (b - a) * t
export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x)

/** 0～1 之間平滑地從 0 變到 1（頭尾速度是 0） */
export function smooth(x: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  return x * x * (3 - 2 * x)
}

/** 再平滑一點（頭尾的加速度也是 0），鏡頭移動用 */
export function smoother(x: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  return x * x * x * (x * (x * 6 - 15) + 10)
}

/** x 在 [a, b] 之間的位置（0～1，超出就夾住） */
export const span = (x: number, a: number, b: number): number => clamp((x - a) / (b - a), 0, 1)

/** v 繞著 axis（單位向量）轉 ang 弧度（羅德里格旋轉公式） */
export function rotate(v: V3, axis: V3, ang: number): V3 {
  const c = Math.cos(ang)
  const s = Math.sin(ang)
  const k = dot(axis, v) * (1 - c)
  const cr = cross(axis, v)
  return [v[0] * c + cr[0] * s + axis[0] * k, v[1] * c + cr[1] * s + axis[1] * k, v[2] * c + cr[2] * s + axis[2] * k]
}

/** 一組正交的座標軸（右、上、前），用來擺身體、手、球的方向 */
export interface Basis {
  x: V3
  y: V3
  z: V3
}

/** 局部座標 p 換成世界座標（不含位移） */
export const toWorld = (b: Basis, p: V3): V3 => [
  b.x[0] * p[0] + b.y[0] * p[1] + b.z[0] * p[2],
  b.x[1] * p[0] + b.y[1] * p[1] + b.z[1] * p[2],
  b.x[2] * p[0] + b.y[2] * p[1] + b.z[2] * p[2],
]
/** 世界座標的向量換成局部座標（不含位移） */
export const toLocal = (b: Basis, v: V3): V3 => [dot(v, b.x), dot(v, b.y), dot(v, b.z)]

/** 由「往上」和「往前」兩個方向做出正交的座標軸（up 會被修正成跟 fwd 垂直） */
export function basisFrom(up: V3, fwd: V3): Basis {
  const z = norm(fwd)
  const x = norm(cross(up, z))
  const y = cross(z, x)
  return { x, y, z }
}

/** 整組座標軸繞 axis 轉 ang */
export function rotateBasis(b: Basis, axis: V3, ang: number): Basis {
  return { x: rotate(b.x, axis, ang), y: rotate(b.y, axis, ang), z: rotate(b.z, axis, ang) }
}

/** 朝向 yaw（0 = 面向本壘 +z，π/2 = 面向三壘那側 +x）的水平座標軸 */
export function yawBasis(yaw: number): Basis {
  const s = Math.sin(yaw)
  const c = Math.cos(yaw)
  return { x: [c, 0, -s], y: [0, 1, 0], z: [s, 0, c] }
}

/** 兩組座標軸之間內插（各軸線性內插再正交化；角度差不大時夠用） */
export function lerpBasis(a: Basis, b: Basis, t: number): Basis {
  return basisFrom(lerp(a.y, b.y, t), lerp(a.z, b.z, t))
}

/** 0～1 的雜湊（同樣的輸入永遠一樣），做紋理和觀眾用 */
export function hash2(x: number, y: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}
