import { type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, vi } from 'vitest';
import { useAppStore } from '../../stores/appStore';
import { useToastStore } from '../../stores/toastStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useComplockStore } from '../../stores/complockStore';
import { useModUpdatesStore } from '../../stores/modUpdatesStore';
import type { AppSettings } from '../../types/mod';
import type {
  CompLockPreview, CompLockUpdate, PerformanceConfigStatus, PerformanceDiagnostic, PerformanceHistoryEntry, PerformancePlanRequest, PerformanceSetupImport,
} from '../../types/electron';
import i18n from '../../i18n';
import { applied, batch, catalog, hardware, NO_LATEST, NOT_APPLIED, plan, PRESETS, setup } from './performanceFixtures';
import PerformanceConfigCard from './PerformanceConfigCard';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

export function mockPerformance(settings: Partial<AppSettings> = {}) {
  let status = NOT_APPLIED;
  const requests = new Map<string, PerformancePlanRequest>();
  const write = (next: PerformanceConfigStatus) => (status = next);
  const api = {
    getPerformanceConfigStatus: vi.fn(async () => status),
    listPerformancePresets: vi.fn(async () => PRESETS),
    getHardwareProfile: vi.fn(async () => hardware),
    getPerformanceHistory: vi.fn(async (): Promise<PerformanceHistoryEntry[]> => []),
    getPerformanceLatestInfo: vi.fn(async () => NO_LATEST),
    checkPerformanceLatest: vi.fn(async () => NO_LATEST),
    getPerformanceUpstreamDiff: vi.fn(async () => ({
      hasUpdate: true, currentVersion: '2.9', latestVersion: '3.0',
      addedCount: 5, changedCount: 2, removedCount: 1, riskHighlights: plan().heldBack,
      preview: plan({ planId: 'reviewed-upstream', version: '3.0', presetId: 'sqooky-default' }),
    })),
    previewPerformancePlan: vi.fn(async (request: PerformancePlanRequest) => {
      const planId = 'preview-' + requests.size;
      requests.set(planId, request);
      return plan({
        planId, presetId: request.presetId, version: request.version ?? '2.9',
        allowDisplayOverrides: request.allowDisplayOverrides,
        heldBack: plan().heldBack.filter(item => !request.allowedKeys?.includes(item.id)),
        layerSummaries: plan().layerSummaries.map(item => ({
          ...item, enabled: request.layers?.[item.layer] ?? item.enabled,
        })),
      });
    }),
    previewExactPerformancePlan: vi.fn(async (id: string) => {
      const request = requests.get(id);
      requests.set('exact', { ...request, safetyShield: false });
      return plan({ planId: 'exact', presetId: request?.presetId, version: request?.version ?? '2.9', heldBack: [] });
    }),
    commitPerformancePlan: vi.fn(async (id: string) => {
      const request = requests.get(id);
      const { safetyShield, allowDisplayOverrides, layers, allowedKeys } = request ?? {};
      return write(applied(request?.presetId ?? 'grimoire-clean', request?.version ?? '2.9', {
        changeId: 'apply-change', appliedOptIns: request?.optIns, appliedVideoVariant: request?.videoVariant ?? undefined,
        policy: { safetyShield, allowDisplayOverrides, layers, allowedKeys }, pinnedConvars: status.pinnedConvars,
      }));
    }),
    removePerformanceConfig: vi.fn(async () => write({ ...NOT_APPLIED, changeId: 'remove-change' })),
    undoLastPerformanceChange: vi.fn(async () => NOT_APPLIED),
    restorePerformanceHistoryEntry: vi.fn(async () => NOT_APPLIED),
    restoreLastWorkingPerformanceSetup: vi.fn(async () => NOT_APPLIED),
    reapplyWipedPerformanceConfig: vi.fn(async () => NOT_APPLIED),
    restorePerformanceConfigBackup: vi.fn(async () => NOT_APPLIED),
    listEditorCandidates: vi.fn<Window['electronAPI']['listEditorCandidates']>().mockResolvedValue([]),
    showOpenDialog: vi.fn<Window['electronAPI']['showOpenDialog']>().mockResolvedValue(null),
    openPerformanceConfigFile: vi.fn(),
    launchWithoutPerformance: vi.fn(),
    launchModded: vi.fn(),
    diagnosePerformanceSetup: vi.fn(async (): Promise<PerformanceDiagnostic[]> => []),
    exportPerformanceSetupCode: vi.fn(async () => 'GRIM-PERF-1:ABC123'),
    previewPerformanceSetupImport: vi.fn<(code: string) => Promise<PerformanceSetupImport>>(),
    getComplockSetup: vi.fn(async () => setup()),
    getComplockCatalog: vi.fn(async () => catalog),
    checkComplockUpdates: vi.fn(async (): Promise<CompLockUpdate[]> => []),
    previewComplockInstall: vi.fn<Window['electronAPI']['previewComplockInstall']>().mockResolvedValue(batch()),
    previewPausedComplockModules: vi.fn(async () => batch()),
    previewComplockUpdates: vi.fn(async (): Promise<CompLockPreview | null> => batch()),
    commitComplockPlan: vi.fn(async () => setup()),
    cancelComplockPlan: vi.fn(async () => undefined),
    chooseComplockHud: vi.fn<Window['electronAPI']['chooseComplockHud']>().mockResolvedValue(batch()),
    importComplockPackZip: vi.fn<Window['electronAPI']['importComplockPackZip']>().mockResolvedValue(batch()),
    adoptComplockInstall: vi.fn<Window['electronAPI']['adoptComplockInstall']>().mockResolvedValue(batch()),
    archiveExternalComplockLedger: vi.fn(async () => setup()),
    setComplockEnabled: vi.fn(async () => setup()),
    pinComplockRevision: vi.fn(async () => setup()),
    resolveHudOwnership: vi.fn(async () => setup()),
    rollbackComplockUpdate: vi.fn(async () => setup()),
    runPatchGuard: vi.fn<Window['electronAPI']['runPatchGuard']>(),
    setPatchGuardPolicy: vi.fn(),
  };
  vi.stubGlobal('electronAPI', api);
  const saveSettings = vi.fn(async (next: AppSettings) => { useAppStore.setState({ settings: next }); });
  const recheck = vi.fn(async () => undefined);
  useAppStore.setState({
    settings: settings as AppSettings, saveSettings, mods: [], setBrowseUi: vi.fn(), loadMods: vi.fn(async () => undefined),
  });
  useToastStore.setState({ toasts: [] });
  useGameinfoStore.setState({ gameinfo: null, perfWiped: false, fixing: false, recheck });
  useComplockStore.setState(useComplockStore.getInitialState());
  useModUpdatesStore.setState(useModUpdatesStore.getInitialState());
  return { ...api, saveSettings, recheck, setStatus: write, requests };
}

export async function mountAt(route = '/settings/performance', content: ReactNode = <PerformanceConfigCard />) {
  await i18n.changeLanguage('en');
  const view = render(<MemoryRouter initialEntries={[route]}>{content}</MemoryRouter>);
  await act(async () => {});
  return view;
}

export function element(selector: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(selector);
  if (!node) throw new Error(`Missing element ${selector}`);
  return node;
}

export function button(name: string | RegExp): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name });
}

export const reviewApply = () => element('[data-complock-confirm]') as HTMLButtonElement;
export const master = () => element('[data-performance-status] input') as HTMLInputElement;
export const preset = (id: string) => element(`[data-preset="${id}"] input`) as HTMLInputElement;
export const moduleSwitch = (id: string) => element(`[data-complock-module="${id}"] input[role="switch"]`) as HTMLInputElement;
export const toggleAdapt = () => element('[data-performance-adapt] input') as HTMLInputElement;
export const toast = () => useToastStore.getState().toasts.at(-1)!;

export async function click(target: HTMLElement | string | RegExp) {
  const node = target instanceof HTMLElement ? target : button(target);
  await act(async () => { fireEvent.click(node); });
}

export async function openAdvanced() {
  const disclosure = element('[data-performance-advanced]');
  if (disclosure.getAttribute('aria-expanded') === 'false') await click(disclosure);
}

export async function choose(trigger: HTMLElement, name: string | RegExp) {
  await click(trigger);
  await click(screen.getByRole('option', { name }));
}

export const cancelDialog = () => click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
