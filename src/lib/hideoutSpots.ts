import * as THREE from 'three';
import type { HideoutTrain } from './source2MapData';
import { SOURCE_TO_GLTF } from './hideoutTransform';

export const HIDEOUT_SPOT_IDS = ['ice-rink', 'fireplace', 'news-desk', 'main-floor'] as const;
export type HideoutSpotId = (typeof HIDEOUT_SPOT_IDS)[number];
export const DEFAULT_HIDEOUT_SPOT: HideoutSpotId = 'ice-rink';

/** Source inches and the map yaw from the hero toward the viewer. The heights
 * are seeds for the floor ray, measured on the compiled dl_hideout world node.
 * The surface can move between the winter and regular versions of the room. */
export interface HideoutSpot {
  anchor: [number, number, number];
  heading: number;
}

export const HIDEOUT_SPOTS: Record<HideoutSpotId, HideoutSpot> = {
  'ice-rink': { anchor: [11291, -5993, -350.5], heading: -58 },
  fireplace: { anchor: [11243, -5493, -349.49], heading: -63 },
  'news-desk': { anchor: [11683, -6190, -343.89], heading: 64 },
  'main-floor': { anchor: [11661, -6138, -341.24], heading: -18 },
};

// The winter rink is snow worn through over the floorboards. Its rim is the
// salt-line mesh around playbutton_salt_circle, from 132 to 150 Source inches.
export const HIDEOUT_RINK = { x: 11225.75, y: -6089, z: -350.5, inside: 132, outside: 150 };

/** The exported movers, children, particle control points and light boxes are
 * all in the same Source frame. Move that frame once per car, including any
 * nested wagon children. CurvePath measures distance along each cubic. */
export function createHideoutTrain(train: HideoutTrain) {
  const path = new THREE.CurvePath<THREE.Vector3>();
  train.nodes.forEach((node, i) => {
    const next = train.nodes[(i + 1) % train.nodes.length];
    const a = new THREE.Vector3(...node.origin), b = new THREE.Vector3(...next.origin);
    path.add(new THREE.CubicBezierCurve3(a, a.clone().add(new THREE.Vector3(...node.outgoing)),
      b.clone().add(new THREE.Vector3(...next.incoming)), b));
  });
  const length = path.getLength();
  if (!(length > 0) || !train.cars.length) return null;
  const point = (distance: number, out: THREE.Vector3) => path.getPoint(THREE.MathUtils.euclideanModulo(distance, length) / length, out);
  const front = new THREE.Vector3(), rear = new THREE.Vector3(), forward = new THREE.Vector3();
  const up = new THREE.Vector3(0, 0, 1), left = new THREE.Vector3(), normal = new THREE.Vector3();
  // starts_at_closest_point uses the lead mover's map spawn, not knot zero.
  const spawn = new THREE.Vector3().fromArray(train.cars[0].matrix, 12);
  let start = 0, nearest = Infinity;
  for (let i = 0; i < 4096; i++) {
    const distance = i * length / 4096;
    const error = point(distance, front).distanceToSquared(spawn);
    if (error < nearest) { nearest = error; start = distance; }
  }
  const basisInverse = SOURCE_TO_GLTF.clone().invert();
  const cars = train.cars.map((car, index) => {
    const group = new THREE.Group();
    group.name = `Hideout train ${index + 1}`;
    group.userData.hideoutAnimated = true;
    group.matrixAutoUpdate = false;
    return { ...car, group, motion: new THREE.Matrix4(), inverse: new THREE.Matrix4().fromArray(car.matrix).invert() };
  });
  const instances = new Map(cars.flatMap(car => car.instances.map(index => [index, car.group] as const)));
  const particles = new Map<string, THREE.Group>();
  for (const car of cars) for (const { id } of car.particles) {
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;
    particles.set(id, group);
  }
  const lights = new Map(cars.flatMap(car => car.light === undefined ? [] : [[car.light, car] as const]));
  function seek(seconds: number) {
    const lead = start + seconds * train.speed;
    for (const car of cars) {
      // Axles are 20 to 24 inches apart. A chord through the wheel contacts
      // also follows the grade at a crest. Both rails top out four inches
      // above the path in the compiled mesh, measured along the track normal.
      const distance = lead - car.offset;
      const axle = car === cars[0] ? 12 : 10;
      point(distance + axle, front);
      point(distance - axle, rear);
      forward.subVectors(front, rear).normalize();
      left.crossVectors(up, forward).normalize();
      normal.crossVectors(forward, left);
      front.lerp(rear, 0.5).addScaledVector(normal, 4);
      car.motion.makeBasis(forward, left, normal).setPosition(front).multiply(car.inverse);
      car.group.matrix.multiplyMatrices(SOURCE_TO_GLTF, car.motion).multiply(basisInverse);
      car.group.matrixWorldNeedsUpdate = true;
      for (const { id, delay } of car.particles) {
        const group = particles.get(id)!;
        group.matrix.copy(car.motion);
        group.matrixWorldNeedsUpdate = true;
        group.visible = seconds >= delay;
      }
    }
  }
  seek(0);
  return { cars, lights, particles, instances, seek, duration: length / train.speed };
}
