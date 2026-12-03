/**
 * 只畫一個人（調身形、姿勢用），背面、側面、斜前方三張並排：
 *   pnpm figure [比賽時間] [誰：pitcher|batter|catcher|ump] [高]
 * 環境變數：NOBLEND=1 身體不平滑接起來（比對用）、NOSHADOW=1 不算影子、KS=0.6 融合半徑乘幾倍
 */
import { batterTrack, buildBat, catcherTrack, onBat, pitcherPose, umpTrack, BATTER_LOOK, CATCHER_LOOK, PITCHER_LOOK, UMP_LOOK, type BatterPose } from '../src/core/actors'
import { sample } from '../src/core/anim'
import { Camera, type CamSpec } from '../src/core/camera'
import { buildFigure, K, type Outfit, type Pose } from '../src/core/figure'
import { MAT } from '../src/core/grid'
import type { Blend } from '../src/core/blend'
import type { Prim } from '../src/core/prims'
import { DEFAULT_EDGE, type EdgeStyle } from '../src/core/edge'
import { render } from '../src/core/raycast'
import { add, type V3 } from '../src/core/vec'

const w = Number(process.argv[2] ?? 1.5)
const who = process.argv[3] ?? 'pitcher'
const H = Number(process.argv[4] ?? 56)
const W = Math.round(H * 0.95)

let pose: Pose
let look: Outfit
let bat: BatterPose | null = null
if (who === 'batter') { bat = sample(batterTrack(9.355, 0.8), w); pose = onBat(bat); look = BATTER_LOOK }
else if (who === 'catcher') { pose = sample(catcherTrack(9.376, [0.1, 0.8, 18.74]), w); look = CATCHER_LOOK }
else if (who === 'ump') { pose = sample(umpTrack(9.376), w); look = UMP_LOOK }
else { pose = pitcherPose(w); look = PITCHER_LOOK }

// KS=0.6：融合半徑全部乘 0.6（調半徑用）
const ks = Number(process.env.KS ?? 1)
for (const k of Object.keys(K) as (keyof typeof K)[]) K[k] *= ks
const prims: Prim[] = []
const blends: Blend[] = []
buildFigure(pose, look, { group: 16, blends: process.env.NOBLEND ? undefined : blends, fists: bat !== null }, prims)
if (bat) buildBat(bat, 16 + 7, prims)
const c: V3 = [pose.root[0], 0.98, pose.root[2]]
const views: [string, V3][] = [['背面', [0.0, 0.25, -5]], ['側面（三壘側）', [5, 0.25, 0]], ['斜前方', [-3.2, 0.5, 3.8]]]
const outs = views.map(([, off]) => {
  const cam = new Camera()
  const spec: CamSpec = { pos: add(c, off), look: c, box: [0.62, 1.12] }
  cam.set(W, H, spec)
  const g = render(cam, { prims, blends, shadowGroups: process.env.NOSHADOW ? [] : [prims], time: 0, focus: 0, dots: [], lines: [] }, false, (process.env.EDGE as EdgeStyle | undefined) ?? DEFAULT_EDGE)
  // 背景（地面、觀眾席…）清掉，只留人
  for (let k = 0; k < g.mat.length; k++) if (g.mat[k] < MAT.FLASH + 1 || g.mat[k] === MAT.LIGHT) g.chars[k] = 32
  return g.lines()
})
console.log(views.map(([n]) => n.padEnd(W - 2)).join(' | '))
for (let j = 0; j < H; j++) console.log(outs.map((o) => o[j]).join(' | '))
