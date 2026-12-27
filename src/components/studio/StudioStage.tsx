import { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { BackSide, Color, PMREMGenerator, Vector4 } from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  captureViewerAmbient, viewerLightScale, VIEWER_ENVIRONMENT_INTENSITY, VIEWER_GROUND_COLOR,
  VIEWER_HEMISPHERE_INTENSITY, VIEWER_SKY_COLOR, type ViewerAmbientProbe,
} from '../../lib/viewerAmbientLight';
import { useViewerBackdrop } from '../../lib/useViewerBackdrop';
import { ViewerBackdrop } from '../locker/ViewerBackdrop';
import { HideoutScene, type HideoutStatus } from '../locker/HideoutScene';
import type { HideoutSpotId } from '../../lib/hideoutSpots';
import { STUDIO_EXPOSURE } from './studioModel';
import { solePosition } from '../../lib/studio/footLock';
import type { Actor } from './stageRuntime';

export type Stage = 'booth' | 'hideout' | 'city';
interface StageProps {
  actors: Actor[];
  stage: Stage;
  spot?: HideoutSpotId;
  onProbe: (probe: ViewerAmbientProbe) => void;
  onRoom: (status: HideoutStatus) => void;
}

const vertex = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }`;

const cyclorama = /* glsl */ `
  varying vec3 vWorld;
  vec3 wall() {
    vec2 lens = normalize((viewMatrix * vec4(vWorld, 1.)).xyz).xy;
    vec2 dist = (lens - vec2(0., 0.044)) * vec2(4.45, 4.7);
    vec3 fill = vec3(0.091, 0.134, 0.158) * exp(-dot(dist,dist));
    vec3 edge = vec3(0.056, 0.029, 0.016) * smoothstep(-0.12, 0.42, -lens.x);
    return vec3(0.008, 0.012, 0.021) + fill + edge;
  }`;

const booth = /* glsl */ `
  ${cyclorama}
  void main() {
    gl_FragColor = vec4(wall(),1.0);
    #include <colorspace_fragment>
  }`;

const floor = /* glsl */ `
  ${cyclorama}
  void main() {
    vec2 p = vWorld.xz;
    float r = length(p);
    float fog = smoothstep(2.4,7.5,r);
    float mark = 1.0-smoothstep(0.0015,0.0015+fwidth(r),abs(r-2.15));
    float angle = atan(p.x,p.y);
    float tick = abs(sin(angle * 12.0)) * r;
    float len = mix(0.027,0.072,smoothstep(0.95,1.0,abs(cos(angle*2.0))));
    mark += (1.0-smoothstep(0.015,0.015+fwidth(tick),tick)) * (1.0-smoothstep(len,len+0.009,abs(r-2.15)));
    vec3 stone = vec3(0.012,0.017,0.024) + vec3(0.095,0.102,0.112) * exp(-0.33 * r*r);
    stone += mark * vec3(0.138,0.087,0.049);
    gl_FragColor = vec4(mix(stone,wall(),fog),1.0);
    #include <colorspace_fragment>
  }`;

// Supplement the directional shadow with the short-range occlusion of the
// soles. onBeforeRender also runs on each manually stepped export frame.
const contacts = /* glsl */ `
  varying vec3 vWorld;
  uniform vec4 feet[4];
  void main() {
    float shade = 0.;
    for (int i=0; i<4; ++i) {
      vec2 d = (vWorld.xz - feet[i].xy) * feet[i].z;
      shade += feet[i].w * (0.48 * exp(-dot(d,d)*41.) + 0.16 * exp(-dot(d,d)*6.5));
    }
    gl_FragColor = vec4(0.003,0.002,0.006, min(shade, 0.7));
  }`;

function ShoeShadows({ actors }: Pick<StageProps, 'actors'>) {
  const uniforms = useMemo(() => ({ feet: { value: Array.from({ length: 4 }, () => new Vector4(0, 0, 0, 0)) } }), []);
  const place = () => {
    const feet = uniforms.feet.value;
    let k = 0;
    for (const { player, x } of actors) {
      const { rig, pose, take } = player;
      for (const shoe of take.shoes) {
        const p = solePosition(pose, shoe);
        const h = Math.max(0, p.y / rig.legLength);
        feet[k++].set(p.x + x, p.z, 1 / (rig.legLength * (1 + h)), Math.exp(-7 * h));
      }
    }
    for (; k < feet.length; k++) feet[k].set(0, 0, 0, 0);
  };
  return <mesh rotation-x={-Math.PI / 2} position-y={0.0005} onBeforeRender={place}>
    <planeGeometry args={[30, 30]} />
    <shaderMaterial vertexShader={vertex} fragmentShader={contacts} uniforms={uniforms} transparent depthWrite={false} />
  </mesh>;
}

function LightRig({ onProbe }: Pick<StageProps, 'onProbe'>) {
  const get = useThree(state => state.get);
  const gain = viewerLightScale(STUDIO_EXPOSURE);
  useEffect(() => {
    const { gl, scene } = get();
    let canceled = false;
    const room = new RoomEnvironment(), generator = new PMREMGenerator(gl);
    const target = generator.fromScene(room, 0.04);
    scene.environment = target.texture;
    scene.environmentIntensity = VIEWER_ENVIRONMENT_INTENSITY.studio * gain;
    void captureViewerAmbient(gl, room).then(sh => {
      if (!canceled) onProbe({ kind: 'ready', sh });
    }, () => { if (!canceled) onProbe({ kind: 'fallback' }); }).finally(() => room.dispose());
    generator.dispose();
    return () => {
      canceled = true;
      if (scene.environment === target.texture) scene.environment = null;
      target.dispose();
    };
  }, [get, onProbe, gain]);
  return <>
    <hemisphereLight args={[VIEWER_SKY_COLOR, VIEWER_GROUND_COLOR, VIEWER_HEMISPHERE_INTENSITY * gain]} />
    <directionalLight castShadow position={[-3, 5, 3.5]} intensity={3.8 * gain} color={new Color(1, 0.84, 0.7)} shadow-mapSize={[2048, 2048]}
      shadow-camera-near={0.2} shadow-camera-far={15} shadow-bias={-0.0002} shadow-normalBias={0.005} shadow-radius={3} />
    <directionalLight position={[3, 2, -3]} intensity={2.8 * gain} color={new Color(0.55, 0.76, 1)} />
  </>;
}

export function StudioStage({ stage, spot, onRoom, onProbe, actors }: StageProps) {
  const backdrop = useViewerBackdrop(stage === 'city', 'timesSquare');
  if (stage === 'hideout') return <HideoutScene scale={1} floor={0} spot={spot} manualTime postprocess onStatus={onRoom} onProbe={onProbe} />;
  return <>
    <LightRig onProbe={onProbe} />
    {stage === 'city' && backdrop.texture ? <ViewerBackdrop texture={backdrop.texture} /> : <>
      <mesh renderOrder={-3}>
        <sphereGeometry args={[65, 48, 20]} />
        <shaderMaterial vertexShader={vertex} fragmentShader={booth} side={BackSide} depthWrite={false} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position-y={-0.003} renderOrder={-2}>
        <planeGeometry args={[96, 96]} />
        <shaderMaterial vertexShader={vertex} fragmentShader={floor} />
      </mesh>
    </>}
    <mesh rotation-x={-Math.PI / 2} receiveShadow>
      <planeGeometry args={[30, 30]} />
      <shadowMaterial transparent opacity={0.44} depthWrite={false} />
    </mesh>
    <ShoeShadows actors={actors} />
  </>;
}
