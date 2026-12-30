import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown, Crosshair, Heart, Layers, Map, Shirt, SlidersHorizontal, Sparkles, Sun,
  UserRoundMinus, Volume2, type LucideIcon,
} from 'lucide-react';
import type { CompLockComponent, CompLockInstalled, CompLockSelection, CompLockUpdate } from '../../types/complock';
import { useConflictsStore } from '../../stores/conflictsStore';
import { useComplockStore } from '../../stores/complockStore';
import { useAppStore } from '../../stores/appStore';
import { Button, Tag, Toggle } from '../common/ui';
import { Select } from '../common/forms';
import ModuleInspector from './ModuleInspector';
import { variantName } from './complockMessages';
import { moduleVisuals } from './moduleVisuals';
import { quietFocus, tuningSwitch } from './performanceStyles';

function moduleStyle(id: string) {
  switch (id) {
    case 'particles': return { impact: 'effects', Icon: Sparkles };
    case 'soundcap':
    case 'hitsounds': return { impact: 'sound', Icon: Volume2 };
    case 'gameinfo': return { impact: 'engine', Icon: SlidersHorizontal };
    case 'cloth': return { impact: 'models', Icon: Shirt };
    case 'ragdolls': return { impact: 'deaths', Icon: UserRoundMinus };
    case 'brighterlighting': return { impact: 'lighting', Icon: Sun };
    case 'lowdetailmap': return { impact: 'map', Icon: Map };
    case 'hpbars':
    case 'ticklines': return { impact: 'hud', Icon: Heart };
    case 'hud': return { impact: 'hud', Icon: Crosshair };
    default: return { impact: 'other', Icon: Layers };
  }
}

function ModulePreview({ src, compare, Icon }: { src?: string; compare: boolean; Icon: LucideIcon }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  if (!src || failed) return (
    <span aria-hidden className="grid shrink-0 place-items-center @min-[40rem]:w-24">
      <span className="grid size-10 place-items-center rounded-sm border border-hl/10 bg-bg-tertiary text-text-secondary">
        <Icon className="size-5" />
      </span>
    </span>
  );
  return (
    <span aria-hidden className="always-dark relative aspect-video w-20 shrink-0 overflow-hidden rounded-sm border border-border bg-bg-sunken @min-[32rem]:w-24">
      <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)}
        className="size-full object-cover" />
      {compare && <span className="absolute right-1 bottom-1 rounded-sm bg-shade/80 px-1.5 py-0.5 text-2xs text-text-primary backdrop-blur-xs">
        {t('performance.compare.label')}
      </span>}
    </span>
  );
}

function HardwareHint({ id, vram }: { id: string; vram?: number | null }) {
  const { t } = useTranslation();
  if (id === 'lowdetailmap' && vram != null && vram >= 8192) {
    return t('performance.module.highMemory', { count: Math.round(vram / 1024) });
  }
  if (['cloth', 'soundcap', 'ragdolls', 'hud'].includes(id)) return t('performance.module.cpu');
  if (['particles', 'lowdetailmap', 'brighterlighting'].includes(id)) return t('performance.module.gpu');
  if (id === 'gameinfo') return t('performance.module.adaptive');
  return t('performance.module.preference');
}

function FovPicker({ fov, value, disabled, onChange }: {
  fov: NonNullable<CompLockComponent['fov']>; value: string; disabled: boolean; onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const count = Math.min(1001, Math.floor((fov.to - fov.from) / fov.by + 0.00001) + 1);
  const values = Array.from({ length: count }, (_, i) => String(Number((fov.from + i * fov.by).toFixed(4))));
  return (
    <Select inputSize="sm" value={String(Number(value))} aria-label={t('performance.module.fov')} disabled={disabled}
      className="tabular-nums" onChange={event => onChange(event.target.value)}>
      <option value="0">{t('performance.module.stock')}</option>
      {values.map(v => <option key={v} value={v}>{t('performance.module.fovValue', { value: v })}</option>)}
    </Select>
  );
}

interface Props {
  item: CompLockComponent;
  installed?: CompLockInstalled;
  edit?: CompLockSelection | null;
  update?: CompLockUpdate;
  expanded: boolean;
  vram?: number | null;
  busy: boolean;
  onExpand: () => void;
  onEdit: (value: CompLockSelection | null) => void;
  onUpdate: (restore: boolean) => void;
  onAdopt?: () => void;
}

export default function ComplockModuleRow({
  item, installed, edit, update, expanded, vram, busy, onExpand, onEdit, onUpdate, onAdopt,
}: Props) {
  const { t } = useTranslation();
  const regionId = useId();
  const row = useRef<HTMLLIElement>(null);
  const title = item.id === 'gameinfo' || item.id === 'ragdolls' ? t(`performance.component.${item.id}`) : item.title;
  useEffect(() => {
    if (!expanded || !row.current) return;
    // Tall inspectors may extend beyond both edges. Keep the comparison in view.
    const target = row.current.querySelector<HTMLElement>('[data-compare]') ?? row.current;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView?.({ block: 'nearest', behavior: reduced ? 'instant' : 'smooth' });
  }, [expanded]);
  const mods = useAppStore(state => state.mods);
  const overlaps = useComplockStore(state => state.overlaps);
  const conflictMap = useConflictsStore(state => state.conflictMap);
  const existingHud = item.id === 'hud' && mods.some(mod => mod.enabled && !mod.complock &&
    (mod.gameBananaId === 650634 || /\bqol[\s_-]*lock\b/i.test(mod.name)));
  const conflict = existingHud || (installed?.modId && conflictMap.get(installed.modId)?.length) ||
    overlaps.some(f => f.componentId === item.id && !['none', 'identical'].includes(f.kind));
  const variantId = edit?.variantId ?? installed?.variantId ?? item.defaultVariant;
  const variant = item.variants.find(v => v.id === variantId) ?? item.variants[0];
  const variantTitle = (id: string, name: string) => variantName(t, item.id, id, name);
  const fov = item.fov ? edit?.fov ?? installed?.fov ?? (installed ? item.fov.default : '0') : undefined;
  const selection = { componentId: item.id, variantId: variant.id, ...(fov != null && { fov }) };
  const paused = installed?.pauseState === 'paused-patch';
  const on = edit === undefined ? !!installed?.wantedEnabled : !!edit;
  const external = !!installed?.detected || !!installed?.externallyManaged;
  const readOnly = installed?.customVariant || installed?.locallyModified || installed?.detected === 'embedded';
  const disabled = busy || external || !!readOnly || !!(paused && !on && edit === undefined);
  const pinned = !!installed?.pinnedRevision;
  const updateable = !external && !readOnly && update?.state === 'available';
  const canReview = updateable || (paused && !external && !readOnly);
  const showOptions = expanded || (on && !external && !readOnly);
  const byline = item.credits.length ? t('performance.module.by', { names: item.credits.join(', ') })
    : item.by ?? t('performance.module.contributors');
  const description = item.description ?? variant.description ?? item.details ??
    t([`performance.effect.${item.id}`, 'performance.effect.other']);
  const { impact, Icon } = moduleStyle(item.id);
  const visuals = useMemo(() => moduleVisuals(item, variant), [item, variant]);
  const highlighted = !external && !readOnly && (on || edit !== undefined);
  return (
    <li ref={row} data-complock-module={item.id} data-pending={edit !== undefined || undefined}
      className={`rounded-sm border bg-bg-secondary transition-colors motion-reduce:transition-none ${
        highlighted ? 'border-accent/40' : expanded && !external ? 'border-hl/25' : 'border-border hover:border-hl/25'
      }`}>
      <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 ${highlighted ? 'bg-accent/[0.03]' : ''}`}>
        <button type="button" aria-expanded={expanded} aria-controls={regionId}
          aria-label={t('performance.module.inspect', { name: title })} onClick={onExpand}
          className={`${quietFocus} group flex min-w-0 flex-1 basis-64 cursor-pointer items-center gap-2 text-left @min-[32rem]:basis-72 @min-[32rem]:gap-3`}>
          <ChevronDown className={`size-4 shrink-0 text-text-secondary group-hover:text-text-primary ${expanded ? '' : '-rotate-90'}`} aria-hidden />
          <ModulePreview key={visuals.thumbnail} src={visuals.thumbnail} compare={!!visuals.pair} Icon={Icon} />
          <span className="min-w-0 flex-1 break-words">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-mod-title text-base text-text-primary">{title}</span>
              {byline && <span className="text-xs text-text-secondary">{byline}</span>}
              {!!conflict && <Tag tone="warning">{t('performance.module.overlap')}</Tag>}
              {paused ? <Tag tone="warning">{t('performance.module.paused')}</Tag> : installed &&
                <span className="text-xs text-text-secondary">{t(external
                  ? 'performance.module.external' : installed.enabled ? 'performance.module.installed' : 'performance.module.disabled')}</span>}
              {pinned && <span className="text-xs text-text-secondary">{t('performance.module.pinned')}</span>}
              {item.patchFragility === 'fragile' && <span className="rounded-sm bg-hl/5 px-1.5 text-2xs text-text-secondary">
                {t('performance.fragility.fragile')}
              </span>}
              {updateable && <Tag tone="update">{t('performance.module.update')}</Tag>}
              {edit !== undefined && <span className="text-xs font-medium text-accent light:text-text-primary">{t('performance.hub.pending')}</span>}
            </span>
            <span className={`mt-1 text-xs leading-relaxed text-pretty text-text-secondary ${expanded ? 'block' : 'line-clamp-2'}`}>{description}</span>
            {expanded && <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-2xs text-text-tertiary tabular-nums">
              <span>{t(`performance.impact.${impact}`)}</span>
              <span><HardwareHint id={item.id} vram={vram} /></span>
            </span>}
          </span>
        </button>
        <div className="ml-auto flex min-w-0 max-w-full items-center gap-3">
          {showOptions && (item.variants.length > 1 || item.fov || canReview) && (
            <div className="w-56 min-w-0 space-y-2 text-right motion-safe:animate-[fadeIn_150ms_ease-out]">
              {item.variants.length > 1 && <Select inputSize="sm"
                className="truncate pr-8! text-xs!" title={variantTitle(variant.id, variant.title)}
                aria-label={t('performance.module.variant', { name: title })} value={variant.id}
                disabled={disabled || pinned || paused}
                onChange={event => onEdit({ ...selection, variantId: event.target.value })}>
                {item.variants.map(v => <option key={v.id} value={v.id}>{variantTitle(v.id, v.title)}</option>)}
              </Select>}
              {item.fov && fov != null && <FovPicker fov={item.fov} value={fov} disabled={disabled || pinned || paused}
                onChange={value => onEdit({ ...selection, fov: value })} />}
              {canReview &&
                <Button variant="ghost" size="sm" disabled={busy || pinned || update?.state === 'incompatible'}
                  onClick={() => onUpdate(paused)}>
                  {t(paused ? 'performance.patch.restore' : 'performance.install.review')}
                </Button>}
            </div>
          )}
          {readOnly ? (
            <span className="text-xs text-text-secondary" title={t(installed?.customVariant
              ? 'performance.module.custom' : 'performance.catalog.modified')}>
              {t(installed?.customVariant ? 'performance.module.customVariant' : 'performance.updateState.modified')}
            </span>
          ) : external && onAdopt ? (
            <Button variant="secondary" size="sm" data-complock-manage={item.id} disabled={busy}
              title={t('performance.catalog.adopt')} onClick={onAdopt}>{t('performance.module.manage')}</Button>
          ) : (
            <Toggle checked={on} disabled={disabled} className={`${tuningSwitch} shrink-0`}
              aria-label={t('performance.module.select', { name: title })}
              onChange={checked => onEdit(checked ? selection : null)} />
          )}
        </div>
      </div>
      <div hidden={!expanded} id={regionId}>
        {expanded && <ModuleInspector component={item} installed={installed} variant={variant} visuals={visuals} />}
      </div>
    </li>
  );
}
