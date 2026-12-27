import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { HideoutSceneInfo } from '../../types/skinEditor';
import type { ParticleBundle } from '../../lib/particles/host/bundle';
import { bundleDefinitionSource, bundleModelSource } from '../../lib/particles/host/bundleSource';
import { placeMapParticle } from '../../lib/particles/host/mapParticleHost';
import { ParticleSystemSimulation, type ParticleDefinitionSource } from '../../lib/particles/simulation';
import { getObjectArray, getString, isCollection, type KVValue } from '../../lib/particles/kv';
import { ParticleField } from '../../lib/particles/enums';
import { ControlPointDefaults } from '../../lib/particles/controlPointDefaults';
import { Vector3 } from '../../lib/particles/numerics';
import { SOURCE_TO_GLTF } from '../../lib/hideoutTransform';
import { BundleTextureSource } from './sourceParticles/bundleTextures';
import { createParticleDrawLayer, type ParticleDrawLayer } from './sourceParticles/particleDrawLayer';
import { SceneDepthPass } from './sourceParticles/sceneDepth';
import { SceneColorPass } from './sourceParticles/sceneColor';
import type { Source2ParticleLights } from '../../lib/source2DynamicLights';
import { precompileHidden } from '../../lib/viewerPrecompile';

function literalVector(input: KVValue) {
  if (!isCollection(input) || input.m_nType !== 'PVEC_TYPE_LITERAL') return;
  const v = input.m_vLiteralValue;
  if (Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x))) return v as number[];
}

/** The map's exterior snow uses a single CP0-relative, axis-aligned box.
 * Handle precisely that subset here, including child systems. Leave other
 * configurations to the particle runtime and its unsupported-class report. */
function mapBoxConstraints(definitions: ParticleDefinitionSource) {
  const boxes = new Map<string, { min: number[]; max: number[] }>();
  const source: ParticleDefinitionSource = {
    ...definitions,
    loadSystem(path) {
      const loaded = definitions.loadSystem(path);
      if (!loaded) return null;
      const constraints = getObjectArray(loaded.data, 'm_Constraints');
      const box = constraints[0];
      if (constraints.length !== 1 || box._class !== 'C_OP_BoxConstraint'
        || Object.keys(box).some(k => !['_class', 'm_vecMin', 'm_vecMax'].includes(k))) return loaded;
      const min = literalVector(box.m_vecMin), max = literalVector(box.m_vecMax);
      if (!min || !max) return loaded;
      boxes.set(loaded.name, { min, max });
      return { ...loaded, data: { ...loaded.data, m_Constraints: [] } };
    },
  };
  function install(simulation: ParticleSystemSimulation): boolean {
    let constrained = false;
    for (const child of simulation.children) if (install(child)) constrained = true;
    const box = boxes.get(simulation.name);
    if (!box) return constrained;
    // BasicMovement calls constraints after its integration step. As in VRF's
    // BoxConstraint, clamp only current positions so the correction affects speed.
    simulation.runConstraints = particles => {
      const { x, y, z } = simulation.getControlPoint(0).position;
      const positions = particles.currentSpan.vectors(ParticleField.Position);
      const [x0, y0, z0] = box.min, [x1, y1, z1] = box.max;
      for (let i = 0; i < positions.length; i += 3) {
        positions[i] = Math.min(Math.max(positions[i], x + x0), x + x1);
        positions[i + 1] = Math.min(Math.max(positions[i + 1], y + y0), y + y1);
        positions[i + 2] = Math.min(Math.max(positions[i + 2], z + z0), z + z1);
      }
    };
    return true;
  }
  return { source, install };
}

interface MapSystem {
  entity: HideoutSceneInfo['particles']['entities'][number];
  simulation: ParticleSystemSimulation;
  layer: ParticleDrawLayer;
  lastTime: number;
  phase: number;
  constrained: boolean;
  moving: boolean;
}

function advanceSystem(system: MapSystem, time: number, position: Vector3, camera: THREE.Vector3, matrix: THREE.Matrix4, frustum: THREE.Frustum, bounds: THREE.Box3) {
  const { simulation, layer } = system;
  const box = simulation.worldBoundingBox;
  // A light outside the view can still illuminate visible room geometry.
  if (box && !layer.emitsLight && !system.moving) {
    bounds.min.set(box.min.x, box.min.y, box.min.z);
    bounds.max.set(box.max.x, box.max.y, box.max.z);
    const distant = system.constrained && bounds.distanceToPoint(camera) > 200;
    bounds.applyMatrix4(matrix);
    const visible = frustum.intersectsBox(bounds);
    const entering = visible && !layer.object3d.visible;
    layer.object3d.visible = visible;
    // Keep hidden systems warm at 10 Hz. Distant outdoor volumes are seen
    // through the panes and can tick at 30 Hz. Stagger their deadlines and
    // always catch up immediately when a cut brings a system back into view.
    const hz = !visible ? 10 : distant ? 30 : 0;
    if (hz && !entering && Math.floor(time * hz + system.phase) === Math.floor(system.lastTime * hz + system.phase)) return;
  }
  simulation.setCameraPosition(position);
  simulation.update(time - system.lastTime, time);
  system.lastTime = time;
}

/** Map-authored particles run in the same Source frame as the room, outside the hero rig. Their
 *  lights shine through the map's light model (`lights`), not as three.js lights. */
export function HideoutParticleLayer({ info, parent, movers, lights, active = true, postprocess }: { info: HideoutSceneInfo; parent: THREE.Group; lights: Source2ParticleLights;
  movers?: ReadonlyMap<string, THREE.Group>;
  /** False pauses the simulation while the room is hidden. */
  active?: boolean; postprocess: boolean }) {
  const { gl, scene, camera: viewCamera } = useThree();
  const current = useRef<{
    group: THREE.Group; textures: BundleTextureSource;
    systems: MapSystem[];
    depth: SceneDepthPass | null; color: SceneColorPass | null; time: number;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const group = new THREE.Group();
    group.name = 'hideout particles';
    group.applyMatrix4(SOURCE_TO_GLTF);
    parent.add(group);
    const base = `grimoire-hero://s/${info.key}/particles/`;
    void fetch(`${base}bundle.json`).then(response => {
      if (!response.ok) throw new Error('Missing map particle bundle.');
      return response.json() as Promise<ParticleBundle>;
    }).then(bundle => {
      if (cancelled) return;
      const textures = new BundleTextureSource(bundle, `${base}tex/`);
      const state: NonNullable<typeof current.current> = { group, textures, systems: [], depth: null, color: null, time: 0 };
      current.current = state;
      const { source, install } = mapBoxConstraints(bundleDefinitionSource(bundle));
      const models = bundleModelSource(bundle);
      const sun = info.lights.find(light => light.distribution.kind === 'sun');
      const color = sun ? new THREE.Color().setRGB(sun.color[0] / 255, sun.color[1] / 255, sun.color[2] / 255)
        .convertSRGBToLinear().multiplyScalar(sun.distribution.brightness) : new THREE.Color(0, 0, 0);
      const sunColor: [number, number, number] = [color.r, color.g, color.b];
      const failures: { system: string; reason: unknown }[] = [];
      for (const entity of info.particles.entities) {
        if (!entity.startActive) continue;
        // Match the room geometry's 65 metre neighborhood, including effects in adjacent rooms.
        if (Math.hypot(...entity.matrix.slice(12, 15).map((value, index) => (value - info.anchor[index]) * 0.0254)) > 65) continue;
        if (entity.issues.length) { failures.push({ system: entity.system, reason: entity.issues }); continue; }
        try {
          const loaded = source.loadSystem(entity.system);
          if (!loaded) throw new Error('Particle system is absent from the bundle.');
          const mover = movers?.get(entity.id);
          // A looping mover never plays its shutdown sequence. The unsupported
          // endcap-only decay must not suppress the running headlight.
          if (mover) {
            // Grimoire extracts bloom from a single HDR scene. Feed it the
            // authored bloom-only model too, weighted by this map's additive
            // bloom gain. RenderModels applies the alpha scale twice.
            const bloom = info.post?.bloom?.addBloomStrength ?? 0;
            loaded.data = {
              ...loaded.data,
              m_Operators: getObjectArray(loaded.data, 'm_Operators').filter(operator => getString(operator, '_class') !== 'C_OP_EndCapDecay'),
              m_Renderers: getObjectArray(loaded.data, 'm_Renderers').map(renderer => {
                if (!bloom || !renderer.m_bOnlyRenderInEffectsBloomPass || renderer._class !== 'C_OP_RenderModels') return renderer;
                return { ...renderer, m_bOnlyRenderInEffectsBloomPass: false, m_flAlphaScale: {
                  m_nType: 'PF_TYPE_LITERAL', m_flLiteralValue: Math.sqrt(bloom),
                } };
              }),
            };
          }
          const simulation = new ParticleSystemSimulation(loaded, source);
          const constrained = install(simulation);
          const layer = createParticleDrawLayer(simulation, textures, models, false, { sunColor });
          for (const light of layer.lights) light.useHostLighting();
          const unsupported = simulation.diagnostics.entries.filter(entry => entry.kind.startsWith('unsupported-'));
          if (unsupported.length) {
            failures.push({ system: entity.system, reason: unsupported });
            layer.dispose();
            continue;
          }
          const defaults = new ControlPointDefaults();
          simulation.addControlPointDefaults(defaults);
          layer.addControlPointDefaults?.(defaults);
          for (const [index, value] of defaults.values) simulation.getControlPoint(index).position = value;
          placeMapParticle(simulation, entity);
          simulation.start();
          if (mover) group.add(mover);
          (mover ?? group).add(layer.object3d);
          state.systems.push({ entity, simulation, layer, constrained, moving: !!mover, lastTime: 0, phase: state.systems.length * 0.61803398875 % 1 });
        } catch (reason) { failures.push({ system: entity.system, reason: String(reason) }); }
      }
      group.userData.failures = failures;
      group.userData.bundleDiagnostics = bundle.diagnostics;
      // Shown once their shaders have linked; the simulations wait with it.
      return precompileHidden(gl, scene, viewCamera, [group], postprocess).ready;
    }).then(() => { if (!cancelled) group.userData.ready = true; },
      error => { if (!cancelled) { group.userData.failures = [String(error)]; group.userData.ready = true; } });
    return () => {
      cancelled = true;
      lights.update([]);
      parent.remove(group);
      const state = current.current;
      if (state) {
        for (const { simulation, layer } of state.systems) { simulation.stop(); layer.object3d.removeFromParent(); layer.dispose(); }
        state.textures.dispose(); state.depth?.dispose(); state.color?.dispose();
      }
      current.current = null;
    };
  }, [info, parent, movers, lights, gl, scene, viewCamera, postprocess]);
  const inverse = useRef(new THREE.Matrix4()), camera = useRef(new THREE.Vector3()), viewport = useRef(new THREE.Vector2());
  const frustum = useRef(new THREE.Frustum()), projection = useRef(new THREE.Matrix4()), bounds = useRef(new THREE.Box3());
  useFrame((three, delta) => {
    const state = current.current;
    if (!state || !state.group.visible || !active) {
      lights.update([]);
      return;
    }
    const started = performance.now();
    state.group.updateWorldMatrix(true, false);
    inverse.current.copy(state.group.matrixWorld).invert();
    three.camera.getWorldPosition(camera.current).applyMatrix4(inverse.current);
    const position = new Vector3(camera.current.x, camera.current.y, camera.current.z);
    const step = Math.min(Math.max(delta, 0), 0.1);
    state.time += step;
    frustum.current.setFromProjectionMatrix(projection.current.multiplyMatrices(three.camera.projectionMatrix, three.camera.matrixWorldInverse));
    for (const system of state.systems) advanceSystem(system, state.time, position, camera.current, state.group.matrixWorld, frustum.current, bounds.current);
    three.gl.getDrawingBufferSize(viewport.current);
    const size: [number, number] = [viewport.current.x, viewport.current.y];
    // Optional feathering uses normal depth testing. Required feathering gets a scene depth pass.
    const depth = state.systems.some(item => item.layer.object3d.visible && item.layer.requiresSceneDepth)
      ? (state.depth ??= new SceneDepthPass()).render(three.gl, three.scene, three.camera, size, state.group) : null;
    const color = state.systems.some(item => item.layer.object3d.visible && item.layer.wantsSceneColor)
      ? (state.color ??= new SceneColorPass()).render(three.gl, three.scene, three.camera, size, state.group) : null;
    for (const { layer } of state.systems) {
      if (!layer.object3d.visible) continue;
      layer.setScene(depth, color); layer.update(three.camera, size, state.time);
    }
    const lightStates = state.systems.flatMap(({ layer }) => layer.lights.flatMap(light => light.lightStates));
    lights.update(lightStates);
    const sourceFromViewer: unknown = three.scene.userData.source2SourceFromViewer;
    if (sourceFromViewer instanceof THREE.Matrix4) lights.renderShadows(three.gl, three.scene, sourceFromViewer);
    if (import.meta.env.DEV || import.meta.env.VITE_GRIMOIRE_VIEWER_BENCH === '1') {
      state.group.userData.cpuMs = performance.now() - started;
      state.group.userData.systems = state.systems.map(({ entity, simulation }) => ({ id: entity.id, system: entity.system,
        particles: simulation.currentParticles.length, diagnostics: simulation.diagnostics.entries }));
      state.group.userData.lights = lightStates.map(light => ({ position: light.position.toArray(), range: light.range, cookie: light.cookie,
        brightness: light.linearBrightness * light.brightnessScale, shadows: light.castShadows }));
    }
  });
  return null;
}
