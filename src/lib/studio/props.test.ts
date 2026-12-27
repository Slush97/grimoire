import { AnimationClip, Bone, BufferGeometry, Float32BufferAttribute, Group, Mesh, QuaternionKeyframeTrack,
  Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3, VectorKeyframeTrack, type Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { discoverHeldItems, nativeProps, visibleProps } from './props';
import { writePose } from './player';
import { bindRig, Pose } from './rigMapping';
import { makeRig } from './testRig';

function joint(parent: Object3D, name: string) {
  const b = new Bone();
  b.name = name;
  parent.add(b);
  return b;
}

// Input per vertex is the index of its bone, or two bones with mixed weights.
function draw(scene: Object3D, name: string, bones: Bone[], vertices: (number | [number, number])[], index?: number[]) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(vertices.flatMap((_, i) => [i % 2, i % 3, 0]), 3));
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(vertices.flatMap(v =>
    typeof v === 'number' ? [v, 0, 0, 0] : [...v, 0, 0]), 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(vertices.flatMap(v =>
    typeof v === 'number' ? [1, 0, 0, 0] : [0.9, 0.1, 0, 0]), 4));
  if (index) geometry.setIndex(index);
  const mesh = new SkinnedMesh(geometry);
  mesh.name = name;
  mesh.bind(new Skeleton(bones));
  scene.add(mesh);
  return mesh;
}

function setup() {
  const base = makeRig();
  const scene = base.nodes[0];
  const motion = base.nodes[base.roles.root!];
  const hand = base.nodes[base.roles.hand_R!] as Bone;
  const bind = (clips: AnimationClip[] = []) => {
    const rig = bindRig(scene);
    const items = discoverHeldItems(rig, clips);
    const carrier = new Group();
    carrier.add(scene);
    const pose = new Pose(rig).copy(rig.bind);
    const write = (...ids: string[]) => writePose(rig, pose, carrier, 1, items, new Set(ids));
    return { rig, items, pose, write };
  };
  return { motion, scene, hand, bind };
}

describe('held item discovery and writeback', () => {
  it('separates Mina’s pivot and umbrella in a shared body buffer and never shrinks the hand', () => {
    const { scene, motion, hand, bind } = setup();
    const pivot = joint(motion, 'weaponPivot'), gun = joint(pivot, 'weapon');
    joint(gun, 'weaponHand_R');
    const umbrella = joint(motion, 'umbrella'), rib = joint(umbrella, 'rib_a_0');
    const bones = [hand, gun, umbrella, rib];
    const body = draw(scene, 'body', bones, [0, 0, 0, 1, 1, 1, 2, 3, [2, 3]]);
    const glass = draw(scene, 'body_6', bones, [0, 0, 0, 1, 1, 1], [3, 4, 5]);
    const { rig, items, pose, write } = bind();
    expect(items.map(i => i.kind)).toEqual(['weapon', 'umbrella']);
    const [weapon, shade] = items;
    expect(weapon.meshes).toEqual([glass]);
    expect(shade.meshes).toEqual([]);
    expect(weapon.tracks.has(rig.nodes.indexOf(gun))).toBe(true);
    expect(weapon.tracks.has(rig.nodes.indexOf(hand))).toBe(false);
    write();
    expect(umbrella.scale.toArray()).toEqual([0, 0, 0]);
    expect(pivot.scale.toArray()).toEqual([0, 0, 0]);
    expect(hand.scale.toArray()).toEqual([1, 1, 1]);
    expect(body.visible).toBe(true);
    expect(glass.visible).toBe(false);
    expect(pose.joints[weapon.roots[0]].s).toBe(1);
    pose.joints[shade.roots[0]].s = 0.7;
    write(shade.id);
    expect(umbrella.scale.x).toBeCloseTo(0.7);
    expect(pivot.scale.x).toBe(0);
    write(weapon.id);
    expect(glass.visible).toBe(true);
    expect(pivot.scale.x).toBe(1);
    expect(umbrella.scale.x).toBe(0);
  });

  it.each<{ name: string; weights: (number | [number, number])[] }>([
    { name: 'a hand-weighted vertex', weights: [[0, 1], 1, 1] },
    { name: 'a triangle spanning rigid joints', weights: [0, 0, 1] },
  ])('protects a prop that shares $name with the body even across separate draws', ({ weights }) => {
    const { scene, motion, hand, bind } = setup();
    const weapon = joint(motion, 'weaponPivot');
    const mixed = draw(scene, 'gun', [hand, weapon], weights);
    const dedicated = draw(scene, 'barrel', [hand, weapon], [1, 1, 1]);
    const { items, write } = bind();
    expect(items).toHaveLength(1);
    expect(items[0].roots).toEqual([]);
    write();
    expect(weapon.scale.x).toBe(1);
    expect(mixed.visible).toBe(true);
    expect(dedicated.visible).toBe(false);
  });

  it('uses topology for anonymous detached roots but protects cloth, IK, body appendages and unweighted sockets', () => {
    const { scene, motion, bind } = setup();
    for (const name of ['$cloth_m0p14', 'arm_R_IKTARGET', 'hand_L_IK_target', 'wing_0_L', 'tail_0', 'rider_pelvis',
      'finger_middle_0_L', 'weaponAimIntent', 'attachWorld', 'leg_R_OFFSET', 'orphan_02']) {
      draw(scene, 'body', [joint(motion, name)], [0, 0, 0]);
    }
    joint(motion, 'weaponPivot');
    const { items, rig } = bind();
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('prop');
    expect(rig.nodes[items[0].roots[0]].name).toBe('orphan_02');
  });

  it('leaves clothing and integrated equipment visible, and toggles separate child meshes without scaling an arm', () => {
    const { scene, hand, bind } = setup();
    const prop = new Group();
    prop.name = 'briefcase';
    prop.add(new Mesh(), new Mesh());
    scene.add(prop);
    const sword = new Mesh();
    joint(hand, 'rapier').add(sword);
    const belt = new Mesh();
    belt.name = 'yamato_weapon_beltscabbard';
    scene.add(belt);
    const { items, write } = bind();
    expect(items.map(item => item.kind).sort()).toEqual(['briefcase', 'sword']);
    write();
    expect(prop.children.every(child => !child.visible)).toBe(true);
    expect(sword.visible).toBe(false);
    expect(hand.scale.x).toBe(1);
    expect(belt.visible).toBe(true);
    write(...items.map(item => item.id));
    expect(prop.children.every(child => child.visible)).toBe(true);
    expect(sword.visible).toBe(true);
  });

  it('groups dedicated companion draws, restores their idle anchors and leaves their appendages alone', () => {
    const { scene, bind } = setup();
    const spine = scene.getObjectByName('spine_3')!;
    const rats = [0, 1, 2].map(i => {
      const pelvis = joint(spine, `minion${i}_pelvis`);
      const tail = joint(pelvis, `minion${i}_tail_0`);
      const mesh = draw(scene, `ratking_minion${i}_model`, [pelvis, tail], [0, [0, 1], 1]);
      return { mesh, pelvis, tail };
    });
    const bird = joint(spine, 'pidge_pelvis');
    const wing = joint(bird, 'pidge_wing_L');
    const pigeon = draw(scene, 'baba_pidge_folded_model', [bird, wing], [0, [0, 1], 1]);
    const clip = new AnimationClip('ui_shop', 1, [
      new VectorKeyframeTrack('pidge_pelvis.position', [0], [0.1, 0.2, 0.3]),
    ]);
    const { rig, pose, items, write } = bind([clip]);
    expect(items.map(item => item.kind)).toEqual(['rats', 'pigeon']);
    expect(items.flatMap(item => item.roots)).toEqual([]);
    const dance = nativeProps(rig, items, undefined, 'upper', 0, []);
    dance.apply?.(pose, 0);
    write();
    expect(pigeon.visible).toBe(false);
    expect(rats.every(rat => !rat.mesh.visible && rat.tail.scale.x === 1)).toBe(true);
    write('pigeon');
    expect(pigeon.visible).toBe(true);
    expect(bird.position.y).toBeCloseTo(0.2);
    expect(wing.scale.x).toBe(1);
    expect(rats.every(rat => !rat.mesh.visible)).toBe(true);
  });

  it('allows a cable split across dedicated weapon controls to move, never to shrink', () => {
    const { scene, motion, hand, bind } = setup();
    const spine = scene.getObjectByName('spine_2')!;
    const pivot = joint(motion, 'weaponPivot');
    const gun = joint(pivot, 'weapon');
    const cable = joint(spine, 'weapon_fuelcable6');
    const barrel = draw(scene, 'primary_weapon_only', [gun], [0, 0, 0]);
    const wire = draw(scene, 'primary_weapon_only', [gun, cable], [0, [0, 1], 1]);
    const clip = new AnimationClip('weapon_idle', 1, [
      new VectorKeyframeTrack('weapon.position', [0], hand.getWorldPosition(new Vector3()).toArray()),
    ]);
    const { items, write } = bind([clip]);
    expect(items).toHaveLength(1);
    expect(items[0].placement?.grip).toBeDefined();
    expect(items[0].roots).toEqual([]);
    write();
    expect(barrel.visible || wire.visible).toBe(false);
    expect(pivot.scale.x).toBe(1);
    expect(cable.scale.x).toBe(1);
  });

  it('separates both guns and masks out the left-hand branch on right-arm takes', () => {
    const { scene, hand, bind } = setup();
    const left = joint(scene.getObjectByName('hand_L')!, 'weapon_hand_L');
    const right = joint(hand, 'weapon_hand_R');
    draw(scene, 'pair', [left, right], [0, 0, 0, 1, 1, 1]);
    const { rig, items } = bind();
    expect(items.map(item => item.side).sort()).toEqual(['L', 'R']);
    const clip = new AnimationClip('fire', 1, [left, right].map(gun =>
      new VectorKeyframeTrack(gun.uuid + '.position', [0, 1], [1, 2, 3, 3, 2, 1])));
    const { visible } = nativeProps(rig, items, clip, 'right', 1, []);
    expect(visible).toEqual(new Set([items.find(item => item.side === 'R')!.id]));
  });

  it('anchors a parked prop to the edited wrist using its idle grip or moving native offset', () => {
    const { scene, hand, motion, bind } = setup();
    const umbrella = joint(motion, 'umbrella');
    draw(scene, 'body', [umbrella], [0, 0, 0]);
    const wrist = hand.getWorldPosition(new Vector3());
    const offset = (x: number) => wrist.clone().add(new Vector3(x, 0, 0)).toArray();
    const idle = new AnimationClip('stand_idle', 1, [new VectorKeyframeTrack('umbrella.position', [0], offset(0.08))]);
    const { rig, items, pose } = bind([idle]);
    const root = items[0].roots[0];
    const right = rig.roles.hand_R!;
    expect(items[0].placement?.grip?.hand).toBe(right);
    pose.joints[right].p.y += 0.2;
    pose.joints[right].q.setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
    pose.update(rig.order);
    const edited = pose.joints[right].world.clone();
    const dance = nativeProps(rig, items, undefined, 'upper', 1, []);
    expect(dance.visible.size).toBe(0);
    dance.apply?.(pose, 0);
    expect(pose.joints[root].world.x).toBeCloseTo(edited.x);
    expect(pose.joints[root].world.y).toBeCloseTo(edited.y + 0.08);
    const cast = new AnimationClip('cast', 1, [new VectorKeyframeTrack('umbrella.position', [0, 1],
      [...offset(0.08), ...offset(0.2)])]);
    const native = nativeProps(rig, items, cast, 'upper', 1, []);
    expect(native.visible.has(items[0].id)).toBe(true);
    native.apply?.(pose, 0.5);
    expect(pose.joints[root].world.y).toBeCloseTo(edited.y + 0.14);
    expect(pose.joints[right].world).toEqual(edited);
    expect(rig.bind.joints[root].world.length()).toBe(0);
  });

  it('requires actual motion, ignores quaternion sign flips and lets a manual off override a native clip', () => {
    const { scene, motion, bind } = setup();
    const weapon = joint(motion, 'weaponPivot'), umbrella = joint(motion, 'umbrella');
    draw(scene, 'pair', [weapon, umbrella], [0, 0, 0, 1, 1, 1]);
    const { rig, items, pose } = bind();
    const clip = new AnimationClip('cast', 1, [
      new QuaternionKeyframeTrack('weaponPivot.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, -1]),
      new VectorKeyframeTrack('weaponPivot.position', [0, 1], [1, 1, 1, 1, 1, 1.000001]),
      new VectorKeyframeTrack('umbrella.position', [0, 1], [0, 0, 0, 0, 4, 0]),
    ]);
    const [gun, shade] = items;
    expect(nativeProps(rig, items, undefined, 'upper', 1, []).visible.size).toBe(0);
    expect(nativeProps(rig, items, clip, 'upper', 0, []).visible.size).toBe(0);
    const auto = nativeProps(rig, items, clip, 'upper', 0.5, []);
    expect(auto.visible).toEqual(new Set([shade.id]));
    auto.apply?.(pose, 1.5);
    expect(pose.joints[shade.roots[0]].p.y).toBeCloseTo(1);
    expect(visibleProps(items, auto.visible, { [shade.id]: false, [gun.id]: true })).toEqual(new Set([gun.id]));
    expect(visibleProps(items, auto.visible, {})).toEqual(auto.visible);
  });
});
