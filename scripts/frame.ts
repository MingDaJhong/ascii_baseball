/**
 * 在終端機印出某一格（除錯、調構圖用）：
 *   node --experimental-transform-types --no-warnings --import ./scripts/ts-resolve.mjs scripts/frame.ts <w> [寬] [高] [球種]
 *   EDGE=old 用舊的輪廓字（core/edge.ts）
 */
import { Camera } from '../src/core/camera'
import { direct, makeCast } from '../src/core/director'
import { GRIPS, gripByKey } from '../src/core/hand'
import { makePlan } from '../src/core/pitch'
import { DEFAULT_EDGE, type EdgeStyle } from '../src/core/edge'
import { render } from '../src/core/raycast'

const w = Number(process.argv[2] ?? 1)
const W = Number(process.argv[3] ?? 160)
const H = Number(process.argv[4] ?? 50)
const plan = makePlan(GRIPS[0], gripByKey(process.argv[5] ?? 'curve'))
const cast = makeCast(plan)
const cam = new Camera()
const t0 = performance.now()
const cut = direct(plan, cast, w, cam, W, H, 0)
const grid = render(cam, cut.world, false, (process.env.EDGE as EdgeStyle | undefined) ?? DEFAULT_EDGE)
const ms = performance.now() - t0
console.log(grid.lines().join('\n'))
console.log(`shot ${cut.shot.id} ${cut.shot.name}  ${W}x${H}  ${ms.toFixed(1)} ms  prims=${cut.world.prims.length}`)
console.log(`release=${plan.release.map((v) => v.toFixed(2))} wRel=${plan.wRelease} wCross=${plan.wCross.toFixed(3)} wCatch=${plan.wCatch.toFixed(3)} dur=${plan.duration.toFixed(2)}`)
