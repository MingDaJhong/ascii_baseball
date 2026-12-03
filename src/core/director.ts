/**
 * 導播：決定現在是哪個鏡頭、鏡頭擺在哪裡，再把這個時間點場上的東西（四個人、球、球棒）擺好。
 *
 *   S1 投手背面        從投手背後慢慢推近
 *   S2 握球特寫        換握法（之後遊戲的「選球」）：投手低頭看胸前的球、看到手背（投手視角），或球藏在後腰、從正面看（見 GripView）
 *   S3 中外野轉播視角  投手半身在左下，打者、捕手、主審在後面；投手開始投球
 *   S4 放球特寫        鏡頭從轉播視角一路飛到投手的手旁邊，慢動作看手指放球
 *   S5 跟著球飛        鏡頭跟在球後面，飛到三分之二的地方停下來
 *   S6 揮棒落空        停住的鏡頭看打者揮空、捕手接球、主審判好球
 *
 * 直式、橫式畫面用不同的取景（照畫面比例內插），見 core/camera.ts。
 */
import {
  BATTER_LOOK, buildBat, CATCHER_LOOK, onBat, P_DELIVERY, PITCHER_LOOK, POV_EYE, UMP_LOOK, batterTrack, catcherTrack, pitcherPose, umpTrack,
  type BatterPose,
} from './actors'
import { sample, type Key } from './anim'
import { BALL_R, ballPrim } from './ball'
import type { CamSpec, Camera } from './camera'
import { buildFigure, glove, handAxes, simpleHand, skeleton, type Pose } from './figure'
import { Z_BACK } from './field'
import { ASPECT, MAT } from './grid'
import { buildHand, gripByKey, type HandState } from './hand'
import {
  GRIP_DOWN, GRIP_LIFT, GRIP_SET, GRIP_TURN, ballDir, ballOrient, ballPos, flightU, heldBall, type Plan,
} from './pitch'
import { alive } from './idle'
import type { Blend } from './blend'
import { Prim } from './prims'
import type { Line, World, Dot } from './raycast'
import {
  add, basisFrom, clamp, cross, dist, dot, lerp, lerp1, madd, norm, scale, smooth, smoother, span, sub, toWorld, type Basis, type V3,
} from './vec'

export interface Shot {
  id: number
  name: string // 中文
  tag: string // 英文小字
  w0: number
  w1: number
}

/** 放球以後放球特寫再停多久（球剛好滑出畫面），接著轉去跟球 */
const REL_HOLD = 0.009
/** 從放球特寫轉到跟拍的時間 */
const TO_BALL = 0.035

export function shotList(p: Plan): Shot[] {
  const r = p.wRelease
  return [
    { id: 1, name: '投手背面', tag: 'BACK VIEW', w0: 0, w1: 3.0 },
    { id: 2, name: '握球特寫', tag: 'GRIP CAM', w0: 3.0, w1: 6.3 },
    { id: 3, name: '中外野轉播視角', tag: 'CENTER FIELD', w0: 6.3, w1: r - 0.22 },
    { id: 4, name: '放球特寫', tag: 'RELEASE', w0: r - 0.22, w1: r + REL_HOLD },
    { id: 5, name: '跟著球飛', tag: 'BALL CAM', w0: r + REL_HOLD, w1: p.wStop },
    { id: 6, name: '揮棒落空・好球', tag: 'STRIKE', w0: p.wStop, w1: p.wEnd + 1 },
  ]
}

/** 這一格的結果 */
export interface Cut {
  shot: Shot
  world: World
  banner: string | null
  bannerOn: boolean // 大字閃爍
  strikes: number // 好球數（主審判了之後是 1）
  showPitch: boolean // 顯示球速、球種
  gripLabel: string // 握法的字幕（S2）
}

/** 演員的動作（每一球換握法、球路時重算一次） */
export interface Cast {
  batter: Key<BatterPose>[]
  catcher: Key<Pose>[]
  ump: Key<Pose>[]
  mitt: V3 // 捕手左手（掌心）接球時的位置
  releaseHand: Basis // 放球那一刻手的方向（球的旋轉從這裡開始算）
}

export function makeCast(p: Plan): Cast {
  // 手套的口袋在掌心前面一點：掌心 = 球的位置往後、往下一點
  const mitt: V3 = [p.target[0], p.target[1] - 0.06, p.target[2] + 0.05]
  return {
    batter: batterTrack(p.wCross, p.batY),
    catcher: catcherTrack(p.wCatch, mitt),
    ump: umpTrack(p.wCatch),
    mitt,
    releaseHand: heldBall(p.wRelease, p.to, p.view).hand,
  }
}

/** 直式的程度：畫面（看起來的）寬高比 1.25 以上是 0（橫式），0.75 以下是 1（直式） */
export function portraitness(W: number, H: number): number {
  const a = W / (H * ASPECT)
  return smooth(span(a, 1.25, 0.75))
}

function mixCam(a: CamSpec, b: CamSpec, t: number): CamSpec {
  return {
    pos: lerp(a.pos, b.pos, t),
    look: lerp(a.look, b.look, t),
    box: [lerp1(a.box[0], b.box[0], t), lerp1(a.box[1], b.box[1], t)],
    roll: lerp1(a.roll ?? 0, b.roll ?? 0, t),
    shift: [lerp1(a.shift?.[0] ?? 0, b.shift?.[0] ?? 0, t), lerp1(a.shift?.[1] ?? 0, b.shift?.[1] ?? 0, t)],
  }
}

/** 橫式、直式兩種取景照直式的程度 pf 內插 */
const pick = (land: CamSpec, port: CamSpec, pf: number): CamSpec => mixCam(land, port, pf)

// ── 各鏡頭的取景 ──────────────────────────────────────────────────
/** 投手背面的鏡頭跟著投手的身高往上（投手是 191 公分；鏡頭原本是照 183 公分、膝蓋半蹲的投手架的） */
const BACK_UP = 0.1

function camBack(w: number, pf: number): CamSpec {
  const e = smoother(span(w, 0, 3.0))
  const up = (s: CamSpec): CamSpec => ({ ...s, pos: [s.pos[0], s.pos[1] + BACK_UP, s.pos[2]], look: [s.look[0], s.look[1] + BACK_UP, s.look[2]] })
  const land = mixCam(
    up({ pos: [1.15, 1.95, -6.2], look: [0.25, 1.3, 0.8], box: [1.35, 1.05] }),
    up({ pos: [0.8, 1.62, -3.0], look: [0.25, 1.28, 0.6], box: [0.82, 0.62] }),
    e,
  )
  const port = mixCam(
    up({ pos: [1.0, 2.0, -6.4], look: [0.15, 1.35, 0.8], box: [0.85, 1.6] }),
    up({ pos: [0.7, 1.65, -3.2], look: [0.15, 1.3, 0.6], box: [0.55, 1.0] }),
    e,
  )
  return pick(land, port, pf)
}

/**
 * 鏡頭對著手上固定的一點（手的座標）：四縫線的球心。對著手、不是對著球：變速球的球塞得比較深、偏小指那側，
 * 跟著球的話整隻手會往左推，大拇指和食指圍的圈被切掉一半（其他球種的球都在這裡，畫面不變）。
 * 景深也從這一點算：手套放在這一點後面，從球算的話變速球的焦點遠 1.3 公分，食指旁邊露出來的手套沒有變暗
 */
const POV_AT: V3 = gripByKey('four').ball
/** 看的那一點（手的座標，從 POV_AT）：往指尖那邊 1.5 公分，球和壓在上面的兩根手指在畫面中間，下面少一點袖子 */
const POV_LOOK: V3 = [0, 0.015, 0]

/**
 * 握球特寫（投手視角）：投手把球拿在胸前、手背朝自己、低頭看，鏡頭就在投手眼睛看下去的那條線上（手的 POV_EYE 方向）。
 * 從手背、大拇指那側看過去：食指、中指壓在球上，球從食指和大拇指之間露出來，看得到手指旁邊的縫線。
 * 手在畫面上是正的（手指朝上），鏡頭不轉；球和手後面整片是張開的手套，景深外又變暗，背景很乾淨。
 * 球在左邊、手背在右邊；慢慢推近一點（框從 1.1 倍縮到 1 倍）。
 */
function camGripPov(w: number, at: V3, hand: Basis, pf: number): CamSpec {
  const e = smoother(span(w, 3.0, 6.3))
  const pos = madd(at, toWorld(hand, POV_EYE), 0.28)
  const look = add(at, toWorld(hand, POV_LOOK))
  const k = lerp1(1.1, 1, e)
  return pick({ pos, look, box: [0.084 * k, 0.06 * k] }, { pos, look, box: [0.06 * k, 0.084 * k] }, pf)
}

/**
 * 握球特寫（正面，第一版）：鏡頭在掌心那一側（從捕手那邊看過去的正面）看著球，慢慢繞一點。
 * 手藏在後腰、手指是橫的，鏡頭跟著轉到手指朝上（背景的褲子、光的方向也跟著轉了 90 度）。
 */
function camGripFront(w: number, ball: V3, hand: Basis, pf: number): CamSpec {
  const e = smoother(span(w, 3.0, 6.3))
  const off: V3 = [lerp1(0.1, 0.02, e), lerp1(0.06, 0.0, e), 0.27]
  const pos = add(ball, toWorld(hand, off))
  const look = add(ball, toWorld(hand, [0.004, 0.006, 0]))
  const roll = rollUp(pos, look, hand.y)
  return pick({ pos, look, box: [0.12, 0.085], roll }, { pos, look, box: [0.085, 0.12], roll }, pf)
}

/** 鏡頭要轉多少（CamSpec.roll），畫面的上方才會是 up 的方向（照 Camera.set() 的算法） */
function rollUp(pos: V3, look: V3, up: V3): number {
  const f = norm(sub(look, pos))
  const r = norm(cross([0, 1, 0], f))
  const u = cross(f, r)
  const want = sub(up, scale(f, dot(up, f)))
  return Math.atan2(dot(cross(f, u), want), dot(u, want))
}

/**
 * 中外野轉播視角：MLB 的中外野鏡頭在很遠的地方用長鏡頭拍，投手和打者看起來差不多大；
 * 但 ASCII 只有幾十列，那樣投手只剩左下角一小塊。這裡把鏡頭拉近到二壘後方（離投手板約 20 m、高 3.4 m），
 * 投手比打者大將近一倍：投手的上半身在左下、打者・捕手・裁判在右邊，畫面上緣到打者舉起的球棒、下緣切在投手的腰。
 * 直式螢幕：鏡頭高一點、靠中間一點，投手在下面、打者群在上面。
 */
function camCenterField(pf: number): CamSpec {
  return pick(
    { pos: [2.0, 3.4, -20], look: [-0.52, 0.7, 18.0], box: [2.26, 1.98] },
    { pos: [1.0, 5.0, -20], look: [-0.13, 0.0, 18.0], box: [1.75, 2.7] },
    pf,
  )
}

/** 兩個鏡頭之間飛過去：距離、視角用對數內插（主體在畫面上的大小等比例地變），方向用球面內插 */
function flyCam(a: CamSpec, b: CamSpec, target: V3, e: number): CamSpec {
  const da = dist(a.pos, target)
  const db = dist(b.pos, target)
  const dirA = norm(sub(a.pos, target))
  const dirB = norm(sub(b.pos, target))
  const d = Math.exp(lerp1(Math.log(da), Math.log(db), e))
  const dir = norm(lerp(dirA, dirB, e))
  const pos = madd(target, dir, d)
  const angA = Math.atan(a.box[1] / dist(a.look, a.pos))
  const angB = Math.atan(b.box[1] / dist(b.look, b.pos))
  const ang = Math.exp(lerp1(Math.log(angA), Math.log(angB), e))
  const ratio = lerp1(a.box[0] / a.box[1], b.box[0] / b.box[1], e)
  // 視線：target 在畫面上的位置（以取景框為單位）從 A 的構圖平順地移到 B 的構圖，
  // 不管鏡頭怎麼繞、拉多近，target 都不會跑出畫面
  const s = smoother(e)
  // target 已經跑出 A 的畫面時，當作剛好在畫面邊緣（鏡頭一開始就甩過去追）
  const [ax0, ay0] = framePos(a, target)
  const ax = clamp(ax0, -0.95, 0.95)
  const ay = clamp(ay0, -0.95, 0.95)
  const [bx, by] = framePos(b, target)
  const tanH = Math.tan(ang)
  const tx = lerp1(ax, bx, s) * tanH * ratio
  const ty = lerp1(ay, by, s) * tanH
  const toT = scale(dir, -1)
  const fb = basisFrom([0, 1, 0], toT)
  const f = norm(sub(sub(toT, scale(fb.x, tx)), scale(fb.y, ty)))
  const look = madd(pos, f, d)
  return { pos, look, box: [d * tanH * ratio, d * tanH], roll: lerp1(a.roll ?? 0, b.roll ?? 0, e) }
}

/** 點 p 在鏡頭 c 的畫面上的位置，以取景框的半寬、半高為 1 */
function framePos(c: CamSpec, p: V3): [number, number] {
  const fb = basisFrom([0, 1, 0], sub(c.look, c.pos))
  const v = sub(p, c.pos)
  const zc = Math.max(1e-4, dot(v, fb.z))
  const dl = dist(c.look, c.pos)
  return [(dot(v, fb.x) / zc) * (dl / c.box[0]), (dot(v, fb.y) / zc) * (dl / c.box[1])]
}

/** 放球特寫：鏡頭在投手右手的外側（三壘那側）、稍微後面，看手指推球 */
function camRelease(hand: V3, pf: number): CamSpec {
  const pos = add(hand, [0.52, 0.07, -0.16])
  // 手在畫面左邊三分之一，球飛出去的方向（往本壘）留空間
  const look = add(hand, [-0.02, 0.01, 0.045])
  return pick({ pos, look, box: [0.135, 0.09] }, { pos, look: add(hand, [-0.02, 0.03, 0.02]), box: [0.095, 0.145] }, pf)
}

const TRAIL_BACK = 0.42 // 跟拍時鏡頭在球後面多遠
const STOP_U = 2 / 3 // 鏡頭停在飛行的三分之二
const STOP_SOFT = 0.07 // 快到的時候慢慢停（這一段距離裡減速）
const PLATE_LOOK: V3 = [0.38, 0.98, 18.2] // 停下來以後看的地方（打者、捕手、主審）
const PLATE_LOOK_P: V3 = [0.54, 1.12, 18.2] // 直式：畫面窄，往打者那邊靠、看高一點（少一點地面）

/** 鏡頭的飛行進度：跟著球，接近三分之二時平順地減速停下 */
function camU(u: number): number {
  const u0 = STOP_U - STOP_SOFT
  if (u < u0) return u
  return STOP_U - STOP_SOFT * Math.exp(-(u - u0) / STOP_SOFT)
}

function camBall(p: Plan, w: number, pf: number): CamSpec {
  const u = Math.max(0, flightU(p, w))
  const uc = camU(u)
  const b = ballPos(p, uc)
  const d = ballDir(p, uc)
  const pos = add(madd(b, d, -TRAIL_BACK), [0.07, 0.07, 0])
  const ahead = add(madd(ballPos(p, Math.min(1, u)), d, 2.6), [0, -0.12, 0])
  const k = smoother(span(u, 0.5, 0.82))
  const look = lerp(ahead, PLATE_LOOK, k)
  const lookP = lerp(ahead, PLATE_LOOK_P, k)
  const dl = dist(look, pos)
  const tanA = Math.tan((16 * Math.PI) / 180)
  const trailBox: [number, number] = [dl * tanA * 1.7, dl * tanA]
  const trailBoxP: [number, number] = [dl * tanA * 0.85, dl * tanA * 1.5]
  const land: CamSpec = { pos, look, box: [lerp1(trailBox[0], 1.45, k), lerp1(trailBox[1], 1.08, k)] }
  const port: CamSpec = { pos, look: lookP, box: [lerp1(trailBoxP[0], 1.02, k), lerp1(trailBoxP[1], 1.75, k)] }
  return pick(land, port, pf)
}

/** 現在的鏡頭、場上的東西。cam 會被設定好（要知道手在畫面上多大，才決定要不要畫手指） */
export function direct(p: Plan, cast: Cast, w: number, cam: Camera, W: number, H: number, time: number): Cut {
  const shots = shotList(p)
  const shot = shots.find((s) => w < s.w1) ?? shots[shots.length - 1]
  const pf = portraitness(W, H)
  const pose = pitcherPose(w, p.view)
  const handB = handAxes(pose.handUpR, pose.handFwdR, 1)

  // 握法：S2 換握法，之後一直是新的握法
  const hs: HandState = {
    from: p.from,
    to: p.to,
    mix: smooth(span(w, GRIP_TURN, GRIP_SET)),
    lift: w < GRIP_SET ? smooth(span(w, GRIP_LIFT, GRIP_TURN)) : 1 - smooth(span(w, GRIP_SET, GRIP_DOWN)),
    release: null,
    flick: 0,
  }
  const ballLocal = lerp(p.from.ball, p.to.ball, hs.mix)
  const heldPos = add(pose.handR, toWorld(handB, ballLocal))

  // 鏡頭
  let spec: CamSpec
  let focus = 0
  const r = p.wRelease
  const releaseHand = add(pitcherPose(r, p.view).handR, [0, 0, 0])
  if (shot.id === 1) spec = camBack(w, pf)
  else if (shot.id === 2) {
    // 鏡頭對著的那一點（投手視角是手上固定的一點，正面是球），景深到它後面 5 公分
    const at = p.view === 'pov' ? add(pose.handR, toWorld(handB, POV_AT)) : heldPos
    spec = p.view === 'pov' ? camGripPov(w, at, handB, pf) : camGripFront(w, heldPos, handB, pf)
    focus = dist(spec.pos, at) + 0.05
  } else if (shot.id === 3) spec = camCenterField(pf)
  else if (shot.id === 4) {
    const e = smoother(span(w, shot.w0, r - 0.03))
    const target = w < r ? add(pose.handR, toWorld(handB, [0, 0.045, 0.03])) : add(releaseHand, toWorld(cast.releaseHand, [0, 0.045, 0.03]))
    spec = flyCam(camCenterField(pf), camRelease(target, pf), target, e)
    if (e > 0.85) focus = 0.9
  } else {
    // S5、S6：跟著球，停在三分之二
    const ball = camBall(p, w, pf)
    const e = smooth(span(w, shots[4].w0, shots[4].w0 + TO_BALL))
    if (e < 1) {
      // 從放球特寫甩過去追球：飛行鏡頭以球為目標，球在畫面上平順地移到中間
      const rh = add(releaseHand, toWorld(cast.releaseHand, [0, 0.045, 0.03]))
      spec = flyCam(camRelease(rh, pf), ball, ballPos(p, Math.max(0, flightU(p, w))), e)
    } else spec = ball
    // 球進手套那一下，鏡頭輕輕晃一下
    const k = span(w, p.wCatch, p.wCatch + 0.18)
    if (k > 0 && k < 1) {
      const a = 0.012 * (1 - k) * Math.sin(k * 40)
      spec = { ...spec, pos: add(spec.pos, [a, a * 0.6, 0]) }
    }
    // 景深：對焦在場上（球、打者、捕手、主審都清楚），本壘後方的護牆和觀眾席在景深外（變暗、不描邊）。
    // 真的鏡頭對焦在幾公尺外的打者時，二十公尺外的觀眾席是糊的；夜間比賽的觀眾席也比燈照著的球場暗。
    // 鏡頭低，打者的頭剛好疊在觀眾席、跑馬燈前面，不這樣的話頭跟背景亮度差不多，輪廓會糊在一起
    focus = Z_BACK - spec.pos[2] - 1
  }
  cam.set(W, H, spec)

  // ── 場上的東西 ──
  const prims: Prim[] = []
  const blends: Blend[] = []
  const groups: Prim[][] = []
  const dots: Dot[] = []
  const lines: Line[] = []
  const add2 = (fn: () => void): void => {
    const start = prims.length
    fn()
    groups.push(prims.slice(start))
  }

  // 投手：手在畫面上夠大才畫五根手指
  const handPx = cam.pixelRadius(pose.handR[0], pose.handR[1], pose.handR[2], 0.09)
  const detail = handPx > 3.5
  const u = flightU(p, w)
  const released = w >= r
  add2(() => {
    buildFigure(pose, PITCHER_LOOK, { group: 16, noHandR: true, blends }, prims)
    if (detail) {
      const st: HandState = released
        ? { ...hs, mix: 1, lift: 0, release: [0, 0, 0], flick: span(w, r, r + 0.06) }
        : w > P_DELIVERY ? { ...hs, mix: 1, lift: 0 } : hs
      buildHand(pose.handR, handB, st, 16 + 7, prims, !released, blends)
    } else {
      const hand = simpleHand(pose.handR, skeleton(pose, PITCHER_LOOK.build).handR, 16 + 2)
      hand.obj = 16
      prims.push(hand)
      if (!released) prims.push(ballPrim(heldBall(w, w > P_DELIVERY ? p.to : (hs.mix > 0.5 ? p.to : p.from), p.view).pos, handB, 16 + 8))
    }
  })

  // 球：飛行中、在手套裡
  let ballC: V3 | null = null
  if (released) {
    if (u < 1) {
      ballC = ballPos(p, u)
      const orient = ballOrient(p, w, cast.releaseHand)
      add2(() => prims.push(ballPrim(ballC!, orient, 16 * 5 + 8)))
      // 快速移動時的殘影（慢動作時很短，快的時候長一點）
      const speedK = clamp((w - p.w23) / 0.15, 0, 1)
      for (let s = 1; s <= 4; s++) {
        const uu = u - s * (0.004 + 0.02 * speedK)
        if (uu <= 0) break
        const q = ballPos(p, uu)
        dots.push({ x: q[0], y: q[1], z: q[2], r: BALL_R, mat: MAT.TRAIL, v: 0.55 - s * 0.1, glyph: s < 3 ? '-' : '.', force: speedK > 0.05 })
      }
    }
  }

  // 打者、球棒
  // 打者：等球的時候會晃（重心、球棒輕輕繞圈），引棒前收起來；揮完棒慢慢恢復
  const bAlive = 1 - smooth(span(w, p.wCross - 0.75, p.wCross - 0.45)) + smooth(span(w, p.wCross + 1.2, p.wCross + 2.0))
  const bp0 = alive(sample(cast.batter, w), w, 2, bAlive, ['bat'])
  const waggle = bAlive * 0.07
  const bp = { ...bp0, batUp: norm(add(bp0.batUp, [waggle * Math.sin(w * 2.3), 0, waggle * Math.cos(w * 2.3)])) }
  add2(() => {
    buildFigure(onBat(bp), BATTER_LOOK, { group: 32, blends, fists: true }, prims)
    const { knob, end } = buildBat(bp, 32 + 7, prims)
    lines.push({ a: knob, b: end, r: 0.03, mat: MAT.BAT, v: 0.8 })
  })

  // 捕手
  // 捕手：蹲著也會微微動；球進來前穩住手套
  const cAlive = 0.6 * (1 - smooth(span(w, p.wCatch - 0.6, p.wCatch - 0.3)) + smooth(span(w, p.wCatch + 0.6, p.wCatch + 1.4)))
  const cp = alive(sample(cast.catcher, w), w, 3, cAlive)
  let mittBall: V3 | null = null
  add2(() => {
    const sk = buildFigure(cp, CATCHER_LOOK, { group: 48, noHandL: true, blends }, prims)
    const g = glove(cp.handL, sk.handL, 48 + 6, 1.18)
    prims.push(g)
    mittBall = madd(madd(cp.handL, sk.handL.y, 0.06), sk.handL.z, 0.05)
  })
  if (released && u >= 1 && mittBall) {
    ballC = mittBall
    add2(() => prims.push(ballPrim(mittBall!, cast.releaseHand, 16 * 5 + 8)))
  }
  if (ballC) dots.push({ x: ballC[0], y: ballC[1], z: ballC[2], r: BALL_R, mat: MAT.BALL, v: 1.15 })

  // 主審
  // 主審：判決的動作做完再恢復
  const uAlive = 0.8 * (1 - smooth(span(w, p.wCatch - 0.3, p.wCatch)) + smooth(span(w, p.wCatch + 2.2, p.wCatch + 3.0)))
  add2(() => buildFigure(alive(sample(cast.ump, w), w, 4, uAlive), UMP_LOOK, { group: 64, blends }, prims))

  const callAt = p.wCatch + 0.78
  const banner = w >= callAt ? 'STRIKE!' : null
  const since = w - callAt
  return {
    shot,
    world: { prims, blends, shadowGroups: groups, time, focus, dots, lines },
    banner,
    bannerOn: banner !== null && (since > 0.9 || Math.floor(since * 6) % 2 === 0),
    strikes: w >= callAt ? 1 : 0,
    showPitch: w >= p.wCatch,
    gripLabel: shot.id === 2 ? (hs.mix < 0.5 ? p.from.name : p.to.name) : '',
  }
}
