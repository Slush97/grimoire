import { Bone, Euler, Group, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { DANCES, type Dance } from './builtinCatalog';
import { solveTwoBoneIK, swingBetween } from './ik';
import { wrapTime, type Motion } from './motion';
import { bindRig, chain, DIGITS, lengths, Pose, SIDES, type Rig, type Role, type Side } from './rigMapping';

export { DANCES, type Dance } from './builtinCatalog';
const TAU = Math.PI * 2;
const rad = MathUtils.degToRad;
type Key = [number, number, number, number];

/** Periodic cubic Hermite interpolation, with time-weighted tangents at accents. */
function curve(t: number, period: number, keys: Key[]) {
  const k = keys.findIndex(key => key[0] > t);
  const b = k === -1 ? keys.length : k;
  const at = (i: number) => keys[(i + keys.length) % keys.length];
  const time = (i: number) => at(i)[0] + Math.floor(i / keys.length) * period;
  const dt = time(b) - time(b - 1);
  const f = (t - time(b - 1)) / dt;
  const value = (axis: number) => {
    const v = (i: number) => at(i)[axis];
    const slope = (i: number) => (v(i + 1) - v(i - 1)) / (time(i + 1) - time(i - 1));
    return MathUtils.lerp(v(b - 1), v(b), f * f * (3 - 2 * f))
      + dt * f * (1 - f) * ((1 - f) * slope(b - 1) - f * slope(b));
  };
  return new Vector3(value(1), value(2), value(3));
}

function pulse(t: number, center: number, radius: number) {
  return 1 - MathUtils.smoothstep(Math.abs(t - center), 0, radius);
}

// Count the new routines in eight beats. A preparation can start before beat
// zero and a landing can ring into the next pass through the same phrase.
function accent(b: number, center: number, radius: number, period = 8) {
  return pulse(wrapTime(b - center + period / 2, period), period / 2, radius);
}

function hold(b: number, start: number, end: number, ramp: number) {
  return MathUtils.smoothstep(b, start - ramp, start) * (1 - MathUtils.smoothstep(b, end, end + ramp));
}

function jump(dance: Dance, b: number) {
  if (dance === 'macarena') return 0.19 * accent(b, 7.3, 0.41);
  if (dance === 'taunt') return 0.12 * accent(b, 0.54, 0.32, 1);
  if (dance === 'cheer') return 0.32 * accent(b, 0.92, 0.6) + 0.24 * accent(b, 2.76, 0.52) + 0.36 * accent(b, 6.86, 0.64);
  return 0;
}

// A ratchet holds most of each beat. Interpolate the angle, not the wrist
// position, so the forearm stays at a right angle even between the stops.
function ratchet(b: number, stops: number[]) {
  const u = wrapTime(b, stops.length), i = Math.floor(u);
  return MathUtils.lerp(stops[i], stops[(i + 1) % stops.length], MathUtils.smoothstep(u - i, 0.03, 0.45));
}

function rotation(pitch: number, yaw: number, lean: number) {
  return new Quaternion().setFromEuler(new Euler(rad(pitch), rad(yaw), rad(lean), 'YXZ'));
}

/** Build a motion-only skeleton in leg lengths, with world-aligned bind axes.
 * Its proportions keep claps and crossed wrists together on wide and narrow
 * characters. None of the target's local rotations or helper branches are reused. */
export function danceRig(target: Rig) {
  const root = new Group(), bones = new Map<number, Bone>();
  for (const i of target.order) {
    const role = target.roleAt[i];
    if (!role || role === 'root') continue;
    let parent = target.parents[i];
    while (parent >= 0 && !bones.has(parent)) parent = target.parents[parent];
    const node = new Bone();
    node.name = role.replace(/^(thumb|index|middle|ring|pinky)(\d)_/, 'finger_$1_$2_');
    node.position.copy(target.bind.joints[i].world);
    if (parent >= 0) node.position.sub(target.bind.joints[parent].world);
    node.position.divideScalar(target.legLength);
    (bones.get(parent) ?? root).add(node);
    bones.set(i, node);
  }
  return bindRig(root);
}

function contact(dance: Dance, t: number, side: Side) {
  if (dance === 'shuffle') return wrapTime(t + (side === 'L' ? 0 : 0.4), 0.8) < 0.365;
  if (dance === 'groove') {
    const start = side === 'L' ? 0.89 : 1.39;
    return !(t > start && t < start + 0.42) && !(t > start + 1.51 && t < start + 1.89);
  }
  if (dance === 'hype') {
    const phase = wrapTime(t + (side === 'L' ? 0 : 1.6), 3.2);
    return !(phase > 0.25 && phase < 0.98) && !(t % 1.6 > 1.14 && t % 1.6 < 1.45);
  }
  return feet(dance, t, side === 'L' ? 1 : -1).planted;
}

/** A closed hem across the shins limits the forward kick. Check the actual
 * garment on both sides of the bind-pose midline. Open coats and capes keep
 * their full stride, even on a second skin for the same skeleton. */
function coveredShins(rig: Rig) {
  const [left, right] = rig.legs.map(leg => rig.bind.joints[leg.lower].world);
  const ankle = Math.max(...rig.legs.map(leg => rig.bind.joints[leg.end].world.y));
  const middle = (left.x + right.x) / 2;
  const count = [0, 0];
  for (let i = 0; i < rig.nodes.length; i++) {
    if (!/^(?:\$cloth_|skirt|dress|robe)/i.test(rig.nodes[i].name)) continue;
    const point = rig.bind.joints[i].world;
    if (point.y <= ankle || point.y >= Math.min(left.y, right.y) || point.z <= Math.max(left.z, right.z)
      || Math.abs(point.x - middle) > Math.abs(left.x - right.x) * 0.5) continue;
    count[point.x < middle ? 1 : 0]++;
  }
  return count.every(n => n >= 3);
}

const grooveWeight: Key[] = [
  [0, -0.04, -0.053, 0], [0.21, 0.048, -0.104, 0.034], [0.47, 0.065, -0.044, 0],
  [0.72, -0.045, -0.102, 0.028], [0.99, -0.11, -0.047, -0.03],
  [1.3, 0.105, -0.123, 0.012], [1.53, 0.116, -0.055, -0.022], [1.8, -0.11, -0.12, 0.015],
  [2.06, -0.052, -0.045, 0], [2.27, 0.093, -0.135, 0.022], [2.54, 0.106, -0.067, 0.004],
  [2.79, -0.094, -0.122, 0.035], [3.04, -0.12, -0.055, 0], [3.26, 0.085, -0.09, 0.042],
  [3.54, 0.11, -0.057, 0.003], [3.76, -0.065, -0.099, 0.03],
];

function bodyMotion(dance: Dance, t: number) {
  const phase = TAU * t / DANCES[dance].duration;
  const b = 8 * t / DANCES[dance].duration;
  const sway = Math.sin(phase * 4), beat = Math.cos(phase * 8);
  const shift = new Vector3();
  let hips: Quaternion, chest: Quaternion, head: Quaternion;
  switch (dance) {
    case 'groove': {
      shift.copy(curve(t, 4, grooveWeight));
      const point = pulse(t, 3.27, 0.3) - pulse(t, 3.73, 0.27);
      hips = rotation(2 - beat * 2, -11 * sway, 38 * shift.x);
      chest = rotation(7 - beat * 5, 15 * sway + 22 * point, -53 * shift.x);
      head = rotation(2 - 6 * Math.cos(phase * 8 - 0.7), 5 * sway + 33 * point, -3 * sway);
      break;
    }
    case 'floss': {
      const counter = Math.cos(phase * 3 - 0.27);
      const whip = Math.sin(phase * 3);
      shift.set(-0.166 * counter, -0.105 + 0.038 * Math.cos(phase * 6), 0.022 * whip);
      hips = rotation(-3, 16 * whip, -9 * counter);
      chest = rotation(5, -15 * whip, 10 * counter);
      head = rotation(-1 + 4 * Math.sin(phase * 6 - 0.3), -9 * whip, 5 * counter);
      break;
    }
    case 'shuffle': {
      const step = Math.sin(phase * 4 + 0.45);
      shift.set(0.097 * step + 0.05 * Math.sin(phase), -0.095 - 0.056 * Math.cos(phase * 8 - 1.4), 0.035 * beat);
      hips = rotation(3, 17 * step, 7 * step);
      chest = rotation(12 + 4 * beat, -21 * step, -8 * step);
      head = rotation(4 - 6 * Math.sin(phase * 8), -6 * step, 3 * step);
      break;
    }
    case 'hype': {
      const u = t % 1.6, sign = t < 1.6 ? 1 : -1;
      const kick = pulse(u, 0.61, 0.5), jump = pulse(u, 1.295, 0.205);
      // The landing and windup straddle the half-cycle. Carry their tails
      // across the seam instead of snapping between two different crouches.
      const crouch = pulse(u, 0.18, 0.23) + pulse(u, 1.78, 0.23) + pulse(u, 1.02, 0.145)
        + pulse(u, 1.52, 0.13) + pulse(u, -0.08, 0.13);
      shift.set(-sign * kick * 0.14, -0.065 - 0.146 * crouch + 0.31 * jump + 0.038 * kick, 0.015 * kick - 0.072 * crouch);
      hips = rotation(-7 * kick, -15 * sign * kick, -9 * sign * kick);
      chest = rotation(4 + 21 * crouch - 13 * kick - 12 * jump, 19 * sign * kick, 6 * sign * kick);
      head = rotation(9 * crouch - 12 * jump, 9 * sign * kick, -4 * sign * kick);
      break;
    }
    case 'pose':
      shift.set(0.014 * Math.sin(phase), -0.045 + 0.007 * Math.cos(phase), 0);
      hips = rotation(0, -4, 1);
      chest = rotation(2 * Math.sin(phase), 4, -1);
      head = rotation(Math.cos(phase), 0, 0);
      break;
    case 'chicken': {
      const squat = hold(b, 4.35, 5.56, 0.58);
      const wiggle = Math.sin(phase * 8), peck = Math.sin(phase * 16 - 0.4);
      const dip = 0.5 - 0.5 * beat;
      shift.set(0.068 * sway + 0.118 * wiggle * squat, -0.058 - 0.068 * dip - 0.23 * squat, -0.115 * squat);
      hips = rotation(5 + 12 * squat, -9 * sway - 17 * wiggle * squat, 6 * sway + 10 * wiggle * squat);
      chest = rotation(8 + 6 * dip + 17 * squat, 12 * sway + 11 * wiggle * squat, -7 * sway - 6 * wiggle * squat);
      head = rotation(2 + 6 * peck + 7 * dip, 15 * sway, 6 * Math.sin(phase * 4 - 0.56));
      break;
    }
    case 'macarena': {
      const shimmy = hold(b, 5.62, 6.72, 0.45);
      const swing = sway + shimmy * (1.6 * Math.sin(phase * 8) - sway);
      const bend = accent(b, 6.81, 0.43) + accent(b, 7.82, 0.32);
      const hop = jump(dance, b);
      shift.set(0.096 * swing, -0.09 + 0.032 * beat - 0.114 * bend + hop, -0.05 * bend);
      hips = rotation(2 + 7 * bend, -15 * swing + 62 * hop, 9 * swing);
      chest = rotation(4 - 3 * beat + 11 * bend - 54 * hop, 13 * sway - 10 * shimmy, -7 * swing);
      head = rotation(1 - 5 * Math.cos(phase * 8 - 0.65) - 40 * hop, 10 * sway, 4 * swing);
      break;
    }
    case 'disco': {
      const dip = 0.5 - 0.5 * sway;
      const point = Math.sin(phase) * 0.62 + Math.sin(phase * 3) * 0.38;
      const swing = Math.sin(phase * 4 - 0.42) * point;
      shift.set(0.17 * swing, -0.072 - 0.147 * dip, -0.044 * dip);
      hips = rotation(1 + 6 * dip, 18 * swing, 11 * swing);
      chest = rotation(-7 + 26 * dip, -29 * swing, 15 * swing);
      head = rotation(-13 + 32 * dip + 4 * beat, -33 * swing, 9 * swing);
      break;
    }
    case 'robot': {
      const stride = ratchet(b, [1, -1]);
      const turn = ratchet(b - 0.09, [0, 27, 27, 0, -30, -30, 0, 0]);
      const look = ratchet(b + 0.32, [0, 36, 0, -16, -39, 0, 21, 0]);
      const pop = accent(b, 0.38, 0.17, 1);
      shift.set(0.108 * stride, -0.102 + 0.036 * pop - 0.036 * beat, 0.022 * pop);
      hips = rotation(0, -6 * stride, -4 * stride);
      chest = rotation(3 - 6 * pop, turn, 6 * stride);
      head = rotation(ratchet(b - 0.4, [0, 14, -6, 0]), look, ratchet(b, [0, 0, -12, 0, 0, 13, 0, 0]));
      break;
    }
    case 'taunt': {
      const hop = jump(dance, b);
      const cock = Math.sin(phase * 4 - 0.29);
      shift.set(-0.148 * cock, -0.071 - 0.104 * accent(b, 0.035, 0.3, 1) + hop, -0.042 * beat);
      hips = rotation(-3, -12 * cock, 11 * cock);
      chest = rotation(-4 + 9 * beat, 12 * cock, -12 * cock);
      head = rotation(-3 + 8 * Math.cos(phase * 8 - 0.44), 8 * cock, -9 * cock);
      break;
    }
    case 'trex': {
      const stride = Math.sin(phase * 2);
      const slam = accent(b, 1.82, 0.36, 2), rise = accent(b, 0.9, 0.72, 2);
      const sniff = accent(b, 3.08, 0.38) + accent(b, 3.74, 0.28);
      shift.set(-0.148 * stride, -0.18 + 0.078 * rise - 0.125 * slam, -0.068 + 0.05 * slam);
      hips = rotation(8, 15 * stride, -8 * stride);
      chest = rotation(35 - 9 * rise + 12 * slam, -16 * stride, 8 * stride);
      head = rotation(11 + 17 * accent(b, 1.98, 0.38, 2) - 18 * sniff, 25 * Math.sin(phase - 0.3) - 12 * stride, 12 * stride);
      break;
    }
    case 'zombie': {
      const lurch = accent(b, 1.88, 0.91, 4), trail = accent(b, 2.97, 0.65, 4);
      const shamble = Math.sin(phase * 2 - 0.31);
      shift.set(0.106 * shamble, -0.118 - 0.113 * lurch + 0.038 * trail, -0.043 + 0.135 * lurch);
      hips = rotation(7, -12 * shamble, 6 * shamble);
      chest = rotation(14 + 19 * lurch - 5 * trail, 18 * shamble, -13 + 8 * shamble);
      head = rotation(6 + 18 * accent(b, 2.23, 0.84, 4), -14 + 18 * Math.cos(phase), -24 - 10 * Math.sin(phase * 2 - 1));
      break;
    }
    case 'flex': {
      const flex = hold(b, 1.65, 3.07, 0.78), side = hold(b, 4.28, 5.02, 0.91);
      const point = hold(b, 6.23, 7.22, 0.76), nod = accent(b, 6.82, 0.36);
      const brace = accent(b, 0.77, 0.64) + accent(b, 3.74, 0.5) + accent(b, 5.67, 0.42);
      shift.set(0.082 * side - 0.085 * point, -0.104 + 0.037 * flex - 0.084 * brace, -0.03 * brace + 0.044 * point);
      hips = rotation(0, 23 * side + 13 * point, 4 * side + 4 * point);
      chest = rotation(-3 - 9 * flex + 15 * brace + 7 * point - 4 * beat * flex, 54 * side + 21 * point, -7 * side - 5 * point);
      head = rotation(-7 - 9 * flex - 4 * side + 22 * nod + 6 * brace, 9 * side + 8 * point, 6 * side + 6 * point);
      break;
    }
    case 'airguitar': {
      const rock = Math.sin(phase * 2), hit = Math.sin(phase * 4 - 0.65);
      const solo = accent(b, 5.9, 1.62);
      shift.set(-0.155 * rock, -0.246 + 0.07 * hit + 0.075 * solo, -0.075 - 0.027 * hit);
      hips = rotation(4 - 4 * hit, -19 + 9 * rock, -8 * rock);
      chest = rotation(20 - 11 * hit - 24 * solo, 6 - 15 * rock, 12 + 7 * rock - 12 * solo);
      head = rotation(13 - 27 * Math.sin(phase * 4 - 1.21) - 19 * solo, 16 + 18 * rock, 9 * hit);
      break;
    }
    case 'cheer': {
      const air = jump(dance, b);
      const bend = accent(b, 0.23, 0.36) + accent(b, 1.65, 0.38) + accent(b, 2.12, 0.32)
        + accent(b, 3.38, 0.34) + accent(b, 6.13, 0.44) + accent(b, 7.66, 0.32);
      const wave = hold(b, 4.08, 5.66, 0.47);
      shift.set(0.088 * Math.sin(phase * 2) + 0.081 * wave, -0.074 - 0.14 * bend + air + 0.035 * wave * beat, -0.064 * bend);
      hips = rotation(1 + 7 * bend, -12 * sway, 6 * sway);
      chest = rotation(4 + 18 * bend - 37 * air, 13 * sway, -9 * wave + 8 * sway);
      head = rotation(8 * bend - 38 * air + 4 * beat, 8 * Math.sin(phase * 2), 9 * wave + 4 * sway);
      break;
    }
    case 'cinema': {
      const lift = hold(b, 2.12, 6.25, 1.72), nod = accent(b, 4.78, 1.23);
      shift.set(0.025 * Math.sin(phase), -0.108 + 0.055 * lift - 0.012 * nod, -0.033 * lift);
      hips = rotation(1, -4 + 3 * Math.sin(phase), 0);
      chest = rotation(3 - 13 * lift + 4 * nod, 3 * Math.sin(phase), -2 * Math.sin(phase));
      head = rotation(4 - 16 * lift + 23 * nod, -6 * Math.sin(phase), 4 * Math.cos(phase));
      break;
    }
  }
  return { shift, hips, chest, head };
}

function feet(dance: Dance, t: number, sign: number, shortStride = false) {
  const delta = new Vector3();
  let pitch = 0, yaw = 0;
  const b = 8 * t / DANCES[dance].duration;
  const air = jump(dance, b);
  const step = wrapTime(b + (sign === 1 ? 0 : 1), 2);
  if (dance === 'shuffle') {
    const u = wrapTime(t + (sign === 1 ? 0 : 0.4), 0.8);
    const side = Math.sin(TAU * t / 3.2);
    delta.copy(curve(u, 0.8, [
      [0, 0, 0, 0.13], [0.18, 0, 0, 0.015], [0.36, 0, 0, -0.13],
      [0.47, -0.06, 0.144, -0.28], [0.585, -0.085, 0.321, -0.085],
      [0.71, 0.028, 0.135, 0.243],
    ]));
    delta.x = delta.x * sign + 0.09 * side;
    pitch = 30 * pulse(u, 0.51, 0.14) - 17 * pulse(u, 0.71, 0.09);
    yaw = sign * 14 * pulse(u, 0.68, 0.12);
  } else if (dance === 'groove') {
    const local = t - (sign === 1 ? 0 : 0.5);
    const lift = pulse(local, 1.1, 0.21), tap = pulse(local, 2.59, 0.19);
    delta.set(sign * (0.09 * lift - 0.054 * tap), 0.164 * lift + 0.112 * tap, -0.165 * lift + 0.153 * tap);
    pitch = 22 * lift - 7 * tap;
    yaw = sign * 15 * tap;
  } else if (dance === 'hype') {
    const u = wrapTime(t + (sign === 1 ? 0 : 1.6), 3.2);
    const knee = pulse(u, 0.52, 0.27), kick = pulse(u, 0.745, 0.232);
    const jump = pulse(t % 1.6, 1.295, 0.185);
    delta.set(-sign * 0.074 * knee, 0.5 * knee + 0.347 * kick + 0.395 * jump, 0.12 * knee + 0.623 * kick - 0.13 * jump);
    pitch = 26 * knee - 14 * kick + 21 * jump;
  } else if (dance === 'macarena') {
    delta.set(sign * air * 0.32, air * 1.19, -air * 0.48);
    pitch = 82 * air;
    yaw = 70 * air;
  } else if (dance === 'robot') {
    const march = hold(step, 0.41, 0.66, 0.29) * (shortStride ? 0.68 : 1);
    delta.set(0, 0.21 * march, 0.19 * march);
    pitch = -9 * march;
  } else if (dance === 'taunt') {
    const heel = pulse(step, 0.55, 0.44) * (shortStride ? 0.36 : 1);
    delta.set(sign * 0.31 * heel, air * 1.26 + 0.32 * heel, 0.32 * heel - 0.3 * air);
    pitch = -24 * heel + 74 * air;
    yaw = sign * 26 * heel;
  } else if (dance === 'trex') {
    const stride = wrapTime(b + (sign === 1 ? 0 : 2), 4);
    const stomp = hold(stride, 0.82, 1.04, 0.7);
    // Scale the whole arc through the backward windup and forward stomp.
    delta.set(sign * 0.082 * stomp, 0.36 * stomp, 0.26 * stomp - 0.15 * pulse(stride, 0.55, 0.41))
      .multiplyScalar(shortStride ? 0.68 : 1);
    pitch = 19 * pulse(stride, 0.58, 0.43) - 17 * pulse(stride, 1.29, 0.43);
    yaw = sign * 16 * stomp;
  } else if (dance === 'zombie') {
    const drag = sign === 1;
    const limp = accent(b, drag ? 2.97 : 1.04, drag ? 0.54 : 0.86, 4) * (shortStride && !drag ? 0.68 : 1);
    delta.set(sign * 0.042 * limp, (drag ? 0.078 : 0.18) * limp, (drag ? -0.18 : 0.245) * limp);
    pitch = (drag ? 13 : -14) * limp;
    yaw = sign * (drag ? 21 : 7) * limp;
  } else if (dance === 'flex' || dance === 'airguitar') {
    const rock = dance === 'airguitar';
    delta.set(sign * (rock ? 0.16 : 0.115), 0, sign * (rock ? 0.1 : -0.045));
    yaw = sign * (rock ? 13 : 9);
  } else if (dance === 'cheer') {
    const tuck = air * (1 + sign * 0.35 * Math.cos(b * Math.PI / 2));
    delta.set(sign * 0.4 * air, air + 0.53 * tuck, -0.77 * tuck);
    pitch = 85 * tuck;
    yaw = sign * 32 * air;
  }
  return { delta, pitch, yaw, planted: delta.y === 0 };
}

function hands(dance: Dance, t: number, sign: number, shoulder: number) {
  // Offsets from each shoulder in arm lengths. Positive local x opens the arm.
  const phase = TAU * t / DANCES[dance].duration;
  const b = 8 * t / DANCES[dance].duration;
  let p = new Vector3(), clap = 0, point = 0, curl = 0.15;
  let elbow: Vector3 | undefined, fingers: Vector3 | undefined, across: Vector3 | undefined;
  let spread = 0, thumbOut = 0, claw = 0, belt = 0, pinch = 0;
  switch (dance) {
    case 'groove': {
      const center = -shoulder + 0.1;
      const offset = sign === 1 ? 0.14 : -0.14;
      p = curve(t, 4, [
        [0, 0.47, -0.29, 0.53], [0.19, center, -0.11, 0.63], [0.26, center, -0.12, 0.64],
        [0.47, 0.45, -0.13, 0.65], [0.69, center, -0.07, 0.64], [0.76, center, -0.09, 0.62],
        [0.98, 0.44, -0.37, 0.55], [1.24, 0.19 - 0.14 * sign, -0.48 + sign * 0.35, 0.31 + sign * 0.44],
        [1.49, 0.35, -0.61, 0.42], [1.76, 0.19 + 0.14 * sign, -0.44 - sign * 0.36, 0.32 - sign * 0.43],
        [1.97, 0.34, -0.18, 0.68], [2.21, -shoulder - 0.18, -0.22 + offset, 0.45],
        [2.48, -shoulder - 0.14, -0.12 + offset, 0.47], [2.74, -shoulder - 0.2, -0.26 + offset, 0.48],
        [2.94, 0.19, -0.36, 0.52], [3.2, sign * 0.33, sign * 0.15, 0.86],
        [3.33, sign * 0.33, sign * 0.15, 0.88], [3.48, 0.16, -0.29, 0.57],
        [3.69, -sign * 0.33, -sign * 0.15, 0.86], [3.78, -sign * 0.33, -sign * 0.15, 0.88],
      ]);
      clap = Math.max(pulse(t, 0.225, 0.21), pulse(t, 0.725, 0.21));
      point = pulse(t, 3.265, 0.225) + pulse(t, 3.735, 0.225);
      curl = 0.12 + 0.55 * pulse(t, 1.48, 0.6) + 0.58 * pulse(t, 2.48, 0.56) + 0.83 * point;
      break;
    }
    case 'floss': {
      const cycle = phase * 3;
      const sweep = Math.cos(cycle);
      // The trailing hand goes behind the belt on one pass, then back out
      // on the same side before both hands sweep in front.
      const rear = 1 - MathUtils.smoothstep(Math.abs(t - (sign === 1 ? 0.4 : 1.6)), 0.22, 0.34);
      const x = 0.59 * sweep * sign;
      // Reach the far side of the chest *before* crossing it. Passing through
      // z=0 is only possible while the arm is well outside the hip.
      const across = MathUtils.smoothstep(-x, -0.38, 0.39);
      const z = MathUtils.lerp(0.29 + 0.39 * across, -0.36 - 0.2 * across, rear);
      p.set(x, -Math.sqrt(Math.max(0.085, 0.976 - x * x - z * z)), z);
      curl = 0.66;
      break;
    }
    case 'shuffle': {
      const pump = sign * Math.sin(phase * 4 - 0.33);
      p.set(0.16 - pump * 0.21, -0.39 + pump * 0.39, 0.23 + pump * 0.56);
      curl = 0.66;
      break;
    }
    case 'hype': {
      const u = t % 1.6;
      const high = pulse(u, 0.59, 0.39) * ((t < 1.6) === (sign < 0) ? 1 : 0.16);
      const both = pulse(u, 1.3, 0.284);
      const fist = high + both;
      p.set(0.27 + 0.1 * both, -0.495 + 1.392 * fist, 0.38 - 0.21 * fist + 0.15 * Math.sin(phase * 4));
      curl = 0.97;
      break;
    }
    case 'pose':
      p.set(0.27, -0.846 + 0.012 * Math.sin(phase), 0.25 + 0.02 * sign * Math.cos(phase));
      break;
    case 'chicken': {
      const wings = hold(b, 2.14, 3.82, 0.38), wiggle = hold(b, 4.25, 5.66, 0.46);
      const clapping = hold(b, 6.23, 7.77, 0.23);
      const snap = 0.5 - 0.5 * Math.cos(phase * 16);
      const flap = wings * snap, beak = 1 - MathUtils.smoothstep(b, 1.78, 2.13) + MathUtils.smoothstep(b, 7.78, 8);
      clap = clapping * snap;
      pinch = beak * snap;
      belt = wiggle;
      p.set(0.115 + 0.045 * beak, 0.14 + 0.11 * beak - 0.064 * snap, 0.56 + 0.05 * snap)
        .lerp(new Vector3(0.018, -0.23 + 0.23 * snap, 0.405), wings)
        .lerp(new Vector3(0.055, -0.68, 0.18), wiggle)
        .lerp(new Vector3(0.39, -0.08, 0.62), clapping);
      // Stagger the wrists in the plane of the clap so the thumbs pass
      // alongside one another as the palms meet.
      p.lerp(new Vector3(-shoulder + 0.07, -0.13 + 0.027 * sign, 0.68 - 0.027 * sign), clap);
      elbow = new Vector3(0.55 + 0.62 * wings + 0.48 * wiggle, -0.82 + 1.56 * flap, -0.33);
      fingers = new Vector3(-0.12, 0.89 - 0.79 * snap, 1)
        .lerp(new Vector3(-0.56, 0.16, 0.84), wings)
        .lerp(new Vector3(-0.61, -0.72, 0.39), wiggle)
        .lerp(new Vector3(-0.075 * clap, 1, 0.55), clapping);
      across = new Vector3(-1, 0, 0).lerp(new Vector3(0.12, 0, -1), clapping);
      curl = 0.08 + 0.56 * wings + 0.21 * wiggle;
      spread = 0.2 * clapping;
      break;
    }
    case 'macarena': {
      // One hand trails the other by an eighth note. Before reaching behind
      // the head, travel out around the ears, clear of the face and hair.
      const u = wrapTime(b - (sign === 1 ? 0.47 : 0), 8);
      const extend = hold(u, 0.47, 2.54, 0.46), flip = MathUtils.smoothstep(u, 1, 1.46);
      const cross = hold(u, 2.5, 3.58, 0.49), high = hold(u, 4.02, 4.46, 0.47);
      const away = hold(u, 3.55, 4.92, 0.5);
      const bounce = Math.sin(phase * 4);
      belt = 1 - hold(u, 0.46, 4.92, 0.46);
      p.set(0.045, -0.68 + 0.03 * sign * bounce, 0.18)
        .lerp(new Vector3(-0.06, 0.01, 0.97), extend)
        .lerp(new Vector3(-shoulder - 0.09, -0.17 - 0.115 * sign, 0.55 + 0.068 * sign), cross)
        .lerp(new Vector3(0.36, 0.24, 0.54), away)
        .lerp(new Vector3(0.125, 0.43, -0.28), high);
      elbow = new Vector3(0.98 - 0.4 * extend, -0.48 - 0.4 * cross + 0.57 * high, -0.31 + 0.54 * high + 0.65 * cross);
      fingers = new Vector3(-0.57, -0.83, 0.26).lerp(new Vector3(0, 0.05, 1), extend)
        .lerp(new Vector3(-0.87, 0.47, -0.12), cross).lerp(new Vector3(-0.14, 0.78, 0.68), away)
        .lerp(new Vector3(-0.85, 0.37, -0.22), high);
      const roll = Math.PI * flip * extend;
      across = new Vector3(-Math.cos(roll), Math.sin(roll), 0)
        .lerp(new Vector3(0.43, 0.86, 0), cross).lerp(new Vector3(0, 0.15, -1), away);
      curl = 0.055 + 0.09 * belt;
      spread = 0.49 * extend;
      break;
    }
    case 'disco': {
      const u = wrapTime(b - (sign === 1 ? 4 : 0), 8);
      const active = hold(u, 0.55, 3.45, 0.55);
      const diagonal = 0.5 + 0.5 * Math.sin(phase * 4);
      const sweep = 4 * diagonal * (1 - diagonal);
      const aim = new Vector3(-Math.min(0.49, shoulder + 0.08), -0.385, 0.745).lerp(new Vector3(0.56, 0.76, 0.24), diagonal);
      aim.z += 0.41 * sweep;
      p.set(0.055, -0.665, 0.19).lerp(aim, active);
      p.z += 0.94 * active * (1 - active);
      belt = 1 - active;
      point = active;
      curl = 0.63 + 0.36 * active;
      elbow = new Vector3(1 - 0.55 * active * diagonal, -0.43 - 0.44 * active * diagonal, -0.51 + 1.31 * active * (1 - diagonal));
      fingers = new Vector3(-0.52, -0.86, 0.33).lerp(aim, active);
      fingers.x -= 0.23 * (1 - diagonal) * active;
      fingers.z += 1.91 * active * (1 - active);
      across = new Vector3(-0.78, 0.5, -0.22);
      break;
    }
    case 'robot': {
      const u = b + (sign === 1 ? 0 : 4);
      const angle = rad(ratchet(u, [85, 0, -87, 0, -86, -86, 0, 85]));
      const wrist = angle - rad(ratchet(u - 0.12, [0, 42, 0, -37]));
      p.set(0.49, 0.5 * Math.sin(angle), 0.5 * Math.cos(angle) + 0.045);
      elbow = new Vector3(1, 0, 0);
      fingers = new Vector3(0, Math.sin(wrist), Math.cos(wrist));
      across = new Vector3(-1, 0, 0);
      curl = 0.03;
      break;
    }
    case 'taunt': {
      const salute = sign < 0, swing = Math.sin(phase * 4 - 0.37);
      if (salute) {
        p.set(-shoulder + 0.12, 0.42, 0.42);
        elbow = new Vector3(0.85, -0.88, 0.56);
        fingers = new Vector3(0.08, 1, 0.01);
        across = new Vector3(-1, 0, 0);
        point = thumbOut = curl = 1;
      } else {
        p.set(0.28 + 0.12 * swing, -0.56 + 0.11 * swing, 0.39 + 0.13 * swing);
        elbow = new Vector3(0.93, -0.48, -0.72);
        belt = 0.5 - 0.5 * swing;
        curl = 0.65 + 0.14 * swing;
      }
      break;
    }
    case 'trex': {
      const twitch = Math.sin(phase * 8 + sign * 0.87);
      const bob = Math.sin(phase * 4 - 0.43);
      p.set(-0.036 + 0.037 * twitch, 0.041 + 0.063 * bob + 0.035 * twitch, 0.495 + 0.04 * sign * bob);
      elbow = new Vector3(0.2, -1, -0.69);
      fingers = new Vector3(-0.17, 0.19 + 0.16 * twitch, 1);
      across = new Vector3(-1, 0.14, 0);
      curl = 0.76 + 0.14 * twitch;
      claw = 1;
      break;
    }
    case 'zombie': {
      const reach = Math.sin(phase * 2 + sign * 1.36), grab = accent(b, sign === 1 ? 1.68 : 3.08, 0.78, 4);
      p.set(0.043 + 0.085 * reach, 0.19 - 0.14 * sign + 0.1 * reach, 0.84)
        .setLength(0.87 + 0.065 * reach + 0.046 * grab);
      elbow = new Vector3(0.53, -0.82, -0.58);
      fingers = new Vector3(-0.15, -0.13 + 0.44 * grab + 0.12 * reach, 1);
      across = new Vector3(-1, 0.28 * reach, 0);
      curl = 0.28 + 0.58 * grab + 0.13 * Math.sin(phase * 8 + sign);
      claw = 1;
      break;
    }
    case 'flex': {
      const flex = hold(b, 1.65, 3.07, 0.78), side = hold(b, 4.28, 5.02, 0.91);
      const boast = hold(b, 6.23, 7.22, 0.76);
      const squeeze = 0.036 * Math.sin(phase * 8);
      point = sign > 0 ? boast : 0;
      belt = sign < 0 ? boast : 0;
      p.set(0.31, -0.68, 0.25)
        .lerp(new Vector3(0.24 + squeeze, 0.48 + squeeze, 0.16), flex)
        .lerp(new Vector3(-shoulder + 0.105, -0.31 + 0.135 * sign, 0.55), side)
        .lerp(sign > 0 ? new Vector3(-0.17, 0.06, 0.94) : new Vector3(0.05, -0.66, 0.21), boast);
      p.z += 1.31 * flex * (1 - flex);
      elbow = new Vector3(1 - 0.68 * point, -0.55 + 0.66 * flex, -0.32 - 0.35 * side);
      const bend = -1.15 + 2.68 * flex;
      fingers = new Vector3(-0.32 * flex, Math.sin(bend), Math.cos(bend))
        .lerp(new Vector3(-1, 0.32 * sign, 0.09), side).lerp(new Vector3(-0.17, 0.12, 0.94), point);
      across = new Vector3(-0.93, 0, 0.46).lerp(new Vector3(-0.92, -0.25, -0.43), flex)
        .lerp(new Vector3(0, 1, 0), side + point);
      curl = 1;
      break;
    }
    case 'airguitar': {
      const solo = accent(b, 5.9, 1.62);
      if (sign === 1) {
        const slide = Math.sin(phase * 4 - 0.64) * 0.125 + 0.045 * Math.sin(phase * 8);
        p.set(0.52 + slide, 0.025 + 0.35 * slide + 0.23 * solo, 0.57 + 0.033 * Math.cos(phase * 2));
        elbow = new Vector3(0.42, -1, -0.31);
        fingers = new Vector3(0.29, 0.9, 0.35);
        across = new Vector3(-0.74, 0.18, -0.8);
        curl = 0.71 + 0.14 * Math.sin(phase * 16);
        claw = 0.63;
      } else {
        const stroke = phase * 4 + 0.2, windmill = 1 - solo;
        p.set(0.01 - 0.29 * solo + (0.44 - 0.39 * solo) * Math.cos(stroke),
          -0.38 + (0.265 * windmill + 0.11) * Math.sin(stroke) + 0.085 * solo * Math.sin(phase * 16),
          0.56 - 0.145 * Math.cos(stroke) * windmill);
        elbow = new Vector3(1, -0.45, -0.22);
        curl = 0.86 + 0.09 * Math.sin(stroke);
      }
      break;
    }
    case 'cheer': {
      const pump = hold(b, 0.8, 1.18, 0.57) + hold(b, 2.57, 2.97, 0.52) + hold(b, 6.72, 7.13, 0.55);
      const wave = hold(b, 4.05, 5.54, 0.59);
      const swish = Math.sin(phase * 8 - 0.28), fist = pump * (0.935 + 0.065 * sign * Math.sin(phase * 2));
      p.set(0.15 + 0.29 * fist, -0.22 + 1.06 * fist, 0.52 - 0.36 * fist)
        .lerp(sign < 0 ? new Vector3(0.23 + 0.32 * swish, 0.83 - 0.11 * swish * swish, 0.34)
          : new Vector3(0.18, -0.61, 0.22), wave);
      const open = sign < 0 ? wave : 0;
      belt = sign > 0 ? wave : 0;
      elbow = new Vector3(0.83, -0.57, -0.59);
      fingers = new Vector3(0.12 + 0.66 * open * swish, 0.55 + 0.45 * (fist + open), 0.65 - 0.57 * (open + fist));
      if (sign === 1) fingers.lerp(new Vector3(-0.53, -0.74, 0.64), wave);
      across = new Vector3(-1, 0, -0.35 + 0.35 * open);
      curl = 1 - 0.96 * open;
      spread = open;
      break;
    }
    case 'cinema': {
      const lift = hold(b, 2.12, 6.25, 1.72);
      const breathe = 0.022 * Math.cos(phase * 2 + sign * 0.48);
      p.set(0.39 + 0.14 * lift + breathe, -0.17 + 0.66 * lift + breathe, 0.48 - 0.26 * lift);
      elbow = new Vector3(1, -0.7 + 0.71 * lift, -0.33 + 0.25 * lift);
      fingers = new Vector3(0.1 + 2 * breathe, 0.87, 0.54 - 0.64 * lift);
      across = new Vector3(-1, 0.1, 0);
      curl = 0.27 - 0.24 * lift;
      spread = 0.45 + 0.55 * lift;
      break;
    }
  }
  for (const v of [p, elbow, fingers, across]) if (v) v.x *= sign;
  return { p, clap, point, curl, elbow, fingers, across, spread, thumbOut, claw, belt, pinch };
}

function palmFrame(fingers: Vector3, across: Vector3) {
  const y = fingers.clone().normalize();
  const z = new Vector3().crossVectors(across, y).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(y.clone().cross(z), y, z));
}

// On a long-fingered rig the resting splay and bend can be quite pronounced.
// Straighten each phalanx in palm space before applying the cumulative curl.
// This also keeps an extended index straight when the other fingers close.
function articulate(rig: Rig, pose: Pose, side: Side, wrist: Quaternion, forward: Vector3, radial: Vector3,
  { curl, point, spread, thumbOut, claw, pinch, clap }: ReturnType<typeof hands>) {
  const axis = radial.clone().multiplyScalar(side === 'L' ? -1 : 1);
  const inward = axis.clone().cross(forward);
  const grip = curl * (1 - 0.72 * claw);
  const bends = [76 - 53 * claw, 92 - 6 * claw, 56 - 9 * claw];
  for (const digit of DIGITS) {
    const thumb = digit === 'thumb';
    const amount = curl * (1 - (digit === 'index' ? Math.max(point, clap) : clap));
    const fan = (2.5 - DIGITS.indexOf(digit)) * (0.025 + 0.16 * spread - 0.09 * pinch);
    const aim = forward.clone().addScaledVector(radial, fan).addScaledVector(inward, 0.23 * pinch);
    let angle = 0;
    for (const segment of [0, 1, 2] as const) {
      const i = rig.roles[`${digit}${segment}_${side}`];
      if (i === undefined) continue;
      const next = segment === 2 ? undefined : rig.roles[`${digit}${segment === 0 ? 1 : 2}_${side}`];
      const bend = rad(thumb ? 13 * grip : bends[segment] * amount);
      angle += bend;
      if (next === undefined) {
        pose.joints[i].q.setFromAxisAngle(axis, bend);
        pose.updateJoint(i);
        continue;
      }
      if (thumb) {
        const fold = segment === 0 ? forward.clone().multiplyScalar(0.77).addScaledVector(inward, 0.84)
          : radial.clone().negate().addScaledVector(forward, 0.16).addScaledVector(inward, 0.22);
        aim.copy(forward).multiplyScalar(0.69).addScaledVector(radial, 0.74).addScaledVector(inward, 0.29);
        // Swing around the knuckles as the fist opens. A straight-line blend
        // between the opposing directions produces a fast snap halfway.
        aim.applyQuaternion(new Quaternion().slerp(swingBetween(aim, fold), grip))
          .lerp(radial, thumbOut).lerp(forward.clone().addScaledVector(radial, -0.22), pinch);
      }
      const rest = rig.bind.joints[next].world.clone().sub(rig.bind.joints[i].world);
      const turn = new Quaternion().setFromAxisAngle(axis, angle).multiply(swingBetween(rest, aim));
      pose.setRotation(i, turn.premultiply(wrist));
    }
  }
}

function poseHand(rig: Rig, pose: Pose, side: Side, line: Vector3, chest: Quaternion, hand: ReturnType<typeof hands>) {
  const { curl, point, clap } = hand;
  const lift = Math.max(0, hand.p.y);
  const wrist = rig.roles[`hand_${side}`]!, elbow = rig.roles[`lowerArm_${side}`]!;
  const at = (i: number) => rig.bind.joints[i].world;
  const q = swingBetween(at(wrist).clone().sub(at(elbow)), line);
  const index = rig.roles[`index0_${side}`], pinky = rig.roles[`pinky0_${side}`] ?? rig.roles[`middle0_${side}`];
  if (index === undefined || pinky === undefined) {
    // A mechanical hand can have no knuckle markers. Carry the forearm's
    // roll through overhead arcs, where aiming from bind can flip 180 degrees.
    if (hand.fingers) {
      const roll = pose.joints[elbow].rotation;
      const forearm = at(wrist).clone().sub(at(elbow)).applyQuaternion(roll);
      q.copy(swingBetween(forearm, hand.fingers.applyQuaternion(chest))).multiply(roll);
    }
    pose.setRotation(wrist, q);
    return;
  }
  const across = at(index).clone().sub(at(pinky)).normalize();
  const fingers = at(index).clone().lerp(at(pinky), 0.5).sub(at(wrist)).normalize();
  const palm = palmFrame(fingers, across).invert();
  if (hand.fingers && hand.across) {
    q.copy(chest).multiply(palmFrame(hand.fingers, hand.across)).multiply(palm);
    pose.setRotation(wrist, q);
    const radial = across.addScaledVector(fingers, -across.dot(fingers)).normalize();
    articulate(rig, pose, side, q, fingers, radial, hand);
    return;
  }
  const up = new Vector3(0, 1, 0).applyQuaternion(chest);
  const back = new Vector3(0, 0, -1).applyQuaternion(chest);
  if (clap > 0) q.slerp(palmFrame(line, back).multiply(palm), clap);
  if (point > 0) q.slerp(palmFrame(line, up).multiply(palm), point);
  if (lift > 0.35) q.slerp(palmFrame(line, back).multiply(palm), MathUtils.smoothstep(lift, 0.35, 0.85) * 0.7);
  pose.setRotation(wrist, q);
  const axis = across.clone().addScaledVector(fingers, -across.dot(fingers)).normalize();
  if (side === 'L') axis.negate();
  for (const digit of DIGITS) {
    const extend = digit === 'thumb' ? 0 : digit === 'index' ? Math.max(clap, point) : clap;
    const amount = digit === 'thumb' ? curl * 0.25 : curl * (1 - extend);
    for (const segment of [0, 1, 2] as const) {
      const i = rig.roles[`${digit}${segment}_${side}`];
      if (i === undefined) continue;
      const joint = pose.joints[i];
      joint.q.setFromAxisAngle(axis, rad([54, 57, 35][segment]) * amount);
      const next = segment === 2 ? undefined : rig.roles[`${digit}${segment === 0 ? 1 : 2}_${side}`];
      if (extend && next !== undefined) {
        const delta = swingBetween(at(next).clone().sub(at(i)), fingers);
        const parent = pose.joints[pose.parents[i]];
        joint.q.slerp(parent.rotation.clone().invert().multiply(q).multiply(delta), extend);
      }
      pose.updateJoint(i);
    }
  }
}

export function createDance(dance: Dance, target: Rig): Motion {
  const rig = danceRig(target), { duration } = DANCES[dance];
  const skirt = ['shuffle', 'hype', 'trex', 'taunt', 'zombie', 'robot'].includes(dance) && coveredShins(target);
  const { bind, hips, spines, roles } = rig;
  const at = (i: number) => bind.joints[i].world;
  // A deep stomp can fold a rear-facing hock back over its own ankle.
  const shortStomp = dance === 'trex' && rig.legs.some(leg =>
    at(leg.lower).z < Math.min(at(leg.upper).z, at(leg.end).z) - 0.1);
  function sample(seconds: number, out: Pose) {
    const t = wrapTime(seconds, duration);
    out.copy(bind);
    const body = bodyMotion(dance, t);
    out.setPosition(hips, at(hips).clone().add(body.shift));
    out.setRotation(hips, body.hips);
    const rotate = (role: Role, q: Quaternion) => {
      const i = roles[role];
      if (i !== undefined) out.setRotation(i, q);
    };
    spines.forEach((i, k) => out.setRotation(i, body.hips.clone().slerp(body.chest, (k + 1) / spines.length)));
    rotate('neck', body.chest.clone().slerp(body.head, 0.45));
    rotate('head', body.head);
    out.update();
    SIDES.forEach((side, k) => {
      const sign = side === 'L' ? 1 : -1;
      const leg = rig.legs[k];
      const { delta, pitch, yaw } = feet(dance, t, sign, skirt || shortStomp);
      if (dance === 'airguitar' || dance === 'flex') {
        // Count the width already present in a splayed bind stance.
        const stance = sign * (at(leg.end).x - at(leg.upper).x);
        delta.x = sign * Math.min(Math.abs(delta.x), Math.max(0, 0.34 - stance));
      }
      if (skirt && (dance === 'shuffle' || (dance === 'hype' && delta.z > 0))) {
        // Shorten the knee lift and the toe's excursion together. The airborne
        // part of the hop has its own trajectory and keeps the original height.
        const stride = dance === 'shuffle' ? 0.62 : 0.54;
        delta.y *= stride;
        delta.z *= stride;
      }
      const ankle = at(leg.end).clone().add(delta);
      // The ankle follows the rotating pelvis. Ground constraints are applied
      // later, after retargeting and any upper-body replacement.
      const offset = ankle.clone().sub(at(hips));
      offset.y = 0;
      ankle.add(offset.clone().applyQuaternion(body.hips).sub(offset));
      ankle.x += body.shift.x * 0.42;
      ankle.z += body.shift.z;
      const kneePole = out.joints[leg.upper].world.clone().add(new Vector3(0.21 * sign, 0, 1).applyQuaternion(body.hips));
      solveTwoBoneIK(out, leg, ankle, kneePole, { orientation: rotation(pitch, yaw, 0) });

      const arm = chain(roles, 'arm', side);
      if (!arm) return;
      const length = lengths(bind, arm).reduce((a, b) => a + b);
      const hand = hands(dance, t, sign, Math.abs(at(arm.upper).x) / length);
      const { p, clap, point } = hand;
      const lift = Math.max(0, p.y);
      const shoulder = roles[`clavicle_${side}`];
      if (shoulder !== undefined) {
        out.joints[shoulder].q.copy(rotation(0, -sign * (9 * p.z + 9 * clap), sign * (25 * lift + 5 * point)));
        out.updateJoint(shoulder);
        out.updateJoint(arm.upper);
        out.updateJoint(arm.lower);
        out.updateJoint(arm.end);
      }
      const origin = out.joints[arm.upper].world;
      const goal = p.clone().clampLength(0, 0.987).multiplyScalar(length).applyQuaternion(body.chest).add(origin);
      if (hand.belt) {
        // The hips counter-rotate under the chest. Keep a resting hand on
        // the outside of the waist even in a deep squat or a sideways lean.
        const belt = new Vector3(sign * (Math.abs(at(arm.upper).x) + 0.12 * length), 0.19 * length, 0.32 * length);
        if (dance === 'disco') belt.addScaledVector(new Vector3(sign * 0.08, 0.09, -0.15), length);
        belt.applyQuaternion(body.hips).add(out.joints[hips].world);
        // On a long or forward-leaning torso the pelvis can be behind the
        // entire arm. Rest the hand higher on the flank in those proportions.
        const flank = MathUtils.smoothstep(at(arm.upper).distanceTo(at(hips)) / length, 0.88, 1.04);
        if (flank) {
          const rest = new Vector3(sign * 0.13, -0.65, 0.22).multiplyScalar(length);
          belt.lerp(rest.applyQuaternion(body.hips).add(origin), flank);
        }
        goal.lerp(belt, hand.belt);
      }
      if (dance === 'taunt' && side === 'R' && roles.head !== undefined) {
        // Salute beside the temple on long-necked rigs so the wrist clears the snout.
        const brow = out.joints[roles.head].world;
        const forward = MathUtils.smoothstep((at(roles.head).z - at(arm.upper).z) / length, 0.36, 0.62);
        goal.set(-0.14 - 0.28 * forward, 0.047, 0.345 - 0.13 * forward).multiplyScalar(length).applyQuaternion(body.head)
          .add(brow).sub(origin).clampLength(0, 0.975 * length).add(origin);
      }
      if (clap) {
        const center = out.joints[spines.at(-1) ?? hips].world;
        const axis = new Vector3(1, 0, 0).applyQuaternion(body.chest);
        const gap = goal.clone().sub(center).dot(axis);
        goal.addScaledVector(axis, (sign * 0.061 * length - gap) * clap);
      }
      const elbow = hand.elbow ?? (dance === 'floss' ? new Vector3(sign * 1.1, -1, p.z * 1.3)
        : new Vector3(sign * (0.63 + 0.55 * lift), -0.8, -0.61 - lift * 0.31));
      elbow.multiplyScalar(length).applyQuaternion(body.chest).add(origin);
      solveTwoBoneIK(out, arm, goal, elbow);
      const line = out.joints[arm.end].world.clone().sub(out.joints[arm.lower].world).normalize();
      const high = new Vector3(0, 1, 0.58).applyQuaternion(body.chest).normalize();
      line.lerp(high, clap).lerp(p.clone().normalize().applyQuaternion(body.chest), point).normalize();
      poseHand(rig, out, side, line, body.chest, hand);
    });
    out.update();
  }
  return { rig, duration, sample, planted: t => [contact(dance, t, 'L'), contact(dance, t, 'R')] };
}
