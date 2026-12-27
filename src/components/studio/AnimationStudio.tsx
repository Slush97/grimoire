import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Camera, Focus, Rotate3D, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { pickStudioMotion } from '../../lib/api';
import { DEFAULT_HIDEOUT_SPOT, HIDEOUT_SPOT_IDS, type HideoutSpotId } from '../../lib/hideoutSpots';
import { bakeMotion } from '../../lib/studio/bake';
import type { StageCapture } from '../../lib/studio/capture';
import { StudioClock } from '../../lib/studio/clock';
import { DANCES, type Dance, type DanceFilter } from '../../lib/studio/builtinCatalog';
import { createDance } from '../../lib/studio/dances';
import { motionExtension } from '../../lib/studio/files';
import { importMotions } from '../../lib/studio/importSession';
import { nativeSupportTake, type Mask } from '../../lib/studio/maskBlend';
import { createPlayer, EFFECTORS, UNEDITED, type Control, type Edit, type Effector } from '../../lib/studio/player';
import { visibleProps, type PropOverrides } from '../../lib/studio/props';
import { DEFAULT_CALIBRATION, type Calibration } from '../../lib/studio/retarget';
import type { HeroPoseSkinSource } from '../../types/portrait';
import { usePrefersReducedMotion } from '../browse/cardUtils';
import { Button, IconButton, SegmentedControl, Toggle } from '../common/ui';
import { Select } from '../common/forms';
import { FanSpinner, PreviewLoader } from '../common/PreviewLoader';
import { HeroModStackPicker } from '../foundry/HeroModStackPicker';
import type { HideoutStatus } from '../locker/HideoutScene';
import { CalibrationPanel, DuetPanel, HeldItems, MotionPanel, PosePanel, type Duet } from './Inspector';
import { StudioCaptureModal } from './StudioCaptureModal';
import type { PoseTools } from './StudioGizmos';
import type { Stage } from './StudioStage';
import { StudioViewport } from './StudioViewport';
import { FootReadout, Transport } from './Transport';
import type { Actor } from './stageRuntime';
import { useStudioModel } from './useStudioModel';

type Panel = 'motion' | 'pose' | 'duet';
type ImportResult = Awaited<ReturnType<typeof importMotions>>;

interface StudioProps {
  heroName: string;
  heroNames: Map<string, string>;
  skinSources?: HeroPoseSkinSource[];
}

export default function AnimationStudio({ heroName, heroNames, skinSources }: StudioProps) {
  const { t } = useTranslation();
  const [clock] = useState(() => new StudioClock());
  const captureRef = useRef<StageCapture | null>(null);
  const request = useRef<AbortController | null>(null);
  const [panel, setPanel] = useState<Panel>('motion');
  const [calibrating, setCalibrating] = useState(false);
  const [calibration, setCalibration] = useState<Calibration>(DEFAULT_CALIBRATION);
  const [dance, setDance] = useState<Dance>('groove');
  const [filter, setFilter] = useState<DanceFilter>('all');
  const [library, setLibrary] = useState<{ file: string; clips: ImportResult; index: number }>({ file: '', clips: [], index: -1 });
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [clip, setClip] = useState(-1);
  const [mask, setMask] = useState<Mask>('upper');
  const [blend, setBlend] = useState(1);
  const [footIK, setFootIK] = useState(true);
  const [cloth, setCloth] = useState(true);
  const [props, setProps] = useState<PropOverrides>({});
  const [partnerProps, setPartnerProps] = useState<PropOverrides>({});
  const [duet, setDuet] = useState<Duet>({ hero: '', dance: 'floss', spacing: 2.55, beats: 0.5 });
  const [control, setControl] = useState<Control>('hand_L');
  const [mode, setControlMode] = useState<PoseTools['mode']>('translate');
  const [edit, setEdit] = useState<Edit>(UNEDITED);
  const [handles, setHandles] = useState(true);
  const [stage, setStage] = useState<Stage>('booth');
  const [spot, setSpot] = useState<HideoutSpotId>(DEFAULT_HIDEOUT_SPOT);
  const [room, setRoom] = useState<HideoutStatus>({ kind: 'loading' });
  const [view, setView] = useState({ angle: 0.12 });
  const [ready, setReady] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const veil = useRef<HTMLDivElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const animateSpots = stage === 'hideout' && room.kind === 'ready' && !reducedMotion && !captureOpen;
  const lead = useStudioModel(heroName, skinSources);
  const other = useStudioModel(duet.hero);
  const { model } = lead, partner = other.model;
  const imported = library.clips[library.index];
  const motion = useMemo(() => imported ?? (model && createDance(dance, model.rig)), [dance, model, imported]);
  const base = useMemo(() => model && motion && bakeMotion(motion, model.rig, model.attachments, calibration), [model, motion, calibration]);
  const native = model?.animations[clip];
  const take = useMemo(() => model && base && native && mask === 'full'
    ? nativeSupportTake(model.rig, base, native, blend) : base, [model, base, native, mask, blend]);
  const leadPlayer = useMemo(() => model && take && createPlayer(model.rig, take, {
    clip: native, mask, blend, footIK, edit, phase: 0, items: model.props,
  }), [model, take, native, mask, blend, footIK, edit]);
  const secondTake = useMemo(() => partner && bakeMotion(createDance(duet.dance, partner.rig), partner.rig, partner.attachments), [partner, duet.dance]);
  const partnerPlayer = useMemo(() => partner && secondTake && createPlayer(partner.rig, secondTake, {
    mask: 'upper', blend: 0, footIK, edit: UNEDITED, phase: duet.beats * 60 / DANCES[duet.dance].bpm, items: partner.props,
  }), [partner, secondTake, footIK, duet.beats, duet.dance]);
  const actors = useMemo(() => {
    const cast: Actor[] = [];
    if (model && leadPlayer) cast.push({ model, player: leadPlayer, x: partner ? -duet.spacing / 2 : 0, cloth,
      props: visibleProps(model.props, leadPlayer.automaticProps, props) });
    if (partner && partnerPlayer) cast.push({ model: partner, player: partnerPlayer, x: duet.spacing / 2, cloth,
      props: visibleProps(partner.props, partnerPlayer.automaticProps, partnerProps) });
    return cast;
  }, [model, leadPlayer, partner, partnerPlayer, duet.spacing, cloth, props, partnerProps]);
  const roster = useMemo(() => [...new Set(heroNames.values())].sort((a, b) => a.localeCompare(b)), [heroNames]);
  const loadingPartner = !!duet.hero && !partner && !other.failed;
  const loadingRoom = stage === 'hideout' && room.kind === 'loading';
  const busy = !ready || loadingPartner || loadingRoom || importing;
  const roomStatus = useCallback((status: HideoutStatus) => {
    setRoom(status);
    if (status.kind === 'failed') setStage('booth');
  }, []);

  useEffect(() => () => request.current?.abort(), []);
  function choose(next: Dance) {
    setLibrary(current => ({ ...current, index: -1 }));
    setDance(next);
    setCalibration(DEFAULT_CALIBRATION);
    setError('');
    clock.start(DANCES[next].duration);
    if (next === 'pose') { setPanel('pose'); setHandles(true); }
  }

  async function open(file?: File) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setImporting(true);
    try {
      if (file) motionExtension(file.name, file.size);
      const local = file ? { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) } : await pickStudioMotion();
      if (!local || controller.signal.aborted) return;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
      const clips = await importMotions(local, signal);
      signal.throwIfAborted();
      setLibrary({ file: local.name, clips, index: 0 });
      setCalibration(DEFAULT_CALIBRATION);
      setCalibrating(false);
      setPanel('motion');
      clock.start(clips[0].duration);
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      if (!controller.signal.aborted) setError(message.endsWith('size') ? t('foundry.studio.tooLarge')
        : message.endsWith('format') ? t('foundry.studio.unsupported')
          : message === 'embedded' ? t('foundry.studio.embedded') : t('foundry.studio.importFailed'));
    } finally {
      if (request.current === controller) { setImporting(false); request.current = null; }
    }
  }

  function over(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    setDragging(true);
  }

  function setMode(next: PoseTools['mode']) {
    if ((next === 'translate' && !EFFECTORS.includes(control as Effector)) || (next === 'rotate' && control === 'look')) setControl('hand_L');
    setHandles(true);
    setControlMode(next);
  }
  const tools: PoseTools = { control, mode, select: setControl, change: setEdit };
  const loading = t('foundry.studio.loading', { hero: loadingPartner ? duet.hero : heroName });
  const switchSkin = (next?: HeroPoseSkinSource[]) => {
    lead.stack.change(next);
    if (JSON.stringify(next ?? lead.stack.equipped) === JSON.stringify(lead.stack.sources)) return;
    setReady(false);
    setProps({});
    setClip(-1);
    setEdit(UNEDITED);
  };

  if (lead.failed) return <div role="alert" className="flex min-h-96 flex-col items-center justify-center gap-4 text-sm">
    {t('foundry.studio.modelFailed', { hero: heroName })}
    {lead.stack.sources.length > 0 && <Button variant="secondary" onClick={() => switchSkin([])}>{t('foundry.studio.baseModel')}</Button>}
    {!!lead.stack.available.length && <HeroModStackPicker {...lead.stack} change={switchSkin} compact />}
  </div>;
  if (!model || !leadPlayer || !take || !motion) return <div className="relative flex min-h-96 flex-1 items-center justify-center">
    <PreviewLoader hero={heroName} label={loading} />
  </div>;

  return <div className="flex min-h-[540px] flex-1 gap-4 max-md:flex-col" data-animation-studio="">
    <div className="relative flex min-h-96 min-w-0 flex-1 flex-col overflow-hidden rounded-sm border border-border bg-bg-sunken">
      <div onDragEnter={over} onDragOver={over} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
        onDrop={event => {
          event.preventDefault();
          event.stopPropagation();
          setDragging(false);
          const file = event.dataTransfer.files[0];
          if (file) void open(file);
        }} className="always-dark relative min-h-0 flex-1 overflow-hidden" data-studio-stage={stage}>
        <div className="absolute inset-0">
          <StudioViewport actors={actors} clock={clock} stage={stage} spot={spot} captureRef={captureRef} view={view}
            veil={animateSpots ? veil : undefined}
            tools={panel === 'pose' && handles ? tools : undefined} room={room} onRoom={roomStatus} onReady={setReady} />
          {animateSpots && <div ref={veil} aria-hidden="true" className="pointer-events-none absolute inset-0"
            style={{ opacity: 0, background: 'radial-gradient(ellipse at center, color-mix(in srgb, var(--color-bg-sunken) 96%, var(--color-mod-title)), var(--color-bg-primary) 48%, var(--color-shade) 85%)' }} />}
        </div>
        <div className="absolute inset-x-3 top-3 flex flex-wrap items-start gap-2">
          <div className="mr-auto max-w-48 space-y-2">
            <Select value={stage} aria-label={t('foundry.studio.stage')} onChange={event => {
              setRoom({ kind: 'loading' });
              setStage(event.target.value as Stage);
            }}>
              <option value="booth">{t('foundry.studio.booth')}</option>
              <option value="hideout">{t('foundry.studio.hideout')}</option>
              <option value="city">{t('foundry.studio.city')}</option>
            </Select>
            {stage === 'hideout' && <label className="block space-y-1 rounded-sm bg-bg-secondary/90 p-2 text-xs text-text-secondary">
              <span>{t('foundry.studio.spot')}</span>
              <Select inputSize="sm" value={spot} aria-label={t('foundry.studio.spot')}
                onChange={event => setSpot(event.target.value as HideoutSpotId)}>
                {HIDEOUT_SPOT_IDS.map(id => <option key={id} value={id}>{t(`foundry.studio.spots.${id}`)}</option>)}
              </Select>
            </label>}
          </div>
          <IconButton className="bg-bg-secondary" icon={Rotate3D} label={t('foundry.studio.side')}
            onClick={() => setView({ angle: Math.PI / 2 })} />
          <IconButton className="bg-bg-secondary" icon={Focus} label={t('foundry.studio.front')} onClick={() => setView({ angle: 0 })} />
          <Button icon={Camera} disabled={busy} onClick={() => setCaptureOpen(true)}>{t('foundry.studio.capture')}</Button>
        </div>
        {(!ready || loadingRoom) && <div className="absolute inset-0 flex items-center justify-center bg-bg-sunken">
          <PreviewLoader hero={heroName} label={loadingRoom ? t('foundry.studio.loadingRoom') : loading} />
        </div>}
        {(loadingPartner || importing) && <div className="absolute bottom-4 left-4 flex items-center gap-2 rounded-sm bg-bg-secondary p-2 text-sm">
          <FanSpinner className="h-5 w-5" />{importing ? t('foundry.studio.importing') : loading}
        </div>}
        {dragging && <div className="pointer-events-none absolute inset-3 flex flex-col items-center justify-center gap-3 rounded-sm border border-dashed border-accent bg-bg-sunken/90">
          <Upload /><p className="text-base">{t('foundry.studio.drop')}</p>
        </div>}
      </div>
      <Transport clock={clock} take={take} />
    </div>
    <aside className="relative w-[318px] shrink-0 rounded-sm border border-border bg-bg-secondary text-text-primary max-lg:w-72 max-md:h-[480px] max-md:w-full">
      <div className="absolute inset-0 flex flex-col">
        <div className="border-b border-border p-3">
          <SegmentedControl value={panel} variant="joined" fill onChange={next => { setPanel(next); setCalibrating(false); }}
            options={[{ value: 'motion', label: t('foundry.studio.motion') }, { value: 'pose', label: t('foundry.studio.pose') },
              { value: 'duet', label: t('foundry.studio.duet') }]} />
        </div>
        <div className={`scrollbar-glass flex-1 overflow-y-auto px-4 ${panel === 'motion' && !calibrating
          ? 'flex flex-col gap-2 py-2' : 'space-y-3 py-4'}`}>
          {error && <p role="alert" className="text-sm text-state-danger">{error}</p>}
          {other.failed && <p role="alert" className="text-sm text-state-warning">{t('foundry.studio.modelFailed', { hero: duet.hero })}</p>}
          {[model, partner].map((actor, i) => actor?.skinFallback && <p key={i} role="alert" className="text-sm text-state-warning">
            {t('foundry.stack.fallback', { hero: actor.name })}
          </p>)}
          {room.kind === 'failed' && <p role="alert" className="text-sm text-state-warning">{t('foundry.studio.roomFailed')}</p>}
          {calibrating ? <CalibrationPanel model={model} motion={motion} value={calibration} change={setCalibration} back={() => setCalibrating(false)} />
            : panel === 'motion' ? <MotionPanel model={model} dance={dance} choose={choose} filter={filter} onFilter={setFilter}
              file={library.file} clips={library.clips} clipIndex={library.index}
              pickClip={index => { setLibrary({ ...library, index }); clock.start(library.clips[index].duration); }}
              load={() => void open()} importing={importing} calibrate={() => setCalibrating(true)}
              native={clip} onNative={setClip} mask={mask} onMask={setMask} blend={blend} onBlend={setBlend} />
              : panel === 'pose' ? <PosePanel player={leadPlayer} tools={tools} setMode={setMode} visible={handles} show={setHandles} />
                : <DuetPanel value={duet} change={next => {
                    if (next.hero !== duet.hero) setPartnerProps({});
                    setDuet(next);
                  }} roster={roster} stack={{ ...other.stack, change: next => { setPartnerProps({}); other.stack.change(next); } }} />}
          {panel === 'duet' && actors[1] && <HeldItems items={actors[1].model.props} visible={actors[1].props}
            overrides={partnerProps} change={setPartnerProps} />}
          {panel !== 'duet' && !calibrating && <HeldItems items={model.props} visible={actors[0].props} overrides={props} change={setProps} />}
          {panel !== 'duet' && !calibrating && <div className="border-t border-border pt-3">
            <HeroModStackPicker {...lead.stack} change={switchSkin} />
          </div>}
        </div>
        <div className="space-y-3 border-t border-border bg-bg-sunken p-4">
          <div className="flex flex-wrap justify-between gap-2">
            <Toggle label={t('foundry.studio.footIK')} checked={footIK} onChange={setFootIK} />
            <Toggle label={t('foundry.studio.cloth')} checked={cloth && !!(model.clothModel || partner?.clothModel)}
              onChange={setCloth} disabled={!model.clothModel && !partner?.clothModel} />
          </div>
          <FootReadout player={leadPlayer} />
        </div>
      </div>
    </aside>
    {captureOpen && <StudioCaptureModal captureRef={captureRef} clock={clock} close={() => setCaptureOpen(false)} />}
  </div>;
}
