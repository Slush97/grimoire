import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Loader2 } from 'lucide-react';
import type { CompLockComponent, CompLockInstalled, CompLockSelection } from '../../types/complock';
import { useConflictsStore } from '../../stores/conflictsStore';
import { useComplockStore } from '../../stores/complockStore';
import { useAppStore } from '../../stores/appStore';
import { Button, Toggle } from '../common/ui';
import { DropdownSelect } from '../common/forms';
import ModuleInspector from './ModuleInspector';
import { componentName, variantName } from './complockMessages';
import { moduleVisuals } from './moduleVisuals';
import { quietFocus, tuningSwitch } from './performanceStyles';

function FovPicker({ fov, value, disabled, onChange }: {
  fov: NonNullable<CompLockComponent['fov']>; value: string; disabled: boolean; onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const count = Math.min(1001, Math.floor((fov.to - fov.from) / fov.by + 0.00001) + 1);
  const values = Array.from({ length: count }, (_, i) => String(Number((fov.from + i * fov.by).toFixed(4))));
  return (
    <DropdownSelect size="sm" value={String(Number(value))} ariaLabel={t('performance.module.fov')} disabled={disabled}
      className="tabular-nums" onChange={onChange} options={[
        { value: '0', label: t('performance.module.stock') },
        ...values.map(value => ({ value, label: t('performance.module.fovValue', { value }) })),
      ]} />
  );
}

interface Props {
  item: CompLockComponent;
  installed?: CompLockInstalled;
  pending?: CompLockSelection | null;
  expanded: boolean;
  vram?: number | null;
  disabled: boolean;
  loading: boolean;
  onExpand: () => void;
  onChange: (value: CompLockSelection | null, variant?: boolean) => void;
  onAdopt?: () => void;
}

export default function ComplockModuleRow({
  item, installed, pending, expanded, vram, disabled, loading, onExpand, onChange, onAdopt,
}: Props) {
  const { t } = useTranslation();
  const regionId = useId();
  const { catalog, setup, overlaps } = useComplockStore();
  const title = componentName(t, item.id, catalog, setup);
  const mods = useAppStore(state => state.mods);
  const conflictMap = useConflictsStore(state => state.conflictMap);
  const existingHud = item.id === 'hud' && mods.some(mod => mod.enabled && !mod.complock &&
    (mod.gameBananaId === 650634 || /\bqol[\s_-]*lock\b/i.test(mod.name)));
  const conflict = existingHud || (installed?.modId && conflictMap.get(installed.modId)?.length) ||
    overlaps.some(f => f.componentId === item.id && !['none', 'identical'].includes(f.kind));
  const variantId = pending?.variantId ?? installed?.variantId ?? item.defaultVariant;
  const variant = item.variants.find(v => v.id === variantId) ?? item.variants[0];
  const fov = item.fov ? pending?.fov ?? installed?.fov ?? (installed ? item.fov.default : '0') : undefined;
  const selection = { componentId: item.id, variantId: variant.id, ...(fov != null && { fov }) };
  const paused = installed?.pauseState === 'paused-patch';
  const on = pending === undefined ? !!installed?.wantedEnabled : !!pending;
  const external = !!installed?.detected || !!installed?.externallyManaged;
  const readOnly = installed?.customVariant || installed?.locallyModified || installed?.detected === 'embedded';
  const pinned = !!installed?.pinnedRevision;
  const showOptions = (expanded || on) && !external && !readOnly && (item.variants.length > 1 || item.fov);
  const byline = item.credits.length ? t('performance.module.by', { names: item.credits.join(', ') })
    : item.by ?? t('performance.module.contributors');
  const description = t([`performance.effect.${item.id}`, 'performance.effect.other']);
  const visuals = useMemo(() => moduleVisuals(item, variant), [item, variant]);
  return (
    <li data-complock-module={item.id} aria-busy={loading} className="scroll-mt-4">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
        <button type="button" aria-expanded={expanded} aria-controls={regionId} onClick={onExpand}
          aria-label={t('performance.module.inspect', { name: title })}
          className={`${quietFocus} group flex min-w-0 flex-1 basis-56 cursor-pointer flex-col gap-1 text-left`}>
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="font-mod-title text-sm wrap-anywhere text-text-primary">{title}</span>
            <span className="text-xs text-text-secondary">{byline}</span>
            {paused && <span className="text-xs text-state-warning">{t('performance.module.paused')}</span>}
            {pinned && <span className="text-xs text-text-secondary">{t('performance.module.pinned')}</span>}
            <span aria-hidden className="inline-flex items-center gap-0.5 text-xs text-text-secondary group-hover:text-text-primary">
              {t('performance.module.preview')}<ChevronDown className={`size-3 ${expanded ? 'rotate-180' : ''}`} />
            </span>
          </span>
          <span className="text-xs leading-relaxed text-pretty text-text-secondary">{description}</span>
        </button>
        <div className="ml-auto flex min-w-0 max-w-full items-center gap-3">
          {showOptions && (
            <div className="w-52 min-w-0 space-y-2" data-complock-options={item.id}>
              {item.variants.length > 1 && <DropdownSelect size="sm"
                ariaLabel={t('performance.module.variant', { name: title })} value={variant.id}
                disabled={disabled || pinned || paused}
                onChange={variantId => onChange({ ...selection, variantId }, true)}
                options={item.variants.map(v => ({ value: v.id, label: variantName(t, item.id, v.id, v.title) }))} />}
              {item.fov && fov != null && <FovPicker fov={item.fov} value={fov} disabled={disabled || pinned || paused}
                onChange={value => onChange({ ...selection, fov: value }, true)} />}
            </div>
          )}
          {loading && <Loader2 className="size-4 shrink-0 text-text-secondary motion-safe:animate-spin" aria-hidden />}
          {readOnly ? (
            <span className="text-xs text-text-secondary" title={t(installed?.customVariant
              ? 'performance.module.custom' : 'performance.catalog.modified')}>
              {t(installed?.customVariant ? 'performance.module.customVariant' : 'performance.updateState.modified')}
            </span>
          ) : external ? onAdopt ? (
            <Button variant="secondary" size="sm" data-complock-manage={item.id} disabled={disabled}
              title={t('performance.catalog.adopt')} onClick={onAdopt}>{t('performance.module.manage')}</Button>
          ) : <span className="text-xs text-text-secondary">{t('performance.module.external')}</span> : (
            <Toggle checked={on} disabled={disabled || !!(paused && !on)} className={`${tuningSwitch} shrink-0`}
              aria-label={t('performance.module.select', { name: title })}
              onChange={checked => onChange(checked ? selection : null)} />
          )}
        </div>
      </div>
      <div hidden={!expanded} id={regionId}>
        {expanded && <ModuleInspector component={item} installed={installed} variant={variant} visuals={visuals}
          conflict={!!conflict} vram={vram} />}
      </div>
    </li>
  );
}
