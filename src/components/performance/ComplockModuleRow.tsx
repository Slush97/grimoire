import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';
import type { CompLockComponent, CompLockInstalled, CompLockSelection, CompLockUpdate } from '../../types/complock';
import { useConflictsStore } from '../../stores/conflictsStore';
import { useComplockStore } from '../../stores/complockStore';
import { useAppStore } from '../../stores/appStore';
import { Button, CheckboxMark, Tag } from '../common/ui';
import { Select } from '../common/forms';
import ModuleInspector from './ModuleInspector';
import { variantName } from './complockMessages';
import { checkbox, quietFocus } from './performanceStyles';

function impact(id: string) {
  switch (id) {
    case 'particles': return 'effects';
    case 'soundcap':
    case 'hitsounds': return 'sound';
    case 'gameinfo': return 'engine';
    case 'cloth': return 'models';
    case 'ragdolls': return 'deaths';
    case 'brighterlighting': return 'lighting';
    case 'lowdetailmap': return 'map';
    case 'hpbars':
    case 'ticklines':
    case 'hud': return 'hud';
    default: return 'other';
  }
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
}

export default function ComplockModuleRow({ item, installed, edit, update, expanded, vram, busy, onExpand, onEdit, onUpdate }: Props) {
  const { t } = useTranslation();
  const regionId = useId();
  const row = useRef<HTMLLIElement>(null);
  const title = item.id === 'gameinfo' ? t('performance.component.gameinfo') : item.title;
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
  const disabled = busy || !!installed?.customVariant || !!installed?.detected || !!installed?.externallyManaged ||
    !!installed?.locallyModified || !!(paused && !on && edit === undefined);
  const pinned = !!installed?.pinnedRevision;
  const updateable = update?.state === 'available';
  const byline = item.credits.length ? t('performance.module.by', { names: item.credits.join(', ') })
    : item.by ?? t('performance.module.contributors');
  const description = item.description ?? variant.description ?? item.details ??
    t([`performance.effect.${item.id}`, 'performance.effect.other']);
  return (
    <li ref={row} data-complock-module={item.id} data-pending={edit !== undefined || undefined}>
      <div className="flex flex-wrap items-start gap-3 p-4">
        <label className="flex h-7 w-6 shrink-0 cursor-pointer items-center justify-center has-disabled:cursor-not-allowed">
          <input type="checkbox" className={disabled && on ? 'sr-only' : checkbox} checked={on} disabled={disabled}
            aria-label={t('performance.module.select', { name: title })}
            onChange={event => onEdit(event.target.checked ? selection : null)} />
          {disabled && on && <CheckboxMark variant="menu" checked className="opacity-80 grayscale" />}
        </label>
        <button type="button" aria-expanded={expanded} aria-controls={regionId}
          aria-label={t('performance.module.inspect', { name: title })} onClick={onExpand}
          className={`${quietFocus} group min-w-0 flex-1 basis-64 cursor-pointer text-left`}>
          <span className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
            <ChevronDown className={`size-4 shrink-0 text-text-secondary group-hover:text-text-primary ${expanded ? '' : '-rotate-90'}`} aria-hidden />
            <span className="font-mod-title text-base text-text-primary">{title}</span>
            {byline && <span className="text-xs text-text-secondary">{byline}</span>}
            {!!conflict && <Tag tone="warning">{t('performance.module.overlap')}</Tag>}
            {paused ? <Tag tone="warning">{t('performance.module.paused')}</Tag> : installed &&
              <span className="text-xs text-text-secondary">{t(installed.detected || installed.externallyManaged
                ? 'performance.module.external' : installed.enabled ? 'performance.module.installed' : 'performance.module.disabled')}</span>}
            {installed?.customVariant && <span className="text-xs">{t('performance.module.customVariant')}</span>}
            {pinned && <span className="text-xs text-text-secondary">{t('performance.module.pinned')}</span>}
            {updateable && <Tag tone="update">{t('performance.module.update')}</Tag>}
            {edit !== undefined && <span className="text-xs text-accent">{t('performance.hub.pending')}</span>}
          </span>
          <span className="mt-1 block text-sm text-text-primary">{description}</span>
          <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-secondary tabular-nums">
            <span>{t(`performance.impact.${impact(item.id)}`)}</span>
            <span><HardwareHint id={item.id} vram={vram} /></span>
            {item.patchFragility === 'fragile' && <span className="rounded-sm bg-hl/5 px-1.5">
              {t('performance.fragility.fragile')}
            </span>}
          </span>
        </button>
        {(item.variants.length > 1 || item.fov || paused || updateable) && (
          <div className="w-full max-w-[15rem] space-y-2">
            {item.variants.length > 1 && <Select inputSize="sm"
              className="min-w-[11rem] max-w-[15rem] truncate pr-8!" title={variantTitle(variant.id, variant.title)}
              aria-label={t('performance.module.variant', { name: title })} value={variant.id}
              disabled={disabled || pinned || paused}
              onChange={event => onEdit({ ...selection, variantId: event.target.value })}>
              {item.variants.map(v => <option key={v.id} value={v.id}>{variantTitle(v.id, v.title)}</option>)}
            </Select>}
            {item.fov && fov != null && <FovPicker fov={item.fov} value={fov} disabled={disabled || pinned || paused}
              onChange={value => onEdit({ ...selection, fov: value })} />}
            {(updateable || paused) &&
              <Button variant="ghost" size="sm" disabled={busy || pinned || update?.state === 'incompatible'}
                onClick={() => onUpdate(paused)}>
                {t(paused ? 'performance.patch.restore' : 'performance.install.review')}
              </Button>}
          </div>
        )}
      </div>
      <div hidden={!expanded} id={regionId}>
        {expanded && <ModuleInspector component={item} installed={installed} variant={variant} />}
      </div>
    </li>
  );
}
