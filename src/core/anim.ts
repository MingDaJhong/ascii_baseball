/**
 * 關鍵影格：給幾個時間點的姿勢，中間用三次曲線（Catmull-Rom）內插，動作才是一條順的弧線，不會一段一段折。
 *
 * 寫的時候每一格只寫「跟上一格不一樣的地方」（keys() 會把前一格的值帶下來），
 * hold = true 的那一格速度是 0（動作在這裡停一下，例如抬腿到最高點）。
 */
import type { V3 } from './vec'

type Val = number | V3
/** 每個欄位都是數字或向量的物件（interface 也可以，所以不用 Record<string, …>） */
export type Shape<T> = { [K in keyof T]: Val }

export interface Key<T extends Shape<T>> {
  t: number
  v: T
  hold: boolean
}

/**
 * 一格改了什麼：直接給要改的欄位，或給一個函式，從上一格的姿勢算這一格要改什麼
 * （例如手臂照關節角度擺：要先知道這一格的身體朝哪裡，才算得出手在哪）
 */
export type Change<T> = Partial<T> | ((prev: T) => Partial<T>)

/** 每一格只寫變的地方：[時間, 改了什麼, 要不要停一下] */
export function keys<T extends Shape<T>>(base: T, list: [number, Change<T>, boolean?][]): Key<T>[] {
  const out: Key<T>[] = []
  let cur: T = base
  for (const [t, change, hold] of list) {
    cur = { ...cur, ...(typeof change === 'function' ? change(cur) : change) } as T
    out.push({ t, v: cur, hold: hold ?? false })
  }
  return out
}

/** 在時間 t 的姿勢（超出範圍就停在頭、尾） */
export function sample<T extends Shape<T>>(ks: Key<T>[], t: number): T {
  if (t <= ks[0].t) return ks[0].v
  const last = ks.length - 1
  if (t >= ks[last].t) return ks[last].v
  let i = 0
  while (i < last - 1 && t >= ks[i + 1].t) i++
  const k0 = ks[i]
  const k1 = ks[i + 1]
  const kp = ks[Math.max(0, i - 1)]
  const kn = ks[Math.min(last, i + 2)]
  const dt = k1.t - k0.t
  const s = (t - k0.t) / dt
  // Hermite 基底
  const s2 = s * s
  const s3 = s2 * s
  const h00 = 2 * s3 - 3 * s2 + 1
  const h10 = s3 - 2 * s2 + s
  const h01 = -2 * s3 + 3 * s2
  const h11 = s3 - s2
  const out: Record<string, Val> = {}
  const get = (k: Key<T>, name: string): Val => (k.v as Record<string, Val>)[name]
  for (const name of Object.keys(k0.v)) {
    const a = get(k0, name)
    const b = get(k1, name)
    const p = get(kp, name)
    const n = get(kn, name)
    if (typeof a === 'number') {
      const m0 = k0.hold || i === 0 ? 0 : tangent(p as number, b as number, kp.t, k1.t) * dt
      const m1 = k1.hold || i + 1 === last ? 0 : tangent(a, n as number, k0.t, kn.t) * dt
      out[name] = h00 * a + h10 * m0 + h01 * (b as number) + h11 * m1
    } else {
      const v: V3 = [0, 0, 0]
      for (let c = 0; c < 3; c++) {
        const m0 = k0.hold || i === 0 ? 0 : tangent((p as V3)[c], (b as V3)[c], kp.t, k1.t) * dt
        const m1 = k1.hold || i + 1 === last ? 0 : tangent(a[c], (n as V3)[c], k0.t, kn.t) * dt
        v[c] = h00 * a[c] + h10 * m0 + h01 * (b as V3)[c] + h11 * m1
      }
      out[name] = v
    }
  }
  return out as unknown as T
}

function tangent(a: number, b: number, ta: number, tb: number): number {
  return tb > ta ? (b - a) / (tb - ta) : 0
}
