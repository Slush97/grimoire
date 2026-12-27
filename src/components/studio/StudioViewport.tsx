import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { Canvas, flushSync, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { Group, NoToneMapping, PCFShadowMap, PerspectiveCamera, Vector3 } from 'three';
import { HIDEOUT_ROOM_LAYER, type RoomClearance } from '../../lib/hideoutClearance';
import {
  advanceSpot, arrivalSweep, cutToSpot, departureSweep, interruptSpot, selectSpot, sweepAmount, type CameraFrame,
} from '../../lib/studio/spotTransition';
import { DEADLOCK_BASE_POST, DEADLOCK_HERO_POST } from '../../lib/particles/render/post';
import type { StageCapture } from '../../lib/studio/capture';
import type { StudioClock } from '../../lib/studio/clock';
import { CitadelRimDepth } from '../../lib/citadelRimDepth';
import type { ViewerAmbientProbe } from '../../lib/viewerAmbientLight';
import type { HideoutStatus } from '../locker/HideoutScene';
import type { HideoutSpotId } from '../../lib/hideoutSpots';
import { StudioActor } from './StudioActor';
import { StudioStage, type Stage } from './StudioStage';
import { StudioGizmos, type PoseTools } from './StudioGizmos';
import { renderStudio, stageCapture, StudioOutput, type Actor } from './stageRuntime';
import { BOOTH_BACKGROUND, STUDIO_EXPOSURE } from './studioModel';

const PENDING: ViewerAmbientProbe = { kind: 'pending' };

export interface StudioViewportProps {
  actors: Actor[];
  clock: StudioClock;
  captureRef: RefObject<StageCapture | null>;
  stage: Stage;
  spot: HideoutSpotId;
  veil?: RefObject<HTMLDivElement | null>;
  view: { angle: number };
  tools?: PoseTools;
  onRoom: (status: HideoutStatus) => void;
  room: HideoutStatus;
  onReady: (ready: boolean) => void;
}

const FOV = 33;
const MIN_DISTANCE = 0.5;
const MAX_DISTANCE = 20;

function setZoom(camera: PerspectiveCamera, zoom: number) {
  camera.zoom = zoom;
  camera.updateProjectionMatrix();
}

function useCameraRig({ actors, view, clock, stage, room, spot, veil }: StudioViewportProps) {
  const orbit = useRef<ComponentRef<typeof OrbitControls>>(null);
  const { size, camera, gl, scene } = useThree();
  const inRoom = stage === 'hideout' && room.kind === 'ready';
  const [committed, setCommitted] = useState(spot);
  const shot = useRef(cutToSpot(spot));
  const sweep = useRef<((amount: number) => CameraFrame) | null>(null);
  const height = Math.max(...actors.map(a => Math.max(a.model.height, a.player.take.bounds.height)));
  const span = Math.max(...actors.map(a => Math.abs(a.x) + Math.max(a.model.span, a.player.take.bounds.span)));
  const half = Math.max(height * 0.615, span * 1.14 * size.height / size.width);
  const lead = actors[0].model, partner = actors[1]?.model;
  const fit = useMemo(() => ({ view, height, half, inRoom, lead, partner }), [view, height, half, inRoom, lead, partner]);
  const lastFit = useRef<typeof fit | null>(null);
  const reframe = useRef<number | null>(view.angle);

  // HideoutScene moves the loaded room in a passive effect. Fit on the
  // first draw after that move, using the new room's depth strip.
  useLayoutEffect(() => {
    const previous = lastFit.current;
    lastFit.current = fit;
    const current = shot.current;
    const next = selectSpot(current, spot, !!veil && inRoom && !clock.frozen && previous === fit);
    const interrupted = current.phase === 'depart' || current.phase === 'arrive';
    if (previous !== fit || (next.phase === 'idle' && (interrupted || current.spot !== spot))) {
      reframe.current = previous?.view === view && current.phase === 'idle' && current.spot === spot
        ? orbit.current?.getAzimuthalAngle() ?? view.angle : view.angle;
      veil?.current?.style.setProperty('opacity', '0');
    }
    if (next.phase !== 'depart' || current.phase !== 'depart') sweep.current = null;
    shot.current = next;
    if (next.spot !== current.spot) setCommitted(next.spot);
  }, [clock, fit, inRoom, spot, veil, view]);

  function apply(pose: CameraFrame) {
    const controls = orbit.current!;
    const radius = Math.cos(pose.elevation) * pose.distance;
    controls.target.y = pose.aim;
    camera.position.set(radius * Math.sin(pose.angle), Math.sin(pose.elevation) * pose.distance,
      radius * Math.cos(pose.angle)).add(controls.target);
    controls.update();
  }

  function plan(direction: number, angle?: number) {
    const controls = orbit.current!;
    const { target } = controls;
    if (angle !== undefined) target.set(0, height * 0.505, 0);
    const clearance = inRoom ? scene.userData.hideoutClearance as RoomClearance | undefined : undefined;
    if (clearance && !clearance.measured(target, 0.01)) {
      clearance.measure(gl, scene, target, MAX_DISTANCE * 1.5, HIDEOUT_ROOM_LAYER);
    }
    const ray = new Vector3();
    const available = (pose: CameraFrame) => {
      if (!clearance) return Infinity;
      ray.setFromSphericalCoords(pose.distance, Math.PI / 2 - pose.elevation, pose.angle);
      ray.y += pose.aim - target.y;
      const scale = pose.distance / ray.length();
      return Math.max(MIN_DISTANCE, Math.min(MAX_DISTANCE, clearance.distance(ray.normalize()) * scale - 0.15));
    };
    if (angle === undefined) return departureSweep({
      angle: controls.getAzimuthalAngle(), aim: target.y, elevation: Math.PI / 2 - controls.getPolarAngle(),
      distance: camera.position.distanceTo(target),
    }, direction, available);

    // Main Floor's desk can be closer than the standard camera. Widen the
    // lens by the same factor to keep the framing at the hero unchanged.
    const elevation = Math.atan(0.075);
    const distance = half / Math.tan(FOV * Math.PI / 360) / Math.cos(elevation);
    const arrival = arrivalSweep({ angle, aim: target.y, elevation, distance }, direction, available);
    if (camera instanceof PerspectiveCamera) setZoom(camera, arrival.zoom);
    return arrival.frame;
  }

  function commit(id: HideoutSpotId) {
    // Apply the spot effect before reading clearance or drawing an offline frame.
    if (id !== committed) flushSync(() => setCommitted(id));
  }

  function interrupt() {
    const departing = shot.current.phase === 'depart';
    shot.current = interruptSpot(shot.current);
    sweep.current = null;
    commit(shot.current.spot);
    if (departing) apply(plan(1, orbit.current!.getAzimuthalAngle())(0));
  }

  // Capture stops the frame loop synchronously. Waiting for the next frame
  // would leave the old spot or a partial sweep in the first export frame.
  const finish = useRef(() => {});
  useLayoutEffect(() => {
    finish.current = () => {
      if (shot.current.phase === 'idle' && reframe.current === null) return;
      const manual = shot.current.phase === 'lift';
      shot.current = advanceSpot(shot.current, 0, true);
      sweep.current = null;
      veil?.current?.style.setProperty('opacity', '0');
      commit(shot.current.spot);
      if (!manual) apply(plan(1, view.angle)(0));
      reframe.current = null;
    };
  });

  useFrame((_, delta) => {
    if (!orbit.current || !(camera instanceof PerspectiveCamera)) return;
    if (clock.frozen) return finish.current();
    // The ready notification can reach the canvas a frame before the
    // room publishes its clearance. Keep the initial fit pending until then.
    if (inRoom && !scene.userData.hideoutClearance) return;
    if (reframe.current !== null) {
      apply(plan(1, reframe.current)(0));
      reframe.current = null;
    }
    const current = shot.current;
    if (current.phase === 'idle') return;
    const next = advanceSpot(current, delta);
    shot.current = next;
    veil?.current?.style.setProperty('opacity', String(next.opacity));
    if (current.phase === 'depart' && next.phase === 'arrive') {
      commit(next.spot);
      sweep.current = plan(next.direction, view.angle);
    } else if (next.phase === 'depart') {
      sweep.current ??= plan(next.direction);
    }
    if (sweep.current) apply(sweep.current(sweepAmount(next)));
    if (next.phase === 'idle') sweep.current = null;
  }, -0.75);

  const controls = <OrbitControls ref={orbit} makeDefault enableDamping={false} minDistance={MIN_DISTANCE} maxDistance={MAX_DISTANCE}
    maxPolarAngle={Math.PI / 2 - 0.001} onStart={interrupt} />;
  return { controls, finish, committed };
}

function StudioScene(props: StudioViewportProps) {
  const { actors, clock, captureRef, stage, tools, room, onRoom, onReady } = props;
  const { controls, finish, committed } = useCameraRig(props);
  const cast = useRef<Group>(null), helpers = useRef<Group>(null);
  const [probe, setProbe] = useState<ViewerAmbientProbe>(PENDING);
  const light = stage !== 'hideout' && probe.kind === 'map' ? PENDING : probe;
  const [rim] = useState(() => new CitadelRimDepth());
  const get = useThree(state => state.get);
  const exposure = stage === 'hideout' && room.kind === 'ready' ? room.info.exposure : STUDIO_EXPOSURE;
  const settings = stage === 'hideout' && room.kind === 'ready' ? room.info.post ?? DEADLOCK_BASE_POST : DEADLOCK_HERO_POST;
  const output = useMemo(() => new StudioOutput({ ...settings, exposure }), [settings, exposure]);
  useEffect(() => () => output.dispose(), [output]);
  useEffect(() => () => rim.dispose(), [rim]);
  useEffect(() => {
    const { gl, camera, scene, setFrameloop } = get();
    if (!(camera instanceof PerspectiveCamera) || !cast.current || !helpers.current) return;
    const current = { gl, camera, scene, cast: cast.current, helpers: helpers.current, actors, rim, output };
    const bridge = stageCapture(current, clock, frozen => {
      if (frozen) finish.current();
      setFrameloop(frozen ? 'never' : 'always');
    });
    captureRef.current = bridge;
    return () => { if (captureRef.current === bridge) captureRef.current = null; };
  }, [get, clock, captureRef, actors, rim, output, finish]);

  const ready = useRef(false);
  // A map probe patches the material's light loop. Its passive cleanup must
  // finish before the booth's shadow-casting lights compile that material.
  const installed = useRef(stage);
  useEffect(() => { installed.current = stage; }, [stage]);
  useFrame((_, elapsed) => clock.advance(elapsed), -2);
  useFrame(({ gl, scene, camera }) => {
    if (clock.frozen || installed.current !== stage || !(camera instanceof PerspectiveCamera) || !cast.current || !helpers.current) return;
    if (stage === 'hideout' && room.kind === 'ready' && !scene.userData.hideoutClearance) return;
    renderStudio({ gl, scene, camera, cast: cast.current, helpers: helpers.current, actors, rim, output },
      clock.seconds, clock.seconds + clock.loopOffset);
    if (!ready.current && probe.kind !== 'pending') {
      ready.current = true;
      onReady(true);
    }
  }, 1);

  return <>
    {controls}
    <StudioStage actors={actors} stage={stage} spot={committed} onRoom={onRoom} onProbe={setProbe} />
    <group ref={cast}>
      {actors.map((actor, i) => <StudioActor key={actor.model.scene.uuid} actor={actor} partner={i > 0}
        clock={clock} probe={light} exposure={exposure} />)}
    </group>
    <group ref={helpers}>
      {tools && <StudioGizmos actor={actors[0]} tools={tools} clock={clock} />}
    </group>
  </>;
}

export function StudioViewport(props: StudioViewportProps) {
  return <Canvas shadows={{ type: PCFShadowMap }} dpr={[1, 1.5]} camera={{ fov: FOV, near: 0.03, far: 110, position: [0, 1.9, 6.2] }}
    gl={{ alpha: true, antialias: false, toneMapping: NoToneMapping, preserveDrawingBuffer: true }}
    onCreated={({ gl }) => gl.setClearColor(BOOTH_BACKGROUND, 1)}>
    <StudioScene {...props} />
  </Canvas>;
}
