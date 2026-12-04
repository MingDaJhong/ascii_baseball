/**
 * 打光的 worker（platform/shade-pool.ts 開的）：自己照同樣的球種、時間重建同一格的場景（core/director.ts 的 direct()，
 * 沒有亂數、不記前一格，同樣的輸入一定得到同樣的場景），只算分到的那幾列，切出來傳回去。
 * 同一格分到好幾段的話，場景只建一次
 */
import { Camera } from '../core/camera'
import { direct, makeCast, type Cast } from '../core/director'
import { gripByKey } from '../core/hand'
import { makePlan, type Plan } from '../core/pitch'
import { shade, type World } from '../core/raycast'
import { bandBuffers, cutBand } from '../core/shade-bands'
import type { BandJob, BandReply, WarmJob } from './shade-pool'

let planKey = ''
let plan: Plan | null = null
let cast: Cast | null = null
let frameId = -1
let world: World | null = null
const cam = new Camera()
let mat = new Uint8Array(0)

const reply = (msg: BandReply, transfer: ArrayBuffer[] = []): void => self.postMessage(msg, { transfer })

/** 熱身：幾個鏡頭各畫一張小的（兩種輪廓都算），讓 JIT 先把打光的程式編好 */
function warmUp(): void {
  const p = makePlan(gripByKey('four'), gripByKey('curve'), 'pov')
  const c = makeCast(p)
  const W = 96
  const H = 32
  const m = new Uint8Array(W * H)
  for (const w of [1.5, 4.6, 8.9, 13]) {
    const wd = direct(p, c, w, cam, W, H, 0).world
    for (const edges of ['none', 'ascii'] as const) cutBand(shade(cam, wd, edges, m, [0, H]), 0, H)
  }
}

self.onmessage = (e: MessageEvent<BandJob | WarmJob>): void => {
  if ('warm' in e.data) {
    try {
      warmUp()
    } catch {
      // 熱身失敗也沒關係，真的工作來了再說
    }
    reply({ warm: true })
    return
  }
  const job = e.data
  const t0 = performance.now()
  try {
    const key = `${job.from} ${job.to} ${job.view}`
    if (key !== planKey || plan === null || cast === null) {
      plan = makePlan(gripByKey(job.from), gripByKey(job.to), job.view)
      cast = makeCast(plan)
      planKey = key
      frameId = -1
    }
    if (job.id !== frameId || world === null) {
      world = direct(plan, cast, job.w, cam, job.W, job.H, job.time).world
      frameId = job.id
    }
    const t1 = performance.now()
    if (mat.length !== job.W * job.H) mat = new Uint8Array(job.W * job.H)
    const sh = shade(cam, world, job.edges, mat, [job.j0, job.j1])
    const t2 = performance.now()
    const band = cutBand(sh, job.j0, job.j1)
    reply({ id: job.id, band, ms: [t1 - t0, t2 - t1, performance.now() - t2] }, bandBuffers(band))
  } catch (err) {
    reply({ id: job.id, error: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) })
  }
}
