// @vitest-environment jsdom

import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PerformanceSetupImport } from '../../types/performance';
import { useAppStore } from '../../stores/appStore';
import { plan } from './performanceFixtures';
import { button, click, element, mockPerformance, mountAt } from './performanceTestUtils';

let api: ReturnType<typeof mockPerformance>;
beforeEach(() => { api = mockPerformance(); });

describe('Check my setup', () => {
  it('shows localized evidence and source-specific guidance without touching the files', async () => {
    api.diagnosePerformanceSetup.mockResolvedValue([{
      reasonKey: 'performance.diagnostics.frameCaps', severity: 'warning', action: 'review-frame-cap',
      evidence: [{ source: 'video.txt', key: 'setting.fps_max', value: '240' },
        { source: 'autoexec.cfg', key: 'fps_max', value: '144' },
        { source: 'launchOptions', key: 'fps_max', value: '360' }],
    }]);
    await mountAt();
    await click('Check my setup');
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/Your frame limits disagree/)).toBeTruthy();
    expect(dialog.queryByText('Check')).toBeNull();
    expect(dialog.getByText('In-game video settings')).toBeTruthy();
    expect(dialog.getByText('autoexec.cfg')).toBeTruthy();
    expect(dialog.getByText('Steam launch options')).toBeTruthy();
    expect(dialog.getByText('144')).toBeTruthy();
    expect(dialog.getByText('360')).toBeTruthy();
    expect(button('Review frame limits').getAttribute('aria-expanded')).toBe('true');
    expect(dialog.getByText(/In Steam, open Deadlock/)).toBeTruthy();
    expect(dialog.getByText(/Check the fps_max line/)).toBeTruthy();
    await click('Done');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.previewPerformancePlan).not.toHaveBeenCalled();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it.each([2, 3])('opens fix details automatically only for short reports (%i findings)', async count => {
    api.diagnosePerformanceSetup.mockResolvedValue([
      { reasonKey: 'performance.diagnostics.frameCaps', severity: 'warning', action: 'review-frame-cap',
        evidence: [{ source: 'launchOptions', key: 'fps_max' }] },
      ...Array.from({ length: count - 1 }, () => ({
        reasonKey: 'performance.diagnostics.unreadable' as const, severity: 'info' as const, evidence: [],
      })),
    ]);
    await mountAt();
    await click('Check my setup');
    expect(button('Review frame limits').getAttribute('aria-expanded')).toBe(String(count <= 2));
  });

  it('opens the affected module for inspection and leaves it unselected', async () => {
    api.diagnosePerformanceSetup.mockResolvedValue([{
      reasonKey: 'performance.diagnostics.shadowedModule', severity: 'info', action: 'inspect-overlap',
      evidence: [{ source: 'mods', value: 'Custom HUD' }], componentId: 'hud',
    }]);
    await mountAt();
    await click('Check my setup');
    await click('Inspect overlap');
    expect(button('Inspect HUD++').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select HUD++' }).checked).toBe(false);
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
  });

  it('searches Browse for the companion instead of installing it', async () => {
    api.diagnosePerformanceSetup.mockResolvedValue([{
      reasonKey: 'performance.diagnostics.sinnersLights', severity: 'warning', action: 'review-companion',
      evidence: [{ source: 'gameinfo.gi', key: 'r_texture_stream_mip_bias', value: '5' }],
    }]);
    await mountAt();
    await click('Check my setup');
    await click('Find the light fix');
    expect(useAppStore.getState().setBrowseUi).toHaveBeenCalledWith(expect.objectContaining({
      search: "Sinner's Light Fix", section: 'Mod',
    }));
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it('recovers from a failed read without claiming a clean result early', async () => {
    api.diagnosePerformanceSetup.mockRejectedValueOnce(new Error('read failed'));
    await mountAt();
    await click('Check my setup');
    expect(screen.getByRole('alert')).toBeTruthy();
    await click(/Retry|Try again/);
    expect(screen.getByRole('status').textContent).toMatch(/No problems found/);
    expect(api.diagnosePerformanceSetup).toHaveBeenCalledTimes(2);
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

describe('Setup sharing', () => {
  it('copies the exported code and discloses excluded details', async () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await mountAt();
    await click('Share / Import');
    expect(screen.getByText(/Paths, Steam ID, hardware, and display settings are never included/)).toBeTruthy();
    await click('Copy setup code');
    expect(writeText).toHaveBeenCalledWith('GRIM-PERF-1:ABC123');
    expect(screen.getByText('Copied')).toBeTruthy();
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('stages only eligible modules and re-previews under local protection without replacing local pins', async () => {
    api.previewPerformanceSetupImport.mockResolvedValue(shared);
    await mountAt();
    await click('Share / Import');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' GRIM-PERF-1:ABC123 ' } });
    await click('Preview import');
    expect(api.previewPerformanceSetupImport).toHaveBeenCalledWith('GRIM-PERF-1:ABC123');
    expect(screen.getByText(/1 matching module.*1 possible download/)).toBeTruthy();
    expect(screen.getByText(/QOL Lock/)).toBeTruthy();
    expect(screen.getByText('r_queue')).toBeTruthy();
    expect(screen.getByText(/ConVars\/r_queue/)).toBeTruthy();
    expect(screen.getByText(/Keep locked version/)).toBeTruthy();
    await click('Load setup');
    expect(element('[data-start]').dataset.start).toBe('custom');
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
    await click('Review');
    expect(api.previewComplockInstall).toHaveBeenCalledWith({
      selections: [{ componentId: 'particles', variantId: 'reduced' }],
      performance: expect.objectContaining({
        presetId: 'grimoire-clean', safetyShield: true, allowedKeys: [], allowDisplayOverrides: false,
        layers: { audio: false }, pinnedUpdates: { r_shadows: { value: '1', enabled: true } },
      }),
    });
  });

  it.each([
    [{}, {}, 'community'],
    [{ audio: false }, {}, 'custom'],
    [{}, { r_shadows: { value: '1', enabled: true } }, 'custom'],
    [{ 'textures-memory': true }, { r_queue: { value: '0', enabled: true } }, 'community'],
  ] as const)('routes a loaded setup by the edits it actually carries (%#)', async (layers, pins, start) => {
    api.previewPerformanceSetupImport.mockResolvedValue({
      ...shared, setup: { ...shared.setup, presetId: 'sqooky-default', layers, pins, modules: [] }, modules: [],
    });
    await mountAt();
    await click('Share / Import');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'GRIM-PERF-1:ABC123' } });
    await click('Preview import');
    await click('Load setup');
    expect(element('[data-start]').dataset.start).toBe(start);
    expect(element('[data-performance-pending]').textContent).toContain("Sqooky's Default");
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it('imports modules without enabling a preset or transferring the shared engine choices', async () => {
    api.previewPerformanceSetupImport.mockResolvedValue({
      ...shared, setup: { ...shared.setup, presetId: 'complock-only' },
    });
    await mountAt();
    await click(element('[data-goal="higher"]'));
    await click('Share / Import');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'GRIM-PERF-1:ABC123' } });
    await click('Preview import');
    expect(screen.getByText(/adds modules only/)).toBeTruthy();
    expect(screen.getByText(/replaces your pending changes/)).toBeTruthy();
    await click('Load setup');
    expect(element('[data-performance-view]').dataset.performanceView).toBe('complock');
    await click('Review');
    expect(api.previewComplockInstall).toHaveBeenCalledWith({
      selections: [{ componentId: 'particles', variantId: 'reduced' }],
    });
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('clears the previous preview on edit and keeps invalid codes out of the draft', async () => {
    api.previewPerformanceSetupImport.mockResolvedValueOnce(shared).mockRejectedValueOnce(new Error('PERFORMANCE_INVALID_CODE'));
    await mountAt();
    await click('Share / Import');
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'GRIM-PERF-1:ABC123' } });
    await click('Preview import');
    expect(button('Load setup')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'bad' } });
    expect(screen.queryByText('Load setup')).toBeNull();
    await click('Preview import');
    expect(screen.getByRole('alert').textContent).toMatch(/invalid or incomplete/);
    expect(screen.queryByText('Pending changes')).toBeNull();
  });
});
