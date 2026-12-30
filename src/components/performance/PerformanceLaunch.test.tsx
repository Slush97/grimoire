// @vitest-environment jsdom

import { act, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../stores/appStore';
import { isPerformanceWriting, performanceScope, queuePerformanceWrite, waitForPendingPerformanceWrite } from '../../lib/performanceWrites';
import type { PerformanceConfigStatus } from '../../types/electron';
import Sidebar from '../Sidebar';
import PerformanceConfigCard from './PerformanceConfigCard';
import { applied, NOT_APPLIED, setup } from './performanceFixtures';
import { button, click, deferred, mockPerformance, moduleSwitch, mountAt, preset } from './performanceTestUtils';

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

describe('Launch Modded during instant changes', () => {
  it('leaves vanilla independent and launches normally without a draft prompt', async () => {
    const api = await mountLauncher();
    await click('Launch Vanilla');
    expect(api.launchVanilla).toHaveBeenCalledOnce();
    await click('Launch Modded');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.shuffle).toHaveBeenCalledOnce();
    expect(api.launchModded).toHaveBeenCalledOnce();
  });

  it.each([true, false])('waits for engine and queued module writes before shuffle (unified %s)', async unified => {
    const api = await mountLauncher(unified);
    const write = deferred<PerformanceConfigStatus>();
    const moduleWrite = deferred<ReturnType<typeof setup>>();
    api.commitPerformancePlan.mockReturnValueOnce(write.promise);
    api.commitComplockPlan.mockReturnValueOnce(moduleWrite.promise);
    await click(preset('sqooky-default'));
    await click('Launch Modded');
    await click(moduleSwitch('particles'));
    expect(api.commitPerformancePlan).toHaveBeenCalledOnce();
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
    expect(api.shuffle).not.toHaveBeenCalled();
    expect(api.launchModded).not.toHaveBeenCalled();
    expect(button('Launch Modded').disabled).toBe(true);
    expect(isPerformanceWriting()).toBe(true);
    await act(async () => write.resolve(applied('sqooky-default')));
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', []);
    expect(api.shuffle).not.toHaveBeenCalled();
    await act(async () => moduleWrite.resolve(setup()));
    expect(api.shuffle).toHaveBeenCalledOnce();
    expect(api.launchModded).toHaveBeenCalledOnce();
    expect(isPerformanceWriting()).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('waits for a write started during shuffle', async () => {
    const api = await mountLauncher();
    const shuffle = deferred<{ failures: number }>();
    const write = deferred<PerformanceConfigStatus>();
    api.shuffle.mockReturnValueOnce(shuffle.promise);
    api.commitPerformancePlan.mockReturnValueOnce(write.promise);
    await click('Launch Modded');
    await click(preset('grimoire-clean'));
    await act(async () => shuffle.resolve({ failures: 0 }));
    expect(api.launchModded).not.toHaveBeenCalled();
    await act(async () => write.resolve({ ...NOT_APPLIED, state: 'error', errorKey: 'write' }));
    expect(api.launchModded).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('never launches a different installation or applies a queued click there', async () => {
    const api = await mountLauncher();
    const write = deferred<PerformanceConfigStatus>();
    api.commitPerformancePlan.mockReturnValueOnce(write.promise);
    await click(preset('grimoire-clean'));
    await click(preset('sqooky-default'));
    await click('Launch Modded');
    const original = performanceScope();
    await act(async () => {
      useAppStore.setState(state => ({ settings: { ...state.settings!, deadlockPath: 'other-fixture' } }));
    });
    expect(isPerformanceWriting()).toBe(false);
    expect(isPerformanceWriting(original)).toBe(true);
    await act(async () => write.resolve(applied('grimoire-clean')));
    expect(isPerformanceWriting(original)).toBe(false);
    expect(api.shuffle).not.toHaveBeenCalled();
    expect(api.launchModded).not.toHaveBeenCalled();
    expect(api.commitPerformancePlan).toHaveBeenCalledOnce();
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it('isolates failed writes and serializes work by installation', async () => {
    mockPerformance({ deadlockPath: 'fixture' });
    const scope = performanceScope();
    const finish = deferred<void>();
    const first = queuePerformanceWrite(scope, async () => { await finish.promise; throw new Error('failed'); });
    const wait = waitForPendingPerformanceWrite();
    const next = vi.fn(async () => 'second');
    const second = queuePerformanceWrite(scope, next);
    expect(isPerformanceWriting()).toBe(true);
    expect(next).not.toHaveBeenCalled();
    finish.resolve();
    await expect(first).rejects.toThrow('failed');
    await expect(second).resolves.toBe('second');
    await expect(wait).resolves.toBe(true);
    expect(isPerformanceWriting()).toBe(false);
  });
});
