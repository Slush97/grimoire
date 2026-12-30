// @vitest-environment jsdom

import { act, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../stores/appStore';
import { usePerformanceDraftStore } from '../../stores/performanceDraftStore';
import { useToastStore } from '../../stores/toastStore';
import type { PerformanceConfigStatus } from '../../types/electron';
import Sidebar from '../Sidebar';
import PerformanceConfigCard from './PerformanceConfigCard';
import { applied, batch, hudConflict, NOT_APPLIED, plan, safety } from './performanceFixtures';
import { button, click, deferred, element, mockPerformance, mountAt, reviewApply, tab } from './performanceTestUtils';

async function mountLauncher(unifiedLaunchButton = false) {
  const api = mockPerformance({ deadlockPath: 'fixture', unifiedLaunchButton });
  const shuffle = vi.fn(async () => ({ failures: 0 }));
  const launchVanilla = vi.fn();
  useAppStore.setState({ runLaunchShuffle: shuffle });
  Object.assign(window.electronAPI, {
    updater: { getVersion: async () => '1', getStatus: async () => null, onStatus: vi.fn() },
    onModsAutoDisabled: vi.fn(), onVanillaRestoreComplete: vi.fn(),
    getGameRunningStatus: async () => ({ running: false, lockedModIds: [] }),
    getVanillaStashStatus: async () => ({ active: false }),
    launchVanilla,
  });
  const view = await mountAt('/settings/performance', <><Sidebar /><PerformanceConfigCard /></>);
  return { ...api, shuffle, launchVanilla, view };
}

describe('Launch Modded with a Performance draft', () => {
  it('leaves vanilla alone, cancels without losing edits and can launch with the installed settings', async () => {
    const api = await mountLauncher();
    await tab('CompLock');
    await click(screen.getByRole('switch', { name: 'Select HUD++' }));
    await click(screen.getByRole('switch', { name: 'Select Particle Pruning' }));
    expect(element('[data-performance-pending]').className).toContain('border-accent/45');
    await click('Launch Vanilla');
    expect(api.launchVanilla).toHaveBeenCalledOnce();
    await click('Launch Modded');
    expect(screen.getByRole('dialog', { name: 'Unapplied performance changes' })).toBeTruthy();
    expect(element('[data-performance-dialog="launch-pending"]').textContent).toBe('Enable HUD++ · Enable Particle Pruning');
    await click('Cancel');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.shuffle).not.toHaveBeenCalled();
    expect(api.launchModded).not.toHaveBeenCalled();
    await click('Launch Modded');
    await click('Launch without applying');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
    expect(api.shuffle).toHaveBeenCalledOnce();
    expect(api.launchModded).toHaveBeenCalledOnce();
    expect(usePerformanceDraftStore.getState().pending).toBe(true);
    await click('Discard');
    expect(usePerformanceDraftStore.getState().pending).toBe(false);
    await click('Launch Modded');
    expect(api.launchModded).toHaveBeenCalledTimes(2);
  });

  it('waits for the engine write before shuffling or launching from the unified button', async () => {
    const api = await mountLauncher(true);
    const write = deferred<PerformanceConfigStatus>();
    api.commitPerformancePlan.mockReturnValueOnce(write.promise);
    await tab('Community');
    await click(element('[data-preset="sqooky-default"] input'));
    await click('Launch Modded');
    expect(element('[data-performance-dialog="launch-pending"]').textContent).toContain("Sqooky's Default");
    await click(element('[data-apply-and-launch]'));
    expect(api.commitPerformancePlan).toHaveBeenCalledExactlyOnceWith('reviewed-engine');
    expect(api.shuffle).not.toHaveBeenCalled();
    expect(api.launchModded).not.toHaveBeenCalled();
    expect(button('Launch Modded').disabled).toBe(true);
    await act(async () => write.resolve(applied('sqooky-default')));
    expect(api.shuffle).toHaveBeenCalledOnce();
    expect(api.launchModded).toHaveBeenCalledOnce();
    expect(usePerformanceDraftStore.getState().pending).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('commits a clean module plan once and launches immediately', async () => {
    const api = await mountLauncher();
    await tab('CompLock');
    await click(screen.getByRole('switch', { name: 'Select Particle Pruning' }));
    await click('Launch Modded');
    await click('Apply & launch');
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', []);
    expect(api.launchModded).toHaveBeenCalledOnce();
    expect(usePerformanceDraftStore.getState().pending).toBe(false);
  });

  it('does not launch a different installation when an engine write finishes late', async () => {
    const api = await mountLauncher();
    const write = deferred<PerformanceConfigStatus>();
    api.commitPerformancePlan.mockReturnValueOnce(write.promise);
    await click(element('[data-goal="higher"]'));
    await click('Launch Modded');
    await click('Apply & launch');
    expect(api.commitPerformancePlan).toHaveBeenCalledOnce();
    await act(async () => {
      useAppStore.setState(state => ({ settings: { ...state.settings!, deadlockPath: 'other-fixture' } }));
    });
    expect(usePerformanceDraftStore.getState()).toEqual({ pending: false });
    await act(async () => write.resolve(applied('grimoire-clean')));
    expect(api.shuffle).not.toHaveBeenCalled();
    expect(api.launchModded).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it('prevents a second launch request during a regular Apply and retains the draft on rejection', async () => {
    const api = await mountLauncher();
    const write = deferred<PerformanceConfigStatus>();
    api.commitPerformancePlan.mockReturnValueOnce(write.promise);
    await click(element('[data-goal="higher"]'));
    await click(element('[data-performance-apply]'));
    expect(button('Launch Modded').disabled).toBe(true);
    await act(async () => write.resolve({ ...NOT_APPLIED, state: 'error', errorKey: 'write' }));
    expect(button('Launch Modded').disabled).toBe(false);
    expect(usePerformanceDraftStore.getState().pending).toBe(true);
    expect(api.launchModded).not.toHaveBeenCalled();
  });

  it('clears the adoption toast when reopening the launch prompt for the remaining draft', async () => {
    const api = await mountLauncher();
    api.previewComplockInstall.mockRejectedValueOnce(new Error('COMPLOCK_EXTERNAL'));
    api.adoptComplockInstall.mockResolvedValue(batch({ changes: [{ componentId: 'hud', action: 'adopt' }] }));
    await tab('CompLock');
    await click(screen.getByRole('switch', { name: 'Select Particle Pruning' }));
    await click('Launch Modded');
    await click('Apply & launch');
    await click(reviewApply());
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(api.launchModded).not.toHaveBeenCalled();
    await click('Launch Modded');
    expect(useToastStore.getState().toasts).toHaveLength(0);
    expect(button('Apply & launch')).toBeTruthy();
  });

  it('keeps combined edits staged when scripts require approval without a HUD conflict', async () => {
    const api = await mountLauncher();
    api.previewComplockInstall.mockResolvedValue(batch({ safety: [safety], performance: plan() }));
    await click(element('[data-goal="higher"]'));
    await tab('CompLock');
    await click(screen.getByRole('switch', { name: 'Select HUD++' }));
    await click('Launch Modded');
    await click('Apply & launch');
    expect(api.previewComplockInstall).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      performance: expect.objectContaining({ presetId: 'grimoire-clean' }),
      selections: [expect.objectContaining({ componentId: 'hud' })],
    }));
    expect(reviewApply().disabled).toBe(true);
    await click('Cancel');
    expect(usePerformanceDraftStore.getState().pending).toBe(true);
    expect(api.launchModded).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('hands off to HUD choice and script consent without queuing a later launch', async () => {
    const api = await mountLauncher();
    api.previewComplockInstall.mockResolvedValue(hudConflict);
    api.chooseComplockHud.mockResolvedValue(batch({ id: 'approved-hud', safety: [safety] }));
    await tab('CompLock');
    await click(screen.getByRole('switch', { name: 'Select HUD++' }));
    await click('Launch Modded');
    await click('Apply & launch');
    expect(screen.getByRole('dialog').textContent).toContain('Choose your HUD');
    expect(api.launchModded).not.toHaveBeenCalled();
    await click('Switch to HUD++');
    expect(reviewApply().disabled).toBe(true);
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click(within(screen.getByRole('dialog')).getByRole('checkbox'));
    await click(reviewApply());
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('approved-hud', [safety.report.fingerprint]);
    expect(api.shuffle).not.toHaveBeenCalled();
    expect(api.launchModded).not.toHaveBeenCalled();
  });

  it('keeps the draft on blockers and failed writes and releases the prompt on unmount', async () => {
    const api = await mountLauncher();
    await click(element('[data-goal="higher"]'));
    api.previewPerformancePlan.mockResolvedValueOnce(plan({ blockers: ['clothConflict'] }));
    await click('Launch Modded');
    await click('Apply & launch');
    expect(reviewApply().disabled).toBe(true);
    await click('Cancel');
    api.commitPerformancePlan.mockResolvedValueOnce({ ...NOT_APPLIED, state: 'error', errorKey: 'write' });
    await click('Launch Modded');
    await click('Apply & launch');
    expect(api.commitPerformancePlan).toHaveBeenCalledOnce();
    expect(api.launchModded).not.toHaveBeenCalled();
    expect(api.shuffle).not.toHaveBeenCalled();
    await click('Launch Modded');
    expect(button('Apply & launch')).toBeTruthy();
    api.view.unmount();
    expect(usePerformanceDraftStore.getState()).toEqual({ pending: false });
  });
});
