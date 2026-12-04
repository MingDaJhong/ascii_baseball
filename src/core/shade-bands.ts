/**
 * 多執行緒分段打光（platform/shade-pool.ts）：每個 worker 只算畫面的幾列（shade() 的 rows），
 * 把那幾列的結果切出來（cutBand）傳回主執行緒，再拼回一整張（ShadedFrame）。
 *
 * 細分的取樣點是照 slot 排的：每一段自己從 0 開始編，拼的時候接在前面幾段後面重新編號
 */
import { SUBS, type Shaded } from './raycast'

/** 一段（第 j0 ～ j1 - 1 列）的打光結果；陣列都是新的（可以直接轉移給別的執行緒） */
export interface Band {
  j0: number
  j1: number
  W: number
  H: number
  cellK: number
  val: Float32Array
  mat: Uint8Array
  glyph: Uint16Array
  solid: Uint8Array
  oid: Int32Array
  gid: Int32Array
  depth: Float64Array
  /** 這一段自己編的號碼（-1 = 沒細分） */
  slot: Int32Array
  sv: Float32Array
  sm: Uint8Array
  so: Int32Array
  sg: Int32Array
  sd: Float64Array
}

/** 把 j0 ～ j1 - 1 列切出來（複製一份） */
export function cutBand(sh: Shaded, j0: number, j1: number): Band {
  const { W } = sh
  const a = j0 * W
  const b = j1 * W
  const slot = new Int32Array(b - a)
  let n = 0
  for (let q = a; q < b; q++) slot[q - a] = sh.slot[q] >= 0 ? n++ : -1
  const NS = SUBS
  const sv = new Float32Array(n * NS)
  const sm = new Uint8Array(n * NS)
  const so = new Int32Array(n * NS)
  const sg = new Int32Array(n * NS)
  const sd = new Float64Array(n * NS)
  for (let q = a; q < b; q++) {
    const s = sh.slot[q]
    if (s < 0) continue
    const from = s * NS
    const to = slot[q - a] * NS
    sv.set(sh.sv.subarray(from, from + NS), to)
    sm.set(sh.sm.subarray(from, from + NS), to)
    so.set(sh.so.subarray(from, from + NS), to)
    sg.set(sh.sg.subarray(from, from + NS), to)
    sd.set(sh.sd.subarray(from, from + NS), to)
  }
  return {
    j0, j1, W, H: sh.H, cellK: sh.cellK,
    val: sh.val.slice(a, b),
    mat: sh.mat.slice(a, b),
    glyph: sh.glyph.slice(a, b),
    solid: sh.solid.slice(a, b),
    oid: sh.oid.slice(a, b),
    gid: sh.gid.slice(a, b),
    depth: sh.depth.slice(a, b),
    slot, sv, sm, so, sg, sd,
  }
}

/** 一段裡所有陣列的記憶體（postMessage 轉移用，不用複製） */
export function bandBuffers(b: Band): ArrayBuffer[] {
  return [b.val, b.mat, b.glyph, b.solid, b.oid, b.gid, b.depth, b.slot, b.sv, b.sm, b.so, b.sg, b.sd].map((a) => a.buffer as ArrayBuffer)
}

/** 把 H 列分成 n 段（差不多一樣多列） */
export function splitRows(H: number, n: number): [number, number][] {
  const k = Math.max(1, Math.min(n, H))
  const out: [number, number][] = []
  for (let s = 0; s < k; s++) out.push([Math.round((s * H) / k), Math.round(((s + 1) * H) / k)])
  return out.filter(([a, b]) => b > a)
}

/** 照每一列的成本 cost 切成 n 段（每段至少一列），每段的成本差不多 */
export function splitByCost(cost: Float64Array, n: number): [number, number][] {
  const H = cost.length
  const k = Math.max(1, Math.min(n, H))
  let total = 0
  for (let j = 0; j < H; j++) total += cost[j]
  const out: [number, number][] = []
  let j0 = 0
  let acc = 0
  let j = 0
  for (let b = 1; b < k; b++) {
    const goal = (total * b) / k
    // 往下吃到累積成本過了目標（剩下的列至少要夠後面每段一列）
    while (j < H - (k - b) && (j < j0 + 1 || acc + cost[j] / 2 < goal)) acc += cost[j++]
    out.push([j0, j])
    j0 = j
  }
  out.push([j0, H])
  return out
}

/** 一段一段拼起來的一整張打光結果（陣列重複使用，大小變了才重配） */
export class ShadedFrame implements Shaded {
  W = 0
  H = 0
  cellK = 0
  val = new Float32Array(0)
  mat = new Uint8Array(0)
  glyph = new Uint16Array(0)
  solid = new Uint8Array(0)
  oid = new Int32Array(0)
  gid = new Int32Array(0)
  depth = new Float64Array(0)
  slot = new Int32Array(0)
  sv = new Float32Array(0)
  sm = new Uint8Array(0)
  so = new Int32Array(0)
  sg = new Int32Array(0)
  sd = new Float64Array(0)
  /** 已經放進來幾格細分的 */
  private nSlot = 0

  /** 開始拼新的一張 */
  reset(W: number, H: number): void {
    const n = W * H
    if (this.val.length !== n) {
      this.val = new Float32Array(n)
      this.mat = new Uint8Array(n)
      this.glyph = new Uint16Array(n)
      this.solid = new Uint8Array(n)
      this.oid = new Int32Array(n)
      this.gid = new Int32Array(n)
      this.depth = new Float64Array(n)
      this.slot = new Int32Array(n)
    }
    this.W = W
    this.H = H
    this.nSlot = 0
  }

  /** 放進一段 */
  put(b: Band): void {
    if (b.W !== this.W || b.H !== this.H) throw new Error('這一段的大小跟這一張不一樣')
    const a = b.j0 * b.W
    this.cellK = b.cellK
    this.val.set(b.val, a)
    this.mat.set(b.mat, a)
    this.glyph.set(b.glyph, a)
    this.solid.set(b.solid, a)
    this.oid.set(b.oid, a)
    this.gid.set(b.gid, a)
    this.depth.set(b.depth, a)
    const base = this.nSlot
    for (let k = 0; k < b.slot.length; k++) this.slot[a + k] = b.slot[k] >= 0 ? b.slot[k] + base : -1
    const add = b.sv.length
    this.room(base * SUBS + add)
    const at = base * SUBS
    this.sv.set(b.sv, at)
    this.sm.set(b.sm, at)
    this.so.set(b.so, at)
    this.sg.set(b.sg, at)
    this.sd.set(b.sd, at)
    this.nSlot += add / SUBS
  }

  /** 細分取樣點的陣列至少放得下 len 個（不夠就加大，已經放的留著） */
  private room(len: number): void {
    if (this.sv.length >= len) return
    const m = Math.max(len, this.sv.length * 2, 256 * SUBS)
    const grow = <T extends Float32Array | Uint8Array | Int32Array | Float64Array>(old: T, make: (n: number) => T): T => {
      const b = make(m)
      b.set(old as never)
      return b
    }
    this.sv = grow(this.sv, (k) => new Float32Array(k))
    this.sm = grow(this.sm, (k) => new Uint8Array(k))
    this.so = grow(this.so, (k) => new Int32Array(k))
    this.sg = grow(this.sg, (k) => new Int32Array(k))
    this.sd = grow(this.sd, (k) => new Float64Array(k))
  }
}
