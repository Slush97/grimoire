import { Matrix4, Quaternion, Vector3, type Object3D } from 'three';

export const SIDES = ['L', 'R'] as const;
export type Side = typeof SIDES[number];
export const SPINE = ['spine0', 'spine1', 'spine2', 'spine3'] as const;
export const DIGITS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
type Limb = 'clavicle' | 'upperArm' | 'lowerArm' | 'hand' | 'upperLeg' | 'lowerLeg' | 'foot' | 'toe';
export type Role = 'root' | 'hips' | typeof SPINE[number] | 'neck' | 'head'
  | `${Limb}_${Side}` | `${typeof DIGITS[number]}${0 | 1 | 2}_${Side}`;
export type BoneMap = Partial<Record<Role, number>>;
export const BODY_ROLES: Role[] = [
  'hips', ...SPINE, 'neck', 'head',
  ...SIDES.flatMap((s): Role[] => [`clavicle_${s}`, `upperArm_${s}`, `lowerArm_${s}`, `hand_${s}`,
    `upperLeg_${s}`, `lowerLeg_${s}`, `foot_${s}`, `toe_${s}`]),
];

const midline: Record<string, Role> = {
  root: 'root', rootmotion: 'root', hips: 'hips', hip: 'hips', pelvis: 'hips',
  spine: 'spine0', spine0: 'spine0', lowerback: 'spine0', abdomen: 'spine0', spine1: 'spine1',
  spine2: 'spine2', chest: 'spine2', thorax: 'spine2', spine3: 'spine3', upperchest: 'spine3',
  neck: 'neck', neck0: 'neck', neck1: 'neck', head: 'head', head0: 'head',
};
const limb: Record<string, Limb> = {
  clavicle: 'clavicle', collar: 'clavicle', collarbone: 'clavicle', shoulder: 'clavicle',
  armupper: 'upperArm', upperarm: 'upperArm', arm: 'upperArm', shldr: 'upperArm', humerus: 'upperArm',
  armlower: 'lowerArm', lowerarm: 'lowerArm', forearm: 'lowerArm', elbow: 'lowerArm', radius: 'lowerArm',
  hand: 'hand', wrist: 'hand', legupper: 'upperLeg', upperleg: 'upperLeg', upleg: 'upperLeg', thigh: 'upperLeg', hip: 'upperLeg',
  leglower: 'lowerLeg', lowerleg: 'lowerLeg', leg: 'lowerLeg', knee: 'lowerLeg', shin: 'lowerLeg', calf: 'lowerLeg',
  femur: 'upperLeg', tibia: 'lowerLeg',
  foot: 'foot', ankle: 'foot', ball: 'toe', toe: 'toe', toebase: 'toe', toes: 'toe',
};

export function protectedBranch(name: string): boolean {
  if (name.toLowerCase() === 'collar_and_coat') return false;
  return /rider|krill|weapon|gun|book|wing|tail|cloth|skirt|coat|cloak|(?:^|[_.:])(?:fx|ik|mch|org|ctrl|baba|rattyguard)(?:[_.:]|$)|iktarget|target|helper|pole|jiggle|attach|socket/i.test(name);
}

export function semanticRole(name: string): Role | undefined {
  if (protectedBranch(name) || /twist/i.test(name)) return;
  const raw = name.split(/[|:]/).pop()!.replace(/^(?:mixamorig\d*|armature[_.-]|bip\d*[_ .-]*|def[-_])/i, '');
  if (/^spine\.?00[456]$/i.test(raw)) return raw.endsWith('6') ? 'head' : raw.endsWith('4') ? 'neck' : undefined;
  const token = raw.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^(spine|neck)0+(\d)/, '$1$2');
  if (Object.hasOwn(midline, token)) return midline[token];
  for (const side of SIDES) {
    const short = side.toLowerCase(), full = side === 'L' ? 'left' : 'right';
    for (const marker of [full, short]) {
      const pieces: string[] = [];
      if (token.startsWith(marker)) pieces.push(token.slice(marker.length));
      if (token.endsWith(marker)) pieces.push(token.slice(0, -marker.length));
      for (const part of pieces) {
        if (Object.hasOwn(limb, part)) return `${limb[part]}_${side}`;
        const digit = /^(finger|hand|f)?(thumb|index|middle|ring|pinky|little)0?([0-3])$/.exec(part);
        if (!digit) continue;
        const index = Number(digit[3]) - (digit[1] === 'finger' ? 0 : 1);
        if (index >= 0 && index < 3) return `${digit[2] === 'little' ? 'pinky' : digit[2]}${index}_${side}` as Role;
      }
    }
  }
}

interface Hierarchy {
  nodes: Object3D[];
  parents: number[];
}

export function within(parents: readonly number[], node: number, ancestor: number) {
  for (let i = node; i >= 0; i = parents[i]) if (i === ancestor) return true;
  return false;
}

function hierarchy(root: Object3D): Hierarchy {
  const nodes: Object3D[] = [], parents: number[] = [];
  const seen = new Set<Object3D>();
  function visit(node: Object3D, parent: number, depth: number) {
    if (seen.has(node) || depth > 256 || nodes.length >= 4096) throw new Error('Invalid or cyclic joint hierarchy');
    seen.add(node);
    const index = nodes.length;
    nodes.push(node);
    parents.push(parent);
    for (const child of node.children) visit(child, index, depth + 1);
  }
  visit(root, -1, 0);
  return { nodes, parents };
}

function owner(role: Role): Role | undefined {
  if (role === 'hips' || role === 'root') return;
  if (role.endsWith('_L') || role.endsWith('_R')) {
    const side = role.at(-1) as Side;
    if (role.startsWith('lowerArm')) return `upperArm_${side}`;
    if (role.startsWith('hand')) return `lowerArm_${side}`;
    if (role.startsWith('lowerLeg')) return `upperLeg_${side}`;
    if (role.startsWith('foot')) return `lowerLeg_${side}`;
    if (role.startsWith('toe')) return `foot_${side}`;
    if (!BODY_ROLES.includes(role)) return `hand_${side}`;
  }
  return 'hips';
}

function match({ nodes, parents }: Hierarchy) {
  const candidates = new Map<Role, number[]>();
  const excluded: boolean[] = [];
  nodes.forEach((node, i) => {
    excluded[i] = excluded[parents[i]] || protectedBranch(node.name);
    if (excluded[i]) return;
    const role = semanticRole(node.name);
    if (!role) return;
    const matches = candidates.get(role) ?? [];
    matches.push(i);
    candidates.set(role, matches);
  });

  // A deformation-only Rigify export has no separate Hips joint. Its first
  // spine link is the common parent of the thighs. A normal Spine stays a
  // torso joint unless it has this topology.
  if (!candidates.has('hips')) {
    const hips = candidates.get('spine0')?.filter(i => SIDES.every(side =>
      candidates.get(`upperLeg_${side}`)?.some(leg => within(parents, leg, i))));
    if (hips?.length === 1) {
      candidates.set('hips', hips);
      candidates.set('spine0', candidates.get('spine0')!.filter(i => i !== hips[0]));
    }
  }
  // 100STYLE-style BVH rigs name the chain Collar -> Shoulder -> Elbow -> Wrist.
  // Promote the child Shoulder to upperArm when a parent Collar owns the forearm.
  for (const side of SIDES) {
    const upper: Role = `upperArm_${side}`, clav: Role = `clavicle_${side}`, lower: Role = `lowerArm_${side}`;
    const clavs = candidates.get(clav), lowers = candidates.get(lower);
    if (!candidates.has(upper) && clavs?.length === 2 && lowers?.length) {
      const [a, b] = clavs;
      const [parent, child] = within(parents, b, a) ? [a, b] : within(parents, a, b) ? [b, a] : [-1, -1];
      if (parent >= 0 && lowers.some(l => within(parents, l, child))) {
        candidates.set(clav, [parent]);
        candidates.set(upper, [child]);
      }
    }
  }
  const roles: BoneMap = {}, ambiguous: Role[] = [];
  // Resolve in chain order. A near tie is safer left unbound than assigned to another rig.
  const order = new Set<Role>(['root', ...BODY_ROLES, ...candidates.keys()]);
  for (const role of order) {
    const parent = owner(role);
    const ancestor = parent && roles[parent];
    let matches = (candidates.get(role) ?? []).filter(i => ancestor === undefined || within(parents, i, ancestor));
    if (role === 'root') {
      const motion = matches.filter(i => /root[_.-]?motion$/i.test(nodes[i].name));
      if (motion.length === 1) matches = motion;
    }
    if (matches.length > 1 && matches.some(i => nodes[i].type === 'Bone')) matches = matches.filter(i => nodes[i].type === 'Bone');
    if (matches.length > 1) {
      const proximal = matches.filter(i => !matches.some(j => i !== j && within(parents, i, j)));
      if (proximal.length === 1) matches = proximal;
    }
    if (matches.length === 1) roles[role] = matches[0];
    else if (matches.length) ambiguous.push(role);
  }
  return { roles, ambiguous, excluded };
}

export interface Joint {
  p: Vector3;
  q: Quaternion;
  s: number;
  world: Vector3;
  rotation: Quaternion;
  scale: number;
}

/** All globals are in the actor's unscaled parent frame. Never read a rendered matrix
 * back as the next pose, including when a skin has several independent roots. */
export class Pose {
  readonly joints: Joint[];
  readonly travel = new Vector3();
  readonly yaw = new Quaternion();
  readonly parents: number[];

  constructor(rig: Hierarchy) {
    this.parents = rig.parents;
    this.joints = rig.nodes.map(node => ({
      p: node.position.clone(), q: node.quaternion.clone().normalize(), s: node.scale.x,
      world: new Vector3(), rotation: new Quaternion(), scale: 1,
    }));
    this.update();
  }

  copy(other: Pose, indices?: readonly number[]) {
    this.travel.copy(other.travel);
    this.yaw.copy(other.yaw);
    for (let n = 0; n < (indices?.length ?? this.joints.length); n++) {
      const i = indices?.[n] ?? n, from = other.joints[i], to = this.joints[i];
      to.p.copy(from.p);
      to.q.copy(from.q);
      to.s = from.s;
      this.updateJoint(i);
    }
    return this;
  }

  updateJoint(i: number) {
    const joint = this.joints[i], parent = this.joints[this.parents[i]];
    joint.scale = (parent?.scale ?? 1) * joint.s;
    joint.rotation.multiplyQuaternions(parent?.rotation ?? this.yaw, joint.q).normalize();
    joint.world.copy(joint.p).multiplyScalar(parent?.scale ?? 1)
      .applyQuaternion(parent?.rotation ?? this.yaw).add(parent?.world ?? this.travel);
  }

  update(indices?: readonly number[]) {
    for (let n = 0; n < (indices?.length ?? this.joints.length); n++) this.updateJoint(indices?.[n] ?? n);
  }

  setRotation(i: number, world: Quaternion) {
    const joint = this.joints[i];
    joint.q.copy(this.joints[this.parents[i]]?.rotation ?? this.yaw).invert().multiply(world).normalize();
    this.updateJoint(i);
  }

  setPosition(i: number, world: Vector3) {
    const joint = this.joints[i], parent = this.joints[this.parents[i]];
    joint.p.copy(world).sub(parent?.world ?? this.travel)
      .applyQuaternion((parent?.rotation ?? this.yaw).clone().invert()).divideScalar(parent?.scale ?? 1);
    this.updateJoint(i);
  }
}

export interface LimbChain {
  upper: number;
  lower: number;
  end: number;
}

export function chain(roles: BoneMap, kind: 'arm' | 'leg', side: Side): LimbChain | undefined {
  const upper = kind === 'arm' ? roles[`upperArm_${side}`] : roles[`upperLeg_${side}`];
  const lower = kind === 'arm' ? roles[`lowerArm_${side}`] : roles[`lowerLeg_${side}`];
  const end = kind === 'arm' ? roles[`hand_${side}`] : roles[`foot_${side}`];
  if (upper !== undefined && lower !== undefined && end !== undefined) return { upper, lower, end };
}

export function lengths(pose: Pose, { upper, lower, end }: LimbChain) {
  const j = pose.joints;
  return [j[upper].world.distanceTo(j[lower].world), j[lower].world.distanceTo(j[end].world)] as const;
}

export function bindRig(root: Object3D) {
  const tree = hierarchy(root);
  const { nodes, parents } = tree;
  const { roles, ambiguous, excluded } = match(tree);
  const bind = new Pose(tree);
  const roleAt: (Role | undefined)[] = new Array(nodes.length);
  const active = new Set<number>();
  for (const [role, index] of Object.entries(roles)) {
    roleAt[index] = role as Role;
    for (let i = index; i >= 0; i = parents[i]) active.add(i);
  }
  const order = [...active].sort((a, b) => a - b);
  for (const i of order) {
    const node = nodes[i], { x, y, z } = node.scale;
    if (![...node.position, ...node.quaternion, x, y, z].every(Number.isFinite)
      || node.quaternion.lengthSq() < 1e-10 || x <= 0 || Math.max(Math.abs(x - y), Math.abs(x - z)) > x * 1e-5) {
      throw new Error('Invalid joint transform or non-uniform joint scale');
    }
  }
  const hips = roles.hips;
  if (hips === undefined) throw new Error('Missing or ambiguous pelvis');
  const legs = SIDES.map(side => {
    const leg = chain(roles, 'leg', side);
    if (!leg || !within(parents, leg.upper, hips) || !within(parents, leg.lower, leg.upper) || !within(parents, leg.end, leg.lower)
      || lengths(bind, leg).some(n => !Number.isFinite(n) || n < 1e-7)) throw new Error('Missing or invalid leg chain');
    return leg;
  });
  const spines = SPINE.flatMap(role => roles[role] ?? []).sort((a, b) => a - b);
  const names = new Map<string, number>();
  nodes.forEach((node, i) => {
    if (node.name) names.set(node.name, names.has(node.name) ? -1 : i);
  });
  const legLengths = legs.map(leg => lengths(bind, leg).reduce((a, b) => a + b));
  const legLength = (legLengths[0] + legLengths[1]) / 2;
  return { ...tree, roles, roleAt, order, ambiguous, excluded, bind, names, hips, legs, spines, legLengths, legLength };
}
export type Rig = ReturnType<typeof bindRig>;

/** A clipless replacement can store its pelvis facing a different file axis
 * (for example the Lash cap). The base clips and built-in dances expect +Z.
 * Correct a clear quarter/half turn on the pelvis, leaving its parent and
 * original inverse bind matrices alone. Never straighten a character's lean. */
export function alignFallbackRig(rig: Rig) {
  const { bind, hips, legs } = rig;
  const across = bind.joints[legs[0].upper].world.clone().sub(bind.joints[legs[1].upper].world).normalize();
  if (Math.abs(across.z) < 0.99 && across.x > -0.99) return;
  const yaw = Math.round(Math.atan2(across.z, across.x) / (Math.PI / 2)) * (Math.PI / 2);
  const rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw);
  bind.setRotation(hips, rotation.multiply(bind.joints[hips].rotation));
  bind.update();
  rig.nodes[hips].quaternion.copy(bind.joints[hips].q);
}

/** Local +X is the actor's left in a front view, +Y is up and +Z looks at the camera. */
export function anatomyFrame(rig: Rig) {
  const { roles, bind, legs } = rig;
  const at = (i: number) => bind.joints[i].world;
  const lateral = at(legs[0].upper).clone().sub(at(legs[1].upper)).normalize();
  const top = roles.neck ?? rig.spines.at(-1) ?? roles.head;
  const up = top === undefined ? new Vector3(0, 1, 0) : at(top).clone().sub(at(rig.hips)).normalize();
  // Keep a known upright file axis instead of turning the whole take by a bind-pose slouch.
  if (Math.abs(up.y) > 0.94) up.set(0, Math.sign(up.y), 0);
  if (Math.abs(up.z) > 0.94) up.set(0, 0, Math.sign(up.z));
  const forward = new Vector3().crossVectors(lateral, up);
  if (forward.lengthSq() < 1e-8) throw new Error('Degenerate anatomical frame');
  forward.normalize();
  lateral.crossVectors(up, forward).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(lateral, up, forward)).normalize();
}
