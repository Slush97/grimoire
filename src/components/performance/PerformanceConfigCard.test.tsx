// @vitest-environment jsdom

import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useAppStore } from '../../stores/appStore';
import { useToastStore } from '../../stores/toastStore';
import type { GameinfoStatus, PerformancePlanPreview } from '../../types/electron';
import { applied, batch, entry, hardware, installed, NO_LATEST, NOT_APPLIED, plan, PRESETS, safety, setup, update } from './performanceFixtures';
import { button, cancelDialog, click, deferred, element, mockPerformance, mountAt, openWorkbench, reviewApply, tab } from './performanceTestUtils';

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

  it('turns on Clean FPS directly', async () => {
    await mountAt();
    await click('Turn on Clean FPS');
    expectEngineOnly();
  });

  it('switches from Sqooky to Clean FPS on Setup', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default'));
    await mountAt();
    await click(element('[data-preset="grimoire-clean"] input'));
    api.previewPerformancePlan.mockClear();
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean'));
    await click(element('[data-performance-apply]'));
    expect(api.previewPerformancePlan).toHaveBeenNthCalledWith(1, expect.objectContaining({ presetId: 'grimoire-clean' }));
    expectEngineOnly();
  });

  it.each(['Apply', 'Exact', 'Review details'])('applies Sqooky through %s', async action => {
    await mountAt();
    await preset('sqooky-default');
    if (action === 'Exact') await click(element('[data-performance-apply-exact]'));
    api.previewPerformancePlan.mockClear();
    await click(action === 'Review details' ? action : 'Apply');
    if (action === 'Review details') await click(reviewApply());
    expect(api.previewPerformancePlan).toHaveBeenNthCalledWith(1, expect.objectContaining({
      presetId: 'sqooky-default', safetyShield: action !== 'Exact',
    }));
    expectEngineOnly();
  });

  it('applies a Custom layer change', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default'));
    await mountAt();
    await openWorkbench('Custom layers');
    await click(within(element('[data-layer="audio"]')).getByRole('switch'));
    api.previewPerformancePlan.mockClear();
    await click(element('[data-performance-apply]'));
    expect(api.previewPerformancePlan).toHaveBeenNthCalledWith(1, expect.objectContaining({ layers: { audio: false } }));
    expectEngineOnly();
  });
});

describe('Performance Hub', () => {
  it('shows only Setup and Tools with four FPS cards, local hardware and one quick action', async () => {
    await mountAt();
    expect(screen.getAllByRole('tab').map(item => item.textContent)).toEqual(['Setup', 'Tools']);
    expect(element('#performance-section-tab-setup').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Performance off')).toBeTruthy();
    expect(button('Turn on Clean FPS')).toBeTruthy();
    expect(document.querySelector('[data-performance-pending]')).toBeNull();
    expect(screen.queryByText('Check my setup')).toBeNull();
    expect(screen.queryByText('Share or import setup')).toBeNull();
    expect(document.querySelector('#settings-performance-shield')).toBeNull();
    expect(element('[data-performance-hardware]').textContent)
      .toBe('Ryzen 7 7800X3D · RX 9070 XT · 16 GB · 360 Hz · DX11');
    expect(element('[data-performance-hardware]').title).toContain('AMD Ryzen 7 7800X3D 8-Core Processor · AMD Radeon RX 9070 XT');
    expect(element('[data-performance-presets]').getAttribute('aria-expanded')).toBe('false');
    expect(element('[data-selected]').dataset.preset).toBe('grimoire-clean');
    expect(element('[data-selected]').className).toContain('border-accent');
    expect(element('[data-selected]').textContent).toContain('Selected');
    const cards = [...document.querySelectorAll<HTMLElement>('[data-preset]')];
    expect(cards.map(card => card.dataset.preset)).toEqual(['grimoire-clean', 'sqooky-default', 'optilock-fps', 'boot-max-fps']);
    expect(cards.map(card => card.querySelector('[data-pips]')?.getAttribute('data-pips'))).toEqual(['2', '2', '3', '4']);
    for (const [index, tag] of ['Recommended', 'Popular', 'Competitive', 'Maximum'].entries()) {
      expect(cards[index].textContent).toContain(tag);
    }
    expect(cards.at(-1)!.compareDocumentPosition(element('#settings-performance-complock')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(api.checkPerformanceLatest).not.toHaveBeenCalled();
    expect(api.getPerformanceLatestInfo).not.toHaveBeenCalled();
    expect(api.getComplockCatalog).toHaveBeenCalledOnce();
    expect(api.previewPerformancePlan).not.toHaveBeenCalled();
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
  });

  it('turns on Clean FPS in one click and marks the card active after the refresh', async () => {
    await mountAt();
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean'));
    await click('Turn on Clean FPS');
    expect(api.previewPerformancePlan).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      presetId: 'grimoire-clean', layers: {}, safetyShield: true, allowDisplayOverrides: false,
    }));
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('reviewed-engine');
    expect(element('[data-start]').dataset.start).toBe('featured');
    expect(element('[data-preset="grimoire-clean"]').textContent).toContain('Active');
    expect(screen.queryByText('Selected')).toBeNull();
    expect(screen.queryByText('Turn on Clean FPS')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('always shows an active preset outside the featured four, even after collapsing the workbench', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('optilock-ultra-potato'));
    await mountAt();
    expect(element('[data-performance-presets]').getAttribute('aria-expanded')).toBe('true');
    expect(element('[data-selected]').dataset.preset).toBe('optilock-ultra-potato');
    expect(element('[data-selected]').textContent).toContain('Active');
    await click('All presets & custom');
    expect(document.querySelectorAll('[data-preset]')).toHaveLength(4);
    expect(element('[data-performance-status]').textContent).toBe('OptiLock Ultra Potato');
    expect(element('[data-performance-view="setup"]').textContent).toContain('OptiLock Ultra Potato');
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('can review the preselected preset before committing and handles a blocked quick apply', async () => {
    await mountAt();
    await preset('grimoire-clean');
    await click('Review details');
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await cancelDialog();
    expect(element('[data-performance-pending]')).toBeTruthy();
    await click('Cancel');
    expect(document.querySelector('[data-performance-pending]')).toBeNull();
    api.previewPerformancePlan.mockResolvedValueOnce(plan({ blockers: ['clothConflict'] }));
    await click(element('[data-guided-apply]'));
    expect(reviewApply().disabled).toBe(true);
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('names the paused module and keeps the Setup pause and CompLock update counts separate', async () => {
    api.getComplockSetup.mockResolvedValue(setup({
      installed: [installed(), installed({ componentId: 'hud', name: 'HUD++', pauseState: 'paused-patch', enabled: false })],
      cachedUpdates: [update, { ...update, componentId: 'hud' }],
    }));
    await mountAt();
    const message = element('[data-attention="patch"]');
    expect(message.textContent).toContain('Deadlock updated, so Grimoire paused HUD++ to avoid crashes. 1 other mod is still active.');
    expect(within(message).getAllByRole('button').map(b => b.textContent)).toEqual(['Update & restore', 'Play without HUD++', 'Enable anyway']);
    expect(element('#performance-section-tab-setup').textContent).toBe('Setup1');
    expect(element('[data-complock-updates]').textContent).toBe('1 update');
    expect(button('1 CompLock update available')).toBeTruthy();
    expect(element('#performance-section-tab-history').textContent).toBe('Tools');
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
    await click(element('[data-preset="optilock-fps"] input'));
    let current = element('#performance-section-tab-setup');
    for (const [key, target] of [
      ['ArrowRight', 'history'], ['ArrowRight', 'setup'], ['End', 'history'],
      ['Home', 'setup'], ['ArrowLeft', 'history'], ['ArrowRight', 'setup'],
    ]) {
      fireEvent.keyDown(current, { key });
      expect(current.tabIndex).toBe(-1);
      current = element(`#performance-section-tab-${target}`);
      expect(document.activeElement).toBe(current);
      expect(current.tabIndex).toBe(0);
      expect(current.getAttribute('aria-selected')).toBe('true');
      expect(element('#performance-section').getAttribute('aria-labelledby')).toBe(current.id);
    }
    expect(element('[data-selected]').dataset.preset).toBe('optilock-fps');
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('offers keyboard navigation, community credits and no internal module preset', async () => {
    await mountAt();
    await click('All presets & custom');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Community presets' }), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Custom layers' }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Community presets' }));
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
    await click('Cancel');
    expect(radios[0].checked).toBe(true);
    expect(document.querySelector('[data-performance-pending]')).toBeNull();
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
    await click(element('[data-preset="grimoire-clean"] input'));
    expect(element('[data-performance-pending]').textContent).not.toContain('layer off');
    expect(screen.queryByText('Turn on Clean FPS')).toBeNull();
    expect(element('[data-performance-review]').textContent).toBe('Review details');
    api.previewPerformancePlan.mockResolvedValueOnce(plan({ planId: 'fresh-apply' }));
    api.getPerformanceHistory.mockResolvedValue([entry({ id: 'apply-change' })]);
    await click(element('[data-performance-apply]'));
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('fresh-apply');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('[data-performance-pending]')).toBeNull();
    expect(element('[data-start]').dataset.start).toBe('featured');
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

  it('dismisses just the setup toast when opening the workbench, drafting or opening a dialog', async () => {
    const unrelated = useToastStore.getState().showToast('Unrelated download');
    const ids = () => useToastStore.getState().toasts.map(toast => toast.id);
    await mountAt();
    await click('Turn on Clean FPS');
    expect(ids()).toHaveLength(2);
    await openWorkbench('Community presets');
    expect(ids()).toEqual([unrelated]);
    await click(master());
    expect(ids()).toHaveLength(2);
    await preset('sqooky-default');
    expect(ids()).toEqual([unrelated]);
    await click('Cancel');
    await click(master());
    expect(ids()).toHaveLength(2);
    await tab('Tools');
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
    await preset('grimoire-clean');
    await click('Review details');
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it('opens the review on a blocker and rechecks the exact option before committing', async () => {
    await mountAt();
    await click(element('[data-preset="grimoire-clean"] input'));
    api.previewPerformancePlan.mockResolvedValueOnce(plan({ blockers: ['clothConflict'] }));
    await click(element('[data-performance-apply]'));
    expect(reviewApply().disabled).toBe(true);
    expect(button('Apply exact config').disabled).toBe(true);
    await cancelDialog();
    await click('Review details');
    api.previewExactPerformancePlan.mockResolvedValueOnce(plan({ planId: 'blocked-exact', blockers: ['clothConflict'] }));
    await click('Apply exact config');
    expect(reviewApply().disabled).toBe(true);
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
    await cancelDialog();
    await click('Review details');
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

  it.each([['grimoire-clean', 'Clean FPS'], ['sqooky-default', "Sqooky's Default"]])(
    'stages %s and two modules on one screen, then commits one combined plan', async (id, name) => {
      await mountAt();
      await click(element(`[data-preset="${id}"]`));
      await click(screen.getByRole('switch', { name: 'Select Sound stack update cap' }));
      await click(screen.getByRole('switch', { name: 'Select Particle Pruning' }));
      expect(element('[data-performance-summary]').textContent).toBe(name + ' · Sound stack update cap · Particle Pruning');
      expect(within(element('[data-performance-actions]')).getAllByRole('button').map(b => b.textContent)).toEqual(['Cancel', 'Apply']);
      expect(screen.queryByText('Turn on Clean FPS')).toBeNull();
      expect(api.previewComplockInstall).not.toHaveBeenCalled();
      await click('Apply');
      expect(api.previewComplockInstall).toHaveBeenCalledExactlyOnceWith({
        performance: expect.objectContaining({ presetId: id, safetyShield: true, allowDisplayOverrides: false }),
        selections: [{ componentId: 'soundcap', variantId: 'stock' }, { componentId: 'particles', variantId: 'stock' }],
      });
      expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', []);
      expect(api.commitPerformancePlan).not.toHaveBeenCalled();
      expect(document.querySelector('[data-performance-pending]')).toBeNull();
    });

  it('cancels both halves of a draft without changing the installed setup', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean'));
    await mountAt();
    await preset('sqooky-default');
    await click(screen.getByRole('switch', { name: 'Select Sound stack update cap' }));
    await click('Cancel');
    expect(element('[data-selected]').dataset.preset).toBe('grimoire-clean');
    expect(screen.getByRole<HTMLInputElement>('switch', { name: 'Select Sound stack update cap' }).checked).toBe(false);
    expect(document.querySelector('[data-performance-pending]')).toBeNull();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it('stages a switch while active and explains changes, precedence, warnings and what stays intact', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default'));
    await mountAt();
    await preset('optilock-fps');
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await click('Review details');
    expect(screen.getByText(/Preserves your HUD, resolution/)).toBeTruthy();
    await click(/^Changes/);
    await click(/^CPU & engine/);
    expect(screen.getByText('Engine/Threads')).toBeTruthy();
    await click(/^Source conflicts/);
    expect(screen.getByText('no-cloth wins').nextElementSibling?.textContent).toBe('false');
    expect(screen.getByText('Overrides sqooky-default').nextElementSibling?.textContent).toBe('true');
    expect(screen.getByText('Setup notes')).toBeTruthy();
    await cancelDialog();
    expect(element('[data-performance-pending]')).toBeTruthy();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('keeps hard limits locked and waits for the replacement preview when allowing one engine key', async () => {
    const next = deferred<PerformancePlanPreview>();
    api.previewPerformancePlan.mockResolvedValueOnce(plan()).mockResolvedValueOnce(plan()).mockReturnValueOnce(next.promise);
    await mountAt();
    await click(element('[data-preset="grimoire-clean"] input'));
    await click('Review details');
    await click(/^Skipped for your PC/);
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getAllByRole('checkbox')).toHaveLength(1);
    await click(dialog.getByRole('checkbox', { name: 'Allow ConVars/r_queue' }));
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({ allowedKeys: ['ConVars/r_queue'] }));
    expect(reviewApply().disabled).toBe(true);
    await act(async () => next.resolve(plan({ planId: 'exception-token', heldBack: plan().heldBack.slice(1) })));
    await click(reviewApply());
    expect(api.commitPerformancePlan).toHaveBeenCalledWith('exception-token');
    expect(document.querySelector('[data-performance-pending]')).toBeNull();
  });

  it('stages a PC tuning exception immediately without writing', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean', '2.9', { policyWithheld: ['ConVars/r_queue'] }));
    await mountAt();
    await tab('Tools');
    expect(element('#settings-performance-shield').textContent).toContain('1 skipped');
    await click('PC tuning filter');
    expect(screen.getByRole('dialog', { name: 'PC tuning filter' })).toBeTruthy();
    await click(screen.getByLabelText('Allow ConVars/r_queue'));
    await click('Done');
    expect(element('[data-performance-pending]')).toBeTruthy();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('reviews PC tuning for existing settings and disables apply on coupled blockers', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean', '2.9', {
      needsSafetyReview: true, heldBackActiveCount: 3, policy: { safetyShield: false, allowedKeys: ['ConVars/r_queue'],
        allowDisplayOverrides: true, layers: { 'textures-memory': true } },
    }));
    api.previewPerformancePlan.mockResolvedValue(plan({ blockers: ['clothConflict'] }));
    await mountAt();
    expect(screen.queryByText(/tune 3 settings/)).toBeNull();
    expect(document.querySelector('[data-attention="tuning"]')).toBeNull();
    await tab('Tools');
    await click('PC tuning filter');
    await click('Review tuning for your current config');
    expect(api.previewPerformancePlan).toHaveBeenCalledWith(expect.objectContaining({
      safetyShield: true, allowDisplayOverrides: false, allowedKeys: [], layers: {},
    }));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(reviewApply().disabled).toBe(true);
  });

  it('leaves failed commits staged and never saves them as the new preference', async () => {
    api.commitPerformancePlan.mockResolvedValue({ ...NOT_APPLIED, state: 'error', errorKey: 'stale' });
    await mountAt();
    await click(element('[data-preset="boot-max-fps"] input'));
    await click('Review details');
    await click(reviewApply());
    expect(element('[data-performance-pending]')).toBeTruthy();
    expect(api.saveSettings).not.toHaveBeenCalled();
  });
});

describe('Community versions and Custom layers', () => {
  it('stages exact author config from the pending bar and obtains a fresh plan on Apply', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean', '2.9', { appliedOptIns: [] }));
    api.previewPerformancePlan.mockImplementation(async request => plan({
      presetId: 'sqooky-default', planId: request.safetyShield ? 'sqooky-preview' : 'sqooky-exact',
      heldBack: request.safetyShield ? plan().heldBack : [],
    }));
    await mountAt();
    await preset('sqooky-default');
    expect(element('[data-performance-summary]').textContent).toBe("Sqooky's Default");
    const actions = within(element('[data-performance-actions]'));
    expect(actions.getAllByRole('button').map(node => node.textContent)).toEqual(['Cancel', 'Apply']);
    const bar = within(element('[data-performance-pending]'));
    expect(bar.getByRole('button', { name: 'Review details' })).toBeTruthy();
    await click(bar.getByRole('checkbox', { name: 'Use exact author config' }));
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(element('[data-performance-summary]').textContent).toBe("Sqooky's Default · Exact author config");
    api.previewPerformancePlan.mockClear();
    await click(actions.getByRole('button', { name: 'Apply' }));
    expect(api.previewPerformancePlan).toHaveBeenNthCalledWith(1, expect.objectContaining({
      presetId: 'sqooky-default', safetyShield: false, allowDisplayOverrides: false,
    }));
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('sqooky-exact');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(element('[data-start]').dataset.start).toBe('featured');
    expect(api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ performanceConfigPresetId: 'sqooky-default' }));
  });

  it('keeps the draft and blocks the write when an exact preview expires', async () => {
    await mountAt();
    await openWorkbench('Community presets');
    await preset('sqooky-default');
    await click(element('[data-performance-apply-exact]'));
    api.previewPerformancePlan.mockRejectedValueOnce(new Error('PERFORMANCE_STALE'));
    await click(element('[data-performance-apply]'));
    expect(screen.getByRole('alert').textContent).toMatch(/selected version changed/);
    expect(reviewApply().disabled).toBe(true);
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await cancelDialog();
    expect(element('[data-performance-summary]').textContent).toContain("Sqooky's Default · Exact author config");
    await click(element('[data-performance-apply-exact]'));
    await click('Review details');
    expect(reviewApply().textContent).toBe('Apply auto-tuned');
    expect(reviewApply().disabled).toBe(false);
  });

  it('checks scripts and commits only the combined token when applying exact with module changes', async () => {
    api.previewComplockInstall.mockResolvedValue(batch({ safety: [safety], performance: plan({ heldBack: [] }) }));
    await mountAt();
    await openWorkbench('Community presets');
    await preset('sqooky-default');
    await click(screen.getByLabelText('Select HUD++'));
    await click(element('[data-performance-apply-exact]'));
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
    await click(element('[data-performance-apply]'));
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
    await openWorkbench('Community presets');
    await preset('sqooky-default');
    expect(element('[data-performance-summary]').textContent).toBe("Sqooky's Default");
    await tab('Tools');
    expect(element('#settings-performance-shield').textContent).toContain('7 skipped');
    await click('PC tuning filter');
    const filter = within(screen.getByRole('dialog'));
    expect(filter.getByText('7 settings skipped for your PC')).toBeTruthy();
    expect(filter.getAllByRole('checkbox')).toHaveLength(7);
    expect(filter.getAllByText('Changes CPU thread scheduling')[0].nextElementSibling?.textContent).toBe('ConVars/threads0 = 0');
    await click('Done');
    await click('Review details');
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
    await tab('Tools');
    expect(element('#settings-performance-shield').textContent).toContain('1 skipped');
    await tab('Setup');
    await preset('sqooky-default');
    await tab('Tools');
    expect(element('#settings-performance-shield').textContent).toContain('2 skipped');
    await click('PC tuning filter');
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
    expect(element('#settings-performance-shield').textContent).toContain('Exact author config');
    const exact = element('[data-performance-apply-exact]') as HTMLInputElement;
    expect(exact.checked).toBe(true);
    await click(exact);
    expect(element('#settings-performance-shield').textContent).toContain('2 skipped');
    await click(element('[data-performance-apply-exact]'));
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
    await openWorkbench('Community presets');
    api.previewPerformancePlan.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(plan({ heldBack: [] }));
    await preset('sqooky-default');
    expect(screen.getByRole<HTMLInputElement>('switch', { name: /Use exact author config/ }).disabled).toBe(true);
    expect(document.querySelector('[data-performance-apply-exact]')).toBeNull();
    await preset('optilock-fps');
    await act(async () => slow.resolve(plan()));
    await tab('Tools');
    expect(element('#settings-performance-shield').textContent).not.toMatch(/\d+ skipped/);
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
    await tab('Tools');
    await click('PC tuning filter');
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.queryByRole('checkbox')).toBeNull();
    expect(element('details[data-tuning-group="other"]').textContent).toContain(id);
  });

  it('requires explicit OptiLock display consent and stages the release-specific shadows choice', async () => {
    await mountAt();
    await openWorkbench('Community presets');
    await preset('optilock-ultra-potato');
    const consent = screen.getByRole<HTMLInputElement>('checkbox', { name: /Allow OptiLock/ });
    expect(consent.checked).toBe(false);
    expect(screen.getByText(/preserves resolution, monitor, refresh rate/)).toBeTruthy();
    await click(consent);
    await tab('On');
    await click('Review details');
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({
      allowDisplayOverrides: true, videoVariant: 'shadows',
    }));
    await cancelDialog();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '2.8' } });
    expect(screen.queryByRole('tab', { name: 'On' })).toBeNull();
    expect(consent.checked).toBe(false);
    await click('Review details');
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({ version: '2.8', allowDisplayOverrides: false }));
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('previews all eight layers and stages gameplay, pins and layer choices together', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default', '2.9', { managedConvarValues: {
      citadel_trooper_glow_disabled: '0',
    } }));
    await mountAt();
    await openWorkbench('Custom layers');
    expect(screen.getByRole('heading', { name: 'FPS config' })).toBeTruthy();
    expect(screen.getByText("Editing Sqooky's Default")).toBeTruthy();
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
    await click('Review details');
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({
      version: '2.9', layers: { 'cpu-engine': false }, optIns: ['citadel_boss_glow_disabled', 'citadel_camera_fov'],
      pinnedUpdates: { r_shadows: { value: '0', enabled: true } },
    }));
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await cancelDialog();
    await tab('Tools');
    await click('Launch without performance changes');
    expect(api.launchWithoutPerformance).toHaveBeenCalledOnce();
  });

  it('distinguishes held pins and file tools while active', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default', '2.9', {
      pinnedConvars: { r_queue: { value: '0', enabled: true } }, handEdited: true,
    }));
    await mountAt();
    await tab('Tools');
    expect(screen.getByText(/Includes changes you made/)).toBeTruthy();
    await tab('Setup');
    await openWorkbench('Custom layers');
    expect(screen.getByText('Saved, skipped for your PC')).toBeTruthy();
    expect(button('Edit the file by hand')).toBeTruthy();
  });

  it('checks on request, offers to keep the current release, and commits only the reviewed upstream token', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default'));
    api.checkPerformanceLatest.mockResolvedValue(remote);
    await mountAt();
    await openWorkbench('Community presets');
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
    await openWorkbench('Community presets');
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
    await openWorkbench('Community presets');
    await preset('sqooky-default');
    await openWorkbench('Custom layers');
    await click(within(element('[data-layer="audio"]')).getByRole('switch'));
    await openWorkbench('Community presets');
    await click('Check for updates');
    await click('Review update');
    expect(api.getPerformanceUpstreamDiff).toHaveBeenCalledWith('sqooky-default', false, expect.objectContaining({
      presetId: 'sqooky-default', layers: { audio: false }, replaceLayers: true,
    }));
    await click('Keep current');
    expect(element('[data-performance-pending]')).toBeTruthy();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await click('Show all (10)');
    await click(screen.getByRole('switch', { name: 'Select No Cloth' }));
    expect(button('Review update').disabled).toBe(true);
    expect(screen.getByText(/Apply or cancel your module changes/)).toBeTruthy();
  });

  it('recognizes an author revision under the same label and does not upgrade during a gameplay change', async () => {
    const release = PRESETS.find(p => p.id === 'sqooky-default')!.versions[0];
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default', '2.9', { appliedRelease: release }));
    api.getPerformanceLatestInfo.mockResolvedValue({ ...remote, version: '2.9' });
    await mountAt();
    expect(button('Review update')).toBeTruthy();
    await openWorkbench('Custom layers');
    await click(screen.getByLabelText('citadel_trooper_glow_disabled'));
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({ version: '2.9' }));
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('turns cached update suggestions off and on independently of manual checks and Apply', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default'));
    api.getPerformanceLatestInfo.mockResolvedValue(remote);
    await mountAt();
    expect(button('Review update')).toBeTruthy();
    expect(screen.queryByText('Track latest')).toBeNull();
    await openWorkbench('Community presets');
    const track = screen.getByRole<HTMLInputElement>('switch', { name: 'Track latest' });
    expect(track.checked).toBe(true);
    await click(track);
    expect(api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ performanceTrackLatest: false }));
    expect(screen.queryByText('Review update')).toBeNull();
    expect(button('Check for updates').disabled).toBe(false);
    await click(track);
    expect(api.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ performanceTrackLatest: true }));
    expect(button('Review update')).toBeTruthy();
    expect(api.checkPerformanceLatest).not.toHaveBeenCalled();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(document.querySelector('[data-performance-pending]')).toBeNull();
  });

  it('respects a deliberate rollback and disabled tracking without hiding manual checks', async () => {
    api = mockPerformance({ performanceConfigVersions: { 'sqooky-default': '2.8' }, performanceTrackLatest: false });
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default', '2.8'));
    await mountAt();
    expect(api.getPerformanceLatestInfo).not.toHaveBeenCalled();
    expect(screen.queryByText('Review update')).toBeNull();
    await openWorkbench('Community presets');
    expect(screen.getByRole<HTMLInputElement>('switch', { name: 'Track latest' }).checked).toBe(false);
    api.checkPerformanceLatest.mockResolvedValue(remote);
    await click('Check for updates');
    expect(button('Review update')).toBeTruthy();
    expect(api.saveSettings).not.toHaveBeenCalled();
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
    const view = await mountAt('/settings/performance?tab=history');
    await click('Keep');
    expect(screen.queryByText('How did your last session feel?')).toBeNull();
    view.unmount();
    await mountAt('/settings/performance?tab=history');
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
    await tab('Tools');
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
    await tab('Tools');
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
    expect(screen.queryByText('Turn on Clean FPS')).toBeNull();
    await click('Restore backup');
    expect(api.restorePerformanceConfigBackup).toHaveBeenCalledOnce();
  });
});
