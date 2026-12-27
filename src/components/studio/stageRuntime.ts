import { Color, HalfFloatType, Vector2, WebGLRenderTarget, type Camera, type Group, type PerspectiveCamera, type Scene, type WebGLRenderer } from 'three';
import { SourcePostProcess, type SourcePostSettings } from '../../lib/particles/render/post';
import { CLOTH_TIMESTEP, createClothSimHarness } from '../../lib/useClothSim';
import type { StudioClock } from '../../lib/studio/clock';
import type { StageCapture } from '../../lib/studio/capture';
import type { CitadelRimDepth } from '../../lib/citadelRimDepth';
import { writePose, type Player } from '../../lib/studio/player';
import type { StudioModel } from './studioModel';

export interface Actor {
  model: StudioModel;
  player: Player;
  x: number;
  cloth: boolean;
  props: ReadonlySet<string>;
}

// A direct bind-to-crouch jump can put a coat on the wrong side of a knee.
// Sweep the colliders through that gap over the first 100 ms of pre-roll.
export const SETTLE_STEPS = Math.round(0.1 / CLOTH_TIMESTEP);

export function animateActor(actor: Actor, camera: Camera, time: number, record: boolean, step = SETTLE_STEPS) {
  const { model, player } = actor;
  const position = model.slot.worldToLocal(camera.position.clone());
  // The built-ins have a closed seam. Imported clips can start and end in
  // unrelated poses, so hold their first sample during any negative pre-roll.
  const pose = player.evaluate(!record && !player.take.wrapPreroll ? Math.max(0, time) : time, position, record);
  const weight = step >= SETTLE_STEPS ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * step / SETTLE_STEPS);
  writePose(model.rig, pose, model.carrier, weight, model.props, actor.props);
}

function offlineActor(actor: Actor, camera: Camera) {
  const { model, cloth } = actor;
  const saved = [model.carrier, ...model.rig.nodes].map(node => ({
    node, p: node.position.clone(), q: node.quaternion.clone(), scale: node.scale.clone(),
  }));
  model.restore();
  const restore = () => {
    for (const { node, p, q, scale } of saved) {
      node.position.copy(p);
      node.quaternion.copy(q);
      node.scale.copy(scale);
    }
    model.carrier.updateWorldMatrix(true, true);
  };
  try {
    // This is the hook's fixed-step FE runtime without the interactive time budget.
    const sim = cloth && model.clothModel ? createClothSimHarness(model.scene, model.clothModel) : null;
    let step = 0;
    let previous: number | undefined;
    return {
      step(t: number) {
        const apply = () => {
          animateActor(actor, camera, t, false, sim ? step++ : SETTLE_STEPS);
          const z = actor.player.pose.travel.z;
          const delta = z - (previous ?? z);
          previous = z;
          return { forwardVelocity: Math.abs(delta) > model.rig.legLength * 0.5 ? 0 : delta / (CLOTH_TIMESTEP * 0.0254) };
        };
        if (sim) {
          const stats = sim.step(CLOTH_TIMESTEP, apply);
          if (!stats.finite) throw new Error('Non-finite cloth simulation');
        } else apply();
      },
      dispose() { sim?.dispose(); restore(); },
    };
  } catch (error) { restore(); throw error; }
}

/** Present both the interactive scene and exported frames through the viewer's
 * HDR pass. Drawing the scene directly to the canvas clips emissive materials
 * and skips the exposure correction paired with the NPR ambient probe. */
export class StudioOutput {
  private readonly color = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
  private readonly post: SourcePostProcess;

  constructor(settings: SourcePostSettings) {
    this.post = new SourcePostProcess(settings);
  }

  render(gl: WebGLRenderer, scene: Scene, camera: Camera, size: Vector2) {
    const target = gl.getRenderTarget();
    this.color.setSize(size.x, size.y);
    try {
      gl.setRenderTarget(this.color);
      gl.render(scene, camera);
      this.post.render(gl, this.color.texture, target);
    } finally { gl.setRenderTarget(target); }
  }

  dispose() {
    this.color.dispose();
    this.post.dispose();
  }
}

interface RenderStage {
  gl: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  cast: Group;
  helpers: Group;
  actors: Actor[];
  rim: CitadelRimDepth;
  output: StudioOutput;
}

export function renderStudio({ gl, scene, camera, cast, actors, rim, output }: RenderStage, seconds: number, hideoutSeconds = seconds) {
  (scene.userData.hideoutTime as ((time: number) => void) | undefined)?.(hideoutSeconds);
  cast.updateWorldMatrix(true, true);
  const size = rim.render(gl, cast, camera);
  for (const actor of actors) actor.model.materials.beforeRender(rim, camera, seconds);
  output.render(gl, scene, camera, size);
  return gl.domElement;
}

export function stageCapture(stage: RenderStage, clock: StudioClock, freeze: (enabled: boolean) => void): StageCapture {
  return {
    begin(width, height, transparent, snapshot) {
      if (clock.frozen) throw new Error('Capture already in progress');
      const { gl, camera, scene, cast, actors, helpers } = stage;
      const size = gl.getSize(new Vector2()), dpr = gl.getPixelRatio(), aspect = camera.aspect;
      const background = scene.background, alpha = gl.getClearAlpha(), color = gl.getClearColor(new Color());
      const hidden: (() => void)[] = [];
      const offline: ReturnType<typeof offlineActor>[] = [];
      const restore = () => {
        offline.forEach(actor => actor.dispose());
        hidden.forEach(show => show());
        scene.background = background;
        gl.setClearColor(color, alpha);
        gl.setPixelRatio(dpr);
        gl.setSize(size.x, size.y, false);
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
        clock.frozen = false;
        freeze(false);
      };
      try {
        clock.frozen = true;
        freeze(true);
        for (const child of scene.children) {
          if (child !== helpers && (!transparent || child === cast || 'isLight' in child)) continue;
          const visible = child.visible;
          child.visible = false;
          hidden.push(() => { child.visible = visible; });
        }
        if (transparent) {
          scene.background = null;
          gl.setClearColor(0, 0);
        }
        gl.setPixelRatio(1);
        gl.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        for (const actor of actors) offline.push(offlineActor(actor, camera));
        return {
          step: t => offline.forEach((actor, index) => actor.step(t + (snapshot && index ? clock.loopOffset : 0))),
          render: t => renderStudio(stage, t),
          restore,
        };
      } catch (error) { restore(); throw error; }
    },
  };
}
