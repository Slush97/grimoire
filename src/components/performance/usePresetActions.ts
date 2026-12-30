import { useTranslation } from 'react-i18next';
import {
  commitPerformancePlan, getPerformanceConfigStatus, previewExactPerformancePlan,
  previewPerformancePlan, removePerformanceConfig, undoLastPerformanceChange,
} from '../../lib/api';
import { performanceScope } from '../../lib/performanceWrites';
import { showToast } from '../../stores/toastStore';
import { useAppStore } from '../../stores/appStore';
import type { PerformanceConfigStatus, PerformancePlanPreview, PerformancePresetSummary } from '../../types/electron';
import { choosePreset, selectedPreset, type EngineChoice, type EngineEdit } from './performanceChoices';
import { rememberChoice, type usePerformanceSetup } from './usePerformanceSetup';
import { usePerformanceToast } from './usePerformanceToast';
import { previewError } from './usePlanPreview';

export function usePresetActions(data: ReturnType<typeof usePerformanceSetup>) {
  const { t } = useTranslation();
  const { show, dismiss } = usePerformanceToast();
  const scope = performanceScope();
  const { presets = [], run } = data;
  const label = (id: string) => id === 'complock-only' ? t('performance.share.modulesOnly')
    : presets.find(p => p.id === id)?.name ?? id;
  const undo = (id?: string) => run(() => undoLastPerformanceChange(id), 'undo',
    () => show(t('performance.hub.undone'), { tone: 'success' }));

  const success = (result: PerformanceConfigStatus) => {
    const id = result.changeId;
    const name = result.state === 'applied' && result.appliedPresetId !== 'complock-only' && result.appliedPresetId;
    show(name ? t('performance.switched', { preset: label(name) }) : t('performance.removed'), {
      tone: 'success', duration: 8000,
      ...(id && { actionLabel: t('common.actions.undo'), onAction: () => void undo(id) }),
    });
  };

  const remember = async (request: EngineChoice) => {
    const preset = presets.find(p => p.id === request.presetId);
    if (!preset || scope !== performanceScope()) return;
    try {
      await rememberChoice(preset, request.version, request.optIns, request.videoVariant);
    } catch {
      // The file and its Undo are already durable even if preferences failed.
      showToast(t('performance.hub.saveFailed'), { tone: 'warning' });
    }
  };

  const commit = async (plan: PerformancePlanPreview, request: EngineChoice) => {
    if (scope !== performanceScope()) return;
    if (plan.blockers?.length) throw new Error(`performance.warning.${plan.blockers[0]}`);
    const result = await commitPerformancePlan(plan.planId);
    if (scope !== performanceScope() || result.state !== 'applied') return result;
    await remember({ ...request, version: plan.version });
    return result;
  };

  // Rebase each click on the verified state left by its predecessor. In
  // particular, two layer clicks must not overwrite each other's choices.
  const change = (edit: EngineEdit, key = 'edit', pick?: PerformancePresetSummary, version?: string) => {
    dismiss();
    const settingsAtClick = useAppStore.getState().settings;
    const project = pick ? () => choosePreset(pick, settingsAtClick, data.status ?? null, version) : edit;
    return run(async () => {
      const status = await getPerformanceConfigStatus();
      if (scope !== performanceScope()) return;
      if (status.canRestoreBackup) throw new Error('performance.error.recovery');
      if (status.state === 'error') return status;
      const settings = useAppStore.getState().settings;
      const target = pick ?? selectedPreset(presets, settings, status);
      if (!target) throw new Error('performance.statusReadError');
      if (pick && status.state === 'applied' && status.appliedPresetId === pick.id &&
          (!version || version === status.appliedVersion)) return;
      const current = choosePreset(target, settings, status, version);
      const next = edit(current);
      let plan: PerformancePlanPreview;
      try {
        // Derive hardware exceptions from this exact source, never the counts
        // from a previous preview. Display consent is a separate planner input.
        const exact = next.safetyShield === false;
        plan = await previewPerformancePlan(exact ? { ...next, safetyShield: true, allowedKeys: [] } : next);
        if (exact && !plan.blockers?.length && scope === performanceScope()) {
          plan = await previewExactPerformancePlan(plan.planId);
        }
      } catch (error) { throw new Error(previewError(error), { cause: error }); }
      return commit(plan, next);
    }, key, success, project);
  };
  const pick = (preset: PerformancePresetSummary, version?: string) => change(current => current, preset.id, preset, version);
  const remove = () => run(async () => {
    const status = await getPerformanceConfigStatus();
    if (scope !== performanceScope()) return;
    if (status.canRestoreBackup) throw new Error('performance.error.recovery');
    if (status.state === 'error') return status;
    if (status.state !== 'applied' || status.appliedPresetId === 'complock-only') return;
    const settings = useAppStore.getState().settings;
    const preset = presets.find(item => item.id === status.appliedPresetId);
    const result = await removePerformanceConfig();
    if (preset && result.state !== 'error' && preset.id !== settings?.performanceConfigPresetId) {
      await remember(choosePreset(preset, settings, status));
    }
    return result;
  }, 'remove', success);
  const update = (load: () => Promise<PerformancePlanPreview | undefined | null>, request: EngineChoice) =>
    run(async () => {
      const plan = await load();
      if (plan) return commit(plan, request);
    }, 'update', success);
  return { label, undo, remember, change, pick, remove, update };
}
