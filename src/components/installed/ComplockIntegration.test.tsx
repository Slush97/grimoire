// @vitest-environment jsdom

import { act, screen, within } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mod } from '../../types/mod';
import type { GameinfoStatus } from '../../types/electron';
import { useAppStore } from '../../stores/appStore';
import { useComplockStore } from '../../stores/complockStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useModUpdatesStore } from '../../stores/modUpdatesStore';
import { useToastStore } from '../../stores/toastStore';
import GameinfoBanner from '../GameinfoBanner';
import ForgeInstallModal from '../ForgeInstallModal';
import { batch, installed, safety, setup, update } from '../performance/performanceFixtures';
import { button, click, deferred, element, mockPerformance, mountAt } from '../performance/performanceTestUtils';
import ComplockCollection from './ComplockCollection';
import { collectComplockEntries } from './complockEntries';
import ModUpdatesModal from './ModUpdatesModal';

function mod(id: string, name: string, extra: Partial<Mod> = {}): Mod {
  return { id, name, fileName: id + '.vpk', path: id, metaKey: id, enabled: true, priority: 0,
    size: 100, installedAt: '2026-10-01', ...extra };
}
const skin = mod('skin', 'Existing skin', { gameBananaId: 11, gameBananaFileId: 1 });
const particles = mod('particles', 'Particle Pruning', { complock: installed() });
const paused = mod('hud', 'HUD++', { enabled: false, complock: installed({
  componentId: 'hud', enabled: false, variantId: 'stock', pauseState: 'paused-patch', pausedReason: 'resource-changed',
}) });
const pinned = mod('cloth', 'No Cloth', { complock: installed({ componentId: 'cloth', pinnedRevision: 15 }) });
const custom = mod('custom', 'HP Bars', { complock: installed({ componentId: 'hpbars', customVariant: true }) });
const gameinfo: GameinfoStatus = {
  configured: true, reason: 'ok', message: '', candidates: [], missing: false, patchGuard: {
    build: setup().build, policy: 'protective', findings: [
      { componentId: 'hud', paths: ['hud.xml_c'], paused: true, reason: 'resource-changed' },
      { componentId: 'particles', paths: ['tracer.vpcf_c'], paused: false, reason: 'stock-unreadable' },
    ],
  },
};
function Location() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}

let api: ReturnType<typeof mockPerformance>;
beforeEach(() => { api = mockPerformance(); });

describe('GameinfoBanner patch recovery', () => {
  it('launches without paused modules or enables the installed files directly without updating them', async () => {
    useGameinfoStore.setState({ gameinfo });
    await mountAt('/', <GameinfoBanner />);
    await click('Play without HUD++');
    expect(api.launchModded).toHaveBeenCalledOnce();
    expect(api.previewPausedComplockModules).not.toHaveBeenCalled();
    await click('Enable anyway');
    expect(api.previewPausedComplockModules).toHaveBeenCalledExactlyOnceWith(['hud']);
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', []);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.previewComplockUpdates).not.toHaveBeenCalled();
    expect(api.setPatchGuardPolicy).not.toHaveBeenCalled();
  });

  it('asks for script consent when enabling a paused module with unapproved files', async () => {
    useGameinfoStore.setState({ gameinfo });
    api.previewPausedComplockModules.mockResolvedValue(batch({ safety: [safety] }));
    await mountAt('/', <GameinfoBanner />);
    await click('Enable anyway');
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(button('Apply').disabled).toBe(true);
    await click(within(screen.getByRole('dialog')).getByRole('checkbox'));
    await click('Apply');
    expect(api.commitComplockPlan).toHaveBeenCalledWith('reviewed-pack', [safety.report.fingerprint]);
  });

  it('names the paused module, checks for a compatible release and gives a clear fallback without a second action', async () => {
    useAppStore.setState({ mods: [skin, particles, paused] });
    useGameinfoStore.setState({ gameinfo });
    await mountAt('/', <><GameinfoBanner /><Location /></>);
    expect(screen.getByText('Deadlock updated, so Grimoire paused HUD++ to avoid crashes. 2 other mods are still active.')).toBeTruthy();
    const actions = within(element('[data-patch-actions]'));
    expect(actions.getAllByRole('button').map(b => b.textContent)).toEqual(['Update & restore', 'Play without HUD++', 'Enable anyway']);
    expect(screen.queryByText('Review in Performance')).toBeNull();
    expect(api.checkComplockUpdates).not.toHaveBeenCalled();
    api.checkComplockUpdates.mockResolvedValue([update, { ...update, componentId: 'hud', variantId: 'stock', state: 'incompatible' }]);
    await click('Update & restore');
    expect(api.checkComplockUpdates).toHaveBeenCalledExactlyOnceWith(true);
    expect(api.previewComplockUpdates).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.map(t => t.message)).toEqual([
      'No updated HUD++ release yet. Play without it or try again later.',
    ]);
  });

  it('names a group, omits the zero-active count and handles a now-unavailable preview', async () => {
    useGameinfoStore.setState({ gameinfo: { ...gameinfo, patchGuard: {
      ...gameinfo.patchGuard!, findings: gameinfo.patchGuard!.findings.map(m => ({ ...m, paused: true })),
    } } });
    api.checkComplockUpdates.mockResolvedValue([update]);
    api.previewComplockUpdates.mockResolvedValue(null);
    await mountAt('/', <GameinfoBanner />);
    expect(screen.getByText('Deadlock updated, so Grimoire paused 2 CompLock modules to avoid crashes.')).toBeTruthy();
    expect(button('Play without paused modules')).toBeTruthy();
    await click('Update & restore');
    expect(api.previewComplockUpdates).toHaveBeenCalledExactlyOnceWith(['hud', 'particles'], true);
    expect(useToastStore.getState().toasts.at(-1)?.message).toMatch(/Play without them or try again later/);
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it.each([
    ['pinned', 'Unlock the version before changing this module.'],
    ['modified', 'A local or custom file would be overwritten. Keep it or remove it first.'],
  ] as const)('explains why a %s file cannot be restored', async (state, message) => {
    useGameinfoStore.setState({ gameinfo });
    api.checkComplockUpdates.mockResolvedValue([{ ...update, componentId: 'hud', variantId: 'stock', state }]);
    await mountAt('/', <GameinfoBanner />);
    await click('Update & restore');
    expect(useToastStore.getState().toasts.at(-1)?.message).toBe(message);
    expect(api.previewComplockUpdates).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it('reviews a revalidated release even if the published files have not changed', async () => {
    useGameinfoStore.setState({ gameinfo });
    api.checkComplockUpdates.mockResolvedValue([{
      ...update, componentId: 'hud', variantId: 'stock', state: 'current', artifactChanged: false,
    }]);
    api.previewComplockUpdates.mockResolvedValue(batch({ safety: [safety] }));
    await mountAt('/', <GameinfoBanner />);
    await click('Update & restore');
    expect(api.previewComplockUpdates).toHaveBeenCalledExactlyOnceWith(['hud'], true);
    expect(button('Apply reviewed update').disabled).toBe(true);
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click(screen.getByLabelText('Allow HUD++ scripts to run'));
    await click('Apply reviewed update');
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', [safety.report.fingerprint]);
  });

  it('does not preview or restore for a different installation after a slow release check', async () => {
    const result = deferred<(typeof update)[]>();
    api.checkComplockUpdates.mockReturnValueOnce(result.promise);
    useGameinfoStore.setState({ gameinfo });
    await mountAt('/', <GameinfoBanner />);
    await click('Update & restore');
    expect(button('Enable anyway').disabled).toBe(true);
    await act(async () => useAppStore.setState(s => ({
      settings: { ...s.settings!, devMode: true, devDeadlockPath: '/fixture/new' },
    })));
    await act(async () => result.resolve([{ ...update, componentId: 'hud', variantId: 'stock' }]));
    expect(api.previewComplockUpdates).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it('combines gameinfo and performance recovery with a separately reviewed update and restore', async () => {
    api.checkComplockUpdates.mockResolvedValue([{ ...update, componentId: 'hud', variantId: 'stock' }]);
    const fix = vi.fn(async () => ({ perfRestored: true, perfError: null }));
    useGameinfoStore.setState({ fix, perfWiped: true, gameinfo: { ...gameinfo, configured: false, reason: 'mods-not-loaded' } });
    await mountAt('/', <GameinfoBanner />);
    expect(document.querySelectorAll('[data-post-patch]')).toHaveLength(1);
    expect(screen.getByText(/your performance config was removed/)).toBeTruthy();
    await click('Fix now');
    expect(fix).toHaveBeenCalledOnce();
    expect(api.recheck).toHaveBeenCalledOnce();
    await click('Update & restore');
    expect(api.checkComplockUpdates).toHaveBeenCalledExactlyOnceWith(true);
    expect(api.previewComplockUpdates).toHaveBeenCalledWith(['hud'], true);
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click('Apply reviewed update');
    expect(api.commitComplockPlan).toHaveBeenCalledWith('reviewed-pack', []);
  });

  it('hides warn-only findings and reopens a dismissed recovery bar for a new build', async () => {
    useGameinfoStore.setState({ gameinfo: { ...gameinfo, patchGuard: {
      ...gameinfo.patchGuard!, findings: gameinfo.patchGuard!.findings.slice(1), policy: 'warn-only',
    } } });
    await mountAt('/', <GameinfoBanner />);
    expect(document.querySelector('[data-post-patch]')).toBeNull();
    act(() => useGameinfoStore.setState({ gameinfo }));
    await click('Hide gameinfo banner until next launch');
    expect(document.querySelector('[data-post-patch]')).toBeNull();
    act(() => useGameinfoStore.setState({ gameinfo: { ...gameinfo, patchGuard: {
      ...gameinfo.patchGuard!, build: { ...gameinfo.patchGuard!.build, buildId: '1750' },
    } } }));
    expect(button('Update & restore')).toBeTruthy();
  });
});

describe('Installed CompLock collection', () => {
  it('partitions after filtering without mutating physical order or grouping selection targets', () => {
    const single = (mod: Mod) => ({ kind: 'single' as const, mod, key: mod.id });
    const entries = { visibleEnabled: [single(particles), single(skin), single(pinned)], visibleDisabled: [single(paused)] };
    const grouped = collectComplockEntries(entries, false);
    expect(grouped.components).toEqual([particles, pinned, paused]);
    expect(grouped.visibleEnabled).toEqual([single(skin)]);
    expect(grouped.visibleDisabled).toEqual([]);
    expect(entries.visibleEnabled.map(row => row.key)).toEqual(['particles', 'skin', 'cloth']);
    expect(collectComplockEntries(entries, true)).toEqual({ ...entries, components: [] });
  });

  it('keeps updates and navigation available while collapsed, then exposes named pin and enable controls', async () => {
    const onUpdates = vi.fn();
    useComplockStore.setState({ updates: [update] });
    await mountAt('/', <><ComplockCollection mods={[particles, pinned]} searching={false} onUpdates={onUpdates} /><Location /></>);
    expect(screen.queryByText('Particle Pruning')).toBeNull();
    expect(screen.getByText('CompLock (2)')).toBeTruthy();
    expect(screen.getByText('2 active')).toBeTruthy();
    expect(screen.getByText('1 update')).toBeTruthy();
    const header = element('[data-complock-collection] [aria-expanded]');
    expect(header.getAttribute('aria-expanded')).toBe('false');
    await click(element('[data-complock-check-updates]'));
    expect(onUpdates).toHaveBeenCalledOnce();
    expect(button('Open Performance').textContent).toBe('Performance');
    await click(header);
    expect(element('[data-installed-component="particles"]').textContent).toContain('Particle Pruning');
    expect(button('Unlock version for No Cloth').getAttribute('aria-pressed')).toBe('true');
    expect(button('Unlock version for No Cloth').title).toBe('Unlock version');
    expect(button('Lock version for Particle Pruning').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('Update available')).toBeTruthy();
    await click(within(element('[data-installed-component="particles"]')).getByRole('switch', { name: 'Particle Pruning' }));
    expect(api.setComplockEnabled).toHaveBeenCalledWith('particles', false);
    await click('Lock version for Particle Pruning');
    expect(api.pinComplockRevision).toHaveBeenCalledWith('particles', true);
    await click('Unlock version for No Cloth');
    expect(api.pinComplockRevision).toHaveBeenCalledWith('cloth', false);
    await click('Open Performance');
    expect(screen.getByText('/settings/performance?tab=complock')).toBeTruthy();
  });

  it('opens for a paused module and keeps the restore choice separate from immediate restore', async () => {
    api.checkComplockUpdates.mockResolvedValue([{ ...update, componentId: 'hud', variantId: 'stock' }]);
    await mountAt('/', <ComplockCollection mods={[particles, paused]} searching={false} onUpdates={vi.fn()} />);
    const header = element('[data-complock-collection] [aria-expanded]');
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('1 paused')).toBeTruthy();
    expect(screen.getByText('Paused after game patch')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('switch', { name: 'Restore HUD++ when compatible' }).checked).toBe(true);
    await click(header);
    expect(screen.queryByText('Paused after game patch')).toBeNull();
    await click(header);
    await click('Restore');
    expect(api.previewComplockUpdates).toHaveBeenCalledWith(['hud'], true);
    expect(api.setComplockEnabled).not.toHaveBeenCalled();
  });

  it('uses cached variant titles and moves revisions into tooltips without fetching the catalog', async () => {
    const hud = installed({ componentId: 'hud', variantId: 'cumulative', variantTitle: 'Cumulative damage' });
    const usual = installed({ componentId: 'soundcap', variantId: 'default' });
    api.getComplockSetup.mockResolvedValue(setup({ installed: [hud, usual] }));
    await mountAt('/', <ComplockCollection searching onUpdates={vi.fn()} mods={[
      mod('hud', 'HUD++', { complock: hud }), mod('soundcap', 'Sound cap', { complock: usual }),
    ]} />);
    expect(screen.getByText('Cumulative damage')).toBeTruthy();
    expect(screen.queryByText('default')).toBeNull();
    expect(screen.queryByText(/Revision 16/)).toBeNull();
    expect(screen.getAllByTitle('Revision 16')).toHaveLength(2);
    expect(api.getComplockCatalog).not.toHaveBeenCalled();
  });

  it('uses the exact mod ID for a custom variant and keeps it out of revision pinning', async () => {
    const toggleMod = vi.fn();
    useAppStore.setState({ toggleMod });
    await mountAt('/', <ComplockCollection mods={[custom]} searching onUpdates={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Lock version/ })).toBeNull();
    await click(screen.getByRole('switch'));
    expect(toggleMod).toHaveBeenCalledWith('custom');
    expect(api.setComplockEnabled).not.toHaveBeenCalled();
  });
});

describe('CompLock builder confirmation', () => {
  const data = { name: 'Custom HP bars', requestId: 'fixture', author: 'Designer', sizeBytes: 2048, origin: 'https://deadlockconfig.com' };

  it('shows the sender and measured size before the install button arms', async () => {
    const respond = vi.fn();
    vi.useFakeTimers();
    try {
      await mountAt('/', <ForgeInstallModal data={data} needsGamePath={false} onRespond={respond} />);
      const dialog = within(screen.getByRole('dialog', { name: 'Install this mod?' }));
      expect(dialog.getByText('Sent from deadlockconfig.com')).toBeTruthy();
      expect(dialog.getByText('Mod').nextElementSibling?.textContent).toBe(data.name);
      expect(dialog.getByText('Author').nextElementSibling?.textContent).toBe(data.author);
      expect(dialog.getByText('Size').nextElementSibling?.textContent).toBe('2 KB');
      expect(dialog.getByText(/starts disabled/)).toBeTruthy();
      expect(button('Install').disabled).toBe(true);
      await click('Install');
      expect(respond).not.toHaveBeenCalled();
      await act(async () => { vi.advanceTimersByTime(600); });
      await click('Install');
      expect(respond).toHaveBeenCalledExactlyOnceWith(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a missing game folder on the setup path', async () => {
    const respond = vi.fn();
    await mountAt('/', <ForgeInstallModal data={data} needsGamePath onRespond={respond} />);
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
    await click('Open Settings');
    expect(respond).toHaveBeenCalledExactlyOnceWith(false);
  });
});

describe('ModUpdatesModal with CompLock', () => {
  async function openUpdates(mods: Mod[]) {
    const props = { mods, updateIds: new Set(mods.map(mod => mod.id)), onUpdate: vi.fn(), onIgnore: vi.fn(),
      onOpen: vi.fn(), onClose: vi.fn() };
    await mountAt('/', <ModUpdatesModal {...props} />);
    return props;
  }

  it('separates GameBanana updates, preserves pins and custom variants, and commits only reviewed files', async () => {
    api.checkComplockUpdates.mockResolvedValue([update]);
    api.previewComplockUpdates.mockResolvedValue(batch({ safety: [safety] }));
    const props = await openUpdates([skin, particles, pinned, custom]);
    expect(screen.getByRole('heading', { name: 'GameBanana updates (1)' })).toBeTruthy();
    expect(screen.getByText('Version locked')).toBeTruthy();
    expect(screen.getByText('Custom file')).toBeTruthy();
    expect(element('[data-complock-update="particles"]').textContent).not.toContain('Revision 16');
    expect(screen.getByTitle('Revision 16 · New revision 17')).toBeTruthy();
    await click('Update GameBanana mods');
    expect(props.onUpdate).toHaveBeenCalledWith(['skin']);
    await click('Review update for Particle Pruning');
    expect(api.previewComplockUpdates).toHaveBeenCalledWith(['particles'], false);
    expect(button('Apply reviewed update').disabled).toBe(true);
    await click(screen.getByRole('checkbox'));
    await click('Apply reviewed update');
    expect(api.commitComplockPlan).toHaveBeenCalledWith('reviewed-pack', [safety.report.fingerprint]);
    expect(props.onUpdate).toHaveBeenCalledOnce();
  });

  it('reviews paused files even when the compatible file already matches, without closing the parent modal', async () => {
    api.checkComplockUpdates.mockResolvedValue([{ ...update, componentId: 'hud', variantId: 'stock', state: 'current' }]);
    const props = await openUpdates([paused]);
    expect(within(element('[data-complock-update="hud"]')).getByText('Current')).toBeTruthy();
    await click('Review update for HUD++');
    expect(api.previewComplockUpdates).toHaveBeenCalledWith(['hud'], true);
    await click('Cancel');
    expect(api.cancelComplockPlan).toHaveBeenCalledWith('reviewed-pack');
    expect(props.onClose).not.toHaveBeenCalled();
    expect(element('[data-complock-updates]')).toBeTruthy();
    await click('Done');
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it('excludes a stale pin, a custom variant and a different installed variant from batch review', async () => {
    api.checkComplockUpdates.mockResolvedValue([
      update, { ...update, componentId: 'cloth' }, { ...update, componentId: 'hpbars' },
      { ...update, componentId: 'soundcap', variantId: 'other' },
    ]);
    const sound = mod('sound', 'Sound cap', { complock: installed({ componentId: 'soundcap', variantId: 'stock' }) });
    await openUpdates([particles, pinned, custom, sound]);
    expect(screen.getAllByText('Update available')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Review \d+ updates/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /Review update for/ })).toHaveLength(1);
  });

  it('respects live progress and does not offer a duplicate component update', async () => {
    api.checkComplockUpdates.mockResolvedValue([update]);
    useModUpdatesStore.setState(s => ({ state: { ...s.state, updatingComplockIds: ['particles'] } }));
    await openUpdates([particles]);
    expect(screen.getByRole('status').textContent).toBe('Updating…');
    expect(screen.queryByText('Review update')).toBeNull();
    expect(button('Check updates').disabled).toBe(true);
    expect(api.previewComplockUpdates).not.toHaveBeenCalled();
  });

  it('releases an uncommitted review when the active installation changes', async () => {
    api.checkComplockUpdates.mockResolvedValue([update]);
    await openUpdates([particles]);
    await click('Review update for Particle Pruning');
    expect(element('[data-performance-dialog="complock-review"]')).toBeTruthy();
    await act(async () => useAppStore.setState(state => ({
      settings: { ...state.settings!, devMode: true, devDeadlockPath: '/fixture/second' },
    })));
    expect(document.querySelector('[data-performance-dialog="complock-review"]')).toBeNull();
    expect(api.cancelComplockPlan).toHaveBeenCalledWith('reviewed-pack');
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });
});
