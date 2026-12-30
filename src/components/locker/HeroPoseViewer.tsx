import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { useFoundryDraft } from '../../lib/useFoundryDraft';
import { deferredCommit } from '../../lib/deferredCommit';
import { viewerCameraSchema, type ViewerCameraDraft } from '../../lib/viewerDraftSchema';
import { Canvas, events, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls as DreiOrbitControls } from '@react-three/drei';
import { Leva, folder, useControls } from 'leva';
import * as THREE from 'three';
import { HDRCubeTextureLoader } from 'three/examples/jsm/loaders/HDRCubeTextureLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { captureViewerAmbient, viewerAmbientCube, VIEWER_SKY_COLOR, VIEWER_GROUND_COLOR,
  VIEWER_HEMISPHERE_INTENSITY, VIEWER_ENVIRONMENT_INTENSITY, viewerLightScale, type NprAmbientCube, type ViewerAmbientProbe } from '../../lib/viewerAmbientLight';
import { NPR_AMBIENT_TARGET, NPR_EXPOSURE_RETAINED } from '../../lib/source2NprLighting';
import { ambientLuminanceFit } from '../../lib/citadelNprLighting';
import { CitadelRimDepth } from '../../lib/citadelRimDepth';
import { loadCitadelGlassNoise } from '../../lib/citadelGlassNoise';
import { canRenderAuthoredShell, citadelOutlineMesh, hasAuthoredShellMarker, hasCitadelNprOutline } from '../../lib/citadelNprOutline';
import { FULL_EFFECTS_PREVIEW_DEFAULTS, heroPresentationStorageKey, initialHeroPreviewFlags } from './heroViewerDefaults';
import { heroPreviewBounds, normalizeHeroPreview, type HeroPreviewNormalization } from '../../lib/heroPreviewBounds';
import { HIDEOUT_ROOM_LAYER, type RoomClearance } from '../../lib/hideoutClearance';
import { HIDEOUT_FOV, hideoutFraming } from '../../lib/hideoutFraming';
import { skinPartBounds } from '../../lib/skinPartBounds';
import { installFastSkinnedBounds } from '../../lib/skinnedBounds';
import { heroModelBytes, type HeroModelBytes } from '../../lib/heroModelBytes';
import { Loader2 } from 'lucide-react';
import { getAssetPath } from '../../lib/assetPath';
import {
  getHeroPoseInfo,
  exportHeroPose,
  getRiggedHeroPose,
  exportRiggedHeroPose,
  getHeroEffectInfo,
  exportHeroEffect,
  exportHeroParticles,
  previewTrippySprite,
} from '../../lib/api';
import { disposeTexture, loadGltfPreview, materialTextures } from '../../lib/loadGltfPreview';
import { prepareSource2VertexColors } from '../../lib/source2VertexColors';
import { loadRiggedHeroPreview } from '../../lib/loadRiggedHeroPreview';
import { concatAnimationClips } from '../../lib/concatAnimationClips';
import { ParticleEffect } from './ParticleEffect';
import { SourceParticleLayer } from './sourceParticles/SourceParticleLayer';
import type { ParticleBundle } from '../../lib/particles/host/bundle';
import type { MovementEnginePreview, MovementFxChoice, MovementFxPreview, MovementFxPreviewRequest } from '../../lib/movementFx';
import { applyMovementRecolour } from '../../lib/movementRecolour';
import { buildMovementTimeline, movementActors } from '../../lib/movementStaging';
import { MovementFxStage, type MovementViewerPreview } from './MovementFxStage';
import { TimelineParticleLayer } from './sourceParticles/TimelineParticleLayer';
import { StagedActorModel, type StagedActorMount } from './StagedActors';
import { actorPlacement, actorPlacementAt, actorShiftAt, sourceFrame, travelTurns } from '../../lib/stagedActorPlacement';
import { matchingClipTime } from '../../lib/clipPoseMatch';
import type { TimelineActor } from '../../lib/particles/host/effectTimeline';
import { clipWeightsAt, configurationAttachment, timelineTime } from '../../lib/particles/host/effectTimeline';
import { MovementClock } from '../../lib/movementClock';
import { movementFrame, MOVEMENT_DISTANCE } from '../../lib/movementMotion';
import { fxPreviewIssues, type FxDescriptor } from './fxDescriptor';
import { particleAttachmentIssues } from './particleAttachment';
import { useClothSim } from '../../lib/useClothSim';
import type { ClothModel } from '../../lib/feModel';
import { BloomEffect } from './BloomEffect';
import { DEADLOCK_HERO_POST, DEADLOCK_BASE_POST, PARTICLE_RUNTIME_POST_PIPELINE } from '../../lib/particles/render/post';
import { HeroViewerToolbar, type HeroViewerScene } from './HeroViewerToolbar';
import { Source2MapPost } from './Source2MapPost';
import { HideoutScene, HideoutHeroLighting, type HideoutStatus } from './HideoutScene';
import { useViewerCrossfade } from './useViewerCrossfade';
import { precompileHidden } from '../../lib/viewerPrecompile';
import { FanSpinner, PreviewLoader } from '../common/PreviewLoader';
import { preloadHideout } from '../../lib/hideoutPreload';
import { hideoutWarmingProgress, roomStageProgress } from '../../lib/hideoutProgress';
import { useAppStore } from '../../stores/appStore';
import { heroViewerSceneSchema, hideoutReadyNow, migrateViewerScene, openingViewerScene, ownViewerSceneDraft, refreshHideoutReady, viewerSceneDraft, type ViewerSceneSurface } from '../../lib/hideoutDefault';
import { foundryDraftKey, foundryDraftScope, readFoundryDraft } from '../../lib/foundryDrafts';
import { SkinPartPreview } from './SkinPartPreview';
import { SkinPartPicking } from './SkinPartPicking';
import { SkinPartPatterns } from './SkinPartPatterns';
import { SkinRegionOverlay, type RegionPicker } from './SkinRegionOverlay';
import { regionBaker, type RegionBaker } from '../../lib/skinRegionScene';
import type { ViewerPartHit } from '../../lib/viewerPartPicking';
import type { SkinPartEdit, SkinPartTexture, SkinRegionSeed } from '../../types/skinEditor';
import { editForMaterial } from '../../lib/skinParts';
import { source2TintMatrix } from '../../lib/source2ColorCorrection';
import { heroAnimationPlayback, heroShowcaseAnimation, preferredHeroAnimation } from '../../lib/heroAnimationCatalog';
import { ViewerBackdrop, ViewerBackdropControls } from './ViewerBackdrop';
import { useViewerBackdrop } from '../../lib/useViewerBackdrop';
import type { ViewerBackground } from '../../lib/viewerBackgrounds';
import { useViewerGif } from '../../lib/useViewerGif';
import { clampAnimationTime, clampPlaybackSpeed, type HeroPlaybackProgress, type HeroPlaybackSeek } from '../../lib/heroViewerPlayback';
import {
  isNprMaterial,
  isSelfIllumMaterial,
  wrapMaterialWithNpr,
  unwrapNprBase,
  summarizeNprScene,
  applySource2MaterialHints,
  getMorphic,
  DEFAULT_NPR_TUNING,
  flag,
  type NprWrapResult,
  type MorphicExtras,
  type MorphicDynamicExpr,
} from '../../lib/source2NprMaterial';
import { buildDeadlockMaterial, type DeadlockMaterialResult } from '../../lib/deadlockMaterial';
import { compileSource2DrawState, summarizeSource2Scene } from '../../lib/source2Preview';
import { resolveHeroPoseRenderFeatures } from './heroPoseRenderFeatures';
import type { HeroPoseSkinSource } from '../../types/portrait';
import type { TrippySpriteResult } from '../../types/mod';
import type { TrippyPreview } from '../../stores/trippyPreviewStore';

/**
 * Live 3D preview of a hero's menu pose for the Locker's per-hero view.
 *
 * Starts with animation and supported effects enabled. Physics loads an animated rig and
 * its matching cloth sidecar. Both are exported on demand by vpkmerge and
 * served from the user's cache through the `grimoire-hero:` scheme.
 *
 * Interactive: drag to orbit, scroll to zoom. Loading stays on the custom
 * GLTFLoader helper because Source 2 morphic texture resolution needs the live
 * gltf.parser.
 */

const HERO_POSE_SCHEME = 'grimoire-hero';

// Six faces of a real Deadlock skybox IBL probe (the overcast probe: bright and
// neutral, not the moody dusk one), baked from the game's HDR cubemap to Radiance
// .hdr by `vpkmerge cubemap`. Order is the loader's expected [+X, -X, +Y, -Y, +Z,
// -Z]. Image-based lighting from this makes metallic and glossy surfaces read like
// in-game instead of dead-flat under bare directionals.
const IBL_FACES = [
  getAssetPath('/ibl/px.hdr'),
  getAssetPath('/ibl/nx.hdr'),
  getAssetPath('/ibl/py.hdr'),
  getAssetPath('/ibl/ny.hdr'),
  getAssetPath('/ibl/pz.hdr'),
  getAssetPath('/ibl/nz.hdr'),
];

// Bloom starting params. Threshold is in LINEAR HDR space and applies to the whole
// frame, so it catches the capped self-illum (peak ~ selfIllumCap) and stacked
// additive particles, not lit body surfaces. All three are calibration knobs.
const BLOOM_INTENSITY = 1;
const BLOOM_RADIUS = 0.5;
// Lit cloth and skin stay below one; a single saturated sprite card reaches one,
// so only additive stacks and authored self radiance bloom.
const BLOOM_THRESHOLD = 1;

// Full preview effects start enabled; explicit saved switches take precedence.
const RELEASE_RENDER_FLAGS = FULL_EFFECTS_PREVIEW_DEFAULTS;

type DevPreviewFlags = typeof RELEASE_RENDER_FLAGS & {
  effects: boolean;
  animated: boolean;
};

type BloomParams = {
  intensity: number;
  radius: number;
  threshold: number;
};

const COMPACT_LEVA_THEME = {
  sizes: {
    rootWidth: '300px',
    controlWidth: '150px',
    rowHeight: '22px',
    folderTitleHeight: '22px',
    checkboxSize: '14px',
    titleBarHeight: '24px',
    numberInputMinWidth: '42px',
    scrubberHeight: '10px',
  },
  space: {
    xs: '2px',
    sm: '4px',
    md: '6px',
    rowGap: '2px',
    colGap: '5px',
  },
  fontSizes: {
    root: '10px',
  },
  radii: {
    sm: '3px',
    lg: '5px',
  },
};


function writePreviewFlag(name: string, value: boolean): void {
  if (typeof window !== 'undefined') {
    const key = name.replace('grimoire.preview.', '');
    const presentation = ['animated', 'cloth', 'effects', 'bloom', 'autoRotate', 'sourceParticles', 'fullResolutionFog'].includes(key);
    window.localStorage.setItem(presentation ? heroPresentationStorageKey(key) : name, value ? '1' : '0');
  }
}


function effectDescriptorUrl(key: string): string {
  return `${HERO_POSE_SCHEME}://m/${encodeURIComponent(key)}/effect.json`;
}

function effectTextureBaseUrl(key: string): string {
  return `${HERO_POSE_SCHEME}://m/${encodeURIComponent(key)}/effect-tex/`;
}

function particleBundleUrl(key: string): string {
  return `${HERO_POSE_SCHEME}://m/${encodeURIComponent(key)}/particles/bundle.json`;
}

function particleTextureBaseUrl(key: string): string {
  return `${HERO_POSE_SCHEME}://m/${encodeURIComponent(key)}/particles/tex/`;
}

/** A hero particle bundle for the faithful runtime, and where its textures are served. */
interface SourceParticleMount {
  bundle: ParticleBundle;
  textureBaseUrl: string;
}

// How long the hideout stays loaded, hidden, after another scene is chosen.
const HIDEOUT_RESIDENT_MS = 5 * 60_000;
// How long a hero ready before its room waits under the placeholder. A warm room draws its saved
// frame in about a second and its real geometry in three to four; a cold program cache takes up to ten.
const ROOM_WAIT_MS = 12_000;
// How long a hero waits under the placeholder for the rest of a staged preview (a parry's attacker):
// a first open exports the other hero's rig, which takes about as long as the hero's own.
const STAGE_WAIT_MS = 20_000;
// How long a change of stage holds the previous frame before the placeholder takes over.
const STAGE_GRACE_MS = 400;

// Turntable rotation rate (rad/s). The spin pauses while the user holds (orbits)
// the model with the mouse.
const SPIN_SPEED = 0.25;
const PREVIEW_CAMERA = { position: [0, 0, 3.2] as [number, number, number], fov: 40 };

// Zoom is a DOM camera control. R3F otherwise raycasts every skinned triangle on every wheel event,
// even though this viewer has no mesh wheel handler. Keep click picking when the caller requests it.
const viewerEvents: typeof events = (store) => {
  const manager = events(store);
  if (manager.handlers) manager.handlers.onWheel = () => {};
  return manager;
};

// Part picking on a click only. A raycast walks every skinned triangle (about 0.1 s on large heroes),
// and R3F's onClick raycasts on every pointerdown and pointerup, so each camera drag stalled on release.
// Checking the pointer travel first means a drag never raycasts.

function meshUrlFor(key: string, mtimeMs: number | null): string {
  // The key contains `::` (and a `/` for overflow skins), which a standard
  // scheme forbids in the host, so carry it as a single encoded path segment
  // under a fixed `m` host.
  return `${HERO_POSE_SCHEME}://m/${encodeURIComponent(key)}/model.glb?v=${mtimeMs ?? 0}`;
}

/** Free a loaded scene's GPU resources (geometry, materials, textures,
 *  skeletons). */
function disposeScene(root: THREE.Object3D): void {
  const disposedMaterials = new Set<THREE.Material>();
  const disposeMaterial = (m: THREE.Material | null | undefined): void => {
    if (!m || disposedMaterials.has(m)) return;
    disposedMaterials.add(m);
    materialTextures(m).forEach(disposeTexture);
    const resolved = getMorphic(m)?.resolvedTextures;
    if (resolved) {
      Object.values(resolved).forEach(disposeTexture);
    }
    const csmBase = (m as { __csm?: { baseMaterial?: THREE.Material } }).__csm?.baseMaterial;
    if (csmBase && csmBase !== m) disposeMaterial(csmBase);
    m.dispose();
  };

  root.traverse((obj) => {
    const skinned = obj as THREE.SkinnedMesh;
    if (skinned.isSkinnedMesh && skinned.skeleton) {
      // Releases the bone texture / internal buffers held by the skeleton.
      skinned.skeleton.dispose?.();
    }
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      disposeMaterial(m);
    }
  });
}

/** Enable per-vertex COLOR multiply wherever the attribute exists. Pure
 *  read/write of an existing material flag, so material identity is untouched
 *  (the NPR CustomShaderMaterial wrap still finds the same instances). */
function enableVertexColors(scene: THREE.Object3D): void {
  prepareSource2VertexColors(scene);
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry?.attributes.color) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      const sm = m as THREE.MeshStandardMaterial;
      if (sm && !getMorphic(sm) && !sm.vertexColors) {
        sm.vertexColors = true;
        sm.needsUpdate = true;
      }
    }
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  });
}

/** The name of an override's clips joined back to back. */
const OVERRIDE_ALL_CLIPS = 'grimoire_clip_override';

/** Prefer an idle loop from the exported animation menu. */
function pickIdleClip(clips: THREE.AnimationClip[], heroName?: string): THREE.AnimationClip | null {
  const valid = clips.filter((c) => Number.isFinite(c.duration) && c.duration > 0.001);
  return preferredHeroAnimation(valid, heroName) ?? null;
}

/** Shared pointer-interaction state between OrbitControls and the model group:
 *  the turntable pauses while `dragging`. A mutable ref so it updates without
 *  re-rendering. */
export type TurntableInteraction = {
  dragging: boolean;
  paused: boolean;
  /** When set, the model eases to this angle (radians, null is front-on) instead of spinning. */
  turn?: RefObject<number | null>;
};
const normalizedScenes = new WeakMap<THREE.Object3D, HeroPreviewNormalization>();

/** Scale, center and ground that fit a hero to the same height, from its rest pose when `bindPose`
 *  (a rig, so the figure does not breathe or drift as its clip plays). Computed once per model. */
function heroNormalization(scene: THREE.Object3D, bindPose: boolean): HeroPreviewNormalization {
  const cached = normalizedScenes.get(scene);
  if (cached) return cached;
  if (bindPose) scene.traverse((obj) => {
    const s = obj as THREE.SkinnedMesh;
    if (s.isSkinnedMesh && s.skeleton) s.skeleton.pose();
  });
  const result = normalizeHeroPreview(scene);
  normalizedScenes.set(scene, result);
  return result;
}

type ViewerText = (key: string, options?: Record<string, unknown>) => string;

export function HeroPoseFailureState({ message }: { message: string }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center">
      <p className="max-w-xs text-center text-sm text-text-secondary">{message}</p>
    </div>
  );
}

export function HeroPoseLoadingState({
  generating,
  heroName,
  skinSourceCount,
  t,
}: {
  generating: boolean;
  heroName: string;
  skinSourceCount: number;
  t: ViewerText;
}) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
      <Loader2 className="h-6 w-6 animate-spin text-white/80" />
      {generating && (
        <p className="text-xs text-text-secondary">
          {skinSourceCount > 1
            ? t('locker.pose.posingWithMods', { hero: heroName, count: skinSourceCount })
            : t('locker.pose.posing', { hero: heroName })}
        </p>
      )}
    </div>
  );
}

/** Slow turntable auto-rotation on the model group, paused while the user holds
 *  (orbits) the model with the mouse. */
function useTurntable(
  groupRef: RefObject<THREE.Group | null>,
  interaction: RefObject<TurntableInteraction>,
  reset = 0,
): void {
  useEffect(() => { groupRef.current?.rotation.set(0, 0, 0); }, [groupRef, reset]);
  useFrame((_, delta) => {
    const g = groupRef.current;
    if (!g || interaction.current.dragging) return;
    const turn = interaction.current.turn;
    if (turn) {
      g.rotation.y += ((turn.current ?? 0) - g.rotation.y) * (1 - Math.exp(-Math.min(delta, 0.1) * 14));
      return;
    }
    if (interaction.current.paused) return;
    g.rotation.y += Math.min(delta, 0.1) * SPIN_SPEED;
  });
}

/** The posed figure, normalized to a consistent height and centered, with a
 *  slow idle turntable. */
export function PosedModel({
  scene,
  interaction,
  effect,
  reset = 0,
}: {
  scene: THREE.Object3D;
  interaction: RefObject<TurntableInteraction>;
  effect?: EffectMount | null;
  reset?: number;
}) {
  const groupRef = useRef<THREE.Group>(null);

  // Normalize by the largest dimension so every hero fills the frame the same
  // regardless of native model scale, and recenter on the origin.
  const norm = useMemo(() => heroNormalization(scene, false), [scene]);

  // Per-vertex COLOR multiply where present (skin tone / accents render flat
  // white without it); see enableVertexColors.
  useEffect(() => {
    enableVertexColors(scene);
  }, [scene]);

  useTurntable(groupRef, interaction, reset);

  return (
    <group ref={groupRef} scale={norm.scale}>
      <group position={[-norm.center.x, -norm.center.y, -norm.center.z]}>
        <primitive object={scene} />
        {effect && (
          <ParticleEffect descriptor={effect.descriptor} textureBaseUrl={effect.baseUrl} model={scene} />
        )}
      </group>
    </group>
  );
}

/** The descriptor + bundled-texture base URL for the ambient FX overlay mounted
 *  inside a model's normalized group (so it shares the preview scale/centering). */
interface EffectMount {
  descriptor: FxDescriptor;
  baseUrl: string;
}

/** The skinned figure, idle clip driven by an AnimationMixer. gltf.scene is
 *  rendered AS-IS under wrapper groups so the SkinnedMesh's bone references stay
 *  valid (no reparenting, no clone). The normalize box is computed ONCE from the
 *  bind pose so the model does not breathe/drift as the clip plays. */
export function RiggedModel({
  heroName,
  scene,
  clips,
  interaction,
  clothModel,
  clothEnabled,
  effect,
  sourceParticles,
  clipName,
  playback,
  seek,
  progressRef,
  reset,
  movementPreview,
}: {
  heroName?: string;
  sourceParticles?: SourceParticleMount | null;
  clipName: string;
  playback: { paused: boolean; speed: number };
  seek?: HeroPlaybackSeek;
  progressRef?: RefObject<HeroPlaybackProgress>;
  reset: number;
  scene: THREE.Object3D;
  clips: THREE.AnimationClip[];
  interaction: RefObject<TurntableInteraction>;
  clothModel: ClothModel | null;
  clothEnabled: boolean;
  effect?: EffectMount | null;
  movementPreview?: MovementViewerPreview;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const motionClock = useContext(MovementClock);
  const movementEnabled = !!movementPreview;
  const movementEngine = movementPreview?.engine;
  const movementActions = useRef(new Map<string, THREE.AnimationAction>());
  const sampledMotionTime = useRef(0);
  const timelineTimeRef = useRef(0);
  // The loop starts over on a replay, another kind or another hero, not when a recolour swaps the effects in
  const movementResetKey = movementPreview ? `${movementPreview.kind}:${movementPreview.request?.heroName ?? movementPreview.key}:${movementPreview.revision}` : '';
  const selectedClip = useMemo(() => clips.find((c) => c.name === clipName) ?? pickIdleClip(clips, heroName), [clips, clipName, heroName]);

  // Normalize from the BIND/rest pose, once. Force the skeleton to bind pose and
  // flush world matrices first so the AABB is the true rest extent and does not
  // change frame to frame.
  const norm = useMemo(() => heroNormalization(scene, true), [scene]);

  useEffect(() => {
    enableVertexColors(scene);
  }, [scene]);

  // Cleanup runs before setup on a motion change. Reset after the old cloth
  // and mixer release their channels, then calibrate physics from bind pose.
  useEffect(() => {
    scene.traverse((obj) => {
      const mesh = obj as THREE.SkinnedMesh;
      if (mesh.isSkinnedMesh && mesh.skeleton) mesh.skeleton.pose();
    });
    scene.updateWorldMatrix(true, true);
    sampledMotionTime.current = 0;
  }, [scene, clipName, seek, movementResetKey]);

  const clothResetKey = JSON.stringify([clipName, seek?.revision ?? 0, movementResetKey]);
  const clothStep = useClothSim(scene, clothEnabled ? clothModel : null, clothResetKey);

  // Register after cloth captures bind transforms. Applying time zero makes a
  // selected motion visible immediately, including while playback is paused.
  useEffect(() => {
    const clip = selectedClip;
    if (!clip) {
      if (progressRef) progressRef.current = { time: 0, duration: 0 };
      return;
    }
    const mixer = new THREE.AnimationMixer(scene);
    mixerRef.current = mixer;
    if (movementEnabled && movementEngine) {
      // The timeline's clips over the idle pose, weighted and timed by the timeline every frame
      const standing = clips.find((candidate) => candidate.name === 'movement_standing') ?? pickIdleClip(clips, heroName);
      const actions = new Map<string, THREE.AnimationAction>();
      if (standing) actions.set('standing', mixer.clipAction(standing).setEffectiveWeight(1).play());
      for (const name of new Set(movementEngine.timeline.clips.map((segment) => segment.clip))) {
        const candidate = clips.find((c) => c.name === name);
        if (candidate) actions.set(name, mixer.clipAction(candidate).setEffectiveWeight(0).play());
      }
      movementActions.current = actions;
      mixer.update(0);
      return () => { mixer.stopAllAction(); mixer.uncacheRoot(scene); mixerRef.current = null; movementActions.current.clear(); };
    }
    if (movementEnabled) {
      const standing = clips.find((candidate) => candidate.name === 'movement_standing') ?? pickIdleClip(clips, heroName);
      const actions = new Map<string, THREE.AnimationAction>();
      for (const name of ['standing', 'charge', 'punch', 'dash', 'dashBack']) {
        const candidate = name === 'standing' ? standing : clips.find((c) => c.name === `movement_${name}`);
        if (candidate) actions.set(name, mixer.clipAction(candidate).setEffectiveWeight(name === 'standing' ? 1 : 0).play());
      }
      // Sinclair's shipped rig has no backward dash clip. Reverse his own dash
      // for the return rather than borrowing another hero's incompatible pose.
      const forward = actions.get('dash');
      if (!actions.has('dashBack') && forward) {
        const reversed = forward.getClip().clone();
        reversed.name = 'movement_dashBack_reverse';
        actions.set('dashBack', mixer.clipAction(reversed).setEffectiveWeight(0).play());
      }
      movementActions.current = actions;
      mixer.update(0);
      return () => { mixer.stopAllAction(); mixer.uncacheRoot(scene); mixerRef.current = null; movementActions.current.clear(); };
    }
    const action = mixer.clipAction(clip);
    const hold = heroAnimationPlayback(clip, heroName) === 'hold';
    action.setLoop(hold ? THREE.LoopOnce : THREE.LoopRepeat, hold ? 1 : Infinity);
    action.clampWhenFinished = hold;
    const actionSpeed = heroShowcaseAnimation(clip)?.speed ?? 1;
    action.setEffectiveTimeScale(actionSpeed);
    action.reset().play();
    const time = clampAnimationTime(seek?.time ?? 0, clip.duration);
    // Repeat actions wrap at duration. Sample just inside the end so dragging
    // the timeline to its last position shows the final pose, not time zero.
    mixer.setTime((hold ? time : Math.min(time, Math.max(0, clip.duration - 1e-7))) / actionSpeed);
    if (progressRef) progressRef.current = { time, duration: clip.duration };
    return () => {
      action.stop();
      mixer.stopAllAction();
      mixer.uncacheClip(clip);
      mixer.uncacheRoot(scene);
      mixerRef.current = null;
    };
  // A bind-pose reset also invalidates the mixer's cached property values.
  }, [scene, selectedClip, seek, progressRef, heroName, clips, movementEnabled, movementResetKey, movementEngine]);

  // The cloth driver restores the clean pose before advancing animation. With
  // physics disabled it advances the mixer directly at the render frame rate.
  useFrame((_, delta) => {
    if (movementPreview && motionClock && movementEngine) {
      if (!playback.paused) clothStep(Math.min(delta, 0.1) * clampPlaybackSpeed(playback.speed), (dt) => {
        sampledMotionTime.current = Math.min(motionClock.current, sampledMotionTime.current + dt);
        const time = timelineTime(movementEngine.timeline, sampledMotionTime.current, movementPreview.loop);
        timelineTimeRef.current = time;
        const weights = clipWeightsAt(movementEngine.timeline, time);
        const actions = movementActions.current;
        for (const { clip, weight, time: clipTime } of weights.clips) {
          const action = actions.get(clip);
          if (!action) continue;
          action.enabled = true;
          action.setEffectiveWeight(weight);
          action.time = Math.max(0, Math.min(action.getClip().duration - 1e-6, clipTime));
        }
        const idle = actions.get('standing');
        // Clips the hero lacks leave their weight to the idle pose
        const missing = weights.clips.filter(({ clip }) => !actions.has(clip)).reduce((sum, { weight }) => sum + weight, 0);
        if (idle) { idle.enabled = true; idle.setEffectiveWeight(weights.idle + missing); idle.time = time % idle.getClip().duration; }
        mixerRef.current?.update(0);
        scene.updateMatrixWorld(true);
      });
    } else if (movementPreview && motionClock) {
      if (!playback.paused) clothStep(Math.min(delta, 0.1) * clampPlaybackSpeed(playback.speed), (dt) => {
        sampledMotionTime.current = Math.min(motionClock.current, sampledMotionTime.current + dt);
        const f = movementFrame(movementPreview.kind, sampledMotionTime.current, movementPreview.loop);
        const actions = movementActions.current;
        let used = 0;
        for (const name of ['charge', 'punch', 'dash', 'dashBack'] as const) {
          const action = actions.get(name);
          if (!action) continue;
          action.enabled = true;
          action.setEffectiveWeight(f[name]); used += f[name];
          const duration = action.getClip().duration;
          const time = action.getClip().name === 'movement_dashBack_reverse' ? duration - f.dashBackTime : f[`${name}Time`];
          action.time = Math.max(0, Math.min(duration - 1e-6, time));
        }
        const idle = actions.get('standing');
        if (idle) { idle.enabled = true; idle.setEffectiveWeight(1 - used); idle.time = f.time % idle.getClip().duration; }
        mixerRef.current?.update(0);
        scene.updateMatrixWorld(true);
      });
    } else if (!playback.paused) {
      const step = Math.min(delta, 0.1) * clampPlaybackSpeed(playback.speed);
      clothStep(step, (dt) => mixerRef.current?.update(dt));
    }
    const mixer = mixerRef.current;
    const clip = selectedClip;
    if (progressRef && mixer && clip && !playback.paused) {
      progressRef.current.time = clampAnimationTime(mixer.existingAction(clip)?.time ?? 0, clip.duration);
      progressRef.current.duration = clip.duration;
    }
  }, -1);

  useTurntable(groupRef, interaction, reset);

  return (
    <group ref={groupRef} scale={norm.scale}>
      <group position={[-norm.center.x, -norm.center.y, -norm.center.z]}>
        <primitive object={scene} />
        {effect && (
          <ParticleEffect key={`${clipName}:${seek?.revision ?? 0}`} descriptor={effect.descriptor} textureBaseUrl={effect.baseUrl} model={scene} playback={playback} />
        )}
        {movementEngine?.actors?.map((mount) => (
          <StagedActorModel key={`${mount.id}:${movementResetKey}`} mount={mount} timeline={movementEngine.timeline} timeRef={timelineTimeRef} clothEnabled={clothEnabled} />
        ))}
        {movementEngine && (
          <TimelineParticleLayer key={movementResetKey} bundle={movementEngine.bundle} textureBaseUrl={movementEngine.textureBaseUrl}
            timeline={movementEngine.timeline} model={scene} playback={playback} timeRef={timelineTimeRef} actors={movementEngine.actors} />
        )}
        {sourceParticles && (
          <SourceParticleLayer key={seek?.revision ?? 0} bundle={sourceParticles.bundle} textureBaseUrl={sourceParticles.textureBaseUrl} model={scene}
            playback={playback} clipName={selectedClip?.name} progressRef={progressRef} />
        )}
      </group>
    </group>
  );
}

/** Mouse orbit + zoom, damped. Auto-rotation lives on the model group so the
 *  controls don't fight it; dragging just reorients the camera. */
/** While painting, the primary button belongs to the brush: the right button turns and the middle button pans. */
const PAINT_MOUSE_BUTTONS = { MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };

/** The room left above a staged actor when framing, as a fraction of its height. */
const ACTOR_HEADROOM = 0.6;

export function Controls({ interaction, reset, label, model, fitKey, readSavedView, onViewChange, focusMaterial, movement, painting = false, hideout = false }: {
  interaction: RefObject<TurntableInteraction>; reset: number; label: string; model: THREE.Object3D; fitKey: string;
  readSavedView?: () => ViewerCameraDraft | null; onViewChange?: (view: ViewerCameraDraft) => void;
  focusMaterial?: string | null;
  movement?: Pick<MovementViewerPreview, 'kind' | 'loop' | 'engine'>;
  painting?: boolean;
  /** Frames the hero for the hideout room and keeps the camera inside it. */
  hideout?: boolean;
}) {
  const motionClock = useContext(MovementClock);
  const { camera, gl, scene, size: viewportSize } = useThree();
  const controlsRef = useRef<ComponentRef<typeof DreiOrbitControls> | null>(null);
  // In the hideout the camera stays inside the room: its distance from the orbit target is
  // capped by the room's clearance, measured again whenever the target moves. Its field is fixed
  // at the fit, never while orbiting.
  useFrame(() => {
    const clearance = scene.userData.hideoutClearance as RoomClearance | undefined;
    const controls = controlsRef.current;
    if (!hideout || !clearance || !controls) return;
    if (!clearance.measured(controls.target, 0.2)) void clearance.measureAsync(gl, scene, controls.target, controls.maxDistance * 1.5, HIDEOUT_ROOM_LAYER);
    const offset = camera.position.clone().sub(controls.target);
    const length = offset.length();
    if (length === 0) return;
    const near = (camera as THREE.PerspectiveCamera).near ?? 0.1;
    const allowed = Math.max(near * 2, clearance.distance(offset.clone().divideScalar(length)) - near * 3);
    if (length > allowed) camera.position.copy(controls.target).addScaledVector(offset, allowed / length);
  });
  const pendingFit = useRef(true);
  /** When the pending fit was asked for. */
  const fitAsked = useRef(0);
  // What the fit frames: the engine stage and its actors, not the effects a recolour swaps
  const stageFitKey = movement?.engine ? `engine:${(movement.engine.actors ?? []).map((actor) => `${actor.id}:${actor.hero}`).join('|')}` : 'overlay';
  // The viewer outlives a hero, so each model that arrives restores its view's camera.
  const restoredModel = useRef<THREE.Object3D | null>(null);
  const cameraCommit = useMemo(() => deferredCommit<ViewerCameraDraft>(view => onViewChange?.(view)), [onViewChange]);
  useEffect(() => {
    if (typeof window === 'undefined') return () => cameraCommit.flush();
    window.addEventListener('pagehide', cameraCommit.flush);
    window.addEventListener('blur', cameraCommit.flush);
    return () => {
      cameraCommit.flush();
      window.removeEventListener('pagehide', cameraCommit.flush);
      window.removeEventListener('blur', cameraCommit.flush);
    };
  }, [cameraCommit]);
  const saveView = useCallback(() => {
    const controls = controlsRef.current;
    if (controls) cameraCommit.update({ position: camera.position.toArray(), target: controls.target.toArray() });
  }, [camera, cameraCommit]);
  useEffect(() => {
    pendingFit.current = true;
    fitAsked.current = performance.now();
  }, [camera, model, fitKey, reset, viewportSize.width, viewportSize.height, focusMaterial, movement?.kind, movement?.loop, stageFitKey, hideout]);
  // Fit after the mounted figure has updated its pose and wrapper transforms.
  // OrbitControls can mount after this component's effects, so retry until its
  // ref is ready and keep the fitted target under imperative control.
  useFrame(() => {
    const controls = controlsRef.current;
    if (!pendingFit.current || !controls || viewportSize.width <= 0 || viewportSize.height <= 0) return;
    // A staged actor is out of sight while its programs are linked (StagedActorsPrecompile), and has no
    // bounds to frame until it shows. The fit waits for it, for as long as the stage itself does: fitted
    // without it, the camera would frame the hero alone and leave the other one off the screen.
    if (movement?.engine?.actors?.some((actor) => !actor.scene.visible) && performance.now() - fitAsked.current < STAGE_WAIT_MS) return;
    model.updateWorldMatrix(true, false);
    // SkinnedMesh refreshes its attached bind inverse in updateMatrixWorld,
    // not updateWorldMatrix. Without this pass the first bounds include the
    // normalization wrapper twice; later rendered frames hide the mistake.
    model.updateMatrixWorld(true);
    // The bounds follow the pose of the frame they are taken in. A model shown again (the viewer keeps
    // recent ones) reuses its first bounds, so it is framed exactly as when it was first loaded.
    const fitted = (model.userData.previewFitBounds ??= {}) as Record<string, number[]>;
    const fitId = JSON.stringify([fitKey, focusMaterial ?? null, reset]);
    let bounds: THREE.Box3;
    if (fitted[fitId] && !movement) bounds = new THREE.Box3().setFromArray(fitted[fitId]);
    else {
      const partBounds = focusMaterial ? skinPartBounds(model, focusMaterial) : null;
      bounds = partBounds && !partBounds.isEmpty() ? partBounds : heroPreviewBounds(model, normalizedScenes.get(model)?.bounds);
      if (bounds.isEmpty()) return;
      if (!movement) fitted[fitId] = [...bounds.min.toArray(), ...bounds.max.toArray()];
    }
    // Other heroes on the stage are framed with the hero, with room above them for what plays over their
    // heads (a parried attacker's stun marker floats about half its height above it)
    const engineTimeline = movement?.engine?.timeline;
    for (const actor of movement?.engine?.actors ?? []) {
      // Framed wherever it stands over the loop (it and the hero move along lines, so where their travel
      // turns is enough): measured where it stands now, then moved to each of those places
      const holder = actor.scene.parent;
      holder?.updateMatrixWorld(true);
      actor.scene.updateMatrixWorld(true);
      const measured = heroPreviewBounds(actor.scene);
      if (measured.isEmpty()) continue;
      measured.max.y += (measured.max.y - measured.min.y) * ACTOR_HEADROOM;
      const staged = engineTimeline?.actors?.find((candidate) => candidate.id === actor.id);
      if (!holder?.parent || !engineTimeline || !staged) {
        bounds = bounds.clone().union(measured);
        continue;
      }
      const toLocal = new THREE.Matrix4().copy(holder.matrixWorld).invert();
      for (const time of travelTurns(engineTimeline)) {
        const placed = new THREE.Matrix4().multiplyMatrices(holder.parent.matrixWorld,
          actorPlacementAt(actor.placement, actor.heroSourceFrame, actorShiftAt(engineTimeline, staged, time)));
        bounds = bounds.clone().union(measured.clone().applyMatrix4(placed.multiply(toLocal)));
      }
    }
    if (movement?.kind === 'dash' && movement.engine) {
      // The hero stays in place and the trail streams behind it: leave the same room the travel had
      bounds.expandByVector(new THREE.Vector3(MOVEMENT_DISTANCE / 2 + .35, .05, .05));
    } else if (movement?.kind === 'dash' && motionClock) {
      const frame = movementFrame(movement.kind, motionClock.current, movement.loop);
      const halfTravel = MOVEMENT_DISTANCE / 2;
      bounds.translate(new THREE.Vector3(halfTravel - frame.distance, 0, 0));
      bounds.expandByVector(new THREE.Vector3(halfTravel + .35, .05, .05));
    }
    let center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const perspective = camera as THREE.PerspectiveCamera;
    // One field per fit: the hideout's wider lens shows the room around the hero.
    const fov = hideout ? HIDEOUT_FOV : PREVIEW_CAMERA.fov;
    const tangent = Math.tan(THREE.MathUtils.degToRad(fov) / 2);
    const minimum = focusMaterial ? 0.08 : 1.6;
    Object.assign(perspective, { fov, near: focusMaterial ? 0.005 : 0.1 });
    perspective.updateProjectionMatrix();
    let distance = Math.max(size.y / 2 / tangent, size.x / 2 / tangent / Math.max(0.001, perspective.aspect ?? 1)) * 1.2 + size.z / 2;
    if (hideout && !focusMaterial && !movement) ({ target: center, distance } = hideoutFraming(bounds, fov, perspective.aspect ?? 1));
    distance = Math.max(minimum, distance);
    camera.position.copy(center).add(new THREE.Vector3(0, 0, distance));
    controls.target.copy(center);
    controls.minDistance = minimum;
    controls.maxDistance = Math.max(6, distance * 2);
    Object.assign(camera.userData, { previewHome: { position: camera.position.toArray(), target: center.toArray() } });
    if (restoredModel.current !== model) {
      restoredModel.current = model;
      cameraCommit.flush();
      const saved = focusMaterial ? null : readSavedView?.();
      if (saved) {
        camera.position.fromArray(saved.position);
        controls.target.fromArray(saved.target);
      }
    }
    controls.update();
    pendingFit.current = false;
  });
  useEffect(() => {
    const canvas = gl.domElement;
    canvas.setAttribute('tabindex', '0');
    canvas.setAttribute('aria-label', label);
    const focus = () => canvas.focus({ preventScroll: true });
    const keydown = (event: KeyboardEvent) => {
      const controls = controlsRef.current;
      if (!controls || event.ctrlKey || event.altKey || event.metaKey) return;
      const key = event.key.toLowerCase();
      if (!['w', 'a', 's', 'd', 'q', 'e', 'r', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) return;
      event.preventDefault();
      const offset = camera.position.clone().sub(controls.target);
      if (key === 'r') {
        const home = camera.userData.previewHome as { position: number[]; target: number[] } | undefined;
        controls.target.fromArray(home?.target ?? [0, 0, 0]);
        camera.position.fromArray(home?.position ?? [0, 0, 3.2]);
      } else if (key === 'q' || key === 'e') {
        camera.position.copy(controls.target).add(offset.setLength(THREE.MathUtils.clamp(offset.length() * (key === 'q' ? 1 / 1.1 : 1.1), controls.minDistance, controls.maxDistance)));
      } else {
        const horizontal = ['a', 'd', 'arrowleft', 'arrowright'].includes(key);
        const sign = ['a', 'w', 'arrowleft', 'arrowup'].includes(key) ? 1 : -1;
        if (event.shiftKey) {
          const direction = new THREE.Vector3(horizontal ? sign * 0.06 : 0, horizontal ? 0 : sign * 0.06, 0).applyQuaternion(camera.quaternion);
          controls.target.add(direction);
          camera.position.add(direction);
        } else {
          const spherical = new THREE.Spherical().setFromVector3(offset);
          if (horizontal) spherical.theta += sign * 0.08;
          else spherical.phi -= sign * 0.08;
          spherical.makeSafe();
          camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical));
        }
      }
      controls.update();
      saveView();
    };
    canvas.addEventListener('pointerdown', focus);
    canvas.addEventListener('keydown', keydown);
    return () => { canvas.removeEventListener('pointerdown', focus); canvas.removeEventListener('keydown', keydown); };
  }, [camera, gl, label, saveView]);
  useEffect(() => {
    // Dolly toward/away from the target in any state, clamped to min/max distance.
    const onWheel = (e: WheelEvent) => {
      const controls = controlsRef.current;
      if (!controls) return;
      e.preventDefault();
      // Part picking listens on the parent; wheel input must not raycast the model.
      e.stopPropagation();
      const offset = camera.position.clone().sub(controls.target);
      const dist = THREE.MathUtils.clamp(
        offset.length() * Math.exp(THREE.MathUtils.clamp(e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? gl.domElement.clientHeight : 1), -240, 240) * 0.001),
        controls.minDistance,
        controls.maxDistance
      );
      camera.position.copy(controls.target).add(offset.setLength(dist));
      controls.update(); saveView();
    };
    gl.domElement.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      gl.domElement.removeEventListener('wheel', onWheel);
    };
  }, [camera, gl, saveView]);

  return (
    <DreiOrbitControls
      ref={controlsRef}
      mouseButtons={painting ? PAINT_MOUSE_BUTTONS : undefined}
      makeDefault
      enableDamping
      enablePan
      enableZoom={false}
      minDistance={focusMaterial ? 0.08 : 1.6}
      maxDistance={6}
      onStart={() => {
        // eslint-disable-next-line react-hooks/immutability -- ref.current mutation is the sanctioned React pattern; `interaction` is a RefObject, not immutable hook state
        interaction.current.dragging = true;
      }}
      onEnd={() => {
        // eslint-disable-next-line react-hooks/immutability -- ref.current mutation is the sanctioned React pattern; `interaction` is a RefObject, not immutable hook state
        interaction.current.dragging = false;
        saveView();
      }}
    />
  );
}

/** Image-based lighting from a studio room or the bundled sky probe.
 *  Runs the selected source through PMREM and assigns the result as
 *  `scene.environment` so every MeshStandardMaterial gets real reflections and
 *  ambient instead of dead-flat directional-only shading. The PMREM target is
 *  bound to this Canvas's GL context, so it is generated per-mount (the per-hero
 *  view shows a single viewer); SoulContainerViewer would want a shared probe.
 *  Drei Environment is not used here: the viewer needs HDRCubeTextureLoader's
 *  six-face Radiance cubemap path and HalfFloat PMREM for the Deadlock IBL. */
function Environment({ intensity, studio, onProbe }: {
  intensity: number; studio: boolean; onProbe: (probe: ViewerAmbientProbe) => void;
}) {
  const { gl, scene } = useThree();
  useEffect(() => {
    // eslint-disable-next-line react-hooks/immutability -- R3F owns this mutable Three.js scene.
    scene.environmentIntensity = intensity;
  }, [scene, intensity]);
  useEffect(() => {
    let disposed = false;
    onProbe({ kind: 'pending' });
    const pmrem = new THREE.PMREMGenerator(gl);
    let envRT: THREE.WebGLRenderTarget | null = null;
    const sampleAmbient = (environment: THREE.Scene) => {
      void captureViewerAmbient(gl, environment).then((sh) => {
        if (!disposed) onProbe({ kind: 'ready', sh });
      }).catch(() => {
        if (!disposed) onProbe({ kind: 'fallback' });
      });
    };
    const applyStudioRoom = () => {
      // Keep the room's authored fill as well as its bright reflection cards.
      // Darkening its walls hid the broad reflections on Gawden's polished guns.
      const room = new RoomEnvironment();
      envRT = pmrem.fromScene(room, 0.04);
      // eslint-disable-next-line react-hooks/immutability -- R3F owns this mutable Three.js scene.
      scene.environment = envRT.texture;
      sampleAmbient(room);
      room.dispose();
      pmrem.dispose();
    };
    if (studio) {
      applyStudioRoom();
      return () => {
        disposed = true;
        scene.environment = null;
        envRT?.dispose();
      };
    }
    let fellBack = false;
    new HDRCubeTextureLoader()
      .setDataType(THREE.HalfFloatType)
      .load(IBL_FACES, (cube) => {
        if (disposed) {
          cube.dispose();
          pmrem.dispose();
          return;
        }
        envRT = pmrem.fromCubemap(cube);
        scene.environment = envRT.texture;
        const sky = new THREE.Scene();
        sky.background = cube;
        sampleAmbient(sky);
        cube.dispose();
        pmrem.dispose();
      }, undefined, () => {
        // The loader reports each failed face separately.
        if (fellBack) return;
        fellBack = true;
        if (disposed) pmrem.dispose();
        else applyStudioRoom();
      });
    return () => {
      disposed = true;
      scene.environment = null;
      envRT?.dispose();
    };
  }, [gl, scene, studio, onProbe]);
  return null;
}

/** Live trippy-skin preview: paints the body meshes with the trippy pattern and
 *  animates it. The sprite from `previewTrippySprite` is a horizontal frame
 *  strip (the same asset the 2D swatch flipbooks); we draw the current frame
 *  onto an offscreen canvas and feed it as a tiling CanvasTexture, so the paint
 *  flows on the model. This is an approximation of the engine's UV-scroll shader
 *  (body only; the GLB carries no weapon mesh), not the exact bake.
 *
 *  Originals are captured per material and restored on unmount, so toggling the
 *  preview off (or closing the panel) returns the model to its real skin. */
function TrippyPaint({
  scene,
  sprite,
  fps = 12,
  repeat = 2,
}: {
  scene: THREE.Object3D;
  sprite: TrippySpriteResult;
  fps?: number;
  repeat?: number;
}) {
  const texRef = useRef<THREE.CanvasTexture | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const startRef = useRef<number | null>(null);
  const lastFrameRef = useRef(-1);

  useEffect(() => {
    const canvas = document.createElement('canvas');
    canvas.width = sprite.size;
    canvas.height = sprite.size;
    canvasRef.current = canvas;

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat, repeat);
    tex.colorSpace = THREE.SRGBColorSpace;
    texRef.current = tex;

    const img = new Image();
    img.src = sprite.dataUrl;
    imgRef.current = img;

    // Unique materials so meshes sharing one material are touched once.
    const originals = new Map<THREE.MeshStandardMaterial, { map: THREE.Texture | null; color: number }>();
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        const sm = m as THREE.MeshStandardMaterial;
        if (!sm || originals.has(sm)) continue;
        originals.set(sm, { map: sm.map ?? null, color: sm.color?.getHex() ?? 0xffffff });
        sm.map = tex;
        sm.color?.setHex(0xffffff);
        sm.needsUpdate = true;
      }
    });

    return () => {
      for (const [sm, original] of originals) {
        sm.map = original.map;
        sm.color?.setHex(original.color);
        sm.needsUpdate = true;
      }
      originals.clear();
      tex.dispose();
      startRef.current = null;
      lastFrameRef.current = -1;
    };
  }, [scene, sprite, repeat]);

  useFrame((state) => {
    const tex = texRef.current;
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!tex || !canvas || !img || !img.complete || img.naturalWidth === 0) return;
    const now = state.clock.elapsedTime;
    if (startRef.current === null) startRef.current = now;
    const frame = Math.floor((now - startRef.current) * fps) % sprite.frames;
    if (frame === lastFrameRef.current) return;
    lastFrameRef.current = frame;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(
      img,
      frame * sprite.size,
      0,
      sprite.size,
      sprite.size,
      0,
      0,
      sprite.size,
      sprite.size
    );
    tex.needsUpdate = true;
  });

  return null;
}

/** Wraps every NPR-eligible material in `scene` with a CSM that layers the
 *  Deadlock cel ramp + rim + tint mask on the lit PBR output. Side-effects the
 *  shared scene graph in place (like the model effects / TrippyPaint), so one
 *  instance serves both PosedModel and RiggedModel (both render the same scene).
 *  Restores originals and disposes its CSM wrappers + mask clones on cleanup.
 *  No-op when disabled or when no material carries morphic data. */
/** Another hero a movement timeline stages, as loaded: its rig, clips and cloth. */
interface LoadedStagedActor {
  actor: TimelineActor;
  scene: THREE.Object3D;
  clips: THREE.AnimationClip[];
  clothModel: ClothModel | null;
}

/** A staged actor's materials take no skin part edits. */
const NO_PART_EDITS: SkinPartEdit[] = [];

function NprMaterials({
  scene,
  enabled,
  tint,
  unified,
  source2Active,
  celV2,
  citadel,
  exposure,
  ambientCube,
  mapProbe,
  ambientTarget,
  partEdits,
  authoredEmission,
}: {
  scene: THREE.Object3D;
  enabled: boolean;
  tint: THREE.Color | null;
  /** When true, build each material via the unified single pass
   *  (buildDeadlockMaterial) instead of the old applySource2MaterialHints +
   *  wrapMaterialWithNpr two-pass. */
  unified: boolean;
  /** Forces legacy wraps to rebuild after the mutating Source2 hint pass changes. */
  source2Active: boolean;
  celV2: boolean;
  /** Game-faithful lighting (see citadelNprLighting.ts) instead of the classic look. */
  citadel: boolean;
  /** Display exposure; the faithful ambient targets are divided by it. */
  exposure: number;
  ambientCube: NprAmbientCube | null;
  mapProbe: Extract<ViewerAmbientProbe, { kind: 'map' }> | null;
  ambientTarget: number;
  partEdits: SkinPartEdit[];
  authoredEmission: boolean;
}) {
  // Live handle to the builds so the tint effect + uTime ticker can poke uniforms
  // without a rebuild. Both paths expose { material, uniforms } so the per-frame /
  // tint effects below are path-agnostic.
  const buildsRef = useRef<
    Map<
      THREE.Material,
      {
        material: THREE.Material;
        uniforms: Record<string, THREE.IUniform>;
        selfIllumPulseFn?: ((t: number) => number) | null;
      }
    >
  >(new Map());

  useEffect(() => {
    if (!enabled) return;
    const builds = new Map<
      THREE.Material,
      {
        material: THREE.Material;
        uniforms: Record<string, THREE.IUniform>;
        selfIllumPulseFn?: ((t: number) => number) | null;
      }
    >();
    // Per-build teardown (dispose the owned CSM/clone/masks). On the unified path
    // this is the build's own dispose(); on the legacy path it mirrors the old
    // CSM + ownedTextures dispose.
    const disposers: Array<() => void> = [];
    const restore: Array<() => void> = [];

    const shells: Array<[THREE.Mesh, THREE.Mesh]> = [];
    const outlineBuilds = new Map<THREE.Material, DeadlockMaterialResult>();
    const authoredBuilds = new Map<THREE.Material, DeadlockMaterialResult>();
    const skipOutline = new THREE.MeshBasicMaterial({ visible: false });
    disposers.push(() => skipOutline.dispose());
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      const skinned = obj as THREE.SkinnedMesh;
      if (!mesh.isMesh && !skinned.isSkinnedMesh) return;

      const list = Array.isArray(mesh.material) ? [...mesh.material] : [mesh.material];
      const authoredShell = hasAuthoredShellMarker(mesh);
      if (authoredShell) {
        // Loader hides every marked primitive. Only this supported path reveals it.
        if (!unified || !citadel || !canRenderAuthoredShell(mesh)) return;
        const visible = mesh.visible;
        const raycast = mesh.raycast;
        mesh.visible = true;
        mesh.raycast = () => {};
        restore.push(() => { mesh.visible = visible; mesh.raycast = raycast; });
      }
      if (unified && citadel && !authoredShell) {
        const outlined = list.map((mat) => {
          if (!hasCitadelNprOutline(mat)) return skipOutline;
          let built = outlineBuilds.get(mat);
          if (!built) {
            built = buildDeadlockMaterial(mat, undefined, tint, authoredEmission ? 'authored' : 'preview', 'outline');
            outlineBuilds.set(mat, built);
            builds.set(built.material, built);
            disposers.push(built.dispose);
          }
          return built.material;
        });
        if (outlined.some((mat) => mat !== skipOutline)) {
          shells.push([mesh, citadelOutlineMesh(mesh, Array.isArray(mesh.material) ? outlined : outlined[0])]);
        }
      }
      list.forEach((mat, i) => {
        if (!mat) return;
        // NPR materials always; on the unified path also non-NPR self-illum
        // materials (familiar eyes) - they get the glow with cel/rim disabled.
        if (!isNprMaterial(mat) && !(unified && isSelfIllumMaterial(mat))) return;
        // Idempotency: legacy CSM stamps `__csm` on the base it wraps. Unified
        // wraps an owned clone, so per-pass dedup is handled by the builds map.
        if (!unified && (mat as { __csm?: unknown }).__csm) return;

        let b = authoredShell ? authoredBuilds.get(mat) : builds.get(mat);
        if (!b) {
          if (unified) {
            // ONE pass: state + CSM on an owned clone; base is never mutated.
            const built: DeadlockMaterialResult = buildDeadlockMaterial(mat, undefined, tint, authoredEmission ? 'authored' : 'preview', authoredShell ? 'authored-shell' : 'surface');
            built.uniforms.uCelV2.value = celV2 ? 1.0 : 0.0;
            b = {
              material: built.material,
              uniforms: built.uniforms,
              selfIllumPulseFn: built.selfIllumPulseFn,
            };
            if (authoredShell) authoredBuilds.set(mat, built);
            builds.set(authoredShell ? built.material : mat, b);
            disposers.push(built.dispose);
          } else {
            const built: NprWrapResult | null = wrapMaterialWithNpr(mat, undefined, tint);
            if (!built) return;
            built.uniforms.uCelV2.value = celV2 ? 1.0 : 0.0;
            b = { material: built.material, uniforms: built.uniforms };
            builds.set(mat, b);
            disposers.push(() => {
              built.material.dispose();
              built.ownedTextures.forEach((t) => t.dispose());
            });
          }
        }
        const next = b.material;
        if (Array.isArray(mesh.material)) {
          const arr = mesh.material;
          arr[i] = next;
          restore.push(() => {
            arr[i] = mat;
            // Legacy path mutates the base in place (onBeforeCompile / emissive),
            // so it must be reversed. The unified path never touched the base.
            if (!unified) unwrapNprBase(mat);
          });
        } else {
          mesh.material = next;
          restore.push(() => {
            mesh.material = mat;
            if (!unified) unwrapNprBase(mat);
          });
        }
      });
    });

    for (const [mesh, shell] of shells) mesh.add(shell);
    restore.push(() => { for (const [mesh, shell] of shells) mesh.remove(shell); });
    let active = true;
    if ([...builds.values()].some((build) => build.uniforms.uCitadelGlass.value > 0.5
      && build.uniforms.uCitadelGlassNoiseAmount.value > 0)) {
      void loadCitadelGlassNoise().then((texture) => {
        if (!active) return;
        for (const build of builds.values()) {
          build.uniforms.uCitadelGlassNoiseMap.value = texture;
          build.uniforms.uCitadelGlassNoiseReady.value = 1;
        }
      }).catch((error: unknown) => { console.warn('[HeroPoseViewer] glass noise unavailable:', error); });
    }
    buildsRef.current = builds;

    return () => {
      active = false;
      // Restore the original mesh.material references first, then dispose only what
      // this effect created. The parent loader effect's disposeScene then disposes
      // the restored originals, so there is no double-free.
      restore.forEach((fn) => fn());
      disposers.forEach((fn) => fn());
      builds.clear();
      buildsRef.current = new Map();
    };
    // `tint` is intentionally excluded: the separate effect below applies it by
    // mutating uniforms, so a recolor never tears down and rebuilds the builds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, enabled, unified, source2Active, authoredEmission, citadel]);

  // The game keeps rim light only on silhouettes, tested against scene depth.
  // Rendered after the pose and cloth updates of this frame (later subscriber).
  const { gl, camera } = useThree();
  const rimDepth = useMemo(() => new CitadelRimDepth(), []);
  useEffect(() => () => rimDepth.dispose(), [rimDepth]);
  useFrame(() => {
    if (!enabled || !citadel || buildsRef.current.size === 0) return;
    rimDepth.render(gl, scene, camera);
    buildsRef.current.forEach((b) => rimDepth.bind(b.uniforms, camera));
  });

  // Drive uTime for the self-illum UV scroll (viscous_head's liquid glow).
  useFrame((state) => {
    if (!enabled) return;
    const t = state.clock.elapsedTime;
    buildsRef.current.forEach((b) => {
      if (b.uniforms.uTime) b.uniforms.uTime.value = t;
      // Drive a dynamic self-illum envelope (inferno body's 0.5*sin(3*time())+0.5).
      // Static scales have no fn and keep uSelfIllumPulse at 1.
      if (b.selfIllumPulseFn && b.uniforms.uSelfIllumPulse) {
        const s = b.selfIllumPulseFn(t);
        // Guard: a future divergent expr could go NaN/Inf mid-stream; one bad
        // uniform write blows out the whole material.
        if (Number.isFinite(s)) b.uniforms.uSelfIllumPulse.value = s;
      }
    });
  });

  // Live tint (ability-recolor preview): mutate uniforms only, no rebuild.
  useEffect(() => {
    if (!enabled) return;
    buildsRef.current.forEach((b) => {
      const u = b.uniforms.uTintColor.value as THREE.Color;
      if (tint) u.copy(tint);
      else u.setRGB(1, 1, 1);
    });
  }, [tint, enabled]);

  useEffect(() => {
    const restore: Array<() => void> = [];
    buildsRef.current.forEach((build, original) => {
      const edit = editForMaterial(original.name, partEdits);
      const morphic = getMorphic(original);
      const matrix = build.uniforms.uSource2ColorTint?.value;
      const offset = build.uniforms.uSource2ColorTintOffset?.value;
      if (!edit?.tint || !morphic || !(matrix instanceof THREE.Matrix3) || !(offset instanceof THREE.Vector3)) return;
      const previousMatrix = matrix.clone();
      const previousOffset = offset.clone();
      const color = new THREE.Color(edit.repaint ? '#ffffff' : edit.tint);
      const mode = edit.repaint || edit.colorize === false ? 0 : 1;
      matrix.copy(source2TintMatrix(color, mode));
      const vector = new THREE.Vector3(color.r, color.g, color.b);
      offset.copy(mode === 1 ? vector.clone().sub(vector.clone().applyMatrix3(matrix)) : new THREE.Vector3());
      restore.push(() => { matrix.copy(previousMatrix); offset.copy(previousOffset); });
    });
    return () => restore.forEach((reset) => reset());
  }, [partEdits, scene, enabled, unified, source2Active, authoredEmission]);

  useEffect(() => {
    if (!enabled) return;
    buildsRef.current.forEach((b) => {
      if (b.uniforms.uCelV2) b.uniforms.uCelV2.value = celV2 ? 1.0 : 0.0;
    });
  }, [celV2, enabled, authoredEmission]);

  useEffect(() => {
    if (!enabled) return;
    buildsRef.current.forEach(({ uniforms }) => {
      uniforms.uNprAmbientCubeOn.value = ambientCube || mapProbe ? 1 : 0;
      if (uniforms.uKeyDir) uniforms.uKeyDir.value.copy(mapProbe ? mapProbe.primaryDirection : DEFAULT_NPR_TUNING.keyDir);
      if (ambientCube) uniforms.uNprAmbientCube.value = ambientCube.map((value) => value.clone());
      uniforms.uNprExposure.value.set(ambientTarget * Math.PI, NPR_EXPOSURE_RETAINED);
      if (uniforms.uCitadelLighting) {
        uniforms.uCitadelLighting.value = citadel ? 1 : 0;
        uniforms.uCitadelExposure.value = exposure;
        // Game ambient and light units carry no 1/PI; the probe cube is irradiance.
        if (mapProbe) uniforms.uCitadelAmbientFit.value.copy(mapProbe.lighting.normalization);
        else if (ambientCube) uniforms.uCitadelAmbientFit.value.copy(ambientLuminanceFit(ambientCube)).multiplyScalar(1 / Math.PI);
        else uniforms.uCitadelAmbientFit.value.set(0, 0, 0, 1);
      }
    });
  }, [ambientCube, mapProbe, ambientTarget, citadel, exposure, enabled, scene, unified, source2Active, authoredEmission]);

  return null;
}

/**
 * Always-on Source 2 draw state. Applies additive / translucent blend, backface
 * culling, and overlay render-order to EVERY material carrying morphic extras,
 * independent of the NPR / unified / source2 / bloom dev flags. This is the one
 * pass that runs on the default preview path, so additive self-illum glow
 * overlays (kept by the vpkmerge exporter) composite as `AdditiveBlending` rather
 * than rendering an opaque white hull. Mesh-level `renderOrder` is the piece the
 * material builders cannot set and persists across the flag-gated material swaps.
 */
function Source2DrawState({ scene, debug }: { scene: THREE.Object3D; debug: boolean }) {
  useEffect(() => {
    const compiled = compileSource2DrawState(scene);
    if (debug) {
      // Phase 3 round-trip inspection: blend-mode + renderOrder distribution and
      // the overlay mesh names, so a maintainer can confirm kept glow overlays
      // composite additively. Logging only; the compile itself is always-on.
      console.info('[source2drawstate]', compiled.stats, summarizeSource2Scene(scene));
    }
    return () => compiled.restore();
  }, [scene, debug]);

  return null;
}

function Source2MaterialHints({
  scene,
  enabled,
  debug,
  skipNpr,
}: {
  scene: THREE.Object3D;
  enabled: boolean;
  debug: boolean;
  skipNpr: boolean;
}) {
  useEffect(() => {
    if (!enabled) return;
    const hints = applySource2MaterialHints(
      scene,
      debug,
      skipNpr ? (mat) => !isNprMaterial(mat) : undefined
    );
    if (debug) console.info('[source2hints] summary', hints.stats);
    return () => hints.restore();
  }, [scene, enabled, debug, skipNpr]);

  return null;
}

const q = (x: number): number => Math.round(x * 100) / 100;

/** A loaded hero model and what was loaded with it. */
interface LoadedModel {
  /** The export it came from, including its modification time. */
  cacheKey: string;
  scene: THREE.Object3D;
  clips: THREE.AnimationClip[];
  clothModel: ClothModel | null;
  rigged: boolean;
  bytes: HeroModelBytes;
}

const NO_CLIPS: THREE.AnimationClip[] = [];

/** How long a hero switch keeps the previous hero on screen before the placeholder takes over. */
const SLOW_SWITCH_MS = 1000;
/** How long after the viewer comes back into view a change of hero still counts as part of its arrival. */
const ARRIVAL_MS = 150;

/** Whether a hideout has drawn in this session. Only the first load (or a cache build) is slow
 *  enough to explain; later ones come from memory or a warm cache. */
let hideoutWarmed = false;

/**
 * What stands in for the preview until all of it can show: the loader, over the viewer's surface. It
 * fades out in place once the viewer has drawn, and fades back in when a later change takes it away.
 * `progress` from 0 to 1 fills the loader's screen; without it the wait reports no position. `atOnce`
 * brings it back without the fade, for when what is under it must not show at all.
 */
function ViewerPlaceholder({ up, atOnce = false, progress, hero }: { up: boolean; atOnce?: boolean; progress?: number | null; hero: string }) {
  // Whether it has been down: the first one is there from the start, a later one fades in.
  const [returning, setReturning] = useState(false);
  if (!up && !returning) setReturning(true);
  // The loader leaves with the fade, then stops animating under it.
  const [gone, setGone] = useState(false);
  if (up && gone) setGone(false);
  return (
    <div aria-hidden data-viewer-placeholder={up ? 'up' : 'down'}
      onAnimationEnd={(event) => { if (!up && event.target === event.currentTarget) setGone(true); }}
      className={`pointer-events-none absolute inset-0 bg-bg-secondary ${up ? returning && !atOnce ? 'animate-fade-in' : '' : 'animate-fade-out'}`}>
      {!gone && <PreviewLoader progress={progress} hero={hero} />}
    </div>
  );
}

/** The fan in the corner, only once a model change takes long enough to notice. */
function SlowChangeIndicator() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 400);
    return () => clearTimeout(timer);
  }, []);
  return shown ? <FanSpinner className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-white/60" /> : null;
}

/** Links the staged actors' programs before they first draw, as HeroPrecompile does for the hero: hidden
 *  until then, and reported once all are linked. Mounted after the material builders. */
function StagedActorsPrecompile({ actors, onReady }: { actors: LoadedStagedActor[]; onReady: (actors: LoadedStagedActor[]) => void }) {
  const { gl, camera } = useThree();
  const getThree = useThree((state) => state.get);
  useEffect(() => {
    let cancelled = false;
    for (const actor of actors) installFastSkinnedBounds(actor.scene);
    const compile = precompileHidden(gl, getThree().scene, camera, actors.map((actor) => actor.scene), true);
    void compile.ready.then(() => { if (!cancelled) onReady(actors); });
    return () => { cancelled = true; compile.cancel(); };
  }, [gl, camera, getThree, actors, onReady]);
  return null;
}

/** Estimated GPU memory the viewer's hero models may hold, the one on screen included. A measured
 *  hero takes 25 to 145 MB (see docs/hideout-viewer.md), so this keeps three heavy heroes or
 *  about six light ones. The driver's real growth runs up to 1.6 times the estimate. */
const MODEL_CACHE_BUDGET = 512 * 1024 * 1024;

/** Half on an integrated GPU, which takes its memory from the system's, and less again with little
 *  system memory (deviceMemory reports RAM in GB, rounded and capped at 8). */
function modelCacheBudget(context: WebGLRenderingContext | WebGL2RenderingContext): number {
  let budget = MODEL_CACHE_BUDGET;
  try {
    const info = context.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(info ? context.getParameter(info.UNMASKED_RENDERER_WEBGL) : context.getParameter(context.RENDERER));
    if (/intel|apple|radeon\(tm\) graphics|radeon graphics|vega \d|mali|adreno/i.test(renderer)) budget /= 2;
  } catch { budget /= 2; }
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return memory && memory < 8 ? budget * memory / 8 : budget;
}

/** Frees the least recently shown kept models until they fit the budget beside `onScreen` bytes. */
function trimModels(recent: Map<string, LoadedModel>, onScreen: number, budget: number): void {
  let total = onScreen;
  for (const model of recent.values()) total += model.bytes.gpu;
  for (const [key, old] of recent) {
    if (total <= budget) break;
    recent.delete(key);
    total -= old.bytes.gpu;
    disposeScene(old.scene);
  }
}

/** Keeps a model that left the screen for a later switch back, most recent last, within the
 *  budget. Every viewer component restores what it changed on the model when the model leaves,
 *  so a kept model shows exactly as a fresh load. */
function retireModel(recent: Map<string, LoadedModel>, model: LoadedModel, budget: number): void {
  // Back to the state a fresh load is shown in: the rest pose heroNormalization left, no bounds.
  model.scene.traverse((object) => {
    const mesh = object as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    mesh.skeleton?.pose();
    // three computes these again when it next needs them.
    Object.assign(mesh, { boundingBox: null, boundingSphere: null });
  });
  model.scene.updateWorldMatrix(true, true);
  const previous = recent.get(model.cacheKey);
  if (previous && previous.scene !== model.scene) disposeScene(previous.scene);
  recent.delete(model.cacheKey);
  recent.set(model.cacheKey, model);
  trimModels(recent, 0, budget);
}

/** Links a new model's programs with the parallel compile extension before it first draws. A first
 *  draw would link them synchronously, stalling the canvas (and a loaded room) for seconds. Both
 *  post pipelines render the scene into a half-float target, so that is the state compiled for. */
function HeroPrecompile({ model, onReady }: { model: THREE.Object3D; onReady: (model: THREE.Object3D) => void }) {
  const { gl, camera } = useThree();
  const getThree = useThree((state) => state.get);
  useEffect(() => {
    let cancelled = false;
    // Outline shells, added by the material builders, skin the same vertices for frustum culling.
    installFastSkinnedBounds(model);
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    const previous = gl.getRenderTarget();
    let ready: Promise<unknown>;
    try {
      gl.setRenderTarget(target);
      ready = gl.compileAsync(model, camera, getThree().scene);
    } catch (error) {
      ready = Promise.reject(error);
    } finally {
      gl.setRenderTarget(previous);
      target.dispose();
    }
    // A failed compile draws anyway, where the error is reported as before.
    void ready.catch(() => {}).then(() => { if (!cancelled) onReady(model); });
    return () => { cancelled = true; };
  }, [gl, camera, getThree, model, onReady]);
  return null;
}

export interface HeroPoseViewerProps {
  heroName: string;
  /** Active visual VPK stack for this hero, ordered by the main process before export. */
  skinSources?: HeroPoseSkinSource[];
  /** Single-skin fallback when a multi-source preview stack cannot be exported. */
  fallbackSkinMetaKey?: string;
  /** Live Body + Gun trippy params to paint on the body in real time, or
   *  undefined for the plain skin. */
  trippyPreview?: TrippyPreview;
  partEdits?: SkinPartEdit[];
  highlightedPart?: string | null;
  focusMaterial?: string | null;
  onPartColors?: (colors: Record<string, string>) => void;
  onPartTextures?: (textures: Record<string, SkinPartTexture>) => void;
  onPartPick?: (material: string) => void;
  onPreviewCapture?: (capture: (() => Promise<string>) | null) => void;
  /** Selecting an area: clicks report texture points instead of picking a part, and the selection is drawn on the model. */
  regionSelection?: { material: string; seeds: SkinRegionSeed[]; picker: RegionPicker; onPick: (hit: ViewerPartHit) => void } | null;
  /** A saved area to outline without changing what clicks do. */
  regionHighlight?: { material: string; seeds: SkinRegionSeed[] } | null;
  /** Bakes a region's export mask from the loaded model. Resolves null when the material is not in this model. */
  onRegionBaker?: (baker: RegionBaker | null) => void;
  compact?: boolean;
  active?: boolean;
  /** Angle to hold the model at (radians), replacing the turntable spin. */
  turn?: RefObject<number | null>;
  workspaceKey?: string;
  movementPreview?: MovementViewerPreview;
  /** Clips to play instead of the model's own (an animation mod's preview): all of them back to back in a
   *  loop, or only `clip`. `paused` holds the pose. Neither is saved, unlike a clip picked in the viewer. */
  clipOverride?: { key: string; url: string; clip?: string | null; paused?: boolean };
  /** A body group choice to show instead of the default body (Seven without his gun during his ult). */
  meshGroup?: string;
  initialScene?: HeroViewerScene;
  /** Which scene choice this viewer remembers and opens on, unless `initialScene` fixes one. */
  sceneSurface?: ViewerSceneSurface;
  initialBackground?: ViewerBackground;
  /** The hero the viewer shows, which trails `heroName` while the next hero loads. */
  onShownHeroChange?: (hero: string) => void;
}

export default function HeroPoseViewer({
  heroName,
  skinSources = [],
  fallbackSkinMetaKey,
  trippyPreview,
  partEdits = [],
  highlightedPart = null,
  focusMaterial = null,
  onPartColors,
  onPartTextures,
  onPartPick,
  onPreviewCapture,
  regionSelection = null,
  regionHighlight = null,
  onRegionBaker,
  compact = false,
  active = true,
  turn,
  workspaceKey,
  movementPreview,
  clipOverride,
  meshGroup,
  initialScene,
  sceneSurface = 'preview',
  initialBackground = 'broadway',
  onShownHeroChange,
}: HeroPoseViewerProps) {
  const { t } = useTranslation();
  const viewKey = `${workspaceKey ?? `viewer:${heroName}`}:view`;
  // The model on screen and the hero and stack it was loaded for. A new hero leaves the previous
  // model on screen, playing as before, until its own model is ready to swap in behind a crossfade.
  const loadKey = JSON.stringify([heroName, skinSources.map((source) => `${source.priority}:${source.metaKey}`), fallbackSkinMetaKey ?? null]);
  const [loaded, setLoaded] = useState<{ key: string; heroName: string; skinSources: HeroPoseSkinSource[]; model: LoadedModel } | null>(null);
  const current = loaded?.key === loadKey;
  const loadedModel = loaded?.model ?? null;
  const scene = loadedModel?.scene ?? null;
  const shownHero = loaded?.heroName ?? heroName;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const crossfade = useViewerCrossfade();
  const attachCrossfade = useCallback((element: HTMLCanvasElement | null) => crossfade.attach(element), [crossfade]);
  // Models shown before, kept loaded so switching back to a hero is immediate (see retireModel).
  const recentModels = useRef(new Map<string, LoadedModel>());
  // Set from the renderer once the canvas exists, before any model is kept.
  const modelBudget = useRef(MODEL_CACHE_BUDGET / 2);
  const released = useRef(false);
  // A new model draws once its programs are linked, off the render loop.
  const [revealed, setRevealed] = useState<THREE.Object3D | null>(null);
  // A hero whose stage is still loading (see `stageHold`) stays behind the held frame until that is in.
  const stageHeld = useRef(false);
  const heroReady = useCallback((model: THREE.Object3D) => { setRevealed(model); if (!stageHeld.current) crossfade.revealSoon(); }, [crossfade]);
  // A new hero that takes longer than SLOW_SWITCH_MS (a first open exports it) gives way to the
  // placeholder rather than leaving the previous hero up under the new one's name. It stays until the
  // new model has drawn, and the swap then needs no crossfade.
  const [slowSwitch, setSlowSwitch] = useState(false);
  const otherHero = loaded !== null && loaded.heroName !== heroName;
  useEffect(() => {
    if (!otherHero) return;
    const timer = setTimeout(() => setSlowSwitch(true), SLOW_SWITCH_MS);
    return () => clearTimeout(timer);
  }, [otherHero, heroName]);
  // Coming back into view for another hero (a page mounted the viewer, or the panel was opened again),
  // the hero it still holds was never part of what is being opened: the placeholder covers it at once.
  // The page asks for its hero as it mounts, a moment after the viewer shows, hence the short window.
  const [arriving, setArriving] = useState(active);
  if (!active && !arriving) setArriving(true);
  useEffect(() => {
    if (!active || !arriving) return;
    const timer = setTimeout(() => setArriving(false), ARRIVAL_MS);
    return () => clearTimeout(timer);
  }, [active, arriving]);
  // That cover does not fade in: the hero under it must not show through even for a moment.
  const [coveredAtOnce, setCoveredAtOnce] = useState(false);
  if (active && arriving && otherHero && !slowSwitch) {
    setSlowSwitch(true);
    setCoveredAtOnce(true);
  }
  if (slowSwitch && !otherHero && (scene === null || revealed === scene)) setSlowSwitch(false);
  if (!slowSwitch && coveredAtOnce) setCoveredAtOnce(false);
  const placeholderUp = useRef(false);
  placeholderUp.current = slowSwitch;
  // Until the swapped-in model draws, the screen still shows the previous one (or the placeholder).
  const settling = slowSwitch || (scene !== null && revealed !== scene);
  // The hero whose model last drew: the crossfade keeps the previous frame up until the next one has.
  const [drawnHero, setDrawnHero] = useState<string | null>(null);
  if (loaded && scene !== null && revealed === scene && drawnHero !== loaded.heroName) setDrawnHero(loaded.heroName);
  const displayedHero = slowSwitch ? heroName : drawnHero ?? heroName;
  useEffect(() => { onShownHeroChange?.(displayedHero); }, [displayedHero, onShownHeroChange]);
  const modelClips = loadedModel?.clips ?? NO_CLIPS;
  // An override plays its one chosen clip (all of them joined by default), whatever the viewer has saved.
  const overrideClip = clipOverride ? clipOverride.clip ?? OVERRIDE_ALL_CLIPS : null;
  const clips = useMemo(() => {
    const chosen = overrideClip === null ? null : modelClips.find((clip) => clip.name === overrideClip);
    return chosen ? [chosen] : modelClips;
  }, [modelClips, overrideClip]);
  const rigged = loadedModel?.rigged ?? false;
  const clothModel = loadedModel?.clothModel ?? null;
  const [animationUnavailable, setAnimationUnavailable] = useState(false);
  const [generating, setGenerating] = useState(false);
  const interaction = useRef<TurntableInteraction>({ dragging: false, paused: compact ? false : !initialHeroPreviewFlags().autoRotate, turn });
  const [spinPaused, setSpinPaused] = useState(() => compact ? false : !initialHeroPreviewFlags().autoRotate);
  const [playback, setPlayback] = useFoundryDraft(`${viewKey}:playback`, z.object({ paused: z.boolean(), speed: z.number().finite().min(0.1).max(4) }), { paused: false, speed: 1 });
  // Selecting an area holds the pose and the turntable: picking on a moving model misses, and a still
  // pose lets hover and brush strokes test cached geometry instead of re-skinning it every frame.
  const holdPose = !!regionSelection;
  // The outgoing model also holds still while the next one loads, leaving the frame time to its load.
  const switching = loaded !== null && !current;
  const holdPlayback = holdPose || switching;
  const overridePaused = !!clipOverride?.paused;
  const heldPlayback = useMemo(() => (holdPlayback || overridePaused) && !playback.paused ? { ...playback, paused: true } : playback,
    [holdPlayback, overridePaused, playback]);
  useEffect(() => {
    if (!holdPose) return;
    const turntable = interaction.current;
    const paused = turntable.paused;
    turntable.paused = true;
    return () => { turntable.paused = paused; };
  }, [holdPose]);
  // Only a clip the user picks is saved; empty plays the export's default, which can change with the export.
  // The key moved from `:clip` when the viewer stopped saving its own default, so old saved defaults drop.
  const [clipName, setClipName] = useFoundryDraft(`${viewKey}:pickedClip`, z.string().max(512), '');
  // The model on screen keeps its clip until the next hero's model replaces it.
  const [shownClip, setShownClip] = useState(clipName);
  if (current && shownClip !== clipName) setShownClip(clipName);
  const playingClip = current ? clipName : shownClip;
  const [seek, setSeek] = useState<HeroPlaybackSeek>({ time: 0, revision: 0 });
  const playbackProgressRef = useRef<HeroPlaybackProgress>({ time: 0, duration: 0 });
  const hideoutDefault = useAppStore((state) => state.settings?.experimentalHideoutDefault === true);
  // Fixed for this open: the hideout cache finishing mid-view never swaps the scene. A viewer shared
  // between pages takes each page's fixed scene as it changes.
  const [openingScene] = useState(() => openingViewerScene(undefined, 'midtown', hideoutDefault, hideoutReadyNow()));
  const defaultScene = initialScene ?? (sceneSurface === 'doorStuck' ? 'hideout' : openingScene);
  useEffect(() => { if (hideoutDefault) refreshHideoutReady(); }, [hideoutDefault]);
  // One scene per surface, the last one chosen there. A viewer with a fixed opening scene keeps its own.
  const draftScope = useAppStore((state) => foundryDraftScope(state.settings));
  useState(() => {
    if (initialScene) return;
    try { migrateViewerScene(localStorage, draftScope, viewKey); } catch { /* Storage may be unavailable. */ }
  });
  const [storedScene, setViewerScene] = useFoundryDraft<HeroViewerScene>(initialScene ? ownViewerSceneDraft(viewKey) : viewerSceneDraft(sceneSurface), heroViewerSceneSchema, defaultScene);
  // Compact (the Installed peek) renders like the full viewer's transparent scene: studio light, no backdrop.
  const chosenScene = compact ? 'transparent' : storedScene;
  const wantsHideout = chosenScene === 'hideout';
  // A first hideout open builds its cache, which takes tens of seconds. The placeholder stays up for
  // the build and the room's load after it, showing how far both have come. Under it the viewer is on
  // Studio until the hideout takes over, unless another scene was chosen.
  const [hideoutCache, setHideoutCache] = useState<'unknown' | 'building' | 'ready'>(() => hideoutReadyNow() ? 'ready' : 'unknown');
  useEffect(() => {
    if (!wantsHideout || hideoutCache !== 'unknown') return;
    let cancelled = false;
    void Promise.resolve().then(() => window.electronAPI.isHideoutSceneReady()).then((ready) => { if (!cancelled) setHideoutCache(ready ? 'ready' : 'building'); },
      () => { if (!cancelled) setHideoutCache('ready'); });
    return () => { cancelled = true; };
  }, [wantsHideout, hideoutCache]);
  const buildingHideout = wantsHideout && hideoutCache === 'building';
  // What the first hideout wait has done so far: the cache build's stages, then the room's load marks.
  const [hideoutBuilt, setHideoutBuilt] = useState(false);
  const [buildProgress, setBuildProgress] = useState<number | null>(null);
  useEffect(() => {
    if (!buildingHideout) return;
    let live = true;
    const poll = () => void Promise.resolve().then(() => window.electronAPI.getHideoutBuildProgress())
      .then((value) => { if (live) setBuildProgress(value); }, () => {});
    poll();
    const timer = setInterval(poll, 500);
    return () => { live = false; clearInterval(timer); };
  }, [buildingHideout]);
  const [roomProgress, setRoomProgress] = useState(0);
  const roomLoadStage = useCallback((stage: string) => setRoomProgress((done) => Math.max(done, roomStageProgress(stage))), []);
  useEffect(() => {
    if (hideoutCache !== 'building') return;
    // A failed build lets the hideout show its own failure. Studio gives way behind its last frame.
    void window.electronAPI.loadHideoutScene().catch(() => {}).finally(() => {
      crossfade.cover();
      setHideoutBuilt(true);
      setHideoutCache('ready');
      crossfade.revealSoon();
    });
  }, [hideoutCache, crossfade]);
  const [hideoutStatus, setHideoutStatus] = useState<HideoutStatus>({ kind: 'loading' });
  // A room that failed leaves the hero in the Studio's lights and post, under the notice below.
  const hideoutFailed = wantsHideout && hideoutStatus.kind === 'failed';
  const viewerScene = buildingHideout || hideoutFailed ? 'studio' : chosenScene;
  // The room stays loaded for a while after another scene is chosen, so coming back is instant.
  const [hideoutResident, setHideoutResident] = useState(wantsHideout);
  if (wantsHideout && !hideoutResident) setHideoutResident(true);
  // A failed room isn't kept: choosing the hideout again loads it afresh.
  if (!wantsHideout && hideoutResident && hideoutStatus.kind === 'failed') {
    setHideoutResident(false);
    setHideoutStatus({ kind: 'loading' });
  }
  useEffect(() => {
    if (wantsHideout || !hideoutResident) return;
    const timer = setTimeout(() => setHideoutResident(false), HIDEOUT_RESIDENT_MS);
    return () => clearTimeout(timer);
  }, [wantsHideout, hideoutResident]);
  // The hideout's metadata and lighting start loading before the canvas mounts, unless the room is still loaded.
  const roomLoaded = useRef(false);
  useEffect(() => {
    if (viewerScene === 'hideout' && !roomLoaded.current) preloadHideout(viewKey);
    roomLoaded.current = viewerScene === 'hideout' || hideoutResident;
  }, [viewerScene, viewKey, hideoutResident]);
  // Whether the room, its saved frame or the real one, has drawn since it loaded. Until then the
  // hideout keeps its placeholder up, so the hero and the room appear together.
  const [roomShown, setRoomShown] = useState(false);
  if (roomShown && !hideoutResident) setRoomShown(false);
  const snapshotShown = useCallback(() => setRoomShown(true), []);
  const hideoutWarm = hideoutWarmed || roomShown;
  useEffect(() => { if (roomShown) hideoutWarmed = true; }, [roomShown]);
  // The room's arrival, behind the frame before it.
  const roomArrive = useCallback(() => { crossfade.cover(); crossfade.revealSoon(); setRoomShown(true); }, [crossfade]);
  const chooseScene = useCallback((value: HeroViewerScene) => {
    crossfade.cover();
    setViewerScene(value);
    crossfade.revealSoon();
  }, [crossfade, setViewerScene]);
  const lighting = viewerScene === 'midtown' ? 'midtown' : 'studio';
  // Display exposure for the Deadlock tone curve; the game-faithful ambient divides by it.
  const [wireframe, setWireframe] = useState(false);
  const [, , saveCameraView] = useFoundryDraft(`${viewKey}:camera`, viewerCameraSchema.nullable(), null);
  // Camera moves save without a rerender, so the saved view is read when a model needs it.
  const readCameraView = useCallback(() => {
    try { return readFoundryDraft(localStorage, foundryDraftKey(draftScope, `${viewKey}:camera`), viewerCameraSchema.nullable()) ?? null; }
    catch { return null; }
  }, [draftScope, viewKey]);
  const hideoutInfo = hideoutStatus.kind === 'failed' ? undefined : hideoutStatus.info;
  const [ambientProbe, setAmbientProbe] = useState<ViewerAmbientProbe>({ kind: 'pending' });
  const previewExposure = viewerScene === 'hideout' ? hideoutInfo?.exposure ?? 1 : viewerScene === 'midtown' ? 1.6 : 1.3;
  const lightScale = viewerLightScale(previewExposure);
  const ambientCube = useMemo(() => ambientProbe.kind === 'ready'
    ? viewerAmbientCube(ambientProbe.sh, VIEWER_ENVIRONMENT_INTENSITY[lighting], viewerScene !== 'hideout') : null, [ambientProbe, lighting, viewerScene]);
  const [resetView, setResetView] = useState(0);
  const [viewerError, setViewerError] = useState<string | null>(null);
  const pendingTextures = useRef(new Set<string>());
  const textureFailed = useRef(false);
  const partPatternFailed = useCallback(() => { textureFailed.current = true; setViewerError(t('foundry.skin.patternPreviewFailed')); }, [t]);
  // Counts edits landing on the model, so a finished paint stroke stays drawn until its paint shows.
  const [partEditsApplied, setPartEditsApplied] = useState(0);
  const partEditApplied = useCallback(() => setPartEditsApplied((count) => count + 1), []);
  const partTexturePending = useCallback((material: string, pending: boolean) => {
    if (pending) { pendingTextures.current.add(material); textureFailed.current = false; }
    else pendingTextures.current.delete(material);
  }, []);
  const backdrop = useViewerBackdrop(!compact, initialBackground);
  const backdropError = backdrop.errorKey === 'locker.pose.backgroundTooLarge'
    ? t('locker.pose.backgroundTooLarge') : backdrop.errorKey ? t('locker.pose.backgroundFailed') : null;
  const viewerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!scene || !onRegionBaker) return;
    onRegionBaker(regionBaker(scene));
    return () => onRegionBaker(null);
  }, [scene, onRegionBaker]);
  useEffect(() => {
    if (!scene || !onPreviewCapture) return;
    let active = true;
    onPreviewCapture(async () => {
      const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await frame(); await frame();
      const deadline = performance.now() + 10_000;
      const pending = () => pendingTextures.current.size > 0 || viewerRef.current?.dataset.lightingProbe === 'pending';
      while (active && pending() && performance.now() < deadline) await frame();
      await frame();
      const source = canvasRef.current;
      if (!active || !source || !source.width || !source.height || pending() || textureFailed.current) throw new Error('Preview is not ready');
      const image = document.createElement('canvas');
      image.width = 640;
      image.height = 400;
      const context = image.getContext('2d');
      if (!context) throw new Error('No preview image context');
      const cropWidth = Math.min(source.width, source.height * image.width / image.height);
      const width = cropWidth / source.height * image.height;
      context.drawImage(source, (source.width - cropWidth) / 2, 0, cropWidth, source.height,
        (image.width - width) / 2, 0, width, image.height);
      return image.toDataURL('image/webp', 0.85);
    });
    return () => { active = false; onPreviewCapture(null); };
  }, [scene, onPreviewCapture]);
  const [failed, setFailed] = useState(false);
  const waitingForRoom = viewerScene === 'hideout' && !roomShown && hideoutStatus.kind !== 'failed';
  const [roomWaitOver, setRoomWaitOver] = useState(false);
  if (roomWaitOver && !waitingForRoom) setRoomWaitOver(false);
  useEffect(() => {
    if (!waitingForRoom) return;
    const timer = setTimeout(() => setRoomWaitOver(true), ROOM_WAIT_MS);
    return () => clearTimeout(timer);
    // A first load reports its stages: the wait runs on while they keep coming.
  }, [waitingForRoom, roomProgress]);
  // The canvas mounts with the first model and then outlives model changes.
  const [canvasMounted, setCanvasMounted] = useState(false);
  if (scene && !canvasMounted) setCanvasMounted(true);
  // A loaded room keeps the last hero's scale and ground while the next hero loads.
  const [roomPlacement, setRoomPlacement] = useState({ scale: 1, ground: -1.02 });
  const sceneNormalization = scene ? normalizedScenes.get(scene) : undefined;
  // A clip that lowers the hero's floor contact (the export records how far) raises the floor with it.
  const groundClip = rigged ? clips.find((clip) => clip.name === playingClip) ?? pickIdleClip(clips, shownHero) : null;
  const clipFloor = typeof groundClip?.userData.grimoireFloor === 'number' ? groundClip.userData.grimoireFloor : 0;
  const ground = sceneNormalization ? sceneNormalization.ground + sceneNormalization.scale * clipFloor : roomPlacement.ground;
  if (sceneNormalization && (sceneNormalization.scale !== roomPlacement.scale || ground !== roomPlacement.ground)) {
    setRoomPlacement({ scale: sceneNormalization.scale, ground });
  }
  const [effect, setEffect] = useState<EffectMount | null>(null);
  const [effectUnavailable, setEffectUnavailable] = useState(false);
  const sourceKey = skinSources.map((source) => `${source.priority}:${source.metaKey}`).join('|');
  const gifError = useCallback(() => setViewerError(t('locker.pose.gifFailed')), [t]);
  const gif = useViewerGif(canvasRef, `${heroName}:${sourceKey}:${scene?.uuid ?? ''}`, heroName, gifError);
  const [devFlags, setDevFlags] = useState<DevPreviewFlags>(initialHeroPreviewFlags);
  const [bloomParams, setBloomParams] = useState<BloomParams>(() => ({
    intensity: BLOOM_INTENSITY,
    radius: BLOOM_RADIUS,
    threshold: BLOOM_THRESHOLD,
  }));
  const setDevFlag = useCallback((key: keyof DevPreviewFlags, storageKey: string, value: boolean) => {
    writePreviewFlag(storageKey, value);
    if ((key === 'effects' || key === 'cloth') && value) writePreviewFlag('grimoire.preview.animated', true);
    setDevFlags((current) => ({ ...current, [key]: value, ...((key === 'effects' || key === 'cloth') && value ? { animated: true } : {}) }));
  }, []);
  const activeRenderFlags = {
    ...(import.meta.env.DEV ? devFlags : RELEASE_RENDER_FLAGS),
    cloth: devFlags.cloth,
    animated: devFlags.animated,
    bloom: devFlags.bloom,
    ...(movementPreview ? { animated: true } : {}),
  };
  // The hero's own ambient effects keep playing under a movement preview (Celeste's horn through a dash)
  const sourceParticlesEnabled = devFlags.effects && devFlags.sourceParticles;
  const effectPreviewEnabled = devFlags.effects && !devFlags.sourceParticles;
  const clipNamesKey = clips.map((clip) => clip.name).join('|');
  // Follows the model on screen, so its particles stay with it until the next model swaps in.
  const sourceParticlesKey = `${loaded?.key ?? ''}|${clipNamesKey}`;
  const particleTarget = loaded ? { heroName: loaded.heroName, skinSources: loaded.skinSources } : null;
  const particleModelReady = scene !== null;
  const [loadedSourceParticles, setLoadedSourceParticles] = useState<{ key: string; mount: SourceParticleMount | null; postBloomEnabled: boolean } | null>(null);
  const sourceParticles = sourceParticlesEnabled && loadedSourceParticles?.key === sourceParticlesKey ? loadedSourceParticles.mount : null;

  // A movement preview on the faithful runtime: the hero's clips and the game's data stage the effects
  // Compact viewers play it too: the Installed preview of a saved dash or heavy melee effect.
  const movementEngineEnabled = devFlags.effects && devFlags.sourceParticles && !!movementPreview?.request;
  // One engine preview per kind and hero: the choice recolours it in memory
  const movementEngineKey = movementPreview?.request ? `${movementPreview.kind}|${movementPreview.request.heroName}` : '';
  // The last engine preview loaded: it keeps playing, for the same hero and kind, while a recolour's loads
  const [loadedMovementEngine, setLoadedMovementEngine] = useState<{
    key: string; kind: MovementFxChoice['kind']; heroName: string; preview: MovementEnginePreview; bundle: ParticleBundle;
  } | null>(null);
  // Other heroes the timeline stages (the attacker a parry catches): vanilla rigs, loaded like the hero's
  const movementKindForActors = movementEngineEnabled ? movementPreview?.kind : undefined;
  const stagedActors = useMemo(() => movementKindForActors ? movementActors(movementKindForActors) : [], [movementKindForActors]);
  const stagedActorsKey = stagedActors.map((actor) => `${actor.id}:${actor.hero}`).join('|');
  const [loadedActors, setLoadedActors] = useState<{ key: string; actors: LoadedStagedActor[] } | null>(null);
  useEffect(() => {
    if (!stagedActorsKey) return;
    let cancelled = false;
    const scenes: THREE.Object3D[] = [];
    (async () => {
      const actors: LoadedStagedActor[] = [];
      for (const actor of stagedActors) {
        try {
          let rig = await getRiggedHeroPose(actor.hero, []);
          if (!rig.hasModel && !cancelled) rig = await exportRiggedHeroPose(actor.hero, []);
          if (cancelled) return;
          if (!rig.hasModel) continue;
          // With its cloth sidecar: a coat drapes as the hero's does
          const { gltf, clothModel: actorCloth } = await loadRiggedHeroPreview(rig, true, true);
          scenes.push(gltf.scene);
          if (cancelled) return;
          installFastSkinnedBounds(gltf.scene);
          enableVertexColors(gltf.scene);
          actors.push({ actor, scene: gltf.scene, clothModel: actorCloth, clips: (gltf.animations ?? []).filter((c) => Number.isFinite(c.duration) && c.duration > 0.001) });
        } catch (error) {
          // The timeline still stages the actor's effects where it would stand
          console.warn('[HeroPoseViewer] staged actor unavailable:', actor.hero, error);
        }
      }
      if (!cancelled) setLoadedActors({ key: stagedActorsKey, actors });
    })();
    return () => { cancelled = true; for (const actorScene of scenes) disposeScene(actorScene); };
    // stagedActorsKey covers the actors
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stagedActorsKey]);
  const actorLoads = useMemo(() => !stagedActorsKey ? [] : loadedActors?.key === stagedActorsKey && scene ? loadedActors.actors : null,
    [stagedActorsKey, loadedActors, scene]);
  const movementHeroName = movementPreview?.request?.heroName;
  const movementEngine = useMemo(() => {
    const kind = movementPreview?.kind;
    // The timeline waits for the staged actors: their clips time it
    if (!movementEngineEnabled || !kind || !loadedMovementEngine || loadedMovementEngine.kind !== kind
      || loadedMovementEngine.heroName !== movementHeroName || !actorLoads || !scene) return undefined;
    const { preview, bundle } = loadedMovementEngine;
    const movementClips = (list: THREE.AnimationClip[]) => new Map(list.filter((clip) => clip.name.startsWith('movement_')).map((clip) => [clip.name, clip.duration]));
    const timeline = buildMovementTimeline({
      kind,
      data: preview.data,
      clipDurations: movementClips(clips),
      fallbackMeleeAttachment: configurationAttachment(bundle, preview.data.melee?.holdBegin ?? null, 1),
      actorClipDurations: new Map(actorLoads.map((loaded) => [loaded.actor.id, movementClips(loaded.clips)])),
      actorData: new Map(Object.entries(preview.actors ?? {})),
      continueClip: (fromName, fromTime, toName) => {
        const from = clips.find((clip) => clip.name === fromName), to = clips.find((clip) => clip.name === toName);
        return from && to ? matchingClipTime(from, fromTime, to) : 0;
      },
    });
    // Loaded with nothing to stage: null, not undefined, so the preview stops waiting for it
    if (!timeline) return null;
    // Each actor where the timeline stands it (the heavy melee's target past the lunge)
    const heroSourceFrame = sourceFrame(scene);
    const actors = actorLoads.flatMap(({ actor, scene: actorScene, clips: actorClips, clothModel: actorCloth }): StagedActorMount[] => {
      const staged = timeline.actors?.find((candidate) => candidate.id === actor.id);
      return staged ? [{ id: actor.id, hero: actor.hero, scene: actorScene, clips: actorClips, clothModel: actorCloth,
        placement: actorPlacement(scene, actorScene, staged), heroSourceFrame }] : [];
    });
    return { bundle, textureBaseUrl: preview.textureBaseUrl, timeline, actors, recolour: preview.recolour };
  }, [movementEngineEnabled, movementPreview?.kind, loadedMovementEngine, movementHeroName, clips, actorLoads, scene]);
  // The choice applied to the game's effects in memory, as the bake applies it: a colour change shows at once
  const movementChoice = movementPreview?.request?.choice;
  const liveMovementBundle = useMemo(() => {
    if (!movementEngine?.recolour || !movementChoice || movementChoice.kind !== movementPreview?.kind) return movementEngine?.bundle;
    try {
      return applyMovementRecolour(movementEngine.bundle, movementEngine.recolour, movementChoice);
    } catch (error) {
      console.warn('[HeroPoseViewer] movement recolour:', error);
      return movementEngine.bundle;
    }
  }, [movementEngine, movementChoice, movementPreview?.kind]);
  // Without the engine (Engine particles off, or its preview failed) the bake's descriptor plays instead
  const [movementEngineFailed, setMovementEngineFailed] = useState<string | null>(null);
  // A staged preview appears whole. Until its timeline and the other actors are in, and their programs
  // linked, the hero would stand idle and alone: the last frame is held instead (a change of stage),
  // and the placeholder takes over when that runs long or there is no frame to hold (a first open).
  const [compiledActors, setCompiledActors] = useState<LoadedStagedActor[] | null>(null);
  const stageWaiting = movementEngineEnabled && movementEngineFailed !== movementEngineKey
    && (movementEngine === undefined || !!movementEngine && !!actorLoads?.length && compiledActors !== actorLoads);
  const stageKey = movementEngineEnabled ? movementEngineKey : '';
  const [stageWait, setStageWait] = useState<{ key: string; phase: 'long' | 'over' } | null>(null);
  if (!stageWaiting && stageWait) setStageWait(null);
  useEffect(() => {
    if (!stageWaiting) return;
    const long = setTimeout(() => setStageWait({ key: stageKey, phase: 'long' }), STAGE_GRACE_MS);
    // A stage that never arrives leaves the hero on its own, as a failed one does.
    const over = setTimeout(() => setStageWait({ key: stageKey, phase: 'over' }), STAGE_WAIT_MS);
    return () => { clearTimeout(long); clearTimeout(over); };
  }, [stageWaiting, stageKey]);
  const stagePhase = stageWaiting && stageWait?.key === stageKey ? stageWait.phase : 'grace';
  const stageHold = stageWaiting && stagePhase !== 'over';
  const heroDrawn = scene !== null && revealed === scene;
  // Before the next frame draws the hero without its stage. A hero that has not drawn yet reveals itself.
  useLayoutEffect(() => {
    stageHeld.current = stageHold;
    if (stageHold) crossfade.cover();
    else if (heroDrawn) crossfade.revealSoon();
  }, [stageHold, heroDrawn, crossfade]);
  const movementRequest = movementPreview?.request;
  const legacyMovementRequest = movementRequest && (!movementEngineEnabled || movementEngineFailed === movementEngineKey) ? movementRequest : null;
  const [legacyMovement, setLegacyMovement] = useState<{ request: MovementFxPreviewRequest; value: MovementFxPreview } | null>(null);
  useEffect(() => {
    if (!legacyMovementRequest) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      window.electronAPI.previewMovementFx(legacyMovementRequest)
        .then((value) => { if (!cancelled) setLegacyMovement({ request: legacyMovementRequest, value }); },
          (error: unknown) => console.warn('[HeroPoseViewer] movement preview unavailable:', error));
    }, 350);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [legacyMovementRequest]);
  const stagedMovementPreview = useMemo((): MovementViewerPreview | undefined => {
    if (!movementPreview) return undefined;
    if (movementEngine && liveMovementBundle) return { ...movementPreview, engine: { ...movementEngine, bundle: liveMovementBundle } };
    // The last descriptor loaded keeps playing while the next one bakes
    const legacy = legacyMovement && legacyMovement.request.heroName === movementRequest?.heroName && legacyMovement.request.choice.kind === movementPreview.kind
      ? legacyMovement.value : null;
    return legacy ? { ...movementPreview, ...legacy } : movementPreview;
  }, [movementPreview, movementEngine, liveMovementBundle, legacyMovement, movementRequest?.heroName]);
  const activeDescriptor = stagedMovementPreview?.descriptor ?? effect?.descriptor;
  const partialEffect = useMemo(() => activeDescriptor ? fxPreviewIssues(activeDescriptor).length > 0
    || (scene ? particleAttachmentIssues(activeDescriptor, scene).length > 0 : false) : false, [activeDescriptor, scene]);
  useEffect(() => {
    if (!movementEngineEnabled || !movementRequest) return;
    let cancelled = false;
    (async () => {
      try {
        const preview = await window.electronAPI.previewMovementEngine(movementRequest);
        const res = await fetch(preview.bundleUrl);
        if (!res.ok) throw new Error(`${res.status} ${preview.bundleUrl}`);
        const bundle = (await res.json()) as ParticleBundle;
        if (!cancelled) setLoadedMovementEngine({ key: movementEngineKey, kind: movementRequest.choice.kind, heroName: movementRequest.heroName, preview, bundle });
      } catch (error) {
        // The engine preview is optional; the bake's overlay stands in
        console.warn('[HeroPoseViewer] movement engine preview unavailable:', error);
        if (!cancelled) setMovementEngineFailed(movementEngineKey);
      }
    })();
    return () => { cancelled = true; };
    // movementEngineKey covers the request
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movementEngineKey, movementEngineEnabled]);

  // The pose GLB has no weapon mesh, so a weapons-only paint has nothing to show
  // here, and intensity 0 is "no paint". Otherwise fetch the pattern as an
  // animated sprite strip (debounced) and flipbook it onto the body materials.
  const showTrippy =
    !!trippyPreview && trippyPreview.targets !== 'weapons' && trippyPreview.intensity > 0;
  const trippyKey = showTrippy
    ? `${trippyPreview.style}:${q(trippyPreview.intensity)}:${q(trippyPreview.phase)}:${q(trippyPreview.scroll)}`
    : null;
  const [trippySprite, setTrippySprite] = useState<TrippySpriteResult | null>(null);
  const features = resolveHeroPoseRenderFeatures(activeRenderFlags, !!trippySprite);
  const movementKind = movementPreview?.kind;
  useEffect(() => {
    if (!focusMaterial && !movementKind) return;
    interaction.current.paused = true;
    setSpinPaused(true);
  }, [focusMaterial, movementKind]);
  useEffect(() => {
    if (!movementKind) return;
    const names = ['movement_standing', 'weapon_stand_idle', 'primary_idle'];
    const clip = names.map((name) => clips.find((candidate) => candidate.name === name)).find(Boolean);
    if (clip) setClipName(clip.name);
  }, [movementKind, clips, setClipName]);
  useEffect(() => {
    if (!showTrippy || !trippyPreview) {
      setTrippySprite(null);
      return;
    }
    let cancelled = false;
    const handle = setTimeout(() => {
      previewTrippySprite({
        style: trippyPreview.style,
        phase: q(trippyPreview.phase),
        scroll: q(trippyPreview.scroll),
        intensity: q(trippyPreview.intensity),
        frames: 24,
        size: 128,
      })
        .then((sprite) => {
          if (!cancelled) setTrippySprite(sprite);
        })
        .catch(() => {
          if (!cancelled) setTrippySprite(null);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
    // trippyKey encodes the params that change the sprite.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trippyKey]);

  useEffect(() => {
    // A new hero or skin stack replaces the model in the same canvas: the
    // renderer, the scene and its post stay, and so does a loaded hideout.
    let cancelled = false;
    setFailed(false);
    setViewerError(null);
    // Swaps the model in behind the current frame, which fades out once the new model draws.
    const show = (model: LoadedModel) => {
      if (!placeholderUp.current) crossfade.cover();
      // The timeline is held until the new model draws (`settling`), by when its rig has written its own
      // progress; resetting it here would show zeros under the previous model's frame.
      setSeek((s) => ({ time: 0, revision: s.revision + 1 }));
      setLoaded({ key: loadKey, heroName, skinSources, model });
    };

    (async () => {
      try {
        // Physics opts into the animated rig. Missing clips or failed exports
        // fall back to the standard static menu pose.
        if (features.riggedPreviewEnabled) {
          try {
            let rig = await getRiggedHeroPose(heroName, skinSources, meshGroup);
            if (cancelled) return;
            if (!rig.hasModel) {
              setGenerating(true);
              rig = await exportRiggedHeroPose(heroName, skinSources, fallbackSkinMetaKey, meshGroup);
              if (cancelled) return;
              setGenerating(false);
            }
            if (rig.hasModel) {
              const cacheKey = JSON.stringify(['rigged', rig.key, rig.mtimeMs, features.clothPreviewEnabled, !!movementKind, clipOverride?.key ?? null]);
              let model = recentModels.current.get(cacheKey);
              if (model) recentModels.current.delete(cacheKey);
              else {
                const { gltf, clothModel } = await loadRiggedHeroPreview(rig, features.clothPreviewEnabled, !!movementKind);
                if (cancelled) {
                  disposeScene(gltf.scene);
                  return;
                }
                if (!pickIdleClip(gltf.animations ?? [], heroName)) {
                  disposeScene(gltf.scene);
                  throw new Error('Rigged preview GLB has no animated clip.');
                }
                installFastSkinnedBounds(gltf.scene);
                // Known before the first frame, so a loaded room takes this hero's scale with it.
                heroNormalization(gltf.scene, true);
                let clips = (gltf.animations ?? []).filter((c) => Number.isFinite(c.duration) && c.duration > 0.001);
                if (clipOverride) {
                  const override = await loadGltfPreview(clipOverride.url).catch((error: unknown) => {
                    disposeScene(gltf.scene);
                    throw error;
                  });
                  if (cancelled) {
                    disposeScene(gltf.scene);
                    return;
                  }
                  // Bound by bone name; tracks for bones this model lacks would only warn every frame.
                  for (const clip of override.animations) {
                    clip.tracks = clip.tracks.filter((track) => !!gltf.scene.getObjectByName(track.name.slice(0, track.name.lastIndexOf('.'))));
                  }
                  const played = override.animations.filter((c) => c.duration > 0.001);
                  const joined = concatAnimationClips(played, OVERRIDE_ALL_CLIPS);
                  joined.userData = { grimoireDefault: true };
                  clips = joined.duration > 0.001 ? [joined, ...played] : clips;
                }
                model = { cacheKey, scene: gltf.scene, clothModel, clips, rigged: true, bytes: heroModelBytes(gltf.scene, clips) };
              }
              const modelClips = model.clips;
              setClipName((name) => modelClips.some((candidate) => candidate.name === name) ? name : '');
              setAnimationUnavailable(false);
              show(model);
              return; // rigged path won.
            }
          } catch (error) {
            console.warn('[HeroPoseViewer] animated preview unavailable:', heroName, error);
            // Rigged export/load failed; fall through to the static pose path.
            setGenerating(false);
          }
          if (!cancelled) setAnimationUnavailable(true);
        }

        // --- Attempt 2: static --pose glb (the default). ---
        let info = await getHeroPoseInfo(heroName, skinSources);
        if (!info.hasModel) {
          if (cancelled) return;
          setGenerating(true);
          info = await exportHeroPose(heroName, skinSources, fallbackSkinMetaKey);
          if (cancelled) return;
          setGenerating(false);
        }
        if (!info.hasModel) {
          if (!cancelled) { setLoaded(null); setFailed(true); }
          return;
        }
        const cacheKey = JSON.stringify(['static', info.key, info.mtimeMs]);
        let model = recentModels.current.get(cacheKey);
        if (model) recentModels.current.delete(cacheKey);
        else {
          const gltf = await loadGltfPreview(meshUrlFor(info.key, info.mtimeMs), { imageBitmaps: true });
          if (cancelled) {
            disposeScene(gltf.scene);
            return;
          }
          heroNormalization(gltf.scene, false);
          model = { cacheKey, scene: gltf.scene, clips: [], clothModel: null, rigged: false, bytes: heroModelBytes(gltf.scene) };
        }
        show(model);
      } catch {
        if (!cancelled) {
          setGenerating(false);
          setLoaded(null);
          setFailed(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // `skinSources` is deliberately not a dependency: `sourceKey` already
    // encodes its contents, and the array reference changes on every parent
    // mods refresh, which would tear down and re-fetch the GLB for an
    // identical stack (visible viewer churn on unrelated toggles).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    heroName,
    sourceKey,
    fallbackSkinMetaKey,
    features.riggedPreviewEnabled,
    features.clothPreviewEnabled,
    !!movementKind,
    clipOverride?.key,
    meshGroup,
  ]);

  // Dispose in the commit that drops the scene from the Canvas. Disposing in the
  // loader cleanup left a frame where the still-mounted Canvas re-uploaded
  // textures whose ImageBitmaps were already closed.
  useEffect(() => {
    if (!loadedModel) return;
    const recent = recentModels.current;
    // A large new model can push older ones out; it stays itself, whatever its size.
    trimModels(recent, loadedModel.bytes.gpu, modelBudget.current);
    if (import.meta.env.VITE_GRIMOIRE_VIEWER_BENCH === '1') Object.assign(window, { __grimoireHeroModels: { current: loadedModel, recent } });
    return () => {
      if (released.current) disposeScene(loadedModel.scene);
      else retireModel(recent, loadedModel, modelBudget.current);
    };
  }, [loadedModel]);
  // Declared after the effect above, so on unmount the model on screen is kept first, then all go.
  useEffect(() => {
    const recent = recentModels.current;
    released.current = false;
    return () => {
      released.current = true;
      for (const model of recent.values()) disposeScene(model.scene);
      recent.clear();
    };
  }, []);

  useEffect(() => {
    if (!scene || !features.nprDebugEnabled) return;
    console.info('[HeroPoseViewer] NPR material summary', heroName, summarizeNprScene(scene));
  }, [scene, heroName, features.nprDebugEnabled]);

  // Ambient FX overlay: curated base graphs use the selected skin's texture stack.
  // getHeroEffectInfo cheaply returns hasEffect=false for everyone else. The
  // bundle is built on demand, then the descriptor JSON is fetched over the
  // grimoire-hero: scheme and handed to the renderer.
  useEffect(() => {
    if (!effectPreviewEnabled) { setEffect(null); return; }
    let cancelled = false;
    setEffect(null);
    setEffectUnavailable(false);
    (async () => {
      try {
        let info = await getHeroEffectInfo(heroName, skinSources);
        if (cancelled) return;
        if (!info.entry) { setEffectUnavailable(true); return; }
        if (!info.hasEffect) {
          info = await exportHeroEffect(heroName, skinSources);
          if (cancelled) return;
          if (!info.hasEffect) { setEffectUnavailable(true); return; }
        }
        const res = await fetch(effectDescriptorUrl(info.key));
        if (!res.ok) { if (!cancelled) setEffectUnavailable(true); return; }
        const descriptor = (await res.json()) as FxDescriptor;
        if (cancelled) return;
        setEffect({ descriptor, baseUrl: effectTextureBaseUrl(info.key) });
      } catch {
        if (!cancelled) setEffectUnavailable(true);
        // Effects are a non-essential overlay; a failure leaves the plain pose.
      }
    })();
    return () => {
      cancelled = true;
    };
    // sourceKey covers the stack; parent renders may allocate an equivalent array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heroName, sourceKey, effectPreviewEnabled]);

  // The faithful particle runtime: the hero's own effects found in game data, exported on demand with
  // the events of the clips this rig plays.
  useEffect(() => {
    // Clips arrive with the model. Exporting before that starts an empty-clip export, then cancels
    // its consumer and exports the same directory again when the rig arrives.
    if (!sourceParticlesEnabled || !particleModelReady) return;
    let cancelled = false;
    (async () => {
      try {
        if (!particleTarget) return;
        const info = await exportHeroParticles(particleTarget.heroName, particleTarget.skinSources, clipNamesKey ? clipNamesKey.split('|') : []);
        if (cancelled) return;
        const postBloomEnabled = info.postBloomEnabled ?? true;
        if (!info.hasBundle) {
          setLoadedSourceParticles({ key: sourceParticlesKey, mount: null, postBloomEnabled });
          return;
        }
        const res = await fetch(particleBundleUrl(info.key));
        if (!res.ok) throw new Error(`${res.status} ${res.url}`);
        const bundle = (await res.json()) as ParticleBundle;
        if (!cancelled) setLoadedSourceParticles({ key: sourceParticlesKey, mount: { bundle, textureBaseUrl: particleTextureBaseUrl(info.key) }, postBloomEnabled });
      } catch (error) {
        // Particles are a non-essential overlay; a failure leaves the plain pose.
        console.warn('[HeroPoseViewer] particle bundle unavailable:', error);
        if (!cancelled) setLoadedSourceParticles({ key: sourceParticlesKey, mount: null, postBloomEnabled: true });
      }
    })();
    return () => {
      cancelled = true;
    };
    // sourceKey covers the stack; parent renders may allocate an equivalent array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceParticlesKey, sourceParticlesEnabled, particleModelReady]);

  // The whole preview is not there to show yet: the placeholder covers the viewer.
  // The hideout's first build can take minutes, so the toolbar stays up through it: its scene picker
  // puts another backdrop a click away instead of a wait.
  const previewIncomplete = revealed === null || waitingForRoom && !roomWaitOver || stageHold && (stagePhase === 'long' || !heroDrawn);
  const placeholderShown = previewIncomplete || buildingHideout;

  const toolbar = (
    <HeroViewerToolbar
      hidden={!failed && (previewIncomplete || slowSwitch)}
      heroName={heroName}
      actionPreview={!!movementPreview}
      animated={features.riggedPreviewEnabled} clips={clips.map((c) => c.name)}
      clip={clips.some((c) => c.name === clipName) ? clipName : pickIdleClip(clips, shownHero)?.name ?? ''}
      paused={playback.paused} speed={playback.speed} spinPaused={spinPaused}
      progressRef={playbackProgressRef} frozen={settling} onSeek={(time) => {
        setPlayback((p) => ({ ...p, paused: true }));
        setSeek((s) => ({ time, revision: s.revision + 1 }));
      }}
      cloth={devFlags.cloth} bloom={devFlags.bloom} particles={devFlags.effects} sourceParticles={devFlags.sourceParticles} fullResolutionFog={devFlags.fullResolutionFog} scene={buildingHideout ? chosenScene : viewerScene}
      backdropControls={<ViewerBackdropControls hasImage={!!backdrop.texture} loading={backdrop.loading}
        preset={backdrop.preset} onPreset={(value) => {
          if (value !== 'none' && viewerScene === 'transparent') setViewerScene('studio');
          backdrop.choosePreset(value);
        }}
        onFile={(file) => {
          if (viewerScene === 'transparent') setViewerScene('studio');
          void backdrop.choose(file);
        }} onClear={backdrop.clear} />}
      status={viewerError ?? backdropError ?? (animationUnavailable ? t('locker.pose.animationUnavailable') : null)}
      onAnimated={(v) => {
        writePreviewFlag('grimoire.preview.animated', v);
        if (!v) {
          writePreviewFlag('grimoire.preview.cloth', false);
          writePreviewFlag('grimoire.preview.effects', false);
        }
        setDevFlags((f) => ({ ...f, animated: v, cloth: v ? f.cloth : false, effects: v ? f.effects : false }));
      }}
      onClip={(name) => {
        setClipName(name);
        setSeek((s) => ({ time: 0, revision: s.revision + 1 }));
        playbackProgressRef.current = { time: 0, duration: clips.find((c) => c.name === name)?.duration ?? 0 };
      }} onPaused={(paused) => setPlayback((p) => ({ ...p, paused }))}
      onSpeed={(speed) => setPlayback((p) => ({ ...p, speed }))}
      onSpinPaused={(paused) => { writePreviewFlag('grimoire.preview.autoRotate', !paused); interaction.current.paused = paused; setSpinPaused(paused); }}
      onCloth={(v) => setDevFlag('cloth', 'grimoire.preview.cloth', v)}
      onBloom={(v) => setDevFlag('bloom', 'grimoire.preview.bloom', v)}
      onParticles={(v) => setDevFlag('effects', 'grimoire.preview.effects', v)}
      onSourceParticles={(v) => setDevFlag('sourceParticles', 'grimoire.preview.sourceParticles', v)}
      onFullResolutionFog={(v) => setDevFlag('fullResolutionFog', 'grimoire.preview.fullResolutionFog', v)}
      wireframe={wireframe} onWireframe={setWireframe}
      onScene={chooseScene} onReset={() => { saveCameraView(null); setResetView((v) => v + 1); }}
      onScreenshot={() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        try {
          const link = document.createElement('a');
          link.download = `${heroName.replace(/[^a-z0-9_-]/gi, '_')}-preview.png`;
          link.href = canvas.toDataURL('image/png');
          link.click();
          setViewerError(null);
        } catch { setViewerError(t('locker.pose.screenshotFailed')); }
      }}
      onFullscreen={() => {
        const request = document.fullscreenElement ? document.exitFullscreen() : viewerRef.current?.requestFullscreen();
        request?.catch(() => setViewerError(t('locker.pose.fullscreenFailed')));
      }}
      gifAvailable={!!scene} gif={gif} onGif={() => { setViewerError(null); void gif.toggle(); }}
    />
  );

  return (
    <div ref={viewerRef}
      data-lighting-probe={ambientProbe.kind}
      data-viewer-scene={viewerScene}
      data-particle-availability={sourceParticlesEnabled
        ? loadedSourceParticles?.key === sourceParticlesKey ? sourceParticles ? 'ready' : 'unavailable' : 'pending'
        : partialEffect ? 'partial' : activeDescriptor ? 'ready' : effectUnavailable ? 'unavailable' : 'pending'}
      data-movement-effect={movementPreview?.kind}
      data-animation-availability={scene ? rigged ? 'ready' : 'unavailable' : 'pending'}
      data-cloth-availability={scene ? clothModel ? 'ready' : 'unavailable' : 'pending'}
      className={`always-dark absolute inset-0 ${viewerScene === 'transparent' ? '' : 'bg-bg-secondary'}`}>
      {canvasMounted && <Canvas
        // Fades in over the placeholder; later changes crossfade (useViewerCrossfade).
        className="animate-fade-in"
        events={viewerEvents}
        frameloop={active ? 'always' : 'never'}
        shadows={{ type: THREE.PCFShadowMap }}
        onCreated={(state) => {
          canvasRef.current = state.gl.domElement;
          crossfade.track(state.gl.domElement);
          modelBudget.current = modelCacheBudget(state.gl.getContext());
          // A lost context takes every uploaded resource with it: kept models would upload again.
          state.gl.domElement.addEventListener('webglcontextlost', () => {
            for (const model of recentModels.current.values()) disposeScene(model.scene);
            recentModels.current.clear();
          });
          if (import.meta.env.VITE_GRIMOIRE_VIEWER_BENCH === '1') Object.assign(window, { __grimoireViewer: state });
        }}
        camera={PREVIEW_CAMERA}
        dpr={compact ? 1 : [1, 2]}
        gl={{
          alpha: true,
          toneMapping: THREE.NoToneMapping,
          preserveDrawingBuffer: true,
        }}
      >
        <ViewerBackdrop texture={compact || viewerScene === 'transparent' || viewerScene === 'hideout' ? null : backdrop.texture} />
        {/* The IBL probe supplies ambient + reflections, so the bare ambientLight
            is gone and the directionals are softened to a warm key + cool fill
            that just shapes the form on top of the environment. Every preset
            except the hideout (which brings its own map lighting), Midtown
            included, reflects the studio room, and the NPR ambient probe
            samples that same room so diffuse and reflections agree. */}
        {viewerScene !== 'hideout' && <Environment intensity={VIEWER_ENVIRONMENT_INTENSITY[lighting] * lightScale} studio onProbe={setAmbientProbe} />}
        {viewerScene !== 'hideout' && <hemisphereLight args={[VIEWER_SKY_COLOR, VIEWER_GROUND_COLOR, VIEWER_HEMISPHERE_INTENSITY * lightScale]} />}
        {viewerScene !== 'hideout' && <><directionalLight castShadow position={[-3, 4, 3]} intensity={(viewerScene === 'midtown' ? 2.2 : 1.4) * lightScale}
          color={viewerScene === 'midtown' ? new THREE.Color(254 / 255, 153 / 255, 91 / 255) : new THREE.Color(1, 1, 1)}
          shadow-mapSize={[1024, 1024]} shadow-bias={-0.0005} />
        <directionalLight position={[3, 2, -3]} intensity={1.2 * lightScale} color={new THREE.Color(0.65, 0.78, 1)} /></>}
        {viewerScene !== 'transparent' && viewerScene !== 'hideout' && (
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -1.02, 0]} receiveShadow>
            <planeGeometry args={[20, 20]} />
            <shadowMaterial transparent opacity={0.25} />
          </mesh>
        )}
        {/* Hidden while its stage loads: the held frame, then the placeholder, stand in for it. */}
        {scene && <group visible={revealed === scene && !stageHold}>
        {onPartPick && <SkinPartPicking model={scene} posed={!!regionSelection}
          onPick={regionSelection ? (_material, hit) => { if (regionSelection.picker.by !== 'brush') regionSelection.onPick(hit); } : onPartPick} />}
        {regionSelection ? <SkinRegionOverlay scene={scene} material={regionSelection.material} seeds={regionSelection.seeds} picker={regionSelection.picker} applied={partEditsApplied} />
          : regionHighlight && <SkinRegionOverlay scene={scene} material={regionHighlight.material} seeds={regionHighlight.seeds} />}
        <MovementFxStage preview={stagedMovementPreview} scene={scene} paused={heldPlayback.paused} speed={playback.speed}
          controls={<Controls interaction={interaction} reset={resetView} label={t('locker.pose.cameraHint')} model={scene} fitKey={playingClip} focusMaterial={focusMaterial} hideout={viewerScene === 'hideout'}
            movement={stagedMovementPreview} readSavedView={compact ? undefined : readCameraView} onViewChange={compact ? undefined : saveCameraView}
            painting={regionSelection?.picker.by === 'brush'} />}>
        {rigged ? (
          <RiggedModel
            heroName={shownHero}
            reset={resetView}
            clipName={playingClip}
            playback={heldPlayback}
            seek={seek}
            progressRef={playbackProgressRef}
            scene={scene}
            clips={clips}
            interaction={interaction}
            clothModel={clothModel}
            clothEnabled={features.clothPreviewEnabled}
            effect={effectPreviewEnabled ? effect : null}
            sourceParticles={sourceParticles}
            movementPreview={stagedMovementPreview}
          />
        ) : (
          <PosedModel reset={resetView} scene={scene} interaction={interaction} />
        )}
        </MovementFxStage>
        </group>}
        {scene && <Source2DrawState scene={scene} debug={features.nprDebugEnabled} />}
        {movementEngine?.actors?.map((mount) => <Source2DrawState key={mount.id} scene={mount.scene} debug={features.nprDebugEnabled} />)}
        {features.source2ShaderHintsEnabled && movementEngine?.actors?.map((mount) => (
          <Source2MaterialHints key={mount.id} scene={mount.scene} enabled={features.source2ShaderHintsEnabled} debug={features.nprDebugEnabled} skipNpr={features.source2SkipNpr} />
        ))}
        {features.nprMaterialsEnabled && movementEngine?.actors?.map((mount) => (
          <NprMaterials key={mount.id} scene={mount.scene} enabled={features.nprMaterialsEnabled} tint={null} unified={features.unifiedEnabled}
            source2Active={features.source2ShaderHintsEnabled} celV2={features.celV2Enabled} citadel={features.citadelEnabled} exposure={previewExposure}
            ambientCube={ambientCube} mapProbe={viewerScene === 'hideout' && ambientProbe.kind === 'map' ? ambientProbe : null}
            ambientTarget={NPR_AMBIENT_TARGET[lighting]} partEdits={NO_PART_EDITS} authoredEmission={sourceParticlesEnabled || viewerScene === 'hideout'} />
        ))}
        {features.source2ShaderHintsEnabled && scene && (
          <Source2MaterialHints
            scene={scene}
            enabled={features.source2ShaderHintsEnabled}
            debug={features.nprDebugEnabled}
            skipNpr={features.source2SkipNpr}
          />
        )}
        {features.nprMaterialsEnabled && scene && (
          <NprMaterials
            scene={scene}
            enabled={features.nprMaterialsEnabled}
            tint={null /* wire to a recolor color once the Locker recolor surface exists */}
            unified={features.unifiedEnabled}
            source2Active={features.source2ShaderHintsEnabled}
            celV2={features.celV2Enabled}
            citadel={features.citadelEnabled}
            exposure={previewExposure}
            ambientCube={ambientCube}
            mapProbe={viewerScene === 'hideout' && ambientProbe.kind === 'map' ? ambientProbe : null}
            ambientTarget={NPR_AMBIENT_TARGET[lighting]}
            partEdits={partEdits}
            authoredEmission={sourceParticlesEnabled || viewerScene === 'hideout'}
          />
        )}
        {trippySprite && scene && <TrippyPaint scene={scene} sprite={trippySprite} />}
        {scene && <SkinPartPreview scene={scene} edits={partEdits} wireframe={wireframe} highlight={highlightedPart} onColors={onPartColors} onTextures={onPartTextures} />}
        {scene && <SkinPartPatterns scene={scene} edits={partEdits} onError={partPatternFailed} onPending={partTexturePending} onApplied={partEditApplied} />}
        {viewerScene === 'hideout' && <HideoutHeroLighting model={scene} probe={ambientProbe} revision={`${features.unifiedEnabled}:${features.nprMaterialsEnabled}:${features.source2ShaderHintsEnabled}`} />}
        {hideoutResident && !buildingHideout && <HideoutScene active={viewerScene === 'hideout'} postprocess snapshotHint={viewKey} scale={roomPlacement.scale} floor={roomPlacement.ground}
          onStatus={setHideoutStatus} onProbe={setAmbientProbe} onRoomArrive={roomArrive} onSnapshotShown={snapshotShown} onLoadStage={hideoutWarm ? undefined : roomLoadStage} />}
        {viewerScene === 'hideout' && hideoutInfo && <Source2MapPost info={hideoutInfo} bloom={features.bloomEnabled && (loadedSourceParticles?.key !== sourceParticlesKey || loadedSourceParticles.postBloomEnabled)} halfResolutionFog={!devFlags.fullResolutionFog} />}
        {viewerScene !== 'hideout' && (
          <BloomEffect
            deadlockExposure={previewExposure}
            intensity={features.bloomEnabled ? bloomParams.intensity : 0}
            radius={import.meta.env.DEV ? bloomParams.radius : BLOOM_RADIUS}
            threshold={import.meta.env.DEV ? bloomParams.threshold : BLOOM_THRESHOLD}
            pipeline={sourceParticlesEnabled || movementEngine ? PARTICLE_RUNTIME_POST_PIPELINE : 'preview'}
            sourceSettings={viewerScene === 'studio' || viewerScene === 'transparent' ? DEADLOCK_HERO_POST : DEADLOCK_BASE_POST}
            sourceBloomEnabled={loadedSourceParticles?.key === sourceParticlesKey ? loadedSourceParticles.postBloomEnabled : true}
          />
        )}
        {/* Last, so the material builders above have run on the model it compiles. */}
        {scene && <HeroPrecompile model={scene} onReady={heroReady} />}
        {movementEngine && !!actorLoads?.length && <StagedActorsPrecompile actors={actorLoads} onReady={setCompiledActors} />}
      </Canvas>}
      {/* The last frame before a change, fading out once the change has drawn (useViewerCrossfade). */}
      <canvas ref={attachCrossfade} hidden aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />
      {/* The placeholder, which fades out in place once the viewer has all of the preview to show. */}
      {!failed && <ViewerPlaceholder hero={heroName}
        up={placeholderShown || slowSwitch} atOnce={coveredAtOnce}
        progress={!hideoutWarm && (buildingHideout || waitingForRoom)
          ? hideoutWarmingProgress({ building: buildingHideout, built: hideoutBuilt, build: buildProgress, room: roomProgress }) : undefined} />}
      {failed ? <HeroPoseFailureState message={t('locker.pose.cannotPose')} />
        : canvasMounted && !current && <SlowChangeIndicator />}
      <p role="status" className="sr-only">
        {failed ? null : !current ? (generating ? t(skinSources.length > 1 ? 'locker.pose.posingWithMods' : 'locker.pose.posing', { hero: heroName, count: skinSources.length })
          : t('locker.pose.loadingHero', { hero: heroName }))
          : buildingHideout ? t('locker.pose.hideoutBuilding')
          : viewerScene === 'hideout' && hideoutStatus.kind === 'loading' ? t('locker.pose.hideoutLoading') : null}
      </p>
      {!compact && toolbar}
      {hideoutFailed && (
        <p role="alert" className="absolute left-3 top-3 max-w-64 rounded-sm border border-border bg-bg-secondary/95 px-3 py-2 text-xs text-text-secondary">
          {t('locker.pose.hideoutFailed')}
        </p>
      )}
      {import.meta.env.DEV && new URLSearchParams(window.location.search).has('viewer-debug') && (
        <DevViewerControls
          devFlags={devFlags}
          setDevFlag={setDevFlag}
          bloomParams={bloomParams}
          setBloomParams={setBloomParams}
        />
      )}
      {scene && import.meta.env.DEV && devFlags.matDebug && <MaterialDebugPanel scene={scene} />}
    </div>
  );
}

function DevViewerControls({
  devFlags,
  setDevFlag,
  bloomParams,
  setBloomParams,
}: {
  devFlags: DevPreviewFlags;
  setDevFlag: (key: keyof DevPreviewFlags, storageKey: string, value: boolean) => void;
  bloomParams: BloomParams;
  setBloomParams: Dispatch<SetStateAction<BloomParams>>;
}) {
  useControls(
    'Preview',
    () => ({
      Unified: {
        value: devFlags.unified,
        onChange: (value: boolean) =>
          setDevFlag('unified', 'grimoire.preview.unifiedMaterial', value),
      },
      'Cel v2': {
        value: devFlags.celV2,
        onChange: (value: boolean) => setDevFlag('celV2', 'grimoire.preview.celV2', value),
      },
      'Game lighting': {
        value: devFlags.citadel !== false,
        onChange: (value: boolean) => setDevFlag('citadel', 'grimoire.preview.citadel', value),
      },
      FX: {
        value: devFlags.effects,
        onChange: (value: boolean) => setDevFlag('effects', 'grimoire.preview.effects', value),
      },
      Bloom: folder(
        {
          On: {
            value: devFlags.bloom,
            onChange: (value: boolean) => setDevFlag('bloom', 'grimoire.preview.bloom', value),
          },
          Int: {
            value: bloomParams.intensity,
            min: 0,
            max: 5,
            step: 0.05,
            onChange: (value: number) =>
              setBloomParams((current) => ({ ...current, intensity: value })),
          },
          Radius: {
            value: bloomParams.radius,
            min: 0,
            max: 2,
            step: 0.01,
            onChange: (value: number) =>
              setBloomParams((current) => ({ ...current, radius: value })),
          },
          Gate: {
            value: bloomParams.threshold,
            min: 0,
            max: 2,
            step: 0.01,
            onChange: (value: number) =>
              setBloomParams((current) => ({ ...current, threshold: value })),
          },
        },
        { collapsed: true }
      ),
      Debug: folder(
        {
          Log: {
            value: devFlags.nprDebug,
            onChange: (value: boolean) =>
              setDevFlag('nprDebug', 'grimoire.preview.nprDebug', value),
          },
          Mats: {
            value: devFlags.matDebug,
            onChange: (value: boolean) =>
              setDevFlag('matDebug', 'grimoire.preview.matDebug', value),
          },
        },
        { collapsed: true }
      ),
    }),
    [bloomParams, devFlags, setBloomParams, setDevFlag]
  );

  return (
    <Leva
      collapsed={false}
      hideCopyButton
      theme={COMPACT_LEVA_THEME}
      titleBar={{ title: 'Preview', drag: true, filter: false }}
    />
  );
}

function MaterialDebugPanel({ scene }: { scene: THREE.Object3D | null }) {
  const rows = useMemo(() => {
    if (!scene) return [];
    const byName = new Map<string, { name: string; morphic: MorphicExtras }>();
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || !mesh.material) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        const morphic = getMorphic(m);
        if (!morphic) continue;
        const name = m.name || morphic.shader || '(unnamed)';
        if (!byName.has(name)) byName.set(name, { name, morphic });
      }
    });
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [scene]);

  if (rows.length === 0) return null;

  const fmtExpr = (e: MorphicDynamicExpr) =>
    e.decompiled ? e.source : `[decompile failed: ${e.error ?? 'unknown'} #${e.hash.slice(0, 8)}]`;

  return (
    <div className="always-dark absolute bottom-3 right-3 z-10 max-h-[60%] w-[28rem] max-w-[55vw] overflow-auto rounded bg-black/80 p-2 font-mono text-[10px] leading-tight text-white">
      <div className="mb-1 font-semibold">morphic extras - {rows.length} material(s)</div>
      {rows.map(({ name, morphic }) => {
        const dyn = Object.entries(morphic.dynamic_params ?? {});
        const dynTex = Object.entries(morphic.dynamic_texture_params ?? {});
        const slots = Object.keys(morphic.texture_slots ?? {});
        const resolved = Object.keys(morphic.resolvedTextures ?? {});
        return (
          <div key={name} className="mb-1.5 border-t border-hl/20 pt-1">
            <div className="text-state-warning">{name}</div>
            <div>
              schema v{morphic.schema_version ?? 1} - {morphic.shader} -{' '}
              {morphic.blend_mode ?? 'opaque'}
              {flag(morphic, 'F_USE_NPR_LIGHTING') ? ' - NPR' : ''}
            </div>
            <div>
              slots: {slots.length} ({resolved.length} resolved)
              {slots.length ? `: ${slots.join(', ')}` : ''}
            </div>
            {dyn.length > 0 && (
              <div className="text-state-info">
                dynamic_params ({dyn.length}):
                {dyn.map(([k, e]) => (
                  <div key={k} className="pl-2">
                    {k} = {fmtExpr(e)}
                  </div>
                ))}
              </div>
            )}
            {dynTex.length > 0 && (
              <div className="text-state-info">
                dynamic_texture_params ({dynTex.length}):
                {dynTex.map(([k, e]) => (
                  <div key={k} className="pl-2">
                    {k} = {fmtExpr(e)}
                  </div>
                ))}
              </div>
            )}
            {(morphic.render_attributes_used?.length ?? 0) > 0 && (
              <div className="text-white/60">attrs: {morphic.render_attributes_used!.join(', ')}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
