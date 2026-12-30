import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { commitPerformancePlan, previewComplockInstall, removePerformanceConfig, undoLastPerformanceChange } from '../../lib/api';
import { getInstallationScope } from '../../lib/appSettings';
import { useAppStore } from '../../stores/appStore';
import { componentUpdate, useComplockStore } from '../../stores/complockStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { showToast } from '../../stores/toastStore';
import type { PerformanceDiagnostic, PerformancePlanPreview, PerformancePresetSummary, PerformanceSetupImport } from '../../types/electron';
import { LoadingState } from '../common/PageComponents';
import { Button, SegmentedControl } from '../common/ui';
import CommunityPresets from './CommunityPresets';
import ComplockTab from './ComplockTab';
import CustomLayers from './CustomLayers';
import GuidedSetup from './GuidedSetup';
import PatchGuardActions from './PatchGuardActions';
import PerformanceHistory from './PerformanceHistory';
import PerformancePlanReviewModal, { SafetyShieldModal, UpstreamDiffModal } from './PerformancePlanReviewModal';
import PerformanceShareModal from './PerformanceShareModal';
import { ConfigNotices, PerformanceStatus, SessionNotice } from './PerformanceStatus';
import { Attention } from './PerformanceUI';
import { joined, panel } from './performanceStyles';
import SetupDiagnosticsModal from './SetupDiagnosticsModal';
import {
  choosePreset, goals, guidedChoice, importedDraft, moduleRequest, type EngineChoice, type Goal, type ModuleEdits, type StartingPoint,
} from './performanceDraft';
import { useComplockReview } from './useComplockReview';
import { rememberChoice, usePerformanceSetup } from './usePerformanceSetup';
import { usePresetUpdate } from './usePresetUpdate';

type Section = 'setup' | 'complock' | 'history';
type Dialog = 'plan' | 'shield' | 'diagnostics' | 'share';

export default function PerformanceConfigCard() {
  const scope = useAppStore(s => getInstallationScope(s.settings));
  return <PerformanceHub key={scope} />;
}

function PerformanceHub() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const requested = params.get('tab');
  const tab: Section = requested === 'complock' || requested === 'history' ? requested : 'setup';
  const focused = params.get('module') ?? undefined;
  const settings = useAppStore(s => s.settings);
  const data = usePerformanceSetup();
  const { presets, status, hardware, history, refresh, run } = data;
  const { setup, updates } = useComplockStore();
  const guard = useGameinfoStore(s => s.gameinfo?.patchGuard);
  const complock = useComplockReview(() => void refresh());
  const [dialog, setDialog] = useState<Dialog>();
  const [start, setStart] = useState<StartingPoint>();
  const [goal, setGoal] = useState<Goal>();
  const [engine, setEngine] = useState<EngineChoice | null>(null);
  const [edits, setEdits] = useState<ModuleEdits>({});
  const applied = status?.state === 'applied' && status.appliedPresetId !== 'complock-only';
  const active = applied ? presets?.find(p => p.id === status.appliedPresetId) : undefined;
  const selected = active ?? presets?.find(p => p.id === settings?.performanceConfigPresetId)
    ?? presets?.find(p => p.isDefault) ?? presets?.[0];
  const current = useMemo(() => selected ? choosePreset(selected, settings, status ?? null) : null, [selected, settings, status]);
  const choice = engine ?? current;
  const preset = presets?.find(p => p.id === choice?.presetId);
  const upstream = usePresetUpdate(preset, status);
  const busy = data.busy || complock.busy || upstream.busy;
  const editingModules = Object.keys(edits).length > 0;
  const pending = !!engine || editingModules;
  const canReviewUpdate = !editingModules && !status?.canRestoreBackup;
  const reviewUpdate = () => { if (canReviewUpdate) void upstream.open(engine ?? undefined); };
  const startingPoint = start ?? (applied || settings?.performanceConfigPresetId ? 'community' : 'guided');
  const selectTab = (value: Section, id?: string) => {
    const query = new URLSearchParams();
    if (value !== 'setup') query.set('tab', value);
    if (id) query.set('module', id);
    navigate({ pathname, search: query.toString() }, { replace: true });
  };
  const installed = setup?.installed ?? [];
  const updateCount = installed.filter(m => !m.detected && !m.locallyModified && componentUpdate(m, updates)?.state === 'available').length;
  const paused = setup ? installed.filter(m => m.pauseState === 'paused-patch').map(m => m.componentId)
    : guard?.findings.filter(item => item.paused).map(item => item.componentId) ?? [];
  const activeModules = installed.filter(m => m.enabled && !m.externallyManaged && !m.detected && m.pauseState === 'active').length;
  const undo = () => void run(undoLastPerformanceChange);
  const canUndo = history.length > 0 && history[0].canUndo !== false;
  const close = () => setDialog(undefined);
  const discard = () => { setEngine(null); setEdits({}); setGoal(undefined); };
  const label = (id: string) => id === 'complock-only' ? t('performance.share.modulesOnly')
    : presets?.find(p => p.id === id)?.name ?? id;
  const remember = (request: EngineChoice) => {
    const target = presets?.find(p => p.id === request.presetId);
    if (target) void rememberChoice(target, request.version, request.optIns, request.videoVariant)
      .catch(() => showToast(t('performance.hub.saveFailed'), { tone: 'warning' }));
  };

  if (!presets || !status) return <LoadingState />;
  if (!preset || !choice || !current) return (
    <Attention warning actions={<Button variant="secondary" onClick={() => void refresh()}>{t('common.actions.retry')}</Button>}>
      {t('performance.statusReadError')}
    </Attention>
  );
  const release = (status.appliedPresetId === preset.id && status.appliedVersion === choice.version && status.appliedRelease)
    || preset.versions.find(v => v.version === choice.version) || preset.versions[0];
  const stage = (next: EngineChoice) => {
    setEngine(next);
    setGoal(undefined);
  };
  const selectPreset = (item: PerformancePresetSummary, version?: string) => {
    const next = choosePreset(item, settings, status, version);
    stage({ ...next, pinnedUpdates: engine?.pinnedUpdates });
  };
  const selectGoal = (value: Goal) => {
    const item = presets.find(p => p.id === goals[value].preset) ?? preset;
    setGoal(value);
    setEngine({ ...guidedChoice(value, choosePreset(item, settings, status)), pinnedUpdates: engine?.pinnedUpdates });
  };
  const review = (enable = false) => {
    if (!editingModules) { setDialog('plan'); return; }
    const config = enable ? choice : engine;
    const request = moduleRequest(edits, config);
    void complock.prepare({
      load: () => previewComplockInstall(request),
      after: () => {
        if (config) remember(config);
        discard();
      },
    });
  };
  const commit = async (plan: PerformancePlanPreview, request: EngineChoice) => {
    const done = await run(() => commitPerformancePlan(plan.planId));
    close();
    upstream.close();
    if (!done) return;
    discard();
    remember({ ...request, version: plan.version });
    showToast(t('performance.switched', { preset: label(plan.presetId) }), { tone: 'success',
      actionLabel: t('common.actions.undo'), onAction: undo });
  };
  const repair = () => {
    const layers = { ...current.layers };
    if (layers['textures-memory']) delete layers['textures-memory'];
    setEngine({ ...current, safetyShield: true, allowDisplayOverrides: false, layers, allowedKeys: [] });
    setDialog('plan');
  };
  const loadShared = (result: PerformanceSetupImport) => {
    const draft = importedDraft(result);
    setEngine(draft.engine);
    setEdits(draft.edits);
    setGoal(undefined);
    setStart('custom');
    selectTab(draft.engine ? 'setup' : 'complock');
    close();
  };
  const goToFinding = (item: PerformanceDiagnostic) => {
    close();
    if (item.action === 'inspect-overlap') selectTab('complock', item.componentId);
    else if (item.action === 'review-companion') {
      useAppStore.getState().setBrowseUi({
        section: 'Mod', search: t('performance.check.lightFix'), submitter: undefined,
        heroCategoryId: 'all', categoryId: 'all', onlyNsfw: false,
      });
      navigate('/browse');
    }
    else {
      selectTab('setup');
      setStart('custom');
      if (item.action === 'review-setting') setDialog('shield');
    }
  };
  const tabLabel = (text: string, count: number) => <>
    {text}{count > 0 && <span className="rounded-full bg-hl/10 px-1.5 text-2xs tabular-nums">{count}</span>}
  </>;
  const summary = [
    goal && t(`performance.goals.${goal}.title`),
    engine && t('performance.plan.release', { name: preset.name, version: engine.version }),
    engine && engine.safetyShield === false && t('performance.hub.unprotected'),
    engine?.allowDisplayOverrides && t('performance.hub.displayOverrides'),
    engine && Object.values(engine.layers ?? {}).includes(false) && t('performance.hub.disabledLayers', {
      count: Object.values(engine.layers ?? {}).filter(value => !value).length,
    }),
    engine?.pinnedUpdates && !!Object.keys(engine.pinnedUpdates).length &&
      t('performance.hub.changedPins', { count: Object.keys(engine.pinnedUpdates).length }),
    !!engine?.allowedKeys?.length && t('performance.hub.exceptions', { count: engine.allowedKeys.length }),
    engine && engine.optIns.join() !== current.optIns.join() && t('performance.hub.gameplay', { count: engine.optIns.length }),
    ...Object.keys(edits).map(id => t(edits[id] ? 'performance.hub.add' : 'performance.hub.disable',
      { name: useComplockStore.getState().catalog?.components.find(item => item.id === id)?.title ?? id })),
  ].filter(Boolean).join(t('performance.hub.separator'));

  return (
    <section aria-label={t('performance.hub.title')} data-performance-hub="" className="max-w-5xl space-y-4 text-sm text-text-primary">
      <PerformanceStatus hardware={hardware} status={status} label={active?.name ?? preset.name}
        applied={applied} activeModules={activeModules} busy={busy}
        onToggle={enabled => enabled ? review(true) : void run(removePerformanceConfig)}
        onOpen={setDialog} undo={canUndo ? undo : undefined} />
      <ConfigNotices status={status} disabled={busy || pending} onRun={action => void run(action)}
        onRepair={repair} onReapply={() => setDialog('plan')} />
      {upstream.available && (
        <Attention name="upstream" actions={
          <Button variant="update" size="sm" disabled={busy || !canReviewUpdate} onClick={reviewUpdate}>
            {t('performance.update')}
          </Button>
        }>{t(editingModules ? 'performance.hub.finishModules' : 'performance.notice.update')}</Attention>
      )}
      {paused.length > 0 && (
        <Attention warning name="patch" actions={<PatchGuardActions ids={paused} disabled={busy} review={complock}
          onReview={() => selectTab('complock', paused[0])} />}>
          {t('performance.patch.paused', { count: paused.length })}{' '}
          {t('performance.hub.modules', { count: activeModules })}
        </Attention>
      )}
      <SessionNotice latest={history[0]} status={status} disabled={busy || pending} undo={undo} />
      <SegmentedControl<Section> variant="joined" className={joined} size="sm" panelId="performance-section"
        label={t('performance.hub.sections')} value={tab} onChange={value => selectTab(value)}
        options={[
          { value: 'setup', label: t('performance.hub.setup') },
          { value: 'complock', label: tabLabel(t('performance.hub.complock'), updateCount) },
          { value: 'history', label: tabLabel(t('performance.hub.history'), paused.length) },
        ]} />
      <div role="tabpanel" id="performance-section" aria-labelledby={`performance-section-tab-${tab}`}
        className={pending ? '[&_button]:scroll-mb-32 [&_input]:scroll-mb-32 [&_select]:scroll-mb-32 [&_a]:scroll-mb-32' : undefined}>
        {tab === 'setup' && (
          <div className="space-y-4" data-performance-view="setup">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-base font-medium">{t('performance.hub.start')}</h3>
              <SegmentedControl<StartingPoint> variant="joined" size="sm" className={joined} panelId="performance-start"
                label={t('performance.hub.start')} value={startingPoint} onChange={setStart}
                options={(['guided', 'community', 'custom'] as const).map(value =>
                  ({ value, label: t(`performance.hub.${value}`) }))} />
            </div>
            <div role="tabpanel" id="performance-start" data-start={startingPoint}
              aria-labelledby={`performance-start-tab-${startingPoint}`}>
              {startingPoint === 'guided' && <GuidedSetup applied={applied} disabled={busy} selected={goal}
                edits={edits} onGoal={selectGoal} onEdits={setEdits} />}
              {startingPoint === 'community' && <CommunityPresets presets={presets} preset={preset} choice={choice}
                release={release} status={status} disabled={busy} latest={canReviewUpdate ? upstream.latest : null}
                onCheck={() => void upstream.check()} onReview={reviewUpdate} onChange={stage}
                onPick={selectPreset} onComplock={() => selectTab('complock', 'gameinfo')} />}
              {startingPoint === 'custom' && <CustomLayers choice={choice} release={release} status={status}
                disabled={busy} onChange={stage} onLaunch={() => void data.launch()} />}
            </div>
          </div>
        )}
        {tab === 'complock' && <ComplockTab key={focused} review={complock} focused={focused} disabled={busy}
          edits={edits} setEdits={setEdits} vram={hardware?.gpu.vramMB} onChanged={() => void refresh()} />}
        {tab === 'history' && <PerformanceHistory entries={history} disabled={busy}
          onRun={action => void run(action)} onLaunch={() => void data.launch()} label={label} onRefresh={() => void refresh()} />}
      </div>
      {pending && <div data-performance-pending=""
        className={`${panel} sticky bottom-0 z-30 flex flex-wrap items-center justify-between gap-3 p-4`}>
        <div className="min-w-0 flex-1 basis-52" aria-live="polite">
          <p className="font-medium">{t('performance.hub.pending')}</p>
          <p className="mt-1 truncate text-xs text-text-secondary tabular-nums" title={summary}>{summary}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" disabled={busy} onClick={discard}>{t('performance.hub.discard')}</Button>
          <Button disabled={busy || !!status.canRestoreBackup} onClick={() => review()}>{t('performance.hub.review')}</Button>
        </div>
      </div>}
      {dialog === 'plan' && <PerformancePlanReviewModal choice={choice} label={preset.name}
        busy={data.busy} onClose={close} onCommit={(plan, request) => void commit(plan, request)} />}
      {dialog === 'shield' && <SafetyShieldModal choice={choice} onClose={close}
        onStage={request => { stage(request); close(); }} />}
      {dialog === 'diagnostics' && <SetupDiagnosticsModal onClose={close} onReview={goToFinding} />}
      {dialog === 'share' && <PerformanceShareModal onClose={close} onLoad={loadShared} label={label} pending={pending} />}
      {upstream.review && <UpstreamDiffModal diff={upstream.review} busy={data.busy} onClose={upstream.close}
        onCommit={plan => void commit(plan, choice)} />}
      {complock.dialog}
    </section>
  );
}
