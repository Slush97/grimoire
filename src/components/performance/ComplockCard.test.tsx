// @vitest-environment jsdom

import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompLockPreview } from '../../types/complock';
import { useModUpdatesStore } from '../../stores/modUpdatesStore';
import { useToastStore } from '../../stores/toastStore';
import { applied, batch, catalog, hudConflict, installed, plan, safety, setup, update } from './performanceFixtures';
import {
  button, cancelDialog, choose, click, deferred, element, mockPerformance, moduleSwitch, mountAt, reviewApply, toast,
} from './performanceTestUtils';
import BeforeAfterCompare from './BeforeAfterCompare';

const route = '/settings/performance?tab=complock';
const moduleRow = (id: string) => element(`[data-complock-module="${id}"]`);
const row = (id: string) => within(moduleRow(id));
const select = (id: string) => click(moduleSwitch(id));
const options = (id: string) => element(`[data-complock-options="${id}"] button`) as HTMLButtonElement;
const showAll = () => click(element('[data-complock-show-all]'));
const tab = (name: string) => click(screen.getByRole('tab', { name }));
async function importPack() {
  await showAll();
  await click('Import pack (.zip / mods.txt)');
}
let api: ReturnType<typeof mockPerformance>;
beforeEach(() => { api = mockPerformance(); });

describe('CompLock catalog', () => {
  it('starts with four flat rows and shows the catalog and tools on demand', async () => {
    await mountAt();
    const visible = () => Array.from(document.querySelectorAll<HTMLElement>('[data-complock-module]'), m => m.dataset.complockModule);
    expect(visible()).toEqual(['soundcap', 'particles', 'ragdolls', 'hud']);
    expect(row('particles').getByText('By BreadRollius, HoppCX')).toBeTruthy();
    expect(document.querySelector('[data-complock-options], select, [data-complock-refresh], [data-complock-import]')).toBeNull();
    expect(screen.getByRole('link', { name: 'deadlockconfig.com' }).getAttribute('href')).toBe('https://deadlockconfig.com/');
    await click('Show all 10 CompLock modules');
    expect(visible()).toHaveLength(10);
    expect(button('Import pack (.zip / mods.txt)')).toBeTruthy();
    await click('Refresh catalog');
    expect(api.getComplockCatalog).toHaveBeenLastCalledWith(true);
    await click('Custom builders');
    expect(screen.getByRole('link', { name: 'HP Bar Builder' }).getAttribute('href')).toContain('/docs/hpbars/');
    expect(screen.getByRole('link', { name: 'Hitsound Builder' }).getAttribute('href')).toContain('/docs/hitsound/');
    await showAll();
    expect(visible()).toHaveLength(4);
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
  });

  it('retains installed, disabled, paused, external and unavailable modules in the compact list', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [
      installed({ componentId: 'cloth', modId: 'cloth', name: 'No Cloth' }),
      installed({ componentId: 'hpbars', modId: 'bars', name: 'HP Bars', enabled: false, wantedEnabled: false, pauseState: 'disabled' }),
      installed({ componentId: 'lowdetailmap', modId: 'map', name: 'Low Detail Map', enabled: false, pauseState: 'paused-patch' }),
      installed({ componentId: 'gameinfo', modId: undefined, name: 'CompLock engine config', detected: 'published' }),
      installed({ componentId: 'retired', name: 'Legacy component', modId: 'retired' }),
    ] }));
    await mountAt();
    expect(moduleSwitch('cloth').checked).toBe(true);
    expect(moduleSwitch('hpbars').checked).toBe(false);
    expect(row('lowdetailmap').getByText('Paused after game patch')).toBeTruthy();
    expect(row('gameinfo').getByRole('button', { name: 'Manage' })).toBeTruthy();
    expect(row('retired').getByText('Legacy component')).toBeTruthy();
    expect(document.querySelector('[data-complock-module="hitsounds"]')).toBeNull();
  });

  it('shows local data while loading and scrolls the legacy link just once after the catalog arrives', async () => {
    const pending = deferred<typeof catalog>();
    api.getComplockCatalog.mockReturnValueOnce(pending.promise);
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed()] }));
    await mountAt(route);
    expect(row('particles').getByText('Particle Pruning')).toBeTruthy();
    const section = element('#settings-performance-complock');
    section.scrollIntoView = vi.fn();
    await act(async () => pending.resolve(catalog));
    expect(section.scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'start' });
    expect(options('particles').textContent).toContain('Reduced tracers');
    await showAll();
    await click(element('[data-complock-refresh]'));
    expect(section.scrollIntoView).toHaveBeenCalledOnce();
  });

  it.each(['particles', 'cloth'])('expands and focuses a deep link to %s without installing it', async id => {
    await mountAt(route + '&module=' + id);
    expect(element('[data-complock-show-all]').getAttribute('aria-expanded')).toBe(String(id === 'cloth'));
    const inspect = row(id).getByRole('button', { name: /^Inspect / });
    expect(document.activeElement).toBe(inspect);
    expect(inspect.getAttribute('aria-expanded')).toBe('true');
    expect(moduleSwitch(id).checked).toBe(false);
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
  });

  it('shows per-variant comparison and benchmark provenance without changing the installation', async () => {
    await mountAt(route);
    await click('Inspect Particle Pruning');
    const inspector = row('particles');
    expect(inspector.getByRole('slider')).toBeTruthy();
    await click(/CompLock benchmark · Stock/);
    for (const value of ['+5.25%', 'Not measured', 'Ryzen 5 5600X', 'DX11', '1734', 'Stock with shadows']) {
      expect(inspector.getByText(value)).toBeTruthy();
    }
    expect(inspector.getByRole('link', { name: 'Test methodology' }).getAttribute('href')).toMatch(/benchmarks/);
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
    await choose(options('particles'), 'Reduced tracers');
    expect(api.previewComplockInstall).toHaveBeenCalledWith({
      selections: [{ componentId: 'particles', variantId: 'reduced' }],
    });
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', []);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sends literal stock FOV via the themed control, independent of the FPS preset', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed({
      componentId: 'gameinfo', variantId: 'stock', name: 'CompLock engine config', fov: '2.15',
    })] }));
    await mountAt();
    expect(options('gameinfo').textContent).toContain('2.15');
    await choose(options('gameinfo'), 'Default FOV');
    expect(api.previewComplockInstall).toHaveBeenCalledExactlyOnceWith({
      selections: [{ componentId: 'gameinfo', variantId: 'stock', fov: '0' }],
    });
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).toHaveBeenCalledOnce();
  });

  it('preserves locked and custom variants and never silently replaces modified files', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [
      installed({ pinnedRevision: 16 }),
      installed({ componentId: 'hpbars', name: 'HP Bars', customVariant: true }),
      installed({ componentId: 'hud', name: 'HUD++', locallyModified: true }),
    ], cachedUpdates: [update] }));
    await mountAt();
    expect(options('particles').disabled).toBe(true);
    expect(options('particles').textContent).toContain('Reduced tracers');
    expect(row('particles').getByText('Version locked')).toBeTruthy();
    expect(row('hpbars').queryByRole('switch')).toBeNull();
    expect(row('hud').queryByRole('switch')).toBeNull();
    expect(document.querySelector('[data-attention="updates"]')).toBeNull();
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
  });

  it('shows real Patch Guard actions and offers switch-back separately from paused updates', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed({
      componentId: 'hud', variantId: 'stock', name: 'HUD++', enabled: false, pauseState: 'paused-patch',
    })], canRestoreHud: true, cachedUpdates: [{ ...update, componentId: 'hud', variantId: 'stock' }] }));
    await mountAt();
    const actions = within(element('[data-attention="patch"]')).getAllByRole('button');
    expect(actions.map(b => b.textContent)).toEqual(['Update & restore', 'Play without HUD++', 'Enable anyway']);
    expect(document.querySelector('[data-attention="updates"]')).toBeNull();
    await click('Switch back');
    expect(api.resolveHudOwnership).toHaveBeenCalledWith('keep-existing', undefined, undefined);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('reviews cached updates inline, skips duplicate requests and applies a single clean update directly', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed()], cachedUpdates: [update] }));
    await mountAt();
    await click(element('[data-complock-updates]'));
    expect(element('[data-attention="updates"]').textContent).toContain('Particle Pruning');
    expect(api.checkComplockUpdates).not.toHaveBeenCalled();
    const updateButton = button('Update');
    act(() => useModUpdatesStore.setState(s => ({ state: { ...s.state, updatingComplockIds: ['particles'] } })));
    expect(updateButton.disabled).toBe(true);
    act(() => useModUpdatesStore.setState(s => ({ state: { ...s.state, updatingComplockIds: undefined } })));
    await click(updateButton);
    expect(api.previewComplockUpdates).toHaveBeenCalledWith(['particles'], false);
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', []);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('requires a single confirmation for an explicit batch update', async () => {
    const second = installed({ componentId: 'soundcap', name: 'Sound stack update cap', variantId: 'stock' });
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed(), second],
      cachedUpdates: [update, { ...update, componentId: 'soundcap', variantId: 'stock' }] }));
    await mountAt();
    await click('Update');
    expect(api.previewComplockUpdates).toHaveBeenCalledWith(['particles', 'soundcap'], false);
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click(reviewApply());
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', []);
  });
});

describe('BeforeAfterCompare', () => {
  it('keeps unmatched module shots separate and pairs variant clips from the same area', async () => {
    const fixture = structuredClone(catalog);
    const item = fixture.components[0];
    item.after = undefined;
    item.visuals = [{ area: 'after', src: 'other.webp', alt: 'Different angle' }];
    item.variants[1].visuals = [
      { area: 'lanes', title: 'Before', clip: { mp4: 'lane-before.mp4' } },
      { area: 'shop', title: 'After', clip: { mp4: 'shop-after.mp4' } },
      { area: 'lanes', title: 'After', clip: { mp4: 'lane-after.mp4' } },
    ];
    api.getComplockCatalog.mockResolvedValue(fixture);
    await mountAt(route + '&module=particles');
    const inspector = row('particles');
    expect(inspector.queryByRole('slider')).toBeNull();
    expect(inspector.getAllByRole('img')).toHaveLength(2);
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed()] }));
    await choose(options('particles'), 'Reduced tracers');
    const slider = inspector.getByRole('slider');
    expect([...slider.querySelectorAll('source')].map(v => v.getAttribute('src')).sort())
      .toEqual(['lane-after.mp4', 'lane-before.mp4']);
    expect(document.querySelectorAll('video[controls]')).toHaveLength(1);
  });

  it('supports direct pointer dragging, arrow keys, endpoints and explicit toggle buttons', async () => {
    await mountAt(route, <BeforeAfterCompare before="a.webp" after="b.webp" alt="Tracer comparison" />);
    const slider = screen.getByRole('slider', { name: 'Before and after divider' });
    const value = () => slider.getAttribute('aria-valuenow');
    expect(value()).toBe('50');
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(value()).toBe('45');
    fireEvent.keyDown(slider, { key: 'ArrowRight', shiftKey: true });
    expect(value()).toBe('55');
    fireEvent.keyDown(slider, { key: 'Home' });
    expect(value()).toBe('0');
    await tab('Before');
    expect(value()).toBe('100');
    await tab('After');
    expect(value()).toBe('0');
    await tab('Split');
    expect(value()).toBe('50');
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 0, 200, 100));
    slider.setPointerCapture = vi.fn();
    slider.hasPointerCapture = () => true;
    fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: 60 });
    expect(value()).toBe('25');
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 190 });
    expect(value()).toBe('90');
    expect(slider.getAttribute('aria-valuetext')).toBe('90% before, 10% after');
  });

  it('never autoplays comparison clips and exposes a fallback on failure', async () => {
    await mountAt(route, <BeforeAfterCompare before={{ clip: { mp4: 'before.mp4' } }}
      after={{ clip: { webm: 'after.webm' } }} alt="Team fight" />);
    const clips = document.querySelectorAll('video');
    expect(clips).toHaveLength(2);
    expect([...clips].every(clip => !clip.autoplay)).toBe(true);
    fireEvent.error(clips[0]);
    expect(screen.getByRole('status').textContent).toMatch(/Comparison unavailable/);
    expect(button('Play together').disabled).toBe(true);
  });
});


describe('Instant CompLock writes', () => {
  it.each(['particles', 'soundcap', 'ragdolls', 'brighterlighting', 'cloth', 'lowdetailmap', 'hpbars', 'gameinfo'])(
    'previews and commits %s directly with progress and snapshot Undo', async id => {
      const pending = deferred<CompLockPreview>();
      api.previewComplockInstall.mockReturnValueOnce(pending.promise);
      const next = setup({ installed: [installed({ componentId: id, variantId: 'stock' })], canRollback: true, rollbackId: 'snapshot' });
      api.commitComplockPlan.mockResolvedValue(next);
      await mountAt();
      await showAll();
      await select(id);
      expect(moduleRow(id).getAttribute('aria-busy')).toBe('true');
      expect(api.previewComplockInstall).toHaveBeenCalledExactlyOnceWith({ selections: [{
        componentId: id, variantId: 'stock', ...(id === 'gameinfo' && { fov: '0' }),
      }] });
      expect(api.commitComplockPlan).not.toHaveBeenCalled();
      api.getComplockSetup.mockResolvedValue(next);
      await act(async () => pending.resolve(batch({ performance: id === 'cloth' ? plan() : undefined })));
      expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', []);
      expect(api.commitPerformancePlan).not.toHaveBeenCalled();
      expect(moduleRow(id).getAttribute('aria-busy')).toBe('false');
      expect(moduleSwitch(id).checked).toBe(true);
      expect(toast().message).toContain(' enabled.');
      expect(toast().actionLabel).toBe('Undo');
      expect(screen.queryByRole('dialog')).toBeNull();
      await act(async () => { toast().onAction!(); });
      expect(api.rollbackComplockUpdate).toHaveBeenCalledExactlyOnceWith('snapshot');
    });

  it.each([true, false])('toggles a managed module offline, preserving revision and snapshot (enabled %s)', async enabled => {
    const state = (on: boolean) => setup({
      installed: [installed({ enabled: on, wantedEnabled: on, pinnedRevision: 16, pauseState: on ? 'active' : 'disabled' })],
      canRollback: true, rollbackId: on ? 'on-snapshot' : 'off-snapshot',
    });
    api.getComplockSetup.mockResolvedValue(state(enabled));
    api.setComplockEnabled.mockResolvedValue(state(!enabled));
    await mountAt();
    api.getComplockSetup.mockResolvedValue(state(!enabled));
    await select('particles');
    expect(api.setComplockEnabled).toHaveBeenCalledExactlyOnceWith('particles', !enabled);
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
    expect(moduleSwitch('particles').checked).toBe(!enabled);
    expect(toast().message).toBe(enabled ? 'Particle Pruning disabled.' : 'Particle Pruning enabled.');
    await act(async () => { toast().onAction!(); });
    expect(api.rollbackComplockUpdate).toHaveBeenCalledWith(enabled ? 'off-snapshot' : 'on-snapshot');
  });

  it('queues a rapid off click behind an install and uses the verified managed state', async () => {
    const prepare = deferred<CompLockPreview>();
    api.previewComplockInstall.mockReturnValueOnce(prepare.promise);
    await mountAt();
    await select('particles');
    expect(moduleSwitch('particles').checked).toBe(true);
    await select('particles');
    expect(moduleSwitch('particles').checked).toBe(false);
    expect(api.setComplockEnabled).not.toHaveBeenCalled();
    api.getComplockSetup.mockResolvedValueOnce(setup({ installed: [installed()] }));
    await act(async () => prepare.resolve(batch()));
    expect(api.setComplockEnabled).toHaveBeenCalledExactlyOnceWith('particles', false);
    expect(api.previewComplockInstall).toHaveBeenCalledOnce();
    expect(moduleSwitch('particles').checked).toBe(false);
  });

  it('rolls back the UI after a failed install and permits the next request', async () => {
    api.previewComplockInstall.mockRejectedValueOnce(new Error('COMPLOCK_DOWNLOAD_FAILED'));
    await mountAt();
    await select('particles');
    expect(toast().tone).toBe('error');
    expect(moduleSwitch('particles').checked).toBe(false);
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await select('particles');
    expect(api.commitComplockPlan).toHaveBeenCalledOnce();
    expect(toast().actionLabel).toBeUndefined();
  });

  it('focuses a conflicting cloth pin and never publishes a partial No Cloth change', async () => {
    api.setStatus(applied('grimoire-clean', '2.9', { pinnedConvars: { cloth_update: { value: 'true', enabled: true } } }));
    api.previewComplockInstall.mockResolvedValue(batch({ performance: plan({ blockers: ['clothConflict'] }) }));
    await mountAt(route + '&module=cloth');
    expect(row('cloth').getByText('cloth_update=false')).toBeTruthy();
    await select('cloth');
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(api.cancelComplockPlan).toHaveBeenCalledWith('reviewed-pack');
    expect(screen.queryByRole('dialog')).toBeNull();
    await click(within(element('[data-attention="cloth"]')).getByRole('button'));
    expect(document.activeElement).toBe(element('[data-convar-pin="cloth_update"] input'));
    await click(element('[data-convar-pin="cloth_update"] input'));
    expect(document.querySelector('[data-attention="cloth"]')).toBeNull();
    expect(api.previewPerformancePlan).toHaveBeenCalledWith(expect.objectContaining({
      pinnedUpdates: { cloth_update: { enabled: false } },
    }));
  });

  it('points to the physics switch when a layer is blocking No Cloth', async () => {
    api.setStatus(applied('grimoire-clean', '2.9', { policy: { layers: { 'particles-physics': false } } }));
    api.previewComplockInstall.mockRejectedValueOnce(new Error('COMPLOCK_CLOTH_CONFLICT'));
    await mountAt(route + '&module=cloth');
    await select('cloth');
    await click(within(element('[data-attention="cloth"]')).getByRole('button'));
    expect(document.activeElement).toBe(element('[data-layer="particles-physics"] input'));
  });
});

describe('One confirmation for HUD ownership and script trust', () => {
  const hudPreview = (extra: Partial<CompLockPreview> = {}) => batch({
    id: 'hud-preview', changes: [{ componentId: 'hud', action: 'install' }],
    selections: [{ componentId: 'hud', variantId: 'stock' }], safety: [safety], ...extra,
  });

  it('combines switch and script consent and submits only the freshly proposed token and fingerprint', async () => {
    api.previewComplockInstall.mockResolvedValue(hudConflict);
    api.chooseComplockHud.mockResolvedValue(hudPreview());
    await mountAt();
    await select('hud');
    expect(api.chooseComplockHud).toHaveBeenCalledExactlyOnceWith('ownership', 'switch-to-complock');
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    const dialog = within(screen.getByRole('dialog', { name: 'Switch from QOL Lock to HUD++?' }));
    expect(dialog.getByText(/restore it automatically if you turn HUD\+\+ off/)).toBeTruthy();
    expect(dialog.getByText(/UI scripts from HoppCX and jcStani/)).toBeTruthy();
    expect(dialog.queryByRole('checkbox')).toBeNull();
    expect(dialog.queryByText(safety.report.fingerprint)).toBeNull();
    await click('Script details and affected files');
    for (const text of [safety.report.fingerprint, safety.publishedArtifactSha256, safety.installedByteSha256,
      'panorama/layout/hud.xml_c', 'panorama/scripts/hud.js_c']) expect(dialog.getByText(text)).toBeTruthy();
    expect(element('[data-performance-dialog="complock-confirm"]').textContent).not.toContain('performance.');
    await click('Trust scripts & switch');
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('hud-preview', [safety.report.fingerprint]);
    expect(api.resolveHudOwnership).not.toHaveBeenCalled();
    expect(api.cancelComplockPlan).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['button', 'escape', 'unmount'])('releases only the proposed token on %s and keeps QOL Lock untouched', async how => {
    api.previewComplockInstall.mockResolvedValue(hudConflict);
    api.chooseComplockHud.mockResolvedValue(hudPreview());
    const view = await mountAt();
    await select('hud');
    if (how === 'button') await click('Keep QOL Lock');
    else if (how === 'escape') await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); });
    else await act(async () => view.unmount());
    expect(api.cancelComplockPlan).toHaveBeenCalledExactlyOnceWith('hud-preview');
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(api.resolveHudOwnership).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('requires a HUD decision even for an already trusted release that replaces QOL Lock', async () => {
    api.previewComplockInstall.mockResolvedValue(hudConflict);
    api.chooseComplockHud.mockResolvedValue(hudPreview({ safety: [{ ...safety, trusted: true }] }));
    await mountAt();
    await select('hud');
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click('Switch to HUD++');
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('hud-preview', []);
  });

  it('re-enables installed script files from their local bytes using a single explicit trust action', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed({
      componentId: 'hud', name: 'HUD++', enabled: false, wantedEnabled: false, pauseState: 'disabled',
      safetyProfile: safety.report, pinnedRevision: 16,
    })] }));
    api.previewComplockInstall.mockResolvedValue(hudPreview());
    await mountAt();
    await select('hud');
    expect(api.previewComplockInstall).toHaveBeenCalledExactlyOnceWith({ installedOnly: true, selections: [{ componentId: 'hud' }] });
    expect(api.setComplockEnabled).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Allow HUD++ scripts?' })).toBeTruthy();
    await click('Trust scripts & enable');
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('hud-preview', [safety.report.fingerprint]);
  });

  it('requires new consent if a stale token is replaced by a different fingerprint', async () => {
    const fingerprint = 'e'.repeat(64);
    api.previewComplockInstall.mockResolvedValueOnce(hudPreview()).mockResolvedValueOnce(hudPreview({
      id: 'fresh', safety: [{ ...safety, report: { ...safety.report, fingerprint } }],
    }));
    api.commitComplockPlan.mockRejectedValueOnce(new Error('COMPLOCK_STALE'));
    await mountAt();
    await select('hud');
    await click('Trust scripts & enable');
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('hud-preview', [safety.report.fingerprint]);
    await click('Script details and affected files');
    expect(screen.getByText(fingerprint)).toBeTruthy();
    await click('Trust scripts & enable');
    expect(api.commitComplockPlan).toHaveBeenLastCalledWith('fresh', [fingerprint]);
  });

  it('never displaces a locked HUD', async () => {
    api.previewComplockInstall.mockResolvedValue(hudPreview({ blockers: ['COMPLOCK_HUD_OWNED'] }));
    await mountAt();
    await select('hud');
    expect(api.chooseComplockHud).not.toHaveBeenCalled();
    expect(api.cancelComplockPlan).toHaveBeenCalledWith('hud-preview');
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(toast().tone).toBe('error');
  });

  it('requires one checkbox per untrusted file and omits previously trusted fingerprints from approval', async () => {
    const second = { ...safety, componentId: 'hpbars', report: { ...safety.report, fingerprint: 'd'.repeat(64) },
      added: [{ entry: 'new.js_c', reason: 'dynamic-code' as const }], removed: [{ entry: 'old.js_c', reason: 'browser' as const }] };
    api.importComplockPackZip.mockResolvedValue(batch({
      safety: [safety, second, { ...safety, componentId: 'particles', trusted: true }],
      performance: plan(),
    }));
    await mountAt();
    await importPack();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    const checks = within(screen.getByRole('dialog')).getAllByRole('checkbox');
    expect(checks).toHaveLength(2);
    expect(reviewApply().disabled).toBe(true);
    await click(checks[0]);
    expect(reviewApply().disabled).toBe(true);
    await click(checks[1]);
    expect(reviewApply().disabled).toBe(false);
    await click('Script details and affected files');
    expect(screen.getByText('new.js_c')).toBeTruthy();
    expect(screen.getByText('old.js_c')).toBeTruthy();
    await click(reviewApply());
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', [safety.report.fingerprint, second.report.fingerprint]);
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it.each(['incomplete', 'blocked'] as const)('never approves a file with an %s verdict', async verdict => {
    api.importComplockPackZip.mockResolvedValue(batch({ safety: [{ ...safety, report: { ...safety.report, verdict } }] }));
    await mountAt();
    await importPack();
    expect(reviewApply().disabled).toBe(true);
    expect(screen.getByRole('alert')).toBeTruthy();
    await cancelDialog();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(api.cancelComplockPlan).toHaveBeenCalledWith('reviewed-pack');
  });

  it('handles pack import cancellation and releases late previews after unmount', async () => {
    const preview = deferred<CompLockPreview>();
    api.importComplockPackZip.mockResolvedValueOnce(null).mockReturnValueOnce(preview.promise);
    const view = await mountAt();
    await importPack();
    expect(screen.queryByRole('dialog')).toBeNull();
    await click(element('[data-complock-import]'));
    view.unmount();
    await act(async () => preview.resolve(batch()));
    expect(api.cancelComplockPlan).toHaveBeenCalledWith('reviewed-pack');
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });
});

describe('CompLock installation ownership', () => {
  it.each([true, false])('manages a standalone published file inline without a duplicate banner (ledger %s)', async ledger => {
    api.getComplockSetup.mockResolvedValue(setup({ externallyManaged: ledger, installed: [
      installed({ detected: 'published', externallyManaged: ledger, modId: undefined }),
    ] }));
    api.adoptComplockInstall.mockResolvedValue(batch({ changes: [{ componentId: 'particles', action: 'adopt' }] }));
    await mountAt(route);
    expect(document.querySelector('[data-attention="adopt"], [data-attention="ledger"]')).toBeNull();
    expect(row('particles').queryByRole('switch')).toBeNull();
    await click(element('[data-complock-manage="particles"]'));
    expect(api.adoptComplockInstall).toHaveBeenCalledOnce();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click(reviewApply());
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', []);
  });

  it('offers one adoption for the whole installer ledger when multiple modules are external', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ externallyManaged: true, externalLedger: { state: 'ready', token: 'external' },
      installed: [installed({ externallyManaged: true }), installed({ externallyManaged: true, componentId: 'soundcap' })],
    }));
    await mountAt();
    expect(document.querySelector('[data-complock-manage]')).toBeNull();
    await click('Manage in Grimoire');
    expect(api.adoptComplockInstall).toHaveBeenCalledOnce();
    await cancelDialog();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it('keeps an empty ledger out of the way and waits for explicit archiving', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ externalLedger: { state: 'empty', token: 'empty' } }));
    await mountAt(route);
    expect(document.querySelector('[data-attention="ledger"]')).toBeNull();
    await select('particles');
    expect(api.commitComplockPlan).toHaveBeenCalledOnce();
    expect(api.archiveExternalComplockLedger).not.toHaveBeenCalled();
    await showAll();
    await click('Archive installer file');
    expect(api.archiveExternalComplockLedger).toHaveBeenCalledWith('empty');
  });

  it.each(['COMPLOCK_INVALID_EXTERNAL', 'COMPLOCK_ADOPTION_MISMATCH'])(
    'offers a one-click archive after %s, refreshes setup and enables the switches', async code => {
      const token = 'a'.repeat(64);
      api.getComplockSetup.mockResolvedValue(setup({ externallyManaged: true, externalLedger: { state: 'ready', token } }));
      api.adoptComplockInstall.mockRejectedValue(new Error(code));
      await mountAt(route);
      expect(screen.queryByText('Reset & manage in Grimoire')).toBeNull();
      await click('Manage in Grimoire');
      expect(useToastStore.getState().toasts).toHaveLength(0);
      expect(element('[data-attention="ledger"]').textContent).toContain('Archive complock.json');
      expect(api.archiveExternalComplockLedger).not.toHaveBeenCalled();
      expect(row('particles').getByRole<HTMLInputElement>('switch').disabled).toBe(true);
      api.getComplockSetup.mockClear().mockResolvedValue(setup());
      await click('Reset & manage in Grimoire');
      expect(api.archiveExternalComplockLedger).toHaveBeenCalledExactlyOnceWith(token);
      expect(api.getComplockSetup).toHaveBeenCalledOnce();
      expect(screen.queryByText('Reset & manage in Grimoire')).toBeNull();
      expect(row('particles').getByRole<HTMLInputElement>('switch').disabled).toBe(false);
      await select('particles');
      expect(api.commitComplockPlan).toHaveBeenCalledOnce();
      expect(api.adoptComplockInstall).toHaveBeenCalledOnce();
    });

  it('offers recovery immediately for an unrecognized ledger even when the catalog is offline', async () => {
    api.getComplockSetup.mockResolvedValue(setup({
      externallyManaged: true, externalLedger: { state: 'unrecognized', token: 'broken' },
    }));
    api.getComplockCatalog.mockRejectedValue(new Error('COMPLOCK_OFFLINE'));
    await mountAt(route);
    expect(screen.queryByText('Manage in Grimoire')).toBeNull();
    expect(screen.queryByText('Review replacements')).toBeNull();
    api.getComplockSetup.mockResolvedValue(setup());
    await click('Reset & manage in Grimoire');
    expect(api.archiveExternalComplockLedger).toHaveBeenCalledExactlyOnceWith('broken');
    expect(api.adoptComplockInstall).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it.each(['update', 'replace'] as const)('reviews the exact filename and signed revision for an external %s', async action => {
    const modified = action === 'replace';
    api.getComplockSetup.mockResolvedValue(setup({
      externallyManaged: true, externalLedger: { state: modified ? 'changed' : 'ready', token: 'external' },
    }));
    api.adoptComplockInstall.mockResolvedValue(batch({ adoption: { revision: 325000002 },
      changes: [{ componentId: 'particles', action, fileName: 'pak09_dir.vpk' }] }));
    await mountAt(route);
    await click(modified ? 'Review replacements' : 'Manage in Grimoire');
    expect(api.adoptComplockInstall).toHaveBeenCalledExactlyOnceWith(undefined, modified ? 'external' : undefined);
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/complock\.json.*325000002/)).toBeTruthy();
    expect(dialog.getByText('pak09_dir.vpk')).toBeTruthy();
    expect(dialog.getByText(modified ? 'Replace local file' : 'Update')).toBeTruthy();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await cancelDialog();
    expect(api.archiveExternalComplockLedger).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(api.cancelComplockPlan).toHaveBeenCalledOnce();
  });

  it('opens Manage for an externally managed row without a detection tag', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ externallyManaged: true, installed: [
      installed({ componentId: 'soundcap', name: 'Sound stack update cap', externallyManaged: true }),
    ] }));
    await mountAt(route);
    expect(row('particles').getByRole<HTMLInputElement>('switch').disabled).toBe(true);
    expect(row('soundcap').queryByRole('switch')).toBeNull();
    await click(element('[data-complock-manage="soundcap"]'));
    expect(api.adoptComplockInstall).toHaveBeenCalledOnce();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });
});
