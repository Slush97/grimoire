import { Box3, Quaternion, SkinnedMesh, Vector3 } from 'three';
import { type Pose, type Rig, within } from './rigMapping';

export interface FootSurface {
  ankle: number;
  points: Vector3[];
}

interface SkinBounds {
  box: Box3;
  shoes: (FootSurface | undefined)[];
}

const cache = new WeakMap<Rig, SkinBounds>();

/** Keep the extrema seen by the floor as a shoe pitches or rolls. Build once
 * from rest geometry. The sampler never reads a simulated mesh or inverse bind. */
function supportPoints(rig: Rig, ankle: number, vertices: Vector3[]): FootSurface | undefined {
  if (vertices.length < 3) return;
  const rest = rig.bind.joints[ankle];
  const hull = new Set<Vector3>();
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
    const normal = new Vector3(x * 0.25, 1, z * 0.25);
    let lowest = vertices[0], min = Infinity;
    for (const vertex of vertices) {
      const d = vertex.dot(normal);
      if (d < min) { min = d; lowest = vertex; }
    }
    hull.add(lowest);
  }
  const inverse = rest.rotation.clone().invert();
  const points = Array.from(hull, p => p.sub(rest.world).applyQuaternion(inverse).divideScalar(rest.scale));
  return { ankle, points };
}

/** The sole socket locates a footprint horizontally. A thick boot, high heel
 * or digitigrade foot can extend above or below that socket in a given skin. */
export function skinBounds(rig: Rig): SkinBounds {
  const cached = cache.get(rig);
  if (cached) return cached;
  const vertices: Vector3[][] = [[], []];
  const box = new Box3(), point = new Vector3();
  const seen = new Set<object>();
  const indices = new Map(rig.nodes.map((n, i) => [n, i]));
  rig.nodes.forEach((node, i) => {
    if (!(node instanceof SkinnedMesh) || !node.visible || rig.excluded[i]) return;
    const { position, skinIndex, skinWeight } = node.geometry.attributes;
    if (!position || !skinIndex || !skinWeight || seen.has(position)) return;
    seen.add(position);
    const frame = rig.bind.joints[i];
    const side = node.skeleton.bones.map(bone => {
      const index = indices.get(bone);
      return index === undefined ? -1 : rig.legs.findIndex(leg => within(rig.parents, index, leg.end));
    });
    for (let v = 0; v < position.count; v++) {
      point.fromBufferAttribute(position, v).multiplyScalar(frame.scale).applyQuaternion(frame.rotation).add(frame.world);
      box.expandByPoint(point);
      for (let j = 0; j < 4; j++) {
        if (skinWeight.getComponent(v, j) < 0.4) continue;
        const k = side[skinIndex.getComponent(v, j)];
        if (!(k >= 0)) continue;
        const ankle = rig.bind.joints[rig.legs[k].end].world;
        if (point.distanceToSquared(ankle) < (rig.legLength * 0.55) ** 2) vertices[k].push(point.clone());
        break;
      }
    }
  });
  const bounds = { box, shoes: rig.legs.map((leg, i) => supportPoints(rig, leg.end, vertices[i])) };
  cache.set(rig, bounds);
  return bounds;
}

export function supportHeight(surface: FootSurface, pose: Pose, orientation?: Quaternion) {
  const ankle = pose.joints[surface.ankle];
  const up = new Vector3(0, 1, 0).applyQuaternion((orientation ?? ankle.rotation).clone().invert());
  let y = Infinity;
  for (const p of surface.points) y = Math.min(y, p.dot(up));
  return y * ankle.scale;
}
