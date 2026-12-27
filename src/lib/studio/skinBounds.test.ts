import { Bone, BufferGeometry, Float32BufferAttribute, Quaternion, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { calibrateShoes, solePosition } from './footLock';
import { bindRig, Pose } from './rigMapping';
import { skinBounds } from './skinBounds';
import { makeRig } from './testRig';

it('finds the floor under a tilted boot even with mixed ankle and shin weights', () => {
  const body = makeRig();
  const ankle = body.legs[0].end;
  const corners: Vector3[] = [];
  for (const x of [-0.05, 0.05]) for (const y of [-0.14, -0.03]) for (const z of [-0.09, 0.17])
    corners.push(new Vector3(x, y, z));
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(corners.flatMap(p => p.clone().add(body.bind.joints[ankle].world).toArray()), 3));
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(corners.flatMap(() => [1, 0, 0, 0]), 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(corners.flatMap(() => [0.1, 0.9, 0, 0]), 4));
  const mesh = new SkinnedMesh(geometry);
  const bones = [body.nodes[ankle] as Bone, body.nodes[body.legs[0].lower] as Bone];
  body.nodes[0].add(mesh);
  body.nodes[0].updateMatrixWorld(true);
  mesh.bind(new Skeleton(bones));
  const rig = bindRig(body.nodes[0]), pose = new Pose(rig);
  const bounds = skinBounds(rig);
  expect(skinBounds(rig)).toBe(bounds);
  expect(bounds.box.min.y).toBeCloseTo(-0.04, 6);
  const [boot, bare] = calibrateShoes(rig);
  expect(boot.surface?.ankle).toBe(ankle);
  expect(bare.surface).toBeUndefined();
  for (const angle of [-0.47, 0, 0.65]) {
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), angle);
    pose.setRotation(ankle, rotation);
    pose.update();
    const lowest = Math.min(...corners.map(v => v.clone().applyQuaternion(rotation).y));
    expect(solePosition(pose, boot).y).toBeCloseTo(pose.joints[ankle].world.y + lowest, 6);
  }
  mesh.skeleton.dispose();
  geometry.dispose();
});
