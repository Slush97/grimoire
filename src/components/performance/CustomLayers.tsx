import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openPerformanceConfigFile } from '../../lib/api';
import { canAllow } from '../../lib/performanceSelection';
import { useAppStore } from '../../stores/appStore';
import type { PerformanceConfigStatus, PerformanceLayer, PerformancePresetVersion } from '../../types/electron';
import { Button, Toggle } from '../common/ui';
import GameplayOptIns from './GameplayOptIns';
import ConvarOverrides from './ConvarOverrides';
import EditorPickerModal from './EditorPickerModal';
import { editedPins, type EngineChoice } from './performanceDraft';
import { panel, tuningSwitch } from './performanceStyles';
import type { usePlanPreview } from './usePlanPreview';

interface Props {
  choice: EngineChoice;
  preview: ReturnType<typeof usePlanPreview>;
  status: PerformanceConfigStatus;
  release: PerformancePresetVersion;
  disabled: boolean;
  draft: boolean;
  onChange: (choice: EngineChoice) => void;
  onLaunch: () => void;
}

export default function CustomLayers({ choice, preview, status, release, draft, disabled, onChange, onLaunch }: Props) {
  const { t } = useTranslation();
  const [picker, setPicker] = useState(false);
  const [openError, setOpenError] = useState(false);
  const settings = useAppStore(state => state.settings);
  const saveSettings = useAppStore(state => state.saveSettings);
  const { plan, busy, error } = preview;
  const active = status.state === 'applied' && status.appliedPresetId === choice.presetId;
  const applied = status.state === 'applied' && status.appliedPresetId !== 'complock-only';
  const editLayer = (layer: PerformanceLayer, on: boolean) => {
    const layers = { ...choice.layers };
    // Enabling normal texture settings does not opt in to every memory cut.
    if (on) delete layers[layer];
    else layers[layer] = false;
    onChange({ ...choice, layers });
  };
  const openFile = async (path?: string | null) => {
    setPicker(false);
    setOpenError(false);
    try {
      if (path !== undefined && settings) await saveSettings({ ...settings, externalEditorPath: path });
      await openPerformanceConfigFile();
    } catch { setOpenError(true); }
  };

  return (
    <div className="space-y-4">
      <div className={panel} data-state={applied ? 'active' : 'inactive'} aria-busy={busy}>
        {busy && !plan && <p className="px-4 py-3 text-sm text-text-secondary" role="status">{t('performance.plan.loading')}</p>}
        {error && <p role="alert" className="px-4 py-3 text-sm text-state-danger">{t(error)}</p>}
        <div className="divide-y divide-border">
          {plan?.layerSummaries.map(item => {
            const skipped = plan.heldBack.filter(entry => entry.layer === item.layer && canAllow(entry)).length;
            const summary = [
              item.applied && t(active && !draft ? 'performance.layers.applied' : 'performance.layers.settings', { count: item.applied }),
              item.skipped && t('performance.layers.omitted', { count: item.skipped }),
            ].filter(Boolean).join(t('performance.hub.separator'));
            const name = t(`performance.layers.${item.layer}`);
            return (
              <div key={item.layer} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3" data-layer={item.layer}>
                <Toggle checked={choice.layers?.[item.layer] !== false} label={name} aria-label={name}
                  description={t(`performance.layers.description.${item.layer}`)}
                  className={`${tuningSwitch} min-w-0 flex-1 basis-60 items-center!`}
                  onChange={on => editLayer(item.layer, on)} disabled={disabled} />
                <span className="ml-auto flex flex-wrap items-center justify-end gap-2 text-xs text-text-secondary tabular-nums">
                  {busy ? t('performance.plan.loading') : <>
                    {summary || (skipped === 0 && t('performance.layers.unchanged'))}
                    {skipped > 0 && <span className="rounded-sm bg-hl/5 px-1.5 py-0.5 text-2xs">
                      {t('performance.layers.skipped', { count: skipped })}
                    </span>}
                  </>}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      {release.optIn.length > 0 && (
        <div className={`${panel} p-4`}>
          <GameplayOptIns controls={release.optIn} selected={choice.optIns} disabled={disabled}
            fileValues={active ? status.managedConvarValues : undefined}
            savedValues={active ? status.savedConvarValues : undefined}
            onChange={optIns => onChange({ ...choice, optIns })} />
        </div>
      )}
      <div className={panel}>
        <ConvarOverrides overrides={editedPins(status.pinnedConvars, choice)} disabled={disabled}
          fileValues={active ? status.managedConvarValues : undefined}
          policyWithheld={plan?.heldBack.map(item => item.id) ?? status.policyWithheld}
          onChange={(key, change) => onChange({ ...choice,
            pinnedUpdates: { ...choice.pinnedUpdates, [key]: { ...choice.pinnedUpdates?.[key], ...change } },
          })} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={onLaunch} disabled={disabled}>{t('performance.hub.launch')}</Button>
        {status.state === 'applied' && <>
          <Button size="sm" variant="ghost" disabled={disabled}
            onClick={() => settings?.externalEditorPath === undefined ? setPicker(true) : void openFile()}>
            {t('performance.editFile')}
          </Button>
          {settings?.externalEditorPath !== undefined && (
            <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setPicker(true)}>
              {t('performance.changeEditor')}
            </Button>
          )}
          {active && !!status.overrideCount && <Button size="sm" variant="ghost" disabled={disabled || choice.resetOverrides}
            onClick={() => onChange({ ...choice, resetOverrides: true })}>
            {t('performance.resetOverrides', { count: status.overrideCount })}
          </Button>}
        </>}
      </div>
      {openError && <p role="alert" className="text-xs text-state-danger">{t('performance.error.editor')}</p>}
      {picker && <EditorPickerModal onClose={() => setPicker(false)} onChoose={path => void openFile(path)} />}
    </div>
  );
}
