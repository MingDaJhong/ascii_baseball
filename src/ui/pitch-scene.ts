/**
 * 投球動畫的畫面：ASCII 畫面 + 轉播風格的小字（記分板、鏡頭名稱、字幕）+ 下面的控制列。
 *
 *   鍵盤  空白鍵 播放／暫停、← → 上一個／下一個鏡頭、1～5 選下一球的球種、S 慢動作、R 從頭、
 *         P 握球特寫的拍法（投手視角／正面）、E 輪廓的字（舊／ASCII／擴充，比較用）、C G V 畫面設定
 *   觸控  下面的按鈕；點時間軸跳到那個鏡頭
 *
 * 網址參數（除錯、截圖用）：?shot=3 從第 3 個鏡頭開始、?t=12.5 從第幾秒開始、?w=8.9 從比賽時間第幾秒開始、
 * ?pause 暫停、?pitch=curve 球種、?grip=front 握球特寫用正面的拍法、?edge=old 輪廓的字（old ascii ext）、
 * ?cols=100 最多幾欄（字比較大）、?debug 顯示每格花多久
 */
import { GRIP_VIEWS, type GripView } from '../core/actors'
import { Camera } from '../core/camera'
import { direct, makeCast, shotList, type Cast, type Shot } from '../core/director'
import { DEFAULT_EDGE, EDGE_GLYPHS, EDGE_NAME, EDGE_STYLES, type EdgeStyle } from '../core/edge'
import { CHARS, putBanner } from '../core/grid'
import { GRIPS, gripByKey, type Grip } from '../core/hand'
import { makePlan, rate, tAt, wAt, type Plan } from '../core/pitch'
import { render } from '../core/raycast'
import { bindButton } from '../platform/input'
import { cycleLook, display, LOOK_NAME, onDisplay, toggleCrt, toggleGlow } from '../platform/settings'
import { getWebGL } from '../platform/webgl'
import { Stage, h, setText } from './stage'

const GLYPHS = ' .-:;+=cx*oXaO#@()/\\_|^!<>v' + EDGE_GLYPHS
const SPEEDS = [1, 0.5, 0.25]
const VIEW_NAME: Record<GripView, string> = { pov: '握球 投手視角', front: '握球 正面' }

export class PitchScene {
  readonly root: HTMLElement
  private maxCols = 220
  private stage = new Stage(GLYPHS, () => ({ maxCols: this.maxCols, maxRows: 90, minCell: 5 }), { ramp: CHARS })
  private cam = new Camera()
  private plan: Plan
  private cast: Cast
  private shots: Shot[]
  private t = 0
  private last: number | null = null
  private playing = true
  private speed = 0
  private next: Grip | null = null // 玩家選的下一球
  private view: GripView = 'pov' // 握球特寫的拍法
  private edges: EdgeStyle = DEFAULT_EDGE // 輪廓的字（core/edge.ts）
  private pitchNo = 1
  private debug: boolean
  private ms = 0
  // HUD
  private score = h('div', { class: 'bug' })
  private bugCount = h('span', { class: 'count' })
  private bugPitch = h('span', { class: 'pitch' })
  private camNo = h('span', { class: 'cam-no' })
  private camName = h('span', { class: 'cam-name' })
  private camTag = h('span', { class: 'cam-tag' })
  private caption = h('div', { class: 'caption' })
  private perf = h('div', { class: 'perf' })
  private bar = h('div', { class: 'timeline' })
  private segs: HTMLElement[] = []
  private fills: HTMLElement[] = []
  private playBtn = h('button', { class: 'btn icon', 'aria-label': '播放／暫停' })
  private speedBtn = h('button', { class: 'btn' })
  private pitchBtns: HTMLButtonElement[] = []
  private viewBtn = h('button', { class: 'btn small', title: 'P：握球特寫的拍法' })
  private edgeBtn = h('button', { class: 'btn small', title: 'E：輪廓的字' })
  private lookBtn = h('button', { class: 'btn small' })
  private glowBtn = h('button', { class: 'btn small' })
  private crtBtn = h('button', { class: 'btn small' })
  private offDisplay: () => void

  constructor() {
    const q = new URLSearchParams(location.search)
    this.debug = q.has('debug')
    if (q.has('cols')) this.maxCols = Math.max(40, Number(q.get('cols')) || 220)
    const first = gripByKey(q.get('pitch') ?? 'curve')
    const v = q.get('grip') as GripView | null
    if (v && GRIP_VIEWS.includes(v)) this.view = v
    const e = q.get('edge') as EdgeStyle | null
    if (e && EDGE_STYLES.includes(e)) this.edges = e
    this.plan = makePlan(GRIPS[0], first, this.view)
    this.cast = makeCast(this.plan)
    this.shots = shotList(this.plan)
    if (q.has('t')) this.t = Number(q.get('t')) || 0
    if (q.has('shot')) {
      const s = this.shots[Math.max(0, Math.min(5, Number(q.get('shot')) - 1))]
      this.t = tAt(this.plan, s.w0) + 0.001
    }
    if (q.has('w')) this.t = tAt(this.plan, Number(q.get('w')) || 0)
    if (q.has('pause')) this.playing = false

    const prev = h('button', { class: 'btn icon', 'aria-label': '上一個鏡頭' }, '⏮')
    const nextBtn = h('button', { class: 'btn icon', 'aria-label': '下一個鏡頭' }, '⏭')
    const pitches = h('div', { class: 'pitches' }, h('span', { class: 'label' }, '下一球'))
    GRIPS.forEach((g, k) => {
      const b = h('button', { class: 'btn chip', title: `${k + 1}：${g.name}` }, g.name.replace('速球', ''))
      bindButton(b, () => this.choose(g))
      this.pitchBtns.push(b)
      pitches.append(b)
    })
    const controls = h('div', { class: 'controls' },
      this.bar,
      h('div', { class: 'row' },
        h('div', { class: 'group' }, prev, this.playBtn, nextBtn, this.speedBtn),
        pitches,
        h('div', { class: 'group display' }, this.viewBtn, this.edgeBtn, this.lookBtn, this.glowBtn, this.crtBtn)))
    const hud = h('div', { class: 'hud' },
      h('div', { class: 'top' },
        h('div', { class: 'bug-wrap' }, this.score),
        h('div', { class: 'cam' }, this.camNo, h('span', { class: 'cam-text' }, this.camName, this.camTag))),
      this.caption, this.perf)
    this.score.append(h('span', { class: 'teams' }, 'AWY 0 ', h('b', {}, '▲1'), ' HOM 0'), this.bugCount, this.bugPitch)
    this.root = h('div', { class: 'scene' }, h('div', { class: 'view' }, this.stage.el, hud), controls)

    this.buildTimeline()
    bindButton(prev, () => this.jump(-1))
    bindButton(nextBtn, () => this.jump(1))
    bindButton(this.playBtn, () => this.toggle())
    bindButton(this.speedBtn, () => this.cycleSpeed())
    bindButton(this.viewBtn, () => this.cycleView())
    bindButton(this.edgeBtn, () => this.cycleEdges())
    bindButton(this.lookBtn, () => cycleLook())
    bindButton(this.glowBtn, () => toggleGlow())
    bindButton(this.crtBtn, () => toggleCrt())
    if (!getWebGL()) this.crtBtn.remove()
    this.offDisplay = onDisplay(() => this.syncButtons())
    this.syncButtons()
  }

  private buildTimeline(): void {
    this.bar.replaceChildren()
    this.segs = []
    this.fills = []
    for (const s of this.shots) {
      const t0 = tAt(this.plan, s.w0)
      const t1 = tAt(this.plan, Math.min(s.w1, this.plan.wEnd))
      const fill = h('i')
      const seg = h('button', { class: 'seg', title: `${s.id}. ${s.name}` }, fill, h('span', {}, String(s.id)))
      seg.style.flexGrow = String(Math.max(0.3, t1 - t0))
      bindButton(seg, () => {
        this.t = t0 + 0.001
        this.last = null
      })
      this.segs.push(seg)
      this.fills.push(fill)
      this.bar.append(seg)
    }
  }

  private syncButtons(): void {
    setText(this.playBtn, this.playing ? '❚❚' : '▶')
    setText(this.speedBtn, `${SPEEDS[this.speed]}×`)
    setText(this.viewBtn, VIEW_NAME[this.view])
    setText(this.edgeBtn, `輪廓 ${EDGE_NAME[this.edges]}`)
    setText(this.lookBtn, LOOK_NAME[display.look])
    setText(this.glowBtn, display.glow ? '光暈 開' : '光暈 關')
    setText(this.crtBtn, display.crt ? 'CRT 開' : 'CRT 關')
    const want = this.next ?? null
    this.pitchBtns.forEach((b, k) => {
      b.classList.toggle('on', GRIPS[k] === this.plan.to)
      b.classList.toggle('queued', want !== null && GRIPS[k] === want && want !== this.plan.to)
    })
  }

  /** 換一球：從現在的握法換成 to，從握球特寫（S2）開始看 */
  private choose(to: Grip): void {
    this.newPitch(to)
    this.t = tAt(this.plan, this.shots[1].w0) + 0.001
    this.playing = true
    this.syncButtons()
  }

  private newPitch(to: Grip): void {
    this.plan = makePlan(this.plan.to, to, this.view)
    this.cast = makeCast(this.plan)
    this.shots = shotList(this.plan)
    this.buildTimeline()
    this.next = null
    this.pitchNo++
  }

  /** 換握球特寫的拍法：同一球、同一個時間點，馬上看得到另一種拍法（比較用） */
  private cycleView(): void {
    this.view = GRIP_VIEWS[(GRIP_VIEWS.indexOf(this.view) + 1) % GRIP_VIEWS.length]
    this.plan = makePlan(this.plan.from, this.plan.to, this.view)
    this.cast = makeCast(this.plan)
    this.syncButtons()
  }

  /** 換輪廓的字（舊的做法、ASCII、多一個 ¯ 的擴充字元）：同一格馬上看得到差別 */
  private cycleEdges(): void {
    this.edges = EDGE_STYLES[(EDGE_STYLES.indexOf(this.edges) + 1) % EDGE_STYLES.length]
    this.syncButtons()
  }

  private toggle(): void {
    this.playing = !this.playing
    this.last = null
    this.syncButtons()
  }

  private cycleSpeed(): void {
    this.speed = (this.speed + 1) % SPEEDS.length
    this.syncButtons()
  }

  /** 跳到上一個／下一個鏡頭的開頭 */
  private jump(dir: number): void {
    const w = wAt(this.plan, this.t)
    let k = this.shots.findIndex((s) => w < s.w1)
    if (k < 0) k = this.shots.length - 1
    // 往前：在鏡頭開頭附近就跳到上一個，不然回到這個的開頭
    const t0 = tAt(this.plan, this.shots[k].w0)
    if (dir < 0 && this.t - t0 < 0.6) k = Math.max(0, k - 1)
    else if (dir > 0) k = Math.min(this.shots.length - 1, k + 1)
    this.t = tAt(this.plan, this.shots[k].w0) + 0.001
  }

  key(name: string): boolean {
    if (name === 'space') this.toggle()
    else if (name === 'left') this.jump(-1)
    else if (name === 'right') this.jump(1)
    else if (name === 's') this.cycleSpeed()
    else if (name === 'r') this.t = 0
    else if (name >= '1' && name <= String(GRIPS.length)) this.choose(GRIPS[Number(name) - 1])
    else if (name === 'p') this.cycleView()
    else if (name === 'e') this.cycleEdges()
    else if (name === 'c') cycleLook()
    else if (name === 'g') toggleGlow()
    else if (name === 'v' && getWebGL()) toggleCrt()
    else return false
    return true
  }

  frame(now: number): void {
    if (this.playing && this.last !== null) {
      this.t += Math.min(0.1, now - this.last) * SPEEDS[this.speed]
      if (this.t >= this.plan.duration) {
        // 下一球：玩家選過就用選的，不然照順序輪流
        const k = GRIPS.indexOf(this.plan.to)
        this.newPitch(this.next ?? GRIPS[(k + 1) % GRIPS.length])
        this.t = 0
        this.syncButtons()
      }
    }
    this.last = now
    this.stage.update()
    const { cols, rows } = this.stage.screen
    if (cols === 0 || rows === 0) return
    const w = wAt(this.plan, this.t)
    const t0 = performance.now()
    const cut = direct(this.plan, this.cast, w, this.cam, cols, rows, now)
    const grid = render(this.cam, cut.world, display.look !== 'mono', this.edges)
    if (cut.banner && cut.bannerOn) putBanner(grid, cut.banner, Math.max(1, Math.round(rows * 0.12)))
    this.ms = this.ms * 0.9 + (performance.now() - t0) * 0.1
    this.stage.draw(grid)

    // HUD
    const s = cut.shot
    setText(this.camNo, `CAM ${s.id}/6`)
    setText(this.camName, s.name)
    setText(this.camTag, s.tag)
    setText(this.bugCount, ` B0 S${cut.strikes} O0`)
    setText(this.bugPitch, cut.showPitch ? `${this.plan.to.mph} MPH ${this.plan.to.en}` : '')
    const cap = cut.gripLabel
      ? `握法：${cut.gripLabel}`
      : s.id === 4 ? `${rate(this.plan, w) < 0.02 ? '超慢動作' : '慢動作'}・${this.plan.to.name}`
      : s.id === 5 ? '球的旋轉（慢動作）'
      : ''
    setText(this.caption, cap)
    setText(this.perf, this.debug ? `${cols}×${rows}  ${this.ms.toFixed(1)} ms  t=${this.t.toFixed(2)} w=${w.toFixed(3)}` : null)
    for (let k = 0; k < this.shots.length; k++) {
      const sh = this.shots[k]
      const a = tAt(this.plan, sh.w0)
      const b = tAt(this.plan, Math.min(sh.w1, this.plan.wEnd))
      const f = Math.max(0, Math.min(1, (this.t - a) / (b - a)))
      this.fills[k].style.transform = `scaleX(${f})`
      this.segs[k].classList.toggle('now', sh === s)
    }
  }

  destroy(): void {
    this.stage.destroy()
    this.offDisplay()
  }
}
