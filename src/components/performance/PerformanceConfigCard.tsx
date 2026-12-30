import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { adoptComplockInstall, commitPerformancePlan, previewComplockInstall, removePerformanceConfig, undoLastPerformanceChange } from '../../lib/api';
import { getInstallationScope } from '../../lib/appSettings';
import { canAllow, exactChoice } from '../../lib/performanceSelection';
import { useAppStore } from '../../stores/appStore';
import { componentUpdate, useComplockStore } from '../../stores/complockStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { usePerformanceDraftStore, type PerformanceApplyResult } from '../../stores/performanceDraftStore';
import type { HudOwnership, PerformanceDiagnostic, PerformancePlanPreview, PerformancePresetSummary, PerformanceSetupImport } from '../../types/electron';
import { LoadingState } from '../common/PageComponents';
import { Button, SegmentedControl } from '../common/ui';
import CommunityPresets from './CommunityPresets';
import ComplockTab from './ComplockTab';
import CustomLayers from './CustomLayers';
import GuidedSetup from './GuidedSetup';
import PatchGuardActions, { PatchGuardMessage } from './PatchGuardActions';
import PerformanceHistory from './PerformanceHistory';
import PerformancePlanReviewModal, { TuningFilterModal, UpstreamDiffModal } from './PerformancePlanReviewModal';
import PerformanceShareModal from './PerformanceShareModal';
import { ConfigNotices, PerformanceStatus, SessionNotice } from './PerformanceStatus';
import { Attention } from './PerformanceUI';
import { joined } from './performanceStyles';
import SetupDiagnosticsModal from './SetupDiagnosticsModal';
import {
  choosePreset, goals, guidedChoice, importedDraft, moduleRequest, selectedGoal,
  type EngineChoice, type Goal, type ModuleEdits, type StartingPoint,
} from './performanceDraft';
import { componentName } from './complockMessages';
import { useComplockReview, type CompLockJob } from './useComplockReview';
import { useEngineReview, usePlanPreview } from './usePlanPreview';
import { rememberChoice, usePerformanceSetup } from './usePerformanceSetup';
import { PerformanceToastContext, usePerformanceToast } from './usePerformanceToast';
import { usePresetUpdate } from './usePresetUpdate';

type Section = 'setup' | 'complock' | 'history';
type Dialog = 'shield' | 'diagnostics' | 'share';

export default function PerformanceConfigCard() {
  const scope = useAppStore(s => getInstallationScope(s.settings));
  const toast = usePerformanceToast();
  return <PerformanceToastContext value={toast}><PerformanceHub key={scope} /></PerformanceToastContext>;
}

function PerformanceHub() {
  const { t } = useTranslation();
  const { show, dismiss } = usePerformanceToast();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; dismiss(); };
  }, [dismiss]);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const requested = params.get('tab');
  const tab: Section = requested === 'complock' || requested === 'history' ? requested : 'setup';
  const focused = params.get('module') ?? undefined;
  const selectTab = (value: Section, id?: string) => {
    const query = new URLSearchParams();
    if (value !== 'setup') query.set('tab', value);
    if (id) query.set('module', id);
    navigate({ pathname, search: query.toString() }, { replace: true });
  };
  const settings = useAppStore(s => s.settings);
  const data = usePerformanceSetup();
  const { presets, status, hardware, history, refresh, run } = data;
  const { setup, updates, catalog } = useComplockStore();
  const guard = useGameinfoStore(s => s.gameinfo?.patchGuard);
  const complock = useComplockReview(() => void refresh(), () => selectTab('complock'));
  const engineReview = useEngineReview();
  const [dialog, setDialog] = useState<Dialog>();
  const [start, setStart] = useState<StartingPoint>();
  const [goal, setGoal] = useState<Goal>();
  const [engine, setEngine] = useState<EngineChoice | null>(null);
  const [edits, setEdits] = useState<ModuleEdits>({});
  const applied = status?.state === 'applied' && status.appliedPresetId !== 'complock-only';
  const startingPoint = start ?? (applied || settings?.performanceConfigPresetId ? 'community' : 'guided');
  const active = applied ? presets?.find(p => p.id === status.appliedPresetId) : undefined;
  const selected = active ?? presets?.find(p => p.id === settings?.performanceConfigPresetId)
    ?? presets?.find(p => p.isDefault) ?? presets?.[0];
  const current = useMemo(() => selected ? choosePreset(selected, settings, status ?? null) : null, [selected, settings, status]);
  const guidedDefault = useMemo(() => {
    if (applied || startingPoint !== 'guided') return null;
    const item = presets?.find(p => p.id === goals.higher.preset);
    return item && guidedChoice('higher', choosePreset(item, settings, status ?? null));
  }, [applied, startingPoint, presets, settings, status]);
  const choice = engine ?? guidedDefault ?? current;
  const preset = presets?.find(p => p.id === choice?.presetId);
  const upstream = usePresetUpdate(preset, status);
  const busy = data.busy || complock.busy || upstream.busy || engineReview.busy;
  const editingModules = Object.keys(edits).length > 0;
  const pending = !!engine || editingModules;
  const launchRequested = usePerformanceDraftStore(s => s.pending && !!s.launchRequested);
  useLayoutEffect(() => {
    if (pending || launchRequested) dismiss();
  }, [engine, edits, pending, launchRequested, dismiss]);
  const canReviewUpdate = !editingModules && !status?.canRestoreBackup;
  const reviewUpdate = () => { if (canReviewUpdate) void upstream.open(engine ?? undefined); };
  const preview = usePlanPreview(engine || status?.policyWithheld?.length || preset?.tier !== 'clean' ||
    startingPoint === 'custom' || dialog === 'shield' ? choice : null);
  const installed = setup?.installed ?? [];
  const updateCount = installed.filter(m => m.pauseState !== 'paused-patch' && !m.detected && !m.locallyModified &&
    componentUpdate(m, updates)?.state === 'available').length;
  const paused = setup ? installed.filter(m => m.pauseState === 'paused-patch').map(m => m.componentId)
    : guard?.findings.filter(item => item.paused).map(item => item.componentId) ?? [];
  const activeModules = installed.filter(m => m.enabled && !m.externallyManaged && !m.detected && m.pauseState === 'active').length;
  const moduleUndo = setup?.rollbackHistoryId === (history[0]?.id ?? null) && setup.rollbackId;
  const undoEngine = (id?: string) => void run(() => undoLastPerformanceChange(id)).then(done => {
    if (done) show(t('performance.hub.undone'), { tone: 'success' });
  });
  const undo = () => moduleUndo ? void complock.rollback(moduleUndo) : undoEngine();
  const canUndo = !!moduleUndo || !!history[0]?.canUndo;
  const close = () => setDialog(undefined);
  const discard = () => { dismiss(); setEngine(null); setEdits({}); setGoal(undefined); };
  const label = (id: string) => id === 'complock-only' ? t('performance.share.modulesOnly')
    : presets?.find(p => p.id === id)?.name ?? id;
  const remember = (request: EngineChoice) => {
    const target = presets?.find(p => p.id === request.presetId);
    if (target) void rememberChoice(target, request.version, request.optIns, request.videoVariant)
      .catch(() => show(t('performance.hub.saveFailed'), { tone: 'warning' }));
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
  const changeExact = (exact: boolean) => {
    stage(exact ? exactChoice(choice, preview.current?.heldBack ?? [])
      : { ...choice, safetyShield: true, allowedKeys: [] });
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
  const commit = async (plan: PerformancePlanPreview, request: EngineChoice): Promise<PerformanceApplyResult> => {
    const result = await run(() => commitPerformancePlan(plan.planId));
    if (!mounted.current || getInstallationScope(settings) !== getInstallationScope(useAppStore.getState().settings)) return 'failed';
    engineReview.close();
    upstream.close();
    if (!result || result.state !== 'applied') return 'failed';
    discard();
    remember({ ...request, version: plan.version });
    show(t('performance.switched', { preset: label(plan.presetId) }), { tone: 'success', duration: 8000,
      ...(result.changeId && { actionLabel: t('common.actions.undo'), onAction: () => undoEngine(result.changeId) }) });
    return 'applied';
  };
  const applyExact = (plan: PerformancePlanPreview, request: EngineChoice) => {
    upstream.close();
    return engineReview.prepare(exactChoice(request, plan.heldBack), commit, plan.planId);
  };
  const moduleJob = (config: EngineChoice | null, hudOwnership?: HudOwnership): CompLockJob => ({
    load: () => previewComplockInstall({ ...moduleRequest(edits, config), ...(hudOwnership && { hudOwnership }) }),
    exact: config && config.safetyShield !== false
      ? (plan, hud) => moduleJob(exactChoice(config, plan.heldBack), hud) : undefined,
    after: () => {
      if (config) remember(config);
      discard();
    },
  });
  const actionableSkipped = preview.current?.heldBack.filter(canAllow).length ?? 0;
  const offerExact = !!engine && engine.safetyShield !== false && actionableSkipped > 0;
  const submit = async (action: 'review' | 'apply' | 'enable' | 'exact'): Promise<PerformanceApplyResult> => {
    if (busy || status.canRestoreBackup) return 'failed';
    // The saved preset changes after a commit. Keep the view that initiated it.
    setStart(startingPoint);
    const direct = action !== 'review';
    if (editingModules && setup?.externallyManaged) {
      if (complock.recovery) {
        selectTab('complock');
        return 'failed';
      }
      return complock.prepare({ load: adoptComplockInstall });
    }
    if (action === 'exact') {
      if (!engine || !preview.current || !offerExact) return 'failed';
      if (editingModules) return complock.prepare(moduleJob(exactChoice(engine, preview.current.heldBack)), true);
      return applyExact(preview.current, engine);
    }
    if (editingModules) return complock.prepare(moduleJob(action === 'enable' ? choice : engine), direct);
    return engineReview.prepare(choice, direct ? commit : undefined);
  };
  const repair = () => {
    const layers = { ...current.layers };
    if (layers['textures-memory']) delete layers['textures-memory'];
    const request = { ...current, safetyShield: true, allowDisplayOverrides: false, layers, allowedKeys: [] };
    setEngine(request);
    void engineReview.prepare(request);
  };
  const loadShared = (result: PerformanceSetupImport) => {
    const draft = importedDraft(result);
    setEngine(draft.engine);
    setEdits(draft.edits);
    setGoal(undefined);
    const customized = Object.keys(draft.engine?.layers ?? {}).length || Object.keys(draft.engine?.pinnedUpdates ?? {}).length;
    setStart(customized ? 'custom' : 'community');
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
  // Compare against this release's own defaults. Switching authors alone isn't a gameplay edit.
  const gameplayChanged = engine && !goal &&
    engine.optIns.join() !== choosePreset(preset, settings, status, engine.version).optIns.join();
  const summary = [
    goal && t(`performance.goals.${goal}.title`),
    engine && (engine.version === preset.version ? preset.name
      : t('performance.plan.release', { name: preset.name, version: engine.version })),
    offerExact && t('performance.shield.pending', { count: actionableSkipped }),
    engine && engine.safetyShield === false && t('performance.shield.off'),
    engine?.allowDisplayOverrides && t('performance.hub.displayOverrides'),
    engine && !goal && Object.values(engine.layers ?? {}).includes(false) && t('performance.hub.disabledLayers', {
      count: Object.values(engine.layers ?? {}).filter(value => !value).length,
    }),
    engine?.pinnedUpdates && !!Object.keys(engine.pinnedUpdates).length &&
      t('performance.hub.changedPins', { count: Object.keys(engine.pinnedUpdates).length }),
    engine?.safetyShield !== false && !!engine?.allowedKeys?.length && t('performance.hub.exceptions', { count: engine.allowedKeys.length }),
    gameplayChanged &&
      (engine.optIns.length ? t('performance.hub.gameplay', { count: engine.optIns.length }) : t('performance.hub.gameplayOff')),
    ...Object.keys(edits).map(id => t(edits[id] ? 'performance.hub.add' : 'performance.hub.disable',
      { name: componentName(t, id, catalog, setup) })),
  ].filter(Boolean).join(t('performance.hub.separator'));

  return (
    <section aria-label={t('performance.hub.title')} data-performance-hub="" className="max-w-5xl space-y-4 text-sm text-text-primary">
      <PerformanceStatus hardware={hardware} status={status} label={active?.name ?? preset.name}
        applied={applied} activeModules={activeModules} busy={busy}
        exact={choice.safetyShield === false} skipped={actionableSkipped}
        onToggle={enabled => enabled ? submit('enable') : void run(removePerformanceConfig)}
        onOpen={setDialog} undo={canUndo ? undo : undefined} />
      <ConfigNotices status={status} disabled={busy || pending} onRun={action => void run(action)}
        onRepair={repair} onReapply={() => submit('review')} />
      {upstream.available && (
        <Attention name="upstream" actions={
          <Button variant="update" size="sm" disabled={busy || !canReviewUpdate} onClick={reviewUpdate}>
            {t('performance.update')}
          </Button>
        }>{t(editingModules ? 'performance.hub.finishModules' : 'performance.notice.update')}</Attention>
      )}
      {paused.length > 0 && (
        <Attention warning name="patch" actions={<PatchGuardActions ids={paused} disabled={busy} review={complock} />}>
          <PatchGuardMessage ids={paused} activeModules={activeModules} />
        </Attention>
      )}
      <SessionNotice latest={history[0]} status={status} disabled={busy || pending} undo={undo} />
      <SegmentedControl<Section> variant="underline" panelId="performance-section"
        label={t('performance.hub.sections')} value={tab} onChange={value => selectTab(value)}
        options={[
          { value: 'setup', label: t('performance.hub.setup') },
          { value: 'complock', label: tabLabel(t('performance.hub.complock'), updateCount + paused.length) },
          { value: 'history', label: t('performance.hub.history') },
        ]} />
      <div role="tabpanel" id="performance-section" aria-labelledby={`performance-section-tab-${tab}`}
        className={pending ? '[&_button]:scroll-mb-32 [&_input]:scroll-mb-32 [&_select]:scroll-mb-32 [&_a]:scroll-mb-32 [&_figure]:scroll-mb-32 [&_li]:scroll-mb-32' : undefined}>
        {tab === 'setup' && (
          <div className="space-y-4" data-performance-view="setup">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-medium">{t(startingPoint === 'custom' ? 'performance.hub.customSettings' : 'performance.hub.start')}</h3>
                {startingPoint === 'custom' && <p className="mt-1 text-xs text-text-secondary">
                  {t('performance.hub.editing', { name: preset.name })}
                </p>}
              </div>
              <SegmentedControl<StartingPoint> variant="joined" size="sm" className={joined} panelId="performance-start"
                label={t('performance.hub.start')} value={startingPoint} onChange={value => { dismiss(); setStart(value); }}
                options={(['guided', 'community', 'custom'] as const).map(value =>
                  ({ value, label: t(`performance.hub.${value}`) }))} />
            </div>
            <div role="tabpanel" id="performance-start" data-start={startingPoint}
              aria-labelledby={`performance-start-tab-${startingPoint}`}>
              {startingPoint === 'guided' && <GuidedSetup presets={presets} applied={applied && !engine} disabled={busy} selected={goal ?? selectedGoal(choice)}
                onStart={!applied && !pending && !status.canRestoreBackup && status.state !== 'error' ? submit : undefined}
                edits={edits} onGoal={selectGoal} onEdits={next => {
                  if (!applied && !engine) {
                    setGoal(selectedGoal(choice));
                    setEngine(choice);
                  }
                  setEdits(next);
                }} />}
              {startingPoint === 'community' && <CommunityPresets presets={presets} preset={preset} choice={choice}
                release={release} status={status} disabled={busy} latest={canReviewUpdate ? upstream.latest : null}
                onCheck={() => void upstream.check()} onReview={reviewUpdate} onChange={stage} onExactChange={changeExact}
                tuningBusy={preview.busy}
                onPick={selectPreset} onComplock={() => selectTab('complock', 'gameinfo')} />}
              {startingPoint === 'custom' && <CustomLayers choice={choice} preview={preview} release={release} status={status}
                draft={!!engine} disabled={busy} onChange={stage} onLaunch={() => void data.launch()} />}
            </div>
          </div>
        )}
        {tab === 'complock' && <ComplockTab key={focused} review={complock} focused={focused} disabled={busy}
          edits={edits} setEdits={setEdits} vram={hardware?.gpu.vramMB} onChanged={() => void refresh()} />}
        {tab === 'history' && <PerformanceHistory entries={history} disabled={busy} undo={canUndo ? undo : undefined}
          onRun={action => void run(action)} onLaunch={() => void data.launch()} label={label} onRefresh={() => void refresh()} />}
      </div>
      {pending && <PendingChanges summary={summary} busy={busy} canApply={!busy && !status.canRestoreBackup}
        offerExact={offerExact} discard={discard} submit={submit} />}
      {engineReview.review && <PerformancePlanReviewModal preview={engineReview.review} label={label(engineReview.review.request.presetId)}
        loading={engineReview.busy} busy={data.busy} onClose={engineReview.close} onCommit={commit}
        onPreview={request => void engineReview.prepare(request)} onExact={applyExact} />}
      {dialog === 'shield' && <TuningFilterModal choice={choice} preview={preview} onClose={close}
        onStage={stage} onExactChange={changeExact} />}
      {dialog === 'diagnostics' && <SetupDiagnosticsModal onClose={close} onReview={goToFinding} />}
      {dialog === 'share' && <PerformanceShareModal onClose={close} onLoad={loadShared} label={label} pending={pending} />}
      {upstream.review && <UpstreamDiffModal diff={upstream.review} busy={data.busy} onClose={upstream.close}
        onCommit={plan => void commit(plan, choice)}
        onExact={plan => applyExact(plan, { ...choice, version: plan.version, allowedKeys: [], allowDisplayOverrides: false })} />}
      {complock.dialog}
    </section>
  );
}

function PendingChanges({ summary, busy, canApply, offerExact, discard, submit }: {
  summary: string;
  busy: boolean;
  canApply: boolean;
  offerExact: boolean;
  discard: () => void;
  submit: (action: 'review' | 'apply' | 'exact') => Promise<PerformanceApplyResult>;
}) {
  const { t } = useTranslation();
  const apply = () => submit('apply');
  useLayoutEffect(() => {
    usePerformanceDraftStore.setState({ pending: true, summary, busy, canApply, apply, discard });
  });
  useLayoutEffect(() => () => {
    usePerformanceDraftStore.setState({ pending: false }, true);
  }, []);
  return (
    <div data-performance-pending=""
      className="sticky bottom-0 z-30 flex flex-wrap items-center justify-between gap-3 rounded-sm border border-accent/45 bg-bg-secondary p-4 [anchor-name:--sticky-page-actions]">
      <div className="min-w-0 flex-1 basis-64" aria-live="polite">
        <p className="font-medium">{t('performance.hub.pending')}</p>
        <p className="mt-1 line-clamp-2 break-words text-xs text-text-secondary tabular-nums" title={summary}>{summary}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" disabled={busy} onClick={discard}>{t('performance.hub.discard')}</Button>
        <Button data-performance-review="" variant="secondary" disabled={!canApply}
          onClick={() => submit('review')}>{t('performance.hub.review')}</Button>
        <div className="flex flex-wrap gap-2">
          {offerExact && <Button data-performance-apply-exact="" variant="secondary" disabled={!canApply}
            onClick={() => submit('exact')}>{t('performance.plan.applyExactShort')}</Button>}
          <Button data-performance-apply="" disabled={!canApply}
            onClick={apply}>{t(offerExact ? 'performance.plan.applyTuned' : 'performance.plan.apply')}</Button>
        </div>
      </div>
    </div>
  );
}
