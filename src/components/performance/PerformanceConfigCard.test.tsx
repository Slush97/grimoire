// @vitest-environment jsdom

import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useAppStore } from '../../stores/appStore';
import { showToast, useToastStore } from '../../stores/toastStore';
import type { GameinfoStatus, PerformanceConfigStatus, PerformancePlanPreview } from '../../types/electron';
import { applied, entry, hardware, installed, NO_LATEST, NOT_APPLIED, plan, PRESETS, setup } from './performanceFixtures';
import {
  button, choose, click, deferred, element, master, mockPerformance, moduleSwitch,
  mountAt, openAdvanced, preset, toast, toggleAdapt,
} from './performanceTestUtils';

let api: ReturnType<typeof mockPerformance>;
beforeEach(() => { api = mockPerformance(); });

const remote = {
  ...NO_LATEST, presetId: 'sqooky-default', version: '3.0', commit: 'next-release',
  ref: 'v3.0', date: '2026-11-01', matchesBundled: null,
};

const layer = (id: string) => element(`[data-layer="${id}"] input`) as HTMLInputElement;
const appliedRequests = () => api.commitPerformancePlan.mock.calls.map(([id]) => api.requests.get(id));
const undoToast = async () => {
  expect(toast().actionLabel).toBe('Undo');
  await act(async () => { toast().onAction!(); });
};

describe('Performance settings', () => {
  it('shows two native cards, nine ordered presets and no staging controls or healthy notices', async () => {
    await mountAt();
    expect(element('[data-performance-hub]').children).toHaveLength(2);
    expect(screen.getByText('Performance config')).toBeTruthy();
    expect(screen.getByText('By HoppCX, jcStani and BreadRollius')).toBeTruthy();
    expect(screen.getByRole('radiogroup').className).toContain('xl:grid-cols-3');
    expect(screen.getAllByRole('radio').map(r => r.getAttribute('aria-label'))).toEqual([
      'Clean FPS', "Sqooky's Default", "Eskay's Config", 'OptiLock FPS', "boot's Max FPS", 'OptiLock Max FPS',
      'kaizuchanerus Minimum Spec', 'OptiLock Ultra Potato', "Sqooky's Testing",
    ]);
    expect(screen.getAllByText('Recommended')).toHaveLength(1);
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Apply|Cancel)$/ })).toBeNull();
    expect(document.querySelector('[data-performance-pending], [data-attention], select, [data-performance-hardware]')).toBeNull();
    expect(element('[data-performance-advanced]').getAttribute('aria-expanded')).toBe('false');
    expect(master().checked).toBe(false);
    expect(toggleAdapt().checked).toBe(true);
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('uses a fresh plan to enable Clean FPS, saves after commit and binds Undo to this change', async () => {
    await mountAt();
    await click(master());
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('preview-1');
    expect(appliedRequests()[0]).toMatchObject({ presetId: 'grimoire-clean', safetyShield: true, allowDisplayOverrides: false });
    expect(api.saveSettings).toHaveBeenCalledAfter(api.commitPerformancePlan);
    expect(master().checked).toBe(true);
    expect(preset('grimoire-clean').checked).toBe(true);
    expect(toast().message).toBe('Clean FPS applied.');
    await click(preset('grimoire-clean'));
    expect(api.commitPerformancePlan).toHaveBeenCalledOnce();
    await undoToast();
    expect(api.undoLastPerformanceChange).toHaveBeenCalledExactlyOnceWith('apply-change');
  });

  it('instantly applies any preset from off, switches while on and removes only the engine with Undo', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed()] }));
    await mountAt();
    showToast('Other action');
    await click(preset('kaizu-min-spec'));
    expect(master().checked).toBe(true);
    expect(preset('kaizu-min-spec').checked).toBe(true);
    await click(preset('sqooky-default'));
    expect(preset('sqooky-default').checked).toBe(true);
    expect(toast().message).toBe("Sqooky's Default applied.");
    expect(appliedRequests().map(p => p?.presetId)).toEqual(['kaizu-min-spec', 'sqooky-default']);
    await click(master());
    expect(master().checked).toBe(false);
    expect(api.removePerformanceConfig).toHaveBeenCalledOnce();
    expect(api.setComplockEnabled).not.toHaveBeenCalled();
    expect(moduleSwitch('particles').checked).toBe(true);
    expect(useToastStore.getState().toasts.map(t => t.message)).toEqual(['Other action', 'Performance config turned off.']);
    await undoToast();
    expect(api.undoLastPerformanceChange).toHaveBeenCalledExactlyOnceWith('remove-change');
    await click(master());
    expect(appliedRequests().at(-1)?.presetId).toBe('sqooky-default');
  });

  it('enables the saved release with adaptations and prefers an installed choice on load', async () => {
    api = mockPerformance({ performanceConfigPresetId: 'sqooky-default', performanceConfigVersions: { 'sqooky-default': '2.8' } });
    api.setStatus(applied('eskay'));
    const view = await mountAt();
    expect(preset('eskay').checked).toBe(true);
    view.unmount();
    api.setStatus(applied('complock-only'));
    await mountAt();
    expect(master().checked).toBe(false);
    await click(master());
    expect(appliedRequests()[0]).toMatchObject({ presetId: 'sqooky-default', version: '2.8', safetyShield: true });
  });

  it.each(['ready', 'changed'] as const)('keeps engine writes independent of a %s external ledger', async state => {
    api.getComplockSetup.mockResolvedValue(setup({
      externallyManaged: true, externalLedger: { state, token: 'a'.repeat(64) },
    }));
    await mountAt();
    await click(master());
    await click(preset('sqooky-default'));
    await click(toggleAdapt());
    await openAdvanced();
    await click(layer('audio'));
    expect(api.commitPerformancePlan).toHaveBeenCalledTimes(4);
    expect(api.adoptComplockInstall).not.toHaveBeenCalled();
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toast().tone).toBe('success');
  });

  it('restores verified state after a failed write and does not attach an unrelated Undo', async () => {
    api.setStatus(applied('eskay'));
    api.getPerformanceHistory.mockResolvedValue([entry()]);
    api.commitPerformancePlan.mockResolvedValueOnce({ ...NOT_APPLIED, state: 'error', errorKey: 'write' });
    await mountAt();
    await click(preset('sqooky-default'));
    expect(toast().tone).toBe('error');
    expect(preset('eskay').checked).toBe(true);
    expect(api.saveSettings).not.toHaveBeenCalled();
    api.commitPerformancePlan.mockResolvedValueOnce(applied('sqooky-default'));
    await click(preset('sqooky-default'));
    expect(toast().tone).toBe('success');
    expect(toast().actionLabel).toBeUndefined();
    expect(api.saveSettings).toHaveBeenCalledOnce();
  });

  it('keeps Undo even if the preference save fails', async () => {
    api.saveSettings.mockRejectedValueOnce(new Error('read only'));
    await mountAt();
    await click(master());
    expect(useToastStore.getState().toasts.map(item => item.tone)).toEqual(['warning', 'success']);
    await undoToast();
    expect(api.undoLastPerformanceChange).toHaveBeenCalledWith('apply-change');
  });

  it('applies a rapid second click on the master switch after the first write completes', async () => {
    const pending = deferred<PerformanceConfigStatus>();
    api.commitPerformancePlan.mockReturnValueOnce(pending.promise);
    await mountAt();
    await click(master());
    expect(master().checked).toBe(true);
    await click(master());
    expect(master().checked).toBe(false);
    expect(api.removePerformanceConfig).not.toHaveBeenCalled();
    await act(async () => pending.resolve(api.setStatus(applied('grimoire-clean'))));
    expect(api.commitPerformancePlan).toHaveBeenCalledOnce();
    expect(api.removePerformanceConfig).toHaveBeenCalledOnce();
    expect(master().checked).toBe(false);
  });

  it('projects repeated adaptation and layer toggles while an earlier commit is in progress', async () => {
    const pending = deferred<PerformanceConfigStatus>();
    api.setStatus(applied('sqooky-default'));
    api.commitPerformancePlan.mockReturnValueOnce(pending.promise);
    await mountAt();
    await openAdvanced();
    await click(toggleAdapt());
    expect(toggleAdapt().checked).toBe(false);
    await click(toggleAdapt());
    expect(toggleAdapt().checked).toBe(true);
    await click(layer('audio'));
    expect(layer('audio').checked).toBe(false);
    await click(layer('audio'));
    expect(layer('audio').checked).toBe(true);
    expect(api.commitPerformancePlan).toHaveBeenCalledOnce();
    await act(async () => pending.resolve(api.setStatus(applied('sqooky-default', '2.9', { policy: { safetyShield: false } }))));
    expect(api.commitPerformancePlan).toHaveBeenCalledTimes(4);
    expect(api.previewExactPerformancePlan).toHaveBeenCalledOnce();
    expect(appliedRequests().at(-1)).toMatchObject({ safetyShield: true, layers: {} });
  });

  it('uses the active preset again after switching off even when saved preferences lag behind', async () => {
    api = mockPerformance({ performanceConfigPresetId: 'grimoire-clean' });
    api.setStatus(applied('eskay'));
    await mountAt();
    await click(master());
    await click(master());
    expect(appliedRequests()[0]).toMatchObject({ presetId: 'eskay', safetyShield: true });
  });

  it('serializes rapid presets, adaptation, layers and modules with a fresh base for every click', async () => {
    const pending = deferred<PerformanceConfigStatus>();
    api.commitPerformancePlan.mockReturnValueOnce(pending.promise);
    await mountAt();
    await openAdvanced();
    await click(preset('sqooky-default'));
    await click(preset('eskay'));
    await click(toggleAdapt());
    await click(layer('audio'));
    await click(layer('cpu-engine'));
    await click(moduleSwitch('ragdolls'));
    expect(element('[data-preset="sqooky-default"]').getAttribute('aria-busy')).toBe('true');
    expect(api.commitPerformancePlan).toHaveBeenCalledOnce();
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
    await act(async () => pending.resolve(api.setStatus(applied('sqooky-default'))));
    expect(api.commitPerformancePlan).toHaveBeenCalledTimes(5);
    expect(api.previewExactPerformancePlan).toHaveBeenCalledTimes(3);
    expect(appliedRequests().at(-1)).toMatchObject({
      presetId: 'eskay', safetyShield: false, layers: { audio: false, 'cpu-engine': false },
    });
    expect(api.commitComplockPlan).toHaveBeenCalledOnce();
    expect(api.commitComplockPlan).toHaveBeenCalledAfter(api.commitPerformancePlan);
    expect(document.querySelector('[data-preset][aria-busy="true"]')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('PC adaptation', () => {
  it('turns off in one click using a fresh exact token, preserves display consent and reverses immediately', async () => {
    api.setStatus(applied('sqooky-default', '2.9', { policy: { allowedKeys: ['ConVars/r_queue'] } }));
    await mountAt();
    await click(toggleAdapt());
    expect(api.previewExactPerformancePlan).toHaveBeenCalledExactlyOnceWith('preview-1');
    expect(api.requests.get('preview-1')).toMatchObject({ safetyShield: true, allowedKeys: [], allowDisplayOverrides: false });
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('exact');
    expect(toggleAdapt().checked).toBe(false);
    expect(screen.getByText('Applying the exact author config as written. Display settings stay intact.')).toBeTruthy();
    expect(toast().actionLabel).toBe('Undo');
    await click(toggleAdapt());
    expect(toggleAdapt().checked).toBe(true);
    expect(appliedRequests().at(-1)).toMatchObject({ safetyShield: true, allowedKeys: [] });
    expect(api.previewExactPerformancePlan).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('applies individual exceptions inline and lets the player revoke the last one', async () => {
    await mountAt();
    await click('See skipped (1)');
    const skipped = within(element('#performance-skipped'));
    expect(skipped.getAllByRole('checkbox')).toHaveLength(1);
    expect(skipped.queryByText(/video.txt/)).toBeNull();
    await click(skipped.getByRole('checkbox'));
    expect(appliedRequests()[0]?.allowedKeys).toEqual(['ConVars/r_queue']);
    expect(skipped.getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
    expect(screen.getByText('Allowed settings (1)')).toBeTruthy();
    await click(skipped.getByRole('checkbox'));
    expect(appliedRequests()[1]?.allowedKeys).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('excludes locked display, incompatible platform and unreviewed settings from the count and Allow controls', async () => {
    const base = plan().heldBack[0];
    const actionable = Array.from({ length: 7 }, (_, i) => ({ ...base, id: 'ConVars/threads' + i, reason: 'threading' as const }));
    const other = Array.from({ length: 7 }, (_, i) => ({
      ...base, id: 'RenderSystem/Linux' + i, tier: 'hardware' as const, reason: 'platform' as const,
    }));
    api.previewPerformancePlan.mockResolvedValue(plan({ heldBack: [
      ...other, ...actionable, plan().heldBack[1], { ...base, reason: 'unreviewed' },
    ] }));
    await mountAt();
    await click('See skipped (7)');
    expect(screen.getAllByRole('checkbox')).toHaveLength(7);
    expect(screen.getAllByText('Changes CPU thread scheduling')).toHaveLength(7);
    expect(element('#performance-skipped').textContent).not.toContain('Linux');
  });

  it('ignores stale background counts and never offers a zero count', async () => {
    const first = deferred<PerformancePlanPreview>();
    api.previewPerformancePlan.mockReturnValueOnce(first.promise);
    await mountAt();
    api.previewPerformancePlan.mockResolvedValue(plan({ presetId: 'eskay', heldBack: [] }));
    api.commitPerformancePlan.mockImplementationOnce(async () => api.setStatus(applied('eskay')));
    await click(preset('eskay'));
    await act(async () => first.resolve(plan()));
    expect(screen.getByText('Automatically skips settings that hurt performance on your PC.')).toBeTruthy();
    expect(document.querySelector('[data-performance-skipped]')).toBeNull();
  });

  it('refuses blocked and expired plans without applying a different plan', async () => {
    api.setStatus(applied('eskay'));
    await mountAt();
    api.previewPerformancePlan.mockResolvedValueOnce(plan({ blockers: ['clothConflict'] }));
    await click(toggleAdapt());
    expect(api.previewExactPerformancePlan).not.toHaveBeenCalled();
    expect(toast().tone).toBe('error');
    api.previewExactPerformancePlan.mockRejectedValueOnce(new Error('PERFORMANCE_STALE'));
    await click(toggleAdapt());
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(toggleAdapt().checked).toBe(true);
    expect(toast().tone).toBe('error');
  });
});

describe('Advanced controls', () => {
  it('uses the themed version picker, hardware summary and real source links', async () => {
    api.setStatus(applied('sqooky-default'));
    await mountAt();
    await openAdvanced();
    expect(element('[data-performance-hardware]').textContent).toMatch(/Ryzen 7 7800X3D .* RX 9070 XT .* 16 GB .* 360 Hz .* DX11/);
    expect(screen.getByText(/GPL-3.0/)).toBeTruthy();
    expect(element('a[href="https://ko-fi.com/sqooky"]')).toBeTruthy();
    expect(document.querySelector('select')).toBeNull();
    await choose(element('[data-performance-version] button'), /v2.8/);
    expect(appliedRequests()[0]).toMatchObject({ presetId: 'sqooky-default', version: '2.8' });
    expect(useAppStore.getState().settings?.performanceConfigVersions).toEqual({ 'sqooky-default': '2.8' });
    expect(document.querySelector('[data-attention="upstream"]')).toBeNull();
    await click(/Browse Sqooky/);
    expect(useAppStore.getState().setBrowseUi).toHaveBeenCalledWith(expect.objectContaining({ hiddenCreatorOverrideId: 3826762 }));
  });

  it('does not hold the controls or a write while the hardware summary is loading', async () => {
    const slow = deferred<typeof hardware>();
    api.getHardwareProfile.mockReturnValueOnce(slow.promise);
    await mountAt();
    await click(master());
    expect(api.commitPerformancePlan).toHaveBeenCalledOnce();
    await act(async () => slow.resolve({ ...hardware, cpu: { ...hardware.cpu, model: 'Stale' } }));
    await openAdvanced();
    expect(element('[data-performance-hardware]').textContent).not.toContain('Stale');
  });

  it('keeps hardware detection optional and all eight layers usable without it', async () => {
    api.getHardwareProfile.mockRejectedValueOnce(new Error('unavailable'));
    await mountAt();
    await openAdvanced();
    expect(document.querySelectorAll('[data-layer]')).toHaveLength(8);
    expect(element('[data-performance-hardware]').textContent).not.toContain('Ryzen');
    await click(layer('textures-memory'));
    await click(layer('textures-memory'));
    expect(appliedRequests().map(p => p?.layers)).toEqual([{ 'textures-memory': false }, {}]);
  });

  it('applies gameplay choices, global pins and layer preferences without a staging step', async () => {
    api.setStatus(applied('sqooky-default'));
    await mountAt();
    await openAdvanced();
    expect(element('[data-layer="cpu-engine"]').textContent).toContain('1 skipped for your PC');
    await click(layer('cpu-engine'));
    await click(screen.getByLabelText('citadel_trooper_glow_disabled'));
    fireEvent.change(screen.getByPlaceholderText('r_shadows'), { target: { value: 'r_aspectratio' } });
    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '2.15' } });
    await click('Pin value');
    expect(api.commitPerformancePlan).toHaveBeenCalledTimes(3);
    expect(appliedRequests()[2]).toMatchObject({
      version: '2.9', layers: { 'cpu-engine': false }, optIns: ['citadel_boss_glow_disabled', 'citadel_camera_fov'],
      pinnedUpdates: { r_aspectratio: { value: '2.15', enabled: true } },
    });
    await click('Launch without performance changes');
    expect(api.launchWithoutPerformance).toHaveBeenCalledOnce();
  });

  it('selects an editor or browses for it inline and opens the file without a modal', async () => {
    api.listEditorCandidates.mockResolvedValue([{ name: 'Detected editor', path: 'fixture/editor' }]);
    api.showOpenDialog.mockResolvedValue('fixture/other');
    await mountAt();
    await openAdvanced();
    await choose(element('[data-performance-editor] button'), 'Detected editor');
    expect(useAppStore.getState().settings?.externalEditorPath).toBe('fixture/editor');
    await click('Browse');
    expect(useAppStore.getState().settings?.externalEditorPath).toBe('fixture/other');
    await click('Edit file');
    expect(api.openPerformanceConfigFile).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps video variant and explicit display consent separate, and clears display consent on a preset switch', async () => {
    await mountAt();
    await click(preset('optilock-ultra-potato'));
    await openAdvanced();
    expect(appliedRequests()[0]).toMatchObject({ videoVariant: 'noShadows', allowDisplayOverrides: false });
    await click(screen.getByRole('tab', { name: 'On' }));
    expect(appliedRequests()[1]).toMatchObject({ videoVariant: 'shadows', allowDisplayOverrides: false });
    await click(screen.getByRole('switch', { name: /Allow display overrides/ }));
    expect(appliedRequests()[2]).toMatchObject({ videoVariant: 'shadows', allowDisplayOverrides: true });
    await click(preset('eskay'));
    expect(appliedRequests()[3]).toMatchObject({ videoVariant: null, allowDisplayOverrides: false });
    expect(screen.queryByRole('switch', { name: /Allow display overrides/ })).toBeNull();
  });

  it('checks only on request, expands and collapses the inline diff and commits only the reviewed token', async () => {
    api.setStatus(applied('sqooky-default'));
    api.checkPerformanceLatest.mockResolvedValue(remote);
    await mountAt();
    await openAdvanced();
    expect(api.checkPerformanceLatest).not.toHaveBeenCalled();
    await click('Check for updates');
    expect(element('#performance-advanced [data-attention="upstream"]')).toBeTruthy();
    expect(api.checkPerformanceLatest).toHaveBeenCalledWith('sqooky-default', true);
    await click('Review performance update');
    expect(api.getPerformanceUpstreamDiff).toHaveBeenCalledWith('sqooky-default', false,
      expect.objectContaining({ safetyShield: true, allowDisplayOverrides: false }));
    expect(element('[data-performance-diff]').textContent).toContain('5 added, 2 changed, 1 removed');
    expect(screen.getByText('New or changed settings skipped for your PC')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await click('Review performance update');
    expect(document.querySelector('[data-performance-diff]')).toBeNull();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await click('Review performance update');
    await click('Update');
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('reviewed-upstream');
  });

  it('acts on a cached update in one click via a fresh verified diff', async () => {
    api.setStatus(applied('sqooky-default'));
    api.getPerformanceLatestInfo.mockResolvedValue(remote);
    await mountAt();
    expect(document.querySelector('[data-performance-diff]')).toBeNull();
    await click('Update');
    expect(api.getPerformanceUpstreamDiff).toHaveBeenCalledOnce();
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('reviewed-upstream');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('recognizes a new revision of the same release without silently upgrading a gameplay edit', async () => {
    const release = PRESETS.find(p => p.id === 'sqooky-default')!.versions[0];
    api.setStatus(applied('sqooky-default', '2.9', { appliedRelease: release }));
    api.getPerformanceLatestInfo.mockResolvedValue({ ...remote, version: '2.9' });
    await mountAt();
    expect(element('[data-attention="upstream"]')).toBeTruthy();
    await openAdvanced();
    await click(screen.getByLabelText('citadel_trooper_glow_disabled'));
    expect(appliedRequests()[0]?.version).toBe('2.9');
    expect(api.getPerformanceUpstreamDiff).not.toHaveBeenCalled();
  });

  it('honors Track latest, a manual rollback and explicitly requested update checks', async () => {
    api = mockPerformance({ performanceConfigVersions: { 'sqooky-default': '2.8' }, performanceTrackLatest: false });
    api.setStatus(applied('sqooky-default', '2.8'));
    api.checkPerformanceLatest.mockResolvedValue(remote);
    await mountAt();
    expect(api.getPerformanceLatestInfo).not.toHaveBeenCalled();
    await openAdvanced();
    await click(screen.getByRole('switch', { name: 'Track latest' }));
    expect(useAppStore.getState().settings?.performanceTrackLatest).toBe(true);
    expect(document.querySelector('[data-attention="upstream"]')).toBeNull();
    await click(screen.getByRole('switch', { name: 'Track latest' }));
    await click('Check for updates');
    expect(element('[data-attention="upstream"]')).toBeTruthy();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });
});

describe('Recovery and history', () => {
  it('expands Advanced, targets Recovery and keeps the recent list compact', async () => {
    api.getPerformanceHistory.mockResolvedValue(Array.from({ length: 5 }, (_, id) => entry({ id: String(id) })));
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll });
    await mountAt('/settings/performance?tab=history');
    expect(document.activeElement).toBe(element('#settings-performance-recovery'));
    expect(scroll).toHaveBeenCalledWith({ block: 'center' });
    expect(document.querySelectorAll('[data-history-entry]')).toHaveLength(3);
    await click('Show all 5 changes');
    expect(document.querySelectorAll('[data-history-entry]')).toHaveLength(5);
    await click('Advanced');
    expect(document.querySelector('#settings-performance-recovery')).toBeNull();
  });

  it('shows the video pending action only when local video settings are missing', async () => {
    api.setStatus(applied('optilock-ultra-potato', '2.9', { videoAvailable: 50 }));
    await mountAt();
    await click(within(element('[data-attention="videoPending"]')).getByRole('button'));
    expect(api.commitPerformancePlan).toHaveBeenCalledOnce();
  });

  it('uses the matching CompLock snapshot for mixed history', async () => {
    api.getPerformanceHistory.mockResolvedValue([entry()]);
    api.getComplockSetup.mockResolvedValue(setup({ canRollback: true, rollbackId: 'rollback', rollbackHistoryId: 'approval' }));
    await mountAt('/settings/performance?tab=history');
    await click('Undo last change');
    expect(api.rollbackComplockUpdate).toHaveBeenCalledWith('rollback');
    expect(api.undoLastPerformanceChange).not.toHaveBeenCalled();
  });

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
    await click('Undo last change');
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
    await openAdvanced();
    await click(screen.getByRole('tab', { name: 'Pause all' }));
    expect(api.setPatchGuardPolicy).toHaveBeenCalledWith('strict');
    expect(api.runPatchGuard).not.toHaveBeenCalled();
    await click('Run check');
    expect(api.runPatchGuard).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toMatch(/Deadlock/);
    expect(useAppStore.getState().loadMods).not.toHaveBeenCalled();
  });

  it('explains unmarked settings without suggesting a restore', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue({ ...NOT_APPLIED, state: 'unmanaged', unmanagedConvarsMatch: true });
    await mountAt();
    expect(screen.queryByText(/Grimoire no longer manages them/)).toBeNull();
    await openAdvanced();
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

  it('recovers from a failed status read without enabling writes over an unknown setup', async () => {
    api.getPerformanceConfigStatus.mockRejectedValueOnce(new Error('unavailable'));
    await mountAt();
    expect(master().disabled).toBe(true);
    await click(/Retry|Try again/);
    expect(master().disabled).toBe(false);
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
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
