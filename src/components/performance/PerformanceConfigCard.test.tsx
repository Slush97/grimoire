// @vitest-environment jsdom

import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useAppStore } from '../../stores/appStore';
import type { GameinfoStatus, PerformancePlanPreview } from '../../types/electron';
import { applied, entry, installed, NO_LATEST, NOT_APPLIED, plan, PRESETS, setup } from './performanceFixtures';
import { button, click, deferred, element, mockPerformance, mountAt, tab } from './performanceTestUtils';

let api: ReturnType<typeof mockPerformance>;
beforeEach(() => { api = mockPerformance(); });

const preset = (id: string) => click(element(`[data-preset="${id}"] input`));
const master = () => screen.getAllByRole<HTMLInputElement>('switch')[0];
const remote = {
  ...NO_LATEST, presetId: 'sqooky-default', version: '3.0', commit: 'next-release',
  ref: 'v3.0', date: '2026-11-01', matchesBundled: null,
};

describe('Performance Hub', () => {
  it('defaults to Clean FPS, local hardware and four muted goals with no background requests to publishers', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [
      installed(), installed({ componentId: 'soundcap', pauseState: 'paused-patch', enabled: false }),
      installed({ componentId: 'hud', detected: 'published' }),
    ] }));
    await mountAt();
    expect(screen.getByText('Off (staged: Clean FPS)')).toBeTruthy();
    expect(screen.getByText('1 CompLock module active')).toBeTruthy();
    expect(element('[data-performance-hardware]').textContent)
      .toBe('Ryzen 7 7800X3D · RX 9070 XT · 16 GB VRAM · 360 Hz · DX11');
    expect(document.querySelectorAll('[data-goal]')).toHaveLength(4);
    expect(element('[data-state="inactive"]').className).toContain('grayscale');
    expect(api.checkPerformanceLatest).not.toHaveBeenCalled();
    expect(api.getPerformanceLatestInfo).not.toHaveBeenCalled();
    expect(api.getComplockCatalog).not.toHaveBeenCalled();
    expect(api.previewPerformancePlan).not.toHaveBeenCalled();
  });

  it('keeps the setup usable after a failed hardware read', async () => {
    api.getHardwareProfile.mockRejectedValue(new Error());
    await mountAt();
    expect(screen.getByText('Hardware details unavailable')).toBeTruthy();
    expect(master().disabled).toBe(false);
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
    expect(element('[data-preset="grimoire-clean"]').className).toContain('border-dashed');
    expect(screen.getByText('CompLock config')).toBeTruthy();
    await preset('sqooky-default');
    expect(screen.getByText(/Sqooky.*GPL-3.0/)).toBeTruthy();
    expect(screen.queryByText('c2.9')).toBeNull();
    expect(api.saveSettings).not.toHaveBeenCalled();
    await click('Discard');
    expect(radios[0].checked).toBe(true);
    expect(screen.queryByText('Pending changes')).toBeNull();
  });

  it('reviews the saved choice before enabling and remembers settings only after the exact token commits', async () => {
    api = mockPerformance({ performanceConfigPresetId: 'sqooky-default',
      performanceConfigVersions: { 'sqooky-default': '2.8' }, performanceConfigOptIns: { 'sqooky-default': ['citadel_camera_fov'] } });
    await mountAt();
    await click(master());
    expect(api.previewPerformancePlan).toHaveBeenCalledWith(expect.objectContaining({
      presetId: 'sqooky-default', version: '2.8', optIns: ['citadel_camera_fov'],
    }));
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.saveSettings).not.toHaveBeenCalled();
    await click('Apply changes');
    expect(api.commitPerformancePlan).toHaveBeenCalledWith('reviewed-engine');
    expect(api.recheck).toHaveBeenCalledOnce();
    expect(api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ performanceConfigPresetId: 'sqooky-default' }));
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

  it('keeps visual and display layers intact for smoother fights, with a separately selected CompLock recommendation', async () => {
    await mountAt();
    await click(element('[data-goal="smoother"]'));
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
    await click(screen.getByRole('checkbox'));
    await click('Review changes');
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
    await click('Review changes');
    expect(screen.getByText(/Preserves your HUD, resolution/)).toBeTruthy();
    await click(/^Changes/);
    await click(/^CPU & engine/);
    expect(screen.getByText('Engine/Threads')).toBeTruthy();
    await click(/^Source conflicts/);
    expect(screen.getByText('no-cloth wins with false.')).toBeTruthy();
    expect(screen.getByText('Overrides sqooky-default (true).')).toBeTruthy();
    expect(screen.getByText('Warnings and blockers')).toBeTruthy();
    await click('Cancel');
    expect(screen.getByText('Pending changes')).toBeTruthy();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('keeps hard limits locked and waits for the replacement preview when allowing one engine key', async () => {
    const next = deferred<PerformancePlanPreview>();
    api.previewPerformancePlan.mockResolvedValueOnce(plan()).mockReturnValueOnce(next.promise);
    await mountAt();
    await click(element('[data-goal="higher"]'));
    await click('Review changes');
    await click(/^Held back by Safety Shield/);
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getAllByRole('checkbox')).toHaveLength(1);
    await click(dialog.getByRole('checkbox', { name: 'Allow ConVars/r_queue' }));
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({ allowedKeys: ['ConVars/r_queue'] }));
    expect(button('Apply changes').disabled).toBe(true);
    await act(async () => next.resolve(plan({ planId: 'exception-token', heldBack: plan().heldBack.slice(1) })));
    await click('Apply changes');
    expect(api.commitPerformancePlan).toHaveBeenCalledWith('exception-token');
    expect(screen.queryByText('Pending changes')).toBeNull();
  });

  it('inspects the shield and stages a per-key exception without writing', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean', '2.9', { policyWithheld: ['ConVars/r_queue'] }));
    await mountAt();
    await click('Safety Shield on · 1 held back');
    expect(screen.getByRole('dialog', { name: 'Safety Shield' })).toBeTruthy();
    await click(screen.getByLabelText('Allow ConVars/r_queue'));
    await click('Stage changes');
    expect(screen.getByText('Pending changes')).toBeTruthy();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('reviews a protected repair for existing risky settings and disables apply on coupled blockers', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('grimoire-clean', '2.9', {
      needsSafetyReview: true, heldBackActiveCount: 3, policy: { safetyShield: false, allowedKeys: ['ConVars/r_queue'],
        allowDisplayOverrides: true, layers: { 'textures-memory': true } },
    }));
    api.previewPerformancePlan.mockResolvedValue(plan({ blockers: ['clothConflict'] }));
    await mountAt();
    expect(screen.getByText(/3 risky or VRAM-limiting/)).toBeTruthy();
    await click('Review & repair');
    expect(api.previewPerformancePlan).toHaveBeenCalledWith(expect.objectContaining({
      safetyShield: true, allowDisplayOverrides: false, allowedKeys: [], layers: {},
    }));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(button('Apply changes').disabled).toBe(true);
  });

  it('leaves failed commits staged and never saves them as the new preference', async () => {
    api.commitPerformancePlan.mockResolvedValue({ ...NOT_APPLIED, state: 'error', errorKey: 'stale' });
    await mountAt();
    await click(element('[data-goal="maximum"]'));
    await click('Review changes');
    await click('Apply changes');
    expect(screen.getByText('Pending changes')).toBeTruthy();
    expect(api.saveSettings).not.toHaveBeenCalled();
  });
});

describe('Community versions and Custom layers', () => {
  it('requires explicit OptiLock display consent and stages the release-specific shadows choice', async () => {
    await mountAt();
    await tab('Community');
    await preset('optilock-ultra-potato');
    const consent = screen.getByRole<HTMLInputElement>('checkbox', { name: /Allow OptiLock/ });
    expect(consent.checked).toBe(false);
    expect(screen.getByText(/preserves resolution, monitor, refresh rate/)).toBeTruthy();
    await click(consent);
    await tab('On');
    await click('Review changes');
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({
      allowDisplayOverrides: true, videoVariant: 'shadows',
    }));
    await click('Cancel');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '2.8' } });
    expect(screen.queryByRole('tab', { name: 'On' })).toBeNull();
    expect(consent.checked).toBe(false);
    await click('Review changes');
    expect(api.previewPerformancePlan).toHaveBeenLastCalledWith(expect.objectContaining({ version: '2.8', allowDisplayOverrides: false }));
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('previews all eight layers and stages gameplay, pins and layer choices together', async () => {
    api.getPerformanceConfigStatus.mockResolvedValue(applied('sqooky-default', '2.9', { managedConvarValues: {
      citadel_trooper_glow_disabled: '0',
    } }));
    await mountAt();
    await tab('Custom');
    expect(document.querySelectorAll('[data-layer]')).toHaveLength(8);
    const engine = within(element('[data-layer="cpu-engine"]'));
    expect(engine.getByText('1 applied · 1 held back · 0 skipped')).toBeTruthy();
    await click(engine.getByRole('switch'));
    await click(screen.getByLabelText('citadel_trooper_glow_disabled'));
    fireEvent.change(screen.getByPlaceholderText('r_shadows'), { target: { value: 'r_shadows' } });
    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '0' } });
    await click('Pin value');
    await click('Review changes');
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
    expect(screen.getByText('Saved, held back by safety checks')).toBeTruthy();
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
    expect(screen.getByText('New or changed settings held back')).toBeTruthy();
    await click('Keep current');
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    await click('Review update');
    await click('Apply protected');
    expect(api.commitPerformancePlan).toHaveBeenCalledWith('reviewed-upstream');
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
    await click(screen.getByRole('checkbox', { name: 'Select No Cloth' }));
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
    expect(element('[data-history-entry="older"] code').textContent).toBe('abc123');
    await click(/Restore Clean FPS from/);
    expect(api.restorePerformanceHistoryEntry).toHaveBeenCalledWith('older');
    await click('Restore last working setup');
    expect(api.restoreLastWorkingPerformanceSetup).toHaveBeenCalledOnce();
    await click('Roll back last CompLock update');
    expect(api.rollbackComplockUpdate).toHaveBeenCalledOnce();
  });

  it('runs Patch Guard manually, including a deferred check, and changes only the selected policy', async () => {
    api.runPatchGuard.mockResolvedValue({ policy: 'strict', deferred: 'game-running', build: setup().build, findings: [] });
    await mountAt();
    await tab('History');
    await tab('Strict');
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
    await click('Restore backup');
    expect(api.restorePerformanceConfigBackup).toHaveBeenCalledOnce();
  });
});
