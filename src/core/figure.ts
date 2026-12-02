/**
 * 人：骨架（姿勢）→ 一堆基本形狀。
 *
 * 姿勢只給「骨盆在哪、身體朝哪、手和腳在哪」，手肘、膝蓋用兩節的 IK（反向運動）算出來，
 * 再給一個「手肘、膝蓋大概往哪邊彎」的點。這樣寫投球動作只要想手、腳要經過哪裡，比一個一個關節轉角度好調。
 *
 * 遠的人手是一個橢球；投球的手在特寫時換成有五根手指的手（core/hand.ts，由畫面決定什麼時候換）。
 *
 * 身體（軀幹、脖子、手臂、腿）的形狀用 core/blend.ts 平滑地接起來：肩膀、腰、大腿根、膝蓋、手肘不會一節一節的。
 * 帽子、手、手套、鞋子是掛在身上的一般形狀，輪廓清楚就好。
 */
import { Blend } from './blend'
import { MAT } from './grid'
import { Prim, SHADE } from './prims'
import {
  add, basisFrom, cross, dot, len, madd, norm, rotateBasis, scale, sub, toLocal, toWorld, yawBasis,
  type Basis, type V3,
} from './vec'

export interface Pose {
  root: V3 // 骨盆中心
  yaw: number // 骨盆朝向（0 = 面向本壘 +z，π/2 = 面向 +x 三壘那側）
  lean: number // 上身往前彎（弧度）
  side: number // 上身往右側彎
  tilt: number // 骨盆右邊抬高多少（重心放在右腳）；肩膀會自動往反方向斜一點
  twist: number // 肩膀相對骨盆再轉多少
  headYaw: number // 頭相對上身轉多少（正的往右）
  headPitch: number // 低頭多少
  handR: V3 // 右手掌心的中心
  handL: V3
  /** 右手的方向：手指指向（handUpR）、掌心朝向（handFwdR）。特寫的手、遠處手的橢球都照它擺 */
  handUpR: V3
  handFwdR: V3
  handUpL: V3
  handFwdL: V3
  elbowR: V3 // 手肘大概往哪個點彎
  elbowL: V3
  footR: V3 // 腳踝
  footL: V3
  footYawR: number // 腳尖朝向
  footYawL: number
  kneeR: V3 // 膝蓋大概往哪個點彎
  kneeL: V3
}

/** 一個人的外觀 */
export interface Outfit {
  jersey: number // 上衣
  pants: number
  sleeve: number // 前臂（內衣的長袖或皮膚）
  socks: number // 長襪（highSocks 才看得到；不然是長褲蓋到鞋子）
  highSocks?: boolean
  hat: 'cap' | 'helmet' | 'mask' | 'ump'
  hatMat: number
  number?: string // 背號
  gloveL?: 'glove' | 'mitt' // 左手戴手套
  chestGear?: boolean // 捕手護胸、護腿
  jerseyAlbedo?: number
}

/** 身體的尺寸（公尺） */
export const BODY = {
  thigh: 0.46,
  shin: 0.45,
  upperArm: 0.3,
  foreArm: 0.27,
  hipW: 0.095,
  shoulderW: 0.195,
  spine: 0.5, // 骨盆中心到肩膀那條線
  neck: 0.11,
}

/** 兩節的 IK：從 a 出發、長 l1 + l2 去碰 target，中間的關節往 pole 那邊彎。回傳 [中間關節, 末端]（碰不到就伸直） */
export function ik(a: V3, target: V3, l1: number, l2: number, pole: V3): [V3, V3] {
  const d = sub(target, a)
  let dl = len(d)
  const axis = dl > 1e-6 ? scale(d, 1 / dl) : ([0, -1, 0] as V3)
  dl = Math.min(Math.max(dl, Math.abs(l1 - l2) + 1e-3), l1 + l2 - 1e-4)
  const end = madd(a, axis, dl)
  const x = (l1 * l1 - l2 * l2 + dl * dl) / (2 * dl)
  const h = Math.sqrt(Math.max(0, l1 * l1 - x * x))
  let pv = sub(pole, a)
  pv = madd(pv, axis, -dot(pv, axis))
  if (len(pv) < 1e-6) pv = cross(axis, Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])
  const mid = add(madd(a, axis, x), scale(norm(pv), h))
  return [mid, end]
}

/** 上身的方向：先轉 yaw，再往前彎 lean，再往右側彎 side */
export function torsoBasis(yaw: number, lean: number, side: number): Basis {
  let b = yawBasis(yaw)
  b = rotateBasis(b, b.x, lean)
  b = rotateBasis(b, b.z, -side)
  return b
}

/** 算好的骨架（給特寫的手、球棒接上去用） */
export interface Skeleton {
  pelvis: Basis
  chest: Basis
  head: Basis
  headC: V3
  shoulderR: V3
  shoulderL: V3
  elbowR: V3
  elbowL: V3
  wristR: V3
  wristL: V3
  hipR: V3
  hipL: V3
  kneeR: V3
  kneeL: V3
  ankleR: V3
  ankleL: V3
  handR: Basis
  handL: Basis
}

/** 掌心中心到手腕的距離（沿手指的反方向） */
export const PALM_TO_WRIST = 0.055

export function skeleton(p: Pose): Skeleton {
  const pelvis = torsoBasis(p.yaw, p.lean * 0.3, -p.tilt)
  // 骨盆一邊高，肩膀就往另一邊斜（站三七步的樣子）
  const side = p.side + p.tilt * 0.6
  const chest = torsoBasis(p.yaw + p.twist, p.lean, side)
  // 頭會自己擺正一點，不會跟著上身一起歪
  let head = rotateBasis(chest, chest.z, side * 0.6)
  head = rotateBasis(head, head.y, p.headYaw)
  head = rotateBasis(head, head.x, p.headPitch)
  const top = madd(p.root, chest.y, BODY.spine)
  // 肩關節在肩膀頂端下面幾公分（上臂根部的圓頭才不會從肩膀上凸出來）
  const shoulderR = madd(madd(top, chest.x, BODY.shoulderW), chest.y, -0.04)
  const shoulderL = madd(madd(top, chest.x, -BODY.shoulderW), chest.y, -0.04)
  const headC = madd(madd(top, chest.y, BODY.neck * 0.6), head.y, 0.12)
  // 手的座標軸：x 往小指那側、y 手指的方向、z 掌心朝向
  const hR = handAxes(p.handUpR, p.handFwdR, 1)
  const hL = handAxes(p.handUpL, p.handFwdL, -1)
  const wristTargetR = madd(p.handR, hR.y, -PALM_TO_WRIST)
  const wristTargetL = madd(p.handL, hL.y, -PALM_TO_WRIST)
  const [elbowR, wristR] = ik(shoulderR, wristTargetR, BODY.upperArm, BODY.foreArm, p.elbowR)
  const [elbowL, wristL] = ik(shoulderL, wristTargetL, BODY.upperArm, BODY.foreArm, p.elbowL)
  const hipR = madd(madd(p.root, pelvis.x, BODY.hipW), pelvis.y, -0.06)
  const hipL = madd(madd(p.root, pelvis.x, -BODY.hipW), pelvis.y, -0.06)
  const [kneeR, ankleR] = ik(hipR, p.footR, BODY.thigh, BODY.shin, p.kneeR)
  const [kneeL, ankleL] = ik(hipL, p.footL, BODY.thigh, BODY.shin, p.kneeL)
  return { pelvis, chest, head, headC, shoulderR, shoulderL, elbowR, elbowL, wristR, wristL, hipR, hipL, kneeR, kneeL, ankleR, ankleL, handR: hR, handL: hL }
}

/** 手的座標軸：y = 手指的方向，z = 掌心朝向，x 往小指那側（右手是 y × z 的方向，左手相反） */
export function handAxes(up: V3, fwd: V3, side: 1 | -1): Basis {
  const y = norm(up)
  const z0 = norm(madd(fwd, y, -dot(fwd, y)))
  const x = scale(norm(cross(y, z0)), side)
  return { x, y, z: z0 }
}

// ── 背號 ──────────────────────────────────────────────────────────
const DIGITS: Record<string, string[]> = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
}

/** 上衣背後的背號：胸部橢球的局部座標（單位球）背面那一塊畫數字 */
function numberTex(p: Prim, px: number, py: number, pz: number): void {
  const e = p.e
  const qx = px - p.cx
  const qy = py - p.cy
  const qz = pz - p.cz
  const lx = qx * e[0] + qy * e[1] + qz * e[2]
  const ly = qx * e[3] + qy * e[4] + qz * e[5]
  const lz = qx * e[6] + qy * e[7] + qz * e[8]
  if (lz > -0.35) return
  const text = p.data as string
  const cols = text.length * 4 - 1
  const u = (lx + 0.66) / 1.32 // 從背後看：投手的右手邊在畫面右邊
  const v = (0.57 - ly) / 0.97 // 骨盆上方 23～45 公分
  if (u < 0 || u >= 1 || v < 0 || v >= 1) return
  const c = Math.floor(u * cols)
  const r = Math.floor(v * 5)
  const d = Math.floor(c / 4)
  const cc = c % 4
  if (cc === 3) return
  const glyph = DIGITS[text[d]]
  if (glyph && glyph[r][cc] === '1') {
    // 深色的字配白球衣：ASCII 看得清楚主要靠明暗差，顏色是其次
    SHADE.k = 0.3
    SHADE.mat = MAT.NUMBER
  }
}

/** 胸前的護胸：捕手 */
function gearTex(_p: Prim, _px: number, _py: number, _pz: number): void {
  SHADE.mat = MAT.GEAR
  SHADE.k = 0.55
}

export interface BuildOpts {
  group: number // 這個人的 group 起點（每個部位再加 0～9）
  /** 不畫右手（特寫時換成有手指的手） */
  noHandR?: boolean
  /** 不畫左手（換成別的，例如捕手手套另外畫） */
  noHandL?: boolean
  /** 身體平滑地接起來：建好的 Blend 加到這裡。不給就是一節一節的硬接（比較快，比對用） */
  blends?: Blend[]
}

/**
 * 身體各處平滑接起來的半徑（公尺），越大接得越圓。
 * 同一條鏈裡才會融合：手臂跟胸口、左右大腿之間不融合，不然會黏成一片（腋下長蹼、褲襠連在一起）。
 */
export const K = {
  glute: 0.035, // 臀部 ↔ 骨盆
  waist: 0.065, // 腰 ↔ 骨盆、臀部
  chest: 0.08, // 胸 ↔ 腰
  trap: 0.065, // 斜方肌 ↔ 胸：脖子到肩膀那條斜線
  delt: 0.05, // 肩頭 ↔ 斜方肌、胸
  belt: 0.015, // 腰帶：小一點，保持一圈清楚的帶子
  neck: 0.04, // 脖子 ↔ 斜方肌、胸
  head: 0.02,
  ear: 0.008,
  nose: 0.006,
  shoulder: 0.035, // 上臂 ↔ 肩頭
  sleeve: 0.02, // 短袖 ↔ 上臂
  elbow: 0.03,
  hip: 0.05, // 大腿 ↔ 骨盆、臀部
  knee: 0.035,
  cuff: 0.025, // 褲管 ↔ 小腿
}

/** 姿勢 → 形狀（加到 out） */
export function buildFigure(pose: Pose, outfit: Outfit, opts: BuildOpts, out: Prim[]): Skeleton {
  const sk = skeleton(pose)
  const g = opts.group
  const G = { torso: g, head: g + 1, armR: g + 2, armL: g + 3, legR: g + 4, legL: g + 5, glove: g + 6 }
  const ja = outfit.jerseyAlbedo ?? 0.82
  const jersey = { mat: outfit.jersey, albedo: ja, group: G.torso }
  const pants = { mat: outfit.pants, albedo: outfit.pants === MAT.JERSEY ? 0.8 : 0.7, group: G.torso }
  const { pelvis, chest, head } = sk
  const bl = opts.blends ? new Blend(g) : null
  // 身體：平滑接起來的形狀
  const body = (p: Prim): Prim => {
    p.obj = g
    out.push(p)
    bl?.add(p)
    return p
  }
  // 掛在身上的東西（帽子、手、鞋子）：一般的形狀；obj 不同的話（手套）跟身體之間一定描邊
  const gear = (p: Prim, obj = g): Prim => {
    p.obj = obj
    out.push(p)
    return p
  }

  const belt = { mat: MAT.NAVY, albedo: 0.3, group: G.torso }

  // ── 身體：幾塊互相重疊的橢球，輪廓才有起伏（肩膀圓、腰收、臀部翹），不是一節一節的管子 ──
  // 每一塊都做得比較高、互相重疊很多：上下疊的蛋形會在交界變細，上面那塊的下半部朝下（暗）、下面那塊的上半部朝上（亮），
  // 就算平滑接起來還是一圈暗一圈亮。重疊多的話側面幾乎是直的，背後的亮暗才會連續
  // 骨盆、臀部（褲子）
  const pelvisP = body(Prim.ellipsoid(madd(pose.root, pelvis.y, -0.01), pelvis, [0.16, 0.15, 0.12], pants))
  const glutes = [1, -1].map((sd) => {
    const c = madd(madd(madd(pose.root, pelvis.x, 0.07 * sd), pelvis.z, -0.032), pelvis.y, -0.065)
    return body(Prim.ellipsoid(c, pelvis, [0.088, 0.095, 0.078], pants))
  })
  // 腰帶：跟腰差不多粗，只多一點點（一圈顏色，不是一個凸出來的圓盤）
  const beltP = body(Prim.ellipsoid(madd(pose.root, pelvis.y, 0.085), pelvis, [0.153, 0.018, 0.118], belt))
  // 腰：最粗的地方在腰帶那裡，往上接胸口、往下接骨盆；方向在骨盆和胸口中間
  const waistB = basisFrom(norm(add(chest.y, pelvis.y)), add(chest.z, pelvis.z))
  const waistP = body(Prim.ellipsoid(madd(madd(pose.root, pelvis.y, 0.04), chest.y, 0.06), waistB, [0.15, 0.17, 0.114], jersey))
  // 胸、背（背號畫在這塊）
  const chestC = madd(pose.root, chest.y, 0.32)
  const chestP = body(Prim.ellipsoid(chestC, chest, [0.188, 0.22, 0.124], { ...jersey, tex: outfit.number ? numberTex : null }))
  chestP.data = outfit.number ?? null
  // 上背、斜方肌：從脖子往兩邊緩緩斜下去，一直到肩頭（寬一點，不然到肩頭之前就掉下去，跟肩頭之間會有一個凹口）
  const trapP = body(Prim.ellipsoid(madd(madd(pose.root, chest.y, 0.45), chest.z, -0.012), chest, [0.23, 0.09, 0.105], jersey))
  // 肩頭（三角肌＋袖子）：圓的，頂端跟斜方肌的斜線差不多高
  const delts = [sk.shoulderR, sk.shoulderL].map((sh, k) =>
    body(Prim.sphere(madd(madd(sh, chest.y, -0.02), chest.x, k === 0 ? 0.012 : -0.012), 0.07, jersey)))
  if (outfit.chestGear) {
    gear(Prim.ellipsoid(madd(chestC, chest.z, 0.035), chest, [0.18, 0.24, 0.12], { mat: MAT.GEAR, albedo: 0.5, group: G.torso, tex: gearTex }))
  }

  // ── 脖子、頭 ──
  const skin = { mat: MAT.SKIN, albedo: 0.78, group: G.head }
  const neckA = madd(pose.root, chest.y, BODY.spine - 0.04)
  const neckB = madd(sk.headC, head.y, -0.075)
  const neckP = body(Prim.cone(neckA, neckB, 0.062, 0.052, { ...skin, albedo: 0.72 }))
  const headP = body(Prim.ellipsoid(sk.headC, head, [0.084, 0.108, 0.098], skin))
  // 鼻子（從側面看才知道臉朝哪）、耳朵（從背後看才像頭）
  const noseP = body(Prim.sphere(madd(madd(sk.headC, head.z, 0.098), head.y, -0.01), 0.018, skin))
  const ears = [1, -1].map((sd) =>
    body(Prim.ellipsoid(madd(madd(sk.headC, head.x, 0.082 * sd), head.y, -0.012), head, [0.014, 0.031, 0.022], { ...skin, albedo: 0.72 })))
  const hm = outfit.hatMat
  if (outfit.hat !== 'mask') {
    // 帽子、頭盔底下露出來的頭髮（後腦勺）
    gear(Prim.ellipsoid(madd(madd(sk.headC, head.z, -0.03), head.y, 0.005), head, [0.083, 0.08, 0.076], { mat: MAT.HAIR, albedo: 0.24, group: G.head }))
  }
  if (outfit.hat === 'cap' || outfit.hat === 'ump') {
    gear(Prim.ellipsoid(madd(sk.headC, head.y, 0.045), head, [0.096, 0.078, 0.106], { mat: hm, albedo: 0.42, group: G.head }))
    const brimB = rotateBasis(head, head.x, -0.12)
    gear(Prim.ellipsoid(madd(madd(sk.headC, head.y, 0.03), head.z, 0.11), brimB, [0.088, 0.011, 0.075], { mat: hm, albedo: 0.4, group: G.head }))
  }
  if (outfit.hat === 'helmet') {
    gear(Prim.ellipsoid(madd(sk.headC, head.y, 0.03), head, [0.118, 0.1, 0.128], { mat: hm, albedo: 0.6, gloss: 0.9, group: G.head }))
    const brimB = rotateBasis(head, head.x, -0.1)
    gear(Prim.ellipsoid(madd(madd(sk.headC, head.y, 0.0), head.z, 0.12), brimB, [0.09, 0.012, 0.055], { mat: hm, albedo: 0.55, gloss: 0.6, group: G.head }))
    // 護耳（右打者戴在左邊，面向投手那一側）
    gear(Prim.ellipsoid(madd(madd(sk.headC, head.x, -0.1), head.y, -0.03), head, [0.035, 0.07, 0.07], { mat: hm, albedo: 0.55, gloss: 0.7, group: G.head }))
  }
  if (outfit.hat === 'mask' || outfit.hat === 'ump') {
    // 捕手、裁判的面罩：臉前面一塊深色的
    if (outfit.hat === 'mask') {
      gear(Prim.ellipsoid(madd(sk.headC, head.y, 0.02), head, [0.11, 0.115, 0.115], { mat: hm, albedo: 0.38, gloss: 0.4, group: G.head }))
    }
    gear(Prim.ellipsoid(madd(madd(sk.headC, head.z, 0.085), head.y, -0.02), head, [0.085, 0.11, 0.05], { mat: MAT.GEAR, albedo: 0.3, group: G.head }))
  }

  // ── 手臂：上臂粗、往手腕慢慢變細；球衣短袖寬寬的蓋到上臂一半 ──
  const sleeve = { mat: outfit.sleeve, albedo: outfit.sleeve === MAT.SKIN ? 0.75 : 0.36 }
  const arm = (sh: V3, e: V3, w: V3, grp: number): Prim[] => [
    body(Prim.cone(sh, e, 0.054, 0.042, { ...sleeve, group: grp })),
    body(Prim.cone(madd(sh, sub(e, sh), 0.12), madd(sh, sub(e, sh), 0.55), 0.072, 0.066, { mat: outfit.jersey, albedo: ja, group: grp })),
    body(Prim.cone(e, w, 0.043, 0.03, { ...sleeve, group: grp })),
  ]
  const armR = arm(sk.shoulderR, sk.elbowR, sk.wristR, G.armR)
  const armL = arm(sk.shoulderL, sk.elbowL, sk.wristL, G.armL)
  if (!opts.noHandR) gear(simpleHand(pose.handR, sk.handR, G.armR))
  if (!opts.noHandL) {
    if (outfit.gloveL === 'glove') gear(glove(pose.handL, sk.handL, G.glove, 1), G.glove)
    else if (outfit.gloveL === 'mitt') gear(glove(pose.handL, sk.handL, G.glove, 1.18), G.glove)
    else gear(simpleHand(pose.handL, sk.handL, G.armL))
  }

  // ── 腿：寬鬆的長褲一路到鞋子，褲腳在鞋面上堆一點 ──
  const leg = (hp: V3, k: V3, a: V3, footYaw: number, grp: number): Prim[] => {
    const parts = [body(Prim.cone(hp, k, 0.09, 0.064, { ...pants, group: grp }))]
    if (outfit.highSocks) {
      parts.push(body(Prim.cone(k, a, 0.058, 0.042, { mat: outfit.socks, albedo: 0.4, group: grp })))
    } else {
      const cuff = madd(k, sub(a, k), 0.78)
      parts.push(body(Prim.cone(k, cuff, 0.063, 0.054, { ...pants, group: grp })))
      parts.push(body(Prim.cone(cuff, add(a, [0, -0.035, 0]), 0.054, 0.062, { ...pants, group: grp })))
    }
    if (outfit.chestGear) gear(Prim.cone(madd(k, sub(a, k), 0.05), madd(k, sub(a, k), 0.85), 0.075, 0.06, { mat: MAT.GEAR, albedo: 0.45, gloss: 0.3, group: grp }))
    const fb = yawBasis(footYaw)
    gear(Prim.ellipsoid(add(madd(a, fb.z, 0.065), [0, -0.035, 0]), fb, [0.05, 0.042, 0.13], { mat: MAT.SHOE, albedo: 0.35, gloss: 0.3, group: grp }))
    return parts
  }
  const legR = leg(sk.hipR, sk.kneeR, sk.ankleR, pose.footYawR, G.legR)
  const legL = leg(sk.hipL, sk.kneeL, sk.ankleL, pose.footYawL, G.legL)

  // ── 哪些形狀平滑地接在一起（同一條鏈裡依序融合；鏈和鏈之間只取最近的，不融合） ──
  if (bl && opts.blends) {
    const [gluteR, gluteL] = glutes
    const [deltR, deltL] = delts
    // 軀幹：骨盆 → 臀部 → 腰 → 胸 → 斜方肌 → 肩頭，最後才加腰帶（小半徑，帶子不會被融掉）
    bl.chain([pelvisP, gluteR, gluteL, waistP, chestP, trapP, deltR, deltL, beltP],
      [0, K.glute, K.glute, K.waist, K.chest, K.trap, K.delt, K.delt, K.belt])
    // 脖子、頭：從胸口、斜方肌長出來
    bl.chain([chestP, trapP, neckP, headP, ears[0], ears[1], noseP], [0, K.trap, K.neck, K.head, K.ear, K.ear, K.nose])
    // 手臂：從肩頭長出來（不跟胸口融合，不然腋下會長蹼）
    for (const [delt, [upper, short, fore]] of [[deltR, armR], [deltL, armL]] as [Prim, Prim[]][]) {
      bl.chain([delt, upper, short, fore], [0, K.shoulder, K.sleeve, K.elbow])
    }
    // 腿：從骨盆、同一邊的臀部長出來（左右腿不同鏈，不會黏在一起）
    for (const [glute, parts] of [[gluteR, legR], [gluteL, legL]] as [Prim, Prim[]][]) {
      bl.chain([pelvisP, glute, ...parts], [0, K.glute, K.hip, K.knee, K.cuff].slice(0, parts.length + 2))
    }
    opts.blends.push(bl.finalize())
  }
  return sk
}

/** 遠處的手：一個扁扁的橢球（掌心中心 c、手的方向 b） */
export function simpleHand(c: V3, b: Basis, group: number): Prim {
  return Prim.ellipsoid(madd(c, b.y, 0.02), b, [0.045, 0.085, 0.028], { mat: MAT.SKIN, albedo: 0.78, group })
}

/** 手套：比手大很多的扁橢球 */
export function glove(c: V3, b: Basis, group: number, size: number): Prim {
  return Prim.ellipsoid(madd(madd(c, b.y, 0.04 * size), b.z, 0.01), b, [0.085 * size, 0.135 * size, 0.055 * size], { mat: size > 1.1 ? MAT.MITT : MAT.GLOVE, albedo: 0.55, gloss: 0.15, group })
}

/** 世界座標的點換成骨架某個座標系的局部座標（除錯用） */
export const local = (b: Basis, o: V3, p: V3): V3 => toLocal(b, sub(p, o))
export const world = (b: Basis, o: V3, p: V3): V3 => add(o, toWorld(b, p))
