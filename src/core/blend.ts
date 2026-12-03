/**
 * 把一個人身上的形狀平滑地接成一個身體。
 *
 * 一般的形狀各畫各的（解析解，最近的那個贏），兩個形狀交界的地方會有一圈摺痕、輪廓凸一塊；
 * 每個橢球又各自上面亮下面暗，看起來就是一節一節的。人身上的軀幹、脖子、手臂、腿改用「距離場」：
 * 每個形狀算到它表面的距離，再用平滑的最小值（smooth min）合起來，交界的地方會補成圓滑的曲面，
 * 法向量（亮暗）也跟著連續，不會一圈一圈的。
 *
 * 哪些形狀要接起來寫成「鏈」：同一條鏈裡依序合起來，每個形狀有自己的融合半徑 k（越大接得越圓）；
 * 不同條鏈之間只取最小值、不融合。所以兩隻大腿不會黏在一起、手臂不會跟胸口黏成蹼，
 * 但骨盆同時在軀幹鏈和左右腿鏈裡，大腿根就會跟骨盆、臀部接得很順。
 *
 * 一條視線怎麼找表面（sphere tracing）：從「每個形狀往外胖一點」的範圍開始走，每一步往前走「目前離表面多遠」，
 * 走到夠近為止。只拿這條視線會經過的形狀來算，比全部算快很多；
 * 經過的形狀裡沒有兩個會互相融合的（例如只經過大腿中段），就直接用解析解，跟一般形狀一樣快。
 */
import { BOX, type Camera } from './camera'
import { CONE, N, type Prim } from './prims'

const FAR = 1e9
const MAX_STEPS = 40
/** 每一步只走距離的 0.9 倍：橢球的距離是近似值，走滿可能會穿過去 */
const STEP = 0.9
/**
 * 側面擦過去的視線一步一步越走越小、很慢：發現距離縮得慢，之後每一步多走一點（× 1.5，over-relaxation），可以少一半的步數。
 * 走過頭（這一步的範圍跟上一步的接不起來）就退回來，之後都走保守的步。正面打到的視線不多走（多走一定過頭，反而多一步）
 */
const OMEGA = 1.5

/** 平滑的最小值（二次式）：a、b 差不到 k 的地方往下補一點，最多補 k / 4 */
export function smin(a: number, b: number, k: number): number {
  const d = a > b ? a - b : b - a
  if (d >= k) return a < b ? a : b
  const h = 1 - d / k
  return (a < b ? a : b) - h * h * k * 0.25
}

export class Blend {
  readonly prims: Prim[] = []
  /** 描邊用：這個身體算一個東西（跟背景、別人之間才描輪廓） */
  readonly obj: number
  private chainList: { m: number[]; k: number[] }[] = []
  // 攤平的鏈：第 c 條是 ci[cs[c]] … ci[cs[c + 1] - 1]，各自的融合半徑在 ck
  private ci = new Int32Array(0)
  private ck = new Float64Array(0)
  private cs = new Int32Array(1)
  /** 每條鏈裡有哪些形狀（位元，最多 31 個形狀；超過就每條都看） */
  private cmask = new Int32Array(0)
  /**
   * 每個形狀往外胖多少還會影響表面：融合半徑 k 的 0.75 倍。
   * 離得比這遠的形狀最多只把表面拉近 k × 1.6%（12 公分的 k 不到 2 公釐），看不出來
   */
  margin = new Float64Array(0)
  /**
   * 補出來的表面離原形狀最遠多少：k 的一半（四個形狀擠在一起時最多補到 0.48k）。
   * 視線沒進到任何一個形狀胖這麼多的範圍，就一定碰不到；有進到的話從這裡開始走
   */
  private fill = new Float64Array(0)
  /** 每個形狀在哪幾條鏈裡（位元）：同一條鏈的才會互相融合 */
  private chains = new Int32Array(0)

  // ── 每一格畫面（鏡頭）先算好的 ──
  /** 每個形狀（胖過）在畫面上的範圍 i0, i1, j0, j1 */
  private box = new Int32Array(0)
  /** 整個身體在畫面上的範圍 */
  readonly bb = new Int32Array(4)
  /** 鏡頭到身體的距離（由近到遠畫，遠的被擋住就不用算） */
  dist = 0
  /** 鏡頭到身體（胖過的範圍）最近的距離：前面的東西比這更近，整條視線都不用看 */
  private near = 0
  private ox = 0
  private oy = 0
  private oz = 0
  private ocx = new Float64Array(0)
  private ocy = new Float64Array(0)
  private ocz = new Float64Array(0)
  private occ = new Float64Array(0)
  /** 鏡頭離這個形狀很近（在胖過的範圍附近）：算進入點時要檢查起點是不是已經在裡面 */
  private nearCam = new Uint8Array(0)
  // 第 rowJ 列會碰到哪些形狀（一列一列畫，同一列不用每格都把全部形狀看一遍）
  private rowJ = -1
  private row = new Int32Array(0)
  private nRow = 0

  // ── 每一條視線 ──
  private cand = new Int32Array(0)
  /** ray() 裡胖 fill 碰不到的形狀，等確定有表面可能出現再看胖 margin */
  private pend = new Int32Array(0)
  private nc = 0
  private dval = new Float64Array(0)
  private gx = new Float64Array(0)
  private gy = new Float64Array(0)
  private gz = new Float64Array(0)
  // 這條視線用得到的鏈（只留候選的形狀）：第 c 條是 act[as[c]] … act[as[c + 1] - 1]
  private act = new Int32Array(0)
  private actK = new Float64Array(0)
  private as = new Int32Array(0)
  private nAct = 0
  private stamp = new Int32Array(0)
  private rayNo = 0
  /** 這條視線經過的形狀裡有沒有會互相融合的（沒有就用解析解） */
  private linked = false
  /** 上一條視線的候選形狀（位元）：一樣的話鏈不用重排 */
  private lastMask = -1
  /** 最後找到的表面是解析解（法向量也用解析的） */
  /** 上一次 trace() 是直接用解析解（經過的形狀沒有互相融合的） */
  analytic = false
  private dx = 0
  private dy = 0
  private dz = 0
  private t0 = 0
  private t1 = 0
  /** 最後一次算距離時離哪個形狀最近（顏色、紋理照它） */
  dom = -1

  constructor(obj: number) {
    this.obj = obj
  }

  add(p: Prim): Prim {
    p.blend = this
    this.prims.push(p)
    return p
  }

  /** 一條鏈：members 依序合起來，ks[i] 是第 i 個跟前面合起來時的融合半徑（ks[0] 用不到） */
  chain(members: Prim[], ks: number[]): void {
    const m = members.map((p) => {
      const i = this.prims.indexOf(p)
      if (i < 0) throw new Error('chain: 形狀要先 add()')
      return i
    })
    this.chainList.push({ m, k: ks })
  }

  /** 鏈都加完了：攤平、算每個形狀要胖多少 */
  finalize(): this {
    const n = this.prims.length
    const used = new Uint8Array(n)
    for (const c of this.chainList) for (const i of c.m) used[i] = 1
    // 沒放進任何鏈的形狀自己一條（跟別人硬接）
    for (let i = 0; i < n; i++) if (!used[i]) this.chainList.push({ m: [i], k: [0] })
    const total = this.chainList.reduce((s, c) => s + c.m.length, 0)
    this.ci = new Int32Array(total)
    this.ck = new Float64Array(total)
    this.cs = new Int32Array(this.chainList.length + 1)
    const kmax = new Float64Array(n)
    this.chains = new Int32Array(n)
    let e = 0
    this.chainList.forEach((c, ch) => {
      this.cs[ch] = e
      const top = Math.max(0, ...c.k.slice(1))
      c.m.forEach((m, i) => {
        this.ci[e] = m
        this.ck[e] = i === 0 ? 0 : c.k[i]
        kmax[m] = Math.max(kmax[m], top)
        this.chains[m] |= 1 << Math.min(ch, 30)
        e++
      })
    })
    this.cs[this.chainList.length] = e
    this.cmask = new Int32Array(this.chainList.length)
    this.chainList.forEach((c, ch) => {
      for (const m of c.m) this.cmask[ch] |= n <= 31 ? 1 << m : -1
    })
    this.margin = new Float64Array(n)
    this.fill = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      this.margin[i] = 0.75 * kmax[i] + 0.004
      this.fill[i] = 0.5 * kmax[i] + 0.004
    }
    this.box = new Int32Array(n * 4)
    this.ocx = new Float64Array(n)
    this.ocy = new Float64Array(n)
    this.ocz = new Float64Array(n)
    this.occ = new Float64Array(n)
    this.cand = new Int32Array(n)
    this.pend = new Int32Array(n)
    this.dval = new Float64Array(n).fill(FAR)
    this.gx = new Float64Array(n)
    this.gy = new Float64Array(n)
    this.gz = new Float64Array(n)
    this.act = new Int32Array(total)
    this.actK = new Float64Array(total)
    this.as = new Int32Array(this.chainList.length + 1)
    this.stamp = new Int32Array(n)
    this.row = new Int32Array(n)
    this.nearCam = new Uint8Array(n)
    return this
  }

  /** 換鏡頭時：每個形狀（胖過）的外接球在畫面上的範圍。整個看不到回傳 false */
  prepare(cam: Camera): boolean {
    const n = this.prims.length
    this.ox = cam.ox
    this.oy = cam.oy
    this.oz = cam.oz
    this.rowJ = -1
    this.lastMask = -1
    let i0 = cam.W
    let i1 = 0
    let j0 = cam.H
    let j1 = 0
    let cx = 0
    let cy = 0
    let cz = 0
    let near = Infinity
    for (let m = 0; m < n; m++) {
      const p = this.prims[m]
      const R = p.br + this.margin[m]
      const vx = cam.ox - p.bcx
      const vy = cam.oy - p.bcy
      const vz = cam.oz - p.bcz
      this.ocx[m] = vx
      this.ocy[m] = vy
      this.ocz[m] = vz
      this.occ[m] = vx * vx + vy * vy + vz * vz - R * R
      near = Math.min(near, Math.sqrt(vx * vx + vy * vy + vz * vz) - R)
      this.nearCam[m] = this.occ[m] < 0 && p.sdf(cam.ox, cam.oy, cam.oz) < this.margin[m] + 0.05 ? 1 : 0
      cx += p.bcx
      cy += p.bcy
      cz += p.bcz
      const b = 4 * m
      const box = this.box
      box[b] = box[b + 1] = 0
      if (p.kind === CONE) {
        // 圓錐膠囊 = 兩端兩顆球的凸包：兩顆球在畫面上的範圍合起來（比外接球緊很多，手腳斜的時候差很多）。
        // 要先合再切到畫面裡：一端整顆在畫面外（例如腳踝在畫面下緣外面）時，先切的話那顆球就沒了，
        // 範圍只剩膝蓋那顆，膝蓋到畫面邊緣那段腿就不會打光線，露出後面的草地。
        // 有一端在鏡頭後面就改用外接球
        const mg = this.margin[m]
        let ok = false
        if (cam.sphereBox(p.cx, p.cy, p.cz, p.r + mg, false)) {
          const a0 = BOX[0]
          const a1 = BOX[1]
          const b0 = BOX[2]
          const b1 = BOX[3]
          if (cam.sphereBox(p.bx, p.by, p.bz, p.rb + mg, false)) {
            BOX[0] = Math.max(0, Math.min(a0, BOX[0]))
            BOX[1] = Math.min(cam.W, Math.max(a1, BOX[1]))
            BOX[2] = Math.max(0, Math.min(b0, BOX[2]))
            BOX[3] = Math.min(cam.H, Math.max(b1, BOX[3]))
            if (BOX[0] >= BOX[1] || BOX[2] >= BOX[3]) continue
            ok = true
          }
        }
        if (!ok && !cam.sphereBox(p.bcx, p.bcy, p.bcz, R)) continue
      } else if (!cam.sphereBox(p.bcx, p.bcy, p.bcz, R)) continue
      box[b] = BOX[0]
      box[b + 1] = BOX[1]
      box[b + 2] = BOX[2]
      box[b + 3] = BOX[3]
      if (BOX[0] < i0) i0 = BOX[0]
      if (BOX[1] > i1) i1 = BOX[1]
      if (BOX[2] < j0) j0 = BOX[2]
      if (BOX[3] > j1) j1 = BOX[3]
    }
    this.bb[0] = i0
    this.bb[1] = i1
    this.bb[2] = j0
    this.bb[3] = j1
    this.dist = Math.hypot(cx / n - cam.ox, cy / n - cam.oy, cz / n - cam.oz)
    this.near = near
    return i0 < i1 && j0 < j1
  }

  /**
   * 第 (i, j) 格裡、方向 d 的一條視線：找出它會經過哪些形狀（胖過的範圍），和要從哪裡開始走。
   * 比 tMax 遠的不用找（前面已經有東西擋住）。沒有就回傳 false
   */
  private ray(dx: number, dy: number, dz: number, i: number, j: number, tMax: number): boolean {
    const { cand, dval, box, prims, margin, fill } = this
    const { ox, oy, oz } = this
    for (let c = 0; c < this.nc; c++) dval[cand[c]] = FAR
    if (j !== this.rowJ) {
      this.rowJ = j
      let nr = 0
      for (let m = 0, n = prims.length; m < n; m++) {
        if (box[4 * m] < box[4 * m + 1] && j >= box[4 * m + 2] && j < box[4 * m + 3]) this.row[nr++] = m
      }
      this.nRow = nr
    }
    let nc = 0
    let np = 0
    let t0 = Infinity
    let t1 = 0
    let mask = 0
    const { nearCam, pend, ocx, ocy, ocz, occ } = this
    for (let r = 0, nr = this.nRow; r < nr; r++) {
      const m = this.row[r]
      const b4 = 4 * m
      if (i < box[b4] || i >= box[b4 + 1]) continue
      // 外接球
      const b = ocx[m] * dx + ocy[m] * dy + ocz[m] * dz
      const h = b * b - occ[m]
      if (h < 0) continue
      // 形狀胖 fill 之後：表面可能從這裡開始
      const t = prims[m].enter(ox, oy, oz, dx, dy, dz, fill[m], nearCam[m] === 0)
      if (t < 0 || t >= tMax) {
        pend[np++] = m // 先記著，下面再看
        continue
      }
      if (t < t0) t0 = t
      cand[nc++] = m
      mask |= 1 << m
      const exit = -b + Math.sqrt(h)
      if (exit > t1) t1 = exit
    }
    this.nc = nc
    // 沒進到任何形狀補表面的範圍（或進到的地方已經被擋住，例如手擋在背前面）：一定碰不到
    if (t0 >= tMax) return false
    // 胖 fill 碰不到（或碰到的地方已經被擋住）的形狀，還是可能把旁邊的表面拉近一點（最多 k / 16）：
    // 胖 margin 碰得到、而且在擋住的東西前面，就要算進去
    for (let q = 0; q < np; q++) {
      const m = pend[q]
      const tm = prims[m].enter(ox, oy, oz, dx, dy, dz, margin[m], nearCam[m] === 0)
      if (tm < 0 || tm >= tMax) continue
      cand[nc++] = m
      mask |= 1 << m
      const b = ocx[m] * dx + ocy[m] * dy + ocz[m] * dz
      const exit = -b + Math.sqrt(b * b - occ[m])
      if (exit > t1) t1 = exit
    }
    this.nc = nc
    this.dx = dx
    this.dy = dy
    this.dz = dz
    this.t0 = t0
    this.t1 = t1 < tMax ? t1 : tMax
    if (t0 >= this.t1) return false // 沒進到任何形狀補表面的範圍：一定碰不到
    // 只留這條視線用得到的鏈和形狀（每一步就不用整串跑過）；候選跟上一條一樣就不用重排
    if (mask === this.lastMask && prims.length <= 31) return true
    this.lastMask = mask
    const no = ++this.rayNo
    const { stamp, act, actK, as, ci, ck, cs, cmask } = this
    for (let c = 0; c < nc; c++) stamp[cand[c]] = no
    let na = 0
    let nch = 0
    let linked = false
    for (let ch = 0, nall = cs.length - 1; ch < nall; ch++) {
      if ((cmask[ch] & mask) === 0) continue
      const start = na
      for (let e = cs[ch], end = cs[ch + 1]; e < end; e++) {
        if (stamp[ci[e]] !== no) continue
        act[na] = ci[e]
        actK[na] = ck[e]
        na++
      }
      if (na === start) continue
      if (na - start > 1) linked = true
      as[nch++] = start
    }
    as[nch] = na
    this.nAct = nch
    this.linked = linked
    return true
  }

  /**
   * 第 (i, j) 格裡、方向 d 的一條視線碰到身體的哪裡：回傳 t（碰不到 -1），dom 是那裡最近的形狀。
   * 比 tMax 遠的不用找。epsK：逼近到多近算碰到（× t，大約一格寬的十分之一）
   */
  trace(dx: number, dy: number, dz: number, i: number, j: number, tMax: number, epsK: number): number {
    // 前面的東西（例如站在前面的投手）比整個身體最近的地方還近：一定被擋住
    if (tMax <= this.near) return -1
    if (!this.ray(dx, dy, dz, i, j, tMax)) return -1
    if (this.linked) {
      this.analytic = false
      return this.march(epsK)
    }
    // 沒有會互相融合的形狀：就是一般形狀的聯集，用解析解
    this.analytic = true
    let best = this.t1
    let who = -1
    for (let c = 0; c < this.nc; c++) {
      const m = this.cand[c]
      const t = this.prims[m].hit(this.ox, this.oy, this.oz, dx, dy, dz)
      if (t > 0 && t < best) {
        best = t
        who = m
      }
    }
    if (who < 0) return -1
    this.dom = who
    return best
  }

  /**
   * trace() 打到的那一點：法向量寫到 N、算影子要跳過的形狀標上 stamp，回傳顏色和紋理要照的形狀
   */
  surface(px: number, py: number, pz: number, stamp: number): Prim {
    const p = this.prims[this.dom]
    if (this.analytic) {
      p.skip = stamp
      p.normal(px, py, pz)
      return p
    }
    this.markNear(stamp)
    this.gradient(px, py, pz)
    return p
  }

  /** 沿著 ray() 找好的那條視線往前走到表面，回傳 t（碰不到 -1） */
  private march(epsK: number): number {
    const { ox, oy, oz, dx, dy, dz } = this
    let t = this.t0
    let omega = 1
    let relax = true
    let prev = 0
    let step = 0
    for (let s = 0; s < MAX_STEPS; s++) {
      const f = this.field(ox + dx * t, oy + dy * t, oz + dz * t)
      if (omega > 1 && f + prev < step) {
        // 多走的那一步走過頭了（可能跳過了表面）：退回上一點，之後都走保守的步
        t -= step - prev * STEP
        step = prev * STEP
        omega = 1
        relax = false
        continue
      }
      // 走到底了（多走的那步也確認過中間沒有表面）
      if (t > this.t1) return -1
      if (f < 0.0008 + epsK * t) {
        // 鏡頭在身體裡面：跟一般的形狀一樣，不畫
        if (t === 0 && f < 0) return -1
        // 表面離這裡至少還有 f：那裡已經在前面的東西後面，就是被擋住。
        // 頭髮、帽子貼在頭上只差幾公釐，不這樣判斷，頭會從頭髮底下透出來
        if (t + f > this.t1) return -1
        return t
      }
      // 正面打到的視線一步就少九成，多走一定過頭；距離縮得慢（斜斜擦過去）才多走。
      // 0.6：斜面跟視線夾角大於約 60 度，多走的那步才不會被上面「走過頭」的檢查退回來
      if (relax && s > 0 && f > prev * 0.6) omega = OMEGA
      prev = f
      step = f * omega * STEP
      t += step
      if (t > this.t1 && omega === 1) return -1
    }
    return -1
  }

  /** 點 p 到平滑接起來的表面的距離（近似）；順便記下最近的形狀 dom。只算 ray() 找到的形狀 */
  field(px: number, py: number, pz: number): number {
    const { cand, nc, dval, prims, act, actK, as } = this
    let best = FAR
    let dom = -1
    for (let c = 0; c < nc; c++) {
      const m = cand[c]
      const d = prims[m].sdf(px, py, pz)
      dval[m] = d
      if (d < best) {
        best = d
        dom = m
      }
    }
    this.dom = dom
    let F = FAR
    for (let ch = 0, nch = this.nAct; ch < nch; ch++) {
      let e = as[ch]
      const end = as[ch + 1]
      let r = dval[act[e++]]
      for (; e < end; e++) {
        const d = dval[act[e]]
        const k = actK[e]
        const diff = r > d ? r - d : d - r
        if (diff < k) {
          const h = 1 - diff / k
          r = (r < d ? r : d) - h * h * k * 0.25
        } else if (d < r) r = d
      }
      if (r < F) F = r
    }
    return F
  }

  /**
   * 表面上一點的法向量，寫到 N。平滑最小值的斜率是兩邊斜率的加權平均（權重跟著融合的程度連續變化），
   * 所以把每個形狀自己的法向量照同樣的步驟合起來就是準的。要用最後一次 field() 的距離（march() 剛停的那一點）
   */
  private gradient(px: number, py: number, pz: number): void {
    const { cand, nc, dval, prims, act, actK, as, gx, gy, gz } = this
    for (let c = 0; c < nc; c++) {
      const m = cand[c]
      prims[m].normal(px, py, pz)
      gx[m] = N[0]
      gy[m] = N[1]
      gz[m] = N[2]
    }
    let F = FAR
    let fx = 0
    let fy = 1
    let fz = 0
    for (let ch = 0, nch = this.nAct; ch < nch; ch++) {
      let e = as[ch]
      const end = as[ch + 1]
      let m = act[e++]
      let r = dval[m]
      let rx = gx[m]
      let ry = gy[m]
      let rz = gz[m]
      for (; e < end; e++) {
        m = act[e]
        const d = dval[m]
        const k = actK[e]
        const diff = r > d ? r - d : d - r
        if (diff < k) {
          const h = 1 - diff / k
          const w = r < d ? h * 0.5 : 1 - h * 0.5 // d 那一邊的權重
          rx += (gx[m] - rx) * w
          ry += (gy[m] - ry) * w
          rz += (gz[m] - rz) * w
          r = (r < d ? r : d) - h * h * k * 0.25
        } else if (d < r) {
          r = d
          rx = gx[m]
          ry = gy[m]
          rz = gz[m]
        }
      }
      if (r < F) {
        F = r
        fx = rx
        fy = ry
        fz = rz
      }
    }
    const l = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1
    N[0] = fx / l
    N[1] = fy / l
    N[2] = fz / l
  }

  /**
   * 算影子時要跳過的形狀：表面就在它們的融合範圍裡（例如胸口和腰之間補出來的那塊）。
   * 不跳過的話，硬梆梆的原形狀會在平滑的表面上投下一條影子，又變回一節一節的。
   * 只跳過跟最近的形狀在同一條鏈的（手臂還是會在身體上投下影子）。
   * 用最後一次 field() 的距離，所以要在 march() 之後、normal() 之前叫
   */
  private markNear(stamp: number): void {
    const { cand, nc, dval, prims, margin, chains } = this
    const mine = chains[this.dom]
    prims[this.dom].skip = stamp
    for (let c = 0; c < nc; c++) {
      const m = cand[c]
      if (dval[m] < margin[m] && (chains[m] & mine) !== 0) prims[m].skip = stamp
    }
  }
}
