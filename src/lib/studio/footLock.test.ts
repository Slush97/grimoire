import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { bakeMotion } from './bake';
import { createDance, DANCES, type Dance } from './dances';
import { calibrateShoes, detectContacts, footPass, slipStats, solePosition } from './footLock';
import { Pose } from './rigMapping';
import { makeRig } from './testRig';

describe('contact pass', () => {
  it('uses authored markers below the matching ankle and ignores root sockets', () => {
    const rig = makeRig();
    const shoes = calibrateShoes(rig, [
      { name: 'sole_L', bone: 'ball_L', position: [0, -0.035, 0.012], rotation: [0, 0, 0, 1] },
      { name: 'sole_R', bone: 'root_motion', position: [0, 0, 0], rotation: [0, 0, 0, 1] },
    ]);
    expect(shoes.map(s => s.attached)).toEqual([true, false]);
    for (const shoe of shoes) expect(solePosition(rig.bind, shoe).y).toBeCloseTo(0);
  });
  it('uses height and tangential speed hysteresis and rejects a brief brush', () => {
    const points = Array.from({ length: 20 }, (_, i) => new Vector3(i > 13 ? (i - 13) * 0.005 : 0, i < 6 ? 0 : i < 10 ? 0.03 : i < 12 ? 0.05 : 0, 0));
    const flags = detectContacts(points, 0.01, 1);
    expect(flags.slice(0, 10).every(Boolean)).toBe(true);
    expect(flags.slice(10).some(Boolean)).toBe(false);
  });
  it.each([0, Math.PI / 2])('detects independent root motion exactly once with wrapper tilt %f', tilt => {
    const source = makeRig({ tilt, separate: true }), target = makeRig();
    function contacts(cancelMotion: boolean) {
      return bakeMotion({
        rig: source, duration: 1,
        sample(t, pose) {
          pose.copy(source.bind);
          const root = pose.joints[source.roles.root!], hip = pose.joints[source.hips];
          root.p.set(0.75 * t, 0, 0);
          root.q.setFromAxisAngle(new Vector3(0, 1, 0), t);
          if (cancelMotion) {
            hip.q.copy(root.q).invert();
            hip.p.sub(root.p).applyQuaternion(hip.q);
          }
          pose.update();
        },
      }, target).contacts;
    }
    for (const track of contacts(false)) expect(track.filter(c => c?.planted)).toHaveLength(0);
    for (const track of contacts(true)) expect(track.filter(c => c?.planted)).toHaveLength(120);
  });
  it('keeps both partially planted feet reachable through the landing fade', () => {
    const rig = makeRig(), pose = new Pose(rig), shoes = calibrateShoes(rig);
    const contacts = shoes.map((shoe, i) => ({
      planted: false, weight: i ? 0.4 : 0.75,
      position: solePosition(pose, shoe), orientation: pose.joints[rig.legs[i].end].rotation.clone(),
    }));
    pose.joints[rig.hips].p.y += 0.06;
    pose.update();
    const pass = footPass(rig, pose, shoes, contacts, true);
    expect(pass.clamped).toEqual([]);
    expect(pass.correction).toBeLessThan(0);
    for (const [i, shoe] of shoes.entries()) {
      expect(solePosition(pose, shoe).y).toBeCloseTo(0.06 * (1 - contacts[i].weight), 8);
    }
  });
  it.each(Object.keys(DANCES) as Dance[])('locks %s with continuous loop and deterministic seeks', dance => {
    const rig = makeRig(), pose = new Pose(rig);
    const take = bakeMotion(createDance(dance, rig), rig);
    const drift: number[][] = [[], []];
    let air = 0;
    for (let i = 0; i < take.contacts[0].length; i++) {
      const contacts = take.sample(i * take.dt, pose);
      drift[0].push(...footPass(rig, pose, take.shoes, contacts, false).slip);
      const locked = footPass(rig, pose, take.shoes, contacts, true);
      drift[1].push(...locked.slip);
      const height = Math.min(...take.shoes.map(shoe => solePosition(pose, shoe).y));
      expect(height).toBeGreaterThan(-1e-6);
      air = Math.max(air, height);
    }
    expect(drift[1].length).toBeGreaterThan(100);
    expect(slipStats(drift[0]).p95SlipPct).toBeGreaterThan(0.1);
    expect(slipStats(drift[1]).maxSlipPct).toBeLessThan(1e-6);
    if (dance === 'hype') expect(air).toBeGreaterThan(0.25);
    const ankle = (t: number) => {
      const contacts = take.sample(t, pose);
      footPass(rig, pose, take.shoes, contacts, true);
      return pose.joints[rig.legs[0].end].world.clone();
    };
    const first = ankle(0);
    ankle(1.14);
    expect(ankle(0).distanceTo(first)).toBeLessThan(1e-10);
    expect(ankle(take.duration).distanceTo(first)).toBeLessThan(1e-5);
  });
});
