/**
 * 場上的四個人：投手（右投）、打者（右打）、捕手、主審。每個人的動作是一串關鍵影格（core/anim.ts），
 * 時間用「比賽時間」w（秒，慢動作不影響），事件的時間點在 core/pitch.ts 的 Plan。
 *
 * 座標見 core/vec.ts：投手板前緣 z = 0、本壘板尖端 z = 18.44，x 往三壘那側（從中外野看是右邊）。
 */
import { keys, sample, type Key } from './anim'
import { groundY, Z_PLATE_FRONT } from './field'
import { CUT_LOOSE, PALM_TO_WRIST, skeleton, type Build, type Outfit, type Pose } from './figure'
import { MAT } from './grid'
import { Prim } from './prims'
import { alive } from './idle'
import { add, clamp, cross, dist, dot, madd, norm, rotate, rotateBasis, scale, smooth, span, sub, toLocal, toWorld, yawBasis, type V3 } from './vec'

const PI = Math.PI
const ANKLE = 0.08 // 腳踝離地多高
/** 站在 (x, z) 的腳踝位置（投手丘上會高一點） */
const foot = (x: number, z: number, lift = 0): V3 => [x, groundY(x, z) + ANKLE + lift, z]

// ── 外觀 ──────────────────────────────────────────────────────────
/**
 * 投手的身材：赤腳 191 公分、約 97 公斤（大聯盟投手平均約 6 呎 3 吋、215 磅），穿釘鞋再高 2.5 公分。
 * 各段照人體測量的比例（身高 H 的幾倍）：大腿 0.245、小腿 0.246、上臂 0.186、前臂 0.146、
 * 肩峰離地 0.818、下巴 0.870（頭從下巴到頭頂約 24 公分）。粗細（圍度）見 core/figure.ts 的 buildFigure
 */
const PITCHER_BUILD: Build = {
  thigh: 0.47, shin: 0.475, upperArm: 0.355, foreArm: 0.28, hipW: 0.097, shoulderW: 0.2, spine: 0.505, neck: 0.17, headH: 0.118,
  girth: 1, torso: 1,
}
/** 照身高把投手的各段長度等比例縮放（人體各段的長度跟身高大致成比例）；寬度、粗細另外給 */
function sized(h: number, more: Pick<Build, 'hipW' | 'shoulderW' | 'girth' | 'torso'>): Build {
  const k = h / 1.91
  const P = PITCHER_BUILD
  return {
    thigh: P.thigh * k, shin: P.shin * k, upperArm: P.upperArm * k, foreArm: P.foreArm * k,
    spine: P.spine * k, neck: P.neck * k, headH: P.headH * k, ...more,
  }
}
/** 打者：大聯盟野手平均約 185 公分、95 公斤，比投手矮一點、壯一點（大腿、屁股、前臂粗） */
const BATTER_BUILD = sized(1.85, { hipW: 0.1, shoulderW: 0.2, girth: 1.05, torso: 1.04 })
/** 捕手：平均約 183 公分、97 公斤，矮壯，大腿特別粗（一場比賽要蹲上百次） */
const CATCHER_BUILD = sized(1.83, { hipW: 0.102, shoulderW: 0.2, girth: 1.09, torso: 1.07 })
/** 主審：約 185 公分、100 多公斤，上衣裡面還穿著護胸，胸口、肚子看起來特別厚 */
const UMP_BUILD = sized(1.85, { hipW: 0.1, shoulderW: 0.205, girth: 1.06, torso: 1.15 })

export const PITCHER_LOOK: Outfit = {
  jersey: MAT.JERSEY, pants: MAT.JERSEY, sleeve: MAT.NAVY, socks: MAT.NAVY,
  hat: 'cap', hatMat: MAT.NAVY, number: '18', gloveL: 'glove', build: PITCHER_BUILD, cut: CUT_LOOSE,
}
export const BATTER_LOOK: Outfit = {
  jersey: MAT.AWAY, pants: MAT.AWAY, sleeve: MAT.NAVY, socks: MAT.NAVY,
  hat: 'helmet', hatMat: MAT.HELMET, jerseyAlbedo: 0.62, build: BATTER_BUILD,
}
export const CATCHER_LOOK: Outfit = {
  jersey: MAT.JERSEY, pants: MAT.JERSEY, sleeve: MAT.NAVY, socks: MAT.NAVY,
  hat: 'mask', hatMat: MAT.GEAR, gloveL: 'mitt', chestGear: true, build: CATCHER_BUILD,
}
/** 主審：黑色上衣（長袖）、深炭灰的褲子、黑帽子、黑面罩、黑皮帶、黑鞋 */
export const UMP_LOOK: Outfit = {
  jersey: MAT.UMP, pants: MAT.UMP_PANTS, sleeve: MAT.UMP, socks: MAT.UMP_PANTS,
  hat: 'ump', hatMat: MAT.UMP, jerseyAlbedo: 0.24, pantsAlbedo: 0.36, hatAlbedo: 0.2, shoeAlbedo: 0.14, belt: MAT.UMP, build: UMP_BUILD,
}

// ── 投手（右投，揮臂式 windup） ───────────────────────────────────
/** 投手的時間點（比賽時間，秒） */
export const P_NOD = 2.2 // 點頭（接受捕手的暗號）
export const P_DELIVERY = 7.0 // 開始投球動作
export const P_RELEASE_D = 1.9 // 開始後多久放球
export const P_PEAK_D = 1.15 // 開始後多久抬腿到最高點（到放球約 0.75 秒：每秒 30 格的影片數 20～25 格）
export const P_LAND_D = P_RELEASE_D - 0.145 // 開始後多久前腳落地（落地到放球只有 0.145 秒）

/**
 * 看暗號的站姿：重心在右腳（骨盆右邊高、左膝彎一點），兩隻手放鬆垂在身體兩側，手肘微彎。
 * 人站著的時候從來不會左右對稱、關節也不會打直，對稱、打直就像機器人；但也只是微彎（右膝十幾度），
 * 不是半蹲（膝蓋彎 40 幾度的話整個人矮一截，看起來像要守備）。
 * 右手拿著球、掌心朝大腿，球夾在手和大腿中間：手離大腿一顆球寬（貼著大腿的話球會陷進大腿裡）。
 */
const pitcherBase: Pose = {
  root: [0.035, 1.315, -0.08], yaw: 0.04, lean: 0.12, side: 0, tilt: 0.07, twist: -0.03, headYaw: 0.04, headPitch: -0.14,
  handR: [0.3, 1.21, 0.0], handUpR: norm([0.02, -1, 0.08]), handFwdR: norm([-1, 0, 0.15]),
  handL: [-0.24, 1.22, 0.11], handUpL: norm([0.05, -1, 0.35]), handFwdL: norm([1, 0, 0.2]),
  elbowR: [0.38, 1.47, -0.35], elbowL: [-0.42, 1.47, -0.3],
  footR: foot(0.17, -0.05), footL: foot(-0.18, -0.08), footYawR: 0.12, footYawL: -0.28,
  kneeR: [0.2, 0.8, 1], kneeL: [-0.28, 0.8, 1],
}
/**
 * 選球（S2 握球特寫）的兩種拍法，畫面上可以切換比較：
 *   pov    投手視角：右手把球拿在胸前、手背朝自己，低頭看握法；手套張開在球的後面。鏡頭就是投手的眼睛，
 *          從手背、大拇指那側看過去（球從食指和大拇指之間露出來），手在畫面上是正的（手指朝上），不用轉鏡頭；
 *          背景是手套，很乾淨
 *   front  正面：球藏在後腰，鏡頭從捕手那邊看掌心、轉 90 度讓手指朝上（第一版；背景是褲子、光從側面來）
 */
export type GripView = 'pov' | 'front'
export const GRIP_VIEWS: readonly GripView[] = ['pov', 'front']

/** 拿球的右手藏在後腰：手指朝身體中間、掌心朝後（中外野的鏡頭看得到握法，打者看不到） */
const HAND_BEHIND: Partial<Pose> = {
  handR: [0.12, 1.37, -0.25], handUpR: norm([-1, 0.12, 0]), handFwdR: norm([0, -0.05, -1]), elbowR: [0.6, 1.52, -0.35],
  handL: [-0.25, 1.19, 0.15], handUpL: norm([0.1, -0.9, 0.5]), handFwdL: norm([1, 0, 0.1]),
  root: [0.02, 1.318, -0.08], tilt: 0.04,
}
/**
 * 藏到後腰的半路：手從大腿旁邊往後擺到屁股的右後方（外側），掌心已經轉成朝後、手背朝身體，
 * 接著手肘往後彎、手背貼著後腰滑到中間。直接從大腿旁邊內插到後腰的話，手和球會從右大腿、屁股穿過去
 */
const HIDE_PASS: Partial<Pose> = {
  handR: [0.35, 1.26, -0.2], handUpR: norm([-0.25, -0.9, -0.3]), handFwdR: norm([-0.25, 0, -1]), elbowR: [0.5, 1.47, -0.4],
}
/** 從後腰拿回胸前的半路：手繞到腰的右邊外側，手指朝前、掌心朝身體，接著往前、往上到胸前跟手套合起來 */
const BRING_PASS: Partial<Pose> = {
  handR: [0.35, 1.42, -0.1], handUpR: norm([0, -0.25, 1]), handFwdR: norm([-1, 0, 0.05]), elbowR: [0.6, 1.37, -0.25],
}

/**
 * 投手低頭看握法時，眼睛在手的哪個方向（手的座標，從球心看）：從手指的方向往手背倒 48 度，再繞著手指往大拇指那側轉 42 度。
 * 從正後方看手背的話，四根手指併起來剛好跟球一樣寬，球整個被擋住；轉到大拇指那側，球從食指和大拇指之間露出來，
 * 看得到食指旁邊、指尖附近的縫線（投手自己看握法也是這個角度）。這時掌心朝著手套（右手拿在胸前很自然的方向）
 */
export const POV_EYE: V3 = (() => {
  const a = (48 * PI) / 180
  const b = (42 * PI) / 180
  return [-Math.sin(b) * Math.sin(a), Math.cos(a), -Math.cos(b) * Math.sin(a)]
})()

/**
 * 低頭看握法：球在胸前（離眼睛大約半公尺），手背朝眼睛（眼睛在手的 POV_EYE 方向），手在畫面上是正的；
 * 手套張開在球的後面、口袋朝眼睛：從眼睛看過去，球和手的後面整片是手套。
 * 數字是從「球心的位置、眼睛的位置」算出來的（眼睛在球的上方，仰角約 60 度）。
 * 眼睛的位置從這個姿勢的骨架算（頭的中心往臉那邊 7 公分、往上 2 公分），換身材也會跟著對
 */
const GRIP_STAND: Partial<Pose> = { root: [0.02, 1.318, -0.08], tilt: 0.04, headPitch: 0.45 }
const GRIP_LOOK: Partial<Pose> = (() => {
  const B: V3 = [0.04, 1.575, 0.34] // 球心
  const sk = skeleton({ ...pitcherBase, ...GRIP_STAND }, PITCHER_BUILD)
  const eye = madd(madd(sk.headC, sk.head.z, 0.07), sk.head.y, 0.02)
  const E = norm(sub(eye, B)) // 球心往眼睛
  const up = norm(madd([0, 1, 0], E, -E[1])) // 跟視線垂直、往上（畫面的上面）
  // 手的座標軸：手指（y）在畫面上朝正上方、眼睛在 POV_EYE 的方向
  const [ex, ey, ez] = POV_EYE
  const sa = Math.sqrt(1 - ey * ey)
  const y = norm(add(scale(E, ey), scale(up, sa)))
  const w = scale(madd(E, y, -ey), 1 / sa) // 跟手指垂直、往眼睛
  const q = cross(w, y)
  // 再繞視線轉 30 度：手往大拇指那側側過去之後，指根那排關節在畫面上是斜的，轉回來讓手看起來是正的
  const turn = (v: V3) => rotate(v, E, (30 * PI) / 180)
  const hand = { x: turn(norm(add(scale(w, ex / sa), scale(q, -ez / sa)))), y: turn(y), z: turn(norm(add(scale(w, ez / sa), scale(q, ex / sa)))) }
  // 手套：口袋朝眼睛，在球的後面 3 公分（變速球的球握得比較深，從眼睛看過去比四縫線遠 13 公釐；
  // 大拇指在球的下面、往手套那邊凸出來，兩隻手又各自微微晃，換握法的時候也還留 3.5 公釐）。
  // 手套的指尖朝畫面的右上（往右轉 45 度）、手套跟部在左下：左手從左下伸過來拿著，右手的前臂從正下方往右下伸出去，
  // 兩隻手不會交叉，手套也不會碰到右手的前臂
  const right = cross(up, E) // 畫面的右邊
  const gup = rotate(up, E, (45 * PI) / 180)
  const gc = madd(madd(madd(B, E, -(0.0373 + 0.03 + 0.055)), up, 0.012), right, 0.015)
  return {
    handR: sub(B, toWorld(hand, [-0.018, 0.05, 0.05])), handUpR: hand.y, handFwdR: hand.z, elbowR: [0.55, 1.22, 0.1],
    handL: madd(madd(gc, gup, -0.04), E, -0.01), handUpL: gup, handFwdL: E, elbowL: [-0.55, 1.22, 0.1],
    ...GRIP_STAND,
  }
})()
/** 投手視角：看完握法、S2 切走之後才把手收進手套（S2 在 w = 6.3 結束） */
const P_SET = 6.35

/** 雙手在胸前合起來（右手在手套裡）：揮臂投球的起點 */
const HANDS_TOGETHER: Partial<Pose> = {
  handR: [0.03, 1.62, 0.25], handUpR: norm([0, 0.5, 1]), handFwdR: [-1, 0, 0], elbowR: [0.6, 1.27, 0],
  handL: [-0.02, 1.65, 0.28], handUpL: norm([0.2, 0.8, 0.5]), handFwdL: [1, 0, 0], elbowL: [-0.6, 1.27, 0],
}

// ── 手臂照關節角度擺 ─────────────────────────────────────────────
/**
 * 手臂的角度（度），照投球生物力學的定義，都是相對上身（胸口）的：
 *   abd   外展：上臂離開身體側面多少（0 = 垂在身體旁邊，90 = 跟肩膀一樣高）
 *   hab   水平外展：上臂往背後擺多少（0 = 在兩邊肩膀連成的那條線上，負的 = 往胸前）
 *   er    外旋：前臂朝哪裡（0 = 朝胸口的前面，90 = 朝上，180 = 朝後，-90 = 朝下）
 *   elbow 手肘彎多少（0 = 伸直）
 *   pro   前臂旋前多少（0 = 掌心朝上臂那側，像彎著手肘端盤子；90 = 掌心朝身體中間；180 = 掌心朝外）
 *   ext   手腕往手背那側折多少（負的 = 往掌心那側）
 * 只寫手在哪裡的話，從側面看對了、換個方向看手臂常常是歪的（手跑到胸口前面、手肘往奇怪的方向彎）；
 * 用角度擺，立體上才是人做得到的姿勢，也可以直接跟研究量到的數字比
 */
export interface Arm { abd: number; hab: number; er: number; elbow: number; pro: number; ext?: number }

const RAD = PI / 180

/** 照角度擺右手（side = 1）或左手（-1）：算出手掌的位置、方向，和手肘往哪彎（IK 的 pole 放在手肘外面） */
export function armAt(p: Pose, side: 1 | -1, a: Arm, build: Build = PITCHER_BUILD): Partial<Pose> {
  const sk = skeleton(p, build)
  const B = sk.chest
  // 先用「右手」的胸口座標（x 往右、y 往上、z 往前）算，左手再把 x 反過來
  const world = (v: V3): V3 => add(add(scale(B.x, v[0] * side), scale(B.y, v[1])), scale(B.z, v[2]))
  const al = a.abd * RAD
  const be = a.hab * RAD
  const ga = a.er * RAD
  const de = a.elbow * RAD
  const u: V3 = [Math.sin(al) * Math.cos(be), -Math.cos(al), -Math.sin(al) * Math.sin(be)] // 上臂
  const fa = norm(madd([0, 0, 1], u, -u[2])) // 外旋 0 度時前臂的方向：往前、跟上臂垂直
  const w = add(scale(fa, Math.cos(ga)), scale(cross(fa, u), Math.sin(ga))) // 手肘往這邊彎
  const f = add(scale(u, Math.cos(de)), scale(w, Math.sin(de))) // 前臂
  // 掌心：沒有旋前的時候朝手肘彎的那側（朝上臂），旋前就繞著前臂轉；手腕再往手背那側折
  const palm0 = rotate(add(scale(w, Math.cos(de)), scale(u, -Math.sin(de))), f, a.pro * RAD)
  const ex = (a.ext ?? 0) * RAD
  const up = add(scale(f, Math.cos(ex)), scale(palm0, -Math.sin(ex)))
  const palm = add(scale(palm0, Math.cos(ex)), scale(f, Math.sin(ex)))
  const elbow = madd(side === 1 ? sk.shoulderR : sk.shoulderL, world(u), build.upperArm)
  const hand = madd(madd(elbow, world(f), build.foreArm), world(up), PALM_TO_WRIST)
  const pole = madd(elbow, world(w), -0.3)
  return side === 1
    ? { handR: hand, handUpR: world(up), handFwdR: world(palm), elbowR: pole }
    : { handL: hand, handUpL: world(up), handFwdL: world(palm), elbowL: pole }
}

/** 胸口座標（x 往右、y 往上、z 往前，原點在兩個肩關節的中間）換到世界座標 */
function chestPoint(p: Pose, v: V3): V3 {
  const sk = skeleton(p, PITCHER_BUILD)
  const mid = scale(add(sk.shoulderR, sk.shoulderL), 0.5)
  return add(mid, toWorld(sk.chest, v))
}
const chestDir = (p: Pose, v: V3): V3 => toWorld(skeleton(p, PITCHER_BUILD).chest, norm(v))

/**
 * 抬腿、跨步一開始，兩手還合在胸前（右手在手套裡），跟著上身轉：位置照側身站好那一格（D + 0.85）在胸口座標的位置，
 * down 是往下移多少（開始分手前手會往下沉一點）
 */
function handsHeld(p: Pose, down = 0): Partial<Pose> {
  return {
    handR: chestPoint(p, [0, -0.18 - down, 0.235]), handUpR: chestDir(p, [-0.65, 0.66, 0.38]), handFwdR: chestDir(p, [1, 0.02, -0.1]),
    handL: chestPoint(p, [-0.05, -0.15 - down, 0.27]), handUpL: chestDir(p, [-0.2, 0.88, 0.44]), handFwdL: chestDir(p, [1, 0.02, -0.1]),
    elbowR: chestPoint(p, [0.56, -0.39, 0.02]), elbowL: chestPoint(p, [-0.53, -0.41, 0.13]),
  }
}

/** 一格的身體（body）加上兩隻手：手照關節角度擺（R、L），或是合在胸前（'held'） */
function at(body: Partial<Pose>, R: Arm | 'held' | null, L: Arm | null = null, down = 0): (prev: Pose) => Partial<Pose> {
  return (prev) => {
    const p = { ...prev, ...body }
    return {
      ...body,
      ...(R === 'held' ? handsHeld(p, down) : R ? armAt(p, 1, R) : {}),
      ...(L ? armAt(p, -1, L) : {}),
    }
  }
}

function pitcherKeys(view: GripView): Key<Pose>[] {
  const D = P_DELIVERY
  // 點完頭到開始投球之間（S2 握球特寫在這段裡）：兩種拍法的手不一樣，開始投球之後完全一樣
  const choose: [number, Partial<Pose>, boolean?][] = view === 'front'
    ? [
        // 把球藏到後腰
        [P_NOD + 0.45, HIDE_PASS],
        [P_NOD + 0.75, HAND_BEHIND, true],
      ]
    : [
        // 把球拿到胸前（手指從朝下、朝前到朝上，掌心一直朝身體中間，像要握手那樣舉起來）、手套跟著張開，低頭看
        [P_NOD + 0.45, {
          handR: [0.16, 1.35, 0.2], handUpR: norm([0, 0.15, 1]), handFwdR: norm([-1, 0, 0.1]),
          handL: [-0.1, 1.34, 0.28], handUpL: norm([0.25, 0.3, 0.9]), handFwdL: norm([0.4, 0.6, -0.4]),
        }],
        [P_NOD + 0.8, GRIP_LOOK, true],
        [P_SET, {}, true],
        // 右手收進手套、抬頭看捕手
        [P_SET + 0.45, { ...HANDS_TOGETHER, headPitch: -0.13 }, true],
      ]
  const ks = keys(pitcherBase, [
    [0, {}],
    [P_NOD - 0.2, {}, true],
    [P_NOD, { headPitch: 0.06 }],
    [P_NOD + 0.25, { headPitch: -0.13 }, true],
    ...choose,
    [D, {}, true],
    // 雙手在胸前合起來
    [D + 0.35, { lean: 0.06, root: [0, 1.325, -0.08], ...HANDS_TOGETHER }, true],
    // 左腳往後退一小步，重心往後
    [D + 0.6, { root: [0, 1.295, -0.16], footL: foot(-0.13, -0.36), lean: 0.02 }],
    // 右腳轉成跟投手板平行，身體轉成側面（左肩對著本壘）
    [D + 0.85, {
      root: [0.02, 1.307, -0.04], yaw: PI / 2 - 0.15, twist: 0.05, headYaw: -1.3,
      footR: foot(0.04, 0.03), footYawR: PI / 2, kneeR: [0.6, 0.8, 0],
      footL: foot(-0.06, -0.1, 0.12), footYawL: 0.6, kneeL: [0.7, 1.1, 0],
      handR: [0.26, 1.59, -0.02], handUpR: norm([0.3, 0.6, 0.6]), handFwdR: [0, 0, -1], elbowR: [0.1, 1.37, -0.6],
      handL: [0.29, 1.62, 0.03], handUpL: norm([0.4, 0.8, 0.2]), handFwdL: [0, 0, -1], elbowL: [0.1, 1.37, 0.5],
    }],
    // 抬腿到最高點（平衡點）：膝蓋抬到腰帶的高度、大腿比水平高一點，腳在膝蓋正下方；
    // 軸心腳微彎、跟身體在一直線上，頭在軸心腳正上方。從這裡到放球約 0.75 秒（每秒 30 格的影片數 20～25 格）。
    // 上身往二壘那側多轉一點（蓄力，大谷翔平的中外野慢動作在這裡看得到胸前的字），骨盆跟膝蓋也稍微往二壘那側關；
    // 臉還是朝著本壘那邊（脖子轉 80 幾度，眼睛再看過去）。兩手合在胸前、跟著上身轉
    [D + P_PEAK_D, at({
      root: [0.0, 1.315, -0.02], yaw: PI / 2 + 0.12, twist: 0.38, lean: -0.04, headYaw: -1.45,
      footL: [0.2, 0.96, 0.0], footYawL: PI / 2 + 0.1, kneeL: [0.85, 1.45, -0.3],
    }, 'held'), true],
    // 跨步一開始：屁股先往本壘移（上身留在後面、往二壘那側微微倒），膝蓋先往下掉、腳往下往前（不是往前踢出去）；
    // 兩隻手還合在胸前、往下沉一點
    [D + 1.33, at({
      root: [0.0, 1.31, 0.14], yaw: PI / 2 + 0.08, twist: 0.42, side: 0.1, lean: 0,
      footL: [0.2, 0.58, 0.32], footYawL: 1.0, kneeL: [0.75, 1.1, 0.6], kneeR: [0.6, 0.7, 0.4],
    }, 'held', null, 0.04)],
    // 分手：拿球的手從手套裡出來往下（手背朝前、球朝下），手套往前
    [D + 1.42, at({
      root: [0.0, 1.265, 0.3], yaw: PI / 2 + 0.05, twist: 0.45, side: 0.11,
      footL: [0.21, 0.55, 0.66], footYawL: 0.8, kneeL: [0.68, 1.05, 0.95], kneeR: [0.6, 0.65, 0.5],
    }, { abd: 45, hab: -30, er: -120, elbow: 45, pro: 170 }, { abd: 35, hab: -45, er: 20, elbow: 90, pro: 90 })],
    // 跨步中段：拿球的手往下、往後甩到屁股旁邊（手臂快要伸直、手背朝本壘，球朝二壘），手套往本壘、三壘那側伸；
    // 前腳往前伸、離地還有一段。上身還轉在二壘那側：從中外野看，兩隻手往畫面左右兩邊張開，看得到胸口
    [D + 1.5, at({
      root: [0.0, 1.21, 0.46], yaw: PI / 2 + 0.02, twist: 0.47, side: 0.12,
      footL: [0.22, 0.5, 1.0], footYawL: 0.6, kneeL: [0.6, 1.0, 1.3], kneeR: [0.6, 0.6, 0.6],
    }, { abd: 28, hab: 30, er: -140, elbow: 20, pro: 160 }, { abd: 65, hab: -15, er: 10, elbow: 40, pro: 150 })],
    // 跨步後段：拿球的手往後、往上，手肘帶著手抬到快跟肩膀一樣高（前臂還垂著，倒過來的 W）；
    // 手套往本壘伸；前腳快落地，骨盆開始往本壘轉
    [D + 1.64, at({
      root: [0.0, 1.0, 0.8], yaw: PI / 2 - 0.15, twist: 0.6, side: 0.1,
      footL: [0.17, 0.39, 1.55], footYawL: 0.35, kneeL: [0.35, 1.0, 2.4], kneeR: [0.6, 0.5, 0.8],
    }, { abd: 85, hab: 40, er: -80, elbow: 85, pro: 180 }, { abd: 85, hab: -12, er: 15, elbow: 35, pro: 150 })],
    // 踏步落地（離放球 0.145 秒）：跨步約身高的 87%，前膝彎 50 度、前腳落在後腳稍微靠三壘那側（closed）、腳尖指向本壘；
    // 後腳跟抬起。拿球的手在預備位置：手肘跟肩膀一樣高、在肩膀那條線後面一點（水平外展 20 度），手肘彎 90 度、
    // 前臂往上立起來（外旋 55 度），球朝二壘那側；手套在前面、跟肩膀差不多高。
    // 骨盆已經往本壘開了 30 幾度，肩膀還關著（差 45～50 度）
    [D + P_LAND_D, at({
      root: [0.02, 0.955, 1.0], yaw: 1.0, twist: 0.85, lean: 0.03, side: 0.05, headYaw: -1.6, headPitch: -0.05,
      footL: foot(0.13, 1.72), footYawL: 0.25, kneeL: [0.15, 1.0, 2.6],
      footR: foot(0.06, 0.1, 0.09), footYawR: PI / 2 - 0.3, kneeR: [0.5, 0.5, 0.9],
    }, { abd: 92, hab: 20, er: 55, elbow: 92, pro: 134, ext: 25 }, { abd: 88, hab: -10, er: 25, elbow: 55, pro: 150 })],
    // 前腳落地後：骨盆、上身很快往本壘轉，手臂留在後面、前臂往後倒（外旋越來越大）；手套開始往胸前收
    [D + 1.81, at({
      root: [0.054, 0.952, 1.021], yaw: 0.7, twist: 0.45, lean: 0.12, side: -0.085, headYaw: -1.04, headPitch: -0.06,
      footR: [0.07, 0.43, 0.15], footYawR: 1.13, kneeR: [0.35, 0.42, 1.05],
    }, { abd: 95, hab: 12, er: 115, elbow: 95, pro: 115, ext: 25 }, { abd: 60, hab: -35, er: 5, elbow: 110, pro: 130 })],
    // 手臂往後倒到底（最大外旋 170 度，放球前 0.035 秒）：胸口轉向本壘，上身往前、往手套那側微倒；
    // 手肘跟肩膀一樣高、前臂往後倒成快要水平；手套收到左胸前（在身體外面，不是塞進肚子裡）
    [D + 1.865, at({
      root: [0.1, 0.975, 1.04], yaw: 0.35, twist: -0.05, lean: 0.3, side: -0.25, headYaw: -0.3, headPitch: -0.15,
      footR: foot(0.08, 0.2, 0.1), footYawR: 1.0, kneeR: [0.2, 0.3, 1.2],
    }, { abd: 100, hab: 0, er: 170, elbow: 85, pro: 94, ext: 25 }, { abd: 30, hab: -40, er: -40, elbow: 115, pro: 120 })],
    // 放球：前腳撐住（膝蓋從 50 度伸到 40 度左右），骨盆停在前腳上面，上身往前倒 35～40 度、往手套那側倒 20 度，
    // 把手帶到頭的前上方（手臂外展 100 度、手肘留 25 度彎）；後腳被拖著往前、腳尖點地，後膝往下彎
    [D + P_RELEASE_D, at({
      root: [0.15, 0.99, 1.14], yaw: 0.0, twist: -0.12, lean: 0.66, side: -0.36, headYaw: 0.05, headPitch: -0.45,
      footR: foot(0.1, 0.38, 0.12), footYawR: 1.0, kneeR: [0.25, 0.2, 1.2],
    }, { abd: 104, hab: -8, er: 95, elbow: 22, pro: 84, ext: 20 }, { abd: 50, hab: -30, er: -40, elbow: 110, pro: 120 })],
    // 放球後：手臂伸直往前、往下甩（最大內旋），上身繼續往前倒；後腳離地
    [D + 1.96, {
      root: [0.18, 1.04, 1.18], yaw: -0.1, lean: 0.85, side: -0.25, headPitch: -0.55,
      footR: [0.34, 0.55, 0.48], footYawR: 0.8, kneeR: [0.44, 0.2, 1.1],
      handR: [0.29, 1.12, 2.12], handUpR: norm([0, -0.6, 1]), handFwdR: norm([-0.6, -0.3, -0.4]), elbowR: [0.64, 1.3, 2.0],
      handL: [-0.14, 1.03, 1.46], elbowL: [-0.45, 0.95, 1.3],
    }],
    // 跟進：手臂甩過身體到左膝外側，上身往前壓到快要水平（眼睛還是看著本壘），前腳撐住；
    // 後腳順勢往後上方彈起來（腳比膝蓋高）。手套收在胸口下面、前腳大腿的外側：上身壓下來的時候夾在兩個中間，
    // 往大腿那邊或往上一點就會插進去（手套 28 公分長，見 figure.ts 的 fieldGlove）
    [D + 2.1, {
      root: [0.18, 1.13, 1.32], yaw: -0.25, twist: -0.1, lean: 1.05, side: -0.1, headYaw: 0.1, headPitch: -0.75,
      footR: [0.39, 0.85, 0.72], footYawR: 0.6, kneeR: [0.44, 0.2, 1.1],
      handR: [-0.21, 0.78, 1.85], handUpR: norm([-0.5, -0.7, 0.4]), handFwdR: norm([0.4, -0.2, -1]), elbowR: [0.44, 1.0, 2.2],
      handL: [-0.2, 1.085, 1.2], elbowL: [-0.41, 1.0, 1.0],
    }],
    // 後腳往前擺、準備落地，上身抬起來
    [D + 2.35, {
      root: [0.24, 1.2, 1.5], yaw: -0.1, twist: 0, lean: 0.6, side: 0, headYaw: 0, headPitch: -0.45,
      footR: [0.49, 0.5, 1.62], footYawR: 0.4, kneeR: [0.64, 0.9, 2.5],
      handR: [0.24, 1.05, 2.0], handUpR: norm([0, -0.2, 1]), handFwdR: [-1, 0, 0], elbowR: [0.64, 1.0, 1.9],
      handL: [-0.01, 1.15, 1.75], elbowL: [-0.36, 1.0, 1.5],
    }],
    // 守備位置：雙腳站好、手套舉在前面
    [D + 2.6, {
      root: [0.26, 1.14, 1.62], yaw: 0, twist: 0, lean: 0.35, side: 0, headPitch: -0.3,
      footR: foot(0.5, 1.75), footYawR: 0.3, kneeR: [0.74, 0.6, 2.5],
      footL: foot(0.04, 1.65), footYawL: -0.2, kneeL: [-0.26, 0.6, 2.5],
      handR: [0.4, 1.24, 1.95], handUpR: norm([0, 0.6, 1]), handFwdR: [-1, 0, 0], elbowR: [0.74, 1.05, 1.7],
      handL: [0.12, 1.28, 1.98], handUpL: norm([0, 0.8, 0.6]), handFwdL: [0, 0, 1], elbowL: [-0.26, 1.05, 1.7],
    }, true],
  ])
  if (view === 'front') {
    // 從後腰拿回胸前，半路先繞到腰的右邊外側（直接內插的話手會從肚子穿過去）；其他部位照原本的動作
    const t = D + 0.16
    ks.splice(ks.findIndex((k) => k.t > D), 0, { t, v: { ...sample(ks, t), ...BRING_PASS }, hold: false })
  }
  return ks
}
const PITCHER_KEYS: Record<GripView, Key<Pose>[]> = { pov: pitcherKeys('pov'), front: pitcherKeys('front') }

export function pitcherPose(w: number, view: GripView = 'pov'): Pose {
  // 站著的時候會呼吸、重心慢慢換；開始投球動作就關掉，投完、站回守備位置再慢慢恢復
  const D = P_DELIVERY
  const a = 1 - smooth(span(w, D - 0.15, D + 0.2)) + smooth(span(w, D + 2.7, D + 3.4))
  return alive(sample(PITCHER_KEYS[view], w), w, 1, a)
}

// ── 打者（右打，站在三壘那側的打擊區，面向本壘板 -x；投手在左手邊 -z） ─────────
/**
 * 揮棒分成四期（照揮棒的生物力學研究、Statcast 的站位追蹤；數字見下面 batterTrack 的說明）：
 *   預備期  兩腳張開約 76 公分、膝蓋微彎、上身往前約 16 度，雙手在後肩前面、跟肩膀差不多高，
 *           球棒斜斜地立在頭盔後上方（從正面看往投手那邊斜、越過頭盔）；後手肘約 126 度、前手肘約 88 度；
 *           頭轉向投手（臉離正對投手還差 28 度，眼睛轉過去看）、頭沒有歪。
 *           投手開始投球時引棒：重心移到後腳，骨盆、前肩、前膝往內收，雙手往捕手那邊退一點
 *   跨步期  前腳離地 → 往投手跨出去約 39 公分、腳尖先著地（約 0.3 秒）；屁股往前移，手和肩膀留在後面。
 *           前腳著地時骨盆還關著、上身關得更多（扭開約 20 度），腳尖往投手那邊開 27 度；球棒 45 度斜過頭盔
 *   揮擊期  著地後約 0.17 秒擊球：骨盆先轉、上身跟著、手最後。後手肘往下收到腰側，
 *           球棒在身體後面放平（棒頭落後、握把底端朝著球），接著棒頭甩進好球帶。
 *           擊球點在本壘板前緣前面 10 公分；擊球時骨盆開 74 度、上身 64 度，前臂差不多伸直（約 16 度）、
 *           後手肘約 60 度；前腳撐直（膝蓋約 10 度）、腳尖開到 42 度，後腳腳跟抬起、用腳尖轉；
 *           上面的手掌心朝上、下面的手掌心朝下；頭留在後面、往下看擊球點
 *   餘勢    擊球後 0.05 秒雙臂往投手那邊伸直、球棒跟著指向投手，頭還留在原地、上身往後仰（反 C 字）；
 *           接著上面的手翻過來，球棒往上繞、從左肩後面收到背後；骨盆整個轉向投手，
 *           後腳鞋帶朝投手、後膝朝投手；頭跟著肩膀轉回來
 */
const B_YAW = -PI / 2 // 面向本壘板。往投手那邊轉（開）是 yaw 變小，往捕手那邊轉（關）是變大
/** 球棒：34 吋（86 公分）。甜蜜點離棒頭約 15 公分 */
export const BAT_LEN = 0.86
export const BAT_SWEET = 0.71
/** 雙手握在哪裡（離握把底端）：下面的手（右打者的左手）小指靠著握把底端，上面的手緊貼在上面 */
const GRIP_LO = 0.065
const GRIP_HI = 0.155
/** 握把斜斜地橫過手指根部（從小指那側的掌根斜到食指根部）：手掌的方向往棒頭那邊偏 20 度 */
const GRIP_SLANT = 20 * RAD

/** 打者的姿勢：手不用寫（照球棒擺，見 onBat），寫球棒的握把底端 bat、方向 batUp，兩腳的腳跟抬起多少 */
export type BatterPose = Pose & { bat: V3; batUp: V3; heelR: number; heelL: number }

/**
 * 雙手握在球棒上，手照球棒擺：兩隻前臂都從身體那側伸過來（手腕在球棒靠身體那側），
 * 上面的手（右手）和下面的手（左手）掌心朝相反的方向、手指都繞著握把。
 * 所以擊球時球棒朝本壘板，上面的手掌心朝上、下面的手掌心朝下；預備時上面的手掌心朝投手、下面的手手背朝投手
 */
export function onBat(bp: BatterPose): Pose {
  const d = norm(bp.batUp)
  const sk = skeleton(bp, BATTER_BUILD)
  const mid = scale(add(sk.shoulderR, sk.shoulderL), 0.5)
  const g = madd(bp.bat, d, (GRIP_LO + GRIP_HI) / 2)
  const toBody = sub(mid, g)
  const w = norm(madd(toBody, d, -dot(toBody, d))) // 從握把往身體（跟球棒垂直）
  const y = norm(madd(scale(w, -1), d, Math.tan(GRIP_SLANT))) // 手掌的方向（手腕 → 指根）
  const zR = norm(cross(d, w)) // 右手掌心朝向；左手相反
  const zL = scale(zR, -1)
  // 掌心中心：握把在掌心前面 2.2 公分、靠指根 2.5 公分
  const palm = (at: number, z: V3): V3 => madd(madd(madd(bp.bat, d, at), z, -0.022), y, -0.025)
  return { ...bp, handR: palm(GRIP_HI, zR), handUpR: y, handFwdR: zR, handL: palm(GRIP_LO, zL), handUpL: y, handFwdL: zL }
}

/** 球棒的形狀：握把底端的圓頭、細細的握把慢慢變粗到棒頭（直徑 6.6 公分） */
export function buildBat(bp: BatterPose, group: number, out: Prim[]): { knob: V3; end: V3 } {
  const d = norm(bp.batUp)
  const look = { mat: MAT.BAT, albedo: 0.85, gloss: 0.35, group }
  const knob = bp.bat
  const mid = madd(knob, d, 0.42)
  const end = madd(knob, d, BAT_LEN)
  out.push(Prim.sphere(knob, 0.024, look))
  out.push(Prim.cone(knob, mid, 0.0145, 0.018, look))
  out.push(Prim.cone(mid, end, 0.018, 0.033, look))
  return { knob, end }
}

/**
 * 用前腳掌踩在 (x, z)、腳跟抬起 heel（弧度）時腳踝在哪：平踩的時候腳踝在前腳掌後面 13 公分、離地 8 公分，
 * 腳跟抬起就繞著前腳掌往上轉（鞋子跟著轉，見 figure.ts）
 */
function onToes(x: number, z: number, yaw: number, heel: number): V3 {
  const b0 = yawBasis(yaw)
  const b = rotateBasis(b0, b0.x, heel)
  return add(madd([x, groundY(x, z), z], b.z, -0.13), scale(b.y, ANKLE))
}
/** 腳尖朝 yaw、腳踝在 (x, z) 時，前腳掌在哪 */
const ballOf = (x: number, z: number, yaw: number): [number, number] => [x + 0.13 * Math.sin(yaw), z + 0.13 * Math.cos(yaw)]

/*
 * 站在打擊區的哪裡照 Statcast 的打者站位追蹤（2026 年例行賽、規定打席以上的右打者 112 人的平均）：
 *   預備  兩髖中間在本壘板前緣後面 69 公分、離本壘板內側邊緣 70 公分；兩腳相距 76 公分，
 *         前腳比後腳離本壘板遠 13 公分（開 10 度），兩腳腳尖都差不多朝著本壘板
 *   擊球  前腳往投手跨出去 39 公分（往本壘板那邊偏 13 公分），腳尖往投手開 42 度；
 *         後腳跟抬起來、整隻腳往前拖了約 10 公分；擊球點在本壘板前緣前面 10 公分（在預備時兩髖中間的前面 79 公分）
 */
const BACK_YAW = B_YAW + 0.11
const BACK_ANKLE: [number, number] = [0.848, 19.04]
/** 後腳的前腳掌（揮棒時腳跟抬起、繞著它轉） */
const BACK_BALL = ballOf(...BACK_ANKLE, BACK_YAW)
const FRONT_ANKLE: [number, number] = [0.982, 18.282]
/** 前腳跨出去落地的地方（腳踝）：落地時腳尖往投手開 27 度（Fortenbaugh 2011），擊球時轉到 42 度（Statcast） */
const STRIDE: [number, number] = [0.852, 17.914]
const STRIDE_YAW = B_YAW - 0.47
const FRONT_YAW_HIT = B_YAW - 0.74
/** 擊球點離本壘板前緣（往投手那邊） */
const HIT_AHEAD = 0.1
/** 擊球時前手肘彎幾度（Escamilla 2009：約 18 度，差不多伸直） */
const HIT_LEAD = 16

/** 球棒放在胸口座標（x 往右、y 往上、z 往前，原點在兩個肩關節中間）：握把底端 knob、方向 dir */
function batChest(p: BatterPose, knob: V3, dir: V3): Pick<BatterPose, 'bat' | 'batUp'> {
  const sk = skeleton(p, BATTER_BUILD)
  const mid = scale(add(sk.shoulderR, sk.shoulderL), 0.5)
  return { bat: add(mid, toWorld(sk.chest, knob)), batUp: norm(toWorld(sk.chest, norm(dir))) }
}

/**
 * 球棒的方向（對地面，角度的定義照揮棒的生物力學研究）：up 往上幾度（負的 = 棒頭比手低）；
 * az 水平方向，0 = 指著本壘板、90 = 指著投手、-90 = 指著捕手
 */
function batDir(up: number, az: number): V3 {
  const u = up * RAD
  const a = az * RAD
  return [-Math.cos(u) * Math.cos(a), Math.sin(u), -Math.cos(u) * Math.sin(a)]
}

/** 骨盆、上身各往投手那邊轉開幾度（0 = 面向本壘板、90 = 面向投手；負的 = 往捕手那邊關） */
const turned = (pelvis: number, chest: number): Pick<Pose, 'yaw' | 'twist'> => ({ yaw: B_YAW - pelvis * RAD, twist: (pelvis - chest) * RAD })

/**
 * 頭朝哪裡（對地面，定義照 Fortenbaugh 2011 量真人的方法）：rot 0 = 臉朝投手、90 = 臉朝本壘板；down 低頭幾度；
 * tilt 往旁邊歪幾度（負的 = 往後肩歪、右耳往下）。換成相對上身的 headYaw、headPitch、headRoll
 * （skeleton() 先轉、再低頭、再歪）
 */
function headTo(p: Pose, rot: number, down: number, tilt: number): Pick<Pose, 'headYaw' | 'headPitch' | 'headRoll'> {
  const sk = skeleton(p, BATTER_BUILD)
  const h0 = rotateBasis(sk.chest, sk.chest.z, (p.side + p.tilt * 0.6) * 0.6)
  let h = yawBasis(PI + rot * RAD)
  h = rotateBasis(h, h.x, down * RAD)
  h = rotateBasis(h, h.z, tilt * RAD)
  const fz = toLocal(h0, h.z)
  const fx = toLocal(h0, h.x)
  const headYaw = Math.atan2(fz[0], fz[2])
  const headPitch = -Math.asin(clamp(fz[1], -1, 1))
  const x1: V3 = [Math.cos(headYaw), 0, -Math.sin(headYaw)]
  const y1: V3 = [Math.sin(headPitch) * Math.sin(headYaw), Math.cos(headPitch), Math.sin(headPitch) * Math.cos(headYaw)]
  return { headYaw, headPitch, headRoll: Math.atan2(dot(fx, y1), dot(fx, x1)) }
}

/** 手肘彎 b 度（0 = 伸直）時，肩關節到手腕多遠 */
function reachOf(b: number): number {
  const u = BATTER_BUILD.upperArm
  const f = BATTER_BUILD.foreArm
  return Math.sqrt(u * u + f * f + 2 * u * f * Math.cos(b * RAD))
}

/** 兩個球面（球心 c1、c2，半徑 r1、r2）交出來的圓上離 p 最近的點；交不到就取兩個球心連線上最接近的點 */
function nearestOnCircle(c1: V3, r1: number, c2: V3, r2: number, p: V3): V3 {
  const e = sub(c2, c1)
  const d = Math.hypot(e[0], e[1], e[2])
  const u = scale(e, 1 / d)
  const a = clamp((r1 * r1 - r2 * r2 + d * d) / (2 * d), 0, d)
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a))
  const c = madd(c1, u, a)
  const v = sub(p, c)
  return madd(c, norm(madd(v, u, -dot(v, u))), h)
}

/**
 * 雙手照手肘彎的角度擺（研究量到的角度，例如擊球後雙臂伸直）：球棒的方向 dir（對地面）不變，
 * 握把底端從 near（胸口座標）挪到後手肘彎 rear 度、前手肘彎 lead 度的地方（挪最少的那一點）
 */
function reach(p: BatterPose, near: V3, dir: V3, rear: number, lead: number): Pick<BatterPose, 'bat' | 'batUp'> {
  const sk = skeleton(p, BATTER_BUILD)
  const mid = scale(add(sk.shoulderR, sk.shoulderL), 0.5)
  const want = add(mid, toWorld(sk.chest, near))
  const batUp = norm(dir)
  let bat = want
  for (let k = 0; k < 4; k++) {
    // 握把底端到兩個手腕（手照球棒擺，握把挪一點點時這兩段差不多不變）
    const q = onBat({ ...p, bat, batUp })
    const toR = sub(madd(q.handR, q.handUpR, -PALM_TO_WRIST), bat)
    const toL = sub(madd(q.handL, q.handUpL, -PALM_TO_WRIST), bat)
    bat = nearestOnCircle(sub(sk.shoulderR, toR), reachOf(rear), sub(sk.shoulderL, toL), reachOf(lead), want)
  }
  return { bat, batUp }
}

/**
 * 擊球那一格：球低上身就多往前彎一點、球高就直一點（前腳一樣撐直），前手臂才會一樣差不多伸直。
 * 照前手肘彎 lead 度找上身往前彎多少（多彎或少彎最多 9 度）
 */
function stoop(p: BatterPose, lead: number): Pick<BatterPose, 'lean'> {
  let lo = p.lean - 0.15
  let hi = p.lean + 0.15
  for (let k = 0; k < 24; k++) {
    const m = (lo + hi) / 2
    const q = onBat({ ...p, lean: m })
    const sk = skeleton(q, BATTER_BUILD)
    // 肩膀離手腕太遠（手臂伸過頭了）：上身多往前彎，肩膀靠近手
    if (dist(sk.shoulderL, madd(q.handL, q.handUpL, -PALM_TO_WRIST)) > reachOf(lead)) lo = m
    else hi = m
  }
  return { lean: (lo + hi) / 2 }
}

/** 一格怎麼擺：held 球棒放在胸口座標（握把底端、方向）；reach、reachC 雙手照手肘角度擺（見 reach()）；look 頭朝哪裡（見 headTo()） */
interface Opt {
  held?: [V3, V3]
  reach?: [V3, V3, number, number]
  /** 跟 reach 一樣，但球棒方向用胸口座標 */
  reachC?: [V3, V3, number, number]
  /** 照前手肘的角度調上身往前彎多少（見 stoop()） */
  stoop?: number
  look?: [number, number, number]
}
/** 一格：身體 body，球棒、頭照這一格的身體算 */
function key(body: Partial<BatterPose>, o: Opt): (prev: BatterPose) => Partial<BatterPose> {
  return (prev) => {
    const cur: BatterPose = { ...prev, ...body }
    const out: Partial<BatterPose> = { ...body }
    if (o.held) Object.assign(out, batChest(cur, ...o.held))
    if (o.reach) Object.assign(out, reach(cur, ...o.reach))
    if (o.reachC) {
      const [near, dir, rear, lead] = o.reachC
      Object.assign(out, reach(cur, near, toWorld(skeleton(cur, BATTER_BUILD).chest, norm(dir)), rear, lead))
    }
    if (o.stoop !== undefined) Object.assign(out, stoop({ ...cur, ...out }, o.stoop))
    if (o.look) Object.assign(out, headTo({ ...cur, ...out }, ...o.look))
    return out
  }
}

/** 預備姿勢 */
const B_STANCE: Omit<BatterPose, 'bat' | 'batUp'> = {
  root: [0.91, 0.975, 18.7], ...turned(0, -5), lean: 0.28, side: 0, tilt: 0.02, headYaw: 0, headPitch: 0, headRoll: 0,
  handR: [0, 0, 0], handUpR: [0, 1, 0], handFwdR: [1, 0, 0], handL: [0, 0, 0], handUpL: [0, 1, 0], handFwdL: [1, 0, 0],
  elbowR: [1.05, 1.3, 19.31], elbowL: [0.6, 0.95, 18.61],
  footR: foot(...BACK_ANKLE), footL: foot(...FRONT_ANKLE), footYawR: BACK_YAW, footYawL: B_YAW - 0.12, heelR: 0, heelL: 0,
  kneeR: [0.45, 0.75, 19.16], kneeL: [0.45, 0.75, 18.31],
}
/**
 * 預備時的球棒（胸口座標）：雙手在後肩前面 20 公分、跟肩膀差不多高，球棒往上、往投手那邊斜 25 度、往後斜 20 度。
 * 手肘照研究量到的角度：後手肘約 126 度、前手肘約 88 度（Escamilla 2009、Fortenbaugh 2011 前腳離地時）
 */
const STANCE_BAT: [V3, V3] = [[0.14, 0.08, 0.34], [-0.4, 0.78, -0.5]]
/** 預備時頭轉向投手（臉離正對投手還差 28 度，眼睛轉過去看；Fortenbaugh 量到的平均） */
const STANCE_LOOK: [number, number, number] = [28, 3, -5]
const batterBase: BatterPose = (() => {
  const p: BatterPose = { ...B_STANCE, bat: [0, 0, 0], batUp: [0, 1, 0] }
  const q: BatterPose = { ...p, ...reach(p, STANCE_BAT[0], toWorld(skeleton(p, BATTER_BUILD).chest, norm(STANCE_BAT[1])), 126, 88) }
  return { ...q, ...headTo(q, ...STANCE_LOOK) }
})()

/**
 * 打者的動作：swing 是球過本壘板前緣的比賽時間；batY 是球棒揮過去的高度（揮空：甜蜜點比球高或低一截）。
 * 時間照揮棒的研究：跨步約 0.4 秒、前腳著地後約 0.17 秒擊球（開始下揮到擊球 0.15 秒）。
 * 角度照 Fortenbaugh 2011（AA 職業打者打活球的動作捕捉）、Escamilla 2009（擊球時手肘的角度）：
 *   頭：預備時臉朝投手差 28 度，球飛過來慢慢轉向本壘板（擊球時約 50 度）、往下看、往後肩歪 31 度；
 *       擊球後頭先不動，再跟著肩膀轉回來看外野（擊球後 0.2 秒約 11 度）
 *   手肘：前腳著地時前肘約 60 度、後肘約 130 度；擊球時前臂差不多伸直（約 16 度）、後肘約 60 度；
 *       擊球後 0.05 秒兩隻手臂都伸直，接著上面的手翻過來、手肘再彎起來收棒
 *   骨盆、上身：擊球時骨盆開 74 度、上身 64 度，後髖低、上身往後肩那側倒；擊球後 0.2 秒骨盆 95 度、上身 130 度
 */
export function batterTrack(swing: number, batY: number): Key<BatterPose>[] {
  const s = swing
  // 揮過好球帶的那一刻：甜蜜點在擊球點、高 batY；棒頭比手低，球越低球棒越斜（-25～-45 度）；
  // 水平方向棒頭比手往前（拉打那邊）15 度
  const vba = clamp(28 + (0.85 - batY) * 60, 15, 45)
  const dHit = batDir(-vba, 15)
  const knobHit = madd([-0.03, batY, Z_PLATE_FRONT - HIT_AHEAD], dHit, -BAT_SWEET)
  const back = (yaw: number, heel: number, drag = 0): Partial<BatterPose> =>
    ({ footR: onToes(BACK_BALL[0], BACK_BALL[1] - drag, yaw, heel), footYawR: yaw, heelR: heel })
  const strideBall = ballOf(...STRIDE, STRIDE_YAW)
  // 揮過好球帶（揮空）：前腳撐直、腳尖往投手開，後腳跟抬起；後髖低、上身往後肩那側倒，
  // 前臂差不多伸直、後手肘收在腰側
  const hitBody: Partial<BatterPose> = {
    root: [0.96, 0.885, 18.395], ...turned(74, 64), lean: -0.03, side: 0.43, tilt: -0.18,
    ...back(B_YAW - 0.1, 1.0, 0.08), footYawL: FRONT_YAW_HIT, kneeR: [0.6, 0.4, 18.5], kneeL: [0.6, 0.7, 17.9],
    elbowR: [0.7, 0.85, 18.6], elbowL: [1.1, 0.9, 18.4],
    bat: knobHit, batUp: dHit,
  }
  // 球越高、上身要越直（往後仰）前臂才伸得直：擊球那一格照前手肘的角度算上身彎多少（stoop），
  // 前後幾格也跟著調一部分（姿勢是下揮的時候就照球的高度調好的），頭才不會在擊球那一下往後縮又彈回來
  const dLean = stoop({ ...batterBase, footL: foot(...STRIDE), heelL: 0, ...hitBody } as BatterPose, HIT_LEAD).lean - hitBody.lean!
  return keys(batterBase, [
    [0, {}],
    [s - 0.9, {}, true],
    // 引棒、前腳離地：重心往後腳，骨盆、前肩往內關，前膝往內收、前腳跟先抬起來；雙手往捕手那邊退
    [s - 0.5, key({
      root: [0.89, 0.965, 18.74], ...turned(-8, -20),
      footL: foot(0.89, 18.33, 0.06), heelL: 0.3, kneeL: [0.3, 0.8, 18.55],
    }, { reachC: [[0.16, 0.12, 0.32], [-0.5, 0.7, -0.5], 126, 85], look: [29, 4, -6] })],
    // 跨步：前腳低低地往投手那邊移，屁股跟著往前；手、肩膀留在後面
    [s - 0.33, key({
      root: [0.89, 0.945, 18.64], ...turned(-14, -25),
      footL: foot(0.87, 18.1, 0.07), footYawL: B_YAW - 0.3, heelL: 0.35, kneeL: [0.25, 0.8, 18.15],
    }, { reachC: [[0.17, 0.14, 0.31], [-0.55, 0.65, -0.52], 127, 82], look: [31, 6, -7] })],
    // 前腳腳尖著地
    [s - 0.2, key({
      root: [0.89, 0.895, 18.545], ...turned(-10, -26),
      footL: onToes(...strideBall, STRIDE_YAW, 0.25), footYawL: STRIDE_YAW, heelL: 0.25, kneeL: [0.3, 0.8, 17.85],
    }, { reachC: [[0.18, 0.15, 0.3], [-0.58, 0.62, -0.53], 128, 80], look: [33, 9, -8] })],
    // 前腳著地：兩腳張開約 1 公尺、骨盆往下沉；骨盆開始往投手轉，肩膀還關著（扭開 20 度）；
    // 雙手在後肩後面，球棒 45 度斜過頭盔
    [s - 0.17, key({
      root: [0.9, 0.895, 18.53], ...turned(-4, -24),
      footL: foot(...STRIDE), heelL: 0,
    }, { reachC: [[0.18, 0.15, 0.3], [-0.58, 0.62, -0.53], 128, 78], look: [34, 12, -9] })],
    // 開始下揮：骨盆很快地轉開，上身還關著；後手肘往下掉、雙手往下，球棒立起來、往後倒；後腳跟開始抬
    [s - 0.11, key({
      root: [0.92, 0.89, 18.49], ...turned(17, -12), lean: 0.26, side: 0.08, tilt: -0.05,
      ...back(BACK_YAW - 0.05, 0.15), kneeR: [0.4, 0.6, 18.8], kneeL: [0.4, 0.75, 17.8],
      elbowR: [0.85, 1.0, 18.95], elbowL: [0.55, 1.0, 18.5],
    }, { reach: [[0.15, 0.02, 0.3], batDir(65, -150), 126, 68], look: [41, 15, -14] })],
    // 球棒在身體後面放平：棒頭指著捕手，握把底端朝著球；後手肘收到腰側；後膝往前往下壓
    [s - 0.06, key({
      root: [0.94, 0.888, 18.45], ...turned(42, 12), lean: 0.18, side: 0.22, tilt: -0.1,
      ...back(B_YAW - 0.02, 0.45, 0.03), kneeR: [0.4, 0.5, 18.6], kneeL: [0.3, 0.7, 17.75],
      elbowR: [0.75, 0.85, 18.75], elbowL: [0.7, 0.95, 18.35],
    }, { reach: [[0.12, -0.04, 0.32], batDir(-2, -85), 110, 62], look: [45, 22, -20] })],
    // 棒頭甩進好球帶：從捕手那邊斜斜地往下、往本壘板繞過來；前臂快伸直了
    [s - 0.03, key({
      root: [0.95, 0.886, 18.42], ...turned(62, 42), lean: 0.08 + 0.5 * dLean, side: 0.35, tilt: -0.15,
      ...back(B_YAW - 0.06, 0.75, 0.06), kneeR: [0.5, 0.45, 18.6], kneeL: [0.4, 0.7, 17.7],
      elbowR: [0.7, 0.85, 18.65], elbowL: [0.9, 0.9, 18.4],
    }, { reach: [[0.05, -0.06, 0.45], batDir(-20, -45), 92, 42], look: [50, 30, -27] })],
    // 揮過好球帶（見 hitBody）；頭留在後面、往下看擊球點
    [s, key(hitBody, { stoop: HIT_LEAD, look: [52, 32, -31] })],
    // 後手臂跟著伸直，棒頭繞到前面；頭還停在擊球點
    [s + 0.03, key({
      root: [0.96, 0.885, 18.38], ...turned(78, 80), lean: -0.08 + 0.6 * dLean, side: 0.42, tilt: -0.2,
      ...back(B_YAW - 0.3, 1.02, 0.09), kneeR: [0.6, 0.38, 18.4],
      elbowR: [0.65, 0.85, 18.45], elbowL: [1.1, 0.85, 18.3],
    }, { reach: [[-0.02, -0.33, 0.5], batDir(-15, 45), 30, 18], look: [51, 31, -32] })],
    // 送出去：雙臂往投手那邊伸直，球棒跟手臂差不多一直線、指著投手（棒頭差不多平）；
    // 頭留在原地，上身往後仰（反 C 字）
    [s + 0.05, key({
      root: [0.96, 0.89, 18.37], ...turned(82, 92), lean: -0.16 + 0.3 * dLean, side: 0.35, tilt: -0.22,
      ...back(B_YAW - 0.55, 1.05, 0.1), kneeR: [0.65, 0.36, 18.3],
      elbowR: [0.6, 0.85, 18.3], elbowL: [1.1, 0.85, 18.2],
    }, { reach: [[-0.03, -0.32, 0.52], batDir(-5, 80), 14, 16], look: [48, 28, -31] })],
    [s + 0.08, key({
      root: [0.96, 0.89, 18.36], ...turned(86, 102), lean: -0.2 + 0.1 * dLean, side: 0.28, tilt: -0.22,
      ...back(B_YAW - 0.85, 1.08, 0.12), kneeR: [0.7, 0.36, 18.2],
    }, { reach: [[-0.08, -0.26, 0.5], batDir(3, 112), 14, 24], look: [40, 21, -26] })],
    // 上面的手翻過來，球棒往左邊、往上繞；前手肘開始彎
    [s + 0.1, key({
      root: [0.96, 0.89, 18.35], ...turned(88, 110), lean: -0.2, side: 0.22, tilt: -0.2,
      ...back(B_YAW - 1.0, 1.1, 0.13),
      elbowR: [0.6, 1.0, 18.1], elbowL: [1.15, 0.9, 18.2],
    }, { reach: [[-0.12, -0.2, 0.46], batDir(10, 140), 18, 40], look: [33, 16, -22] })],
    [s + 0.16, key({
      root: [0.955, 0.89, 18.34], ...turned(92, 122), lean: -0.16, side: 0.12, tilt: -0.15,
      ...back(-PI + 0.45, 1.1, 0.14), kneeR: [0.75, 0.38, 18.1],
      elbowR: [0.55, 1.1, 18.0], elbowL: [1.2, 0.95, 18.25],
    }, { reach: [[-0.18, -0.05, 0.38], batDir(25, 200), 40, 65], look: [20, 10, -15] })],
    [s + 0.22, key({
      root: [0.95, 0.895, 18.33], ...turned(94, 130), lean: -0.1, side: 0.05, tilt: -0.1,
      ...back(-PI + 0.3, 1.1, 0.15), kneeR: [0.8, 0.4, 18.1],
    }, { reach: [[-0.2, 0.05, 0.33], batDir(30, 240), 55, 85], look: [11, 6, -11] })],
    // 收棒：雙手在左肩前面、下巴的高度，球棒從左肩上面繞到背後；骨盆轉向投手，後腳鞋帶朝投手、後膝朝投手
    [s + 0.32, key({
      root: [0.95, 0.9, 18.32], ...turned(95, 135), lean: -0.04, side: -0.02, tilt: -0.05,
      ...back(-PI + 0.2, 1.1, 0.16), kneeR: [0.85, 0.4, 18.05], footYawL: FRONT_YAW_HIT - 0.05,
      elbowR: [0.55, 1.2, 18.1], elbowL: [1.25, 1.0, 18.35],
    }, { held: [[-0.08, 0.12, 0.33], [-0.45, 0.28, -0.85]], look: [5, 5, -6] }), true],
    [s + 0.6, {}, true],
    // 放鬆：球棒先從背後往上舉、回到左肩上面（直接拿到前面的話會穿過身體），身體開始轉回來
    [s + 0.85, key({
      root: [0.94, 0.91, 18.36], ...turned(75, 90), lean: 0.1, side: 0, tilt: 0,
      ...back(-PI + 0.4, 0.9, 0.15), kneeR: [0.8, 0.45, 18.2],
      elbowR: [0.6, 1.1, 18.1], elbowL: [1.2, 1.05, 18.4],
    }, { held: [[-0.1, 0.1, 0.33], [-0.25, 0.94, -0.2]], look: [10, 3, -3] })],
    // 身體轉回來一點，球棒從前面放下來；後腳往前收
    [s + 1.1, key({
      root: [0.93, 0.92, 18.42], ...turned(50, 50), lean: 0.15, side: 0, tilt: 0,
      footR: foot(0.86, 18.84), footYawR: B_YAW - 0.5, heelR: 0, kneeR: [0.5, 0.6, 18.7],
      elbowR: [0.85, 0.9, 18.8], elbowL: [1.0, 0.9, 18.2],
    }, { held: [[0.02, -0.22, 0.34], [-0.2, -0.6, 0.75]], look: [35, 5, -3] })],
    // 站好：雙手在腰前面拿著球棒，棒頭朝下
    [s + 1.6, key({
      root: [0.94, 1.0, 18.5], ...turned(31, 31), lean: 0.08,
      footL: foot(0.95, 18.15), footYawL: B_YAW - 0.35, kneeL: [0.45, 0.7, 18.0],
      elbowR: [1.05, 1.0, 18.7], elbowL: [1.05, 1.0, 18.3],
    }, { held: [[0.02, -0.25, 0.32], [0.05, -0.8, 0.6]], look: [40, 4, -2] }), true],
  ])
}

// ── 捕手（蹲在本壘後面，面向投手 -z） ───────────────────────────
const catcherBase: Pose = {
  root: [0.0, 0.56, 19.28], yaw: PI, lean: 0.42, side: 0, tilt: 0, twist: 0, headYaw: 0, headPitch: -0.2,
  handR: [-0.24, 0.6, 19.35], handUpR: [0, -1, 0], handFwdR: [1, 0, 0],
  handL: [0.05, 0.78, 18.74], handUpL: norm([0.1, 1, 0]), handFwdL: [0, 0, -1],
  elbowR: [-0.5, 0.8, 19.3], elbowL: [0.45, 0.6, 19.0],
  footR: foot(-0.3, 19.2), footL: foot(0.3, 19.2), footYawR: PI + 0.35, footYawL: PI - 0.35,
  kneeR: [-0.7, 0.6, 18.6], kneeL: [0.7, 0.6, 18.6],
}

/** 捕手：catchAt 是球進手套的時間，mitt 是接球的位置（手套的中心） */
export function catcherTrack(catchAt: number, mitt: V3): Key<Pose>[] {
  const m: V3 = [mitt[0], mitt[1], mitt[2]]
  const back: V3 = [mitt[0], mitt[1] - 0.02, mitt[2] + 0.06]
  return keys(catcherBase, [
    [0, {}],
    [catchAt - 0.5, {}, true],
    [catchAt - 0.04, { handL: m }],
    [catchAt + 0.05, { handL: back }, true], // 球進手套：往後頓一下
    [catchAt + 0.9, { handL: back }, true],
    [catchAt + 1.6, { handL: [0.1, 0.9, 18.85], root: [0.0, 0.62, 19.25], headPitch: -0.1 }, true],
  ])
}

// ── 主審（蹲在捕手後面、靠打者那一側，面向投手） ─────────────────
/**
 * 主審的蹲姿（slot）：蹲在捕手和打者中間的空隙後面，兩腳比肩膀寬、腳尖朝外，膝蓋往外彎到 70～80 度，
 * 屁股往後坐、上身往前傾，下巴大概在捕手頭盔頂端的高度（從捕手的頭上面看好球帶）；兩手撐在大腿上、膝蓋上面一點
 */
const UMP_CROUCH: Pose = {
  root: [0.27, 0.86, 19.84], yaw: PI, lean: 0.6, side: 0, tilt: 0.02, twist: 0, headYaw: 0, headPitch: -0.4,
  handR: [0, 0, 0], handUpR: [0, -1, 0], handFwdR: [0, 0, 1],
  handL: [0, 0, 0], handUpL: [0, -1, 0], handFwdL: [0, 0, 1],
  elbowR: [-0.4, 1.0, 19.72], elbowL: [0.95, 1.0, 19.72],
  footR: foot(-0.07, 19.88), footL: foot(0.6, 19.80), footYawR: PI + 0.35, footYawL: PI - 0.3,
  kneeR: [-0.55, 0.6, 19.02], kneeL: [1.1, 0.6, 19.02],
}
const umpBase: Pose = (() => {
  const sk = skeleton(UMP_CROUCH, UMP_BUILD)
  // 手掌貼在大腿上面（離髖關節 6 成的地方），手指朝膝蓋、往內側偏一點；掌心朝大腿。
  // 大腿在那裡的半徑約 9 公分（figure.ts 的腿），手掌厚 3 公分：手掌中心離大腿的中心線 12 公分
  const onThigh = (hip: V3, knee: V3, inward: V3): Pick<Pose, 'handR' | 'handUpR' | 'handFwdR'> => {
    const t = norm(sub(knee, hip))
    const top = norm(madd([0, 1, 0], t, -t[1])) // 大腿的上面
    const c = madd(madd(hip, t, 0.6 * UMP_BUILD.thigh), top, 0.12)
    return { handR: c, handUpR: norm(madd(t, inward, 0.35)), handFwdR: scale(top, -1) }
  }
  const r = onThigh(sk.hipR, sk.kneeR, [1, 0, 0])
  const l = onThigh(sk.hipL, sk.kneeL, [-1, 0, 0])
  return { ...UMP_CROUCH, ...r, handL: l.handR, handUpL: l.handUpR, handFwdL: l.handFwdR }
})()

/**
 * 主審：catchAt 之後站起來，右手握拳舉起來、再往右邊揮出去（好球！）。
 * 腳不動（站起來的時候兩腳還是張開的，膝蓋留一點彎：腿構不到的話腳會浮起來）
 */
export function umpTrack(catchAt: number): Key<Pose>[] {
  const c = catchAt
  return keys(umpBase, [
    [0, {}],
    [c + 0.15, {}, true],
    // 站起來：手離開大腿，垂在身體兩側
    [c + 0.45, {
      root: [0.26, 0.99, 19.85], lean: 0.12, headPitch: -0.05,
      handR: [0.02, 1.0, 19.80], handUpR: [0, -1, 0], handFwdR: [1, 0, 0], elbowR: [-0.2, 1.2, 20.02],
      handL: [0.52, 1.0, 19.80], handUpL: [0, -1, 0], handFwdL: [-1, 0, 0], elbowL: [0.75, 1.2, 20.02],
    }],
    // 右手舉起來握拳（手肘抬高）
    [c + 0.65, {
      root: [0.25, 1.0, 19.85], twist: 0.25, lean: 0.05,
      handR: [-0.1, 1.7, 19.72], handUpR: [0, 1, 0], handFwdR: [0, 0, -1], elbowR: [-0.45, 1.55, 19.82],
      handL: [0.5, 1.02, 19.74], handUpL: [0, -1, 0], elbowL: [0.75, 1.2, 19.82],
    }],
    // 往右邊揮出去：手臂幾乎伸直、拳頭跟肩膀差不多高，上身跟著往右轉
    [c + 0.82, {
      twist: -0.35, side: 0.1,
      handR: [-0.5, 1.47, 19.58], handUpR: norm([-1, 0.1, -0.3]), handFwdR: [0, 0, -1], elbowR: [-0.5, 1.2, 20.02],
    }, true],
    [c + 1.5, {}, true],
    [c + 2.1, {
      twist: 0, side: 0,
      handR: [0.0, 1.0, 19.77], handUpR: [0, -1, 0], handFwdR: [1, 0, 0], elbowR: [-0.3, 1.2, 20.02],
    }, true],
  ])
}
