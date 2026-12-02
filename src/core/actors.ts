/**
 * 場上的四個人：投手（右投）、打者（右打）、捕手、主審。每個人的動作是一串關鍵影格（core/anim.ts），
 * 時間用「比賽時間」w（秒，慢動作不影響），事件的時間點在 core/pitch.ts 的 Plan。
 *
 * 座標見 core/vec.ts：投手板前緣 z = 0、本壘板尖端 z = 18.44，x 往三壘那側（從中外野看是右邊）。
 */
import { keys, sample, type Key } from './anim'
import { groundY } from './field'
import type { Outfit, Pose } from './figure'
import { MAT } from './grid'
import { alive } from './idle'
import { norm, smooth, span, type V3 } from './vec'

const PI = Math.PI
const ANKLE = 0.08 // 腳踝離地多高
/** 站在 (x, z) 的腳踝位置（投手丘上會高一點） */
const foot = (x: number, z: number, lift = 0): V3 => [x, groundY(x, z) + ANKLE + lift, z]

// ── 外觀 ──────────────────────────────────────────────────────────
export const PITCHER_LOOK: Outfit = {
  jersey: MAT.JERSEY, pants: MAT.JERSEY, sleeve: MAT.NAVY, socks: MAT.NAVY,
  hat: 'cap', hatMat: MAT.NAVY, number: '18', gloveL: 'glove',
}
export const BATTER_LOOK: Outfit = {
  jersey: MAT.AWAY, pants: MAT.AWAY, sleeve: MAT.NAVY, socks: MAT.NAVY,
  hat: 'helmet', hatMat: MAT.HELMET, jerseyAlbedo: 0.62,
}
export const CATCHER_LOOK: Outfit = {
  jersey: MAT.JERSEY, pants: MAT.JERSEY, sleeve: MAT.NAVY, socks: MAT.NAVY,
  hat: 'mask', hatMat: MAT.GEAR, gloveL: 'mitt', chestGear: true,
}
export const UMP_LOOK: Outfit = {
  jersey: MAT.UMP, pants: MAT.UMP_PANTS, sleeve: MAT.UMP, socks: MAT.UMP_PANTS,
  hat: 'ump', hatMat: MAT.UMP, jerseyAlbedo: 0.55,
}

// ── 投手（右投，揮臂式 windup） ───────────────────────────────────
/** 投手的時間點（比賽時間，秒） */
export const P_NOD = 2.2 // 點頭（接受捕手的暗號）
export const P_DELIVERY = 7.0 // 開始投球動作
export const P_RELEASE_D = 1.9 // 開始後多久放球

/**
 * 看暗號的站姿：重心在右腳（骨盆右邊高、左膝彎一點），兩隻手放鬆垂在身體兩側，手肘微彎。
 * 人站著的時候從來不會左右對稱、關節也不會打直，對稱、打直就像機器人。
 */
const pitcherBase: Pose = {
  root: [0.035, 1.24, -0.08], yaw: 0.04, lean: 0.17, side: 0, tilt: 0.07, twist: -0.03, headYaw: 0.04, headPitch: -0.14,
  handR: [0.245, 1.13, 0.0], handUpR: norm([0.02, -1, 0.08]), handFwdR: norm([-1, 0, 0.15]),
  handL: [-0.235, 1.15, 0.12], handUpL: norm([0.05, -1, 0.35]), handFwdL: norm([1, 0, 0.2]),
  elbowR: [0.38, 1.4, -0.35], elbowL: [-0.42, 1.4, -0.3],
  footR: foot(0.17, -0.05), footL: foot(-0.18, -0.08), footYawR: 0.12, footYawL: -0.28,
  kneeR: [0.2, 0.8, 1], kneeL: [-0.28, 0.8, 1],
}
/** 拿球的右手藏在後腰：手指朝身體中間、掌心朝後（中外野的鏡頭看得到握法，打者看不到） */
const HAND_BEHIND: Partial<Pose> = {
  handR: [0.12, 1.3, -0.24], handUpR: norm([-1, 0.12, 0]), handFwdR: norm([0, -0.05, -1]), elbowR: [0.6, 1.45, -0.35],
  handL: [-0.24, 1.12, 0.16], handUpL: norm([0.1, -0.9, 0.5]), handFwdL: norm([1, 0, 0.1]),
  root: [0.02, 1.245, -0.08], tilt: 0.04,
}

function pitcherKeys(): Key<Pose>[] {
  const D = P_DELIVERY
  return keys(pitcherBase, [
    [0, {}],
    [P_NOD - 0.2, {}, true],
    [P_NOD, { headPitch: 0.06 }],
    [P_NOD + 0.25, { headPitch: -0.13 }, true],
    // 點完頭把球藏到後腰（S2 握球特寫在這之後開始）
    [P_NOD + 0.45, { handR: [0.25, 1.2, -0.12], handUpR: norm([-0.4, -0.8, -0.3]), handFwdR: norm([-0.6, 0, -0.8]) }],
    [P_NOD + 0.75, HAND_BEHIND, true],
    [D, {}, true],
    // 雙手在胸前合起來
    [D + 0.35, {
      lean: 0.06, root: [0, 1.27, -0.08],
      handR: [0.03, 1.55, 0.24], handUpR: norm([0, 0.5, 1]), handFwdR: [-1, 0, 0], elbowR: [0.6, 1.2, 0],
      handL: [-0.02, 1.58, 0.27], handUpL: norm([0.2, 0.8, 0.5]), handFwdL: [1, 0, 0], elbowL: [-0.6, 1.2, 0],
    }, true],
    // 左腳往後退一小步，重心往後
    [D + 0.65, { root: [0, 1.25, -0.16], footL: foot(-0.13, -0.36), lean: 0.02 }],
    // 右腳轉成跟投手板平行，身體轉成側面（左肩對著本壘）
    [D + 0.95, {
      root: [0.02, 1.27, -0.04], yaw: PI / 2 - 0.15, twist: 0.05, headYaw: -1.3,
      footR: foot(0.04, 0.03), footYawR: PI / 2, kneeR: [0.6, 0.8, 0],
      footL: foot(-0.06, -0.1, 0.12), footYawL: 0.6, kneeL: [0.7, 1.1, 0],
      handR: [0.24, 1.52, -0.02], handUpR: norm([0.3, 0.6, 0.6]), handFwdR: [0, 0, -1], elbowR: [0.1, 1.3, -0.6],
      handL: [0.27, 1.55, 0.03], handUpL: norm([0.4, 0.8, 0.2]), handFwdL: [0, 0, -1], elbowL: [0.1, 1.3, 0.5],
    }],
    // 抬腿到最高點
    [D + 1.3, {
      root: [0.0, 1.29, -0.02], yaw: PI / 2, twist: 0.15, lean: -0.04, headYaw: -1.45,
      footL: [0.2, 0.86, 0.03], footYawL: PI / 2 - 0.3, kneeL: [0.9, 1.3, 0.05],
    }, true],
    // 分手、往本壘跨步：右手往下往後擺，手套往本壘伸
    [D + 1.55, {
      root: [0.0, 1.15, 0.38], twist: 0.2, lean: 0.0,
      footR: foot(0.04, 0.03), kneeR: [0.6, 0.6, 0.4],
      footL: [-0.05, 0.52, 0.95], footYawL: 0.6, kneeL: [0.4, 1.0, 1.1],
      handR: [0.05, 1.18, -0.42], handUpR: norm([0.1, -1, -0.4]), handFwdR: norm([0.3, 0, -1]), elbowR: [0.3, 1.3, -0.4],
      handL: [0.18, 1.5, 0.6], handUpL: norm([0.3, 0.5, 1]), handFwdL: [1, 0, 0], elbowL: [0.5, 1.2, 0.5],
    }],
    // 踏步落地：手臂舉到最高（high cocked），髖開始往本壘轉，肩膀還關著
    [D + 1.75, {
      root: [0.0, 1.0, 0.95], yaw: 1.2, twist: 0.42, lean: 0.05, side: 0.05, headYaw: -1.5, headPitch: -0.05,
      footL: foot(-0.18, 1.65), footYawL: 0.15, kneeL: [-0.1, 0.9, 2.6],
      footR: foot(0.06, 0.08, 0.04), footYawR: PI / 2 - 0.2, kneeR: [0.6, 0.55, 0.7],
      handR: [0.07, 1.82, 0.5], handUpR: norm([0, 0.9, -0.4]), handFwdR: norm([0.3, 0, -1]), elbowR: [0.1, 1.42, 0.3],
      handL: [0.2, 1.5, 1.5], handUpL: norm([0.3, 0.3, 1]), handFwdL: [1, 0, 0], elbowL: [0.5, 1.3, 1.2],
    }],
    // 手臂往後倒到底（最大外旋）：肩膀轉向本壘，上身往手套那側傾
    [D + 1.83, {
      root: [-0.02, 0.98, 1.15], yaw: 0.6, twist: 0.4, lean: 0.18, side: -0.22, headYaw: -0.95, headPitch: -0.15,
      footR: foot(0.08, 0.15, 0.08), footYawR: 1.2, kneeR: [0.4, 0.5, 1.2],
      handR: [0.32, 1.72, 0.8], handUpR: norm([0.3, 0.25, -1]), handFwdR: norm([0.2, 1, 0.2]), elbowR: [0.7, 1.55, 0.9],
      handL: [-0.12, 1.42, 1.4], handUpL: norm([0, 1, 0.3]), handFwdL: [1, 0, 0.2], elbowL: [-0.3, 1.2, 1.3],
    }],
    // 放球：上身正對本壘、往前彎，手在頭的右前方
    [D + P_RELEASE_D, {
      root: [-0.03, 0.97, 1.3], yaw: 0.15, twist: -0.1, lean: 0.55, side: -0.35, headYaw: 0.05, headPitch: -0.45,
      footR: foot(0.12, 0.35, 0.1), footYawR: 1.0, kneeR: [0.2, 0.6, 1.2],
      handR: [0.32, 1.82, 1.84], handUpR: norm([0.35, 0.9, 0.25]), handFwdR: norm([0, -0.1, 1]), elbowR: [0.6, 1.4, 1.3],
      handL: [-0.28, 1.25, 1.55], handUpL: [0, 1, 0], handFwdL: [1, 0, 0], elbowL: [-0.5, 1.1, 1.3],
    }],
    // 跟進：手臂甩過身體，到左膝外側，手腕轉出去
    [D + 2.05, {
      root: [-0.05, 0.92, 1.42], yaw: -0.15, twist: -0.1, lean: 0.95, side: -0.1, headYaw: 0, headPitch: -0.8,
      footR: [0.1, 0.55, 1.0], footYawR: 0.6, kneeR: [0.1, 0.9, 2.2],
      handR: [-0.42, 0.85, 1.9], handUpR: norm([-0.5, -0.7, 0.4]), handFwdR: norm([0.4, -0.2, -1]), elbowR: [0.2, 1.0, 2.2],
      handL: [-0.35, 1.15, 1.35], elbowL: [-0.6, 1.0, 1.2],
    }],
    // 守備位置：雙腳站好、手套舉在前面
    [D + 2.6, {
      root: [0.02, 1.05, 1.62], yaw: 0, twist: 0, lean: 0.35, side: 0, headPitch: -0.3,
      footR: foot(0.26, 1.75), footYawR: 0.3, kneeR: [0.5, 0.6, 2.5],
      footL: foot(-0.2, 1.65), footYawL: -0.2, kneeL: [-0.5, 0.6, 2.5],
      handR: [0.16, 1.18, 1.95], handUpR: norm([0, 0.6, 1]), handFwdR: [-1, 0, 0], elbowR: [0.5, 1.0, 1.7],
      handL: [-0.12, 1.22, 1.98], handUpL: norm([0, 0.8, 0.6]), handFwdL: [0, 0, 1], elbowL: [-0.5, 1.0, 1.7],
    }, true],
  ])
}
const PITCHER_KEYS = pitcherKeys()

export function pitcherPose(w: number): Pose {
  // 站著的時候會呼吸、重心慢慢換；開始投球動作就關掉，投完、站回守備位置再慢慢恢復
  const D = P_DELIVERY
  const a = 1 - smooth(span(w, D - 0.15, D + 0.2)) + smooth(span(w, D + 2.7, D + 3.4))
  return alive(sample(PITCHER_KEYS, w), w, 1, a)
}

// ── 打者（右打，站在三壘那側的打擊區，面向 -x） ─────────────────
const B_YAW = -PI / 2
const batterBase: Pose & { bat: V3; batUp: V3 } = {
  root: [0.8, 0.95, 18.24], yaw: B_YAW, lean: 0.32, side: 0, tilt: 0.03, twist: 0.12, headYaw: -1.2, headPitch: -0.15,
  handR: [0.76, 1.52, 18.5], handUpR: norm([0, 0, -1]), handFwdR: [-1, 0, 0],
  handL: [0.77, 1.46, 18.47], handUpL: norm([0, 0, -1]), handFwdL: [1, 0, 0],
  elbowR: [1.1, 1.2, 18.75], elbowL: [0.7, 1.1, 18.0],
  footR: foot(0.86, 18.6), footL: foot(0.84, 17.92), footYawR: -PI / 2 + 0.1, footYawL: -PI / 2 - 0.35,
  kneeR: [0.4, 0.6, 18.7], kneeL: [0.4, 0.6, 17.7],
  bat: [0.765, 1.47, 18.49], // 球棒握把底端（knob）
  batUp: norm([0.12, 0.85, 0.5]), // 球棒往哪個方向伸
}
export type BatterPose = typeof batterBase

/** 打者的動作：swing 是球過本壘板的比賽時間；batY 是球棒揮過好球帶時的高度（揮空：比球高一截） */
export function batterTrack(swing: number, batY: number): Key<BatterPose>[] {
  const s = swing
  const hy = batY + 0.05 // 雙手比球棒低一點點
  return keys(batterBase, [
    [0, {}],
    [s - 0.9, {}, true],
    // 準備：球棒輕輕晃一下
    [s - 0.6, { batUp: norm([0.2, 0.9, 0.35]) }],
    // 引棒：雙手往後、前腳稍微抬起來
    [s - 0.36, {
      root: [0.82, 0.95, 18.3], handR: [0.8, 1.52, 18.62], handL: [0.81, 1.46, 18.59], bat: [0.805, 1.47, 18.61],
      batUp: norm([0.05, 0.75, 0.66]), footL: foot(0.83, 17.98, 0.07), twist: 0.22,
    }],
    // 跨步落地，髖開始轉
    [s - 0.19, {
      root: [0.8, 0.92, 18.16], yaw: B_YAW - 0.25, twist: 0.45, footL: foot(0.8, 17.74), footYawL: -PI / 2 - 0.6,
      handR: [0.8, 1.45, 18.55], handL: [0.81, 1.39, 18.52], bat: [0.805, 1.4, 18.54], batUp: norm([0.2, 0.7, 0.68]),
    }],
    // 球棒落後在身體後面，雙手往前帶
    [s - 0.08, {
      root: [0.78, 0.9, 18.1], yaw: B_YAW - 0.75, twist: 0.35, lean: 0.25, headYaw: -0.6,
      handR: [0.62, hy + 0.12, 18.32], handL: [0.62, hy + 0.08, 18.28], bat: [0.62, hy + 0.06, 18.3], batUp: norm([0.35, 0.25, 0.9]),
      footR: foot(0.86, 18.6, 0.02), footYawR: -PI / 2 - 0.4,
    }],
    // 揮過好球帶（揮空）
    [s, {
      root: [0.76, 0.9, 18.05], yaw: B_YAW - 1.25, twist: -0.1, lean: 0.3, headYaw: -0.15, headPitch: -0.2,
      handR: [0.46, hy, 18.0], handL: [0.48, hy - 0.03, 18.04], bat: [0.49, hy - 0.04, 18.05], batUp: norm([-0.92, 0.02, -0.38]),
      footR: foot(0.88, 18.55, 0.05), footYawR: -PI + 0.6, kneeR: [0.2, 0.5, 18.2],
    }],
    // 收棒：球棒繞到左肩後面
    [s + 0.14, {
      yaw: B_YAW - 1.5, twist: -0.4, lean: 0.2, headYaw: 0.2,
      handR: [0.38, hy + 0.35, 17.82], handL: [0.4, hy + 0.32, 17.86], bat: [0.41, hy + 0.3, 17.86], batUp: norm([-0.3, 0.45, 0.85]),
    }],
    [s + 0.4, {
      root: [0.75, 0.95, 18.05], yaw: B_YAW - 1.6, twist: -0.5, lean: 0.12,
      handR: [0.55, 1.62, 17.92], handL: [0.57, 1.58, 17.95], bat: [0.58, 1.56, 17.96], batUp: norm([0.7, -0.15, 0.7]),
    }, true],
    // 放鬆：球棒垂下來
    [s + 1.4, {
      root: [0.82, 1.0, 18.1], yaw: B_YAW - 0.6, twist: 0, lean: 0.1, headYaw: -0.3, headPitch: 0,
      handR: [0.75, 1.0, 17.98], handL: [0.75, 1.0, 17.98], bat: [0.75, 0.98, 17.98], batUp: norm([-0.3, -0.85, 0.1]),
      footR: foot(0.9, 18.45), footYawR: -PI / 2 - 0.3,
      elbowR: [1.0, 1.0, 18.2], elbowL: [0.9, 1.0, 17.8],
    }, true],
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
const umpBase: Pose = {
  root: [0.26, 0.98, 20.02], yaw: PI, lean: 0.62, side: 0, tilt: 0.02, twist: 0, headYaw: 0, headPitch: -0.45,
  handR: [0.02, 0.78, 19.72], handUpR: [0, -1, 0], handFwdR: [0, 0, 1],
  handL: [0.5, 0.78, 19.72], handUpL: [0, -1, 0], handFwdL: [0, 0, 1],
  elbowR: [-0.2, 1.0, 20.1], elbowL: [0.7, 1.0, 20.1],
  footR: foot(0.02, 20.05), footL: foot(0.55, 20.12), footYawR: PI + 0.3, footYawL: PI - 0.3,
  kneeR: [-0.3, 0.6, 19.3], kneeL: [0.8, 0.6, 19.3],
}

/** 主審：catchAt 之後站起來，右手握拳往側邊揮出去（好球！） */
export function umpTrack(catchAt: number): Key<Pose>[] {
  const c = catchAt
  return keys(umpBase, [
    [0, {}],
    [c + 0.15, {}, true],
    // 站起來
    [c + 0.45, { root: [0.24, 1.16, 20.08], lean: 0.12, headPitch: -0.05 }],
    // 右手舉起來握拳（手肘抬高）
    [c + 0.65, {
      root: [0.22, 1.2, 20.08], twist: 0.25, lean: 0.05,
      handR: [-0.12, 1.72, 19.98], handUpR: [0, 1, 0], handFwdR: [0, 0, -1], elbowR: [-0.45, 1.55, 20.1],
      handL: [0.4, 1.0, 19.95], handUpL: [0, -1, 0], elbowL: [0.7, 1.2, 20.1],
    }],
    // 揮出去
    [c + 0.82, {
      twist: -0.35, side: 0.1,
      handR: [-0.58, 1.5, 19.8], handUpR: norm([-1, 0.1, -0.3]), handFwdR: [0, 0, -1], elbowR: [-0.5, 1.2, 20.3],
      footR: foot(-0.08, 20.0),
    }, true],
    [c + 1.5, {}, true],
    [c + 2.1, {
      twist: 0, side: 0,
      handR: [0.0, 1.0, 19.95], handUpR: [0, -1, 0], handFwdR: [1, 0, 0], elbowR: [-0.3, 1.2, 20.2],
    }, true],
  ])
}
