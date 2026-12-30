import { useTranslation } from 'react-i18next';
import { useComplockStore } from '../../stores/complockStore';
import { Badge, Button } from '../common/ui';
import { componentName } from './complockMessages';
import { goals, type Goal, type ModuleEdits } from './performanceDraft';
import { checkbox, panel, quietFocus, selectedCard } from './performanceStyles';

const order: Goal[] = ['smoother', 'higher', 'clearer', 'maximum'];

export default function GuidedSetup({ selected, applied, disabled, edits, onGoal, onEdits, onStart }: {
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
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2" data-state={applied ? 'active' : 'inactive'}>
        {order.map(goal => (
          <button key={goal} type="button" data-goal={goal} disabled={disabled} aria-pressed={selected === goal}
            onClick={() => onGoal(goal)}
            className={`${quietFocus} flex cursor-pointer flex-col gap-2 border p-4 text-left ${
              selected === goal ? selectedCard
                : 'border-border bg-bg-secondary hover:border-hl/30 hover:bg-hl/5'
            }`}>
            <span className="flex w-full flex-wrap items-center justify-between gap-2 text-base font-medium text-text-primary">
              {t(`performance.goals.${goal}.title`)}
              {selected === goal && <Badge>{t(applied ? 'performance.goals.active' : 'performance.goals.selected')}</Badge>}
            </span>
            <span className="text-sm text-text-secondary">{t(`performance.goals.${goal}.description`)}</span>
          </button>
        ))}
      </div>
      {onStart && selected && (
        <div className="sticky bottom-0 z-20 flex flex-wrap items-center gap-2 bg-bg-primary py-2 [anchor-name:--sticky-page-actions]">
          <Button data-guided-apply="" disabled={disabled} onClick={() => onStart('apply')}>
            {t('performance.goals.start', { goal: t(`performance.goals.${selected}.title`) })}
          </Button>
          <Button data-guided-review="" variant="ghost" disabled={disabled} onClick={() => onStart('review')}>
            {t('performance.hub.review')}
          </Button>
        </div>
      )}
      {suggestion && !installed && !setup?.externallyManaged && (
        <label className={`${panel} flex cursor-pointer items-start gap-3 p-4`}>
          <input type="checkbox" className={checkbox} checked={!!edits[suggestion]} disabled={disabled}
            onChange={event => {
              const next = { ...edits };
              if (event.target.checked) next[suggestion] = {
                componentId: suggestion, ...(suggestion === 'particles' && { variantId: 'stock' }),
              };
              else delete next[suggestion];
              onEdits(next);
            }} />
          <span>
            <span className="block text-sm font-medium text-text-primary">
              {t('performance.goals.optional', { name: componentName(t, suggestion, catalog) })}
            </span>
            <span className="mt-1 block text-xs text-text-secondary">{t(`performance.goals.${suggestion}`)}</span>
          </span>
        </label>
      )}
      <p className="text-xs text-text-secondary">{t('performance.goals.protected')}</p>
    </div>
  );
}
