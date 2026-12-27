import { Mesh, Quaternion, SkinnedMesh, Vector3, type AnimationClip, type Object3D } from 'three';
import { preferredHeroAnimation } from '../heroAnimationCatalog';
import type { Mask } from './maskBlend';
import { applySamplers, clipSamplers, wrapTime } from './motion';
import { Pose, semanticRole, SIDES, within, type Rig } from './rigMapping';

export type PropKind = 'weapon' | 'umbrella' | 'book' | 'wand' | 'sword' | 'briefcase' | 'bow' | 'cards'
  | 'urn' | 'pillow' | 'jar' | 'bat' | 'door' | 'keys' | 'bag' | 'cage' | 'brush' | 'board' | 'rats' | 'pigeon' | 'prop';

export interface HeldItem {
  id: string;
  kind: PropKind;
  side?: 'L' | 'R';
  /** Only the root needs to collapse. Its descendants inherit the zero scale. */
  roots: number[];
  tracks: Set<number>;
  meshes: Object3D[];
  /** A parked item follows its native idle pose. Wrist-held items also
   * need their grip transferred onto the dancer's final hand pose. */
  placement?: { idle: Pose; joints: number[]; grip?: Grip };
}

interface Grip {
  hand: number;
  root: number;
  parents: number[];
}

export type PropOverrides = Readonly<Record<string, boolean>>;

// Labels describe the asset, never the internal joint, helper or material name.
const labels = new Map<string, PropKind>([
  ['weapon', 'weapon'], ['gun', 'weapon'], ['rifle', 'weapon'], ['pistol', 'weapon'], ['shotgun', 'weapon'],
  ['baton', 'weapon'], ['umbrella', 'umbrella'], ['book', 'book'], ['books', 'book'], ['wand', 'wand'],
  ['sword', 'sword'], ['shortsword', 'sword'], ['rapier', 'sword'], ['briefcase', 'briefcase'], ['suitcase', 'briefcase'],
  ['bow', 'bow'], ['inbow', 'bow'], ['handcards', 'cards'], ['urn', 'urn'], ['pillow', 'pillow'], ['jar', 'jar'],
  ['bat', 'bat'], ['door', 'door'], ['keys', 'keys'], ['keyglow', 'keys'], ['cage', 'cage'], ['chessboard', 'board'],
  ['brush', 'brush'], ['minion', 'rats'], ['pidge', 'pigeon'], ['pigeon', 'pigeon'], ['prop', 'prop'],
]);

function kindOf(name: string) {
  const tokens = name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z]+/);
  if (tokens.some(t => /(?:scabbard|holster|quiver|longhilt)$|^(?:hat|cap|outfit|costume)$/.test(t))) return;
  const kinds = tokens.flatMap(token => labels.get(token) ?? []);
  return kinds.find(kind => kind !== 'weapon') ?? kinds[0];
}

/** A separate draw can follow fingers directly (Wraith's cards) or span two
 * skeleton branches (Abrams' book and cuff). Never collapse those fingers. */
function meshKind(node: Mesh) {
  for (let p: Object3D | null = node; p?.parent && p.type !== 'Bone'; p = p.parent) {
    if (protectedNode.test(p.name) || semanticRole(p.name)) break;
    const kind = kindOf(p.name);
    if (kind) return kind;
  }
  // The rider's gun is a primitive in the same GLB mesh as the rider.
  if (!Array.isArray(node.material) && /_rider_gun\b/i.test(node.material.name)) return 'weapon';
}

const protectedNode = /cloth|ik_?target|aimintent|(?:^|_)(?:rider|wing|tail|krill|jiggle|skirt|cape|coat|hair|body|face|finger|helper|fx|attachworld|target|offset|tracker|socket|twist)(?:_|$)/i;

function branchKind(rig: Rig, i: number): PropKind | undefined {
  const node = rig.nodes[i], parent = rig.parents[i];
  if (node.type !== 'Bone' || rig.roleAt[i] || protectedNode.test(node.name) || semanticRole(node.name)) return;
  const root = parent === rig.roles.root || parent === rig.parents[rig.roles.root ?? rig.hips];
  if (root) {
    if (/^bag_/i.test(node.name)) return 'bag';
    // Some rigs park an otherwise anonymous, independent weighted tree at
    // the motion origin. Never extend this heuristic into the body hierarchy.
    return kindOf(node.name) ?? (node.position.lengthSq() < 1e-8 ? 'prop' : undefined);
  }
  const parentName = rig.nodes[parent]?.name ?? '';
  if (/^key_pivot$/i.test(node.name)) return 'keys';
  if (/^hand_cage_parent$/i.test(node.name)) return 'cage';
  if (/^(?:(?:object_|attach)?hand_[lr]|weapon_?socket)$/i.test(parentName)) {
    return kindOf(node.name);
  }
}

interface Branch {
  root: number;
  kind: PropKind;
  weighted: Set<number>;
  meshes: Mesh[];
  /** Neither kind of shared branch may be collapsed. Only a connection
   * confined to the accessory itself may still follow the wrist. */
  shared?: 'accessory' | 'body';
}

/** Inspect *indexed* triangles. GLB primitives can share an entire body vertex
 * buffer. A triangle crossing the boundary would stretch when one side shrinks,
 * even if every vertex by itself is rigidly weighted. */
function inspectDraw(mesh: SkinnedMesh, rig: Rig, owners: Int32Array, indices: Map<Object3D, number>, branches: Branch[], used?: Set<number>) {
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  if (!skinIndex || !skinWeight || !mesh.skeleton) return;
  const joints = mesh.skeleton.bones.map(bone => indices.get(bone) ?? -1);
  if (!used && !joints.some(i => owners[i] > 0)) return;
  const index = mesh.geometry.index;
  const count = index?.count ?? skinIndex.count;
  const vertices = new Int32Array(skinIndex.count);
  const mixed = new Set<Branch>();
  let draw = 0;
  // 0 = unvisited, -1 = body or mixed, positive = branch index plus one.
  function combine(a: number, b: number) {
    if (!a || a === b) return b;
    if (a > 0) mixed.add(branches[a - 1]);
    if (b > 0) mixed.add(branches[b - 1]);
    return -1;
  }
  for (let t = 0; t < count; t += 3) {
    let triangle = 0;
    for (let k = t; k < Math.min(count, t + 3); k++) {
      const v = index ? index.getX(k) : k;
      if (!vertices[v]) {
        let owner = 0;
        for (let j = 0; j < skinWeight.itemSize; j++) {
          if (!(skinWeight.getComponent(v, j) > 0)) continue;
          const joint = joints[skinIndex.getComponent(v, j)];
          used?.add(joint);
          const id = owners[joint] || -1;
          if (id > 0) branches[id - 1].weighted.add(joint);
          owner = combine(owner, id);
        }
        vertices[v] = owner || -1;
      }
      triangle = combine(triangle, vertices[v]);
    }
    draw = !draw || draw === triangle ? triangle : -1;
  }
  for (const branch of mixed) {
    // Danny's fuel cable is split between the gun and a set of dedicated
    // weapon controls on his spine. Hide its draw and leave both ends intact.
    const isolated = used && [...used].every(i => owners[i] === owners[branch.root] || (
      i >= 0 && !owners[i] && !rig.order.includes(i) && kindOf(rig.nodes[i].name) === branch.kind
    ));
    if (!isolated) branch.shared = 'body';
    else branch.shared ??= 'accessory';
  }
  return draw > 0 ? branches[draw - 1] : undefined;
}

function sideOf(rig: Rig, index: number): HeldItem['side'] {
  for (let i = index; i >= 0; i = rig.parents[i]) {
    const side = /_([LR])$/i.exec(rig.nodes[i].name)?.[1];
    if (side) return side.toUpperCase() as HeldItem['side'];
  }
}

/** A parked item has no useful bind transform. Learn its grip from the
 * native standing pose, using only joints which actually weight the prop.
 * The weapon's two IK targets follow both wrists even for a one-handed gun. */
function inferGrip(rig: Rig, branch: Branch, idle: Pose): Grip | undefined {
  const origin = rig.bind.joints[rig.roles.root ?? 0].world;
  const parked = [...branch.weighted].filter(i => rig.bind.joints[i].world.distanceTo(origin) < rig.legLength * 0.25);
  if (!parked.length) return;
  // Dynamo's wrists sit beneath a coat helper and Baba's beneath the bench
  // rider. These are read-only attachment references, never new IK targets.
  const wrists = SIDES.flatMap(side => {
    const wrist = rig.roles[`hand_${side}`] ?? rig.names.get(`hand_${side}`);
    return wrist !== undefined && wrist >= 0 && within(rig.parents, wrist, rig.hips) ? [wrist] : [];
  });
  // A short-legged character such as Rem can have a much larger arm span.
  const span = wrists.length === 2 ? rig.bind.joints[wrists[0]].world.distanceTo(rig.bind.joints[wrists[1]].world) : 0;
  let hand: number | undefined, best = Math.max(rig.legLength * 0.35, span * 0.2);
  for (const wrist of wrists) {
    for (const i of parked) {
      const distance = idle.joints[i].world.distanceTo(idle.joints[wrist].world);
      if (distance < best) { best = distance; hand = wrist; }
    }
  }
  if (hand === undefined) return;
  const parents = new Set<number>();
  for (const end of [rig.parents[branch.root], hand]) {
    for (let i = end; i >= 0 && !rig.roleAt[i]; i = rig.parents[i]) parents.add(i);
  }
  return { hand, root: branch.root, parents: [...parents].sort((a, b) => a - b) };
}

/** Discover once at bind time, before outline copies are attached. */
export function discoverHeldItems(rig: Rig, clips: readonly AnimationClip[] = []): HeldItem[] {
  const indices = new Map(rig.nodes.map((node, i) => [node, i]));
  const branches: Branch[] = [];
  const owners = new Int32Array(rig.nodes.length);
  const body = new Set(rig.order);
  rig.nodes.forEach((node, i) => {
    const parent = owners[rig.parents[i]];
    if (parent) {
      owners[i] = parent;
      if (body.has(i) || semanticRole(node.name) || /cloth|^(?:rider|wing|tail|finger)(?:_|$)/i.test(node.name)) {
        branches[parent - 1].shared = 'body';
      }
      return;
    }
    const kind = branchKind(rig, i);
    if (kind && !body.has(i)) owners[i] = branches.push({ root: i, kind, weighted: new Set(), meshes: [] });
  });

  const separate = new Map<PropKind, HeldItem>();
  for (const [i, node] of rig.nodes.entries()) {
    if (!(node instanceof Mesh) || !node.visible) continue;
    const rigid = !(node instanceof SkinnedMesh) && owners[i] ? branches[owners[i] - 1] : undefined;
    const kind = meshKind(node) ?? rigid?.kind;
    const used = kind && new Set<number>();
    const branch = node instanceof SkinnedMesh ? inspectDraw(node, rig, owners, indices, branches, used) : undefined;
    if (branch) {
      branch.meshes.push(node);
      if (kind && (branch.kind === 'weapon' || branch.kind === 'prop')) branch.kind = kind;
    } else if (kind && used) {
      // A name is never permission to hide an entire mixed body draw.
      // Hand cards are a separate finger-weighted mesh on Wraith.
      if ([...used].some(j => j < 0 || (body.has(j) && !(kind === 'cards' && /^finger_/i.test(rig.nodes[j].name))))) continue;
      const item: HeldItem = separate.get(kind) ?? { id: kind, kind, roots: [], tracks: new Set(), meshes: [] };
      if (rigid) used.add(rigid.root);
      for (const j of used) {
        if (!body.has(j) && !protectedNode.test(rig.nodes[j].name)) item.tracks.add(j);
        item.side ??= sideOf(rig, j);
      }
      item.meshes.push(node);
      separate.set(kind, item);
    }
  }

  const items: HeldItem[] = [];
  // Some exports keep only the shop graph's default pose. Prefer an in-game
  // stand when both are present, since a shop pose can park props off-camera.
  const standing = clips.find(c => /^(?:weapon|primary)_stand_idle\d*$/i.test(c.name))
    ?? clips.find(c => /stand_idle/i.test(c.name)) ?? preferredHeroAnimation(clips);
  const idle = standing && new Pose(rig).copy(rig.bind);
  if (standing && idle) {
    applySamplers(idle, clipSamplers(rig, standing), 0);
    idle.update();
  }
  for (const branch of branches) {
    const { root, weighted, kind, shared, meshes } = branch;
    if (!weighted.size || (shared && !meshes.length)) continue;
    const tracks = new Set<number>();
    for (const i of weighted) {
      for (let j = i; j >= 0 && owners[j] === owners[root]; j = rig.parents[j]) tracks.add(j);
    }
    // A generic weapon pivot can carry a book or a brush inside the body mesh.
    const label = kind === 'weapon' && [...weighted].some(i => /^book_/i.test(rig.nodes[i].name)) ? 'book'
      : kind === 'weapon' && [...weighted].some(i => /^brush_/i.test(rig.nodes[i].name)) ? 'brush' : kind;
    const grip = idle && shared !== 'body' ? inferGrip(rig, branch, idle) : undefined;
    const placement = idle && grip ? { idle, grip, joints: [...tracks] } : undefined;
    const side = sideOf(rig, grip?.hand ?? root);
    items.push({ id: String(root), kind: label, side, roots: shared ? [] : [root], tracks, meshes, placement });
  }
  for (const [kind, draw] of separate) {
    if (idle && (kind === 'pigeon' || kind === 'rats')) {
      draw.placement = { idle, joints: [...draw.tracks] };
      draw.side = undefined;
    }
    const item = items.find(other => other.kind === kind);
    if (!item) items.push(draw);
    else {
      item.meshes.push(...draw.meshes);
      draw.tracks.forEach(i => item.tracks.add(i));
      if (item.placement) {
        for (const i of draw.tracks) {
          if (kindOf(rig.nodes[i].name) === kind && !item.placement.joints.includes(i)) item.placement.joints.push(i);
        }
      }
    }
  }
  return items;
}

/** A native export often keys every bone, including its unchanging bind
 * transform. Ignore static channels, quaternion sign flips and float noise. */
function moving(track: AnimationClip['tracks'][number]) {
  const { values, times } = track;
  const rotation = track.name.endsWith('.quaternion');
  const width = rotation ? 4 : 3;
  const stride = values.length / times.length;
  if (times.length < 2 || (stride !== width && stride !== width * 3)) return false;
  const start = stride === width * 3 ? width : 0;
  for (let i = start + stride; i < values.length; i += stride) {
    let delta = 0, inverse = 0;
    for (let j = 0; j < width; j++) {
      delta += (values[i + j] - values[start + j]) ** 2;
      inverse += (values[i + j] + values[start + j]) ** 2;
    }
    if (delta > 1e-8 && (!rotation || inverse > 1e-8)) return true;
  }
  return false;
}

export function nativeProps(rig: Rig, items: HeldItem[], clip: AnimationClip | undefined, mask: Mask, blend: number, driven: readonly number[]) {
  const visible = new Set<string>();
  if (!items.length) return { visible };
  const active = blend > 0 ? clip : undefined;
  const movingBones = new Set<number>();
  for (const track of active?.tracks ?? []) {
    if (!/\.(?:quaternion|position|scale)$/.test(track.name)) continue;
    const name = track.name.slice(0, track.name.lastIndexOf('.')).replace(/^.*\.bones\[([^\]]+)\]$/, '$1');
    const i = rig.names.get(name) ?? rig.nodes.findIndex(n => n.uuid === name);
    if (i >= 0 && moving(track)) movingBones.add(i);
  }
  const enabled = new Set<number>();
  const placements = items.flatMap(item => item.placement ? [{ ...item.placement, id: item.id }] : []);
  for (const item of items) {
    if (mask === 'right' && item.side === 'L') continue;
    if ([...item.tracks].some(i => movingBones.has(i))) {
      visible.add(item.id);
      if (!item.placement) item.tracks.forEach(i => enabled.add(i));
    }
  }
  // A detached item does not inherit the spine mask. Sample its own tracks
  // when the generic native layer doesn't cover this particular branch.
  driven.forEach(i => enabled.delete(i));
  if (!enabled.size && !placements.length) return { visible };
  const reference = placements.some(({ id }) => visible.has(id)) ? new Pose(rig).copy(rig.bind) : null;
  const channels = active && (reference || enabled.size) ? clipSamplers(rig, active) : [];
  const samplers = channels.filter(s => enabled.has(s.index));
  // The reference pose only needs the authored prop and wrist chains.
  // Avoid re-sampling face, cloth and leg channels on every physics step.
  const required = new Set<number>();
  for (const { id, grip, joints } of placements) {
    if (!visible.has(id)) continue;
    for (const i of joints) required.add(i);
    if (!grip) continue;
    for (const end of [grip.hand, grip.root]) {
      for (let i = end; i >= 0; i = rig.parents[i]) required.add(i);
    }
  }
  const order = [...required].sort((a, b) => a - b);
  const gripChannels = channels.filter(s => required.has(s.index));
  const rotation = new Quaternion(), position = new Vector3();
  return {
    visible,
    apply(pose: Pose, time: number) {
      const t = active && active.duration > 0 ? wrapTime(time, active.duration) : 0;
      for (const { index, channel, at } of samplers) {
        const values = at(t), j = pose.joints[index], rest = rig.bind.joints[index];
        if (channel === 'position') j.p.fromArray(values).lerp(rest.p, 1 - blend);
        if (channel === 'quaternion') j.q.fromArray(values).normalize().slerp(rest.q, 1 - blend);
        if (channel === 'scale') j.s = rest.s + (values[0] - rest.s) * blend;
      }
      // Keep the prop's authored motion relative to the wrist, even when
      // mixing the torso with a dance or pinning the hand in the pose editor.
      // A manual override on a pure dance uses the idle grip instead.
      if (reference) {
        applySamplers(reference, gripChannels, t);
        reference.update(order);
      }
      for (const { id, grip, joints, idle } of placements) {
        const source = reference && visible.has(id) ? reference : idle;
        for (const i of joints) {
          const a = pose.joints[i], b = source.joints[i];
          a.p.copy(b.p);
          a.q.copy(b.q);
          a.s = b.s;
        }
        if (!grip) continue;
        const { root, hand, parents } = grip;
        for (const i of parents) pose.updateJoint(i);
        const from = source.joints[hand], to = pose.joints[hand], prop = source.joints[root];
        rotation.copy(from.rotation).invert().premultiply(to.rotation);
        position.subVectors(prop.world, from.world).applyQuaternion(rotation).add(to.world);
        pose.setPosition(root, position);
        pose.setRotation(root, rotation.multiply(prop.rotation));
      }
    },
  };
}

export function visibleProps(items: HeldItem[], automatic: ReadonlySet<string>, overrides: PropOverrides) {
  return new Set(items.filter(item => overrides[item.id] ?? automatic.has(item.id)).map(item => item.id));
}

/** Called after writePose has restored this frame's scales and before the
 * world matrices are updated. Never bake a display override into a Pose. */
export function applyPropVisibility(rig: Rig, items: HeldItem[], visible: ReadonlySet<string>) {
  for (const item of items) {
    const show = visible.has(item.id);
    for (const mesh of item.meshes) mesh.visible = show;
    if (!show) for (const i of item.roots) rig.nodes[i].scale.setScalar(0);
  }
}
