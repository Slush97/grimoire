import { useTranslation } from 'react-i18next';
import { canAllow } from '../../lib/performanceSelection';
import type { PerformanceConfigStatus, PerformanceLayer, PerformancePresetVersion } from '../../types/electron';
import { Button, Toggle } from '../common/ui';
import GameplayOptIns from './GameplayOptIns';
import ConvarOverrides from './ConvarOverrides';
import ConfigEditor from './ConfigEditor';
import type { EngineChoice, EngineEdit } from './performanceChoices';
import { tuningSwitch } from './performanceStyles';
import type { usePlanPreview } from './usePlanPreview';
import PerformancePlanDetails from './PerformancePlanDetails';
import { Disclosure } from './PerformanceUI';

interface Props {
  choice: EngineChoice;
  preview: ReturnType<typeof usePlanPreview>;
  status: PerformanceConfigStatus;
  release: PerformancePresetVersion;
  disabled: boolean;
  onChange: (edit: EngineEdit) => void;
}

export default function CustomLayers({ choice, preview, status, release, disabled, onChange }: Props) {
  const { t } = useTranslation();
  const { plan, busy, error } = preview;
  const active = status.state === 'applied' && status.appliedPresetId === choice.presetId;
  const editLayer = (layer: PerformanceLayer, on: boolean) => onChange(base => {
    const layers = { ...base.layers };
    // Enabling a layer resumes the default policy, including texture limits.
    if (on) delete layers[layer];
    else layers[layer] = false;
    return { ...base, layers };
  });
  return (
    <div className="border-t border-hl/5">
      <section id="settings-performance-layers" tabIndex={-1} aria-busy={busy} className="px-5 pt-4">
        <h4 className="text-sm font-medium text-text-primary">{t('performance.hub.custom')}</h4>
        {busy && !plan && <p className="py-3 text-xs text-text-secondary" role="status">{t('performance.plan.loading')}</p>}
        {error && <p role="alert" className="py-3 text-xs text-state-danger">{t(error)}</p>}
        <div className="grid gap-x-6 gap-y-4 py-4 @min-[36rem]:grid-cols-2">
          {plan?.layerSummaries.map(item => {
            const skipped = plan.heldBack.filter(entry => entry.layer === item.layer && canAllow(entry)).length;
            const summary = [
              item.applied && t(active ? 'performance.layers.applied' : 'performance.layers.settings', { count: item.applied }),
              item.skipped && t('performance.layers.omitted', { count: item.skipped }),
              skipped && t('performance.layers.skipped', { count: skipped }),
            ].filter(Boolean).join(t('performance.hub.separator'));
            const name = t(`performance.layers.${item.layer}`);
            return (
              <div key={item.layer} data-layer={item.layer}>
                <Toggle checked={choice.layers?.[item.layer] !== false} aria-label={name}
                  label={<>{name}{summary && <span className="ml-2 text-2xs font-normal text-text-secondary tabular-nums">{summary}</span>}</>}
                  description={t(`performance.layers.description.${item.layer}`)} className={tuningSwitch}
                  onChange={on => editLayer(item.layer, on)} disabled={disabled} />
              </div>
            );
          })}
        </div>
        {preview.current && <Disclosure title={t('performance.hub.review')} quiet>
          <PerformancePlanDetails plan={preview.current} />
        </Disclosure>}
      </section>
      {release.optIn.length > 0 && (
        <div className="border-t border-hl/5 px-5 py-4">
          <GameplayOptIns controls={release.optIn} selected={choice.optIns} disabled={disabled}
            fileValues={active ? status.managedConvarValues : undefined}
            savedValues={active ? status.savedConvarValues : undefined}
            onChange={(key, checked) => onChange(base => {
              const optIns = new Set(base.optIns);
              if (checked) optIns.add(key);
              else optIns.delete(key);
              return { ...base, optIns: [...optIns] };
            })} />
        </div>
      )}
      <div id="settings-performance-pins" tabIndex={-1}>
        <ConvarOverrides overrides={status.pinnedConvars ?? {}} disabled={disabled}
          fileValues={active ? status.managedConvarValues : undefined}
          policyWithheld={preview.current?.heldBack.map(item => item.id) ?? status.policyWithheld}
          onChange={(key, change) => onChange(base => ({ ...base, pinnedUpdates: { [key]: change } }))} />
      </div>
      <ConfigEditor disabled={disabled} />
      {active && !!status.overrideCount && <Button size="sm" variant="ghost" className="mx-5 mb-4" disabled={disabled}
        onClick={() => onChange(base => ({ ...base, resetOverrides: true }))}>
        {t('performance.resetOverrides', { count: status.overrideCount })}
      </Button>}
    </div>
  );
}
