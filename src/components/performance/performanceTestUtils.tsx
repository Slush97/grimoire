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
  CompLockPreview, CompLockUpdate, PerformanceDiagnostic, PerformanceHistoryEntry, PerformancePlanRequest, PerformanceSetupImport,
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
  const api = {
    getPerformanceConfigStatus: vi.fn(async () => NOT_APPLIED),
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
    previewPerformancePlan: vi.fn(async (request: PerformancePlanRequest) => plan({
      presetId: request.presetId, version: request.version ?? '2.9',
      allowDisplayOverrides: request.allowDisplayOverrides,
    })),
    previewExactPerformancePlan: vi.fn(async () => plan({ planId: 'exact', heldBack: [] })),
    commitPerformancePlan: vi.fn(async () => applied('grimoire-clean', '2.9', { changeId: 'apply-change' })),
    removePerformanceConfig: vi.fn(async () => NOT_APPLIED),
    undoLastPerformanceChange: vi.fn(async () => NOT_APPLIED),
    restorePerformanceHistoryEntry: vi.fn(async () => NOT_APPLIED),
    restoreLastWorkingPerformanceSetup: vi.fn(async () => NOT_APPLIED),
    reapplyWipedPerformanceConfig: vi.fn(async () => NOT_APPLIED),
    restorePerformanceConfigBackup: vi.fn(async () => NOT_APPLIED),
    openPerformanceConfigFile: vi.fn(),
    launchWithoutPerformance: vi.fn(),
    launchModded: vi.fn(),
    diagnosePerformanceSetup: vi.fn(async (): Promise<PerformanceDiagnostic[]> => []),
    exportPerformanceSetupCode: vi.fn(async () => 'GRIM-PERF-1:ABC123'),
    previewPerformanceSetupImport: vi.fn<(code: string) => Promise<PerformanceSetupImport>>(),
    getComplockSetup: vi.fn(async () => setup()),
    getComplockCatalog: vi.fn(async () => catalog),
    checkComplockUpdates: vi.fn(async (): Promise<CompLockUpdate[]> => []),
    previewComplockInstall: vi.fn(async () => batch()),
    previewPausedComplockModules: vi.fn(async () => batch()),
    previewComplockUpdates: vi.fn(async (): Promise<CompLockPreview | null> => batch()),
    commitComplockPlan: vi.fn(async () => setup()),
    cancelComplockPlan: vi.fn(async () => undefined),
    chooseComplockHud: vi.fn(async () => batch()),
    importComplockPackZip: vi.fn(async () => batch()),
    adoptComplockInstall: vi.fn(async () => batch()),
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
  return { ...api, saveSettings, recheck };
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

export const reviewApply = () => within(screen.getByRole('dialog')).getByRole<HTMLButtonElement>('button', { name: /^Apply( auto-tuned)?$/ });

export async function click(target: HTMLElement | string | RegExp) {
  const node = target instanceof HTMLElement ? target : button(target);
  await act(async () => { fireEvent.click(node); });
}

export const tab = (name: string | RegExp) => click(screen.getByRole('tab', { name }));

export async function openWorkbench(view: 'Community presets' | 'Custom layers') {
  const disclosure = element('[data-performance-presets]');
  if (disclosure.getAttribute('aria-expanded') === 'false') await click(disclosure);
  const segment = screen.getByRole('tab', { name: view });
  if (segment.getAttribute('aria-selected') === 'false') await click(segment);
}

export const cancelDialog = () => click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
