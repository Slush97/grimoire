import { useRef, useState } from 'react';
import { ChevronDown, Layers2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { skinSourcesFor } from '../../lib/heroModStack';
import type { Mod } from '../../types/mod';
import type { HeroPoseSkinSource } from '../../types/portrait';
import { AnchoredPopover } from '../common/AnchoredPopover';
import { Button, CheckboxMark } from '../common/ui';

interface PickerProps {
  available: readonly Mod[];
  sources: readonly HeroPoseSkinSource[];
  equipped: readonly HeroPoseSkinSource[];
  /** Undefined follows the equipped set. An empty array explicitly requests the original. */
  change: (sources: HeroPoseSkinSource[] | undefined) => void;
  compact?: boolean;
  limit?: number;
}

/** Stage changes locally so ticking several layers costs a single model export. */
export function HeroModStackPicker({ available, sources, equipped, change, compact, limit }: PickerProps) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState<Set<string> | null>(null);
  const title = t('foundry.stack.title');
  const summary = sources.length === 0 ? t('foundry.stack.original')
    : sources.length === 1 ? t('foundry.stack.single') : t('foundry.stack.count', { count: sources.length });
  const selected = new Set(sources.map(source => source.metaKey));
  const matchesEquipped = equipped.length === selected.size && equipped.every(source => selected.has(source.metaKey));
  const close = () => setPending(null);
  const apply = (next?: HeroPoseSkinSource[]) => {
    close();
    anchor.current?.focus();
    change(next);
  };
  if (!available.length && !sources.length) {
    return <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-text-secondary">
      <span className="text-text-primary">{t('foundry.stack.original')}</span>{t('foundry.stack.empty')}
    </span>;
  }
  const presets = <div className="flex flex-wrap items-center gap-1">
    <Button type="button" variant="ghost" size="sm" onClick={() => apply()} disabled={matchesEquipped || !equipped.length || equipped.length > (limit ?? Infinity)}>
      {t('foundry.stack.equipped')}
    </Button>
    <Button type="button" variant="ghost" size="sm" onClick={() => apply([])} disabled={!sources.length}>
      {t('foundry.stack.original')}
    </Button>
  </div>;
  const checked = available.filter(mod => pending?.has(mod.metaKey));
  const unchanged = checked.length === selected.size && checked.every(mod => selected.has(mod.metaKey));
  const full = limit !== undefined && checked.length >= limit;
  return <div className={compact ? 'min-w-0' : 'space-y-1'}>
    <button ref={anchor} type="button" aria-label={title} aria-description={summary} aria-haspopup="dialog" aria-expanded={!!pending}
      onClick={() => setPending(pending ? null : selected)}
      className={`flex h-8 max-w-full cursor-pointer items-center gap-2 rounded-sm border border-border bg-bg-tertiary px-3 text-xs text-text-secondary hover:bg-hl/10 focus-visible:outline-accent aria-expanded:border-accent/60 ${compact ? '' : 'w-full'}`}>
      <Layers2 className="h-4 w-4 shrink-0" aria-hidden />
      <span className="truncate font-medium text-text-primary">{title}</span>
      <span className="ml-auto truncate tabular-nums">{summary}</span>
      <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden />
    </button>
    {!compact && presets}
    <AnchoredPopover open={!!pending} anchorRef={anchor} width={332} align={compact ? 'start' : 'end'} ariaLabel={title}
      className="max-w-[calc(100vw-24px)] text-text-primary" onClose={close}>
      <div onKeyDown={event => {
        if (event.key === 'Escape') anchor.current?.focus();
      }}>
        <div className="space-y-1 border-b border-border px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t('foundry.stack.layers')}</h3>
            <span className="text-xs tabular-nums text-text-secondary">{checked.length} / {available.length}</span>
          </div>
          <p className="text-xs text-text-secondary">{t('foundry.stack.order')}</p>
        </div>
        <div className="scrollbar-glass max-h-64 overflow-y-auto p-1">
          {available.map((mod, i) => {
            const active = !!pending?.has(mod.metaKey);
            const disabled = !active && full;
            return <label key={mod.metaKey} title={mod.metaKey}
              className={`flex items-center gap-3 rounded-sm px-2 py-2 text-sm ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-hl/5'}`}>
              <input className="peer sr-only" type="checkbox" checked={active} disabled={disabled} autoFocus={i === 0}
                aria-label={[mod.name, mod.variantLabel].filter(Boolean).join(' ')}
                onChange={() => {
                  const next = new Set(pending);
                  if (active) next.delete(mod.metaKey);
                  else next.add(mod.metaKey);
                  setPending(next);
                }} />
              <CheckboxMark variant="menu" checked={active} disabled={disabled} />
              <span className="min-w-0 flex-1 break-words">{mod.name}
                {mod.variantLabel && <span className="block text-xs text-text-secondary">{mod.variantLabel}</span>}
              </span>
              {mod.enabled && <span className="shrink-0 text-xs text-text-secondary">{t('foundry.stack.active')}</span>}
            </label>;
          })}
        </div>
        {full && <p role="status" className="px-3 pb-2 text-xs text-state-warning">{t('foundry.stack.limit', { count: limit })}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-2">
          {compact && <div className="mr-auto">{presets}</div>}
          {!compact && <Button type="button" size="sm" variant="ghost" onClick={() => { close(); anchor.current?.focus(); }}>{t('common.actions.cancel')}</Button>}
          <Button type="button" size="sm" disabled={unchanged || checked.length > (limit ?? Infinity)}
            onClick={() => apply(skinSourcesFor(checked))}>{t('common.actions.apply')}</Button>
        </div>
      </div>
    </AnchoredPopover>
  </div>;
}
