// @vitest-environment jsdom

import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useAppStore } from '../../stores/appStore';
import { useToastStore } from '../../stores/toastStore';
import type { GameinfoStatus, PerformancePlanPreview } from '../../types/electron';
import { applied, batch, entry, hardware, installed, NO_LATEST, NOT_APPLIED, plan, PRESETS, safety, setup, update } from './performanceFixtures';
import { button, click, deferred, element, mockPerformance, mountAt, reviewApply, tab } from './performanceTestUtils';

let api: ReturnType<typeof mockPerformance>;
beforeEach(() => { api = mockPerformance(); });

const preset = (id: string) => click(element(`[data-preset="${id}"] input`));
const master = () => screen.getByRole<HTMLInputElement>('switch', { name: 'Performance' });
const remote = {
  ...NO_LATEST, presetId: 'sqooky-default', version: '3.0', commit: 'next-release',
  ref: 'v3.0', date: '2026-11-01', matchesBundled: null,
};

describe.each(['ready', 'changed'] as const)('Engine presets with a %s external CompLock ledger', state => {
  beforeEach(() => {
    api.getComplockSetup.mockResolvedValue(setup({
      externallyManaged: true, externalLedger: { state, token: 'a'.repeat(64) },
    }));
    api.adoptComplockInstall.mockRejectedValue(new Error('COMPLOCK_INVALID_EXTERNAL'));
  });

  function expectEngineOnly(token = 'reviewed-engine') {
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith(token);
    expect(api.adoptComplockInstall).not.toHaveBeenCalled();
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useToastStore.getState().toasts.at(-1)?.tone).toBe('success');
  }

  it('turns on Higher FPS directly', async () => {
    await mountAt();
    await click('Turn on Higher FPS');
    expectEngineOnly();
  });

  it('switches from Sqooky to Clean FPS on Guided', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default'));
    await mountAt();
    await tab('Guided');
    await click(element('[data-goal="higher"]'));
    api.previewPerformancePlan.mockClear();
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean'));
    await click(element('[data-performance-apply]'));
    expect(api.previewPerformancePlan).toHaveBeenNthCalledWith(1, expect.objectContaining({ presetId: 'grimoire-clean' }));
    expectEngineOnly();
  });

  it.each(['Apply auto-tuned', 'Apply exact', 'Review'])('applies Sqooky through %s', async action => {
    await mountAt();
    await tab('Community');
    await preset('sqooky-default');
    await click(action);
    if (action === 'Review') await click(reviewApply());
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({ presetId: 'sqooky-default' }));
    expectEngineOnly(action === 'Apply exact' ? 'exact' : 'reviewed-engine');
  });

  it('applies a Custom layer change', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default'));
    await mountAt();
    await tab('Custom');
    await click(within(element('[data-layer="audio"]')).getByRole('switch'));
    api.previewPerformancePlan.mockClear();
    await click(element('[data-performance-apply]'));
    expect(api.previewPerformancePlan).toHaveBeenNthCalledWith(1, expect.objectContaining({ layers: { audio: false } }));
    expectEngineOnly();
  });
});

describe('Performance Hub', () => {
  it('defaults to Clean FPS, local hardware and four selectable goals with no background requests to publishers', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [
      installed(), installed({ componentId: 'soundcap', pauseState: 'paused-patch', enabled: false }),
      installed({ componentId: 'hud', detected: 'published' }),
    ] }));
    await mountAt();
    expect(screen.getByText('Performance off')).toBeTruthy();
    expect(button('Turn on Higher FPS')).toBeTruthy();
    expect(screen.getByText('Ready to apply Higher FPS')).toBeTruthy();
    expect(button('Review')).toBeTruthy();
    expect(screen.queryByText('Pending changes')).toBeNull();
    expect(screen.getByText('1 CompLock module active')).toBeTruthy();
    expect(element('[data-performance-hardware]').textContent)
      .toBe('Ryzen 7 7800X3D · RX 9070 XT · 16 GB · 360 Hz · DX11');
    expect(element('[data-performance-hardware]').title).toContain('AMD Ryzen 7 7800X3D 8-Core Processor · AMD Radeon RX 9070 XT');
    expect(element('#settings-performance-shield').textContent).toBe('Auto-tuned');
    expect(document.querySelectorAll('[data-goal]')).toHaveLength(4);
    expect(element('[data-goal="higher"]').getAttribute('aria-pressed')).toBe('true');
    expect(element('[data-goal="higher"]').className).toContain('border-accent');
    expect(element('[data-goal="higher"]').textContent).toContain('Selected');
    for (const [goal, preset, tier] of [
      ['smoother', 'Clean FPS', 'Light'], ['higher', 'Clean FPS', 'Balanced'],
      ['clearer', 'OptiLock FPS', 'Competitive'], ['maximum', "boot's Max FPS", 'Max'],
    ]) {
      const card = element(`[data-goal="${goal}"]`);
      expect(card.textContent).toContain(preset);
      expect(card.textContent).toContain(tier);
    }
    expect(element('[data-state="inactive"]').className).not.toContain('grayscale');
    expect(api.checkPerformanceLatest).not.toHaveBeenCalled();
    expect(api.getPerformanceLatestInfo).not.toHaveBeenCalled();
    expect(api.getComplockCatalog).not.toHaveBeenCalled();
    expect(api.previewPerformancePlan).not.toHaveBeenCalled();
  });

  it('turns on the actual Higher FPS goal in one click and stays on Guided after the refresh', async () => {
    await mountAt();
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean', '2.9', {
      policy: { layers: { experimental: false } }, appliedOptIns: [],
    }));
    await click('Turn on Higher FPS');
    expect(api.previewPerformancePlan).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      presetId: 'grimoire-clean', layers: { experimental: false }, optIns: [], safetyShield: true, allowDisplayOverrides: false,
    }));
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('reviewed-engine');
    expect(element('[data-start]').dataset.start).toBe('guided');
    expect(element('[data-goal="higher"]').textContent).toContain('Active');
    expect(screen.queryByText('Selected')).toBeNull();
    expect(screen.queryByText('Turn on Higher FPS')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('can review the first goal without staging or committing and still handles a blocked quick apply', async () => {
    await mountAt();
    await click(element('[data-guided-review]'));
    expect(api.previewPerformancePlan).toHaveBeenCalledOnce();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await click('Cancel');
    expect(screen.queryByText('Pending changes')).toBeNull();
    api.previewPerformancePlan.mockResolvedValueOnce(plan({ blockers: ['clothConflict'] }));
    await click(element('[data-guided-apply]'));
    expect(reviewApply().disabled).toBe(true);
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('names the paused module and counts each affected module once on CompLock, leaving Recovery unbadged', async () => {
    api.getComplockSetup.mockResolvedValue(setup({
      installed: [installed(), installed({ componentId: 'hud', name: 'HUD++', pauseState: 'paused-patch', enabled: false })],
      cachedUpdates: [update, { ...update, componentId: 'hud' }],
    }));
    await mountAt();
    const message = element('[data-attention="patch"]');
    expect(message.textContent).toContain('Deadlock updated, so Grimoire paused HUD++ to avoid crashes. 1 other mod is still active.');
    expect(within(message).getAllByRole('button').map(b => b.textContent)).toEqual(['Update & restore', 'Play without HUD++', 'Enable anyway']);
    expect(element('#performance-section-tab-complock').textContent).toBe('CompLock2');
    expect(element('#performance-section-tab-history').textContent).toBe('Recovery');
  });

  it.each([
    ['Intel(R) Core(TM) i7-12700K CPU @ 3.60GHz', 'NVIDIA GeForce RTX 3080', 'Core i7-12700K · RTX 3080'],
    ['AMD Ryzen 9 7950X 16-Core Processor', 'NVIDIA GeForce GTX 1660 Ti', 'Ryzen 9 7950X · GTX 1660 Ti'],
    ['Intel® Xeon® W', 'AMD Radeon Pro W6800', 'Intel Xeon W · AMD Radeon Pro W6800'],
  ])('shortens %s and %s while preserving both full device names', async (cpu, gpu, short) => {
    api.getHardwareProfile.mockResolvedValue({ ...hardware,
      cpu: { ...hardware.cpu, model: cpu }, gpu: { ...hardware.gpu, model: gpu } });
    await mountAt();
    const line = element('[data-performance-hardware]');
    expect(line.textContent).toBe(short + ' · 16 GB · 360 Hz · DX11');
    expect(line.title).toContain(cpu + ' · ' + gpu);
  });

  it('keeps the setup usable after a failed hardware read', async () => {
    api.getHardwareProfile.mockRejectedValue(new Error());
    await mountAt();
    expect(screen.getByText('Hardware details unavailable')).toBeTruthy();
    expect(master().disabled).toBe(false);
  });

  it('moves and wraps focus on the section tabs without losing the Setup draft', async () => {
    await mountAt();
    await click(element('[data-goal="clearer"]'));
    let current = element('#performance-section-tab-setup');
    for (const [key, target] of [
      ['ArrowRight', 'complock'], ['End', 'history'], ['ArrowRight', 'setup'],
      ['ArrowLeft', 'history'], ['Home', 'setup'],
    ]) {
      fireEvent.keyDown(current, { key });
      expect(current.tabIndex).toBe(-1);
      current = element(`#performance-section-tab-${target}`);
      expect(document.activeElement).toBe(current);
      expect(current.tabIndex).toBe(0);
      expect(current.getAttribute('aria-selected')).toBe('true');
      expect(element('#performance-section').getAttribute('aria-labelledby')).toBe(current.id);
    }
    expect(element('[data-goal="clearer"]').getAttribute('aria-pressed')).toBe('true');
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('offers keyboard navigation, community credits and no internal module preset', async () => {
    await mountAt();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Guided' }), { key: 'ArrowRight' });
    expect(document.activeElement?.id).toBe('performance-start-tab-community');
    const radios = screen.getAllByRole<HTMLInputElement>('radio');
    expect(radios).toHaveLength(PRESETS.length - 1);
    expect(radios[0].checked).toBe(true);
    expect(screen.queryByText('Internal preset')).toBeNull();
    expect(element('[data-preset="sqooky-default"] img')).toBeTruthy();
    expect(element('[data-preset="boot-max-fps"] [aria-hidden]').textContent).toBe('b');
    expect(element('[data-preset="grimoire-clean"]').className).toContain('border-accent');
    expect(screen.getByText('CompLock config')).toBeTruthy();
    await preset('sqooky-default');
    expect(screen.getByText(/Sqooky.*GPL-3.0/)).toBeTruthy();
    expect(screen.queryByText('c2.9')).toBeNull();
    expect(api.saveSettings).not.toHaveBeenCalled();
    await click('Discard');
    expect(radios[0].checked).toBe(true);
    expect(screen.queryByText('Pending changes')).toBeNull();
  });

  it('enables the saved choice directly and remembers it after the preview token commits', async () => {
    api = mockPerformance({ performanceConfigPresetId: 'sqooky-default',
      performanceConfigVersions: { 'sqooky-default': '2.8' }, performanceConfigOptIns: { 'sqooky-default': ['citadel_camera_fov'] } });
    await mountAt();
    await click(master());
    expect(api.previewPerformancePlan).toHaveBeenCalledWith(expect.objectContaining({
      presetId: 'sqooky-default', version: '2.8', optIns: ['citadel_camera_fov'],
    }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.commitPerformancePlan).toHaveBeenCalledWith('reviewed-engine');
    expect(api.recheck).toHaveBeenCalledOnce();
    expect(api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ performanceConfigPresetId: 'sqooky-default' }));
  });

  it('applies the draft using a fresh preview and offers one Undo for that write', async () => {
    await mountAt();
    await click(element('[data-goal="higher"]'));
    expect(element('[data-performance-pending]').textContent).not.toContain('layer off');
    expect(screen.queryByText('Turn on Higher FPS')).toBeNull();
    expect(element('[data-performance-review]').textContent).toBe('Review');
    api.previewPerformancePlan.mockResolvedValueOnce(plan({ planId: 'fresh-apply' }));
    api.getPerformanceHistory.mockResolvedValue([entry({ id: 'apply-change' })]);
    await click(element('[data-performance-apply]'));
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('fresh-apply');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Pending changes')).toBeNull();
    expect(element('[data-start]').dataset.start).toBe('guided');
    expect(element('[data-performance-undo]').textContent).toBe('Undo');
    const toast = useToastStore.getState().toasts.at(-1);
    expect(toast).toMatchObject({ tone: 'success', actionLabel: 'Undo' });
    await act(async () => { toast?.onAction?.(); });
    expect(api.undoLastPerformanceChange).toHaveBeenCalledExactlyOnceWith('apply-change');
  });

  it('never attaches a previous change to the toast for an unchanged setup', async () => {
    api.getPerformanceHistory.mockResolvedValue([entry()]);
    api.commitPerformancePlan.mockResolvedValue(applied('grimoire-clean'));
    await mountAt();
    await click(master());
    expect(useToastStore.getState().toasts.at(-1)?.onAction).toBeUndefined();
    expect(element('[data-performance-undo]')).toBeTruthy();
  });

  it('dismisses just the setup toast when changing starting points, drafting or opening a dialog', async () => {
    const unrelated = useToastStore.getState().showToast('Unrelated download');
    const ids = () => useToastStore.getState().toasts.map(toast => toast.id);
    await mountAt();
    await click('Turn on Higher FPS');
    expect(ids()).toHaveLength(2);
    await tab('Community');
    expect(ids()).toEqual([unrelated]);
    await click(master());
    expect(ids()).toHaveLength(2);
    await preset('sqooky-default');
    expect(ids()).toEqual([unrelated]);
    await click('Discard');
    await click(master());
    expect(ids()).toHaveLength(2);
    await click('Check my setup');
    expect(ids()).toEqual([unrelated]);
  });

  it('clears module success on a new module edit or an engine review', async () => {
    await mountAt('/settings/performance?tab=complock');
    const toggle = () => click(screen.getByRole('switch', { name: 'Select Particle Pruning' }));
    const apply = () => click(element('[data-performance-apply]'));
    await toggle();
    await apply();
    expect(useToastStore.getState().toasts).toHaveLength(1);
    await toggle();
    expect(useToastStore.getState().toasts).toHaveLength(0);
    await apply();
    expect(useToastStore.getState().toasts).toHaveLength(1);
    await tab('Setup');
    await click(element('[data-guided-review]'));
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it('opens the review on a blocker and rechecks the exact option before committing', async () => {
    await mountAt();
    await click(element('[data-goal="higher"]'));
    api.previewPerformancePlan.mockResolvedValueOnce(plan({ blockers: ['clothConflict'] }));
    await click(element('[data-performance-apply]'));
    expect(reviewApply().disabled).toBe(true);
    expect(button('Apply exact config').disabled).toBe(true);
    await click('Cancel');
    await click('Review');
    api.previewExactPerformancePlan.mockResolvedValueOnce(plan({ planId: 'blocked-exact', blockers: ['clothConflict'] }));
    await click('Apply exact config');
    expect(reviewApply().disabled).toBe(true);
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
    await click('Cancel');
    await click('Review');
    await click('Apply exact config');
    expect(api.previewExactPerformancePlan).toHaveBeenLastCalledWith('reviewed-engine');
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('exact');
  });

  it('does not commit a direct preview after leaving the page', async () => {
    const next = deferred<PerformancePlanPreview>();
    const view = await mountAt();
    api.previewPerformancePlan.mockReturnValueOnce(next.promise);
    await click(master());
    view.unmount();
    await act(async () => next.resolve(plan()));
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('uses the installed choice ahead of saved preferences and removes it on switch off', async () => {
    api = mockPerformance({ performanceConfigPresetId: 'optilock-fps' });
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default'));
    await mountAt();
    expect(master().checked).toBe(true);
    expect(element('[data-selected]').dataset.preset).toBe('sqooky-default');
    expect(element('[data-selected]').className).not.toContain('grayscale');
    await click(master());
    expect(api.removePerformanceConfig).toHaveBeenCalledOnce();
    expect(api.recheck).toHaveBeenCalledOnce();
  });

  it('keeps the default goal in the summary when adding its optional module first', async () => {
    await mountAt();
    await click(screen.getByRole('switch', { name: 'Add Ragdolls off from CompLock' }));
    const pending = element('[data-performance-pending]');
    expect(pending.textContent).toContain('Higher FPS · Clean FPS');
    expect(pending.textContent).not.toContain('layer off');
    expect(screen.queryByText('Turn on Higher FPS')).toBeNull();
    await click('Review');
    expect(api.previewComplockInstall).toHaveBeenCalledWith({
      performance: expect.objectContaining({ presetId: 'grimoire-clean', optIns: [], layers: { experimental: false } }),
      selections: [{ componentId: 'ragdolls' }],
    });
  });

  it('keeps visual and display layers intact for smoother fights, with a separately selected CompLock recommendation', async () => {
    await mountAt();
    await click(element('[data-goal="smoother"]'));
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
    await click(screen.getByRole('switch', { name: 'Add Sound stack update cap from CompLock' }));
    await click('Review');
    expect(api.previewComplockInstall).toHaveBeenCalledWith({
      performance: expect.objectContaining({
        presetId: 'grimoire-clean', safetyShield: true, optIns: [], allowDisplayOverrides: false, allowedKeys: [],
        layers: expect.objectContaining({ 'shadows-fog': false, 'textures-memory': false, 'draw-distance': false }),
      }),
      selections: [{ componentId: 'soundcap' }],
    });
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it('stages a switch while active and explains changes, precedence, warnings and what stays intact', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default'));
    await mountAt();
    await preset('optilock-fps');
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await click('Review');
    expect(screen.getByText(/Preserves your HUD, resolution/)).toBeTruthy();
    await click(/^Changes/);
    await click(/^CPU & engine/);
    expect(screen.getByText('Engine/Threads')).toBeTruthy();
    await click(/^Source conflicts/);
    expect(screen.getByText('no-cloth wins').nextElementSibling?.textContent).toBe('false');
    expect(screen.getByText('Overrides sqooky-default').nextElementSibling?.textContent).toBe('true');
    expect(screen.getByText('Setup notes')).toBeTruthy();
    await click('Cancel');
    expect(screen.getByText('Pending changes')).toBeTruthy();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('keeps hard limits locked and waits for the replacement preview when allowing one engine key', async () => {
    const next = deferred<PerformancePlanPreview>();
    api.previewPerformancePlan.mockResolvedValueOnce(plan()).mockResolvedValueOnce(plan()).mockReturnValueOnce(next.promise);
    await mountAt();
    await click(element('[data-goal="higher"]'));
    await click('Review');
    await click(/^Skipped for your PC/);
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getAllByRole('checkbox')).toHaveLength(1);
    await click(dialog.getByRole('checkbox', { name: 'Allow ConVars/r_queue' }));
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({ allowedKeys: ['ConVars/r_queue'] }));
    expect(reviewApply().disabled).toBe(true);
    await act(async () => next.resolve(plan({ planId: 'exception-token', heldBack: plan().heldBack.slice(1) })));
    await click(reviewApply());
    expect(api.commitPerformancePlan).toHaveBeenCalledWith('exception-token');
    expect(screen.queryByText('Pending changes')).toBeNull();
  });

  it('stages a PC tuning exception immediately without writing', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean', '2.9', { policyWithheld: ['ConVars/r_queue'] }));
    await mountAt();
    await click('Auto-tuned · 1 skipped');
    expect(screen.getByRole('dialog', { name: 'PC tuning filter' })).toBeTruthy();
    await click(screen.getByLabelText('Allow ConVars/r_queue'));
    await click('Done');
    expect(screen.getByText('Pending changes')).toBeTruthy();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('reviews PC tuning for existing settings and disables apply on coupled blockers', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean', '2.9', {
      needsSafetyReview: true, heldBackActiveCount: 3, policy: { safetyShield: false, allowedKeys: ['ConVars/r_queue'],
        allowDisplayOverrides: true, layers: { 'textures-memory': true } },
    }));
    api.previewPerformancePlan.mockResolvedValue(plan({ blockers: ['clothConflict'] }));
    await mountAt();
    expect(screen.getByText(/tune 3 settings/)).toBeTruthy();
    await click('Review tuning');
    expect(api.previewPerformancePlan).toHaveBeenCalledWith(expect.objectContaining({
      safetyShield: true, allowDisplayOverrides: false, allowedKeys: [], layers: {},
    }));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(reviewApply().disabled).toBe(true);
  });

  it('leaves failed commits staged and never saves them as the new preference', async () => {
    api.commitPerformancePlan.mockResolvedValue({ ...NOT_APPLIED, state: 'error', errorKey: 'stale' });
    await mountAt();
    await click(element('[data-goal="maximum"]'));
    await click('Review');
    await click(reviewApply());
    expect(screen.getByText('Pending changes')).toBeTruthy();
    expect(api.saveSettings).not.toHaveBeenCalled();
  });
});

describe('Community versions and Custom layers', () => {
  it('applies the exact author config from the pending bar with a fresh verified plan in two clicks', async () => {
    api = mockPerformance({ performanceConfigPresetId: 'grimoire-clean' });
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean', '2.9', { appliedOptIns: [] }));
    api.previewPerformancePlan.mockResolvedValue(plan({ planId: 'sqooky-preview', presetId: 'sqooky-default' }));
    api.previewExactPerformancePlan.mockResolvedValue(plan({ planId: 'sqooky-exact', presetId: 'sqooky-default', heldBack: [] }));
    await mountAt();
    await preset('sqooky-default');
    const bar = within(element('[data-performance-pending]'));
    expect(bar.getByText("Sqooky's Default · Auto-tuned (1 skipped for your PC)")).toBeTruthy();
    expect(bar.getByRole('button', { name: 'Apply auto-tuned' })).toBeTruthy();
    await click(bar.getByRole('button', { name: 'Apply exact' }));
    expect(api.previewExactPerformancePlan).toHaveBeenCalledExactlyOnceWith('sqooky-preview');
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('sqooky-exact');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(element('[data-start]').dataset.start).toBe('community');
    expect(api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ performanceConfigPresetId: 'sqooky-default' }));
  });

  it('keeps the draft and blocks the write when an exact preview expires', async () => {
    await mountAt();
    await tab('Community');
    await preset('sqooky-default');
    api.previewExactPerformancePlan.mockRejectedValueOnce(new Error('PERFORMANCE_STALE'));
    await click(element('[data-performance-apply-exact]'));
    expect(screen.getByRole('alert').textContent).toMatch(/selected version changed/);
    expect(reviewApply().disabled).toBe(true);
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await click('Cancel');
    expect(element('[data-performance-pending]').textContent).toContain("Sqooky's Default");
    await click('Review');
    expect(reviewApply().textContent).toBe('Apply auto-tuned');
    expect(reviewApply().disabled).toBe(false);
  });

  it('checks scripts and commits only the combined token when applying exact with module changes', async () => {
    api.previewComplockInstall.mockResolvedValue(batch({ safety: [safety], performance: plan({ heldBack: [] }) }));
    await mountAt();
    await tab('Community');
    await preset('sqooky-default');
    await tab('CompLock');
    await click(screen.getByLabelText('Select HUD++'));
    await click(element('[data-performance-apply-exact]'));
    expect(api.previewComplockInstall).toHaveBeenCalledExactlyOnceWith({
      selections: [{ componentId: 'hud', variantId: 'stock' }],
      performance: expect.objectContaining({ presetId: 'sqooky-default', safetyShield: false, allowDisplayOverrides: false }),
    });
    expect(reviewApply().disabled).toBe(true);
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click(screen.getByLabelText('Allow HUD++ scripts to run'));
    await click(reviewApply());
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', [safety.report.fingerprint]);
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('keeps seven adjustable skips distinct from seven OS/API exclusions in all three views', async () => {
    const base = plan().heldBack[0];
    const actionable = Array.from({ length: 7 }, (_, i) => ({ ...base, id: 'ConVars/threads' + i, reason: 'threading' as const }));
    const other = Array.from({ length: 7 }, (_, i) => ({
      ...base, id: 'RenderSystem/Linux' + i, tier: 'hardware' as const, reason: 'platform' as const,
    }));
    api.previewPerformancePlan.mockResolvedValue(plan({ heldBack: [...other, ...actionable] }));
    await mountAt();
    await tab('Community');
    await preset('sqooky-default');
    expect(element('[data-performance-pending]').textContent).toContain("Sqooky's Default · Auto-tuned (7 skipped for your PC)");
    await click('Auto-tuned · 7 skipped');
    const filter = within(screen.getByRole('dialog'));
    expect(filter.getByText('7 settings skipped for your PC')).toBeTruthy();
    expect(filter.getAllByRole('checkbox')).toHaveLength(7);
    expect(filter.getAllByText('Changes CPU thread scheduling')[0].nextElementSibling?.textContent).toBe('ConVars/threads0 = 0');
    await click('Done');
    await click('Review');
    expect(reviewApply().textContent).toBe('Apply auto-tuned');
    expect(button('Apply exact config')).toBeTruthy();
    const disclosure = button('Skipped for your PC (7)');
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    const platform = element('[data-tuning-group="other"]') as HTMLDetailsElement;
    expect(platform.open).toBe(false);
    expect(platform.querySelector('summary')?.textContent).toBe('7 settings for other OS/API ignored');
    expect(platform.querySelector('input')).toBeNull();
    await click(disclosure);
    expect(within(screen.getByRole('dialog')).getAllByRole('checkbox')).toHaveLength(7);
    expect(screen.queryByText(/14 skipped/)).toBeNull();
  });

  it('counts the staged, adjustable settings first and keeps other platforms out of exact config', async () => {
    const [engine, display] = plan().heldBack;
    const texture = { ...engine, id: 'ConVars/r_texture_stream_mip_bias', tier: 'hardware' as const, reason: 'textureBudget' as const };
    const ignored = ['renderer', 'platform', 'vendor'] as const;
    const other = ignored.map(reason => ({ ...texture, id: 'RenderSystem/' + reason, reason }));
    const locked = { ...engine, id: 'ConVars/sv_cheats', tier: 'blocked' as const, reason: 'protectedKey' as const };
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean', '2.9', { policyWithheld: ['outdated'] }));
    api.previewPerformancePlan.mockImplementation(async request => plan({
      heldBack: request.presetId === 'grimoire-clean' ? [engine] : [
        ...other, display, locked, ...(request.safetyShield ? [engine] : []),
        ...(!request.allowedKeys?.includes(texture.id) ? [texture] : []),
      ],
    }));
    await mountAt();
    expect(element('#settings-performance-shield').textContent).toBe('Auto-tuned · 1 skipped');
    await preset('sqooky-default');
    await click('Auto-tuned · 2 skipped');
    const filter = within(screen.getByRole('dialog'));
    expect(filter.getAllByRole('checkbox').map(box => box.getAttribute('aria-label')))
      .toEqual(['Allow ' + engine.id, 'Allow ' + texture.id]);
    const details = element('[data-tuning-group="other"]') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.lastElementChild?.querySelector('input')).toBeNull();
    expect(details.querySelector('summary')?.textContent).toBe('3 settings for other OS/API ignored');
    expect(details.nextElementSibling).toBeNull();
    expect(filter.getByLabelText('Allow ' + texture.id).compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await click(filter.getByRole('switch', { name: /Use exact author config/ }));
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({
      presetId: 'sqooky-default', safetyShield: false, allowDisplayOverrides: false, allowedKeys: [texture.id],
    }));
    await click('Done');
    expect(element('#settings-performance-shield').textContent).toBe('Exact author config');
    const exact = screen.getByRole<HTMLInputElement>('switch', { name: /Use exact author config/ });
    expect(exact.checked).toBe(true);
    await click(exact);
    expect(element('#settings-performance-shield').textContent).toBe('Auto-tuned · 2 skipped');
    await click(exact);
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    api.previewPerformancePlan.mockClear();
    await click(element('[data-performance-apply]'));
    expect(api.previewPerformancePlan).toHaveBeenNthCalledWith(1, expect.objectContaining({
      safetyShield: false, allowDisplayOverrides: false, allowedKeys: [texture.id],
    }));
    expect(api.commitPerformancePlan).toHaveBeenCalledOnce();
  });

  it('ignores late counts from a previous preset and never lists a zero skip count', async () => {
    const slow = deferred<PerformancePlanPreview>();
    await mountAt();
    await tab('Community');
    api.previewPerformancePlan.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(plan({ heldBack: [] }));
    await preset('sqooky-default');
    expect(screen.getByRole<HTMLInputElement>('switch', { name: /Use exact author config/ }).disabled).toBe(true);
    expect(document.querySelector('[data-performance-apply-exact]')).toBeNull();
    await preset('optilock-fps');
    await act(async () => slow.resolve(plan()));
    expect(element('#settings-performance-shield').textContent).toBe('Auto-tuned');
    expect(document.querySelector('[data-performance-apply-exact]')).toBeNull();
  });

  it('keeps previous exceptions for another renderer in the closed platform group', async () => {
    const id = 'RenderSystem/VulkanOnly_Linux';
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default', '2.9', {
      policy: { allowedKeys: [id] }, policyWithheld: [id],
    }));
    api.previewPerformancePlan.mockResolvedValue(plan({ heldBack: [
      { ...plan().heldBack[0], id, tier: 'hardware', reason: 'platform' },
    ] }));
    await mountAt();
    await click('Auto-tuned');
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.queryByRole('checkbox')).toBeNull();
    expect(element('details[data-tuning-group="other"]').textContent).toContain(id);
  });

  it('requires explicit OptiLock display consent and stages the release-specific shadows choice', async () => {
    await mountAt();
    await tab('Community');
    await preset('optilock-ultra-potato');
    const consent = screen.getByRole<HTMLInputElement>('checkbox', { name: /Allow OptiLock/ });
    expect(consent.checked).toBe(false);
    expect(screen.getByText(/preserves resolution, monitor, refresh rate/)).toBeTruthy();
    await click(consent);
    await tab('On');
    await click('Review');
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({
      allowDisplayOverrides: true, videoVariant: 'shadows',
    }));
    await click('Cancel');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '2.8' } });
    expect(screen.queryByRole('tab', { name: 'On' })).toBeNull();
    expect(consent.checked).toBe(false);
    await click('Review');
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({ version: '2.8', allowDisplayOverrides: false }));
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('previews all eight layers and stages gameplay, pins and layer choices together', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default', '2.9', { managedConvarValues: {
      citadel_trooper_glow_disabled: '0',
    } }));
    await mountAt();
    await tab('Custom');
    expect(screen.getByRole('heading', { name: 'Custom settings' })).toBeTruthy();
    expect(screen.getByText("Editing: Sqooky's Default")).toBeTruthy();
    expect(document.querySelectorAll('[data-layer]')).toHaveLength(8);
    const engine = within(element('[data-layer="cpu-engine"]'));
    expect(engine.getByText('1 applied')).toBeTruthy();
    expect(engine.getByText('1 skipped for your PC')).toBeTruthy();
    expect(engine.getByText(/CPU cores and prepares frames/)).toBeTruthy();
    expect(screen.queryByText('0 skipped for your PC')).toBeNull();
    expect(within(element('[data-layer="audio"]')).getByText('No changes')).toBeTruthy();
    await click(engine.getByRole('switch'));
    expect(engine.getByText('1 setting')).toBeTruthy();
    expect(engine.getByText('1 skipped for your PC')).toBeTruthy();
    await click(screen.getByLabelText('citadel_trooper_glow_disabled'));
    expect(element('[data-performance-pending]').textContent).toContain('2 gameplay settings on');
    fireEvent.change(screen.getByPlaceholderText('r_shadows'), { target: { value: 'r_shadows' } });
    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '0' } });
    await click('Pin value');
    await click('Review');
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({
      version: '2.9', layers: { 'cpu-engine': false }, optIns: ['citadel_boss_glow_disabled', 'citadel_camera_fov'],
      pinnedUpdates: { r_shadows: { value: '0', enabled: true } },
    }));
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await click('Cancel');
    await click('Launch without performance changes');
    expect(api.launchWithoutPerformance).toHaveBeenCalledOnce();
  });

  it('distinguishes held pins and file tools while active', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default', '2.9', {
      pinnedConvars: { r_queue: { value: '0', enabled: true } }, handEdited: true,
    }));
    await mountAt();
    expect(screen.getByText(/Includes changes you made/)).toBeTruthy();
    await tab('Custom');
    expect(screen.getByText('Saved, skipped for your PC')).toBeTruthy();
    expect(button('Edit the file by hand')).toBeTruthy();
  });

  it('checks on request, offers to keep the current release, and commits only the reviewed upstream token', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default'));
    api.checkPerformanceLatest.mockResolvedValue(remote);
    await mountAt();
    expect(api.checkPerformanceLatest).not.toHaveBeenCalled();
    await click('Check for updates');
    expect(api.checkPerformanceLatest).toHaveBeenCalledWith('sqooky-default', true);
    await click('Review update');
    expect(api.getPerformanceUpstreamDiff).toHaveBeenCalledWith('sqooky-default', false, undefined);
    expect(screen.getByText(/5 added, 2 changed, 1 removed/)).toBeTruthy();
    expect(screen.getByText('New or changed settings skipped for your PC')).toBeTruthy();
    await click('Keep current');
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await click('Review update');
    await click(reviewApply());
    expect(api.commitPerformancePlan).toHaveBeenCalledWith('reviewed-upstream');
  });

  it('can apply the exact reviewed update without changing versions or asking twice', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default'));
    api.checkPerformanceLatest.mockResolvedValue(remote);
    api.previewExactPerformancePlan.mockResolvedValue(plan({ planId: 'exact-upstream', version: '3.0', presetId: 'sqooky-default' }));
    await mountAt();
    await click('Check for updates');
    await click('Review update');
    await click('Apply exact config');
    expect(api.previewExactPerformancePlan).toHaveBeenCalledExactlyOnceWith('reviewed-upstream');
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('exact-upstream');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps drafts intact when a player explicitly checks a newly selected community preset', async () => {
    api.checkPerformanceLatest.mockResolvedValue(remote);
    await mountAt();
    await tab('Community');
    await preset('sqooky-default');
    await tab('Custom');
    await click(within(element('[data-layer="audio"]')).getByRole('switch'));
    await tab('Community');
    await click('Check for updates');
    await click('Review update');
    expect(api.getPerformanceUpstreamDiff).toHaveBeenCalledWith('sqooky-default', false, expect.objectContaining({
      presetId: 'sqooky-default', layers: { audio: false }, replaceLayers: true,
    }));
    await click('Keep current');
    expect(screen.getByText('Pending changes')).toBeTruthy();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await tab('CompLock');
    await click(screen.getByRole('switch', { name: 'Select No Cloth' }));
    expect(button('Review update').disabled).toBe(true);
    expect(screen.getByText(/Apply or discard your module changes/)).toBeTruthy();
  });

  it('recognizes an author revision under the same label and does not upgrade during a gameplay change', async () => {
    const release = PRESETS.find(p => p.id === 'sqooky-default')!.versions[0];
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default', '2.9', { appliedRelease: release }));
    api.getPerformanceLatestInfo.mockResolvedValue({ ...remote, version: '2.9' });
    await mountAt();
    expect(button('Review update')).toBeTruthy();
    await tab('Custom');
    await click(screen.getByLabelText('citadel_trooper_glow_disabled'));
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({ version: '2.9' }));
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('respects a deliberate rollback and disabled tracking without hiding manual checks', async () => {
    api = mockPerformance({ performanceConfigVersions: { 'sqooky-default': '2.8' }, performanceTrackLatest: false });
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default', '2.8'));
    await mountAt();
    expect(api.getPerformanceLatestInfo).not.toHaveBeenCalled();
    expect(screen.queryByText('Review update')).toBeNull();
    expect(button('Check for updates')).toBeTruthy();
  });
});

describe('Recovery and history', () => {
  it('distinguishes available recovery from an empty history or an exhausted undo stack', async () => {
    await mountAt('/settings/performance?tab=history');
    expect(button('Undo last change').disabled).toBe(true);
    expect(button('Restore last working setup').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    api.getPerformanceHistory.mockResolvedValue([entry({ canUndo: false, working: false })]);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(button('Undo last change').disabled).toBe(true);
    expect(button('Restore last working setup').disabled).toBe(true);
    expect(api.undoLastPerformanceChange).not.toHaveBeenCalled();
  });

  it('acknowledges only the working approval and keeps one-click undo available', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean', '2.9', { approvedDigest: 'active-digest' }));
    api.getPerformanceHistory.mockResolvedValue([entry()]);
    const view = await mountAt();
    await click('Keep');
    expect(screen.queryByText('How did your last session feel?')).toBeNull();
    view.unmount();
    await mountAt();
    expect(screen.queryByText('How did your last session feel?')).toBeNull();
    await click('Undo');
    expect(api.undoLastPerformanceChange).toHaveBeenCalledOnce();
  });

  it('offers dated restores, working setup and the CompLock snapshot when retained', async () => {
    api.getPerformanceHistory.mockResolvedValue([entry(), entry({ id: 'older', createdAt: '2026-10-01T13:00:00Z' })]);
    api.getComplockSetup.mockResolvedValue(setup({ canRollback: true }));
    await mountAt('/settings/performance?tab=history');
    expect(document.querySelectorAll('[data-history-entry]')).toHaveLength(2);
    expect(element('[data-history-entry="older"] time').title).toBe('abc123');
    expect(element('[data-history-entry="older"]').textContent).not.toContain('abc123');
    await click(/Restore Clean FPS from/);
    expect(api.restorePerformanceHistoryEntry).toHaveBeenCalledWith('older');
    await click('Restore last working setup');
    expect(api.restoreLastWorkingPerformanceSetup).toHaveBeenCalledOnce();
    await click('Roll back last CompLock change');
    expect(api.rollbackComplockUpdate).toHaveBeenCalledOnce();
  });

  it('runs Patch Guard manually, including a deferred check, and changes only the selected policy', async () => {
    api.runPatchGuard.mockResolvedValue({ policy: 'strict', deferred: 'game-running', build: setup().build, findings: [] });
    await mountAt();
    await tab('Recovery');
    expect(element('#performance-section-tab-history').getAttribute('aria-selected')).toBe('true');
    await tab('Pause all');
    expect(api.setPatchGuardPolicy).toHaveBeenCalledWith('strict');
    expect(api.runPatchGuard).not.toHaveBeenCalled();
    await click('Run Patch Guard check');
    expect(api.runPatchGuard).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toMatch(/Deadlock/);
    expect(useAppStore.getState().loadMods).not.toHaveBeenCalled();
  });

  it('explains unmarked settings without suggesting a restore', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue({ ...NOT_APPLIED, state: 'unmanaged', unmanagedConvarsMatch: true });
    await mountAt();
    expect(screen.getByText(/Grimoire no longer manages them/)).toBeTruthy();
    expect(screen.queryByText('Restore')).toBeNull();
  });

  it('restores the wiped file through recovery without muting the notice', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue({ ...NOT_APPLIED, state: 'wiped' });
    await mountAt();
    expect(element('[data-attention="wiped"]').className).not.toContain('opacity-60');
    await click('Restore');
    expect(api.reapplyWipedPerformanceConfig).toHaveBeenCalledOnce();
  });

  it('offers dismissal if the user removed a config while mod paths still work', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue({ ...NOT_APPLIED, state: 'wiped' });
    useGameinfoStore.setState({ gameinfo: { configured: true } as GameinfoStatus });
    await mountAt();
    await click('Dismiss');
    expect(api.removePerformanceConfig).toHaveBeenCalledOnce();
  });

  it('leaves the backup accessible and blocks enabling over damage', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue({ ...NOT_APPLIED, state: 'error', canRestoreBackup: true });
    await mountAt();
    expect(master().disabled).toBe(true);
    expect(screen.queryByText('Turn on Higher FPS')).toBeNull();
    await click('Restore backup');
    expect(api.restorePerformanceConfigBackup).toHaveBeenCalledOnce();
  });
});
