import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { previewComplockInstall } from '../../lib/api';
import { getInstallationScope } from '../../lib/appSettings';
import { useAppStore } from '../../stores/appStore';
import { useComplockStore } from '../../stores/complockStore';
import type { PerformanceDiagnostic, PerformanceSetupImport } from '../../types/electron';
import { useContentFilter } from '../common/contentFilter';
import { LoadingState } from '../common/PageComponents';
import { Button, Card, Toggle } from '../common/ui';
import ComplockCard from './ComplockCard';
import CustomLayers from './CustomLayers';
import PCAdaptation from './PCAdaptation';
import PerformanceHistory from './PerformanceHistory';
import { ConfigNotices, Hardware, MaintenanceNotice, SessionNotice, VideoNotice } from './PerformanceStatus';
import { Notice } from './PerformanceUI';
import PresetGrid from './PresetGrid';
import { PresetOptions, PresetSource } from './PresetOptions';
import SetupDiagnostics from './SetupDiagnostics';
import ShareSetup from './ShareSetup';
import UpstreamNotice from './UpstreamNotice';
import { choosePreset, importedSetup, selectedPreset } from './performanceChoices';
import { quietFocus, tuningSwitch } from './performanceStyles';
import { useComplockReview } from './useComplockReview';
import { usePerformanceSetup } from './usePerformanceSetup';
import { PerformanceToastContext, usePerformanceToast } from './usePerformanceToast';
import { usePlanPreview } from './usePlanPreview';
import { usePresetActions } from './usePresetActions';
import { usePresetUpdate } from './usePresetUpdate';

export default function PerformanceConfigCard() {
  const scope = useAppStore(s => getInstallationScope(s.settings));
  const toast = usePerformanceToast();
  return <PerformanceToastContext value={toast}><PerformanceHub key={scope} /></PerformanceToastContext>;
}

const advancedTargets = ['tools', 'layers', 'pins', 'share', 'history', 'guard', 'recovery'];

function focusControl(selector: string) {
  const element = document.querySelector<HTMLElement>(selector);
  element?.focus({ preventScroll: true });
  element?.scrollIntoView?.({ block: 'center' });
}

function PerformanceHub() {
  const { t } = useTranslation();
  const { key, search } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const filter = useContentFilter().childrenFilter;
  const target = filter && [...filter.matches].find(id => id.startsWith('settings-performance-'))?.slice('settings-performance-'.length);
  const historyLink = !target && params.get('tab') === 'history';
  const focused = target ? undefined : params.get('module') ?? undefined;
  const destination = key + (target ?? '');
  const [panel, setPanel] = useState<{ destination: string; open: boolean }>();
  const [focus, setFocus] = useState<{ selector: string }>();
  const advanced = panel?.destination === destination ? panel.open : historyLink || !!target && advancedTargets.includes(target);
  const setOpen = (open: boolean) => setPanel({ destination, open });
  const settings = useAppStore(s => s.settings);
  const setup = useComplockStore(s => s.setup);
  const data = usePerformanceSetup();
  const { status, presets, history, refresh, run } = data;
  const actions = usePresetActions(data);
  const [clothConflict, setClothConflict] = useState<number>();
  const review = useComplockReview(refresh, () => setClothConflict(data.revision));
  const selected = status && presets && selectedPreset(presets, settings, status);
  const verified = useMemo(() => selected && status ? choosePreset(selected, settings, status) : null, [selected, settings, status]);
  // Reflect the latest click immediately. Only verified state feeds the planner.
  const choice = verified && data.pending.reduce((base, job) => job.project?.(base) ?? base, verified);
  const preset = presets?.find(item => item.id === choice?.presetId);
  const upstream = usePresetUpdate(preset, status);
  const preview = usePlanPreview(status?.canRestoreBackup || status?.state === 'error' ? null : verified);
  const ready = !!preset && !!status;
  useEffect(() => {
    if (!historyLink || !ready) return;
    focusControl('#settings-performance-recovery');
  }, [historyLink, key, ready]);
  useEffect(() => {
    if (focus) focusControl(focus.selector);
  }, [focus]);

  if (!presets || !status) return <LoadingState />;
  if (!preset || !choice) return (
    <Notice warning actions={<Button variant="secondary" onClick={() => void refresh()}>{t('common.actions.retry')}</Button>}>
      {t('performance.statusReadError')}
    </Notice>
  );
  const active = data.pending.reduce((on, job) => job.key === 'remove' ? false : !!job.project || on,
    status.state === 'applied' && status.appliedPresetId !== 'complock-only');
  const release = (active && status.appliedPresetId === preset.id && status.appliedRelease)
    || preset.versions.find(v => v.version === choice.version) || preset.versions[0];
  const disabled = !!status.canRestoreBackup || status.state === 'error';
  const busy = data.busy || review.busy;
  const rollback = setup?.rollbackHistoryId === (history[0]?.id ?? null) && setup.rollbackId;
  const undo = rollback ? () => void review.rollback(rollback) : history[0]?.canUndo ? () => void actions.undo() : undefined;
  const showSettings = (cloth = false) => {
    setOpen(true);
    setFocus({ selector: cloth && status.pinnedConvars?.cloth_update?.enabled
      ? '[data-convar-pin="cloth_update"] input' : cloth
        ? '[data-layer="particles-physics"] input' : '#settings-performance-layers' });
  };
  const goToFinding = (item: PerformanceDiagnostic) => {
    if (item.action === 'inspect-overlap' && item.componentId) {
      navigate('/settings/performance?tab=complock&module=' + encodeURIComponent(item.componentId));
    } else if (item.action === 'review-companion') {
      useAppStore.getState().setBrowseUi({
        section: 'Mod', search: t('performance.check.lightFix'), submitter: undefined,
        heroCategoryId: 'all', onlyNsfw: false,
      });
      navigate('/browse');
    } else showSettings();
  };
  const applyShared = (result: PerformanceSetupImport) => {
    const { selections, engine } = importedSetup(result);
    if (!selections.length) {
      if (engine) void actions.change(() => engine, 'share');
      return;
    }
    void review.prepare({
      load: () => previewComplockInstall({ selections, ...(engine && { performance: engine }) }),
      after: engine ? () => actions.remember(engine) : undefined,
    }, true);
  };
  const reviewUpdate = () => {
    void upstream.open(choice).then(() => setFocus({ selector: '[data-attention="upstream"] button' }));
  };
  const manualUpdate = advanced && upstream.manual;
  const updateNotice = !disabled && <UpstreamNotice upstream={upstream} disabled={busy} onReview={reviewUpdate}
    onUpdate={plan => {
      upstream.close();
      void actions.update(async () => plan ?? (await upstream.load(choice))?.preview, choice);
    }} />;
  return (
    <div className="space-y-6" data-performance-hub="">
      <Card title={t('performance.presetsLabel')} description={t('performance.description')} accentEdge="none"
        contentClassName="p-0!" action={
          <div className="flex items-center gap-2" data-performance-status={active ? 'active' : 'inactive'}>
            {data.busy && <Loader2 aria-hidden className="size-3.5 text-text-secondary motion-safe:animate-spin" />}
            <Toggle checked={active} aria-label={t('performance.presetsLabel')} label={t(active ? 'performance.on' : 'performance.off')}
              disabled={disabled} className={`${tuningSwitch} flex-row-reverse items-center!`}
              onChange={on => on ? void actions.pick(preset) : void actions.remove()} />
          </div>
        }>
        <ConfigNotices status={status} disabled={busy} onRetry={() => void refresh()} onRun={action => void run(action)} />
        {!disabled && <>
          {!manualUpdate && updateNotice}
          <VideoNotice status={status} disabled={busy} onReapply={() => void actions.change(base => base)} />
          <SetupDiagnostics items={data.diagnostics} onReview={goToFinding} inspect={data.inspect} searching={target === 'diagnostics'} />
        </>}
        <PresetGrid presets={presets} selected={preset.id} active={active} disabled={disabled} pending={data.pending.map(job => job.key)}
          onPick={actions.pick} />
        <PCAdaptation choice={choice} plan={verified?.presetId === choice.presetId ? preview.current : undefined}
          disabled={disabled} onChange={actions.change} />
        <div className="border-t border-hl/5">
          <button type="button" data-performance-advanced="" aria-expanded={advanced} aria-controls="performance-advanced"
            id="settings-performance-tools" onClick={() => setOpen(!advanced)}
            className={`${quietFocus} flex w-full cursor-pointer items-center gap-2 px-5 py-3 text-left text-sm text-text-secondary hover:bg-hl/5 hover:text-text-primary focus-visible:ring-inset`}>
            <ChevronRight aria-hidden className={`size-4 ${advanced ? 'rotate-90' : ''}`} />{t('performance.advanced')}
          </button>
          <div id="performance-advanced" hidden={!advanced} className="@container">
            {advanced && <>
              <div className="space-y-3 px-5 pb-4">
                <Hardware hardware={data.hardware} />
                <PresetOptions choice={choice} status={status} preset={preset} release={release} upstream={upstream}
                  onPick={actions.pick} onChange={actions.change} onReview={reviewUpdate} disabled={disabled} />
              </div>
              {manualUpdate && updateNotice}
              {!upstream.available && !disabled && <MaintenanceNotice status={status} disabled={busy}
                onReapply={() => void actions.change(base => base)} />}
              <CustomLayers choice={choice} status={status} release={release} preview={preview} disabled={disabled}
                onChange={actions.change} />
              <ShareSetup revision={data.revision} label={actions.label} onApply={applyShared} disabled={busy || disabled} />
              {undo && <SessionNotice latest={history[0]} status={status} disabled={busy} undo={undo} />}
              <PerformanceHistory entries={history} disabled={busy} undo={undo} label={actions.label}
                onRun={action => void run(action)} onLaunch={() => void data.launch()} onRefresh={() => void refresh()} />
              <PresetSource preset={preset} release={release} />
            </>}
          </div>
        </div>
      </Card>
      <ComplockCard key={key} review={review} focused={focused} showCatalog={target === 'import' || target === 'complock'}
        scrollToSection={!target && params.get('tab') === 'complock'} vram={data.hardware?.gpu.vramMB}
        onFixCloth={clothConflict === data.revision ? () => showSettings(true) : undefined} />
      {review.dialog}
    </div>
  );
}
