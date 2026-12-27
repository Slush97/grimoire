import { useEffect, useRef, useState } from 'react';
import { TransformControls } from '@react-three/drei';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Color, Group, Plane, Quaternion, Vector3, type Mesh } from 'three';
import { controlPoint, EFFECTORS, type Control, type Edit, type Effector } from '../../lib/studio/player';
import type { StudioClock } from '../../lib/studio/clock';
import type { Actor } from './stageRuntime';

export interface PoseTools {
  control: Control;
  mode: 'translate' | 'rotate';
  select: (control: Control) => void;
  change: (edit: Edit) => void;
}

const normal = new Color(0.93, 0.96, 1);
const selected = new Color(1, 0.53, 0.115);
const pinned = new Color(0.16, 0.86, 0.79);

export function StudioGizmos({ actor, clock, tools }: { actor: Actor; clock: StudioClock; tools: PoseTools }) {
  const [proxy] = useState(() => new Group());
  const { control, mode, change, select } = tools;
  const { player, x } = actor;
  const { rig, pose, settings: { edit } } = player;
  const dots = useRef<Partial<Record<Effector, Mesh | null>>>({});
  const drag = useRef<{ control: Effector; plane: Plane; delta: Vector3 } | null>(null);
  const transforming = useRef(false);
  const inverse = useRef(new Quaternion());
  const get = useThree(s => s.get);
  useEffect(() => () => {
    const { controls } = get();
    if ((drag.current || transforming.current) && controls && 'enabled' in controls) controls.enabled = true;
    drag.current = null;
    transforming.current = false;
  }, [get, mode]);

  const point = (id: Control) => (edit.pins[id as Effector]?.clone() ?? controlPoint(rig, pose, id))?.add(new Vector3(x, 0, 0));
  const adjust = (id: Effector, goal: Vector3) => {
    change({ ...edit, pins: { ...edit.pins, [id]: goal.clone().sub(new Vector3(x, 0, 0)) },
      cameraGaze: id === 'look' ? false : edit.cameraGaze });
  };
  useFrame(() => {
    for (const id of EFFECTORS) {
      const marker = dots.current[id], anchor = point(id);
      if (marker && anchor) marker.position.copy(anchor);
    }
    // A direct sphere drag still moves the axis tripod with the selected
    // joint. Only TransformControls itself owns the proxy during an axis drag.
    if (transforming.current) return;
    const target = point(control);
    if (target) proxy.position.copy(target);
    const i = control === 'look' ? undefined : rig.roles[control];
    if (mode === 'rotate' && i !== undefined) proxy.quaternion.copy(pose.joints[i].rotation);
    else proxy.quaternion.identity();
    proxy.updateMatrixWorld();
  });

  function start(id: Effector, event: ThreeEvent<PointerEvent>) {
    if (transforming.current) return;
    event.stopPropagation();
    if (mode === 'rotate' && id === 'look') return;
    select(id);
    if (mode !== 'translate' || event.button !== 0) return;
    const center = point(id);
    if (!center) return;
    clock.pause();
    const { camera, controls } = get();
    if (controls && 'enabled' in controls) controls.enabled = false;
    const plane = new Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new Vector3()), center);
    const at = event.ray.intersectPlane(plane, new Vector3()) ?? center;
    drag.current = { control: id, plane, delta: center.clone().sub(at) };
    (event.target as Element).setPointerCapture(event.pointerId);
  }
  function move(event: ThreeEvent<PointerEvent>) {
    const active = drag.current;
    if (!active) return;
    event.stopPropagation();
    const at = event.ray.intersectPlane(active.plane, new Vector3());
    if (at) adjust(active.control, at.add(active.delta));
  }
  function end(event: ThreeEvent<PointerEvent>) {
    if (!drag.current) return;
    event.stopPropagation();
    drag.current = null;
    (event.target as Element).releasePointerCapture(event.pointerId);
    const { controls } = get();
    if (controls && 'enabled' in controls) controls.enabled = true;
  }

  return <>
    {EFFECTORS.map(id => {
      if (id === 'look' && edit.cameraGaze && control !== 'look') return null;
      if (id !== 'look' && rig.roles[id] === undefined) return null;
      return <mesh key={id} ref={el => { dots.current[id] = el; }} renderOrder={500}
        onPointerDown={event => start(id, event)} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
        <sphereGeometry args={[rig.legLength * (id === control ? 0.044 : 0.035), 20, 14]} />
        <meshBasicMaterial depthTest={false} depthWrite={false} transparent opacity={0.9} toneMapped={false}
          color={id === control ? selected : edit.pins[id] ? pinned : normal} />
      </mesh>;
    })}
    <primitive object={proxy} />
    <TransformControls object={proxy} mode={mode} size={0.76} space={mode === 'rotate' ? 'local' : 'world'}
      onMouseDown={() => {
        clock.pause();
        transforming.current = true;
        inverse.current.copy(proxy.quaternion).invert();
        if (control !== 'look' && edit.fk[control]) inverse.current.premultiply(edit.fk[control]!);
      }}
      onObjectChange={() => {
        if (!transforming.current) return;
        if (mode === 'translate') adjust(control as Effector, proxy.position);
        else if (control !== 'look') {
          const offset = inverse.current.clone().multiply(proxy.quaternion).normalize();
          change({ ...edit, fk: { ...edit.fk, [control]: offset } });
        }
      }}
      onMouseUp={() => { transforming.current = false; }} />
  </>;
}
