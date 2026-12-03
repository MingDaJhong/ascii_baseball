/**
 * 鏡頭：位置、看向哪裡、焦距；算每一格的視線方向、把 3D 的點投影到畫面上。
 *
 * 取景（RWD 的關鍵）：每個鏡頭說「看的那一點附近，寬 ±bw、高 ±bh 公尺的框一定要看得到」，
 * 焦距照畫面的比例挑能把框整個放進去的那個（像 CSS 的 object-fit: contain）。
 * 橫的畫面由高度決定、直的畫面由寬度決定：直拿手機時左右的人不會被切掉，上下多看到一些草地和觀眾席。
 * 鏡頭還可以另外給直式用的位置、框（Shot 的 portrait），照畫面比例在兩者之間內插。
 */
import { ASPECT } from './grid'
import { cross, norm, rotate, sub, type V3 } from './vec'

export interface CamSpec {
  pos: V3
  look: V3
  /** 看的那一點附近一定要看得到的框（半寬、半高，公尺）；在 look 的距離量 */
  box: [number, number]
  /** 鏡頭繞視線轉多少（弧度，正的是順時針） */
  roll?: number
  /** 畫面中心偏移（看的那一點放在畫面的哪裡，-1～1，(0, 0) 是正中央） */
  shift?: [number, number]
}

export class Camera {
  W = 0
  H = 0
  ox = 0
  oy = 0
  oz = 0
  // 右、上、前（單位向量）
  rx = 1
  ry = 0
  rz = 0
  ux = 0
  uy = 1
  uz = 0
  fx = 0
  fy = 0
  fz = 1
  focal = 1 // 1 公尺遠的東西，1 公尺高佔幾列
  cx = 0 // 正前方的視線落在第幾欄、第幾列
  cy = 0
  /** 每一格中心的視線（單位向量），W × H × 3 */
  rays = new Float64Array(0)

  /** 照 spec 擺好鏡頭、算好每一格的視線 */
  set(W: number, H: number, spec: CamSpec): void {
    this.W = W
    this.H = H
    ;[this.ox, this.oy, this.oz] = spec.pos
    const f = norm(sub(spec.look, spec.pos))
    let r = norm(cross([0, 1, 0], f))
    if (!Number.isFinite(r[0]) || Math.hypot(r[0], r[1], r[2]) < 0.5) r = [1, 0, 0]
    let u = cross(f, r)
    if (spec.roll) {
      r = rotate(r, f, spec.roll)
      u = rotate(u, f, spec.roll)
    }
    ;[this.rx, this.ry, this.rz] = r
    ;[this.ux, this.uy, this.uz] = u
    ;[this.fx, this.fy, this.fz] = f
    const d = Math.hypot(spec.look[0] - spec.pos[0], spec.look[1] - spec.pos[1], spec.look[2] - spec.pos[2])
    const [bw, bh] = spec.box
    this.focal = Math.min((H / 2) * (d / bh), (W / (2 * ASPECT)) * (d / bw))
    const [sx, sy] = spec.shift ?? [0, 0]
    this.cx = W / 2 + (sx * W) / 2
    this.cy = H / 2 - (sy * H) / 2
    this.castRays()
  }

  private castRays(): void {
    const { W, H } = this
    if (this.rays.length !== W * H * 3) this.rays = new Float64Array(W * H * 3)
    const rays = this.rays
    const kx = 1 / (this.focal * ASPECT)
    const ky = 1 / this.focal
    let q = 0
    for (let j = 0; j < H; j++) {
      const sy = (this.cy - (j + 0.5)) * ky
      const bx = this.fx + this.ux * sy
      const by = this.fy + this.uy * sy
      const bz = this.fz + this.uz * sy
      for (let i = 0; i < W; i++) {
        const sx = (i + 0.5 - this.cx) * kx
        const dx = bx + this.rx * sx
        const dy = by + this.ry * sx
        const dz = bz + this.rz * sx
        const l = Math.sqrt(dx * dx + dy * dy + dz * dz)
        rays[q++] = dx / l
        rays[q++] = dy / l
        rays[q++] = dz / l
      }
    }
  }

  /** 畫面上 (x 欄, y 列)（連續的）這一點的視線，寫到 out */
  ray(x: number, y: number, out: Float64Array): void {
    const sx = (x - this.cx) / (this.focal * ASPECT)
    const sy = (this.cy - y) / this.focal
    const dx = this.fx + this.ux * sy + this.rx * sx
    const dy = this.fy + this.uy * sy + this.ry * sx
    const dz = this.fz + this.uz * sy + this.rz * sx
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz)
    out[0] = dx / l
    out[1] = dy / l
    out[2] = dz / l
  }

  /** 點 (x, y, z) 投影到畫面上：寫到 P（欄、列、往前的距離）；在鏡頭後面回傳 false */
  project(x: number, y: number, z: number): boolean {
    const vx = x - this.ox
    const vy = y - this.oy
    const vz = z - this.oz
    const zc = vx * this.fx + vy * this.fy + vz * this.fz
    if (zc <= 1e-4) return false
    const xc = vx * this.rx + vy * this.ry + vz * this.rz
    const yc = vx * this.ux + vy * this.uy + vz * this.uz
    P[0] = this.cx + (xc / zc) * this.focal * ASPECT
    P[1] = this.cy - (yc / zc) * this.focal
    P[2] = zc
    return true
  }

  /** 半徑 r 的球投影到畫面上的半徑（以列為單位；欄要再乘 ASPECT） */
  pixelRadius(x: number, y: number, z: number, r: number): number {
    const zc = (x - this.ox) * this.fx + (y - this.oy) * this.fy + (z - this.oz) * this.fz
    return zc > 1e-4 ? (r / zc) * this.focal : Infinity
  }

  /**
   * 中心 (x, y, z)、半徑 r 的球在畫面上蓋住哪些格子：寫到 BOX（i0, i1, j0, j1，右、下不含）。
   * 看不到回傳 false；鏡頭在球裡面（或很近）就是整個畫面。
   * clip = false：不切到畫面裡面，在畫面外也照樣寫（只有在鏡頭後面才回傳 false），給要把幾顆球的範圍合起來的人用
   */
  sphereBox(x: number, y: number, z: number, r: number, clip = true): boolean {
    const vx = x - this.ox
    const vy = y - this.oy
    const vz = z - this.oz
    const zc = vx * this.fx + vy * this.fy + vz * this.fz
    if (zc < -r) return false
    if (zc <= r * 1.05 + 0.02) {
      BOX[0] = 0
      BOX[1] = this.W
      BOX[2] = 0
      BOX[3] = this.H
      return true
    }
    const xc = vx * this.rx + vy * this.ry + vz * this.rz
    const yc = vx * this.ux + vy * this.uy + vz * this.uz
    // 球投影出來的範圍：照最近的距離算（保守一點，大一些沒關係）
    const zn = zc - r
    const col = this.cx + (xc / zc) * this.focal * ASPECT
    const row = this.cy - (yc / zc) * this.focal
    const rr = (r / zn) * this.focal * (1 + Math.hypot(xc, yc) / zc) + 1
    if (!clip) {
      BOX[0] = Math.floor(col - rr * ASPECT)
      BOX[1] = Math.ceil(col + rr * ASPECT) + 1
      BOX[2] = Math.floor(row - rr)
      BOX[3] = Math.ceil(row + rr) + 1
      return true
    }
    const i0 = Math.max(0, Math.floor(col - rr * ASPECT))
    const i1 = Math.min(this.W, Math.ceil(col + rr * ASPECT) + 1)
    const j0 = Math.max(0, Math.floor(row - rr))
    const j1 = Math.min(this.H, Math.ceil(row + rr) + 1)
    if (i0 >= i1 || j0 >= j1) return false
    BOX[0] = i0
    BOX[1] = i1
    BOX[2] = j0
    BOX[3] = j1
    return true
  }
}

/** Camera.project() 的輸出 */
export const P = new Float64Array(3)
/** Camera.sphereBox() 的輸出 */
export const BOX = new Int32Array(4)
