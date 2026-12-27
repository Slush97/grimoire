import {
  Color, Group, Mesh, MeshBasicMaterial, SkinnedMesh, type AnimationClip, type Material, type Object3D, type Texture,
} from 'three';
import { exportRiggedHeroPose, getRiggedHeroPose, studioAttachments } from '../../lib/api';
import { loadRiggedHeroPreview } from '../../lib/loadRiggedHeroPreview';
import { disposeTexture, materialTextures } from '../../lib/loadGltfPreview';
import { prepareSource2VertexColors } from '../../lib/source2VertexColors';
import { applySource2MaterialHints, DEFAULT_NPR_TUNING, getMorphic, isNprMaterial, isSelfIllumMaterial } from '../../lib/source2NprMaterial';
import { compileSource2DrawState } from '../../lib/source2Preview';
import { ambientLuminanceFit } from '../../lib/citadelNprLighting';
import { canRenderAuthoredShell, citadelOutlineMesh, hasAuthoredShellMarker, hasCitadelNprOutline } from '../../lib/citadelNprOutline';
import { buildDeadlockMaterial, type DeadlockMaterialResult } from '../../lib/deadlockMaterial';
import { viewerAmbientCube, VIEWER_ENVIRONMENT_INTENSITY, type ViewerAmbientProbe } from '../../lib/viewerAmbientLight';
import type { CitadelRimDepth } from '../../lib/citadelRimDepth';
import type { Camera } from 'three';
import type { ModelAttachment } from '../../types/modelAttachment';
import type { HeroPoseSkinSource } from '../../types/portrait';
import { fallbackSkinMetaKey } from '../../lib/heroModStack';
import { alignFallbackRig, anatomyFrame, bindRig } from '../../lib/studio/rigMapping';
import { skinBounds } from '../../lib/studio/skinBounds';
import { writePose } from '../../lib/studio/player';
import { discoverHeldItems } from '../../lib/studio/props';

export const BOOTH_BACKGROUND = new Color(0.027, 0.032, 0.042);
export const STUDIO_EXPOSURE = 1.3;

function releaseModel(scene: Object3D) {
  const materials = new Set<Material>(), textures = new Set<Texture>();
  scene.traverse(node => {
    if (node instanceof SkinnedMesh) node.skeleton.dispose();
    if (!(node instanceof Mesh)) return;
    node.geometry.dispose();
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) materials.add(material);
  });
  for (const material of materials) {
    for (const texture of materialTextures(material)) textures.add(texture);
    for (const texture of Object.values(getMorphic(material)?.resolvedTextures ?? {})) textures.add(texture);
    material.dispose();
  }
  textures.forEach(disposeTexture);
}

/** Material builds and skeletons are owned by one actor, including two copies of
 * the same hero. Rim depth is shared across actors to account for occlusion. */
function prepareModel(scene: Object3D) {
  prepareSource2VertexColors(scene);
  const draw = compileSource2DrawState(scene);
  const hints = applySource2MaterialHints(scene, false, m => !isNprMaterial(m) && !isSelfIllumMaterial(m));
  const builds = new Map<string, DeadlockMaterialResult>();
  const skip = new MeshBasicMaterial({ visible: false });
  const restore: (() => void)[] = [];
  const shells: [Mesh, Mesh][] = [];
  function material(base: Material, pass: 'surface' | 'authored-shell' | 'outline') {
    if (pass === 'outline' && !hasCitadelNprOutline(base)) return skip;
    if (!isNprMaterial(base) && !isSelfIllumMaterial(base) && pass === 'surface') return base;
    if (!getMorphic(base)) return base;
    const key = base.uuid + pass;
    let build = builds.get(key);
    if (!build) {
      build = buildDeadlockMaterial(base, undefined, null, 'preview', pass);
      builds.set(key, build);
    }
    return build.material;
  }
  scene.traverse(mesh => {
    if (!(mesh instanceof Mesh)) return;
    mesh.frustumCulled = false;
    const authored = hasAuthoredShellMarker(mesh);
    if (authored && !canRenderAuthoredShell(mesh)) return;
    if (authored) mesh.visible = true;
    mesh.castShadow = !authored;
    const original = mesh.material;
    const list: Material[] = Array.isArray(original) ? original : [original];
    const assign = (mats: Material[]) => Array.isArray(original) ? mats : mats[0];
    if (!authored) {
      const outline = list.map(base => material(base, 'outline'));
      if (outline.some(m => m !== skip)) shells.push([mesh, citadelOutlineMesh(mesh, assign(outline))]);
    }
    mesh.material = assign(list.map(base => material(base, authored ? 'authored-shell' : 'surface')));
    restore.push(() => { mesh.material = original; });
  });
  shells.forEach(([mesh, shell]) => mesh.add(shell));

  return {
    lighting(probe: ViewerAmbientProbe, exposure: number) {
      const cube = probe.kind === 'ready' ? viewerAmbientCube(probe.sh, VIEWER_ENVIRONMENT_INTENSITY.studio) : null;
      for (const { uniforms: u } of builds.values()) {
        u.uCelV2.value = 1;
        u.uCitadelLighting.value = 1;
        u.uCitadelExposure.value = exposure;
        u.uNprAmbientCubeOn.value = cube || probe.kind === 'map' ? 1 : 0;
        u.uKeyDir.value.copy(probe.kind === 'map' ? probe.primaryDirection : DEFAULT_NPR_TUNING.keyDir);
        if (cube) {
          u.uNprAmbientCube.value = cube.map(v => v.clone());
          u.uCitadelAmbientFit.value.copy(ambientLuminanceFit(cube)).multiplyScalar(1 / Math.PI);
        } else if (probe.kind === 'map') u.uCitadelAmbientFit.value.copy(probe.lighting.normalization);
      }
    },
    beforeRender(rim: CitadelRimDepth, camera: Camera, seconds: number) {
      for (const { uniforms, selfIllumPulseFn } of builds.values()) {
        rim.bind(uniforms, camera);
        if (uniforms.uTime) uniforms.uTime.value = seconds;
        if (selfIllumPulseFn && uniforms.uSelfIllumPulse) {
          const pulse = selfIllumPulseFn(seconds);
          if (Number.isFinite(pulse)) uniforms.uSelfIllumPulse.value = pulse;
        }
      }
    },
    release() {
      shells.forEach(([, shell]) => shell.removeFromParent());
      restore.forEach(fn => fn());
      builds.forEach(build => build.dispose());
      skip.dispose();
      hints.restore();
      draw.restore();
      releaseModel(scene);
    },
  };
}

async function openStudioModel(name: string, sources: HeroPoseSkinSource[]) {
  const requested = await getRiggedHeroPose(name, sources);
  const fallback = fallbackSkinMetaKey(sources);
  const info = requested.hasModel ? requested : await exportRiggedHeroPose(name, sources, fallback);
  const skinFallback = !!fallback && info.key !== requested.key;
  if (!info.hasModel) throw new Error('No skinned model');
  const { gltf, clothModel } = await loadRiggedHeroPreview(info, true, true);
  const { scene } = gltf;
  try {
    const rig = bindRig(scene);
    anatomyFrame(rig);
    if (!rig.nodes.some(n => n instanceof SkinnedMesh)) throw new Error('No skeleton');
    // Calibrate the mesh's foot surfaces in its original bind space.
    const { box } = skinBounds(rig);
    if (info.hasAnimationFallback) alignFallbackRig(rig);
    let attachments: ModelAttachment[] = scene.userData.grimoireAttachments ?? [];
    if (!attachments.some(a => /^sole_[LR]$/i.test(a.name))) {
      attachments = await studioAttachments(name).catch(() => []);
    }
    // Source meshes and bones share the GLB's Source-to-metre conversion.
    // No per-character fit-to-height transform is introduced here.
    const carrier = new Group(), slot = new Group();
    slot.add(carrier);
    carrier.add(scene);
    const animations: AnimationClip[] = gltf.animations.filter(clip => clip.tracks.length > 0);
    const props = discoverHeldItems(rig, animations);
    const materials = prepareModel(scene);
    const height = Math.max(box.max.y, rig.bind.joints[rig.roles.head ?? rig.spines.at(-1) ?? rig.hips].world.y + rig.legLength * 0.17);
    const span = Math.max(-box.min.x, box.max.x, rig.legLength);
    function restore() { writePose(rig, rig.bind, carrier); }
    return { name, scene, rig, slot, carrier, props, animations, height, span, clothModel, attachments, materials, restore, skinFallback };
  } catch (error) {
    releaseModel(scene);
    throw error;
  }
}

export async function loadStudioModel(name: string, sources: HeroPoseSkinSource[]) {
  if (sources.length < 2) return openStudioModel(name, sources);
  try {
    return await openStudioModel(name, sources);
  } catch (error) {
    // The exporter already retries the winning layer. A clipless stack or
    // malformed cached GLB can instead fail in the renderer, after export.
    console.warn('[studio] stack unavailable, using the original model', name, error);
    return { ...await openStudioModel(name, []), skinFallback: true };
  }
}

export type StudioModel = Awaited<ReturnType<typeof loadStudioModel>>;
