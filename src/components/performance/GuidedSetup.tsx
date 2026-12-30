import { Activity, Eye, Gauge, Sparkles, UserRoundMinus, Volume2, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useComplockStore } from '../../stores/complockStore';
import type { PerformancePresetSummary } from '../../types/electron';
import { Badge, Button, Toggle } from '../common/ui';
import { componentName } from './complockMessages';
import { goals, type Goal, type ModuleEdits } from './performanceDraft';
import { panel, quietFocus, selectedCard, tuningSwitch } from './performanceStyles';

const cards = [
  { goal: 'smoother', Icon: Activity, tier: 'performance.preset.tier.light' },
  { goal: 'higher', Icon: Zap, tier: 'performance.preset.tier.balanced' },
  { goal: 'clearer', Icon: Eye, tier: 'performance.preset.tier.competitive' },
  { goal: 'maximum', Icon: Gauge, tier: 'performance.goals.max' },
] as const;
const suggestionIcons = { particles: Sparkles, ragdolls: UserRoundMinus, soundcap: Volume2 };

export default function GuidedSetup({ presets, selected, applied, disabled, edits, onGoal, onEdits, onStart }: {
  presets: PerformancePresetSummary[];
  selected?: Goal;
  applied: boolean;
  disabled: boolean;
  edits: ModuleEdits;
  onGoal: (goal: Goal) => void;
  onEdits: (edits: ModuleEdits) => void;
  onStart?: (action: 'apply' | 'review') => void;
}) {
  const { t } = useTranslation();
  const setup = useComplockStore(state => state.setup);
  const catalog = useComplockStore(state => state.catalog);
  const suggestion = selected && goals[selected].module;
  const installed = setup?.installed.find(m => m.componentId === suggestion);
  const SuggestionIcon = suggestion && suggestionIcons[suggestion];
  const optional = suggestion && t('performance.goals.optional', { name: componentName(t, suggestion, catalog) });
  const selectedTitle = selected && t(`performance.goals.${selected}.title`);
  return (
    <div className="@container space-y-4">
      <div className="grid gap-3 @min-[35rem]:grid-cols-2" data-state={applied ? 'active' : 'inactive'}>
        {cards.map(({ goal, Icon, tier }, index) => {
          const checked = selected === goal;
          const preset = presets.find(item => item.id === goals[goal].preset);
          return (
            <button key={goal} type="button" data-goal={goal} disabled={disabled} aria-pressed={checked}
              onClick={() => onGoal(goal)}
              className={`${quietFocus} flex min-w-0 scroll-mb-28 cursor-pointer flex-col gap-2.5 border px-4 py-3 text-left transition-colors motion-reduce:transition-none disabled:cursor-not-allowed ${
                checked ? selectedCard : 'border-border bg-bg-secondary hover:border-hl/30 hover:bg-hl/5'
              }`}>
              <span className="flex w-full flex-wrap items-center gap-2">
                <span className={`grid size-7 shrink-0 place-items-center rounded-sm border ${
                  checked ? 'border-accent/40 bg-accent/10 text-accent' : 'border-hl/10 bg-bg-tertiary text-text-secondary'
                }`}>
                  <Icon className="size-4" aria-hidden />
                </span>
                <span className="min-w-0 flex-1 text-sm font-semibold text-text-primary">{t(`performance.goals.${goal}.title`)}</span>
                {checked && <Badge>{t(applied ? 'performance.goals.active' : 'performance.goals.selected')}</Badge>}
              </span>
              <span className="text-xs leading-relaxed text-balance text-text-secondary">{t(`performance.goals.${goal}.description`)}</span>
              <span className="mt-auto flex w-full flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3 text-2xs text-text-tertiary">
                {preset?.name}
                <span className="ml-auto inline-flex items-center gap-2">
                  <span aria-hidden className="flex gap-0.5">
                    {cards.map((step, i) => <span key={step.goal} className={`h-1 w-2.5 rounded-sm ${
                      i > index ? 'bg-hl/10' : checked ? 'bg-accent' : 'bg-text-secondary/60'
                    }`} />)}
                  </span>
                  {t(tier)}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {suggestion && SuggestionIcon && !installed && !setup?.externallyManaged && (
        <div data-guided-optional={suggestion} className={`${panel} flex items-center gap-3 px-4 py-3`}>
          <SuggestionIcon className="size-4 shrink-0 text-text-secondary" aria-hidden />
          <Toggle checked={!!edits[suggestion]} disabled={disabled}
            className={`${tuningSwitch} min-w-0 flex-1 flex-row-reverse items-center! justify-between [&_input]:scroll-mb-40`}
            label={optional} aria-label={optional} description={t(`performance.goals.${suggestion}`)}
            onChange={checked => {
              const next = { ...edits };
              if (checked) next[suggestion] = {
                componentId: suggestion, ...(suggestion === 'particles' && { variantId: 'stock' }),
              };
              else delete next[suggestion];
              onEdits(next);
            }} />
        </div>
      )}
      <div className={onStart && selected ? 'sticky bottom-0 z-20 space-y-3 bg-bg-primary pt-2 [anchor-name:--sticky-page-actions]' : undefined}>
        <p data-guided-footnote="" className="text-xs text-text-secondary">{t('performance.goals.protected')}</p>
        {onStart && selected && (
          <div className={`${panel} flex flex-wrap items-center justify-between gap-3 px-4 py-3`}>
            <p className="text-sm font-medium text-text-primary">{t('performance.goals.ready', { goal: selectedTitle })}</p>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <Button data-guided-review="" variant="ghost" disabled={disabled} onClick={() => onStart('review')}>
                {t('performance.hub.review')}
              </Button>
              <Button data-guided-apply="" disabled={disabled} onClick={() => onStart('apply')}>
                {t('performance.goals.start', { goal: selectedTitle })}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
