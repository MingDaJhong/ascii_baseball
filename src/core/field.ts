/**
 * 球場：地面（草地、紅土、白線、本壘板）、投手丘、本壘後方的護牆和觀眾席、夜空。
 * 全部用解析式算（平面、橢球），每一格一條視線，不用網格模型。
 *
 * 尺寸照大聯盟的規格：投手板前緣到本壘板尖端 18.44 m（60.5 呎），投手丘直徑 5.49 m（18 呎）、高 25 cm，
 * 本壘板寬 43 cm，打擊區 1.22 × 1.83 m、離本壘板 15 cm。
 */
import { MAT } from './grid'
import { hash2 } from './vec'

export const Z_HOME = 18.44 // 本壘板尖端（後面那個角）
export const PLATE_W = 0.432 // 本壘板寬
export const Z_PLATE_FRONT = Z_HOME - PLATE_W // 本壘板前緣（朝投手那一邊）
export const Z_PLATE_MID = Z_HOME - PLATE_W / 2
export const MOUND_ZC = 0.457 // 投手丘中心（投手板前面 18 吋）
export const MOUND_R = 2.74 // 投手丘的半徑
// 投手丘是一個壓扁的橢球露出地面的那一塊：中心在地下 MK，半徑 MA（水平）、MB（垂直）；
// 頂端高 MB - MK = 0.254 m（10 吋），在半徑 MOUND_R 的地方剛好碰到地面
const MA = 3.2
const MB = 0.526
const MK = 0.272
export const Z_BACK = 36.0 // 本壘後方的護牆（離本壘約 17.5 m）
export const X_SIDE = 26.0 // 兩側的護牆
const WALL_H = 2.4 // 護牆高
const STAND_SLOPE = 0.62 // 觀眾席每往後 1 m 升高多少
const STAND_TOP = 34 // 觀眾席最高到哪裡（再上去是夜空）
const SEAT_W = 0.52 // 一個座位寬、一排多深（沿著斜面）
const ROW_D = 0.82

/** 投手丘表面的高度（不在投手丘上是 0） */
export function groundY(x: number, z: number): number {
  const r2 = (x * x + (z - MOUND_ZC) * (z - MOUND_ZC)) / (MA * MA)
  if (r2 >= 1) return 0
  return Math.max(0, MB * Math.sqrt(1 - r2) - MK)
}

/** 視線打到背景的結果 */
export const BG = {
  t: Infinity,
  albedo: 0, // 反射率；emissive 的話就是亮度本身
  emissive: false, // 自己發光（觀眾席、夜空、燈）：不照光、沒有影子
  mat: 0,
  group: 0, // 描邊、平滑用（0 夜空、1 地面、2 護牆、3 觀眾席）
  nx: 0,
  ny: 1,
  nz: 0,
}

/** 一條白線蓋住這一格多少（d 是到線中心的距離，w 是線寬，fp 是這一格在地上的寬度）：遠的地方線變淡而不是斷斷續續 */
function lineCov(d: number, w: number, fp: number): number {
  const lo = Math.max(d - fp / 2, -w / 2)
  const hi = Math.min(d + fp / 2, w / 2)
  return hi > lo ? (hi - lo) / Math.max(fp, 1e-6) : 0
}

/** 框線（矩形的四邊，線寬 w）蓋住多少 */
function boxLineCov(x: number, z: number, x0: number, x1: number, z0: number, z1: number, w: number, fp: number): number {
  let c = 0
  if (z > z0 - w && z < z1 + w) c = Math.max(c, lineCov(x - x0, w, fp), lineCov(x - x1, w, fp))
  if (x > x0 - w && x < x1 + w) c = Math.max(c, lineCov(z - z0, w, fp), lineCov(z - z1, w, fp))
  return Math.min(1, c)
}

/** 本壘板（五角形）裡面嗎 */
function inPlate(x: number, z: number): boolean {
  const ax = Math.abs(x)
  if (z < Z_PLATE_FRONT || z > Z_HOME || ax > PLATE_W / 2) return false
  if (z <= Z_PLATE_MID) return true
  return ax <= (Z_HOME - z) // 後面兩邊是 45 度
}

/** 地上 (x, z) 的顏色和反射率（寫到 BG）。fp：這一格在地上大約多寬（公尺），細的東西照它淡化 */
function groundTex(x: number, z: number, fp: number): void {
  let albedo: number
  let mat: number
  const dh = Math.hypot(x, z - Z_PLATE_MID)
  const dm = Math.hypot(x, z - MOUND_ZC)
  // 一壘、三壘的跑壘道（從本壘往兩邊 45 度）
  const u = (z - Z_HOME) // 往投手是負的
  const along1 = (-x - u) / Math.SQRT2 // 往一壘的距離
  const along3 = (x - u) / Math.SQRT2 // 往三壘的距離
  const off1 = (-x + u) / Math.SQRT2 // 離一壘線多遠
  const off3 = (x + u) / Math.SQRT2
  const nearBack = Z_BACK - z < 4.5 || X_SIDE - Math.abs(x) < 4.5 // 警戒區（靠牆的紅土）
  if (dh < 3.96 || dm < MOUND_R || nearBack
    || (along1 > 0 && along1 < 27.4 && Math.abs(off1) < 0.95) || (along3 > 0 && along3 < 27.4 && Math.abs(off3) < 0.95)
    || Math.hypot(x, z + 0.076) > 28.96) {
    // 紅土：細細的顆粒（灰階才看得出來）
    mat = MAT.DIRT
    albedo = 0.36 * (0.88 + 0.24 * hash2(Math.floor(x * 9), Math.floor(z * 9)))
  } else {
    // 草地：割草機留下的棋盤格
    mat = MAT.GRASS
    const cell = (Math.floor(x / 3.4) + Math.floor((z - 0.6) / 3.4)) & 1
    albedo = cell ? 0.25 : 0.19
    albedo *= 0.94 + 0.12 * hash2(Math.floor(x * 6), Math.floor(z * 6))
  }
  // 白線：界外線、打擊區、捕手區、投手板
  let chalk = 0
  if (along1 > 0.3) chalk = Math.max(chalk, lineCov(off1, 0.076, fp))
  if (along3 > 0.3) chalk = Math.max(chalk, lineCov(off3, 0.076, fp))
  const bx0 = PLATE_W / 2 + 0.152
  const bx1 = bx0 + 1.22
  const bz0 = Z_PLATE_MID - 0.915
  const bz1 = Z_PLATE_MID + 0.915
  if (Math.abs(x) < bx1 + 0.2 && z > bz0 - 0.2 && z < bz1 + 2.6) {
    chalk = Math.max(chalk, boxLineCov(x, z, bx0, bx1, bz0, bz1, 0.076, fp), boxLineCov(x, z, -bx1, -bx0, bz0, bz1, 0.076, fp))
    // 捕手區：從打擊區後面往後 2.4 m
    if (z > bz1) chalk = Math.max(chalk, Math.min(1, z < bz1 + 2.44 ? lineCov(Math.abs(x) - 0.546, 0.076, fp) : 0))
  }
  if (Math.abs(x) < 0.305 && z > -0.152 && z < 0) chalk = 1 // 投手板
  if (inPlate(x, z)) {
    mat = MAT.PLATE
    albedo = 0.95
  } else if (chalk > 0) {
    albedo = albedo + (0.85 - albedo) * chalk
    if (chalk > 0.35) mat = MAT.CHALK
  }
  BG.albedo = albedo
  BG.mat = mat
}

/** 觀眾席上 (s 橫向, v 沿斜面往上) 的觀眾（寫到 BG，自己發光）。fp：這一格在觀眾席上大約多寬 */
function crowd(s: number, v: number, fp: number, time: number, side: number): void {
  const col = Math.floor(s / SEAT_W)
  const row = Math.floor(v / ROW_D)
  const hs = hash2(col * 7 + side * 1013, row * 13 + side * 7919)
  const occupied = hs < 0.86
  const kind = Math.floor(hash2(col + 31, row * 3 + side) * 3)
  BG.emissive = true
  BG.group = 3
  // 閃光燈：每 1/8 秒換一批，很少的座位會亮一下
  if (occupied && hash2(col * 3 + row * 977 + side * 31, Math.floor(time * 8)) < 0.0035) {
    BG.albedo = 1.25
    BG.mat = MAT.FLASH
    return
  }
  if (fp > SEAT_W * 0.6) {
    // 太遠：一個字裡有好幾個人，畫平均的亮度就好（不然會閃爍成雜訊）
    BG.albedo = occupied ? 0.16 + 0.08 * hs : 0.05
    BG.mat = occupied ? MAT.CROWD_A + kind : MAT.WALL
    return
  }
  const u = s / SEAT_W - col // 座位裡的位置（0～1）
  const w = v / ROW_D - row
  if (!occupied) {
    BG.albedo = w < 0.35 ? 0.1 : 0.05
    BG.mat = MAT.WALL
    return
  }
  const lean = (hash2(col, row + 5) - 0.5) * 0.25 // 每個人坐的位置有點不一樣
  const du = u - 0.5 - lean
  const head = (du * du) / 0.028 + ((w - 0.74) * (w - 0.74)) / 0.03 < 1
  const body = Math.abs(du) < 0.3 && w < 0.6
  if (head) {
    BG.albedo = 0.3 + 0.1 * hash2(col + 3, row)
    BG.mat = MAT.SKIN
  } else if (body) {
    BG.albedo = 0.18 + 0.2 * hash2(col + 9, row + 1)
    BG.mat = MAT.CROWD_A + kind
  } else {
    BG.albedo = 0.04
    BG.mat = MAT.WALL
  }
}

/**
 * 視線 o + t·d 打到背景的哪裡（寫到 BG）。cellK：1 公尺遠的地方一格多寬（用來淡化遠處細的東西）；
 * time：秒（觀眾席的閃光燈）。
 */
export function traceBackground(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, cellK: number, time: number): void {
  BG.t = Infinity
  BG.emissive = false
  BG.group = 0
  // 地面
  let tg = Infinity
  if (dy < -1e-6 && oy > 0) tg = -oy / dy
  // 投手丘（橢球，只算地面以上的部分）
  {
    const px = ox / MA
    const py = (oy + MK) / MB
    const pz = (oz - MOUND_ZC) / MA
    const qx = dx / MA
    const qy = dy / MB
    const qz = dz / MA
    const a = qx * qx + qy * qy + qz * qz
    const b = px * qx + py * qy + pz * qz
    const c = px * px + py * py + pz * pz - 1
    const h = b * b - a * c
    if (h > 0) {
      const t = (-b - Math.sqrt(h)) / a
      if (t > 0 && t < tg && oy + dy * t >= 0) {
        const x = ox + dx * t
        const y = oy + dy * t
        const z = oz + dz * t
        BG.t = t
        let nx = x / (MA * MA)
        let ny = (y + MK) / (MB * MB)
        let nz = (z - MOUND_ZC) / (MA * MA)
        const l = Math.hypot(nx, ny, nz)
        nx /= l
        ny /= l
        nz /= l
        BG.nx = nx
        BG.ny = ny
        BG.nz = nz
        BG.group = 1
        groundTex(x, z, (t * cellK) / Math.max(0.08, Math.abs(dx * nx + dy * ny + dz * nz)))
        // 投手丘被踩過的地方顏色深一點
        BG.albedo *= 0.92 + 0.08 * hash2(Math.floor(x * 5) + 99, Math.floor(z * 5))
        return
      }
    }
  }
  // 護牆、觀眾席：後面一面（z = Z_BACK），兩側各一面（x = ±X_SIDE）
  let tw = Infinity
  let wall = 0 // 1 後面、2 左、3 右
  if (dz > 1e-6) {
    const t = (Z_BACK - oz) / dz
    if (t > 0) {
      tw = t
      wall = 1
    }
  }
  if (dx < -1e-6) {
    const t = (-X_SIDE - ox) / dx
    if (t > 0 && t < tw) {
      tw = t
      wall = 2
    }
  }
  if (dx > 1e-6) {
    const t = (X_SIDE - ox) / dx
    if (t > 0 && t < tw) {
      tw = t
      wall = 3
    }
  }
  if (tg < tw) {
    const x = ox + dx * tg
    const z = oz + dz * tg
    BG.t = tg
    BG.nx = 0
    BG.ny = 1
    BG.nz = 0
    BG.group = 1
    groundTex(x, z, (tg * cellK) / Math.max(0.08, -dy))
    return
  }
  if (wall === 0) {
    sky(dx, dy, dz)
    return
  }
  const y = oy + dy * tw
  if (y < WALL_H) {
    // 護牆：深色的護墊，上緣一條亮的跑馬燈
    const x = ox + dx * tw
    const z = oz + dz * tw
    const s = wall === 1 ? x : z
    BG.t = tw
    BG.group = 2
    BG.nx = wall === 2 ? 1 : wall === 3 ? -1 : 0
    BG.ny = 0
    BG.nz = wall === 1 ? -1 : 0
    if (y > WALL_H - 0.38 && y < WALL_H - 0.08) {
      // 跑馬燈：一格一格的燈，有一段亮的往旁邊跑
      const k = Math.floor(s * 6)
      const run = 0.5 + 0.5 * Math.sin(s * 0.9 - time * 3.0)
      BG.emissive = true
      BG.albedo = 0.25 + 0.55 * run * (0.7 + 0.3 * hash2(k, Math.floor(y * 12)))
      BG.mat = MAT.LIGHT
      return
    }
    BG.albedo = 0.11 * (Math.abs((((s % 2.0) + 2.0) % 2.0) - 1.0) < 0.02 ? 0.5 : 1.0)
    BG.mat = MAT.WALL
    return
  }
  // 觀眾席：從牆頂往後升高的斜面
  {
    let t: number
    let s: number
    let v: number
    if (wall === 1) {
      // y - WALL_H = STAND_SLOPE * (z - Z_BACK)
      const den = dy - STAND_SLOPE * dz
      t = Math.abs(den) > 1e-9 ? (WALL_H + STAND_SLOPE * (oz - Z_BACK) - oy) / den : -1
      if (!(t > 0)) {
        sky(dx, dy, dz)
        return
      }
      s = ox + dx * t
      v = (oz + dz * t - Z_BACK) * Math.hypot(1, STAND_SLOPE)
    } else {
      const sg = wall === 2 ? -1 : 1
      // y - WALL_H = STAND_SLOPE * (sg * x - X_SIDE)
      const den = dy - STAND_SLOPE * sg * dx
      t = Math.abs(den) > 1e-9 ? (WALL_H + STAND_SLOPE * (sg * ox - X_SIDE) - oy) / den : -1
      if (!(t > 0)) {
        sky(dx, dy, dz)
        return
      }
      s = oz + dz * t
      v = (sg * (ox + dx * t) - X_SIDE) * Math.hypot(1, STAND_SLOPE)
    }
    const y2 = oy + dy * t
    if (y2 > STAND_TOP || v < 0) {
      sky(dx, dy, dz)
      return
    }
    BG.t = t
    crowd(s, v, t * cellK * 1.4, time, wall)
    // 上層比較暗（燈照不到）
    BG.albedo *= 1 - 0.45 * Math.min(1, (y2 - WALL_H) / (STAND_TOP - WALL_H))
  }
}

/** 夜空：接近地平線有一點點亮（球場的燈光），再上面全黑 */
function sky(_dx: number, dy: number, _dz: number): void {
  BG.t = Infinity
  BG.emissive = true
  BG.group = 0
  BG.mat = MAT.SKY
  BG.albedo = Math.max(0, 0.09 - dy * 0.25)
}
