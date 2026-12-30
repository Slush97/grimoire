import { useTranslation } from 'react-i18next';
import type { PerformancePresetSummary } from '../../types/electron';
import { Badge } from '../common/ui';
import { featuredPresets } from './performanceDraft';
import { selectedCard } from './performanceStyles';

export default function FeaturedPresets({ presets, selected, active, disabled, onPick }: {
  presets: PerformancePresetSummary[];
  selected: string;
  active?: string;
  disabled: boolean;
  onPick: (preset: PerformancePresetSummary) => void;
}) {
  const { t } = useTranslation();
  return (
    <div role="radiogroup" aria-label={t('performance.presetsLabel')} data-state={active ? 'active' : 'inactive'}
      className="grid gap-2 @min-[32rem]:grid-cols-2">
      {featuredPresets.map(({ id, label, tier, strength }) => {
        const preset = presets.find(item => item.id === id);
        if (!preset) return null;
        const checked = id === selected;
        const applied = id === active;
        const level = t(`performance.preset.tier.${tier}`);
        return (
          <label key={id} data-preset={id} data-selected={checked || undefined}
            className={`flex min-w-0 cursor-pointer flex-col gap-1 rounded-sm border px-4 py-2 transition-colors motion-reduce:transition-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent has-[:disabled]:cursor-not-allowed ${
              checked ? selectedCard : 'border-border bg-bg-secondary hover:border-hl/30'
            }`}>
            <input type="radio" name="performance-preset" className="sr-only" checked={checked} disabled={disabled}
              onChange={() => onPick(preset)}
              onClick={checked ? () => onPick(preset) : undefined} />
            <span className="flex min-h-5.5 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-mod-title text-base leading-tight text-text-primary">{preset.name}</span>
              {(checked || applied) && <Badge className="ml-auto">{t(applied ? 'performance.hub.active' : 'performance.preset.selected')}</Badge>}
            </span>
            <span className="text-xs leading-snug text-pretty text-text-secondary">{t(`performance.preset.featured.${id}`)}</span>
            <span className="mt-auto flex flex-wrap items-center justify-between gap-2 text-2xs text-text-secondary">
              <span>{t(label)}</span>
              <span className="inline-flex items-center gap-2" title={level}>
                {tier === 'balanced' && <span>{level}</span>}
                <span aria-hidden className="flex gap-1" data-pips={strength}>
                  {[1, 2, 3, 4].map(step => <span key={step} className={`h-1 w-3 rounded-sm ${
                    step > strength ? 'bg-hl/10' : checked ? 'bg-accent' : 'bg-text-secondary/70'
                  }`} />)}
                </span>
              </span>
            </span>
          </label>
        );
      })}
    </div>
  );
}
