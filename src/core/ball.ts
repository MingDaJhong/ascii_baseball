/**
 * 棒球：白色皮面加上紅色縫線。
 *
 * 縫線的形狀：以球自己的座標，是球面跟馬鞍面 y = −K·x·z 的交線。這條線繞球一圈、上下各擺兩次，
 * 轉彎的地方是圓弧，把球面分成兩塊一樣的啞鈴形皮面（跟真的棒球一樣）。
 * 球轉的時候整組座標跟著轉，慢動作就看得到四縫線、二縫線的轉法。
 *
 * 畫法：真的球一圈 108 針，一針只有 3 公釐多，連特寫裡也才一兩格，縫線本身更細，照實一針一針畫只會變成雜訊。所以：
 * - 縫線兩側整條畫成紅色、比皮面暗，在畫面上至少一格多寬，遠一點也是連續的一條線；
 * - 每一格畫一個字元當針腳，排成 V 字形的縫線：直的一段是 /\ 或 /^\、橫的一段是 >>>（尖端朝縫線走的方向）；
 * - 球非常大、一針超過四格的時候，才照真的針數一針一針畫，針跟針之間露出皮面（太早斷開看起來像虛線）。
 * 球在畫面上太小（半徑不到 2.5 列）就不畫縫線，跟轉播畫面一樣只看得到一顆白球。
 */
import { ASPECT, MAT } from './grid'
import { Prim, SHADE } from './prims'
import { type Basis, type V3 } from './vec'

export const BALL_R = 0.0373 // 半徑（周長 9.25 吋）
/** 縫線的形狀：K 越大上下擺得越多（5：最高擺到緯度 55 度，跟真的棒球差不多） */
const K = 5
/** 紅色針腳那一帶：縫線兩側各多寬（弧度；0.07 ≈ 2.6 公釐） */
const BAND = 0.07
/** 紅帶在畫面上至少多寬（字元寬；往上下的話至少一整列）：直的一段兩格寬，剛好畫成一對斜線 /\ */
const MIN_W = 2
const STITCHES = 108 // 真的球一圈 108 針
/** 針腳跟縫線的夾角 50 度 */
const ARM_COS = Math.cos((50 * Math.PI) / 180)
const ARM_SIN = Math.sin((50 * Math.PI) / 180)
/** 縫線比皮面暗多少：紅線在灰階、單色模式下也看得出來，旁邊的白色光暈也比較不會把它洗掉 */
const SEAM_K = 0.45

/** 經度 φ（局部座標 x-z 平面上的角度）那裡的縫線，寫到 out（單位向量） */
export function seamPoint(ph: number, out: number[]): void {
  const q = (K / 2) * Math.sin(2 * ph)
  const y = (-2 * q) / (1 + Math.sqrt(1 + 4 * q * q)) // y = −q(1 − y²) 在 −1～1 之間的解
  const r = Math.sqrt(1 - y * y)
  out[0] = r * Math.cos(ph)
  out[1] = y
  out[2] = r * Math.sin(ph)
}

// 沿著縫線的長度（照經度查表）：用來算這是第幾針
const ARC_N = 512
const ARC = new Float64Array(ARC_N + 1)
/** 縫線一圈多長（弧度；球面半徑 = 1） */
export const SEAM_LEN = (() => {
  const a = [0, 0, 0]
  const b = [0, 0, 0]
  seamPoint(0, a)
  let len = 0
  for (let i = 1; i <= ARC_N; i++) {
    seamPoint((i / ARC_N) * 2 * Math.PI, b)
    len += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
    ARC[i] = len
    a[0] = b[0]
    a[1] = b[1]
    a[2] = b[2]
  }
  return len
})()
/** 一針多長（弧度） */
const SPACING = SEAM_LEN / STITCHES

/**
 * seamAt() 的結果：d = 離縫線多遠（弧度，有正負），g = 往 d 變大的方向，t = 沿著縫線的方向（都是局部座標的單位向量），
 * u = 沿著縫線是第幾針（0～108）
 */
export const SEAM = { d: 0, gx: 0, gy: 0, gz: 0, tx: 0, ty: 0, tz: 0, u: 0 }

/** 球面上一點（球的局部座標，單位向量）跟縫線的關係，寫到 SEAM。離縫線很遠（例如兩塊皮面的正中間）回傳 false */
export function seamAt(lx: number, ly: number, lz: number): boolean {
  const f = ly + K * lx * lz // 縫線上 f = 0
  // f 的斜率去掉垂直球面的部分：離縫線不遠的地方，距離 ≈ f ÷ 斜率的大小
  let gx = K * lz
  let gy = 1
  let gz = K * lx
  const gp = gx * lx + gy * ly + gz * lz
  gx -= gp * lx
  gy -= gp * ly
  gz -= gp * lz
  const gl = Math.sqrt(gx * gx + gy * gy + gz * gz)
  if (gl < 1e-6) return false
  const d = f / gl
  if (Math.abs(d) > 0.6) return false
  gx /= gl
  gy /= gl
  gz /= gl
  SEAM.d = d
  SEAM.gx = gx
  SEAM.gy = gy
  SEAM.gz = gz
  // 沿著縫線的方向 = 這一點的法向量 × g（整條縫線同一個走向）
  SEAM.tx = ly * gz - lz * gy
  SEAM.ty = lz * gx - lx * gz
  SEAM.tz = lx * gy - ly * gx
  // 縫線上最近的一點（往回走 d）的經度 → 沿著縫線多長 → 第幾針
  let ph = Math.atan2(lz - d * gz, lx - d * gx)
  if (ph < 0) ph += 2 * Math.PI
  const fi = (ph / (2 * Math.PI)) * ARC_N
  const i0 = Math.min(ARC_N - 1, Math.floor(fi))
  SEAM.u = (ARC[i0] + (ARC[i0 + 1] - ARC[i0]) * (fi - i0)) / SPACING
  return true
}

const C_SLASH = 47 // /
const C_BACK = 92 // \
const C_LT = 60 // <
const C_GT = 62 // >
const C_UP = 94 // ^
const C_DOWN = 118 // v

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

function seamTex(p: Prim, px: number, py: number, pz: number): void {
  const row = SHADE.cell * ASPECT // 這裡一列多高（公尺）
  if (BALL_R < 2.5 * row) return // 球太小：縫線畫不出來，就是一顆白球
  const b = p.basis!
  const qx = (px - p.cx) / p.r
  const qy = (py - p.cy) / p.r
  const qz = (pz - p.cz) / p.r
  const lx = qx * b.x[0] + qy * b.x[1] + qz * b.x[2]
  const ly = qx * b.y[0] + qy * b.y[1] + qz * b.y[2]
  const lz = qx * b.z[0] + qy * b.z[1] + qz * b.z[2]
  if (!seamAt(lx, ly, lz)) return
  const toWorld = (x: number, y: number, z: number, k: number): number => x * b.x[k] + y * b.y[k] + z * b.z[k]
  // 離開縫線的方向在畫面上：每 1 弧度移動幾格、一格沿著這個方向有多長（字元是瘦長的，上下比左右長）
  const { gx, gy, gz } = SEAM
  SHADE.screen(px, py, pz, toWorld(gx, gy, gz, 0), toWorld(gx, gy, gz, 1), toWorld(gx, gy, gz, 2))
  const gsx = SHADE.sx * BALL_R
  const gsy = SHADE.sy * BALL_R
  const gs = Math.max(1e-6, Math.hypot(gsx, gsy))
  const across = Math.min(gs / Math.max(1e-9, Math.abs(gsx)), (ASPECT * gs) / Math.max(1e-9, Math.abs(gsy)))
  // 紅帶多寬：真的寬度，在畫面上至少 MIN_W（往上下至少一整列）；球的邊緣斜斜看過去會變窄，就畫寬一點
  const half = Math.min(0.35, Math.max(BAND, (0.5 * Math.max(MIN_W, across)) / gs))
  const ad = Math.abs(SEAM.d)
  if (ad >= half) return
  // 沿著縫線的方向在畫面上
  const { tx, ty, tz } = SEAM
  SHADE.screen(px, py, pz, toWorld(tx, ty, tz, 0), toWorld(tx, ty, tz, 1), toWorld(tx, ty, tz, 2))
  const tsx = SHADE.sx
  const tsy = SHADE.sy
  // 球非常大（一針超過四格）才一針一針畫：針是從縫線往後斜出去的一道（兩側合起來是 V 字），針跟針之間是皮面
  const ts = Math.max(1e-9, Math.hypot(tsx, tsy)) * BALL_R
  const along = Math.min(ts / Math.max(1e-9, Math.abs(tsx * BALL_R)), (ASPECT * ts) / Math.max(1e-9, Math.abs(tsy * BALL_R)))
  const duty = 1 - 0.45 * smooth(4, 6, (SPACING * ts) / along)
  if (duty < 1) {
    const ph = SEAM.u - (ad * ARM_COS) / ARM_SIN / SPACING
    if (ph - Math.floor(ph) > duty) return
  }
  SHADE.k = SEAM_K
  SHADE.mat = MAT.SEAM
  SHADE.gloss = 0
  if (BALL_R < 4 * row) return // 球不大：只上紅色，不畫針腳的字
  // 針腳的字照畫面排：沿著縫線的方向 (ux, uy)、紅帶橫跨幾格、這一格離正中間幾格
  const tl = Math.max(1e-9, Math.hypot(tsx, tsy))
  const ux = tsx / tl
  const uy = tsy / tl
  const cells = (2 * half * gs) / across
  const dc = (ad * gs) / across
  // 紅帶不到兩格寬：每一格都畫 V 字的尖端（朝縫線走的方向）。兩格寬：兩格各畫一側（/\），剛好壓在正中間才畫尖端。
  // 三格以上：最靠近正中間那一格畫尖端（/^\）。斜的一段照最接近的方向（直或橫）排：斜線字排不出歪一邊的 V 字
  const vert = Math.abs(uy) >= Math.abs(ux)
  if (cells < 1.6 || dc < (cells >= 2.6 ? 0.5 : 0.12)) {
    SHADE.glyph = vert ? (uy > 0 ? C_UP : C_DOWN) : ux > 0 ? C_GT : C_LT
    return
  }
  // 兩側：從尖端往後、往這一格那一側斜出去的一道。side > 0 = 這一格在縫線走向的左手邊（畫面上）
  // 往上走：左 / 右 \（/\）；往下走：左 \ 右 /（\/）；往右走：上 \ 下 /（>）；往左走：上 / 下 \（<）
  const side = (SEAM.d > 0 ? 1 : -1) * (ux * gsy - uy * gsx >= 0 ? 1 : -1)
  SHADE.glyph = vert === side > 0 ? C_SLASH : C_BACK
}

/** 球的形狀：中心 c、方向 orient（縫線跟著它轉） */
export function ballPrim(c: V3, orient: Basis, group: number, shadow = true): Prim {
  return Prim.sphere(c, BALL_R, { mat: MAT.BALL, albedo: 0.95, gloss: 0.25, group, shadow, tex: seamTex, basis: orient })
}
