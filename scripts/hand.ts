/**
 * 握球除錯：只畫手和球，從正面（捕手那邊看過去）、手背、食指側、小指側、上面看，再加上 S2 握球特寫實際的那一格。
 * 終端機印出文字；給了 PNG 路徑就另外輸出一張圖（每格塗成材質的顏色：皮膚、球、紅色縫線），看手形、縫線位置用。
 *   pnpm hand [球種] [png 路徑] [欄數]
 * 環境變數：FROM=two MIX=0.5 LIFT=1 看換握法的中間（從 FROM 換到球種，MIX 0～1、LIFT 指尖抬起多少）；W=4.6 S2 那一格的比賽時間；
 *   VIEW=front S2 用正面的拍法（預設 pov 投手視角）；HL=ring,pinky 把那幾根手指塗成藍色（PNG 裡分得出是哪一根）
 */
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { Camera, type CamSpec } from '../src/core/camera'
import { direct, makeCast } from '../src/core/director'
import { CHARS, MAT, type Grid } from '../src/core/grid'
import { buildHand, FINGERS, gripByKey, gripPoses, GRIPS, seamNear, type HandState } from '../src/core/hand'
import { makePlan } from '../src/core/pitch'
import { GRIP_VIEWS, type GripView } from '../src/core/actors'
import type { Blend } from '../src/core/blend'
import type { Prim } from '../src/core/prims'
import { render } from '../src/core/raycast'
import { add, cross, dot, len, norm, rotate, scale, sub, toWorld, type Basis, type V3 } from '../src/core/vec'

const grip = gripByKey(process.argv[2] ?? 'four')
const png = process.argv[3]
const COLS = Number(process.argv[4] ?? 64)
const ROWS = Math.round(COLS / 2)
const from = gripByKey(process.env.FROM ?? grip.key)
const st: HandState = { from, to: grip, mix: Number(process.env.MIX ?? 1), lift: Number(process.env.LIFT ?? 0), release: null, flick: 0 }

// 手的座標：轉 180 度讓光從掌心那邊（正面）打過來，正面看得到縫線
const hb: Basis = { x: [-1, 0, 0], y: [0, 1, 0], z: [0, 0, -1] }
const O: V3 = [0, 1.6, 0]
const prims: Prim[] = []
const blends: Blend[] = []
const { ball } = buildHand(O, hb, st, 23, prims, true, process.env.NOBLEND ? undefined : blends)
// 要看清楚的手指塗成藍色（手套的材質）
const hl = (process.env.HL ?? '').split(',').filter(Boolean).map((f) => 23 + 3 + FINGERS.indexOf(f as (typeof FINGERS)[number]))
for (const p of prims) if (hl.includes(p.group)) p.mat = MAT.GLOVE
const H = (p: V3): V3 => toWorld(hb, p)

/** 從手的座標的方向 dir 看球心，畫面上 up 方向朝上 */
function view(dir: V3, up: V3, half = 0.082): Grid {
  const pos = add(ball, scale(norm(H(dir)), 0.36))
  const f = norm(sub(ball, pos))
  const r0 = norm(cross([0, 1, 0], f))
  const u0 = cross(f, r0)
  const want = norm(sub(H(up), scale(f, dot(H(up), f))))
  const a = Math.atan2(dot(want, r0), dot(want, u0))
  // 試兩個方向，挑轉完之後 up 最接近 want 的
  const roll = dot(rotate(u0, f, a), want) > dot(rotate(u0, f, -a), want) ? a : -a
  const spec: CamSpec = { pos, look: ball, box: [half, half], roll }
  const cam = new Camera()
  cam.set(COLS, ROWS, spec)
  const g = render(cam, { prims, blends, shadowGroups: [prims], time: 0, focus: 0, dots: [], lines: [] }, false)
  const keep = [MAT.SKIN, MAT.BALL, MAT.SEAM, MAT.GLOVE]
  for (let k = 0; k < g.mat.length; k++) if (!keep.includes(g.mat[k] & 0x7f)) {
    g.chars[k] = 32
    g.mat[k] = 0
  }
  return g
}

const views: [string, Grid][] = [
  ['正面（捕手看）', view([0, 0.25, 1], [0, 1, 0])],
  ['手背', view([0, 0.35, -1], [0, 1, 0])],
  ['上面（手指在縫線上）', view([0, 1, -0.25], [0, 0, 1])],
  ['食指側', view([-1, 0.15, 0.1], [0, 1, 0])],
  ['小指側', view([1, 0.15, 0.1], [0, 1, 0])],
]

// S2 實際的那一格（握法換到 grip 之後）
{
  const v = (process.env.VIEW ?? 'pov') as GripView
  const plan = makePlan(from, grip, GRIP_VIEWS.includes(v) ? v : 'pov')
  const cast = makeCast(plan)
  const cam = new Camera()
  const cut = direct(plan, cast, Number(process.env.W ?? 5.9), cam, COLS * 2, ROWS * 2, 0)
  views.push(['S2 握球特寫', render(cam, cut.world, false)])
}

for (const [name, g] of views.slice(0, 5)) {
  console.log(`── ${name}`)
  console.log(g.lines().join('\n'))
}

// ── PNG：每格一個色塊 ──
if (png) {
  const CW = 5
  const CH = 10
  const color = (m: number, ch: number): [number, number, number] => {
    const i = CHARS.indexOf(String.fromCharCode(ch))
    const v = i >= 0 ? i / (CHARS.length - 1) : 0.6
    const k = m & 0x7f
    if (k === MAT.SEAM) return [200 * (0.45 + 0.55 * v), 40, 40]
    if (k === MAT.BALL) return [240 * v, 236 * v, 222 * v]
    if (k === MAT.SKIN) return [235 * v, 175 * v, 130 * v]
    if (k === MAT.GLOVE) return [90 * v + 20, 150 * v + 20, 255 * v]
    if (k === 0 || ch === 32) return [22, 22, 30]
    return [90 * v + 20, 100 * v + 20, 140 * v + 30]
  }
  // 版面：前五張一排三張，S2 放最後一排（兩倍大）
  const tiles: { g: Grid; x: number; y: number; s: number }[] = []
  const tw = COLS * CW + 8
  const th = ROWS * CH + 8
  views.slice(0, 5).forEach(([, g], k) => tiles.push({ g, x: (k % 3) * tw, y: Math.floor(k / 3) * th, s: 1 }))
  tiles.push({ g: views[5][1], x: 0, y: 2 * th, s: 1 })
  const IW = 3 * tw
  const IH = 2 * th + ROWS * 2 * CH + 8
  const img = new Uint8Array(IW * IH * 3).fill(8)
  for (const t of tiles) {
    const { g } = t
    for (let j = 0; j < g.H; j++) {
      for (let i = 0; i < g.W; i++) {
        const c = color(g.mat[j * g.W + i], g.chars[j * g.W + i])
        for (let y = 0; y < CH; y++) {
          for (let x = 0; x < CW; x++) {
            const px = t.x + i * CW + x
            const py = t.y + j * CH + y
            if (px >= IW || py >= IH) continue
            const o = 3 * (py * IW + px)
            img[o] = c[0]
            img[o + 1] = c[1]
            img[o + 2] = c[2]
          }
        }
      }
    }
  }
  writeFileSync(png, encodePng(img, IW, IH))
  console.log(`png: ${png}`)
}
console.log(`grip=${grip.key} from=${from.key} mix=${st.mix} lift=${st.lift}  grips: ${GRIPS.map((g) => g.key).join(' ')}`)

// ── 每根手指：關節角度（度）、指尖離縫線多遠、手指順著縫線還是橫跨 ──
const deg = (r: number): string => ((r * 180) / Math.PI).toFixed(0).padStart(4)
const poses = gripPoses(grip)
for (const f of FINGERS) {
  const { pose, pts } = poses[f]
  const n = norm(grip.tips[f])
  const s = seamNear(grip, n)
  // 手指在指尖那裡的走向（最後一節）投影到球面的切線
  const run = norm(sub(pts[3], pts[2]))
  const tan = norm(sub(run, scale(n, dot(run, n))))
  const rel = s ? `縫線 ${s.mm.toFixed(1).padStart(5)} mm，${Math.abs(dot(tan, s.run)) > 0.7 ? '順著' : Math.abs(dot(tan, s.run)) < 0.4 ? '橫跨' : '斜的'}（cos ${Math.abs(dot(tan, s.run)).toFixed(2)}）` : '離縫線很遠（皮面上）'
  const reach = len(sub(pts[3], add(grip.ball, scale(n, 0.0373 + 0.0085))))
  console.log(`${f.padEnd(6)} 擺${deg(pose.abd)} 彎${deg(pose.a[0])}${deg(pose.a[1])}${deg(pose.a[2])}  指尖差 ${(reach * 1000).toFixed(1)} mm  ${rel}`)
}

function encodePng(rgb: Uint8Array, w: number, h: number): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0
    Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1)
  }
  const crcTable = new Int32Array(256).map((_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c
  })
  const crc = (b: Buffer): number => {
    let c = -1
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8)
    return (c ^ -1) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const c = Buffer.alloc(4)
    c.writeUInt32BE(crc(td))
    return Buffer.concat([len, td, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
