import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { ArrowLeft, Check, ChevronRight, Pin, PinOff, RotateCcw, SlidersHorizontal, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BUILTINS, DANCES, type Dance, type DanceFilter } from '../../lib/studio/builtinCatalog';
import type { Mask } from '../../lib/studio/maskBlend';
import type { Motion } from '../../lib/studio/motion';
import type { HeldItem, PropOverrides } from '../../lib/studio/props';
import { type Control, controlPoint, EFFECTORS, type Effector, type Player, UNEDITED } from '../../lib/studio/player';
import { DEFAULT_CALIBRATION, type Calibration } from '../../lib/studio/retarget';
import { BODY_ROLES, type Rig } from '../../lib/studio/rigMapping';
import { Button, IconButton, SegmentedControl, Toggle } from '../common/ui';
import { DropdownSelect, Select } from '../common/forms';
import { HeroModStackPicker } from '../foundry/HeroModStackPicker';
import type { useHeroModStack } from '../../lib/heroModStack';
import type { PoseTools } from './StudioGizmos';
import type { StudioModel } from './studioModel';

type Imported = Motion & { name: string };

export function HeldItems({ items, visible, overrides, change }: {
  items: HeldItem[]; visible: ReadonlySet<string>; overrides: PropOverrides; change: (next: PropOverrides) => void;
}) {
  const { t } = useTranslation();
  if (!items.length) return null;
  const automatic = !Object.keys(overrides).length;
  return <div className="space-y-2 border-t border-border pt-3">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <Toggle label={t('foundry.studio.props')} checked={visible.size > 0}
        onChange={show => change(Object.fromEntries(items.map(item => [item.id, show])))} />
      <Button type="button" variant="ghost" size="sm" icon={RotateCcw} disabled={automatic} onClick={() => change({})}>
        {t('foundry.studio.auto')}
      </Button>
    </div>
    <div className="space-y-2 pl-4">
      {items.map(item => {
        const same = items.filter(other => other.kind === item.kind);
        const name = t(`foundry.studio.items.${item.kind}`);
        const suffix = item.side === 'L' ? t('foundry.studio.left') : item.side === 'R' ? t('foundry.studio.right') : same.indexOf(item) + 1;
        return <Toggle key={item.id} checked={visible.has(item.id)} label={same.length === 1 ? name : `${name} (${suffix})`}
          onChange={show => change({ ...overrides, [item.id]: show })} />;
      })}
    </div>
  </div>;
}

function useDances(): Record<Dance, string> {
  const { t } = useTranslation();
  return {
    groove: t('foundry.studio.groove'), floss: t('foundry.studio.floss'), shuffle: t('foundry.studio.shuffle'),
    hype: t('foundry.studio.hype'), chicken: t('foundry.studio.chicken'), macarena: t('foundry.studio.macarena'),
    disco: t('foundry.studio.disco'), robot: t('foundry.studio.robot'), taunt: t('foundry.studio.taunt'),
    trex: t('foundry.studio.trex'), zombie: t('foundry.studio.zombie'), flex: t('foundry.studio.flex'),
    pose: t('foundry.studio.idle'), airguitar: t('foundry.studio.airguitar'), cheer: t('foundry.studio.cheer'),
    cinema: t('foundry.studio.cinema'),
  };
}

function Slider({ label, value, change, min, max, step, display }: {
  label: string; value: number; change: (value: number) => void; min: number; max: number; step: number; display: string;
}) {
  return <label className="block space-y-1">
    <span className="flex justify-between gap-2 text-xs text-text-secondary">{label}<span className="tabular-nums text-text-primary">{display}</span></span>
    <input className="block h-4 w-full cursor-pointer accent-accent" aria-label={label} type="range" min={min} max={max} step={step}
      value={value} onChange={e => change(e.target.valueAsNumber)} />
  </label>;
}

function Field({ title, children }: { title: string; children: ReactNode }) {
  return <label className="block space-y-1 text-xs text-text-secondary"><span>{title}</span>{children}</label>;
}

function useSearch() {
  const { t } = useTranslation();
  return { placeholder: t('foundry.studio.search'), ariaLabel: t('foundry.studio.search'),
    getEmptyMessage: () => t('foundry.studio.noMatches'), clearLabel: t('foundry.studio.clearSearch') };
}

// Exaggerate the gesture at icon scale, independent of costume and camera angle.
const silhouettes: Record<Dance, { head: [number, number]; torso: string; limbs: string }> = {
  groove: { head: [13, 4], torso: 'M13 10l2 6', limbs: 'M4 12l4-4 5 2 6 1 5-3M15 16l-5 4-1 5m6-9 4 4-2 5' },
  floss: { head: [16, 4], torso: 'M15 10l-3 6', limbs: 'M12 9L3 16m15-6-8 9M12 16l-3 9m4-9 5 4 2 5' },
  shuffle: { head: [17, 4], torso: 'M15 10l-3 6', limbs: 'M6 15l3-6 6 1 5 4 4-4M12 16l-2 5-6-1m8-4 6 2-3 7' },
  hype: { head: [12, 5], torso: 'M12 11l2 6', limbs: 'M5 2l1 6 6 3 6 2 4-4M14 17l-4 8m4-8 5 1 5-4' },
  chicken: { head: [14, 5], torso: 'M14 11v6', limbs: 'M8 8l-4 6 7-3h6l7 3-4-6M14 17l-6 2 3 6m3-8 6 2-3 6' },
  macarena: { head: [14, 5], torso: 'M14 11l-2 6', limbs: 'M11 5L5 9l6 3m6-7 6 4-6 3M12 17l-3 8m4-8 6 3-2 5' },
  disco: { head: [15, 5], torso: 'M13 11l2 6', limbs: 'M4 2l9 9h6l-3 5M15 17l-4 3-5 5m9-8 5 8' },
  robot: { head: [14, 5], torso: 'M14 11v6', limbs: 'M4 5v6h20v6M14 17l-4 8m4-8h5v5' },
  taunt: { head: [14, 6], torso: 'M14 12l1 5', limbs: 'M9 3v4l-5 3 8 2m4 0 6 2-4 3M15 17l-5 2-6-2m11 0 2 8' },
  trex: { head: [19, 7], torso: 'M14 10l-4 7', limbs: 'M12 11l3 5 4-2 1 2m-5-6 3 2 5-1 1 2M10 17l-1 4-5 3m6-7 6 2-1 6h3' },
  zombie: { head: [17, 5], torso: 'M13 10l-2 6', limbs: 'M14 9l8-2 2 2m-12 2 10 1 1 3M11 16l-3 6-4 2m7-8 6 3 2 6' },
  flex: { head: [14, 5], torso: 'M14 11v6', limbs: 'M6 6H4l-1 6 6-2 5 1 5-1 6 2-1-6h-2M14 17l-6 8m6-8 6 8' },
  pose: { head: [14, 4], torso: 'M14 10v6', limbs: 'M7 17l3-7h8l3 7M13 16l-3 9m5-9 3 9' },
  airguitar: { head: [11, 5], torso: 'M12 11l2 6', limbs: 'M11 10l-6 5 6 3m3-7 4 2 6-5M14 17l-6 2-3 6m9-8 5 3 3 5M9 18l15-10' },
  cheer: { head: [14, 6], torso: 'M14 12v5', limbs: 'M4 2l4 7 6 3 6-3 4-7M14 17l-4 6-6-3m10-3 4 6 6-3' },
  cinema: { head: [14, 5], torso: 'M14 11v6', limbs: 'M3 4l1 7h20l1-7M14 17l-4 8m4-8 4 8' },
};

function DanceMark({ dance }: { dance: Dance }) {
  const { head, torso, limbs } = silhouettes[dance];
  return <svg viewBox="0 0 28 28" aria-hidden className="h-6 w-6 shrink-0" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
    <circle cx={head[0]} cy={head[1]} r="2.5" fill="currentColor" stroke="none" />
    <path d={torso} strokeWidth="5" />
    <path d={limbs} strokeWidth="2.6" />
    {dance === 'cinema' && <path d="M2 5L1 3m2 2V2m1 3 1-2m18 0 1 2m1-3v3m1 0 1-2" strokeWidth="1.2" />}
  </svg>;
}

export function MotionPanel({ model, dance, choose, filter, onFilter, file, clips, clipIndex, pickClip, load, importing, calibrate,
  native, onNative, mask, onMask, blend, onBlend }: {
  model: StudioModel; dance: Dance; choose: (dance: Dance) => void; file: string; clips: Imported[]; clipIndex: number;
  filter: DanceFilter; onFilter: (filter: DanceFilter) => void;
  pickClip: (index: number) => void; load: () => void; importing: boolean; calibrate: () => void;
  native: number; onNative: (index: number) => void; mask: Mask; onMask: (mask: Mask) => void; blend: number; onBlend: (amount: number) => void;
}) {
  const { t } = useTranslation();
  const labels = useDances(), search = useSearch();
  const listId = useId(), selected = useRef<HTMLButtonElement>(null);
  const visible = BUILTINS.filter(id => filter === 'all' || DANCES[id].category === filter);
  useLayoutEffect(() => {
    // Reveal a selection after switching panels without scrolling the whole inspector.
    const row = selected.current, list = row?.parentElement;
    if (!row || !list) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
    }
  }, [filter, dance, clipIndex]);
  const masks: Record<Mask, string> = {
    upper: t('foundry.studio.upper'), arms: t('foundry.studio.arms'), right: t('foundry.studio.rightArm'), full: t('foundry.studio.full'),
  };
  return <>
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{t('foundry.studio.dance')}</h3>
      <Button size="sm" variant="secondary" icon={Upload} onClick={load} isLoading={importing} disabled={importing}>{t('foundry.studio.import')}</Button>
    </div>
    <SegmentedControl value={filter} onChange={onFilter} label={t('foundry.studio.dance')} panelId={listId}
      variant="joined" framed={false} size="sm" fill className="bg-bg-sunken" options={[
        { value: 'all', label: <>{t('foundry.studio.categories.all')}<span aria-hidden className="text-2xs tabular-nums text-text-secondary">{BUILTINS.length}</span></> },
        { value: 'dances', label: t('foundry.studio.categories.dances') },
        { value: 'funny', label: t('foundry.studio.categories.funny') }, { value: 'emotes', label: t('foundry.studio.categories.emotes') },
      ]} />
    {/* Shrink the list between two and five rows before the inspector scrolls. */}
    <div key={filter} id={listId} role="tabpanel" aria-labelledby={listId + '-tab-' + filter}
      className="relative max-h-40 min-h-16 overflow-y-auto overscroll-contain">
      {visible.map(name => {
        const active = clipIndex < 0 && name === dance;
        return <button key={name} ref={active ? selected : null} type="button" aria-pressed={active} aria-label={labels[name]} onClick={() => choose(name)}
          className={`flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-sm focus-visible:-outline-offset-2 focus-visible:outline-accent ${
            active ? 'bg-accent/15 text-accent' : 'text-text-secondary hover:bg-hl/5 hover:text-text-primary'}`}>
          <DanceMark dance={name} />
          <span className="flex-1 font-medium text-text-primary">{labels[name]}</span>
          {active && <Check className="h-3.5 w-3.5" />}
          <span className="text-xs tabular-nums text-text-secondary">{t('foundry.studio.duration', { seconds: DANCES[name].duration.toFixed(1) })}</span>
        </button>;
      })}
    </div>
    {clips.length > 0 && <Field title={file}>
      <Select aria-label={t('foundry.studio.clip')} value={clipIndex} onChange={event => pickClip(Number(event.target.value))}>
        <option value={-1} disabled>{t('foundry.studio.clip')}</option>
        {clips.map((clip, i) => <option key={i} value={i}>{clip.name || `${i + 1}`}</option>)}
      </Select>
    </Field>}
    <button className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-text-secondary hover:bg-hl/5 hover:text-text-primary"
      onClick={calibrate}><SlidersHorizontal className="h-3.5 w-3.5" />{t('foundry.studio.calibration')}<ChevronRight className="ml-auto h-3.5 w-3.5" /></button>
    <div className="space-y-2 border-t border-border pt-3">
      <h3 className="text-sm font-semibold">{t('foundry.studio.layer')}</h3>
      <DropdownSelect ariaLabel={t('foundry.studio.native')} value={String(native)} onChange={value => onNative(Number(value))} className="w-full"
        search={search} options={[{ value: '-1', label: t('foundry.studio.noLayer') },
          ...model.animations.map((clip, i) => ({ value: String(i), label: clip.name || String(i + 1) }))]} />
      {native >= 0 && <>
        <Field title={t('foundry.studio.mask')}>
          <Select value={mask} onChange={e => onMask(e.target.value as Mask)}>
            {Object.entries(masks).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </Select>
        </Field>
        <Slider label={t('foundry.studio.blend')} min={0} max={1} step={0.01} value={blend} change={onBlend} display={`${Math.round(100 * blend)}%`} />
      </>}
    </div>
  </>;
}

export function CalibrationPanel({ value, change, motion, model, back }: {
  value: Calibration; change: (next: Calibration) => void; motion: Motion; model: StudioModel; back: () => void;
}) {
  const { t } = useTranslation();
  const title = t('foundry.studio.calibration');
  const source = motion.rig, target = model.rig;
  const label = (rig: Rig, i?: number) => i === undefined ? t('foundry.studio.unmatched') : rig.nodes[i].name;
  const matched = BODY_ROLES.filter(r => target.roles[r] !== undefined && source.roles[r] !== undefined).length;
  return <div className="space-y-4">
    <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={back}>{title}</Button>
    <Slider label={t('foundry.studio.armAngle')} value={value.armElevation} min={-90} max={90} step={1}
      change={armElevation => change({ ...value, armElevation })} display={`${value.armElevation}°`} />
    <Slider label={t('foundry.studio.hipHeight')} value={value.hipHeight} min={-0.3} max={0.3} step={0.01}
      change={hipHeight => change({ ...value, hipHeight })} display={`${Math.round(100 * value.hipHeight)}%`} />
    <Field title={t('foundry.studio.yaw')}>
      <Select value={value.yaw} onChange={e => change({ ...value, yaw: Number(e.target.value) as Calibration['yaw'] })}>
        {[0, 90, 180, 270].map(n => <option key={n} value={n}>{n}°</option>)}
      </Select>
    </Field>
    <SegmentedControl fill variant="joined" size="sm" value={value.travel ? 'travel' : 'fixed'}
      options={[{ value: 'fixed', label: t('foundry.studio.inPlace') }, { value: 'travel', label: t('foundry.studio.travel') }]}
      onChange={v => change({ ...value, travel: v === 'travel' })} />
    <Button variant="secondary" icon={RotateCcw} size="sm" onClick={() => change(DEFAULT_CALIBRATION)}>{t('foundry.studio.reset')}</Button>
    <h3 className="border-t border-border pt-3 text-sm font-semibold">{t('foundry.studio.mapping', { matched, total: BODY_ROLES.length })}</h3>
    <table className="w-full table-fixed text-left text-xs">
      <thead className="text-text-secondary"><tr><th>{t('foundry.studio.source')}</th><th>{model.name}</th></tr></thead>
      <tbody>{BODY_ROLES.map(role => <tr key={role} className={`border-t border-border ${source.roles[role] === undefined || target.roles[role] === undefined ? 'text-state-warning' : ''}`}>
        {[source, target].map((rig, index) => {
          const name = label(rig, rig.roles[role]);
          return <td key={index} title={`${role} · ${name}`} className="truncate py-1 pr-1">{name}</td>;
        })}
      </tr>)}</tbody>
    </table>
  </div>;
}

export function PosePanel({ player, tools, setMode, visible, show }: {
  player: Player; tools: PoseTools; setMode: (mode: PoseTools['mode']) => void; visible: boolean; show: (next: boolean) => void;
}) {
  const { t } = useTranslation();
  const { control, mode, change, select } = tools;
  const { edit } = player.settings;
  const labels: Record<Control, string> = {
    hand_L: t('foundry.studio.handL'), hand_R: t('foundry.studio.handR'), foot_L: t('foundry.studio.footL'), foot_R: t('foundry.studio.footR'),
    hips: t('foundry.studio.pelvis'), look: t('foundry.studio.look'), upperArm_L: t('foundry.studio.upperL'), upperArm_R: t('foundry.studio.upperR'),
    lowerArm_L: t('foundry.studio.lowerL'), lowerArm_R: t('foundry.studio.lowerR'), head: t('foundry.studio.head'), spine2: t('foundry.studio.spine'),
  };
  const id = control as Effector, isPinned = !!edit.pins[id];
  const togglePin = () => {
    const pins = { ...edit.pins };
    if (isPinned) delete pins[id];
    else pins[id] = controlPoint(player.rig, player.pose, id);
    change({ ...edit, pins, cameraGaze: id === 'look' ? false : edit.cameraGaze });
  };
  const reset = () => {
    const pins = { ...edit.pins }, fk = { ...edit.fk };
    delete pins[id];
    if (control !== 'look') delete fk[control];
    change({ ...edit, pins, fk });
  };
  return <div className="space-y-4">
    <Toggle label={t('foundry.studio.handles')} checked={visible} onChange={show} />
    <SegmentedControl fill value={mode} variant="joined" onChange={setMode} options={[
      { value: 'translate', label: t('foundry.studio.ik') }, { value: 'rotate', label: t('foundry.studio.fk') },
    ]} />
    <Field title={t('foundry.studio.joint')}>
      <Select value={control} onChange={e => select(e.target.value as Control)}>
        {(Object.keys(labels) as Control[]).filter(key => mode === 'translate' ? EFFECTORS.includes(key as Effector) : key !== 'look')
          .map(key => <option key={key} disabled={key !== 'look' && player.rig.roles[key] === undefined} value={key}>{labels[key]}</option>)}
      </Select>
    </Field>
    <div className="flex flex-wrap gap-2">
      {mode === 'translate' && <Button variant={isPinned ? 'toolbar' : 'secondary'} size="sm" onClick={togglePin}
        icon={isPinned ? PinOff : Pin}>{isPinned ? t('foundry.studio.unpin') : t('foundry.studio.pin')}</Button>}
      <Button variant="secondary" size="sm" icon={RotateCcw} onClick={reset}>{t('foundry.studio.reset')}</Button>
    </div>
    <p className="text-xs leading-relaxed text-text-secondary">{mode === 'translate' ? t('foundry.studio.dragHelp') : t('foundry.studio.rotateHelp')}</p>
    <Toggle label={t('foundry.studio.cameraGaze')} checked={edit.cameraGaze} onChange={cameraGaze => change({ ...edit, cameraGaze })} />
    <div className="border-t border-border pt-3">
      {EFFECTORS.filter(key => edit.pins[key]).map(key => <div key={key} className="flex items-center justify-between text-sm">
        <button className="cursor-pointer hover:text-accent" onClick={() => { setMode('translate'); select(key); }}>{labels[key]}</button>
        <IconButton size="sm" icon={PinOff} label={t('foundry.studio.unpin')} onClick={() => {
          const pins = { ...edit.pins }; delete pins[key]; change({ ...edit, pins });
        }} />
      </div>)}
      <Button size="sm" variant="ghost" icon={PinOff} onClick={() => change({ ...UNEDITED, cameraGaze: edit.cameraGaze })}>{t('foundry.studio.clear')}</Button>
    </div>
  </div>;
}

export interface Duet {
  hero: string;
  dance: Dance;
  spacing: number;
  beats: number;
}

export function DuetPanel({ value, change, roster, stack }: {
  value: Duet; change: (next: Duet) => void; roster: string[]; stack: ReturnType<typeof useHeroModStack>;
}) {
  const { t } = useTranslation(), search = useSearch(), dances = useDances();
  return <div className="space-y-4">
    <h3 className="text-sm font-semibold">{t('foundry.studio.partner')}</h3>
    <DropdownSelect value={value.hero} options={roster.map(hero => ({ value: hero, label: hero }))} search={search}
      placeholder={t('foundry.studio.addPartner')} ariaLabel={t('foundry.studio.addPartner')} onChange={hero => change({ ...value, hero })} className="w-full" />
    {value.hero && <>
      <HeroModStackPicker {...stack} />
      <Field title={t('foundry.studio.partnerDance')}>
        <Select value={value.dance} onChange={e => change({ ...value, dance: e.target.value as Dance })}>
          {BUILTINS.map(id => <option key={id} value={id}>{dances[id]}</option>)}
        </Select>
      </Field>
      <Slider label={t('foundry.studio.offset')} min={-2} max={2} step={0.125} value={value.beats} change={beats => change({ ...value, beats })}
        display={String(value.beats)} />
      <Slider label={t('foundry.studio.spacing')} min={1} max={5} step={0.05} value={value.spacing} change={spacing => change({ ...value, spacing })}
        display={t('foundry.studio.meters', { distance: value.spacing.toFixed(2) })} />
      <Button variant="secondary" size="sm" onClick={() => change({ ...value, hero: '' })}>{t('foundry.studio.removePartner')}</Button>
    </>}
  </div>;
}
