/**
 * 精緻模式：不限制只用 16 個亮度字，看字元畫面能細到什麼程度（參考：用影像轉 ASCII 的工具做出來的那種密密麻麻、有顏色的字）。
 *
 * 跟原本的畫法用同一份打光結果（raycast.ts 的 shade()：每格一條視線，描邊的格子細分成 2 × 4 條），只換「挑字、上色」：
 *
 * - 亮度字從 16 階變成 70 階：Paul Bourke 的 70 階 ASCII 亮度表（照字型量到的墨水量重排）。
 *   幾個墨水量差不多的字（b d p q、J U Y X…）各分一小段亮度，同樣亮的地方會換著用，看起來是一片細細的紋理
 * - 描邊的格子（跟隔壁是不同東西）不再只從 ' - . _ | / \ 挑：2 × 4 個細分取樣點排成一個「形狀」，
 *   跟每個字的形狀（2 × 4 個區域各有多少墨水）比，挑最像的。做法照 Alex Harri 的
 *   〈ASCII characters are not pixels〉（2026）：字的形狀向量 + 對比加強，取樣點換成這裡本來就有的 2 × 4 個
 * - 每一格的顏色照打到的東西和亮度算（真彩色）；描邊格子的顏色照字的墨水落在哪幾個取樣點上
 *   （人跟背景各佔一半的格子，字畫在亮的那一半，顏色就是那一半的）
 * - 點字、方塊：每格 2 × 4 個點（或小方塊），用有序抖色（Bayer）決定亮哪幾個，等於每格多 8 倍的點
 * - 接觸陰影：形狀比對只看亮度，兩根一樣亮的手指中間就分不出來（原本的畫法是在交界畫 | 描邊）。
 *   真的照片裡分得出來，是因為縫隙裡照不到光（ambient occlusion）。所以描邊的格子裡，取樣點旁邊（細分的格子上下左右）
 *   有比較近的別的東西、別的部位，就照前後差多遠變暗：貼在一起的手指、握著的球、踩著的地面很暗，
 *   離很遠的背景（投手後面的草地）不變
 *
 * 字有兩種：字型裡的字（照字面用字型畫），和自己畫的（點字、方塊：字型常常沒有，有的也對不齊格子）。
 * 每個字的形狀要在瀏覽器裡量（platform/hifi-atlas.ts 畫在字元圖集上量墨水），這裡只管挑字。
 */
import type { Shaded } from './raycast'

/** 每格細分成 2 欄 × 4 列（跟 raycast.ts 描邊的細分取樣點一樣），第 sy * 2 + sx 個 */
export const SX = 2
export const SY = 4
export const SN = SX * SY

// ── 字 ─────────────────────────────────────────────────────────────
/** 自己畫的字：實心的多邊形、圓點。座標是格子裡的比例（0～1，往右、往下）；圓點的半徑以格寬為單位 */
export interface Proc {
  polys?: number[][]
  dots?: [number, number, number][]
}

export interface GlyphSpec {
  /** 印成文字時用哪個字（除錯、匯出用） */
  ch: string
  /** 自己畫（不給就用字型畫 ch） */
  proc?: Proc
}

/** 可以印的 ASCII（空白到 ~，95 個） */
export const PRINTABLE = Array.from({ length: 95 }, (_, k) => String.fromCharCode(32 + k)).join('')

/**
 * Paul Bourke 的 70 階 ASCII 亮度表（由暗到亮；原本是白底黑字由濃到淡，這裡倒過來）。
 * 參考作品（用影像轉 ASCII 的工具）臉上那片 Zqmw、JUYX、/|() 就是這張表
 */
export const RAMP70 = " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$"

/** 框線字：細的直線、橫線、斜線、圓角（字型都有，筆畫跟一般的字差不多粗） */
export const BOX_LINES = '─│╱╲╳╭╮╯╰┌┐└┘├┤┬┴┼'

/** 點字的點在格子裡的位置（2 欄 × 4 列）；r 是點的半徑（格寬） */
const BRAILLE_X = [0.3, 0.7]
const BRAILLE_Y = [0.125, 0.375, 0.625, 0.875]
const BRAILLE_R = 0.19
/** 第 sy * 2 + sx 個取樣點 → 點字的第幾個點（U+2800 起的位元：1 4 / 2 5 / 3 6 / 7 8） */
const BRAILLE_BIT = [0, 3, 1, 4, 2, 5, 6, 7]

/** 2 × 4 的圖樣（第 s 位 = 第 s 個取樣點亮）→ 點字 */
export function brailleChar(p: number): string {
  let bits = 0
  for (let s = 0; s < SN; s++) if (p & (1 << s)) bits |= 1 << BRAILLE_BIT[s]
  return String.fromCharCode(0x2800 + bits)
}

function brailleProc(p: number): Proc {
  const dots: [number, number, number][] = []
  for (let s = 0; s < SN; s++) if (p & (1 << s)) dots.push([BRAILLE_X[s % SX], BRAILLE_Y[(s / SX) | 0], BRAILLE_R])
  return { dots }
}

/** 2 × 4 的小方塊（Unicode 16 的 octant；字型大多還沒有，自己畫） */
function octantProc(p: number): Proc {
  const polys: number[][] = []
  for (let s = 0; s < SN; s++) {
    if (!(p & (1 << s))) continue
    const x0 = (s % SX) / SX
    const y0 = ((s / SX) | 0) / SY
    const x1 = x0 + 1 / SX
    const y1 = y0 + 1 / SY
    polys.push([x0, y0, x1, y0, x1, y1, x0, y1])
  }
  return { polys }
}

const rect = (x0: number, y0: number, x1: number, y1: number): Proc => ({ polys: [[x0, y0, x1, y0, x1, y1, x0, y1]] })

/** 貼著格子邊緣的細線（▔ ▁ ▏ ▕）：輪廓剛好在格子邊上的時候，比 _ - | 準 */
const EDGE_BARS: [string, Proc][] = [
  ['▔', rect(0, 0, 1, 0.125)],
  ['▁', rect(0, 0.875, 1, 1)],
  ['▏', rect(0, 0, 0.18, 1)],
  ['▕', rect(0.82, 0, 1, 1)],
]

/** 所有的字（第 0 個是空白）。名字（key）：字型的字、點字就是那個字本身，方塊是 'oct' + 圖樣 */
export const GLYPHS: GlyphSpec[] = []
export const GLYPH_INDEX = new Map<string, number>()
const addGlyph = (key: string, g: GlyphSpec): void => {
  if (GLYPH_INDEX.has(key)) return
  GLYPH_INDEX.set(key, GLYPHS.length)
  GLYPHS.push(g)
}
for (const c of PRINTABLE) addGlyph(c, { ch: c })
for (const c of BOX_LINES) addGlyph(c, { ch: c })
addGlyph('·', { ch: '·' })
for (const [c, proc] of EDGE_BARS) addGlyph(c, { ch: c, proc })
for (let p = 1; p < 256; p++) addGlyph(brailleChar(p), { ch: brailleChar(p), proc: brailleProc(p) })
for (let p = 1; p < 256; p++) addGlyph(`oct${p}`, { ch: p === 255 ? '█' : brailleChar(p), proc: octantProc(p) })

const idx = (key: string): number => {
  const k = GLYPH_INDEX.get(key)
  if (k === undefined) throw new Error(`沒有這個字：${key}`)
  return k
}

/** 字碼 → 第幾個字（紋理的針腳、小點、疊上去的字這種指定的字） */
export function glyphOfCode(code: number): number {
  return GLYPH_INDEX.get(String.fromCharCode(code)) ?? -1
}

// ── 畫質的選項 ──────────────────────────────────────────────────────
export type HiKey = 'ascii' | 'ext' | 'braille' | 'octant'

export interface Preset {
  key: HiKey
  name: string
  /**
   * shape：整格一樣的地方照亮度挑（fill），描邊的格子用形狀比（shape）；
   * pattern：每一格都是 2 × 4 個點（點字、方塊），亮哪幾個照抖色
   */
  kind: 'shape' | 'pattern'
  /** 亮度字（由暗到亮，第一個是空白） */
  fill: string[]
  /** 描邊的格子可以用哪些字（亮度字會自動加進來） */
  shape: string[]
  /** pattern：第 p 個圖樣 → 字 */
  pattern?: (p: number) => string
}

const BRAILLE_SMALL: string[] = [] // 一兩個點的點字：暗的地方、細的東西
for (let p = 1; p < 256; p++) {
  let n = 0
  for (let s = 0; s < SN; s++) if (p & (1 << s)) n++
  if (n <= 2) BRAILLE_SMALL.push(brailleChar(p))
}

export const PRESETS: Preset[] = [
  { key: 'ascii', name: 'ASCII 70 階', kind: 'shape', fill: Array.from(RAMP70), shape: Array.from(PRINTABLE) },
  {
    key: 'ext',
    name: '擴充字元',
    kind: 'shape',
    fill: Array.from(RAMP70),
    shape: [...PRINTABLE, ...BOX_LINES, '·', ...EDGE_BARS.map(([c]) => c), ...BRAILLE_SMALL],
  },
  { key: 'braille', name: '點字', kind: 'pattern', fill: [' '], shape: [], pattern: brailleChar },
  { key: 'octant', name: '方塊', kind: 'pattern', fill: [' '], shape: [], pattern: (p) => `oct${p}` },
]

export function presetByKey(key: string): Preset | undefined {
  return PRESETS.find((p) => p.key === key)
}

// ── 量出來的形狀 ─────────────────────────────────────────────────────
/**
 * 每個字（照 GLYPHS 的順序）在 2 × 4 個區域各被墨水蓋住幾成（0～1）。在瀏覽器裡畫在圖集上量（platform/hifi-atlas.ts），
 * 自己畫的字也可以用 procCover() 直接算（測試用）
 */
export type Covers = Float32Array

/** 自己畫的字直接算形狀（每個區域取 n × n 個點，看有幾個落在多邊形、圓點裡） */
export function procCover(proc: Proc, out: Float32Array = new Float32Array(SN), n = 12): Float32Array {
  out.fill(0)
  const aspect = 2 // 格子 1 : 2（圓點的半徑以格寬為單位）
  for (let s = 0; s < SN; s++) {
    const ax = (s % SX) / SX
    const ay = ((s / SX) | 0) / SY
    let hit = 0
    for (let b = 0; b < n; b++) {
      for (let a = 0; a < n; a++) {
        const x = ax + (a + 0.5) / (n * SX)
        const y = ay + (b + 0.5) / (n * SY)
        let on = false
        for (const [cx, cy, r] of proc.dots ?? []) {
          const dx = x - cx
          const dy = (y - cy) * aspect
          if (dx * dx + dy * dy <= r * r) on = true
        }
        for (const poly of proc.polys ?? []) if (!on && inside(poly, x, y)) on = true
        if (on) hit++
      }
    }
    out[s] = hit / (n * n)
  }
  return out
}

function inside(poly: number[], x: number, y: number): boolean {
  let c = false
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i]
    const yi = poly[i + 1]
    const xj = poly[j]
    const yj = poly[j + 1]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

// ── 一格畫面 ────────────────────────────────────────────────────────
/** 精緻模式的一格畫面：每格畫哪個字（GLYPHS 的第幾個）、什麼顏色（已經乘上亮度）、發多少光（光暈） */
export class HiFrame {
  glyph: Uint16Array
  rgb: Uint8Array
  mat: Uint8Array
  /** 每格發出多少光（字的墨水量 × 亮度；最濃的亮度字全亮 = 1） */
  light: Float32Array

  constructor(
    readonly W: number,
    readonly H: number,
  ) {
    this.glyph = new Uint16Array(W * H)
    this.rgb = new Uint8Array(W * H * 3)
    this.mat = new Uint8Array(W * H)
    this.light = new Float32Array(W * H)
  }

  /** 每一列的文字（除錯用） */
  lines(): string[] {
    const out: string[] = []
    for (let j = 0; j < this.H; j++) {
      let s = ''
      for (let i = 0; i < this.W; i++) s += GLYPHS[this.glyph[j * this.W + i]].ch
      out.push(s)
    }
    return out
  }
}

/** 把文字疊在第 j 列、第 i 格開始的地方（STRIKE! 大字）。空白蓋成黑底 */
export function putHi(f: HiFrame, j: number, i: number, text: string, rgb: readonly [number, number, number], mat: number): void {
  if (j < 0 || j >= f.H) return
  for (let k = 0; k < text.length; k++, i++) {
    if (i < 0 || i >= f.W) continue
    const q = j * f.W + i
    const g = glyphOfCode(text.charCodeAt(k))
    f.glyph[q] = g > 0 ? g : 0
    f.rgb[3 * q] = rgb[0]
    f.rgb[3 * q + 1] = rgb[1]
    f.rgb[3 * q + 2] = rgb[2]
    f.mat[q] = mat
    f.light[q] = g > 0 ? 1 : 0
  }
}

/** 彩色（照東西上色）、灰階、單色（跟原本的三種一樣） */
export type HiLook = 'color' | 'gray' | 'mono'

// 亮度 → 第幾階：跟 grid.ts 的灰階一樣，查表
const RES = 1024
const VMAX = 1.25
/** 墨水量差不到這麼多（最濃 = 1）就維持原本的順序（跟 platform/calibrate.ts 的 INK_TOL 一樣） */
const INK_TOL = 0.03
/** 形狀比對的對比加強（Alex Harri 的 global contrast）：取樣點除以最亮的那個、取這個次方、再乘回去 */
export const CONTRAST = 1.8
/** 描邊的字的亮度（跟原本描邊的字一樣：照這格的亮度，暗的也不會太暗） */
const edgeTone = (v: number): number => 0.35 + 0.65 * Math.min(1, v) ** 0.55
// 4 × 4 的 Bayer 抖色（點字、方塊）
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
/** 點字、方塊：亮度乘這個再跟抖色的門檻比（點字的點很小，亮一點才看得出形狀） */
const PATTERN_GAIN = 1.15
/** 接觸陰影：前後差 0 最多暗 AO_A，差 AO_G 公尺剩 1/e */
export const AO_A = 0.8
export const AO_G = 0.05
/** 細分格子的上下左右 */
const NB4 = [-1, 0, 1, 0, 0, -1, 0, 1]

/**
 * 一種畫質（選好的字、量好的形狀）。比對的結果會記下來（同樣的形狀不用再比一次），換畫質、換字型才重建
 */
export class HiStyle {
  readonly preset: Preset
  // 亮度字：第 m 級亮度畫哪個字、乘多少亮度
  private rampG: Uint16Array
  private rampB: Float32Array
  private firstInk = 0 // 最淡的那個字（實心的東西再暗也畫這個）
  private inkOf: Float32Array // 每個字的墨水量（最濃的亮度字 = 1）
  // 形狀比對
  private shapeG: Uint16Array
  private shapeD: Float32Array // 每個字 SN 個區域的墨水量（最濃的亮度字整格平均 = 1）
  private cache = new Map<number, number>()
  private inkCurve: Float32Array // 亮度 → 整格一樣的話該有多少墨水（照亮度字的表）
  private pat: Uint16Array | null = null
  // 每格的暫存
  private ao = new Float32Array(0) // 描邊格子的取樣點加上接觸陰影之後的亮度（照 slot 排）
  private t = new Float32Array(SN)
  private v = new Float32Array(SN)
  private m = new Uint8Array(SN)

  /** covers：每個字的形狀（GLYPHS.length × SN）；量不到（瀏覽器的字型沒這個字）就是全 0 */
  constructor(preset: Preset, covers: Covers) {
    this.preset = preset
    const N = GLYPHS.length
    const inkRaw = new Float32Array(N)
    for (let g = 0; g < N; g++) {
      let s = 0
      for (let k = 0; k < SN; k++) s += covers[g * SN + k]
      inkRaw[g] = s / SN
    }
    // 亮度字：照量到的墨水量排（只換差很多的），最濃的 = 1
    const fill = preset.fill.map(idx)
    const top = Math.max(...fill.map((g) => inkRaw[g])) || 1
    const order = fill.map((_, k) => k)
    for (let swapped = true; swapped;) {
      swapped = false
      for (let k = 1; k + 1 < order.length; k++) {
        if (inkRaw[fill[order[k]]] > inkRaw[fill[order[k + 1]]] + INK_TOL * top) {
          ;[order[k], order[k + 1]] = [order[k + 1], order[k]]
          swapped = true
        }
      }
    }
    const ramp = order.map((k) => fill[k])
    const ink = ramp.map((g) => inkRaw[g] / top)
    this.inkOf = new Float32Array(N)
    for (let g = 0; g < N; g++) this.inkOf[g] = inkRaw[g] / top
    this.rampG = new Uint16Array(RES + 1)
    this.rampB = new Float32Array(RES + 1)
    this.inkCurve = new Float32Array(RES + 1)
    const last = ramp.length - 1
    this.firstInk = ramp[Math.min(1, last)]
    for (let m = 0; m <= RES; m++) {
      const v = (m / RES) * VMAX
      const k = Math.min(last, Math.trunc(v * last + 0.5))
      const f = Math.min(last, Math.max(0, v * last))
      const i = Math.trunc(f)
      const inkI = i >= last ? ink[last] : ink[i] + (ink[i + 1] - ink[i]) * (f - i)
      let want = inkI * (0.42 + 0.58 * Math.min(1, v) ** 0.55)
      if (v > 1) want *= 1 + 0.6 * (v - 1)
      this.rampG[m] = ramp[k]
      this.rampB[m] = ink[k] > 0 ? Math.max(0.18, Math.min(1, want / ink[k])) : 0
      this.inkCurve[m] = inkI
    }
    // 形狀比對的字：亮度字 + 這種畫質另外給的字（量不到形狀的不要）
    const shape = [...new Set([...ramp, ...preset.shape.map(idx)])].filter((g) => g === 0 || inkRaw[g] > 0)
    this.shapeG = Uint16Array.from(shape)
    this.shapeD = new Float32Array(shape.length * SN)
    shape.forEach((g, k) => {
      for (let s = 0; s < SN; s++) this.shapeD[k * SN + s] = covers[g * SN + s] / top
    })
    if (preset.pattern) {
      this.pat = new Uint16Array(256)
      for (let p = 1; p < 256; p++) this.pat[p] = idx(preset.pattern(p))
    }
  }

  /** 亮度 v 的格子要畫的亮度字（GLYPHS 的第幾個） */
  rampGlyph(v: number): number {
    return this.rampG[Math.min(RES, Math.max(0, Math.trunc((v * RES) / VMAX)))]
  }

  /** 形狀 t（SN 個區域該有多少墨水）最像哪個字（GLYPHS 的第幾個） */
  match(t: Float32Array): number {
    return this.shapeG[this.nearest(t)]
  }

  /** 形狀 t 最像形狀比對的第幾個字（shapeG 的第幾個）。t 量化成每個區域 32 階記下來，同樣的形狀不用再比 */
  private nearest(t: Float32Array): number {
    let key = 0
    for (let s = 0; s < SN; s++) key = key * 32 + Math.min(31, Math.max(0, Math.trunc(t[s] * 32)))
    const hit = this.cache.get(key)
    if (hit !== undefined) return hit
    const { shapeG, shapeD } = this
    let best = 0
    let bd = Infinity
    for (let k = 0, n = shapeG.length; k < n; k++) {
      let d = 0
      const o = k * SN
      for (let s = 0; s < SN; s++) {
        const e = t[s] - shapeD[o + s]
        d += e * e
      }
      if (d < bd) {
        bd = d
        best = k
      }
    }
    if (this.cache.size > 200000) this.cache.clear()
    this.cache.set(key, best)
    return best
  }

  /** 亮度 v 的地方，整格一樣的話該有多少墨水（照亮度字的表；最濃的亮度字 = 1） */
  private inkAt(v: number): number {
    return this.inkCurve[Math.min(RES, Math.max(0, Math.trunc((v * RES) / VMAX)))]
  }

  /**
   * 把打光的結果換成字、上色。pal：每種東西的顏色（MAT 順序，RGB）
   */
  paint(sh: Shaded, pal: Uint8Array, look: HiLook, out: HiFrame): void {
    const { W, H, val, mat, glyph, solid, slot, sm } = sh
    const sv = this.occlude(sh)
    const { rampG, rampB, inkOf, t, v, m } = this
    const pattern = this.pat !== null
    const gray = look === 'gray'
    const mono = look === 'mono'
    const og = out.glyph
    const orgb = out.rgb
    const om = out.mat
    const ol = out.light
    const sc = RES / VMAX
    const set = (q: number, g: number, mt: number, r: number, gg: number, b: number, k: number): void => {
      og[q] = g
      om[q] = mt
      if (mono) {
        orgb[3 * q] = orgb[3 * q + 1] = orgb[3 * q + 2] = 229
        k = 0.9
      } else if (gray) {
        orgb[3 * q] = orgb[3 * q + 1] = orgb[3 * q + 2] = Math.min(255, 255 * k)
      } else {
        orgb[3 * q] = Math.min(255, r * k)
        orgb[3 * q + 1] = Math.min(255, gg * k)
        orgb[3 * q + 2] = Math.min(255, b * k)
      }
      ol[q] = Math.min(1.5, inkOf[g] * k)
    }
    for (let j = 0, q = 0; j < H; j++) {
      for (let i = 0; i < W; i++, q++) {
        const mt = mat[q] & 0x7f
        const pr = pal[3 * mt]
        const pg = pal[3 * mt + 1]
        const pb = pal[3 * mt + 2]
        const vq = val[q]
        // 指定的字（針腳、小點、細線）照原本的畫
        const fixed = glyph[q]
        if (fixed && !pattern) {
          const g = glyphOfCode(fixed)
          if (g > 0) {
            set(q, g, mt, pr, pg, pb, edgeTone(vq))
            continue
          }
        }
        const sl = slot[q]
        if (pattern) {
          // 每一格 2 × 4 個點：描邊的格子用細分取樣點，其他的用隔壁格子的亮度內插（只跟同一個東西、整格一樣的內插）
          if (sl >= 0) {
            for (let s = 0; s < SN; s++) {
              v[s] = sv[sl * SN + s]
              m[s] = sm[sl * SN + s] & 0x7f
            }
          } else this.interp(sh, i, j, v, m)
          let p = 0
          let on = 0
          let vs = 0
          let r = 0
          let gg = 0
          let b = 0
          for (let s = 0; s < SN; s++) {
            const x = 2 * i + (s % SX)
            const y = 4 * j + ((s / SX) | 0)
            const thr = (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16
            if (Math.min(1, v[s] * PATTERN_GAIN) <= thr) continue
            p |= 1 << s
            on++
            vs += v[s]
            const ms = m[s]
            r += pal[3 * ms]
            gg += pal[3 * ms + 1]
            b += pal[3 * ms + 2]
          }
          if (p === 0) {
            if (solid[q] && vq > 0) {
              // 實心的東西再暗也畫一個點（最亮的那個取樣點）
              let bs = 0
              for (let s = 1; s < SN; s++) if (v[s] > v[bs]) bs = s
              set(q, this.pat![1 << bs], mt, pr, pg, pb, 0.3)
            } else set(q, 0, mt, 0, 0, 0, 0)
            continue
          }
          const vm = vs / on
          set(q, this.pat![p], m[0], r / on, gg / on, b / on, 0.45 + 0.55 * Math.min(1, vm) ** 0.6)
          continue
        }
        if (sl < 0) {
          // 整格一樣：照亮度挑
          const mm = Math.min(RES, Math.max(0, Math.trunc(vq * sc)))
          let g = rampG[mm]
          let k = rampB[mm]
          if (g === 0 && solid[q] && vq > 0) {
            g = this.firstInk
            k = 0.3
          }
          set(q, g, mt, pr, pg, pb, k)
          continue
        }
        // 描邊的格子：2 × 4 個取樣點排成的形狀 → 最像的字
        let M = 0
        for (let s = 0; s < SN; s++) {
          v[s] = sv[sl * SN + s]
          m[s] = sm[sl * SN + s] & 0x7f
          t[s] = this.inkAt(v[s])
          if (t[s] > M) M = t[s]
        }
        if (M <= 0) {
          set(q, 0, mt, 0, 0, 0, 0)
          continue
        }
        for (let s = 0; s < SN; s++) t[s] = M * (t[s] / M) ** CONTRAST
        const k = this.nearest(t)
        const g = this.shapeG[k]
        if (g === 0) {
          if (solid[q] && vq > 0) set(q, this.firstInk, mt, pr, pg, pb, 0.3)
          else set(q, 0, mt, 0, 0, 0, 0)
          continue
        }
        // 顏色、亮度：字的墨水落在哪幾個取樣點，就用那幾個的；材質（光暈的顏色）是墨水最多、最亮的那個取樣點的
        const d0 = k * SN
        let ws = 0
        let vs = 0
        let r = 0
        let gg = 0
        let b = 0
        let best = 0
        let bw = -1
        for (let s = 0; s < SN; s++) {
          const w = this.shapeD[d0 + s] + 1e-3
          ws += w
          vs += w * v[s]
          const ms = m[s]
          r += w * pal[3 * ms]
          gg += w * pal[3 * ms + 1]
          b += w * pal[3 * ms + 2]
          if (w * v[s] > bw) {
            bw = w * v[s]
            best = s
          }
        }
        set(q, g, m[best], r / ws, gg / ws, b / ws, edgeTone(vs / ws))
      }
    }
  }

  /**
   * 接觸陰影：描邊格子的每個取樣點，看細分格子上下左右四個點（可能在隔壁格子；隔壁沒細分就用那一格中心的視線），
   * 有別的東西、別的部位比它近（差超過容許值），就照差多遠變暗。容許值：同一個斜的表面，相鄰兩個取樣點本來就會差一點
   */
  private occlude(sh: Shaded): Float32Array {
    const { W, H, slot, sv, sd, so, sg, depth, oid, gid, cellK } = sh
    if (this.ao.length < sv.length) this.ao = new Float32Array(sv.length)
    const ao = this.ao
    const GW = W * SX
    const GH = H * SY
    for (let q = 0, n = W * H; q < n; q++) {
      const sl = slot[q]
      if (sl < 0) continue
      const i = q % W
      const j = (q - i) / W
      for (let s = 0; s < SN; s++) {
        const k = sl * SN + s
        const x = i * SX + (s % SX)
        const y = j * SY + ((s / SX) | 0)
        const dp = sd[k]
        const op = so[k]
        const gp = sg[k]
        const tol = 0.003 + 0.75 * cellK * dp
        let gap = Infinity
        for (let e = 0; e < 8; e += 2) {
          const xx = x + NB4[e]
          const yy = y + NB4[e + 1]
          if (xx < 0 || yy < 0 || xx >= GW || yy >= GH) continue
          const c = ((yy / SY) | 0) * W + ((xx / SX) | 0)
          const sc = slot[c]
          let d: number
          let o: number
          let g: number
          if (sc >= 0) {
            const kk = sc * SN + (yy % SY) * SX + (xx % SX)
            d = sd[kk]
            o = so[kk]
            g = sg[kk]
          } else {
            d = depth[c]
            o = oid[c]
            g = gid[c]
          }
          if ((o !== op || g !== gp) && d < dp - tol && dp - d < gap) gap = dp - d
        }
        ao[k] = gap === Infinity ? sv[k] : sv[k] * (1 - AO_A * Math.exp(-gap / AO_G))
      }
    }
    return ao
  }

  /** 整格一樣的格子：2 × 4 個點的亮度用隔壁格子的中心內插（只跟同一個東西、也是整格一樣的格子內插） */
  private interp(sh: Shaded, i: number, j: number, v: Float32Array, m: Uint8Array): void {
    const { W, H, val, mat, oid, slot } = sh
    const q = j * W + i
    const c = val[q]
    const o = oid[q]
    const mt = mat[q] & 0x7f
    const nb = (ii: number, jj: number): number => {
      if (ii < 0 || ii >= W || jj < 0 || jj >= H) return c
      const k = jj * W + ii
      return oid[k] === o && slot[k] < 0 ? val[k] : c
    }
    const L = nb(i - 1, j)
    const R = nb(i + 1, j)
    const U = nb(i, j - 1)
    const D = nb(i, j + 1)
    const UL = nb(i - 1, j - 1)
    const UR = nb(i + 1, j - 1)
    const DL = nb(i - 1, j + 1)
    const DR = nb(i + 1, j + 1)
    for (let s = 0; s < SN; s++) {
      const sx = s % SX
      const sy = (s / SX) | 0
      const wx = 0.25 // 取樣點離格子中心 1/4 格寬
      const wy = sy === 0 || sy === 3 ? 0.375 : 0.125
      const h = sx === 0 ? L : R
      const vv = sy < 2 ? U : D
      const d = sx === 0 ? (sy < 2 ? UL : DL) : sy < 2 ? UR : DR
      v[s] = (1 - wx) * (1 - wy) * c + wx * (1 - wy) * h + (1 - wx) * wy * vv + wx * wy * d
      m[s] = mt
    }
  }
}
