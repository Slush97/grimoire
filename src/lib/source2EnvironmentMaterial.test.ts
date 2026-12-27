import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { applySource2EnvironmentMaterial, hideoutGround, source2LayerColorCorrection, source2OverlayFactor } from './source2EnvironmentMaterial';
import { applySource2ColorCorrection } from './source2ColorCorrection';
import type { MorphicExtras } from './source2NprMaterial';
import { createHideoutTrain, HIDEOUT_SPOT_IDS, HIDEOUT_SPOTS, DEFAULT_HIDEOUT_SPOT } from './hideoutSpots';
import { HIDEOUT_ROOM_LAYER, hideoutSurface, settleHideoutHelpers } from './hideoutClearance';
import { SOURCE_TO_GLTF } from './hideoutTransform';
import type { HideoutTrain } from './source2MapData';

function fixture() {
  const material = new THREE.MeshStandardMaterial();
  material.userData.morphic = {
    shader: 'environment_blend.vfx', ints: {},
    floats: { g_fLayerNormalStrength1: 0.694 },
    vectors: { g_vLayerRoughnessContrastBrightness1: [0.899, -0.101, 0, 0],
      g_vAlbedoContrastSaturationBrightness1: [2, 0.79, 0.57, 0] },
    texture_reflectivity: { g_tColor: [0.2791, 0.1695, 0.1102, 1] },
  } satisfies MorphicExtras;
  return material;
}

function compile(material: THREE.Material) {
  const shader = { vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.standard.uniforms) };
  Reflect.apply(material.onBeforeCompile, material, [shader, THREE.WebGLRenderer.prototype]);
  return shader;
}

describe('authored environment layer controls', () => {
  it('applies the authored roughness and normal strength to the exported Cartesian normals', () => {
    const material = fixture();
    applySource2EnvironmentMaterial(material);
    const shader = compile(material);
    expect(material.normalScale.toArray()).toEqual([0.694, 0.694]);
    expect(shader.uniforms.source2LayerRoughness.value.toArray()).toEqual([0.899, -0.101]);
    expect(shader.fragmentShader).toContain('#include <normal_fragment_maps>');
    expect(shader.fragmentShader).not.toContain('#include <map_fragment>');
    expect(shader.fragmentShader).toContain('source2LayerColorMatrix * sampledDiffuseColor.rgb + source2LayerColorOffset');
    material.dispose();
  });

  it('corrects the layer albedo around its texture reflectivity before the tint', () => {
    const material = fixture();
    applySource2EnvironmentMaterial(material);
    const { source2LayerColorMatrix: matrix, source2LayerColorOffset: offset } = compile(material).uniforms;
    const texel = new THREE.Vector3(0.35, 0.2, 0.12);
    const expected = applySource2ColorCorrection(texel, new THREE.Vector3(2, 0.79, 0.57), new THREE.Vector3(0.2791, 0.1695, 0.1102));
    const actual = texel.clone().applyMatrix3(matrix.value).add(offset.value);
    actual.toArray().forEach((value, i) => expect(value).toBeCloseTo(expected.getComponent(i), 6));
    material.dispose();
  });

  it('leaves the albedo unchanged without a correction or its compiled pivot', () => {
    for (const [csb, pivot] of [[undefined, [0.2, 0.2, 0.2, 1]], [[2, 0.5, 1.5, 0], undefined]] as const) {
      const { matrix, offset } = source2LayerColorCorrection(csb ? [...csb] : undefined, pivot ? [...pivot] : undefined);
      expect(matrix.equals(new THREE.Matrix3())).toBe(true);
      expect(offset.length()).toBeCloseTo(0, 9);
    }
  });

  it('preserves unsupported shader families and preceding shader patches', () => {
    const unsupported = fixture();
    unsupported.userData.morphic.shader = 'environment_parallax_layered.vfx';
    const before = unsupported.onBeforeCompile;
    applySource2EnvironmentMaterial(unsupported);
    expect(unsupported.onBeforeCompile).toBe(before);
    const material = fixture();
    material.onBeforeCompile = shader => { shader.fragmentShader += '\n// preceding patch'; };
    material.customProgramCacheKey = () => 'preceding';
    applySource2EnvironmentMaterial(material);
    expect(compile(material).fragmentShader).toContain('// preceding patch');
    expect(material.customProgramCacheKey()).toBe('preceding:source2-environment-layer-v3');
    unsupported.dispose(); material.dispose();
  });
});

describe('environment world overlay', () => {
  function overlayFixture(flag: number) {
    const material = fixture();
    const data = material.userData.morphic as MorphicExtras;
    data.ints = { F_WORLD_OVERLAY: flag, g_nWorldOverlayTintMask1: 0 };
    data.floats = { ...data.floats, g_flWorldOverlayTiling: 700, g_flWorldOverlayDarknessContrast: 0.2, g_flWorldOverlayBrightnessContrast: 1.182 };
    data.resolvedTextures = { g_tColorWorldOverlay: new THREE.Texture() };
    return material;
  }

  it('follows VRF GetOverlayFactor: a signed multiplier around mid grey with separate contrasts', () => {
    expect(source2OverlayFactor(0.5, 1, 1)).toBe(1);
    expect(source2OverlayFactor(1, 1, 1)).toBe(2);
    expect(source2OverlayFactor(0, 1, 1)).toBe(0);
    // The hideout floor: brightening contrast 1.182, darkening 0.2.
    expect(source2OverlayFactor(0.75, 0.2, 1.182)).toBeCloseTo((1 - 0.5 ** 1.182) * 1.182 + 1, 9);
    expect(source2OverlayFactor(0.25, 0.2, 1.182)).toBeCloseTo((0.5 ** 0.2 - 1) * 0.2 + 1, 9);
  });

  it('projects the overlay in Source space for single-overlay materials only', () => {
    const sourceFromViewer = new THREE.Matrix4().makeScale(39.37, 39.37, 39.37);
    const material = overlayFixture(1);
    applySource2EnvironmentMaterial(material, sourceFromViewer);
    const shader = compile(material);
    expect(shader.uniforms.source2WorldOverlayFromViewer.value).toBe(sourceFromViewer);
    expect(shader.uniforms.source2WorldOverlayParams.value.toArray()).toEqual([700, 0.2, 1.182, 1]);
    expect(shader.uniforms.source2WorldOverlayMask.value).toBe(0);
    expect(shader.vertexShader).toContain('vSource2OverlayPosition = (source2WorldOverlayFromViewer * modelMatrix');
    expect(shader.fragmentShader).toContain('source2WorldOverlaySample()');
    expect(material.customProgramCacheKey()).toContain(':overlay');
    // Two overlays (F_WORLD_OVERLAY 2) and a missing placement stay unported.
    for (const [flag, placement] of [[2, sourceFromViewer], [1, undefined]] as const) {
      const other = overlayFixture(flag);
      applySource2EnvironmentMaterial(other, placement);
      expect(compile(other).fragmentShader).not.toContain('source2WorldOverlaySample');
      other.dispose();
    }
    material.dispose();
  });
});

describe('winter world materials', () => {
  it('retains decal coverage, depth testing and tint without writing coplanar depth', () => {
    const material = new THREE.MeshStandardMaterial({ transparent: true });
    material.userData.morphic = { shader: 'citadel_overlay.vfx', vectors: { g_vColorTint: [0.5, 0.6, 0.8, 0],
      g_vColorTranslucencyInputRange: [0.1, 0.8], g_vColorTranslucencyOutputRange: [0, 0.75] } };
    applySource2EnvironmentMaterial(material);
    expect(material).toMatchObject({ transparent: true, polygonOffset: true, depthWrite: false, depthTest: true, opacity: 1 });
    expect(material.polygonOffsetUnits).toBeLessThan(0);
    expect(material.color.r).toBeCloseTo(0.214, 3);
    expect(compile(material).uniforms.source2DecalRange.value.toArray()).toEqual([0.1, 0.8, 0, 0.75]);
  });

  it('uses the authored glass mask without a scene transmission pass', () => {
    const material = new THREE.MeshPhysicalMaterial({ transmission: 1 });
    const mask = new THREE.Texture();
    material.userData.morphic = { shader: 'pbr.vfx', ints: { F_GLASS: 1 }, resolvedTextures: { g_tGlass: mask } };
    applySource2EnvironmentMaterial(material);
    expect(material).toMatchObject({ transparent: true, transmission: 0, depthWrite: false });
    const shader = compile(material);
    expect(shader.uniforms.source2GlassMask.value).toBe(mask);
    expect(shader.fragmentShader).toContain('totalSpecular, throughGlass');
  });

  it('blends the two snow layers with the painted vertex channel and VTEX reveal mask', () => {
    const material = new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
    const mask = new THREE.Texture();
    material.userData.morphic = { shader: 'environment_blend.vfx', ints: { F_SNOW_TRAILS: 1, F_UV_OVERLAY: 1 },
      texture_slots: { g_tColor1: 'color', g_tColor2: 'color', g_tNormalRoughness1: 'normal', g_tNormalRoughness2: 'normal' },
      floats: { g_flOverlayStrength1: 0.87, g_flOverlayStrength2: 0.096 },
      resolvedTextures: { g_tColorOverlay: new THREE.Texture(), g_tNormalRoughnessOverlay: new THREE.Texture(), g_tRevealMask2: mask } };
    applySource2EnvironmentMaterial(material);
    const shader = compile(material);
    expect(shader.uniforms.snowMask.value).toBe(mask);
    expect(shader.uniforms.snowStrength.value.toArray().slice(0, 2)).toEqual([0.87, 0.096]);
    expect(shader.vertexShader).toContain('texcoord_4.x');
    expect(shader.fragmentShader).toContain('texture2D(snowNormal, snowCoord)');
  });
});

describe('hideoutSpots', () => {
  it('lifts a buried helper to snow while leaving perched and off-drift helpers alone', () => {
    const snow = new THREE.Mesh(new THREE.PlaneGeometry(2, 2, 64, 64));
    snow.rotation.x = -Math.PI / 2;
    snow.updateMatrixWorld(true);
    const buried = new THREE.Group(), perched = new THREE.Group(), away = new THREE.Group();
    buried.position.set(0, -0.07, 0);
    perched.position.set(0, 0.24, 0);
    away.position.set(2, -0.07, 0);
    settleHideoutHelpers([buried, perched, away], [snow]);
    expect(buried.position.y).toBeCloseTo(0);
    expect(perched.position.y).toBe(0.24);
    expect(away.position.y).toBe(-0.07);
  });

  it('keeps the boot contact on the sloping surface and excludes coplanar decals from the floor height', () => {
    const room = new THREE.Group();
    const spot = { anchor: [0, 0, 0] as THREE.Vector3Tuple, heading: 0 };
    // Exercise the same indexed broad phase as the large world draws.
    const slope = new THREE.Mesh(new THREE.PlaneGeometry(4, 4, 64, 64));
    const original = slope.geometry.index;
    slope.rotation.x = -Math.PI / 2 + Math.atan(0.1);
    slope.layers.enable(30);
    const decal = new THREE.Mesh(slope.geometry);
    decal.rotation.copy(slope.rotation);
    decal.position.y = 0.01;
    decal.layers.enable(HIDEOUT_ROOM_LAYER);
    room.add(slope, decal);
    room.updateMatrixWorld(true);
    const receivers = new Set<THREE.Material>();
    expect(hideoutSurface(room, spot, 30, receivers)?.anchor[2]).toBeCloseTo(0.75);
    expect(receivers).toEqual(new Set([slope.material, decal.material]));
    expect(hideoutSurface(room, { ...spot, heading: 90 }, 30)?.anchor[2]).toBeCloseTo(1.55);
    expect(slope.geometry.index).toBe(original);
    expect(original?.count).toBe(64 * 64 * 6);
  });

  it('moves contact shadows with the rig, fades lifted feet and keeps the polished circle seasonal', () => {
    const map = new THREE.Matrix4().makeTranslation(0, 0, -350);
    const ground = hideoutGround(map), hero = new THREE.Group();
    const heel = new THREE.Bone(), ball = new THREE.Bone();
    heel.name = 'ankle_L';
    ball.name = 'ball_L';
    heel.position.set(0, 0, 8);
    ball.position.set(0, 8, 2);
    hero.add(heel, ball);
    const stop = ground.track(hero);
    const ice = new THREE.MeshStandardMaterial(), wood = new THREE.MeshStandardMaterial();
    ground.apply(ice, true);
    ground.apply(wood, false);
    const shader = compile(ice);
    expect(shader.fragmentShader).toContain('float polish');
    expect(compile(wood).fragmentShader).not.toContain('float polish');
    expect(shader.uniforms.groundFromViewer.value).toBe(map);
    ground.update(-350);
    expect(shader.uniforms.groundFootCount.value).toBe(1);
    expect(shader.uniforms.groundHeel.value[2]).toBe(-350);
    hero.position.z = 16;
    ground.update(-350);
    expect(shader.uniforms.groundFootCount.value).toBe(0);
    hero.position.z = 0;
    stop();
    ground.update(-350);
    expect(shader.uniforms.groundFootCount.value).toBe(0);
  });

  it('snaps from above a buried spawn to the highest real support, ignoring non-room objects', () => {
    expect(HIDEOUT_SPOT_IDS).toEqual(['ice-rink', 'fireplace', 'news-desk', 'main-floor']);
    expect(DEFAULT_HIDEOUT_SPOT).toBe('ice-rink');
    for (const spot of Object.values(HIDEOUT_SPOTS)) {
      const room = new THREE.Group();
      expect(hideoutSurface(room, spot, HIDEOUT_ROOM_LAYER)).toBeNull();
      for (const offset of [-9, 12, 22]) {
        const plane = new THREE.Mesh(new THREE.PlaneGeometry(4, 4));
        plane.rotation.x = -Math.PI / 2;
        plane.position.fromArray(spot.anchor).applyMatrix4(SOURCE_TO_GLTF);
        plane.position.y += offset * 0.0254;
        if (offset !== 22) plane.layers.enable(HIDEOUT_ROOM_LAYER);
        room.add(plane);
      }
      room.updateMatrixWorld(true);
      const floor = hideoutSurface(room, spot, HIDEOUT_ROOM_LAYER);
      expect(floor?.anchor[2]).toBeCloseTo(spot.anchor[2] + 12.05);
      expect(floor?.heading).toBe(spot.heading);
    }
  });

  it('follows ramp grade, loops through the first knot and seeks to the same transforms in either direction', () => {
    const car = { matrix: new THREE.Matrix4().toArray(), offset: 0, instances: [0, 1], particles: [{ id: 'beam', delay: 1 }] };
    const origins: THREE.Vector3Tuple[] = [[0, 0, 0], [100, 0, 50], [100, 100, 50], [0, 100, 0]];
    const nodes: HideoutTrain['nodes'] = origins.map(origin => ({ origin, incoming: [0, 0, 0], outgoing: [0, 0, 0] }));
    const train = createHideoutTrain({ nodes, speed: 50, cars: [car, { ...car, instances: [2, 3], particles: [], offset: 40 }] })!;
    expect(train.instances.get(1)).toBe(train.cars[0].group);
    expect(train.instances.get(3)).toBe(train.cars[1].group);
    expect(train.particles.get('beam')?.visible).toBe(false);
    train.seek(1.3);
    const pose = train.cars[0].motion.clone();
    expect(pose.elements[2]).toBeCloseTo(1 / Math.sqrt(5), 3);
    expect(train.particles.get('beam')?.matrix).toEqual(pose);
    expect(train.particles.get('beam')?.visible).toBe(true);
    train.seek(0.5);
    expect(train.particles.get('beam')?.visible).toBe(false);
    train.seek(1.3 + train.duration);
    train.cars[0].motion.elements.forEach((v, index) => expect(v).toBeCloseTo(pose.elements[index], 6));
    train.seek(-0.001);
    const before = train.cars[0].motion.clone();
    train.seek(0.001);
    const after = train.cars[0].motion;
    expect(new THREE.Vector3().setFromMatrixPosition(before).distanceTo(new THREE.Vector3().setFromMatrixPosition(after))).toBeLessThan(0.2);
  });
});
