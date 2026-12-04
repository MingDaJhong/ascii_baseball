/**
 * 把 3D 場景畫成 ASCII（做法跟 ../ascii-animation-web 的 render.ts 一樣：每一格打一條視線）：
 *
 *   1. 背景：地面、投手丘、護牆、觀眾席（core/field.ts，解析式）
 *   2. 球、球棒、手套、手指：基本形狀（core/prims.ts）。每個形狀先算它在畫面上蓋住哪些格子，只在那些格子裡打視線
 *      人的身體：平滑接起來的距離場（core/blend.ts），一步一步逼近表面，關節才不會一節一節的
 *   3. 打光：一盞主燈（球場的燈，從中外野那一側的高處照過來）＋環境光＋邊緣光，加上影子（往燈的方向再打一條視線）
 *   4. 輪廓：跟隔壁格子是不同東西（或同一個人但前後有落差，例如手臂擋在身體前面）的格子再細分成 2 × 4 條視線，
 *      亮度取平均；再打 4 × 8 個點看輪廓線在格子裡的哪裡、往哪裡走，換成筆畫剛好在那裡的字 ' - . _ | / \（core/edge.ts）
 *   5. 太小的東西（遠處的球）至少畫一個字、太細的東西（遠處的球棒）畫成線，才不會在格子之間消失
 *   6. 亮度 → 字元（灰階模式再加上每個字的亮暗），mat → 顏色
 */
import type { Blend } from './blend'
import { BOX, Camera, P } from './camera'
import { DEFAULT_EDGE, EDGE_ALL, EDGE_WX, EDGE_WY, edgeChar, type EdgeStyle } from './edge'
import { BG, traceBackground } from './field'
import { ASPECT, CHAR_CODES, CHARS, GRAY_OF, Grid, LITERAL, MAT, TONE_B, TONE_K, TONE_MAX, TONE_RES } from './grid'
import { N, Prim, SHADE } from './prims'
import { norm, type V3 } from './vec'

/** 主燈的方向（從表面指向燈）：中外野那一側的高處，投手的背、打者的正面都照得到 */
export const LIGHT: V3 = norm([-0.38, 0.8, -0.46])
const [LX, LY, LZ] = LIGHT
const AMB_SKY = 0.42 // 環境光：朝上的面照到天空比較亮
const AMB_GROUND = 0.25 // 朝下的面只有地面反光
const DIF = 0.74
/** 布料的柔和打光：背光那一側也會慢慢暗下去，不會一條線切成全暗（硬梆梆的塑膠感） */
const WRAP = 0.45
const RIM = 0.22 // 邊緣光：暗色的衣服在暗的背景前也看得出輪廓
const GROUND_AMB = 0.5
const GROUND_DIF = 0.62

/** 太小的東西（遠處的球）：投影到畫面上不到一格時，至少畫一個字 */
export interface Dot {
  x: number
  y: number
  z: number
  r: number
  mat: number
  v: number // 亮度
  glyph?: string // 指定字（殘影用）；不給就照大小挑
  force?: boolean // 不管多大都畫（殘影）
}

/** 太細的東西（遠處的球棒）：投影出來比一格窄時畫成一條線 */
export interface Line {
  a: V3
  b: V3
  r: number
  mat: number
  v: number
}

export interface World {
  prims: Prim[]
  /** 平滑接起來的身體（裡面的形狀也在 prims 裡，影子還是用原本的形狀算） */
  blends?: Blend[]
  /** 影子：每一組（一個人）先用外接球排除，打到了才一個一個形狀試 */
  shadowGroups: Prim[][]
  time: number // 秒（觀眾席的閃光燈、跑馬燈）
  /** 特寫的景深：比這個距離遠的東西變暗、不描邊（0 = 不用） */
  focus: number
  dots: Dot[]
  lines: Line[]
}

// 輪廓格子裡的取樣點：每格 2 欄 × 4 列（字元是瘦長的，這樣每個取樣點剛好是正方形）
const SUB: [number, number][] = []
for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 2; sx++) SUB.push([(sx + 0.5) / 2, (sy + 0.5) / 4])
const SUB_POS = SUB.map(([fx, fy]): [number, number] => [fx - 0.5, (fy - 0.5) * ASPECT])
const NS = SUB.length

const C_OPEN = 40 // (
const C_CLOSE = 41 // )
const C_SLASH = 47 // /
const C_BACK = 92 // \
const C_UNDER = 95 // _
const C_DASH = 45 // -
const C_BAR = 124 // |

/** 舊的描邊（edges = 'old'）：依照物體蓋住格子的哪一邊挑描邊的字元（cx, cy 是被蓋住的取樣點的平均位置，cov 是蓋住幾成）；不描邊回傳 0 */
function oldGlyph(cx: number, cy: number, cov: number): number {
  if (cx * cx + cy * cy < 0.004) return 0
  const ang = (Math.atan2(-cy, cx) * 180) / Math.PI // 0° = 物體在右邊，90° = 物體在上面
  if (ang >= -22.5 && ang < 22.5) return C_OPEN
  if ((ang >= 22.5 && ang < 67.5) || (ang >= -157.5 && ang < -112.5)) return C_BACK
  if ((ang >= 112.5 && ang < 157.5) || (ang >= -67.5 && ang < -22.5)) return C_SLASH
  if (ang >= 67.5 && ang < 112.5) return cov > 0.55 ? C_UNDER : C_DASH // 物體在上面：這格是它的下緣
  if (ang >= -112.5 && ang < -67.5) return cov < 0.45 ? C_UNDER : cov < 0.7 ? C_DASH : 0 // 物體在下面：這格是它的上緣
  return C_CLOSE
}

/** 每一格的暫存（每格重新配置的話記憶體回收會一直跑），格數變了才重配 */
class Scratch {
  n = 0
  depth = new Float64Array(0)
  val = new Float32Array(0)
  gid = new Int32Array(0)
  oid = new Int32Array(0)
  pid = new Int32Array(0)
  nrm = new Float32Array(0)
  bl = new Uint8Array(0)
  glyph = new Uint16Array(0)
  solid = new Uint8Array(0)
  soft = new Uint8Array(0)
  edge = new Uint8Array(0)
  boxes = new Int32Array(0)
  sharp = new Uint8Array(0)
  // 描邊的格子：第幾個細分的（-1 = 沒細分）、要挑輪廓字的格子
  slot = new Int32Array(0)
  todo = new Int32Array(0)
  // 細分的取樣點（每格 NS 個，照 slot 排）：打到的形狀、東西、部位、距離、亮度、材質
  sp = new Int32Array(0)
  so = new Int32Array(0)
  sg = new Int32Array(0)
  sd = new Float64Array(0)
  sv = new Float32Array(0)
  sm = new Uint8Array(0)

  ensure(n: number, prims: number): void {
    if (this.n !== n) {
      this.n = n
      this.depth = new Float64Array(n)
      this.val = new Float32Array(n)
      this.gid = new Int32Array(n)
      this.oid = new Int32Array(n)
      this.pid = new Int32Array(n)
      this.nrm = new Float32Array(n * 3)
      this.bl = new Uint8Array(n)
      this.glyph = new Uint16Array(n)
      this.solid = new Uint8Array(n)
      this.soft = new Uint8Array(n)
      this.edge = new Uint8Array(n)
      this.slot = new Int32Array(n)
      this.todo = new Int32Array(n)
    }
    if (this.boxes.length < prims * 4) {
      this.boxes = new Int32Array(prims * 8)
      this.sharp = new Uint8Array(prims * 2)
    }
  }

  /** 細分的取樣點至少放得下 slots 格（不夠就加大，已經記的留著） */
  room(slots: number): void {
    if (this.sp.length >= slots * NS) return
    const m = Math.max(slots, 2 * this.sp.length / NS, 256) * NS
    const grow = <T extends Int32Array | Float64Array | Float32Array | Uint8Array>(a: T, make: (len: number) => T): T => {
      const b = make(m)
      b.set(a as never)
      return b
    }
    this.sp = grow(this.sp, (len) => new Int32Array(len))
    this.so = grow(this.so, (len) => new Int32Array(len))
    this.sg = grow(this.sg, (len) => new Int32Array(len))
    this.sd = grow(this.sd, (len) => new Float64Array(len))
    this.sv = grow(this.sv, (len) => new Float32Array(len))
    this.sm = grow(this.sm, (len) => new Uint8Array(len))
  }
}
const S = new Scratch()

/** 打光時要跳過的形狀（自己、平滑接起來的鄰居）會標上這個記號，每打一個點換一個 */
let STAMP = 0

/** 一條往燈的方向的視線有沒有被擋住（擋住 = 在影子裡）。標了 STAMP 的形狀不算 */
function shadowed(world: World, px: number, py: number, pz: number): boolean {
  for (const g of world.shadowGroups) {
    const b = GROUP_BOUND.get(g)
    if (b === undefined) continue
    // 外接球
    const qx = px - b[0]
    const qy = py - b[1]
    const qz = pz - b[2]
    const bb = qx * LX + qy * LY + qz * LZ
    const cc = qx * qx + qy * qy + qz * qz - b[3] * b[3]
    if ((cc > 0 && bb > 0) || bb * bb - cc < 0) continue
    for (const p of g) {
      if (p.skip === STAMP || !p.shadow) continue
      if (!p.boundHit(px, py, pz, LX, LY, LZ)) continue
      if (p.hit(px, py, pz, LX, LY, LZ) > 0) return true
    }
  }
  return false
}

const GROUP_BOUND = new Map<Prim[], [number, number, number, number]>()

function computeBounds(world: World): void {
  GROUP_BOUND.clear()
  for (const g of world.shadowGroups) {
    if (g.length === 0) continue
    let x0 = Infinity
    let y0 = Infinity
    let z0 = Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    let z1 = -Infinity
    for (const p of g) {
      x0 = Math.min(x0, p.bcx - p.br)
      y0 = Math.min(y0, p.bcy - p.br)
      z0 = Math.min(z0, p.bcz - p.br)
      x1 = Math.max(x1, p.bcx + p.br)
      y1 = Math.max(y1, p.bcy + p.br)
      z1 = Math.max(z1, p.bcz + p.br)
    }
    GROUP_BOUND.set(g, [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2])
  }
}

/** 打光的結果：亮度、材質、表面的法向量（紋理改之前的，描邊判斷前後落差用）、紋理要畫的字（0 = 照亮度挑） */
const OUT = { v: 0, mat: 0, nx: 0, ny: 0, nz: 1, glyph: 0 }

/** 這一格畫面的鏡頭：紋理要知道東西在畫面上多大、往哪個方向（球的針腳） */
const VIEW = { ox: 0, oy: 0, oz: 0, rx: 1, ry: 0, rz: 0, ux: 0, uy: 1, uz: 0, fx: 0, fy: 0, fz: 1, cellK: 1 }

/** SHADE.screen：從 p 沿著方向 a 走 1 公尺，在畫面上移動多少（字元寬；透視投影的微分） */
function screenStep(px: number, py: number, pz: number, ax: number, ay: number, az: number): void {
  const qx = px - VIEW.ox
  const qy = py - VIEW.oy
  const qz = pz - VIEW.oz
  const z = qx * VIEW.fx + qy * VIEW.fy + qz * VIEW.fz
  const af = ax * VIEW.fx + ay * VIEW.fy + az * VIEW.fz
  const k = 1 / (z * z * VIEW.cellK)
  SHADE.sx = ((ax * VIEW.rx + ay * VIEW.ry + az * VIEW.rz) * z - (qx * VIEW.rx + qy * VIEW.ry + qz * VIEW.rz) * af) * k
  SHADE.sy = ((ax * VIEW.ux + ay * VIEW.uy + az * VIEW.uz) * z - (qx * VIEW.ux + qy * VIEW.uy + qz * VIEW.uz) * af) * k
}

/** 一般形狀上一點的亮度（寫到 OUT） */
function shadePrim(world: World, p: Prim, px: number, py: number, pz: number, dx: number, dy: number, dz: number): void {
  STAMP++
  p.skip = STAMP
  p.normal(px, py, pz)
  shadeAt(world, p, px, py, pz, dx, dy, dz)
}

/** 平滑身體上一點（Blend.trace() 剛找到的）的亮度（寫到 OUT）。顏色、紋理照最近的形狀；回傳那個形狀 */
function shadeBlend(world: World, b: Blend, px: number, py: number, pz: number, dx: number, dy: number, dz: number): Prim {
  STAMP++
  const p = b.surface(px, py, pz, STAMP)
  shadeAt(world, p, px, py, pz, dx, dy, dz)
  return p
}

/** 法向量已經在 N 裡：紋理 → 主燈（影子）＋環境光 → 高光 → 邊緣光 */
function shadeAt(world: World, p: Prim, px: number, py: number, pz: number, dx: number, dy: number, dz: number): void {
  let nx = N[0]
  let ny = N[1]
  let nz = N[2]
  OUT.nx = nx
  OUT.ny = ny
  OUT.nz = nz
  SHADE.k = 1
  SHADE.mat = -1
  SHADE.gloss = -1
  SHADE.glyph = 0
  if (p.tex) {
    SHADE.cell = VIEW.cellK * ((px - VIEW.ox) * VIEW.fx + (py - VIEW.oy) * VIEW.fy + (pz - VIEW.oz) * VIEW.fz)
    p.tex(p, px, py, pz)
    nx = N[0] // 紋理可以改法向量（例如縫線的凹凸）
    ny = N[1]
    nz = N[2]
  }
  const albedo = p.albedo * SHADE.k
  const ndl = nx * LX + ny * LY + nz * LZ
  let lit = 0
  if (ndl > -WRAP) lit = shadowed(world, px + nx * 0.004, py + ny * 0.004, pz + nz * 0.004) ? p.shadowLit : 1
  const amb = AMB_GROUND + (AMB_SKY - AMB_GROUND) * (0.5 + 0.5 * ny)
  let v = albedo * (amb + DIF * Math.max(0, (ndl + WRAP) / (1 + WRAP)) * lit)
  const gloss = SHADE.gloss >= 0 ? SHADE.gloss : p.gloss
  if (gloss > 0 && lit === 1) {
    // Blinn-Phong 的高光：半程向量 = 燈的方向 + 往鏡頭的方向
    let hx = LX - dx
    let hy = LY - dy
    let hz = LZ - dz
    const hl = Math.hypot(hx, hy, hz)
    hx /= hl
    hy /= hl
    hz /= hl
    const nh = nx * hx + ny * hy + nz * hz
    if (nh > 0) v += gloss * nh ** 40
  }
  const nv = -(nx * dx + ny * dy + nz * dz)
  const f = 1 - Math.max(0, nv)
  v += RIM * f * f * f * (0.4 + 0.6 * p.albedo)
  OUT.v = v
  OUT.mat = SHADE.mat >= 0 ? SHADE.mat : p.mat
  OUT.glyph = SHADE.glyph
}

/** 背景的亮度（寫到 OUT）；BG 要先算好 */
function shadeBackground(world: World, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): void {
  OUT.mat = BG.mat
  if (BG.emissive || BG.t === Infinity) {
    OUT.v = BG.albedo
    return
  }
  const ndl = BG.nx * LX + BG.ny * LY + BG.nz * LZ
  let lit = 0
  if (ndl > 0) {
    const t = BG.t
    STAMP++
    lit = shadowed(world, ox + dx * t + BG.nx * 0.01, oy + dy * t + BG.ny * 0.01, oz + dz * t + BG.nz * 0.01) ? 0 : 1
  }
  OUT.v = BG.albedo * (GROUND_AMB + GROUND_DIF * Math.max(0, ndl) * lit)
}

const RAY = new Float64Array(3)

// 輪廓的窗格（edge.ts）：4 × 6 個取樣點，中間 2 × 4 個是這格自己的
const WIN_X = EDGE_WX.length
const WIN_Y = EDGE_WY.length
const WIN_N = WIN_X * WIN_Y
const WIN_OWN: number[] = []
for (let b = 1; b < WIN_Y - 1; b++) for (let a = 1; a < WIN_X - 1; a++) WIN_OWN.push(b * WIN_X + a)
const WQ = new Int32Array(WIN_N)

/**
 * 畫一格。tone = true 是灰階模式（每個字再調亮暗），false 是單色。
 * edges：輪廓的字怎麼挑（edge.ts；'old' 是舊的做法，只看蓋住的那一邊挑 ( ) / \ _ -、畫在格子正中間）
 */
export function render(cam: Camera, world: World, tone = true, edges: EdgeStyle = DEFAULT_EDGE): Grid {
  const out = new Grid(cam.W, cam.H, tone)
  toChars(shade(cam, world, edges, out.mat), out)
  return out
}

/** 描邊的格子細分成幾條視線（2 欄 × 4 列，第 sy * 2 + sx 個；字元是瘦長的，這樣每個取樣點剛好是正方形） */
export const SUBS = NS

/**
 * 打完光的每一格（render() 的前半，還沒換成字）。精緻模式（core/hifi.ts）用同一份結果換另一種挑字的方法。
 * 除了 mat，這些陣列都是共用的暫存：下一次 shade() 就會被蓋掉，要留著的話自己複製
 */
export interface Shaded {
  W: number
  H: number
  /** 每一格的亮度（描邊的格子是細分取樣點的平均） */
  val: Float32Array
  /** 每一格是什麼東西（MAT；LITERAL 那一位還沒加） */
  mat: Uint8Array
  /** 指定的字（紋理的針腳、描邊、太細太小的東西）；0 = 照亮度挑 */
  glyph: Uint16Array
  /** 這格是實心的東西（亮度再低也要畫一個字） */
  solid: Uint8Array
  /** 每一格打到哪個東西（一個人、一顆球、背景）、哪個部位（手臂、腿、每根手指…）、多遠（沿著視線，公尺） */
  oid: Int32Array
  gid: Int32Array
  depth: Float64Array
  /** 細分過的格子：取樣點從第 slot * SUBS 個開始；-1 = 沒細分（整格都一樣） */
  slot: Int32Array
  /** 細分取樣點的亮度、材質、哪個東西、哪個部位、多遠 */
  sv: Float32Array
  sm: Uint8Array
  so: Int32Array
  sg: Int32Array
  sd: Float64Array
  /** 1 公尺遠的地方一格多寬（公尺） */
  cellK: number
}

/**
 * 打光（render() 的前半）：背景 → 形狀 → 平滑的身體 → 打光 → 輪廓細分 → 景深 → 細線、小點。
 * edges = 'none'：輪廓的格子照樣細分（亮度取平均），但不挑輪廓的字（精緻模式自己挑）。
 * rows = [j0, j1)：只算這幾列（多執行緒分段打光，platform/shade-pool.ts），其他列的內容不能用。
 * 輪廓要看上下一格，挑輪廓的字還要看隔壁格子的細分取樣點，所以前後會多算一兩列，結果跟整張一起算的一模一樣
 */
export function shade(
  cam: Camera,
  world: World,
  edges: EdgeStyle | 'none' = DEFAULT_EDGE,
  mat: Uint8Array = new Uint8Array(cam.W * cam.H),
  rows: readonly [number, number] = [0, cam.H],
): Shaded {
  const { W, H, rays } = cam
  const n = W * H
  const prims = world.prims
  S.ensure(n, prims.length)
  const { depth, val, gid, oid, pid, nrm, bl, glyph, solid, soft, edge, boxes, sharp } = S
  const pick = edges !== 'old' && edges !== 'none' // 用 edge.ts 挑輪廓的字
  // 要的列 [r0, r1)；細分的列 [e0, e1)（挑輪廓的字要用到上下那一列的細分取樣點）；打光的列 [c0, c1)（細分要看上下一格）
  const [r0, r1] = rows
  const e0 = Math.max(0, pick ? r0 - 1 : r0)
  const e1 = Math.min(H, pick ? r1 + 1 : r1)
  const c0 = Math.max(0, e0 - 1)
  const c1 = Math.min(H, e1 + 1)
  const a0 = c0 * W
  const a1 = c1 * W
  const { ox, oy, oz } = cam
  const cellK = 1 / (cam.focal * ASPECT) // 1 公尺遠的地方一格多寬
  const time = world.time
  Object.assign(VIEW, { ox, oy, oz, rx: cam.rx, ry: cam.ry, rz: cam.rz, ux: cam.ux, uy: cam.uy, uz: cam.uz, fx: cam.fx, fy: cam.fy, fz: cam.fz, cellK })
  SHADE.screen = screenStep
  computeBounds(world)
  for (let k = 0; k < prims.length; k++) prims[k].index = k

  // 1. 背景
  for (let idx = a0; idx < a1; idx++) {
    const dx = rays[3 * idx]
    const dy = rays[3 * idx + 1]
    const dz = rays[3 * idx + 2]
    traceBackground(ox, oy, oz, dx, dy, dz, cellK, time)
    shadeBackground(world, ox, oy, oz, dx, dy, dz)
    depth[idx] = BG.t
    val[idx] = OUT.v
    gid[idx] = BG.group
    oid[idx] = BG.group
    mat[idx] = OUT.mat
    pid[idx] = -1
    bl[idx] = 0
  }

  // 2. 形狀：只在它蓋住的格子裡打視線，留下最近的
  for (let k = 0; k < prims.length; k++) {
    const p = prims[k]
    // 畫面上夠大的東西才描邊（半徑至少 1.3 個字元寬），太小的描了反而像亂碼
    sharp[k] = cam.pixelRadius(p.bcx, p.bcy, p.bcz, p.rmin) * ASPECT >= 1.3 ? 1 : 0
    if (p.blend !== null || !cam.sphereBox(p.bcx, p.bcy, p.bcz, p.br)) {
      boxes[4 * k] = boxes[4 * k + 1] = 0
      continue
    }
    const [i0, i1, j0, j1] = BOX
    boxes[4 * k] = i0
    boxes[4 * k + 1] = i1
    boxes[4 * k + 2] = j0
    boxes[4 * k + 3] = j1
    for (let j = Math.max(j0, c0), je = Math.min(j1, c1); j < je; j++) {
      for (let idx = j * W + i0, end = j * W + i1; idx < end; idx++) {
        const t = p.hit(ox, oy, oz, rays[3 * idx], rays[3 * idx + 1], rays[3 * idx + 2])
        if (t > 0 && t < depth[idx]) {
          depth[idx] = t
          pid[idx] = k
        }
      }
    }
  }

  // 2b. 平滑接起來的身體：由近到遠，沿著視線逼近表面（前面已經有東西擋住就不用走），找到就順便打光
  const live: Blend[] = []
  for (const b of world.blends ?? []) if (b.prepare(cam)) live.push(b)
  live.sort((a, b) => a.dist - b.dist)
  const epsK = cellK * 0.2 // 逼近到大約一格寬的五分之一就夠了
  for (const b of live) {
    const i0 = b.bb[0]
    const i1 = b.bb[1]
    for (let j = Math.max(b.bb[2], c0), j1 = Math.min(b.bb[3], c1); j < j1; j++) {
      for (let i = i0; i < i1; i++) {
        const idx = j * W + i
        const dx = rays[3 * idx]
        const dy = rays[3 * idx + 1]
        const dz = rays[3 * idx + 2]
        const t = b.trace(dx, dy, dz, i, j, depth[idx], epsK)
        if (t < 0) continue
        depth[idx] = t
        const p = shadeBlend(world, b, ox + dx * t, oy + dy * t, oz + dz * t, dx, dy, dz)
        val[idx] = OUT.v
        mat[idx] = OUT.mat
        gid[idx] = p.group
        oid[idx] = b.obj
        pid[idx] = p.index
        nrm[3 * idx] = OUT.nx
        nrm[3 * idx + 1] = OUT.ny
        nrm[3 * idx + 2] = OUT.nz
        bl[idx] = 1
      }
    }
  }

  // 3. 打光
  const focus = world.focus
  for (let idx = a0; idx < a1; idx++) {
    glyph[idx] = 0
    edge[idx] = 0
    const k = pid[idx]
    soft[idx] = focus > 0 && depth[idx] > focus ? 1 : 0
    if (k < 0) {
      solid[idx] = 0
      continue
    }
    solid[idx] = 1
    if (bl[idx]) continue // 平滑的身體已經打過光
    const p = prims[k]
    const dx = rays[3 * idx]
    const dy = rays[3 * idx + 1]
    const dz = rays[3 * idx + 2]
    const t = depth[idx]
    shadePrim(world, p, ox + dx * t, oy + dy * t, oz + dz * t, dx, dy, dz)
    val[idx] = OUT.v
    mat[idx] = OUT.mat
    if (OUT.glyph && !soft[idx]) glyph[idx] = OUT.glyph
    gid[idx] = p.group
    oid[idx] = p.obj
    nrm[3 * idx] = OUT.nx
    nrm[3 * idx + 1] = OUT.ny
    nrm[3 * idx + 2] = OUT.nz
  }

  // 4. 輪廓：跟隔壁是不同東西、或同一個人不同部位但前後有落差的格子，再細分成 8 條視線
  //    （平滑接起來的關節前後是連著的，就不描邊；手臂擋在身體前面才描）。
  //    每條視線打到什麼記下來（SMP），輪廓的字等全部打完再挑：要用到隔壁格子的取樣點（edge.ts）
  const differs = (a: number, b: number, across: boolean): boolean =>
    oid[a] !== oid[b] || (gid[a] !== gid[b] && broken(a, b, across, rays, depth, nrm, cellK))
  const near: number[] = []
  const nearB: Blend[] = []
  const rp: Prim[] = []
  const rv = new Float32Array(NS)
  const rm = new Uint8Array(NS)
  const { slot, todo } = S
  let nSlot = 0
  let nTodo = 0
  for (let j = e0; j < e1; j++) {
    const want = j >= r0 && j < r1 // 要的列才挑輪廓的字（上下多細分的那一列只是給隔壁看的）
    for (let i = 0; i < W; i++) {
      const idx = j * W + i
      slot[idx] = -1
      if (!((i > 0 && differs(idx, idx - 1, true)) || (i < W - 1 && differs(idx, idx + 1, true))
        || (j > 0 && differs(idx, idx - W, false)) || (j < H - 1 && differs(idx, idx + W, false)))) continue
      if (soft[idx] && pid[idx] < 0) {
        // 景深外的背景不用細分（但隔壁清楚的東西，輪廓可能剛好在這格的邊上，字還是要挑）
        if (pick && want) todo[nTodo++] = idx
        continue
      }
      edge[idx] = 1
      glyph[idx] = 0 // 紋理的字（針腳）只畫在整格都是同一個東西的地方
      near.length = 0
      for (let k = 0; k < prims.length; k++) {
        if (boxes[4 * k] - 1 <= i && i <= boxes[4 * k + 1] && boxes[4 * k + 2] - 1 <= j && j <= boxes[4 * k + 3]) near.push(k)
      }
      // 平滑的身體：這格或隔壁有打到它才需要（背景的邊緣，例如觀眾席和護牆之間，就不用逼近）
      nearB.length = 0
      for (const b of live) {
        let seen = false
        for (let jj = Math.max(0, j - 1); jj <= Math.min(H - 1, j + 1) && !seen; jj++) {
          for (let ii = Math.max(0, i - 1); ii <= Math.min(W - 1, i + 1); ii++) {
            if (oid[jj * W + ii] === b.obj) {
              seen = true
              break
            }
          }
        }
        if (seen) nearB.push(b)
      }
      S.room(nSlot + 1)
      const { sv, sg, so, sp, sd, sm } = S
      slot[idx] = nSlot
      const q0 = nSlot++ * NS
      let reuse = 0 // 這格裡平滑身體打過光的形狀（同一個形狀的取樣點亮度差不多，不用每個都打光、算影子）
      for (let s = 0; s < NS; s++) {
        cam.ray(i + SUB[s][0], j + SUB[s][1], RAY)
        const dx = RAY[0]
        const dy = RAY[1]
        const dz = RAY[2]
        traceBackground(ox, oy, oz, dx, dy, dz, cellK, time)
        let best = BG.t
        let who = -1
        for (const k of near) {
          const t = prims[k].hit(ox, oy, oz, dx, dy, dz)
          if (t > 0 && t < best) {
            best = t
            who = k
          }
        }
        let wb: Blend | null = null
        for (const b of nearB) {
          const t = b.trace(dx, dy, dz, i, j, best, epsK)
          if (t > 0 && t < best) {
            best = t
            wb = b
          }
        }
        const q = q0 + s
        if (wb !== null) {
          const p = wb.prims[wb.dom]
          let k = 0
          while (k < reuse && rp[k] !== p) k++
          if (k < reuse) {
            OUT.v = rv[k]
            OUT.mat = rm[k]
          } else {
            shadeBlend(world, wb, ox + dx * best, oy + dy * best, oz + dz * best, dx, dy, dz)
            rp[reuse] = p
            rv[reuse] = OUT.v
            rm[reuse++] = OUT.mat
          }
          who = p.index
          sg[q] = p.group
          so[q] = wb.obj
        } else if (who >= 0) {
          const p = prims[who]
          shadePrim(world, p, ox + dx * best, oy + dy * best, oz + dz * best, dx, dy, dz)
          sg[q] = p.group
          so[q] = p.obj
        } else {
          shadeBackground(world, ox, oy, oz, dx, dy, dz)
          sg[q] = BG.group
          so[q] = BG.group
        }
        sv[q] = focus > 0 && best > focus ? OUT.v * 0.42 : OUT.v
        sp[q] = who
        sd[q] = best
        sm[q] = OUT.mat
      }
      let sum = 0
      for (let s = 0; s < NS; s++) sum += sv[q0 + s]
      val[idx] = sum / NS
      // 最前面的那個形狀
      let front = -1
      let fd = Infinity
      for (let q = q0; q < q0 + NS; q++) {
        if (sp[q] >= 0 && sd[q] < fd) {
          fd = sd[q]
          front = q
        }
      }
      if (pick && want) todo[nTodo++] = idx
      if (front < 0) {
        solid[idx] = 0
        pid[idx] = -1
        // 背景：取最多的那種材質
        mat[idx] = sm[q0]
        continue
      }
      // 最前面那個東西蓋住哪幾個取樣點：同一個東西、同一個部位（或不同部位但前後連著）
      const fg = sg[front]
      const fo = so[front]
      const tol = 0.03 + cellK * fd
      let cov = 0
      let cx = 0
      let cy = 0
      for (let s = 0; s < NS; s++) {
        const q = q0 + s
        if (sp[q] >= 0 && so[q] === fo && (sg[q] === fg || Math.abs(sd[q] - fd) < tol)) {
          cov++
          cx += SUB_POS[s][0]
          cy += SUB_POS[s][1]
        }
      }
      mat[idx] = cov * 2 >= NS ? sm[front] : mat[idx]
      solid[idx] = cov * 2 >= NS ? 1 : 0
      pid[idx] = sp[front]
      if (edges === 'old' && sharp[sp[front]] && cov >= 2 && cov <= NS - 2 && !(focus > 0 && fd > focus)) {
        glyph[idx] = oldGlyph(cx / cov, cy / cov, cov / NS)
        if (glyph[idx]) mat[idx] = sm[front]
      }
    }
  }

  // 4b. 輪廓的字（edge.ts）：這格的 2 × 4 個取樣點，加上隔壁格子靠過來的一圈，排成 4 × 6 的窗格。
  //     窗格裡第 s 個點在 WQ[s]：細分過的格子是取樣點的編號（≥ 0），沒細分過的（整格都一樣）是 -1 - 那一格
  if (pick) {
    const style = edges as Exclude<EdgeStyle, 'old'>
    const { sv, sg, so, sp, sd, sm } = S
    const primOf = (q: number): number => (q >= 0 ? sp[q] : pid[-1 - q])
    const objOf = (q: number): number => (q >= 0 ? so[q] : oid[-1 - q])
    const grpOf = (q: number): number => (q >= 0 ? sg[q] : gid[-1 - q])
    const tOf = (q: number): number => (q >= 0 ? sd[q] : depth[-1 - q])
    for (let t = 0; t < nTodo; t++) {
      const idx = todo[t]
      const i = idx % W
      const j = (idx - i) / W
      for (let b = 0, s = 0; b < WIN_Y; b++) {
        for (let a = 0; a < WIN_X; a++, s++) {
          // 窗格的第 0 行是左邊那格的右行、第 3 行是右邊那格的左行，第 1、2 行是這格的；列也一樣。畫面外的用這格最靠近的
          let ci = i + (a === 0 ? -1 : a === WIN_X - 1 ? 1 : 0)
          let cj = j + (b === 0 ? -1 : b === WIN_Y - 1 ? 1 : 0)
          let sx = a === 0 ? 1 : a === WIN_X - 1 ? 0 : a - 1
          let sy = b === 0 ? 3 : b === WIN_Y - 1 ? 0 : b - 1
          if (ci < 0 || ci >= W) {
            ci = i
            sx = a === 0 ? 0 : 1
          }
          if (cj < 0 || cj >= H) {
            cj = j
            sy = b === 0 ? 0 : 3
          }
          const c = cj * W + ci
          WQ[s] = slot[c] >= 0 ? slot[c] * NS + sy * 2 + sx : -1 - c
        }
      }
      // 最前面的東西：這格自己的取樣點打到的；都沒打到的話（東西只碰到這格的邊），窗格裡最近的
      let front = 0
      let fd = Infinity
      for (const s of WIN_OWN) {
        const q = WQ[s]
        if (primOf(q) >= 0 && tOf(q) < fd) {
          fd = tOf(q)
          front = q
        }
      }
      const own = fd < Infinity
      if (!own) {
        for (let s = 0; s < WIN_N; s++) {
          const q = WQ[s]
          if (primOf(q) >= 0 && tOf(q) < fd) {
            fd = tOf(q)
            front = q
          }
        }
        if (fd === Infinity) continue
      }
      const fk = primOf(front)
      if (!sharp[fk] || (focus > 0 && fd > focus)) continue
      const fo = objOf(front)
      const fg = grpOf(front)
      const tol = 0.03 + cellK * fd
      let mask = 0
      for (let s = 0; s < WIN_N; s++) {
        const q = WQ[s]
        if (primOf(q) >= 0 && objOf(q) === fo && (grpOf(q) === fg || Math.abs(tOf(q) - fd) < tol)) mask |= 1 << s
      }
      if (mask === 0 || mask === EDGE_ALL) continue
      const g = edgeChar(mask, style)
      if (!g) continue
      glyph[idx] = g
      mat[idx] = front >= 0 ? sm[front] : mat[-1 - front]
      if (own) continue
      // 這格自己的取樣點都沒打到它：亮度當成蓋住一半
      const back = soft[idx] && !edge[idx] ? val[idx] * 0.42 : val[idx] // 景深外的背景（還沒變暗）
      val[idx] = (back + (front >= 0 ? sv[front] : val[-1 - front])) / 2
      pid[idx] = fk
      edge[idx] = 1
    }
  }

  // 景深外的東西變暗（特寫時背景不搶戲）
  if (focus > 0) {
    for (let idx = a0; idx < a1; idx++) if (soft[idx] && !edge[idx]) val[idx] *= 0.42
  }

  // 5. 太細的東西畫成線、太小的東西至少畫一個字
  for (const ln of world.lines) drawLine(cam, ln, depth, val, mat, glyph, solid)
  for (const d of world.dots) drawDot(cam, d, depth, val, mat, glyph, solid)

  return { W, H, val, mat, glyph, solid, oid, gid, depth, slot: S.slot, sv: S.sv, sm: S.sm, so: S.so, sg: S.sg, sd: S.sd, cellK }
}

/** 打光的結果換成字（render() 的後半；打光是另外算的，例如多執行緒分段算完再合起來） */
export function toGrid(s: Shaded, tone: boolean): Grid {
  const out = new Grid(s.W, s.H, tone)
  out.mat.set(s.mat)
  toChars(s, out)
  return out
}

/** 6. 亮度 → 字元（render() 的後半）：寫到 out 的 chars、tone，mat 加上 LITERAL */
function toChars(s: Shaded, out: Grid): void {
  const { val, glyph, solid } = s
  const mat = out.mat
  const n = s.W * s.H
  const top = CHARS.length - 1
  const chars = out.chars
  if (out.tone) {
    const tones = out.tone
    const sc = TONE_RES / TONE_MAX
    for (let idx = 0; idx < n; idx++) {
      const v = val[idx]
      let k = 0
      let tb = 0
      if (v > 0) {
        const m = Math.min(TONE_RES, Math.trunc(v * sc))
        k = TONE_K[m]
        tb = TONE_B[m]
      }
      const gch = glyph[idx]
      if (gch) {
        chars[idx] = gch
        mat[idx] |= LITERAL
        tb = 0.35 + 0.65 * Math.min(1, v) ** 0.55 // 描邊字元照這格的平均亮度
      } else {
        if (solid[idx] && k < 1) {
          k = 1
          tb = 0.3
        }
        chars[idx] = CHAR_CODES[k]
      }
      const tv = tb * 255
      tones[idx] = GRAY_OF[tv >= 255 ? 255 : tv > 0 ? Math.trunc(tv) : 0]
    }
  } else {
    for (let idx = 0; idx < n; idx++) {
      const gch = glyph[idx]
      if (gch) {
        chars[idx] = gch
        mat[idx] |= LITERAL
        continue
      }
      let k = Math.trunc(val[idx] * top + 0.5)
      if (solid[idx] && k < 1) k = 1
      chars[idx] = CHAR_CODES[k < top ? k : top]
    }
  }
}

/**
 * 同一個人身上相鄰兩格、不同部位：中間是不是斷開的（前後有落差，例如手臂擋在身體前面）。
 * 用一格的表面（平面）去猜另一格的深度，猜不中就是斷開的；表面幾乎側對鏡頭時猜不準，就不用那一格猜。
 * across = 左右相鄰（不然是上下，上下兩格離得比較遠，曲面的誤差也比較大）
 */
function broken(a: number, b: number, across: boolean, rays: Float64Array, depth: Float64Array, nrm: Float32Array, cellK: number): boolean {
  const s = cellK * depth[a] * (across ? 1 : ASPECT) // 兩格在表面上大約離多遠
  const tol = 0.03 + 4 * s * s
  return misses(a, b, rays, depth, nrm, tol) || misses(b, a, rays, depth, nrm, tol)
}

/** 用 a 格的平面猜 b 格的深度：差太多回傳 true；a 的表面側對鏡頭（猜不準）回傳 false */
function misses(a: number, b: number, rays: Float64Array, depth: Float64Array, nrm: Float32Array, tol: number): boolean {
  const nx = nrm[3 * a]
  const ny = nrm[3 * a + 1]
  const nz = nrm[3 * a + 2]
  const nb = nx * rays[3 * b] + ny * rays[3 * b + 1] + nz * rays[3 * b + 2]
  if (nb > -0.2) return false
  const na = nx * rays[3 * a] + ny * rays[3 * a + 1] + nz * rays[3 * a + 2]
  return Math.abs((depth[a] * na) / nb - depth[b]) > tol
}

/** 球之類的小東西：投影出來不到一格寬就畫一個字（被擋住就不畫） */
function drawDot(cam: Camera, d: Dot, depth: Float64Array, val: Float32Array, mat: Uint8Array, glyph: Uint16Array, solid: Uint8Array): void {
  if (!cam.project(d.x, d.y, d.z)) return
  const pr = cam.pixelRadius(d.x, d.y, d.z, d.r) * ASPECT // 半徑幾個字元寬
  if (!d.force && pr > 0.7) return // 夠大，形狀本身就畫得出來
  const i = Math.floor(P[0])
  const j = Math.floor(P[1])
  if (i < 0 || i >= cam.W || j < 0 || j >= cam.H) return
  const idx = j * cam.W + i
  if (P[2] - d.r > depth[idx] + 0.02) return
  if (d.force && solid[idx] && mat[idx] === MAT.BALL) return // 殘影不要蓋掉球
  depth[idx] = P[2] - d.r
  val[idx] = d.v
  mat[idx] = d.mat
  solid[idx] = 1
  glyph[idx] = d.glyph ? d.glyph.charCodeAt(0) : pr > 0.32 ? 111 /* o */ : 42 /* * */
}

/** 細長的東西：投影出來比一格窄就沿著它畫一串 | / - \ */
function drawLine(cam: Camera, ln: Line, depth: Float64Array, val: Float32Array, mat: Uint8Array, glyph: Uint16Array, solid: Uint8Array): void {
  const [ax, ay, az] = ln.a
  const [bx, by, bz] = ln.b
  if (!cam.project(ax, ay, az)) return
  const c0 = P[0]
  const r0 = P[1]
  const z0 = P[2]
  if (!cam.project(bx, by, bz)) return
  const c1 = P[0]
  const r1 = P[1]
  const z1 = P[2]
  const pr = cam.pixelRadius((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2, ln.r) * ASPECT
  if (pr > 0.55) return // 夠粗，形狀本身就畫得出來
  const dc = c1 - c0
  const dr = r1 - r0
  const ang = (Math.atan2(-dr * ASPECT, dc) * 180) / Math.PI
  const a = ((ang % 180) + 180) % 180
  const ch = a < 22.5 || a >= 157.5 ? C_DASH : a < 67.5 ? C_SLASH : a < 112.5 ? C_BAR : C_BACK
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dc), Math.abs(dr) * ASPECT) * 1.5))
  for (let s = 0; s <= steps; s++) {
    const f = s / steps
    const i = Math.floor(c0 + dc * f)
    const j = Math.floor(r0 + dr * f)
    if (i < 0 || i >= cam.W || j < 0 || j >= cam.H) continue
    const idx = j * cam.W + i
    const z = z0 + (z1 - z0) * f
    if (z > depth[idx] + 0.05) continue
    depth[idx] = z
    val[idx] = ln.v
    mat[idx] = ln.mat
    solid[idx] = 1
    glyph[idx] = ch
  }
}
