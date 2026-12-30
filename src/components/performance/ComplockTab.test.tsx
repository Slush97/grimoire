// @vitest-environment jsdom

import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompLockPreview } from '../../types/complock';
import { useModUpdatesStore } from '../../stores/modUpdatesStore';
import { batch, catalog, hudConflict, installed, plan, safety, setup, update } from './performanceFixtures';
import { button, click, deferred, element, mockPerformance, mountAt, tab } from './performanceTestUtils';
import BeforeAfterCompare from './BeforeAfterCompare';

const route = '/settings/performance?tab=complock';
const row = (id: string) => within(element(`[data-complock-module="${id}"]`));
const select = (id: string) => click(row(id).getByRole('checkbox'));
const importPack = () => click(/^Import pack/);
let api: ReturnType<typeof mockPerformance>;
beforeEach(() => { api = mockPerformance(); });

describe('CompLock catalog', () => {
  it('counts cached updates in Setup without contacting a publisher', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed()], cachedUpdates: [update] }));
    await mountAt();
    expect(element('#performance-section-tab-complock').textContent).toContain('1');
    expect(api.checkComplockUpdates).not.toHaveBeenCalled();
    expect(api.getComplockCatalog).not.toHaveBeenCalled();
  });

  it('loads offline provenance and refreshes on demand without changing installation state', async () => {
    await mountAt();
    await tab('CompLock');
    expect(screen.getByText(/Offline · Cached revision 17/)).toBeTruthy();
    expect(screen.getByText('CompLock by HoppCX, jcStani & contributors')).toBeTruthy();
    expect(row('particles').getByText(/BreadRollius/)).toBeTruthy();
    expect(row('cloth').getByText(/Disables cloth movement/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'deadlockconfig.com' }).getAttribute('href')).toMatch(/^https:\/\/deadlockconfig.com/);
    api.getComplockCatalog.mockResolvedValue({ ...catalog, offline: false, revision: 18 });
    await click('Refresh catalog');
    expect(api.getComplockCatalog).toHaveBeenLastCalledWith(true);
    expect(screen.getByText(/Revision 18 · Checked/)).toBeTruthy();
    expect(api.previewComplockInstall).not.toHaveBeenCalled();
  });

  it('allows inspection and exact per-variant benchmark provenance without staging the module', async () => {
    await mountAt(route);
    await click('Inspect Particle Pruning');
    const inspector = row('particles');
    expect(inspector.getByRole<HTMLInputElement>('checkbox').checked).toBe(false);
    expect(inspector.getByRole('slider')).toBeTruthy();
    await click(/CompLock benchmark · Stock/);
    for (const value of ['+5.25%', 'Not measured', 'Ryzen 5 5600X', 'DX11', '1734', 'Stock with shadows']) {
      expect(inspector.getByText(value)).toBeTruthy();
    }
    expect(inspector.getByRole('link', { name: 'Test methodology' }).getAttribute('href')).toMatch(/benchmarks/);
    expect(screen.queryByText('Pending changes')).toBeNull();
    await select('particles');
    expect(inspector.getByRole('slider')).toBeTruthy();
    fireEvent.change(inspector.getByRole('combobox'), { target: { value: 'reduced' } });
    await click('Review changes');
    expect(api.previewComplockInstall).toHaveBeenCalledWith({
      selections: [{ componentId: 'particles', variantId: 'reduced' }],
    });
    expect(within(screen.getByRole('dialog')).getByText('Reduced tracers')).toBeTruthy();
    await click('Cancel');
    expect(api.cancelComplockPlan).toHaveBeenCalledWith('reviewed-pack');
    expect(inspector.getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
    await select('particles');
    expect(screen.queryByText('Pending changes')).toBeNull();
  });

  it('opens the signed config from Community and preserves the literal stock FOV option', async () => {
    await mountAt();
    await tab('Community');
    await click(element('[data-preset="complock"]'));
    const fov = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Field of view' });
    expect(fov.value).toBe('0');
    expect(button('Inspect CompLock config').getAttribute('aria-expanded')).toBe('true');
    fireEvent.change(fov, { target: { value: '2.35' } });
    expect(fov.value).toBe('2.35');
    fireEvent.change(fov, { target: { value: '0' } });
    await click('Review changes');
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
    expect(row('hpbars').getByRole<HTMLInputElement>('checkbox').disabled).toBe(true);
    expect(screen.getByRole('link', { name: 'HP Bar Builder' }).getAttribute('href')).toContain('/docs/hpbars/');
    expect(screen.getByRole('link', { name: 'Hitsound Builder' }).getAttribute('href')).toContain('/docs/hitsound/');
    expect(screen.getByText('Local builder connection off')).toBeTruthy();
  });

  it('stages disabling a managed component and keeps all update buttons locked while an update is running', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed()] }));
    api.checkComplockUpdates.mockResolvedValue([update]);
    await mountAt(route);
    expect(row('particles').getByText('Already installed')).toBeTruthy();
    expect(row('particles').getByText('Update available')).toBeTruthy();
    await select('particles');
    await click('Review changes');
    expect(api.previewComplockInstall).toHaveBeenCalledWith({ selections: [], disable: ['particles'] });
    await click('Cancel');
    act(() => useModUpdatesStore.setState(s => ({ state: { ...s.state, updatingComplockIds: ['particles'] } })));
    expect(row('particles').getByRole<HTMLButtonElement>('button', { name: 'Review update' }).disabled).toBe(true);
    expect(button('Review changes').disabled).toBe(true);
  });

  it('keeps an installed pinned variant selected while marking it as pinned', async () => {
    api.getComplockSetup.mockResolvedValue(setup({ installed: [installed({ pinnedRevision: 16 })], cachedUpdates: [update] }));
    await mountAt(route);
    const variant = row('particles').getByRole<HTMLSelectElement>('combobox');
    expect(variant.value).toBe('reduced');
    expect(variant.disabled).toBe(true);
    expect(row('particles').getByText('Pinned')).toBeTruthy();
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
  it.each([
    ['Keep existing HUD', 'keep-existing'],
    ['Switch to HUD++', 'switch-to-complock'],
  ])('re-previews the same imported pack for %s and releases the new token on cancel', async (label, choice) => {
    api.importComplockPackZip.mockResolvedValue(hudConflict);
    api.chooseComplockHud.mockResolvedValue(batch({ id: 'hud-choice' }));
    await mountAt(route);
    await importPack();
    expect(screen.getByRole('dialog', { name: 'Choose your HUD' })).toBeTruthy();
    expect(screen.getByText(/HUD\+\+ and QOL Lock/)).toBeTruthy();
    await click('View affected files');
    expect(screen.getByText('panorama/layout/hud.xml_c')).toBeTruthy();
    await click(label);
    expect(api.chooseComplockHud).toHaveBeenCalledWith('ownership', choice);
    expect(api.importComplockPackZip).toHaveBeenCalledOnce();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click('Cancel');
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
    const changed = { ...safety, componentId: 'particles', unchangedProfile: false,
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
    expect(dialog.getByText(safety.publishedArtifactSha256)).toBeTruthy();
    expect(dialog.getByText(safety.installedByteSha256)).toBeTruthy();
    expect(dialog.getByText('Panorama script findings (AST)')).toBeTruthy();
    expect(dialog.getByText('panorama/scripts/hud.js_c')).toBeTruthy();
    expect(dialog.getByText('added.js_c')).toBeTruthy();
    expect(dialog.getByText('removed.js_c')).toBeTruthy();
    expect(dialog.getAllByRole('checkbox')).toHaveLength(2);
    expect(button('Apply reviewed changes').disabled).toBe(true);
    await click(dialog.getByRole('checkbox', { name: /risk profile is unchanged/ }));
    expect(button('Apply reviewed changes').disabled).toBe(true);
    await click(dialog.getByRole('checkbox', { name: /accept its script risks/ }));
    await click('Apply reviewed changes');
    expect(api.commitComplockPlan).toHaveBeenCalledWith('reviewed-pack', [safety.report.fingerprint, changed.report.fingerprint]);
    expect(api.cancelComplockPlan).not.toHaveBeenCalled();
    expect(api.recheck).toHaveBeenCalledOnce();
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
    expect(button('Apply reviewed changes').disabled).toBe(true);
    await click('Apply reviewed changes');
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
  });

  it.each([true, false])('adopts a detected installation only through review (external ledger %s)', async external => {
    api.getComplockSetup.mockResolvedValue(setup({
      externallyManaged: external, installed: [installed({ detected: external ? 'external' : 'published' })],
    }));
    api.adoptComplockInstall.mockResolvedValue(batch({ changes: [{ componentId: 'particles', action: 'adopt' }] }));
    await mountAt(route);
    expect(screen.getByText('External CompLock installation detected.')).toBeTruthy();
    expect(row('particles').getByRole<HTMLInputElement>('checkbox').disabled).toBe(true);
    await click('Review & adopt into Grimoire');
    expect(api.adoptComplockInstall).toHaveBeenCalledOnce();
    expect(screen.getByText('Adopt')).toBeTruthy();
    expect(api.commitComplockPlan).not.toHaveBeenCalled();
    await click('Apply reviewed changes');
    expect(api.commitComplockPlan).toHaveBeenCalledWith('reviewed-pack', []);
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
    await click('Review changes');
    await click(within(screen.getByRole('dialog')).getByRole('checkbox'));
    await click('Apply reviewed changes');
    expect(api.previewComplockInstall).toHaveBeenCalledTimes(2);
    expect(button('Apply reviewed changes').disabled).toBe(true);
    expect(api.commitComplockPlan).toHaveBeenCalledOnce();
    await click('Cancel');
    expect(api.cancelComplockPlan).toHaveBeenLastCalledWith('fresh');
  });
});
