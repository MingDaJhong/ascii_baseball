/**
 * 多執行緒打光：開幾個 worker（platform/shade-worker.ts），一格畫面切成一個 worker 一段（每段幾列），一次全部分出去，
 * 全部回來再拼成一整張（core/shade-bands.ts）。
 *
 * 怎麼分：每一列要算多久差很多（手指特寫、人多的地方慢，天空快），平均切的話大家都在等最慢的那一段。
 * 相鄰兩格畫面幾乎一樣，所以記下上一格每一列花多久，照這個切成「預估一樣久」的幾段。
 * 每段前後要多算一兩列（輪廓要看上下一格），切太多段反而多做很多，所以一個 worker 只拿一段；
 * 也不做「誰先做完再拿下一段」：每拿一段都要等主執行緒回應，主執行緒在忙（畫上一格、算字幕）的時候 worker 就閒著
 *
 * 光線追蹤是一格一格獨立的，幾乎可以照核心數加速；打光的結果跟只用一個執行緒算的一模一樣（tests/shade-bands.test.ts）。
 * 拼好的那一張（ShadedFrame）下一次 shade() 會蓋掉，要在 resolve 之後馬上用完
 */
import type { GripView } from '../core/actors'
import type { EdgeStyle } from '../core/edge'
import { ShadedFrame, splitByCost, type Band } from '../core/shade-bands'

/** 一格畫面：球種（握法的名字）、拍法、時間、大小、輪廓的字（精緻模式是 'none'） */
export interface ShadeJob {
  from: string
  to: string
  view: GripView
  w: number
  time: number
  W: number
  H: number
  edges: EdgeStyle | 'none'
}

/** 給 worker 的：這一格的第 j0 ～ j1 - 1 列 */
export interface BandJob extends ShadeJob {
  id: number
  j0: number
  j1: number
}

/** 剛開好的 worker 先熱身（JIT 編譯好），回 { warm: true } 才開始分工作給它 */
export interface WarmJob {
  warm: true
}

/** ms：worker 重建場景、打光、切出來各花多久 */
export type BandReply =
  | { id: number; band: Band; ms: [number, number, number]; error?: undefined; warm?: undefined }
  | { id: number; error: string; band?: undefined; warm?: undefined }
  | { warm: true; id?: undefined }

/** 上一格的統計（除錯用）：從送出去到拼好花多久、worker 加起來各做了多久、最慢的一段 */
export interface PoolStats {
  wall: number
  direct: number
  shade: number
  cut: number
  merge: number
  slowest: number
  bands: number
}

/** 上一格每列花多久跟更早的平均：新的佔多少（鏡頭一切換，幾格以內就跟上） */
const COST_MIX = 0.5

export class ShadePool {
  private workers: Worker[] = []
  private frame = new ShadedFrame()
  /** 每一列打光大約花多久（上一格量的；沒量過的列當成一樣） */
  private cost = new Float64Array(0)
  private seq = 0
  private busy = false
  private warmed = 0
  /** 上一格的統計 */
  stats: PoolStats = { wall: 0, direct: 0, shade: 0, cut: 0, merge: 0, slowest: 0, bands: 0 }

  private constructor(n: number) {
    for (let k = 0; k < n; k++) {
      const wk = new Worker(new URL('./shade-worker.ts', import.meta.url), { type: 'module', name: `shade-${k}` })
      // 熱身：每個 worker 的 JIT 是各自的，剛開的時候一格要算好幾百毫秒；熱身好之前照原本單執行緒算
      const onWarm = (e: MessageEvent<BandReply>): void => {
        if (e.data.warm !== true) return
        wk.removeEventListener('message', onWarm)
        this.warmed++
      }
      wk.addEventListener('message', onWarm)
      const msg: WarmJob = { warm: true }
      wk.postMessage(msg)
      this.workers.push(wk)
    }
  }

  /**
   * 開 n 個 worker（不給就是核心數留一個給主執行緒，最多 8 個）；不支援、不到兩個就不開
   * （回傳 null，照原本單執行緒算）
   */
  static create(n?: number): ShadePool | null {
    if (typeof Worker === 'undefined') return null
    if (n === undefined) n = Math.min(8, (navigator.hardwareConcurrency || 1) - 1)
    if (n < 2) return null
    try {
      return new ShadePool(n)
    } catch {
      return null
    }
  }

  get size(): number {
    return this.workers.length
  }

  /** 每個 worker 都熱身好了 */
  get ready(): boolean {
    return this.workers.length > 0 && this.warmed >= this.workers.length
  }

  /** 還在算上一格 */
  get running(): boolean {
    return this.busy
  }

  /** 算一格：全部的段都回來、拼好了才 resolve；有一段出錯就 reject */
  shade(job: ShadeJob): Promise<ShadedFrame> {
    if (this.busy) return Promise.reject(new Error('上一格還沒算完'))
    this.busy = true
    const id = ++this.seq
    const nw = this.workers.length
    if (this.cost.length !== job.H) this.cost = new Float64Array(job.H).fill(1)
    const bands = splitByCost(this.cost, nw)
    const frame = this.frame
    frame.reset(job.W, job.H)
    const st: PoolStats = { wall: 0, direct: 0, shade: 0, cut: 0, merge: 0, slowest: 0, bands: bands.length }
    const start = performance.now()
    return new Promise<ShadedFrame>((resolve, reject) => {
      let left = bands.length
      let failed = false
      const done = (err: Error | null): void => {
        for (const wk of this.workers) {
          wk.onmessage = null
          wk.onerror = null
        }
        this.busy = false
        st.wall = performance.now() - start
        this.stats = st
        if (err) reject(err)
        else resolve(frame)
      }
      for (const wk of this.workers) {
        wk.onmessage = (e: MessageEvent<BandReply>): void => {
          const r = e.data
          if (r.warm || r.id !== id || failed) return
          if (r.error !== undefined) {
            failed = true
            done(new Error(r.error))
            return
          }
          const m0 = performance.now()
          frame.put(r.band)
          st.merge += performance.now() - m0
          // 這一段每一列平均花多久（記到成本表，下一格照這個切）
          const { j0, j1 } = r.band
          const per = r.ms[1] / (j1 - j0)
          const cost = this.cost
          if (cost.length === job.H) for (let j = j0; j < j1; j++) cost[j] = cost[j] * (1 - COST_MIX) + per * COST_MIX
          st.direct += r.ms[0]
          st.shade += r.ms[1]
          st.cut += r.ms[2]
          st.slowest = Math.max(st.slowest, r.ms[0] + r.ms[1] + r.ms[2])
          if (--left === 0) done(null)
        }
        wk.onerror = (e: ErrorEvent): void => {
          if (failed) return
          failed = true
          done(new Error(e.message || 'worker 出錯'))
        }
      }
      bands.forEach(([j0, j1], b) => {
        const msg: BandJob = { ...job, id, j0, j1 }
        this.workers[b].postMessage(msg)
      })
    })
  }

  destroy(): void {
    for (const wk of this.workers) wk.terminate()
    this.workers = []
  }
}
