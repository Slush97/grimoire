import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { canAllow } from '../../lib/performanceSelection';
import { Toggle } from '../common/ui';
import type { PerformancePlanPreview } from '../../types/performance';
import type { EngineChoice, EngineEdit } from './performanceChoices';
import { HeldBackList } from './PerformancePlanDetails';
import { quietFocus, tuningSwitch } from './performanceStyles';

export default function PCAdaptation({ choice, plan, disabled, onChange }: {
  choice: EngineChoice;
  plan?: PerformancePlanPreview;
  disabled: boolean;
  onChange: (edit: EngineEdit, key: string) => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const enabled = choice.safetyShield !== false;
  const allowed = choice.allowedKeys ?? [];
  const entries = plan?.heldBack.filter(canAllow) ?? [];
  const filtered = new Set(plan?.heldBack.map(item => item.id.toLowerCase()));
  const released = allowed.filter(id => !filtered.has(id.toLowerCase()));
  const count = entries.length;
  const canInspect = enabled && !!plan && (count > 0 || released.length > 0);
  const subtitle = enabled ? t(count ? 'performance.adapt.skips' : 'performance.adapt.auto', { count })
    : t(choice.allowDisplayOverrides ? 'performance.adapt.withDisplay' : 'performance.adapt.exact');
  return (
    <div id="settings-performance-shield" tabIndex={-1} data-performance-adapt="" className="border-t border-hl/5 px-5 py-3.5">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-text-primary">{t('performance.adapt.title')}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-text-secondary">
            {subtitle}
            {canInspect && <button type="button" data-performance-skipped="" aria-expanded={expanded}
              aria-controls="performance-skipped" onClick={() => setExpanded(!expanded)}
              className={`${quietFocus} ml-2 inline-flex cursor-pointer items-center gap-1 text-text-primary hover:underline`}>
              {t(count ? 'performance.adapt.see' : 'performance.adapt.allowed', { count: count || released.length })}
              <ChevronDown aria-hidden className={`size-3 ${expanded ? 'rotate-180' : ''}`} />
            </button>}
          </p>
        </div>
        <Toggle checked={enabled} disabled={disabled} className={tuningSwitch}
          aria-label={t('performance.adapt.title')} onChange={on => onChange(base => ({
            ...base, safetyShield: on, allowedKeys: [],
          }), 'adapt')} />
      </div>
      <div id="performance-skipped" hidden={!canInspect || !expanded}>
        {canInspect && expanded && <div className="mt-3 rounded-sm bg-bg-sunken/50">
          <HeldBackList entries={entries} released={released} exceptions={{ allowed, busy: disabled,
            onChange: (id, on) => onChange(base => {
              const keys = new Set(base.allowedKeys);
              if (on) keys.add(id);
              else keys.delete(id);
              return { ...base, allowedKeys: [...keys] };
            }, 'allow'),
          }} />
        </div>}
      </div>
    </div>
  );
}
