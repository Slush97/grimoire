// @vitest-environment jsdom

import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompLockPreview } from '../../types/complock';
import { useModUpdatesStore } from '../../stores/modUpdatesStore';
import { useToastStore } from '../../stores/toastStore';
import { batch, catalog, hudConflict, installed, plan, safety, setup, update } from './performanceFixtures';
import { button, cancelDialog, click, deferred, element, mockPerformance, mountAt, openWorkbench, reviewApply, tab } from './performanceTestUtils';
import BeforeAfterCompare from './BeforeAfterCompare';

const route = '/settings/performance?tab=complock';
const row = (id: string) => within(element(`[data-complock-module="${id}"]`));
const select = (id: string) => click(row(id).getByRole('switch'));
const showAll = () => click(element('[data-complock-show-all]'));
async function importPack() {
  await showAll();
  await click('Import pack');
}
let api: ReturnType<typeof mockPerformance>;
beforeEach(() => { api = mockPerformance(); });

describe('CompLock catalog', () => {
  it('keeps only the four featured modules visible and reveals controls on demand', async () => {
    await mountAt();
    const ids = () => Array.from(document.querySelectorAll<HTMLElement>('[data-complock-module]'), item => item.dataset.complockModule);
    expect(ids()).toEqual(['soundcap', 'particles', 'ragdolls', 'hud']);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText('Import pack')).toBeNull();
    expect(screen.queryByText('Custom builders')).toBeNull();
    await select('particles');
    expect(row('particles').getByRole('combobox').title).toBe('Default tracers and hit effects');
    await select('particles');
    expect(screen.queryByRole('combobox')).toBeNull();
    await click('Inspect HUD++');
    expect(row('hud').getByRole('combobox')).toBeTruthy();
    expect(row('hud').getByText('Helps CPU FPS')).toBeTruthy();
    expect(row('hud').getByRole<HTMLInputElement>('switch').checked).toBe(false);
    await click('Inspect HUD++');
    expect(screen.queryByRole('combobox')).toBeNull();
    await click('Show all (10)');
    expect(ids()).toHaveLength(10);
    expect(button('Import pack')).toBeTruthy();
    expect(screen.getByText('Custom builders')).toBeTruthy();
    await select('cloth');
    await click('Show fewer');
    expect(ids()).toEqual(['soundcap', 'particles', 'ragdolls', 'hud', 'cloth']);
    expect(row('cloth').getByRole<HTMLInputElement>('switch').checked).toBe(true);
    await select('cloth');
    expect(ids()).toHaveLength(4);
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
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
    expect(row('cloth').getByText('Already installed')).toBeTruthy();
    expect(row('hpbars').getByText('Disabled')).toBeTruthy();
    expect(row('lowdetailmap').getByText('Paused after game patch')).toBeTruthy();
    expect(row('gameinfo').getByRole('button', { name: 'Manage' })).toBeTruthy();
    expect(row('retired').getByText('Legacy component')).toBeTruthy();
    expect(document.querySelector('[data-complock-module="hitsounds"]')).toBeNull();
  });

  it('waits for catalog layout before scrolling a legacy section link and keeps local modules visible while loading', async () => {
    const pending = deferred<typeof catalog>();
    api.getComplockCatalog.mockReturnValueOnce(pending.promise);
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed()] }));
    await mountAt(route);
    expect(row('particles').getByText('Particle Pruning')).toBeTruthy();
    const section = element('#settings-performance-complock');
    section.scrollIntoView = vi.fn();
    await act(async () => pending.resolve(catalog));
    expect(section.scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'start' });
    expect(row('particles').getByRole('combobox')).toBeTruthy();
    await click(element('[data-complock-refresh]'));
    expect(section.scrollIntoView).toHaveBeenCalledOnce();
  });

  it.each(['particles', 'cloth'])('keeps the legacy %s link on Setup and focuses the expanded inspector', async id => {
    await mountAt(route + '&module=' + id);
    expect(element('#performance-section-tab-setup').getAttribute('aria-selected')).toBe('true');
    expect(element('[data-complock-show-all]').getAttribute('aria-expanded')).toBe(String(id === 'cloth'));
    const inspect = row(id).getByRole('button', { name: /^Inspect / });
    expect(document.activeElement).toBe(inspect);
    expect(inspect.getAttribute('aria-expanded')).toBe('true');
    expect(row(id).getByRole<HTMLInputElement>('switch').checked).toBe(false);
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
  });

  it('offers comparison on the preview, keeps inspection independent and stages via a named switch', async () => {
    await mountAt(route);
    const inspect = button('Inspect Particle Pruning');
    const image = inspect.querySelector('img')!;
    expect(image.getAttribute('src')).toBe(catalog.components[0].after);
    expect(within(inspect).getByText('Compare')).toBeTruthy();
    expect(button('Inspect Sound stack update cap').querySelector('img')).toBeNull();
    const control = row('particles').getByRole<HTMLInputElement>('switch', { name: 'Select Particle Pruning' });
    await click(image);
    expect(row('particles').getByRole('slider')).toBeTruthy();
    expect(control.checked).toBe(false);
    await click(control);
    expect(control.checked).toBe(true);
    expect(element('[data-complock-module="particles"]').dataset.pending).toBe('true');
    expect(inspect.getAttribute('aria-expanded')).toBe('true');
  });

  it('follows the selected variant poster, falls back to a shared shot and survives broken images', async () => {
    const fixture = structuredClone(catalog);
    const hud = fixture.components.find(item => item.id === 'hud')!;
    hud.visuals = [{ clip: { poster: 'shared.webp' }, alt: 'Shared HUD preview' }];
    hud.variants[1].visuals = [
      { area: 'before', clip: { webm: 'before.webm', poster: 'hud.webp' } },
      { area: 'after', clip: { webm: 'after.webm' } },
    ];
    api.getComplockCatalog.mockResolvedValue(fixture);
    await mountAt(route);
    const inspect = button('Inspect HUD++');
    expect(inspect.querySelector('img')?.getAttribute('src')).toBe('shared.webp');
    expect(within(inspect).queryByText('Compare')).toBeNull();
    await select('hud');
    fireEvent.change(row('hud').getByRole('combobox'), { target: { value: 'small' } });
    const poster = inspect.querySelector('img')!;
    expect(poster.getAttribute('src')).toBe('hud.webp');
    expect(within(inspect).getByText('Compare')).toBeTruthy();
    expect(document.querySelector('video')).toBeNull();
    fireEvent.error(poster);
    expect(inspect.querySelector('img')).toBeNull();
    await click(inspect);
    expect(row('hud').getByRole('slider')).toBeTruthy();
    fireEvent.change(row('hud').getByRole('combobox'), { target: { value: 'stock' } });
    expect(inspect.querySelector('img')?.getAttribute('src')).toBe('shared.webp');
    expect(row('hud').getByRole('img', { name: 'Shared HUD preview' }).getAttribute('src')).toBe('shared.webp');
    expect(row('hud').queryByRole('slider')).toBeNull();
  });

  it.each([true, false])('scrolls the comparison into view once on expand (reduced motion %s)', async reduced => {
    vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
    api.getComplockCatalog.mockResolvedValue({ ...catalog, credits: ['HoppCX', 'jcStani', 'BreadRollius'] });
    await mountAt(route);
    const scroll = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scroll;
    try {
      await click('Inspect Particle Pruning');
      expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'nearest', behavior: reduced ? 'instant' : 'smooth' });
      expect(scroll.mock.contexts[0]).toBe(element('[data-compare]'));
      await select('particles');
      expect(scroll).toHaveBeenCalledOnce();
      expect(row('particles').getByRole('combobox').title).toBe('Default tracers and hit effects');
      expect(row('particles').queryByText('Moderate patch sensitivity')).toBeTruthy();
      expect(row('hud').getByText('May pause after game updates')).toBeTruthy();
      await showAll();
      expect(row('particles').getByText('Helps GPU FPS')).toBeTruthy();
      expect(row('gameinfo').getByText('CompLock engine config')).toBeTruthy();
      expect(row('gameinfo').queryByRole('combobox')).toBeNull();
      expect(row('gameinfo').queryByText('gameinfo.gi')).toBeNull();
      expect(row('gameinfo').queryByText('Low patch sensitivity')).toBeNull();
      await click('Inspect CompLock engine config');
      expect(row('gameinfo').getByText('Auto-tuned for your PC')).toBeTruthy();
      expect(row('gameinfo').getByText('gameinfo.gi').tagName).toBe('CODE');
      expect(row('particles').queryByText('Moderate patch sensitivity')).toBeNull();
      expect(screen.getByText('By HoppCX, jcStani, and BreadRollius')).toBeTruthy();
    } finally { HTMLElement.prototype.scrollIntoView = original; }
  });

  it('counts cached updates in the CompLock header without a second update check', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed()], cachedUpdates: [update] }));
    await mountAt();
    expect(element('[data-complock-updates]').textContent).toContain('1');
    expect(api.checkComplockUpdates).not.toHaveBeenCalled();
    expect(api.getComplockCatalog).toHaveBeenCalledOnce();
  });

  it('loads offline provenance and refreshes on demand without changing installation state', async () => {
    await mountAt();
    expect(screen.getByText(/Offline · Last checked/).title).toBe('Revision 17');
    expect(screen.getByRole('heading', { name: 'CompLock' })).toBeTruthy();
    expect(screen.getByText('By HoppCX, jcStani, and BreadRollius')).toBeTruthy();
    await showAll();
    expect(row('particles').getByText(/BreadRollius/)).toBeTruthy();
    expect(row('cloth').getByText(/Disables cloth movement/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'deadlockconfig.com' }).getAttribute('href')).toMatch(/^https:\/\/deadlockconfig.com/);
    api.getComplockCatalog.mockResolvedValue({ ...catalog, offline: false, revision: 18 });
    await click('Refresh');
    expect(api.getComplockCatalog).toHaveBeenLastCalledWith(true);
    expect(screen.getByText(/^Checked /).title).toBe('Revision 18');
    expect(screen.queryByText(/Revision 18/)).toBeNull();
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
  });

  it('allows inspection and exact per-variant benchmark provenance without staging the module', async () => {
    await mountAt(route);
    await click('Inspect Particle Pruning');
    const inspector = row('particles');
    expect(inspector.getByRole<HTMLInputElement>('switch').checked).toBe(false);
    expect(inspector.getByRole('slider')).toBeTruthy();
    await click(/CompLock benchmark · Stock/);
    for (const value of ['+5.25%', 'Not measured', 'Ryzen 5 5600X', 'DX11', '1734', 'Stock with shadows']) {
      expect(inspector.getByText(value)).toBeTruthy();
    }
    expect(inspector.getByRole('link', { name: 'Test methodology' }).getAttribute('href')).toMatch(/benchmarks/);
    expect(document.querySelector('[data-performance-pending]')).toBeNull();
    await select('particles');
    expect(inspector.getByRole('slider')).toBeTruthy();
    fireEvent.change(inspector.getByRole('combobox'), { target: { value: 'reduced' } });
    await click('Review details');
    expect(api.previewComplockInstall).toHaveBeenCalledWith({
      selections: [{ componentId: 'particles', variantId: 'reduced' }],
    });
    expect(within(screen.getByRole('dialog')).getByText('Reduced tracers')).toBeTruthy();
    await cancelDialog();
    expect(api.cancelComplockPlan).toHaveBeenCalledWith('reviewed-pack');
    expect(inspector.getByRole<HTMLInputElement>('switch').checked).toBe(true);
    await select('particles');
    expect(document.querySelector('[data-performance-pending]')).toBeNull();
  });

  it('opens the signed config from Community and preserves the literal stock FOV option', async () => {
    await mountAt();
    await openWorkbench('Community presets');
    await click(element('[data-preset="complock"]'));
    const fov = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Field of view' });
    expect(fov.value).toBe('0');
    expect(fov.selectedOptions[0].textContent).toBe('Default FOV');
    expect(button('Inspect CompLock engine config').getAttribute('aria-expanded')).toBe('true');
    fireEvent.change(fov, { target: { value: '2.35' } });
    expect(fov.value).toBe('2.35');
    fireEvent.change(fov, { target: { value: '0' } });
    await click('Review details');
    expect(api.previewComplockInstall).toHaveBeenCalledWith({
      selections: [{ componentId: 'gameinfo', variantId: 'stock', fov: '0' }],
    });
  });

  it('shows paired settings and sends custom variants to the builders without replacing their files', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed({
      componentId: 'hpbars', name: 'Custom health bars', customVariant: true,
    })] }));
    await mountAt(route + '&module=cloth');
    expect(row('cloth').getByText(/cloth_update/)).toBeTruthy();
    expect(row('hpbars').queryByRole('switch')).toBeNull();
    expect(row('hpbars').queryByRole('button', { name: 'Manage' })).toBeNull();
    expect(row('hpbars').getByText('Custom variant').title).toContain('Automatic updates leave custom variants alone');
    expect(screen.getByRole('link', { name: 'HP Bar Builder' }).getAttribute('href')).toContain('/docs/hpbars/');
    expect(screen.getByRole('link', { name: 'Hitsound Builder' }).getAttribute('href')).toContain('/docs/hitsound/');
    expect(screen.getByText('Local builder connection off')).toBeTruthy();
  });

  it.each([{ locallyModified: true, externallyManaged: true }, { detected: 'embedded' as const }])(
    'explains why modified files are read-only without offering adoption (%#)', async change => {
      api.getComplockSetup.mockResolvedValue(setup({ installed: [installed(change)] }));
      await mountAt(route);
      expect(row('particles').getByText('Locally modified').title).toContain('Grimoire will leave them alone');
      expect(row('particles').queryByRole('switch')).toBeNull();
      expect(row('particles').queryByRole('button', { name: 'Manage' })).toBeNull();
      expect(api.adoptComplockInstall).not.toHaveBeenCalled();
    });

  it('stages disabling a managed component and keeps all update buttons locked while an update is running', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed()] }));
    api.checkComplockUpdates.mockResolvedValue([update]);
    await mountAt(route);
    expect(row('particles').getByText('Already installed')).toBeTruthy();
    expect(row('particles').getByText('Update available')).toBeTruthy();
    await select('particles');
    await click('Review details');
    expect(api.previewComplockInstall).toHaveBeenCalledWith({ selections: [], disable: ['particles'] });
    await cancelDialog();
    act(() => useModUpdatesStore.setState(s => ({ state: { ...s.state, updatingComplockIds: ['particles'] } })));
    expect(row('particles').queryByRole('combobox')).toBeNull();
    expect(button('1 CompLock update available').disabled).toBe(true);
    await click('Inspect Particle Pruning');
    expect(row('particles').getByRole<HTMLButtonElement>('button', { name: 'Review update' }).disabled).toBe(true);
    expect(button('Review details').disabled).toBe(true);
  });

  it('keeps an installed pinned variant selected while marking it as pinned', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed({ pinnedRevision: 16 })], cachedUpdates: [update] }));
    await mountAt(route);
    const variant = row('particles').getByRole<HTMLSelectElement>('combobox');
    expect(variant.value).toBe('reduced');
    expect(variant.disabled).toBe(true);
    expect(row('particles').getByText('Version locked')).toBeTruthy();
    expect(row('particles').queryByText('Update available')).toBeNull();
    expect(document.querySelector('[data-attention="module-updates"]')).toBeNull();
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
    fireEvent.change(inspector.getByRole('combobox'), { target: { value: 'reduced' } });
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

describe('CompLock review and ownership', () => {
  it('applies a module immediately, refreshes the header and binds the toast to its snapshot', async () => {
    const next = setup({ canRollback: true, rollbackHistoryId: null, rollbackId: 'new-install', installed: [installed()] });
    api.commitComplockPlan.mockResolvedValue(next);
    await mountAt(route);
    await select('particles');
    api.getComplockSetup.mockResolvedValue(next);
    await click(element('[data-performance-apply]'));
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('reviewed-pack', []);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('[data-performance-pending]')).toBeNull();
    expect(element('[data-performance-undo]')).toBeTruthy();
    const toast = useToastStore.getState().toasts.at(-1);
    expect(toast?.actionLabel).toBe('Undo');
    await act(async () => { toast?.onAction?.(); });
    expect(api.rollbackComplockUpdate).toHaveBeenCalledExactlyOnceWith('new-install');
    expect(api.undoLastPerformanceChange).not.toHaveBeenCalled();
  });

  it('includes the preset on master enable and waits for the HUD choice and file approval', async () => {
    api.previewComplockInstall.mockResolvedValue(hudConflict);
    api.chooseComplockHud.mockResolvedValue(batch({ id: 'chosen-hud', safety: [safety], performance: plan() }));
    await mountAt(route);
    await select('hud');
    await click(screen.getByRole('switch', { name: 'Performance' }));
    expect(api.previewComplockInstall).toHaveBeenCalledWith(expect.objectContaining({
      performance: expect.objectContaining({ presetId: 'grimoire-clean' }),
    }));
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click('Switch to HUD++');
    expect(reviewApply().disabled).toBe(true);
    expect(button('Apply exact config').disabled).toBe(true);
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click(within(screen.getByRole('dialog')).getByRole('checkbox'));
    await click(reviewApply());
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('chosen-hud', [safety.report.fingerprint]);
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('keeps the HUD decision but asks again if the exact preview has a different script fingerprint', async () => {
    api.previewComplockInstall.mockResolvedValueOnce(hudConflict).mockResolvedValueOnce(batch({
      id: 'new-files', safety: [{ ...safety, report: { ...safety.report, fingerprint: 'new-script' } }],
      performance: plan({ heldBack: [] }),
    }));
    api.chooseComplockHud.mockResolvedValue(batch({ id: 'chosen-hud', safety: [safety], performance: plan() }));
    await mountAt();
    await click(element('[data-preset="grimoire-clean"] input'));
    await select('hud');
    await click('Review details');
    await click('Switch to HUD++');
    await click(within(screen.getByRole('dialog')).getByRole('checkbox'));
    await click('Apply exact config');
    expect(api.previewComplockInstall).toHaveBeenLastCalledWith(expect.objectContaining({
      performance: expect.objectContaining({ safetyShield: false, allowDisplayOverrides: false }),
      hudOwnership: 'switch-to-complock',
    }));
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(reviewApply().disabled).toBe(true);
    await click(within(screen.getByRole('dialog')).getByRole('checkbox'));
    await click(reviewApply());
    expect(api.commitComplockPlan).toHaveBeenCalledExactlyOnceWith('new-files', ['new-script']);
  });

  it.each([
    batch({ blockers: ['COMPLOCK_INCOMPATIBLE:particles'] }),
    batch({ safety: [{ ...safety, report: { ...safety.report, verdict: 'incomplete' } }] }),
    batch({ safety: [{ ...safety, report: { ...safety.report, verdict: 'blocked' } }] }),
    batch({ performance: plan({ blockers: ['clothConflict'] }) }),
  ])('opens a disabled review instead of committing a blocked direct apply (%#)', async preview => {
    api.previewComplockInstall.mockResolvedValue(preview);
    await mountAt(route);
    await select('particles');
    await click(element('[data-performance-apply]'));
    expect(reviewApply().disabled).toBe(true);
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it.each(['external ledger', 'component blocker'])('opens adoption for a newly discovered %s and preserves the staged edits', async conflict => {
    if (conflict === 'external ledger') api.previewComplockInstall.mockRejectedValueOnce(new Error('COMPLOCK_EXTERNAL'));
    else api.previewComplockInstall.mockResolvedValueOnce(batch({ id: 'external', blockers: ['COMPLOCK_EXTERNAL:hud'] }));
    api.adoptComplockInstall.mockResolvedValue(batch({ changes: [{ componentId: 'hud', action: 'adopt' }] }));
    await mountAt(route);
    await select('particles');
    await click(element('[data-performance-apply]'));
    expect(api.adoptComplockInstall).toHaveBeenCalledOnce();
    if (conflict === 'component blocker') expect(api.cancelComplockPlan).toHaveBeenCalledWith('external');
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(screen.getByText('Manage in Grimoire')).toBeTruthy();
    await cancelDialog();
    expect(element('[data-performance-pending]')).toBeTruthy();
    expect(row('particles').getByRole<HTMLInputElement>('switch').checked).toBe(true);
  });

  it.each([
    ['Keep existing HUD', 'keep-existing'],
    ['Switch to HUD++', 'switch-to-complock'],
  ])('re-previews the same imported pack for %s and releases the new token on cancel', async (label, choice) => {
    api.importComplockPackZip.mockResolvedValue(hudConflict);
    api.chooseComplockHud.mockResolvedValue(batch({ id: 'hud-choice' }));
    await mountAt(route);
    await importPack();
    expect(screen.getByRole('dialog', { name: 'Choose your HUD' })).toBeTruthy();
    expect(screen.getByText('Current HUD').nextElementSibling?.textContent).toBe('QOL Lock');
    expect(screen.getByText('Replacing with').nextElementSibling?.textContent).toBe('HUD++');
    expect(button('View affected files').getAttribute('aria-expanded')).toBe('false');
    await click('View affected files');
    expect(screen.getByText('panorama/layout/hud.xml_c')).toBeTruthy();
    await click(label);
    expect(api.chooseComplockHud).toHaveBeenCalledWith('ownership', choice);
    expect(api.importComplockPackZip).toHaveBeenCalledOnce();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await cancelDialog();
    expect(api.cancelComplockPlan).toHaveBeenCalledWith('hud-choice');
  });

  it('never offers to take over a HUD owned by a locker and discards the preview on Escape', async () => {
    api.importComplockPackZip.mockResolvedValue({ ...hudConflict,
      compatibility: [{ ...hudConflict.compatibility[0], locker: true }] });
    await mountAt(route);
    await importPack();
    expect(button('Switch to HUD++').disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(api.cancelComplockPlan).toHaveBeenCalledWith('ownership');
  });

  it('requires explicit consent to each untrusted fingerprint, shows AST differences and omits already trusted files', async () => {
    const changed = { ...safety, signed: false, componentId: 'particles', unchangedProfile: false,
      report: { ...safety.report, fingerprint: 'd'.repeat(64) },
      added: [{ entry: 'added.js_c', reason: 'browser' as const }],
      removed: [{ entry: 'removed.js_c', reason: 'local-file' as const }],
    };
    api.importComplockPackZip.mockResolvedValue(batch({
      performance: plan(), compatibility: hudConflict.compatibility, safety: [
        safety, changed, { ...safety, componentId: 'cloth', trusted: true, report: { ...safety.report, fingerprint: 'trusted' } },
      ],
    }));
    await mountAt(route);
    await importPack();
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('Compatibility')).toBeTruthy();
    expect(dialog.getByText('Engine changes')).toBeTruthy();
    expect(dialog.getByRole('heading', { name: 'HUD++ runs UI scripts' }).nextElementSibling?.textContent).toBe('Verified CompLock release');
    expect(dialog.getByRole('heading', { name: 'Particle Pruning runs UI scripts' }).nextElementSibling?.textContent).toMatch(/Local copy/);
    expect(dialog.getByText('Review modules and script permissions before applying.')).toBeTruthy();
    expect(dialog.getByText('Confirm script approval above to apply.')).toBeTruthy();
    expect(dialog.queryByText(safety.publishedArtifactSha256)).toBeNull();
    expect(dialog.queryByText('Panorama script details')).toBeNull();
    const details = dialog.getAllByRole('button', { name: 'File hashes and script details' });
    expect(details.every(button => button.getAttribute('aria-expanded') === 'false')).toBe(true);
    expect(dialog.getAllByRole('checkbox')[1].compareDocumentPosition(details[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await click(details[1]);
    expect(dialog.getByText(safety.publishedArtifactSha256)).toBeTruthy();
    expect(dialog.getByText(safety.installedByteSha256)).toBeTruthy();
    expect(dialog.getByText(changed.report.fingerprint)).toBeTruthy();
    expect(dialog.getByText('Panorama script details')).toBeTruthy();
    expect(dialog.getByText('panorama/scripts/hud.js_c')).toBeTruthy();
    expect(dialog.getByText('added.js_c')).toBeTruthy();
    expect(dialog.getByText('removed.js_c')).toBeTruthy();
    expect(button('Mod files and scripts').getAttribute('aria-expanded')).toBe('false');
    await click('Mod files and scripts');
    expect(dialog.getByText('Allowed')).toBeTruthy();
    await click(within(element('[data-script-review="cloth"]')).getByRole('button', { name: 'File hashes and script details' }));
    expect(dialog.getByText('trusted')).toBeTruthy();
    expect(dialog.getAllByRole('checkbox')).toHaveLength(2);
    expect(reviewApply().disabled).toBe(true);
    await click(dialog.getByRole('checkbox', { name: 'Allow HUD++ scripts to run' }));
    expect(reviewApply().disabled).toBe(true);
    await click(dialog.getByRole('checkbox', { name: 'Allow Particle Pruning scripts to run' }));
    expect(dialog.queryByText('Confirm script approval above to apply.')).toBeNull();
    await click(reviewApply());
    expect(api.commitComplockPlan).toHaveBeenCalledWith('reviewed-pack', [safety.report.fingerprint, changed.report.fingerprint]);
    expect(api.cancelComplockPlan).not.toHaveBeenCalled();
    expect(api.recheck).toHaveBeenCalledOnce();
  });

  it.each(['blocked', 'incomplete'] as const)('opens details for a %s script report without an approval shortcut', async verdict => {
    api.importComplockPackZip.mockResolvedValue(batch({ safety: [{ ...safety, report: { ...safety.report, verdict } }] }));
    await mountAt(route);
    await importPack();
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('button', { name: 'File hashes and script details' }).getAttribute('aria-expanded')).toBe('true');
    expect(dialog.getByText(safety.report.fingerprint)).toBeTruthy();
    expect(dialog.queryByRole('checkbox')).toBeNull();
    expect(dialog.queryByText('Confirm script approval above to apply.')).toBeNull();
    expect(reviewApply().disabled).toBe(true);
  });

  it('summarizes clean compatibility and keeps the full engine breakdown behind Changes', async () => {
    api.importComplockPackZip.mockResolvedValue(batch({
      compatibility: [{ componentId: 'particles', kind: 'none', paths: [] }, { componentId: 'hud', kind: 'identical', paths: [] }],
      performance: plan({ counts: { ...plan().counts, sectionOps: 0 }, effectiveSectionOps: [] }),
    }));
    await mountAt(route);
    await importPack();
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('No mod conflicts found.')).toBeTruthy();
    expect(dialog.queryByText('Compatibility')).toBeNull();
    expect(dialog.getByText('1 game setting')).toBeTruthy();
    expect(dialog.queryByText(/0 video settings/)).toBeNull();
    await click(/^Changes/);
    expect(dialog.getByText('1 engine variable · 0 section edits · 0 video settings')).toBeTruthy();
  });

  it('shows only real overlaps in a mixed review without dropping the clean module from the install list', async () => {
    api.importComplockPackZip.mockResolvedValue(batch({
      changes: [{ componentId: 'hud', action: 'install' }, { componentId: 'soundcap', action: 'install' }],
      compatibility: [...hudConflict.compatibility, { componentId: 'soundcap', kind: 'none', paths: [] },
        { componentId: 'particles', kind: 'identical', paths: [] }],
    }));
    await mountAt(route);
    await importPack();
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('HUD++ · QOL Lock')).toBeTruthy();
    expect(dialog.getByText('Sound stack update cap')).toBeTruthy();
    expect(dialog.queryByText(/· Deadlock|No competing files found|No mod conflicts found/)).toBeNull();
    expect(dialog.queryByText(/Particle Pruning/)).toBeNull();
  });

  it.each([
    batch({ blockers: ['COMPLOCK_INCOMPATIBLE:particles'] }),
    batch({ safety: [{ ...safety, report: { ...safety.report, verdict: 'incomplete' } }] }),
    batch({ performance: plan({ blockers: ['clothConflict'] }) }),
  ])('blocks unsafe, incompatible or incomplete batches (%#)', async preview => {
    api.importComplockPackZip.mockResolvedValue(preview);
    await mountAt(route);
    await importPack();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(reviewApply().disabled).toBe(true);
    await click(reviewApply());
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it.each([true, false])('adopts a detected installation only through review (external ledger %s)', async external => {
    api.getComplockSetup.mockResolvedValue(setup({
      externallyManaged: external, installed: [installed({ detected: external ? 'external' : 'published' })],
    }));
    api.adoptComplockInstall.mockResolvedValue(batch({ changes: [{ componentId: 'particles', action: 'adopt' }] }));
    await mountAt(route);
    expect(screen.getByText('Found CompLock files installed outside Grimoire. Manage them here to toggle or update them.')).toBeTruthy();
    expect(row('particles').getByText('Installed outside Grimoire')).toBeTruthy();
    expect(row('particles').queryByText('Already installed')).toBeNull();
    expect(row('particles').queryByRole('switch')).toBeNull();
    expect(element('[data-complock-module="particles"]').className).not.toContain('border-accent');
    expect(row('particles').queryByRole('combobox')).toBeNull();
    await click('Inspect Particle Pruning');
    expect(row('particles').getByRole<HTMLSelectElement>('combobox').disabled).toBe(true);
    const manage = element('[data-complock-manage="particles"]');
    expect(manage.textContent).toBe('Manage');
    await click(manage);
    expect(api.adoptComplockInstall).toHaveBeenCalledOnce();
    expect(within(screen.getByRole('dialog')).getByText('Manage in Grimoire')).toBeTruthy();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await cancelDialog();
    await click('Manage in Grimoire');
    expect(api.adoptComplockInstall).toHaveBeenCalledTimes(2);
    expect(within(screen.getByRole('dialog')).getByText('Manage in Grimoire')).toBeTruthy();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click(reviewApply());
    expect(api.commitComplockPlan).toHaveBeenCalledWith('reviewed-pack', []);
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
      await click(element('[data-performance-apply]'));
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

  it('keeps a mixed draft intact if the installer appears during an engine and module edit', async () => {
    await mountAt(route);
    await select('particles');
    await tab('Setup');
    await click(element('[data-preset="grimoire-clean"] input'));
    api.previewComplockInstall.mockRejectedValueOnce(new Error('COMPLOCK_EXTERNAL'));
    api.adoptComplockInstall.mockRejectedValueOnce(new Error('COMPLOCK_INVALID_EXTERNAL'));
    api.getComplockSetup.mockResolvedValue(setup({
      externallyManaged: true, externalLedger: { state: 'unrecognized', token: 'new-ledger' },
    }));
    await click(element('[data-performance-apply]'));
    expect(button('Reset & manage in Grimoire')).toBeTruthy();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    expect(element('[data-performance-pending]').textContent).toContain('Particle Pruning');
    await tab('Setup');
    await click(element('[data-performance-apply]'));
    expect(api.adoptComplockInstall).toHaveBeenCalledOnce();
    api.getComplockSetup.mockResolvedValue(setup());
    await click('Reset & manage in Grimoire');
    await click(element('[data-performance-apply]'));
    expect(api.previewComplockInstall).toHaveBeenLastCalledWith(expect.objectContaining({
      performance: expect.objectContaining({ presetId: 'grimoire-clean' }),
      selections: [expect.objectContaining({ componentId: 'particles' })],
    }));
    expect(api.commitComplockPlan).toHaveBeenCalledOnce();
    expect(api.commitPerformancePlan).not.toHaveBeenCalled();
  });

  it('keeps edits available with an empty ledger and waits for explicit archiving', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ externalLedger: { state: 'empty', token: 'stale' } }));
    await mountAt(route);
    expect(button('Archive installer file').disabled).toBe(false);
    expect(row('particles').getByRole<HTMLInputElement>('switch').disabled).toBe(false);
    await select('particles');
    await click(element('[data-performance-apply]'));
    expect(api.commitComplockPlan).toHaveBeenCalledOnce();
    expect(api.archiveExternalComplockLedger).not.toHaveBeenCalled();
    expect(api.adoptComplockInstall).not.toHaveBeenCalled();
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

  it('releases late previews after leaving the page, including staged ZIP downloads', async () => {
    const preview = deferred<CompLockPreview>();
    api.importComplockPackZip.mockReturnValue(preview.promise);
    const view = await mountAt(route);
    await importPack();
    view.unmount();
    await act(async () => preview.resolve(batch()));
    expect(api.cancelComplockPlan).toHaveBeenCalledWith('reviewed-pack');
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it('requires consent again after a stale preview is replaced', async () => {
    api.previewComplockInstall.mockResolvedValueOnce(batch({ safety: [safety] }))
      .mockResolvedValueOnce(batch({ id: 'fresh', safety: [safety] }));
    api.commitComplockPlan.mockRejectedValueOnce(new Error('COMPLOCK_STALE'));
    await mountAt(route);
    await select('hud');
    await click('Review details');
    await click(within(screen.getByRole('dialog')).getByRole('checkbox'));
    await click(reviewApply());
    expect(api.previewComplockInstall).toHaveBeenCalledTimes(2);
    expect(reviewApply().disabled).toBe(true);
    expect(api.commitComplockPlan).toHaveBeenCalledOnce();
    await cancelDialog();
    expect(api.cancelComplockPlan).toHaveBeenLastCalledWith('fresh');
  });
});
