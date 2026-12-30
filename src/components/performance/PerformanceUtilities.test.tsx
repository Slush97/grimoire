// @vitest-environment jsdom

import { act, fireEvent, screen, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PerformanceSetupImport } from '../../types/performance';
import { useAppStore } from '../../stores/appStore';
import PerformanceConfigCard from './PerformanceConfigCard';
import { batch, plan, safety } from './performanceFixtures';
import { button, click, deferred, element, mockPerformance, mountAt, openAdvanced, preset } from './performanceTestUtils';

let api: ReturnType<typeof mockPerformance>;
beforeEach(() => { api = mockPerformance(); });

describe('Settings search', () => {
  it('routes Settings search and Enter to controls across the two cards without applying changes', async () => {
    Object.assign(window.electronAPI, { social: { onSessionChanged: () => vi.fn() } });
    const { default: Settings } = await import('../../pages/Settings');
    useAppStore.setState({ loadSettings: vi.fn(), settingsLoading: false });
    await mountAt('/settings/performance', <Routes>
      <Route path="/settings/:section" element={<Settings />} />
    </Routes>);
    const input = screen.getByRole('searchbox');
    const search = (value: string) => fireEvent.change(input, { target: { value } });
    for (const [term, target] of [
      ['PC tuning filter', 'shield'], ['Patch Guard', 'guard'], ['Setup history', 'history'],
      ['Check my setup', 'diagnostics'], ['CompLock', 'complock'], ['Clean FPS', 'fps'],
      ['Share or import setup', 'share'], ['Import CompLock pack', 'import'], ['Recovery', 'recovery'],
      ['Custom layers', 'layers'], ['Pinned values', 'pins'], ['Adapt config to this PC', 'shield'],
    ]) {
      search(term);
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(document.activeElement?.id).toBe('settings-performance-' + target);
    }
    search('No Cloth');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(document.activeElement?.id).toBe('settings-performance-complock');
    expect(element('[data-complock-module="cloth"]')).toBeTruthy();
    search('');
    expect(element('[data-performance-advanced]').getAttribute('aria-expanded')).toBe('false');
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });
});

describe('Local diagnostics', () => {
  it('shows localized evidence and source-specific guidance without touching the files', async () => {
    api.diagnosePerformanceSetup.mockResolvedValue([{
      reasonKey: 'performance.diagnostics.frameCaps', severity: 'warning', action: 'review-frame-cap',
      evidence: [{ source: 'video.txt', key: 'setting.fps_max', value: '240' },
        { source: 'autoexec.cfg', key: 'fps_max', value: '144' },
        { source: 'launchOptions', key: 'fps_max', value: '360' }],
    }]);
    await mountAt();
    expect(api.diagnosePerformanceSetup).toHaveBeenCalledOnce();
    expect(button('How to fix').getAttribute('aria-expanded')).toBe('false');
    await click('How to fix');
    const finding = within(element('[data-attention="diagnostic"]'));
    expect(finding.getByRole('heading', { name: 'Frame rate limits disagree' })).toBeTruthy();
    expect(finding.getByText(/Set the limit in one place/)).toBeTruthy();
    expect(finding.queryByText('Check')).toBeNull();
    expect(finding.getByText('In-game video settings').closest('dt')?.nextElementSibling?.textContent).toBe('setting.fps_max 240');
    expect(finding.getByText('autoexec.cfg').closest('dt')?.nextElementSibling?.textContent).toBe('fps_max 144');
    expect(finding.getByText('Steam launch options').closest('dt')?.nextElementSibling?.textContent).toBe('fps_max 360');
    expect(button('How to fix').getAttribute('aria-expanded')).toBe('true');
    expect(element('[data-attention="diagnostic"] ol').children).toHaveLength(3);
    expect(finding.getByText(/In Steam, open Deadlock/)).toBeTruthy();
    expect(finding.getByText(/Check the fps_max line/)).toBeTruthy();
    expect(element('[data-open-autoexec]').textContent).toBe('Open Autoexec');
    await click('How to fix');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it('opens Autoexec directly from any finding with autoexec evidence and keeps its other action', async () => {
    api.diagnosePerformanceSetup.mockResolvedValue([{
      reasonKey: 'performance.diagnostics.riskyEngine', severity: 'warning', action: 'review-setting',
      evidence: [{ source: 'gameinfo.gi', key: 'cl_tickpacket_desired_queuelength', value: '3' },
        { source: 'autoexec.cfg', key: 'cl_interp_parallel', value: '0' },
        { source: 'autoexec.cfg', key: 'net_gather_child_fields_only', value: '1' }],
    }]);
    await mountAt('/settings/performance', <>
      <PerformanceConfigCard />
      <Routes>
        <Route path="/autoexec" element={<div data-autoexec-route="" />} />
        <Route path="*" element={null} />
      </Routes>
    </>);
    expect(api.diagnosePerformanceSetup).toHaveBeenCalledOnce();
    expect(button('How to fix').getAttribute('aria-expanded')).toBe('false');
    await click('How to fix');
    expect(screen.getAllByRole('heading', { name: 'Engine timing may be unstable' })).toHaveLength(1);
    expect([...element('[data-attention="diagnostic"] dl').querySelectorAll('dd')].map(row => row.textContent))
      .toEqual(['cl_tickpacket_desired_queuelength 3', 'cl_interp_parallel 0', 'net_gather_child_fields_only 1']);
    expect(button('Review settings')).toBeTruthy();
    await click('Open Autoexec');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(element('[data-autoexec-route]')).toBeTruthy();
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it('keeps informational reports quiet, rechecks after writes and ignores stale results', async () => {
    const delayed = deferred<Awaited<ReturnType<typeof api.diagnosePerformanceSetup>>>();
    api.diagnosePerformanceSetup.mockReturnValueOnce(delayed.promise).mockResolvedValue([
      { reasonKey: 'performance.diagnostics.unreadable', severity: 'info', evidence: [] },
    ]);
    await mountAt();
    expect(document.querySelector('[data-attention="diagnostic"]')).toBeNull();
    await click(preset('eskay'));
    await act(async () => delayed.resolve([{
      reasonKey: 'performance.diagnostics.frameCaps', severity: 'warning', action: 'review-frame-cap',
      evidence: [{ source: 'launchOptions', key: 'fps_max' }],
    }]));
    expect(api.diagnosePerformanceSetup).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-attention="diagnostic"]')).toBeNull();
    expect(screen.queryByText(/No problems found/)).toBeNull();
  });

  it('resolves each diagnostic title, explanation and fix even when a source lacks a value', async () => {
    const reasons = ['textureStarvation', 'rendererMismatch', 'vendorMismatch', 'riskyEngine',
      'shadowedModule', 'sinnersLights', 'unreadable'] as const;
    api.diagnosePerformanceSetup.mockResolvedValue(reasons.map(reason => ({
      reasonKey: `performance.diagnostics.${reason}`, severity: 'warning',
      evidence: reason === 'unreadable' ? [{ source: 'mods' }] : [{ source: 'gameinfo.gi', key: 'example', value: '0' }],
    })));
    await mountAt();
    const section = element('#settings-performance-diagnostics');
    expect(within(section).getAllByRole('heading', { level: 4 })).toHaveLength(reasons.length);
    for (const toggle of within(section).getAllByRole('button', { name: 'How to fix' })) await click(toggle);
    expect(within(section).getByText('Unavailable')).toBeTruthy();
    expect(section.querySelectorAll('ol')).toHaveLength(reasons.length);
    expect(section.textContent).not.toContain('performance.');
  });

  it('opens the affected module for inspection and leaves it unselected', async () => {
    api.diagnosePerformanceSetup.mockResolvedValue([{
      reasonKey: 'performance.diagnostics.shadowedModule', severity: 'warning', action: 'inspect-overlap',
      evidence: [{ source: 'mods', value: 'Custom HUD' }], componentId: 'hud',
    }]);
    await mountAt();
    await click('Inspect overlap');
    expect(button('Inspect HUD++').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole<HTMLInputElement>('switch', { name: 'Select HUD++' }).checked).toBe(false);
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
  });

  it('searches Browse for the companion instead of installing it', async () => {
    api.diagnosePerformanceSetup.mockResolvedValue([{
      reasonKey: 'performance.diagnostics.sinnersLights', severity: 'warning', action: 'review-companion',
      evidence: [{ source: 'gameinfo.gi', key: 'r_texture_stream_mip_bias', value: '5' }],
    }]);
    await mountAt();
    await click('Find the light fix');
    expect(useAppStore.getState().setBrowseUi).toHaveBeenCalledWith(expect.objectContaining({
      search: "Sinner's Light Fix", section: 'Mod',
    }));
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it('keeps a failed background check quiet and recovers on focus', async () => {
    api.diagnosePerformanceSetup.mockRejectedValueOnce(new Error('read failed')).mockResolvedValue([{
      reasonKey: 'performance.diagnostics.riskyEngine', severity: 'warning', evidence: [],
    }]);
    await mountAt();
    expect(document.querySelector('[data-attention="diagnostic"]')).toBeNull();
    expect(screen.queryByText(/No problems found/)).toBeNull();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(api.diagnosePerformanceSetup).toHaveBeenCalledTimes(2);
    expect(element('[data-attention="diagnostic"]')).toBeTruthy();
  });
});

const shared: PerformanceSetupImport = {
  setup: {
    presetId: 'grimoire-clean', revision: 'different', layers: { 'textures-memory': true, audio: false }, optIns: [],
    pins: { r_queue: { value: '0', enabled: true }, r_shadows: { value: '1', enabled: true } },
    modules: [
      { componentId: 'soundcap', variantId: 'stock', catalogRevision: 17 },
      { componentId: 'particles', variantId: 'reduced', catalogRevision: 17 },
      { componentId: 'hud', variantId: 'stock', catalogRevision: 17 },
    ],
  },
  modules: [
    { componentId: 'soundcap', revisionChanged: false, state: 'already-installed' },
    { componentId: 'particles', revisionChanged: true, state: 'available' },
    { componentId: 'hud', revisionChanged: false, state: 'pinned' },
  ],
  existingHud: [{ modId: 'qol', name: 'QOL Lock' }], localPinsKept: ['r_queue'], revisionChanged: true,
  hardwareMismatches: plan().heldBack.slice(0, 1), performance: plan({ planId: 'never-commit-import' }),
};

const code = () => element('#settings-performance-share textarea');
async function preview(result: PerformanceSetupImport) {
  api.previewPerformanceSetupImport.mockResolvedValue(result);
  await mountAt();
  await openAdvanced();
  fireEvent.change(code(), { target: { value: ' GRIM-PERF-1:ABC123 ' } });
  await click('Preview import');
  expect(api.previewPerformanceSetupImport).toHaveBeenCalledWith('GRIM-PERF-1:ABC123');
  expect(api.commitComplockPlan).not.toHaveBeenCalled();
  expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
}

describe('Inline setup sharing', () => {
  it('copies the exported code and discloses excluded details', async () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await mountAt();
    await openAdvanced();
    const title = screen.getByRole('heading', { name: 'Share or import setup' });
    expect(title.parentElement?.textContent).toContain('Paths, Steam ID, hardware, and display settings are never included.');
    expect(screen.getByRole('textbox', { name: 'Paste a setup code' })).toBeTruthy();
    await click('Copy setup code');
    expect(writeText).toHaveBeenCalledWith('GRIM-PERF-1:ABC123');
    expect(screen.getByText('Copied')).toBeTruthy();
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('applies only eligible modules with fresh local protections and pin precedence', async () => {
    await preview(shared);
    expect(screen.getByText(/1 matching module.*1 possible download/)).toBeTruthy();
    expect(screen.getByText(/QOL Lock/)).toBeTruthy();
    expect(screen.getByText('r_queue')).toBeTruthy();
    expect(screen.getByText(/ConVars\/r_queue/)).toBeTruthy();
    expect(screen.getByText(/Keep locked version/).closest('dd')?.previousElementSibling?.textContent).toContain('HUD++');
    await click('Apply setup');
    expect(api.previewComplockInstall).toHaveBeenCalledWith({
      selections: [{ componentId: 'particles', variantId: 'reduced' }],
      performance: expect.objectContaining({
        presetId: 'grimoire-clean', safetyShield: true, allowedKeys: [], allowDisplayOverrides: false,
        layers: { audio: false }, pinnedUpdates: { r_shadows: { value: '1', enabled: true } },
      }),
    });
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', []);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps modules-only imports independent of engine settings', async () => {
    await preview({ ...shared, setup: { ...shared.setup, presetId: 'complock-only' } });
    await click('Apply setup');
    expect(api.previewComplockInstall).toHaveBeenCalledWith({
      selections: [{ componentId: 'particles', variantId: 'reduced' }],
    });
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it('previews engine-only imports afresh and never commits the code preview token', async () => {
    await preview({ ...shared, setup: { ...shared.setup, presetId: 'sqooky-default', modules: [] }, modules: [] });
    await click('Apply setup');
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('preview-1');
    expect(api.requests.get('preview-1')).toMatchObject({
      presetId: 'sqooky-default', layers: { audio: false }, safetyShield: true, allowDisplayOverrides: false,
    });
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it('does not inherit consent or silently apply a script from a shared setup', async () => {
    await preview({ ...shared, modules: shared.modules.map(item => ({
      ...item, state: item.componentId === 'hud' ? 'available' : 'already-installed',
    })) });
    api.previewComplockInstall.mockResolvedValue(batch({ safety: [safety] }));
    await click('Apply setup');
    expect(screen.getByRole('dialog', { name: 'Allow HUD++ scripts?' })).toBeTruthy();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click('Cancel');
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('keeps the code but invalidates a previous preview after a local edit', async () => {
    await preview(shared);
    await click(element('[data-layer="audio"] input'));
    expect(document.querySelector('[data-performance-load-setup]')).toBeNull();
    expect((code() as HTMLTextAreaElement).value.trim()).toBe('GRIM-PERF-1:ABC123');
    await click('Preview import');
    expect(api.previewPerformanceSetupImport).toHaveBeenCalledTimes(2);
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it('prevents a setup with a cloth blocker from being applied', async () => {
    await preview({ ...shared, performance: plan({ blockers: ['clothConflict'] }) });
    expect(button('Apply setup').disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).not.toContain('performance.');
  });

  it('clears the previous preview on edit and keeps invalid codes from being applied', async () => {
    api.previewPerformanceSetupImport.mockResolvedValueOnce(shared).mockRejectedValueOnce(new Error('PERFORMANCE_INVALID_CODE'));
    await mountAt();
    await openAdvanced();
    const input = code();
    fireEvent.change(input, { target: { value: 'GRIM-PERF-1:ABC123' } });
    await click('Preview import');
    expect(button('Apply setup')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'bad' } });
    expect(screen.queryByText('Apply setup')).toBeNull();
    await click('Preview import');
    expect(screen.getByRole('alert').textContent).toMatch(/invalid or incomplete/);
    expect(document.querySelector('[data-performance-pending]')).toBeNull();
  });
});
