/**
 * 字元畫面（Grid）和亮度 → 字元的對照。做法照抄 ../ascii-animation-web 的 render.ts：
 *
 * - 每一格是一個 ASCII 字元，亮度挑 CHARS 裡的字（照 Menlo 的墨水量由暗到亮排好）
 * - 灰階模式（tone）：字再用終端機 256 色的灰階調亮暗，字只有 16 種濃淡，灰階補中間的層次
 * - mat：每一格畫的是什麼東西（草地、球衣、球…），platform/screen.ts 照 PALETTE 上色、決定光暈
 *
 * 跟保齡球版不一樣的只有 MAT 的種類（換成棒球場上的東西）。
 */

// 由暗到亮的字元。照等寬字型（Menlo）實際的墨水量排序，INK 是量到的墨水量（@ = 1）。
export const CHARS = ' .-:;+=cx*oXaO#@'
export const INK = [0.0, 0.17, 0.22, 0.28, 0.36, 0.41, 0.45, 0.49, 0.53, 0.54, 0.67, 0.73, 0.74, 0.88, 0.9, 1.0]
export const ASPECT = 2.0 // 字元的高寬比：一列的高度約等於兩個字元寬

/**
 * 每一格畫的是什麼東西（Grid.mat）。低 7 位元是種類；LITERAL 那一位表示這格的字是「照字面」的
 * （描邊字元、疊上去的文字），不是亮度字元，字型校正重排亮度字元時不能換掉它。
 * 新的東西要上色就加一種，再到 platform/screen.ts 的 PALETTE 加顏色（最多 40 種，見 webgl.ts 的 MAX_MATS）。
 */
export const MAT = {
  NONE: 0,
  SKY: 1, // 夜空
  GRASS: 2, // 草地
  DIRT: 3, // 紅土（投手丘、本壘附近、跑壘道）
  CHALK: 4, // 白線、投手板
  PLATE: 5, // 本壘板
  WALL: 6, // 本壘後方的護牆
  CROWD_A: 7, // 觀眾（三種顏色輪流，看起來比較熱鬧）
  CROWD_B: 8,
  CROWD_C: 9,
  FLASH: 10, // 觀眾席的閃光燈
  JERSEY: 11, // 主隊白色球衣（投手、捕手）
  NAVY: 12, // 帽子、襪子、內衣袖子、腰帶
  SKIN: 13,
  GLOVE: 14, // 投手手套
  AWAY: 15, // 客隊灰色球衣（打者）
  HELMET: 16, // 打擊頭盔
  BAT: 17,
  BALL: 18,
  SEAM: 19, // 球的紅色縫線
  GEAR: 20, // 捕手護具
  UMP: 21, // 裁判上衣
  UMP_PANTS: 22,
  SHOE: 23,
  NUMBER: 24, // 背號
  TEXT: 25, // 疊上去的文字
  STRIKE: 26, // STRIKE! 大字
  LIGHT: 27, // 球場的燈
  MITT: 28, // 捕手手套
  TRAIL: 29, // 快速移動的球留下的殘影
  HAIR: 30, // 帽子底下露出來的頭髮
} as const
export const MAT_COUNT = 31
export const LITERAL = 0x80

/** 一格畫面：W × H 個字元，攤平成一維。 */
export class Grid {
  /** 每一格的字元（UTF-16 碼）；0 = 寬字元的右半格 */
  chars: Uint16Array
  /** 每一格的灰階色碼（終端機 256 色：232~255 是灰階、231 是全白）；-1 = 預設顏色。單色模式是 null */
  tone: Int16Array | null
  /** 每一格畫的是什麼東西（MAT） */
  mat: Uint8Array

  constructor(
    public W: number,
    public H: number,
    tone: boolean,
  ) {
    this.chars = new Uint16Array(W * H).fill(32)
    this.tone = tone ? new Int16Array(W * H).fill(-1) : null
    this.mat = new Uint8Array(W * H)
  }

  /** 每一列的文字（測試、除錯用） */
  lines(): string[] {
    const out: string[] = []
    for (let j = 0; j < this.H; j++) {
      let s = ''
      for (let i = 0; i < this.W; i++) {
        const c = this.chars[j * this.W + i]
        if (c) s += String.fromCharCode(c)
      }
      out.push(s)
    }
    return out
  }
}

// ── 亮度 → 字元、灰階 ────────────────────────────────────────────
// 終端機 256 色裡的灰階：232~255 是 8, 18, ..., 238；231 是全白
export const GRAY_CODES: [number, number][] = []
for (let k = 0; k < 24; k++) GRAY_CODES.push([8 + 10 * k, 232 + k])
GRAY_CODES.push([255, 231])
export const GRAY_OF = new Int16Array(256) // 0~255 → 最接近的灰階色碼
for (let g = 0; g < 256; g++) {
  let best = GRAY_CODES[0]
  for (const c of GRAY_CODES) if (Math.abs(c[0] - g) < Math.abs(best[0] - g)) best = c
  GRAY_OF[g] = best[1]
}
export const TONE_RES = 1024
export const TONE_MAX = 1.25

/**
 * 灰階模式下，亮度 v 該用哪個字、字要多亮。
 * 字照原本的方式挑（v 平均分到 16 個字），亮暗則讓「字的墨水量 × 灰階」隨 v 連續變化：
 * 在兩個字的中間也能分出深淺；再加一點對比，暗的退後、亮的跳出來。
 */
function toneCurve(v: number): [number, number] {
  const top = CHARS.length - 1
  const k = Math.min(top, Math.trunc(v * top + 0.5))
  const f = Math.min(top, Math.max(0.0, v * top))
  const i = Math.trunc(f)
  const ink = i >= top ? INK[i] : INK[i] + (INK[i + 1] - INK[i]) * (f - i)
  let want = ink * (0.42 + 0.58 * Math.min(1.0, v) ** 0.55)
  if (v > 1) want *= 1 + 0.6 * (v - 1) // 高光可以比 @ 本身更亮（灰階到全白）
  const t = INK[k] > 0 ? want / INK[k] : 0.0
  return [k, Math.max(0.18, Math.min(1.0, t))]
}

export const TONE_K = new Int8Array(TONE_RES + 1)
export const TONE_B = new Float64Array(TONE_RES + 1)
for (let n = 0; n <= TONE_RES; n++) {
  const [k, b] = toneCurve((n / TONE_RES) * TONE_MAX)
  TONE_K[n] = k
  TONE_B[n] = b
}

export const CHAR_CODES = Array.from(CHARS, (c) => c.charCodeAt(0))

// ── 疊在畫面上的文字 ─────────────────────────────────────────────
/** 把 text 疊在第 j 列、第 i 格開始的地方（只放 ASCII；中文字都放在畫面外的 HTML） */
export function put(grid: Grid, j: number, i: number, text: string, m: number = MAT.TEXT, gray = -1): void {
  if (j < 0 || j >= grid.H) return
  const { W, chars, tone, mat } = grid
  m |= LITERAL
  for (let k = 0; k < text.length; k++, i++) {
    if (i < 0 || i >= W) continue
    const idx = j * W + i
    const c = text.charCodeAt(k)
    if (c === 32) {
      // 大字裡的空白：蓋成黑底，字才看得清楚
      chars[idx] = 32
      mat[idx] = m
      continue
    }
    chars[idx] = c
    mat[idx] = m
    if (tone) tone[idx] = gray
  }
}

// 大字（每個 # 會畫成兩個字元寬，比例才不會太瘦）
const FONT: Record<string, string[]> = {
  S: [' ####', '#    ', ' ### ', '    #', '#### '],
  T: ['#####', '  #  ', '  #  ', '  #  ', '  #  '],
  R: ['#### ', '#   #', '#### ', '#  # ', '#   #'],
  I: ['###', ' # ', ' # ', ' # ', '###'],
  K: ['#   #', '#  # ', '###  ', '#  # ', '#   #'],
  E: ['#####', '#    ', '#### ', '#    ', '#####'],
  '!': ['#', '#', '#', ' ', '#'],
}

/** 大字的每一列（含上下左右的留白）。畫面夠寬就畫成兩倍寬。 */
export function banner(text: string, W: number): string[] {
  let lines: string[] = []
  for (let r = 0; r < 5; r++) lines.push(Array.from(text, (c) => FONT[c][r]).join(' '))
  // 兩邊至少各留 6 格才畫兩倍寬（貼齊邊緣的字在手機上會被切掉）
  if (lines[0].length * 2 + 12 <= W) lines = lines.map((line) => Array.from(line, (ch) => ch + ch).join(''))
  const width = lines[0].length + 4
  const pad = ' '.repeat(width)
  return [pad, ...lines.map((line) => '  ' + line + '  '), pad]
}

/** 大字一共幾列高（含上下留白） */
export const BANNER_ROWS = 7

export function putBanner(grid: Grid, text: string, j0: number, m: number = MAT.STRIKE): void {
  const lines = banner(text, grid.W)
  const i0 = Math.max(0, Math.trunc((grid.W - lines[0].length) / 2))
  lines.forEach((line, dj) => put(grid, j0 + dj, i0, line, m))
}
