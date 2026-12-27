import { Bone, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { bakeMotion, TICKS_PER_SECOND } from './bake';
import { createDance, DANCES, type Dance } from './dances';
import { solePosition } from './footLock';
import { createPlayer, UNEDITED } from './player';
import { bindRig, DIGITS, lengths, Pose, SIDES, type Role } from './rigMapping';
import { makeRig } from './testRig';

function rigWithFingers() {
  const rig = makeRig({ size: 1.7, separate: true });
  for (const side of SIDES) {
    for (const [d, digit] of DIGITS.entries()) {
      let parent = rig.nodes[rig.roles[`hand_${side}`]!];
      for (let i = 0; i < 3; i++) {
        const bone = new Bone();
        bone.name = `finger_${digit}_${i}_${side}`;
        if (i === 0) bone.position.set(0, -0.085, (2.5 - d) * 0.02);
        else bone.position.set(0, -0.036, 0.008);
        parent.add(bone);
        parent = bone;
      }
    }
  }
  return bindRig(rig.nodes[0]);
}

function gesture(dance: Dance, seconds: number) {
  const { rig, sample } = createDance(dance, rigWithFingers());
  const pose = new Pose(rig);
  sample(seconds, pose);
  const point = (role: Role) => pose.joints[rig.roles[role]!].world;
  const direction = (a: Role, b: Role) => point(b).clone().sub(point(a)).normalize();
  const bend = (digit: typeof DIGITS[number]) => direction(`${digit}0_R`, `${digit}1_R`)
    .angleTo(direction(`${digit}1_R`, `${digit}2_R`));
  const gaze = new Vector3(0, 0, 1).applyQuaternion(pose.joints[rig.roles.head!].rotation);
  return { point, direction, bend, gaze };
}

describe('studio choreography', () => {
  it.each(Object.keys(DANCES) as Dance[])('%s has a closed seam, finite joints and constant limb lengths', dance => {
    const target = rigWithFingers();
    const { rig, sample, duration, planted } = createDance(dance, target);
    expect(rig).not.toBe(target);
    expect(rig.legLength).toBeCloseTo(1, 9);
    expect(duration).toBe(DANCES[dance].duration);
    const pose = new Pose(rig), first = new Pose(rig);
    sample(0, first);
    sample(duration - 1e-7, pose);
    const maxGap = Math.max(...rig.order.map(i => first.joints[i].world.distanceTo(pose.joints[i].world)));
    expect(maxGap).toBeLessThan(1e-5);
    const maxTurn = Math.max(...rig.order.map(i => first.joints[i].rotation.angleTo(pose.joints[i].rotation)));
    expect(maxTurn).toBeLessThan(1e-5);
    let error = 0;
    for (let i = 0; i < duration * 60; i++) {
      const t = i / 60;
      sample(t, pose);
      const flags = planted!(t);
      expect(flags).toHaveLength(2);
      for (const k of rig.order) {
        const j = pose.joints[k];
        if (!Number.isFinite(j.world.lengthSq())) throw new Error(`Invalid joint ${k} at ${t}`);
        error = Math.max(error, Math.abs(j.q.length() - 1));
      }
      for (const leg of rig.legs) {
        const [upper, lower] = lengths(pose, leg);
        const [a, b] = lengths(rig.bind, leg);
        error = Math.max(error, Math.abs(upper - a), Math.abs(lower - b));
      }
    }
    expect(error).toBeLessThan(1e-8);
  });

  // B means double support, a dash means flight. The other letters name
  // the planted shoe. Condense consecutive ticks to test the full phrase.
  it.each([
    ['chicken', 'B'], ['macarena', 'B-B'], ['disco', 'B'], ['robot', 'B' + 'RBLB'.repeat(4)],
    ['taunt', 'B' + 'R-RBL-LB'.repeat(4)], ['trex', 'BRBLBRBLB'], ['zombie', 'BLBRBLBRB'],
    ['flex', 'B'], ['airguitar', 'B'], ['cheer', 'B-B-B-B'], ['cinema', 'B'],
  ] as const)('%s locks each stance without clamping or erasing the flight phase', (dance, expected) => {
    const rig = makeRig(), take = bakeMotion(createDance(dance, rig), rig);
    const player = createPlayer(rig, take, { footIK: true, blend: 0, mask: 'upper', phase: 0, edit: UNEDITED });
    const camera = new Vector3(0, 2, 4);
    let supports = '', clamped = 0, slip = 0;
    for (let frame = 0; frame <= Math.round(take.duration * TICKS_PER_SECOND); frame++) {
      player.evaluate(frame / TICKS_PER_SECOND, camera);
      const { leftPlanted, rightPlanted, limited, maxSlipPct } = player.metrics();
      const contact = leftPlanted ? (rightPlanted ? 'B' : 'L') : (rightPlanted ? 'R' : '-');
      if (!supports.endsWith(contact)) supports += contact;
      clamped += limited.length;
      slip = Math.max(slip, maxSlipPct);
    }
    expect(supports).toBe(expected);
    expect(clamped).toBe(0);
    expect(slip).toBeLessThan(1e-6);
  });

  it('claps four times after the chicken squat and opens both arms between claps', () => {
    const { rig, sample } = createDance('chicken', makeRig());
    const pose = new Pose(rig);
    const separation = (beat: number) => {
      sample(beat * 0.45, pose);
      return pose.joints[rig.roles.hand_L!].world.distanceTo(pose.joints[rig.roles.hand_R!].world);
    };
    for (const beat of [6.25, 6.75, 7.25, 7.75]) {
      expect(separation(beat)).toBeLessThan(0.1);
      expect(separation(beat + 0.25)).toBeGreaterThan(0.6);
    }
  });

  it('points a straight index, closes a fist and spreads the waving hand', () => {
    const disco = gesture('disco', 0.22);
    expect(disco.direction('index0_R', 'index2_R').y).toBeGreaterThan(0.5);
    expect(disco.bend('index')).toBeLessThan(0.01);
    expect(disco.bend('middle')).toBeGreaterThan(1.4);
    const fist = gesture('cheer', 0.32), wave = gesture('cheer', 1.5);
    expect(fist.bend('index')).toBeGreaterThan(1.4);
    expect(wave.bend('index')).toBeLessThan(0.1);
    expect(wave.point('index2_R').distanceTo(wave.point('pinky2_R'))).toBeGreaterThan(0.09);
  });

  it('leads the Macarena with the right arm, flips the palms and crosses the wrists', () => {
    const first = gesture('macarena', 0.24), crossed = gesture('macarena', 1.54);
    expect(first.point('hand_R').z - first.point('hand_L').z).toBeGreaterThan(0.2);
    for (const side of SIDES) {
      const palm = (t: number) => gesture('macarena', t).direction(`index0_${side}`, `pinky0_${side}`);
      expect(palm(0.49).dot(palm(1))).toBeLessThan(-0.8);
    }
    expect(crossed.point('hand_R').x).toBeGreaterThan(crossed.point('hand_L').x);
  });

  it('keeps the robot elbows square during snaps and holds', () => {
    for (const t of [0, 0.1, 0.24, 0.56, 1.47]) {
      const { direction } = gesture('robot', t);
      for (const side of SIDES) {
        const arm = direction(`upperArm_${side}`, `lowerArm_${side}`);
        const forearm = direction(`lowerArm_${side}`, `hand_${side}`);
        expect(Math.abs(arm.dot(forearm))).toBeLessThan(0.15);
      }
    }
  });

  it('holds the brow salute through both kicks without covering the eyes', () => {
    for (const t of [0.19, 0.54]) {
      const { direction, point } = gesture('taunt', t);
      const index = direction('index0_R', 'index2_R');
      expect(point('index0_R').y).toBeGreaterThan(point('head').y);
      expect(index.y).toBeGreaterThan(0.9);
      expect(Math.abs(index.dot(direction('thumb0_R', 'thumb2_R')))).toBeLessThan(0.4);
    }
  });

  it('moves the salute to the temple for a head set far in front of the shoulders', () => {
    const target = makeRig();
    target.nodes[target.roles.head!].position.set(0, 0, 0.42);
    const { rig, sample } = createDance('taunt', bindRig(target.nodes[0]));
    const pose = new Pose(rig);
    for (const t of [0.19, 0.54]) {
      sample(t, pose);
      const head = pose.joints[rig.roles.head!], wrist = pose.joints[rig.roles.hand_R!].world;
      const offset = wrist.clone().sub(head.world).applyQuaternion(head.rotation.clone().invert());
      expect(offset.x).toBeLessThan(-0.22);
      expect(offset.z).toBeGreaterThan(0.1);
    }
  });

  it('holds both palms high through the appreciative nod in Absolute Cinema', () => {
    const rise = gesture('cinema', 1.2), nod = gesture('cinema', 1.91);
    expect(rise.gaze.y - nod.gaze.y).toBeGreaterThan(0.3);
    for (const { point, direction } of [rise, nod]) {
      for (const side of SIDES) {
        expect(point(`hand_${side}`).y).toBeGreaterThan(point('head').y);
        expect(direction(`lowerArm_${side}`, `hand_${side}`).y).toBeGreaterThan(0.8);
        expect(direction(`index0_${side}`, `index2_${side}`).y).toBeGreaterThan(0.8);
      }
    }
  });

  it('joins both wrists on two separate accents, opens them and crosses the forearms', () => {
    const { rig, sample } = createDance('groove', makeRig());
    const pose = new Pose(rig);
    const left = pose.joints[rig.roles.hand_L!], right = pose.joints[rig.roles.hand_R!];
    for (const time of [0.225, 0.725]) {
      sample(time, pose);
      expect(left.world.distanceTo(right.world)).toBeLessThan(0.1);
    }
    sample(0.47, pose);
    expect(left.world.distanceTo(right.world)).toBeGreaterThan(0.7);
    sample(2.21, pose);
    expect(left.world.x).toBeLessThan(right.world.x);
  });

  it('counter-rotates the hips and shoulders and alternates behind the belt', () => {
    const { rig, sample } = createDance('floss', makeRig());
    const pose = new Pose(rig);
    const left = pose.joints[rig.roles.hand_L!], right = pose.joints[rig.roles.hand_R!];
    sample(0.4, pose);
    expect(left.world.z).toBeLessThan(0);
    expect(right.world.z).toBeGreaterThan(0);
    sample(1.6, pose);
    expect(left.world.z).toBeGreaterThan(0);
    expect(right.world.z).toBeLessThan(0);
    sample(0.2, pose);
    expect(pose.joints[rig.hips].rotation.y * pose.joints[rig.spines.at(-1)!].rotation.y).toBeLessThan(0);
  });

  it('keeps the shuffle supports alternating and measures real pre- and post-IK slip', () => {
    const rig = makeRig();
    const take = bakeMotion(createDance('shuffle', rig), rig);
    const camera = new Vector3(1, 1.5, 5);
    for (const footIK of [false, true]) {
      const player = createPlayer(rig, take, { footIK, blend: 0, mask: 'upper', phase: 0, edit: UNEDITED });
      let supports = '';
      for (let i = 0; i < 384; i++) {
        player.evaluate(i / 120, camera);
        const { leftPlanted, rightPlanted } = player.metrics();
        const contact = leftPlanted ? 'L' : rightPlanted ? 'R' : '';
        if (contact && !supports.endsWith(contact)) supports += contact;
      }
      expect(supports).toBe('LRLRLRLR');
      const result = player.metrics();
      if (footIK) expect(result.maxSlipPct).toBeLessThan(1e-5);
      else expect(result.p95SlipPct).toBeGreaterThan(10);
    }
  });

  it('preserves an airborne jump and lands with both shoes on the floor', () => {
    const rig = makeRig(), take = bakeMotion(createDance('hype', rig), rig);
    const player = createPlayer(rig, take, { footIK: true, blend: 0, mask: 'upper', phase: 0, edit: UNEDITED });
    for (const [time, airborne] of [[1.295, true], [1.54, false], [2.895, true], [3.12, false]] as const) {
      const pose = player.evaluate(time, new Vector3(0, 2, 4));
      expect(player.metrics()).toMatchObject({ leftPlanted: !airborne, rightPlanted: !airborne });
      for (const shoe of take.shoes) {
        const height = solePosition(pose, shoe).y;
        if (airborne) expect(height).toBeGreaterThan(0.22);
        else expect(height).toBeCloseTo(0, 6);
      }
    }
  });

  it('keeps the hop height but shortens a forward kick behind a closed hem', () => {
    const target = makeRig(), root = target.nodes[0];
    function heights() {
      const { rig, sample } = createDance('hype', bindRig(root));
      const pose = new Pose(rig);
      return [0.56, 1.295].map(time => {
        sample(time, pose);
        return pose.joints[rig.legs[0].end].world.y;
      });
    }
    const normal = heights();
    for (const z of [-0.2, 0.2]) {
      for (const x of [-0.08, 0.08]) for (const y of [0.2, 0.3, 0.4]) {
        const panel = new Bone();
        panel.name = '$cloth_m0p' + root.children.length;
        panel.position.set(x, y, z);
        root.add(panel);
      }
      const [kick, jump] = heights();
      if (z < 0) expect(kick).toBeCloseTo(normal[0], 8);
      else expect(kick).toBeLessThan(normal[0] * 0.8);
      expect(jump).toBeCloseTo(normal[1], 8);
    }
  });
});
