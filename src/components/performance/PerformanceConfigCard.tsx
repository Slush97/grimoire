import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { adoptComplockInstall, commitPerformancePlan, previewComplockInstall, removePerformanceConfig, undoLastPerformanceChange } from '../../lib/api';
import { getInstallationScope } from '../../lib/appSettings';
import { canAllow, exactChoice } from '../../lib/performanceSelection';
import { useAppStore } from '../../stores/appStore';
import { useComplockStore } from '../../stores/complockStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { usePerformanceDraftStore, type PerformanceApplyResult } from '../../stores/performanceDraftStore';
import type { HudOwnership, PerformanceDiagnostic, PerformancePlanPreview, PerformancePresetSummary, PerformanceSetupImport } from '../../types/electron';
import { useContentFilter } from '../common/contentFilter';
import { LoadingState } from '../common/PageComponents';
import { Button, SegmentedControl } from '../common/ui';
import CommunityPresets from './CommunityPresets';
import ComplockTab from './ComplockTab';
import CustomLayers from './CustomLayers';
import FeaturedPresets from './FeaturedPresets';
import SetupTools from './SetupTools';
import PendingChanges from './PendingChanges';
import PatchGuardActions, { PatchGuardMessage } from './PatchGuardActions';
import PerformanceHistory from './PerformanceHistory';
import PerformancePlanReviewModal, { TuningFilterModal, UpstreamDiffModal } from './PerformancePlanReviewModal';
import PerformanceShareModal from './PerformanceShareModal';
import { ConfigNotices, MaintenanceNotices, PerformanceStatus, SessionNotice } from './PerformanceStatus';
import { Attention } from './PerformanceUI';
import { joined, panel } from './performanceStyles';
import SetupDiagnosticsModal from './SetupDiagnosticsModal';
import {
  choosePreset, featuredPresets, importedDraft, moduleRequest,
  type EngineChoice, type ModuleEdits, type PresetView,
} from './performanceDraft';
import { componentName } from './complockMessages';
import { useComplockReview, type CompLockJob } from './useComplockReview';
import { useEngineReview, usePlanPreview } from './usePlanPreview';
import { rememberChoice, usePerformanceSetup } from './usePerformanceSetup';
import { PerformanceToastContext, usePerformanceToast } from './usePerformanceToast';
import { usePresetUpdate } from './usePresetUpdate';

type Section = 'setup' | 'history';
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
  const { key, search } = useLocation();
  const params = new URLSearchParams(search);
  const requested = params.get('tab');
  const filter = useContentFilter().childrenFilter;
  const [dismissedFilter, setDismissedFilter] = useState<typeof filter>();
  const target = filter && filter !== dismissedFilter && [...filter.matches].find(id => id.startsWith('settings-performance-'));
  const openModules = target ? target === 'settings-performance-complock' : requested === 'complock';
  const showTools = target ? !openModules && target !== 'settings-performance-fps' : requested === 'history';
  const tab: Section = showTools ? 'history' : 'setup';
  const focused = target ? undefined : params.get('module') ?? undefined;
  const selectTab = (value: Section | 'complock', id?: string) => {
    const query = new URLSearchParams();
    if (value !== 'setup') query.set('tab', value);
    if (id) query.set('module', id);
    setDismissedFilter(filter);
    navigate({ pathname: '/settings/performance', search: query.toString() }, { replace: true });
  };
  const settings = useAppStore(s => s.settings);
  const data = usePerformanceSetup();
  const { presets, status, hardware, history, refresh, run } = data;
  const { setup, catalog } = useComplockStore();
  const guard = useGameinfoStore(s => s.gameinfo?.patchGuard);
  const complock = useComplockReview(() => void refresh(), () => selectTab('complock'));
  const engineReview = useEngineReview();
  const [dialog, setDialog] = useState<Dialog>();
  const [view, setView] = useState<PresetView>();
  const [engine, setEngine] = useState<EngineChoice | null>(null);
  const [edits, setEdits] = useState<ModuleEdits>({});
  const applied = status?.state === 'applied' && status.appliedPresetId !== 'complock-only';
  const active = applied ? presets?.find(p => p.id === status.appliedPresetId) : undefined;
  const selected = active ?? presets?.find(p => p.id === settings?.performanceConfigPresetId)
    ?? presets?.find(p => p.isDefault) ?? presets?.[0];
  const current = useMemo(() => selected ? choosePreset(selected, settings, status ?? null) : null, [selected, settings, status]);
  const choice = engine ?? current;
  const featured = featuredPresets.some(item => item.id === choice?.presetId);
  const presetView = view ?? (featured ? 'featured' : 'community');
  const advanced = presetView !== 'featured';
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
    presetView === 'custom' || dialog === 'shield' ? choice : null);
  const installed = setup?.installed ?? [];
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
  const discard = () => { dismiss(); setEngine(null); setEdits({}); };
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
  const changeExact = (exact: boolean) => {
    setEngine(exact ? exactChoice(choice, preview.current?.heldBack ?? [])
      : { ...choice, safetyShield: true, allowedKeys: [] });
  };
  const selectPreset = (item: PerformancePresetSummary, version?: string) => {
    if (!version && choice.presetId === item.id) {
      // A click on the preselected card explicitly includes the preset in a module draft.
      setEngine(choice);
      return;
    }
    const next = choosePreset(item, settings, status, version);
    setEngine({ ...next, pinnedUpdates: engine?.pinnedUpdates });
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
  const submit = async (action: 'review' | 'apply' | 'enable'): Promise<PerformanceApplyResult> => {
    if (busy || status.canRestoreBackup) return 'failed';
    const direct = action !== 'review';
    if (editingModules && setup?.externallyManaged) {
      if (complock.recovery) {
        selectTab('complock');
        return 'failed';
      }
      return complock.prepare({ load: adoptComplockInstall });
    }
    if (editingModules) return complock.prepare(moduleJob(action === 'enable' ? choice : engine), direct);
    return engineReview.prepare(choice, direct ? commit : undefined);
  };
  const repair = () => {
    close();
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
    const customized = Object.keys(draft.engine?.layers ?? {}).length || Object.keys(draft.engine?.pinnedUpdates ?? {}).length;
    setView(draft.engine ? customized ? 'custom' : 'community' : undefined);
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
    else if (item.action === 'review-setting') setDialog('shield');
    else {
      selectTab('setup');
      setView('custom');
    }
  };
  // Compare against this release's own defaults. Switching authors alone isn't a gameplay edit.
  const gameplayChanged = engine &&
    engine.optIns.join() !== choosePreset(preset, settings, status, engine.version).optIns.join();
  const summary = [
    engine && (engine.version === preset.version ? preset.name
      : t('performance.plan.release', { name: preset.name, version: engine.version })),
    engine && engine.safetyShield === false && t('performance.shield.off'),
    engine?.allowDisplayOverrides && t('performance.hub.displayOverrides'),
    engine && Object.values(engine.layers ?? {}).includes(false) && t('performance.hub.disabledLayers', {
      count: Object.values(engine.layers ?? {}).filter(value => !value).length,
    }),
    engine?.pinnedUpdates && !!Object.keys(engine.pinnedUpdates).length &&
      t('performance.hub.changedPins', { count: Object.keys(engine.pinnedUpdates).length }),
    engine?.safetyShield !== false && !!engine?.allowedKeys?.length && t('performance.hub.exceptions', { count: engine.allowedKeys.length }),
    gameplayChanged &&
      (engine.optIns.length ? t('performance.hub.gameplay', { count: engine.optIns.length }) : t('performance.hub.gameplayOff')),
    ...Object.keys(edits).map(id => {
      const name = componentName(t, id, catalog, setup);
      return edits[id] ? name : t('performance.hub.disable', { name });
    }),
  ].filter(Boolean).join(t('performance.hub.separator'));

  return (
    <section aria-label={t('performance.hub.title')} data-performance-hub="" className="max-w-5xl space-y-3 text-sm text-text-primary">
      <PerformanceStatus hardware={hardware} status={status} label={active?.name ?? preset.name}
        applied={applied} busy={busy}
        onToggle={enabled => enabled ? submit('enable') : void run(removePerformanceConfig)}
        undo={canUndo ? undo : undefined} />
      <ConfigNotices status={status} disabled={busy || pending} onRun={action => void run(action)} />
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
      <SegmentedControl<Section> variant="underline" panelId="performance-section"
        label={t('performance.hub.sections')} value={tab} onChange={value => selectTab(value)}
        options={[
          { value: 'setup', label: <>{t('performance.hub.setup')}{paused.length > 0 && (
            <span data-paused-count="" className="rounded-full bg-hl/10 px-1.5 text-2xs tabular-nums">{paused.length}</span>
          )}</> },
          { value: 'history', label: t('performance.hub.tools') },
        ]} />
      <div role="tabpanel" id="performance-section" aria-labelledby={`performance-section-tab-${tab}`}
        className="[&_button]:scroll-mb-28 [&_input]:scroll-mb-28 [&_select]:scroll-mb-28 [&_a]:scroll-mb-28 [&_figure]:scroll-mb-28 [&_li]:scroll-mb-28">
        {tab === 'setup' ? (
          <div className="@container space-y-8" data-performance-view="setup">
            <section id="settings-performance-fps" tabIndex={-1} aria-labelledby="performance-fps-title" className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="performance-fps-title" className="text-base font-medium">{t('performance.hub.fps')}</h3>
                {!advanced && !featured && <span className="rounded-sm bg-hl/5 px-2 py-1 text-xs text-text-secondary">
                  {preset.name}
                </span>}
                <Button data-performance-presets="" variant="ghost" size="sm" className="ml-auto"
                  aria-controls="performance-presets" aria-expanded={advanced}
                  onClick={() => { dismiss(); setView(advanced ? 'featured' : 'community'); }}>
                  {t('performance.hub.allPresets')}
                  <ChevronDown aria-hidden className={`size-4 ${advanced ? 'rotate-180' : ''}`} />
                </Button>
              </div>
              <div id="performance-presets" className="space-y-3" data-start={presetView}>
                {advanced && <div className="flex flex-wrap items-center gap-3">
                  <SegmentedControl<'community' | 'custom'> variant="joined" size="sm" className={joined}
                    label={t('performance.hub.fps')} value={presetView} onChange={value => { dismiss(); setView(value); }}
                    options={[
                      { value: 'community', label: t('performance.hub.community') },
                      { value: 'custom', label: t('performance.hub.custom') },
                    ]} />
                  {presetView === 'custom' && <span className="text-xs text-text-secondary">
                    {t('performance.hub.editing', { name: preset.name })}
                  </span>}
                </div>}
                {presetView === 'featured' && <FeaturedPresets presets={presets} selected={preset.id}
                  active={active?.id} disabled={busy} onPick={selectPreset} />}
                {presetView === 'community' && <CommunityPresets presets={presets} preset={preset} choice={choice}
                  release={release} status={status} disabled={busy} latest={canReviewUpdate ? upstream.latest : null}
                  tracking={upstream.tracking} onTrack={upstream.setTracking}
                  onCheck={() => void upstream.check()} onReview={reviewUpdate} onChange={setEngine} onExactChange={changeExact}
                  tuningBusy={preview.busy} onPick={selectPreset} onComplock={() => selectTab('complock', 'gameinfo')} />}
                {presetView === 'custom' && <CustomLayers choice={choice} preview={preview} release={release} status={status}
                  draft={!!engine} disabled={busy} onChange={setEngine} />}
              </div>
            </section>
            <ComplockTab key={openModules || focused ? key : 'inline'} review={complock} focused={focused} scrollToSection={openModules}
              disabled={busy} edits={edits} setEdits={setEdits} vram={hardware?.gpu.vramMB} onChanged={() => void refresh()} />
          </div>
        ) : (
          <div className="space-y-4" data-performance-view="history">
            <SetupTools disabled={busy} blocked={!!status.canRestoreBackup} onOpen={setDialog}
              exact={choice.safetyShield === false} skipped={actionableSkipped} review={complock} />
            <MaintenanceNotices status={status} disabled={busy || pending} onReapply={() => submit('review')} />
            <SessionNotice latest={history[0]} status={status} disabled={busy || pending} undo={undo} />
            <PerformanceHistory entries={history} disabled={busy} undo={canUndo ? undo : undefined}
              onRun={action => void run(action)} onLaunch={() => void data.launch()} label={label} onRefresh={() => void refresh()} />
          </div>
        )}
      </div>
      {pending ? <PendingChanges summary={summary} busy={busy} canApply={!busy && !status.canRestoreBackup}
        exact={engine?.safetyShield === false} offerExact={!!engine && actionableSkipped > 0}
        onExactChange={changeExact} discard={discard} submit={submit} />
        : tab === 'setup' && !applied && !status.canRestoreBackup && (status.state === 'not-applied' || status.state === 'applied') && (
          <div className={`${panel} @container sticky bottom-0 z-30 flex items-center justify-between gap-3 px-4 py-2 [anchor-name:--sticky-page-actions]`}>
            <span className="hidden text-xs text-text-secondary @min-[32rem]:inline">{t('performance.hub.protected')}</span>
            <Button data-guided-apply="" className="ml-auto w-full @min-[32rem]:w-auto" disabled={busy} onClick={() => submit('apply')}>
              {t('performance.hub.turnOn', { name: preset.name })}
            </Button>
          </div>
        )}
      {engineReview.review && <PerformancePlanReviewModal preview={engineReview.review} label={label(engineReview.review.request.presetId)}
        loading={engineReview.busy} busy={data.busy} onClose={engineReview.close} onCommit={commit}
        onPreview={request => void engineReview.prepare(request)} onExact={applyExact} />}
      {dialog === 'shield' && <TuningFilterModal choice={choice} preview={preview} onClose={close}
        onStage={setEngine} onExactChange={changeExact}
        repair={status.needsSafetyReview && !pending ? repair : undefined} />}
      {dialog === 'diagnostics' && <SetupDiagnosticsModal onClose={close} onReview={goToFinding} />}
      {dialog === 'share' && <PerformanceShareModal onClose={close} onLoad={loadShared} label={label} pending={pending} />}
      {upstream.review && <UpstreamDiffModal diff={upstream.review} busy={data.busy} onClose={upstream.close}
        onCommit={plan => void commit(plan, choice)}
        onExact={plan => applyExact(plan, { ...choice, version: plan.version, allowedKeys: [], allowDisplayOverrides: false })} />}
      {complock.dialog}
    </section>
  );
}
