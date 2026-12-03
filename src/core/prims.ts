/**
 * 組成人和球的基本形狀：球（Sphere）、橢球（Ellipsoid）、圓錐膠囊（兩端半徑不同的膠囊，手臂、腿、手指、球棒）。
 * 都有解析解，一條視線要不要打到算得很快。
 *
 * hit() 回傳視線 o + t·d（d 是單位向量）第一次碰到表面的 t，沒碰到回傳 -1；
 * 起點在形狀裡面也算沒碰到（鏡頭穿過身體時，那個形狀就不畫）。
 * normal() 給表面上的一點，寫出法向量到 N。
 * sdf() 是到表面的距離（裡面是負的），人身上要平滑接起來的地方用（core/blend.ts）。
 */
import type { Blend } from './blend'
import type { Basis, V3 } from './vec'

export const SPHERE = 0
export const ELLIPSOID = 1
export const CONE = 2

/** normal() 的輸出（每一格的迴圈裡不配置陣列） */
export const N = new Float64Array(3)

/** 紋理：表面上的一點（世界座標）→ 改 SHADE 的亮度、材質。prim 是被打到的形狀 */
export type TexFn = (prim: Prim, px: number, py: number, pz: number) => void

/**
 * 紋理函式的輸出和輸入。
 * 輸出：albedo 乘上 k；mat 不是 -1 就換掉材質；gloss 不是 -1 就換掉光澤；
 * glyph 不是 0 就畫這個字、不照亮度挑字（例如球的針腳畫成 \ / < >）。
 * 輸入（打光前由畫面填好）：cell = 這一點那裡一個字元多寬（公尺）；
 * screen(p, a) = 從 p 沿著方向 a 走 1 公尺，在畫面上移動多少，寫到 sx（往右）、sy（往上），單位是字元寬
 */
export const SHADE = {
  k: 1,
  mat: -1,
  gloss: -1,
  glyph: 0,
  cell: 0,
  sx: 0,
  sy: 0,
  screen(_px: number, _py: number, _pz: number, ax: number, ay: number, _az: number): void {
    SHADE.sx = ax
    SHADE.sy = ay
  },
}

export interface Look {
  mat: number // 顏色（MAT）
  albedo?: number // 反射率（多亮），預設 0.8
  gloss?: number // 光澤（頭盔、球），預設 0
  group: number // 身體的哪個部位（手臂、腿…）：跟隔壁格子不同、而且前後有落差才描邊
  /** 哪個東西（一個人、一顆球）：跟隔壁格子不同就描邊（輪廓）。預設跟 group 一樣 */
  obj?: number
  shadow?: boolean // 會不會投下影子，預設會
  /** 在別人（或自己身上別的地方）的影子裡，主燈還照得到幾成：0 = 全黑的影子（預設） */
  shadowLit?: number
  tex?: TexFn | null
  basis?: Basis | null // 紋理用的方向（球的縫線、背號）
}

export class Prim {
  kind = SPHERE
  // 球、橢球的中心；圓錐膠囊的 a 端
  cx = 0
  cy = 0
  cz = 0
  r = 0 // 球的半徑；圓錐膠囊 a 端的半徑
  // 圓錐膠囊的 b 端
  bx = 0
  by = 0
  bz = 0
  rb = 0
  // 橢球：三個軸各除以半徑（世界 → 單位球）、三個半徑
  e = new Float64Array(9)
  rx = 0
  ry = 0
  rz = 0
  // 圓錐膠囊的距離函數先算好的東西（b - a、長度平方…）
  private l2 = 0
  private a2 = 0
  private il2 = 0
  // 外接球（快速排除、算畫面上的範圍）
  bcx = 0
  bcy = 0
  bcz = 0
  br = 0
  rmin = 0 // 最細的地方多粗（決定要不要描邊）
  mat = 0
  albedo = 0.8
  gloss = 0
  group = 0
  obj = 0
  shadow = true
  shadowLit = 0
  tex: TexFn | null = null
  basis: Basis | null = null
  /** 給紋理用的任意資料（例如背號） */
  data: unknown = null
  /** 跟同一個人身上的其他形狀平滑接起來（core/blend.ts）；null = 一般的形狀 */
  blend: Blend | null = null
  /** 在 World.prims 裡的位置（畫的時候填） */
  index = -1
  /** 算影子時跳過（等於現在的記號就跳過） */
  skip = 0

  private apply(look: Look): this {
    this.mat = look.mat
    this.albedo = look.albedo ?? 0.8
    this.gloss = look.gloss ?? 0
    this.group = look.group
    this.obj = look.obj ?? look.group
    this.shadow = look.shadow ?? true
    this.shadowLit = look.shadowLit ?? 0
    this.tex = look.tex ?? null
    this.basis = look.basis ?? null
    return this
  }

  static sphere(c: V3, r: number, look: Look): Prim {
    const p = new Prim()
    p.kind = SPHERE
    ;[p.cx, p.cy, p.cz] = c
    p.r = r
    ;[p.bcx, p.bcy, p.bcz] = c
    p.br = r
    p.rmin = r
    return p.apply(look)
  }

  /** 中心 c，三個軸（單位向量）ax、ay、az，各自的半徑 rad */
  static ellipsoid(c: V3, axes: Basis, rad: V3, look: Look): Prim {
    const p = new Prim()
    p.kind = ELLIPSOID
    ;[p.cx, p.cy, p.cz] = c
    const { x, y, z } = axes
    const e = p.e
    for (let k = 0; k < 3; k++) {
      e[k] = x[k] / rad[0]
      e[3 + k] = y[k] / rad[1]
      e[6 + k] = z[k] / rad[2]
    }
    ;[p.rx, p.ry, p.rz] = rad
    ;[p.bcx, p.bcy, p.bcz] = c
    p.br = Math.max(rad[0], rad[1], rad[2])
    p.rmin = Math.min(rad[0], rad[1], rad[2])
    p.apply(look)
    if (!look.basis) p.basis = axes
    return p
  }

  /** a 端半徑 ra、b 端半徑 rb 的圓錐膠囊（兩端是球，中間是相切的圓錐面） */
  static cone(a: V3, b: V3, ra: number, rb: number, look: Look): Prim {
    const p = new Prim()
    p.kind = CONE
    ;[p.cx, p.cy, p.cz] = a
    ;[p.bx, p.by, p.bz] = b
    p.r = ra
    p.rb = rb
    const hx = (b[0] - a[0]) / 2
    const hy = (b[1] - a[1]) / 2
    const hz = (b[2] - a[2]) / 2
    p.bcx = a[0] + hx
    p.bcy = a[1] + hy
    p.bcz = a[2] + hz
    p.br = Math.hypot(hx, hy, hz) + Math.max(ra, rb)
    p.rmin = Math.min(ra, rb)
    p.l2 = 4 * (hx * hx + hy * hy + hz * hz)
    p.a2 = p.l2 - (ra - rb) * (ra - rb)
    p.il2 = 1 / p.l2
    return p.apply(look)
  }

  /** 視線 o + t·d 第一次碰到表面的 t（沒碰到是 -1） */
  hit(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number {
    switch (this.kind) {
      case SPHERE: {
        const px = ox - this.cx
        const py = oy - this.cy
        const pz = oz - this.cz
        const b = px * dx + py * dy + pz * dz
        const c = px * px + py * py + pz * pz - this.r * this.r
        const h = b * b - c
        if (h < 0) return -1
        const t = -b - Math.sqrt(h)
        return t > 0 ? t : -1
      }
      case ELLIPSOID: {
        const e = this.e
        const px = ox - this.cx
        const py = oy - this.cy
        const pz = oz - this.cz
        const o0 = px * e[0] + py * e[1] + pz * e[2]
        const o1 = px * e[3] + py * e[4] + pz * e[5]
        const o2 = px * e[6] + py * e[7] + pz * e[8]
        const d0 = dx * e[0] + dy * e[1] + dz * e[2]
        const d1 = dx * e[3] + dy * e[4] + dz * e[5]
        const d2 = dx * e[6] + dy * e[7] + dz * e[8]
        const a = d0 * d0 + d1 * d1 + d2 * d2
        const b = o0 * d0 + o1 * d1 + o2 * d2
        const c = o0 * o0 + o1 * o1 + o2 * o2 - 1
        const h = b * b - a * c
        if (h < 0) return -1
        const t = (-b - Math.sqrt(h)) / a
        return t > 0 ? t : -1
      }
      default:
        return this.hitCone(ox, oy, oz, dx, dy, dz, this.r, this.rb)
    }
  }

  /**
   * 形狀往外胖 m 公尺之後，視線從哪裡開始進去（起點已經在裡面回傳 0，碰不到回傳 -1）。
   * 平滑接起來的地方只會在這個範圍裡，往前逼近表面時從這裡開始走就好。
   * （橢球是每個半徑都加 m，比真的「往外 m」稍微小一點點，夠用）
   * outside = true：呼叫的人已經確定起點在外面（圓錐膠囊就不用再算一次距離）
   */
  enter(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, m: number, outside = false): number {
    switch (this.kind) {
      case SPHERE: {
        const r = this.r + m
        const px = ox - this.cx
        const py = oy - this.cy
        const pz = oz - this.cz
        const c = px * px + py * py + pz * pz - r * r
        if (c < 0) return 0
        const b = px * dx + py * dy + pz * dz
        const h = b * b - c
        if (h < 0) return -1
        const t = -b - Math.sqrt(h)
        return t > 0 ? t : -1
      }
      case ELLIPSOID: {
        const e = this.e
        const s0 = this.rx / (this.rx + m)
        const s1 = this.ry / (this.ry + m)
        const s2 = this.rz / (this.rz + m)
        const px = ox - this.cx
        const py = oy - this.cy
        const pz = oz - this.cz
        const o0 = (px * e[0] + py * e[1] + pz * e[2]) * s0
        const o1 = (px * e[3] + py * e[4] + pz * e[5]) * s1
        const o2 = (px * e[6] + py * e[7] + pz * e[8]) * s2
        const c = o0 * o0 + o1 * o1 + o2 * o2 - 1
        if (c < 0) return 0
        const d0 = (dx * e[0] + dy * e[1] + dz * e[2]) * s0
        const d1 = (dx * e[3] + dy * e[4] + dz * e[5]) * s1
        const d2 = (dx * e[6] + dy * e[7] + dz * e[8]) * s2
        const a = d0 * d0 + d1 * d1 + d2 * d2
        const b = o0 * d0 + o1 * d1 + o2 * d2
        const h = b * b - a * c
        if (h < 0) return -1
        const t = (-b - Math.sqrt(h)) / a
        return t > 0 ? t : -1
      }
      default:
        if (!outside && this.sdf(ox, oy, oz) < m) return 0
        return this.hitCone(ox, oy, oz, dx, dy, dz, this.r + m, this.rb + m)
    }
  }

  /**
   * 到表面的距離（外面正、裡面負）。
   * 球是準的；橢球用 Inigo Quilez 的近似（表面附近很準，遠一點會稍微偏）；圓錐膠囊是準的（同一位作者的 sdRoundCone）。
   */
  sdf(px: number, py: number, pz: number): number {
    switch (this.kind) {
      case SPHERE: {
        const qx = px - this.cx
        const qy = py - this.cy
        const qz = pz - this.cz
        return Math.sqrt(qx * qx + qy * qy + qz * qz) - this.r
      }
      case ELLIPSOID: {
        const e = this.e
        const qx = px - this.cx
        const qy = py - this.cy
        const qz = pz - this.cz
        const l0 = qx * e[0] + qy * e[1] + qz * e[2]
        const l1 = qx * e[3] + qy * e[4] + qz * e[5]
        const l2 = qx * e[6] + qy * e[7] + qz * e[8]
        const k0 = Math.sqrt(l0 * l0 + l1 * l1 + l2 * l2)
        const m0 = l0 / this.rx
        const m1 = l1 / this.ry
        const m2 = l2 / this.rz
        const k1 = Math.sqrt(m0 * m0 + m1 * m1 + m2 * m2)
        return k1 > 1e-9 ? (k0 * (k0 - 1)) / k1 : -this.rmin
      }
      default: {
        const bax = this.bx - this.cx
        const bay = this.by - this.cy
        const baz = this.bz - this.cz
        const pax = px - this.cx
        const pay = py - this.cy
        const paz = pz - this.cz
        const l2 = this.l2
        const rr = this.r - this.rb
        const y = pax * bax + pay * bay + paz * baz
        const z = y - l2
        const wx = pax * l2 - bax * y
        const wy = pay * l2 - bay * y
        const wz = paz * l2 - baz * y
        const x2 = wx * wx + wy * wy + wz * wz
        const y2 = y * y * l2
        const z2 = z * z * l2
        const k = Math.sign(rr) * rr * rr * x2
        if (Math.sign(z) * this.a2 * z2 > k) return Math.sqrt(x2 + z2) * this.il2 - this.rb
        if (Math.sign(y) * this.a2 * y2 < k) return Math.sqrt(x2 + y2) * this.il2 - this.r
        return (Math.sqrt(x2 * this.a2 * this.il2) + y * rr) * this.il2 - this.r
      }
    }
  }

  /** 圓錐膠囊（Inigo Quilez 的 rounded cone 解析解；測試裡跟逐點檢查比對過） */
  private hitCone(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, ra: number, rb: number): number {
    const bax = this.bx - this.cx
    const bay = this.by - this.cy
    const baz = this.bz - this.cz
    const oax = ox - this.cx
    const oay = oy - this.cy
    const oaz = oz - this.cz
    const obx = ox - this.bx
    const oby = oy - this.by
    const obz = oz - this.bz
    const rr = ra - rb
    const m0 = bax * bax + bay * bay + baz * baz
    const m1 = bax * oax + bay * oay + baz * oaz
    const m2 = bax * dx + bay * dy + baz * dz
    const m3 = dx * oax + dy * oay + dz * oaz
    const m5 = oax * oax + oay * oay + oaz * oaz
    const m6 = obx * dx + oby * dy + obz * dz
    const m7 = obx * obx + oby * oby + obz * obz
    // 圓錐面
    const d2 = m0 - rr * rr
    const k2 = d2 - m2 * m2
    const k1 = d2 * m3 - m1 * m2 + m2 * rr * ra
    const k0 = d2 * m5 - m1 * m1 + m1 * rr * ra * 2 - m0 * ra * ra
    const h = k1 * k1 - k0 * k2
    if (h < 0) return -1
    if (k2 !== 0) {
      const t = (-Math.sqrt(h) - k1) / k2
      const y = m1 - ra * rr + t * m2
      if (y > 0 && y < d2) return t > 0 ? t : -1
    }
    // 兩端的球
    const h1 = m3 * m3 - m5 + ra * ra
    const h2 = m6 * m6 - m7 + rb * rb
    if (h1 < 0 && h2 < 0) return -1
    let best = Infinity
    if (h1 > 0) best = -m3 - Math.sqrt(h1)
    if (h2 > 0) {
      const t = -m6 - Math.sqrt(h2)
      if (t < best) best = t
    }
    return best > 0 && best < Infinity ? best : -1
  }

  /** 表面上一點 (px, py, pz) 的法向量（寫到 N） */
  normal(px: number, py: number, pz: number): void {
    let nx: number
    let ny: number
    let nz: number
    switch (this.kind) {
      case SPHERE:
        nx = px - this.cx
        ny = py - this.cy
        nz = pz - this.cz
        break
      case ELLIPSOID: {
        const e = this.e
        const qx = px - this.cx
        const qy = py - this.cy
        const qz = pz - this.cz
        const l0 = qx * e[0] + qy * e[1] + qz * e[2]
        const l1 = qx * e[3] + qy * e[4] + qz * e[5]
        const l2 = qx * e[6] + qy * e[7] + qz * e[8]
        nx = l0 * e[0] + l1 * e[3] + l2 * e[6]
        ny = l0 * e[1] + l1 * e[4] + l2 * e[7]
        nz = l0 * e[2] + l1 * e[5] + l2 * e[8]
        break
      }
      default: {
        const bax = this.bx - this.cx
        const bay = this.by - this.cy
        const baz = this.bz - this.cz
        const pax = px - this.cx
        const pay = py - this.cy
        const paz = pz - this.cz
        const rr = this.r - this.rb
        const d2 = bax * bax + bay * bay + baz * baz - rr * rr
        const y = bax * pax + bay * pay + baz * paz - this.r * rr
        if (y <= 0) {
          nx = pax
          ny = pay
          nz = paz
        } else if (y >= d2) {
          nx = px - this.bx
          ny = py - this.by
          nz = pz - this.bz
        } else {
          nx = d2 * pax - bax * y
          ny = d2 * pay - bay * y
          nz = d2 * paz - baz * y
        }
      }
    }
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
    N[0] = nx / l
    N[1] = ny / l
    N[2] = nz / l
  }

  /** 外接球擋不擋得到這條視線（影子、描邊時先快速排除） */
  boundHit(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): boolean {
    const px = ox - this.bcx
    const py = oy - this.bcy
    const pz = oz - this.bcz
    const b = px * dx + py * dy + pz * dz
    const c = px * px + py * py + pz * pz - this.br * this.br
    if (c > 0 && b > 0) return false
    return b * b - c >= 0
  }
}
