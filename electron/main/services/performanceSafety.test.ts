import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import {
    applyPerformanceConfig, commitPerformancePlan, getPerformanceConfigStatus, getPerformanceHistory,
    getPerformanceUpstreamDiff, markPerformanceSetupWorking, previewExactPerformancePlan, previewPerformancePlan,
    reapplyWipedPerformanceConfig, removePerformanceConfig, repairPerformanceWithShield,
    restoreLastWorkingPerformanceSetup, restorePerformanceHistoryEntry, resumePerformanceConfig, setExtraPresetResolver,
    setPerformanceConvarOverride, suspendPerformanceConfig, undoLastPerformanceChange,
} from './performanceConfig';
import { CLASSIFICATION, getPreset } from './performanceConfigData';
import { getGameinfoPath } from './deadlock';
import { PerformanceHistory, readPerformanceFile } from './performanceHistory';
import { resolveCachedPreset, writeLatestCache, type LatestRelease } from './performanceLatestCore';
import { generatePresetBody, normalizeConvarValue, parseConfig, parseVideoConfig } from './performancePresetGen';
import { getVideoPath } from './performanceVideo';
import { reviewedOperations } from './performancePolicy';
import type { PerformancePlanSource } from './performancePlan';

vi.mock('./steamRoots', () => ({ getSteamRoots: () => [] }));

const fixture = (file: string) => readFileSync(join(__dirname, '__fixtures__', file), 'utf8').replace(/\r\n/g, '\n');
const stock = fixture('stock-gameinfo.gi');
const risky = parseConfig(fixture('sqooky-23582523.gi'));
const nine = generatePresetBody(parseConfig(stock), risky, CLASSIFICATION, reviewedOperations);
const presetId = 'sqooky-default';
const sha = '235825230e0d1a2402fc4ce26ca2de7af5a38c0e';
const display = {
    defaultres: '2560', defaultresheight: '1440', monitor_index: '2', refreshrate_numerator: '165000',
    refreshrate_denominator: '1000', fullscreen: '1', nowindowborder: '0', mat_vsync: '1', fps_max: '165',
    r_low_latency: '1',
};
const userVideo = [
    '"video.cfg"', '{', '    "VendorID" "4098"', '    "DeviceID" "29631"',
    ...Object.entries(display).map(([key, value]) => '    "setting.' + key + '" "' + value + '"'),
    '    "setting.shaderquality" "3"', '}', '',
].join('\n');

function release(commit = sha, changes: Partial<LatestRelease> = {}): LatestRelease {
    return {
        presetId, commit, version: commit.slice(0, 8), ref: commit.slice(0, 8), refKind: 'prose',
        date: '2026-12-14', fetchedAt: '2026-12-14T00:00:00Z', baselineCommit: 'b'.repeat(40), sha256: 'c'.repeat(64),
        sectionOps: nine.sectionOps, convars: [...nine.convars, ['r_ssao', '0']],
        optIn: [{ key: 'citadel_camera_fov', value: '100', group: 'camera' }],
        video: [['shaderquality', '0']], withheld: [], ...changes,
    };
}

let root: string;
let game: string;
let video: string;
let state: string;
const cache = (candidate: LatestRelease) =>
    writeLatestCache(root, { byPreset: { [presetId]: candidate }, checkedAt: {} });
const text = () => readFileSync(game, 'utf8');
const body = () => parseConfig(text()).entries;
const settings = () => Object.fromEntries(parseVideoConfig(readFileSync(video, 'utf8')));
const sidecar = () => JSON.parse(readFileSync(state, 'utf8'));
const bytes = () => [game, video, state].map(readPerformanceFile);
const active = (key: string) => body().get('ConVars/' + key)?.value;
const checkProtection = () => {
    const live = body();
    expect(risky.entries.size).toBe(9);
    for (const [id, op] of risky.entries) {
        expect(normalizeConvarValue(live.get(id)?.value ?? ''), id).not.toBe(normalizeConvarValue(op.value));
    }
    expect(live.get('RenderSystem/MinStreamingPoolSizeMB')?.value).toBe('1024');
    expect(live.has('RenderSystem/ExecuteQueuedCommandBuffers')).toBe(false);
};

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'grimoire-perf-safety-'));
    game = getGameinfoPath(root);
    video = getVideoPath(root);
    state = join(dirname(game), 'grimoire-performance.json');
    mkdirSync(dirname(video), { recursive: true });
    writeFileSync(game, stock);
    writeFileSync(video, userVideo);
    setExtraPresetResolver((id, version) => resolveCachedPreset(root, id, version));
    cache(release());
});
afterEach(() => {
    setExtraPresetResolver(null);
    rmSync(root, { recursive: true, force: true });
});

describe('Sqooky December 14 change 23582523', () => {
    it('keeps all nine values out of a protected cached apply, reapply, stale pin and wipe recovery', () => {
        expect(nine.sectionOps).toHaveLength(2);
        expect(nine.convars).toHaveLength(7);
        expect(nine.problems).toEqual([]);
        const preview = previewPerformancePlan(root, { presetId, version: 'latest', optIns: [] });
        expect(preview.heldBack.map((item) => item.id).sort()).toEqual([...risky.entries.keys()].sort());
        expect(preview.effectiveConvars).toEqual([['r_ssao', '0']]);
        expect(preview.effectiveSectionOps).toEqual([]);
        expect(preview.effectiveVideo).toEqual([['shaderquality', '0']]);
        expect(bytes()).toEqual([stock, userVideo, null]);
        expect(commitPerformancePlan(root, preview.planId).state).toBe('applied');
        checkProtection();
        expect(settings()).toMatchObject({ ...display, shaderquality: '0' });
        const snapshot = new PerformanceHistory(root).approved(sidecar().approvedDigest);
        expect(snapshot.plan).toEqual({
            sourceDigest: preview.sourceDigest, effectiveConvars: preview.effectiveConvars,
            effectiveSectionOps: preview.effectiveSectionOps, effectiveVideo: preview.effectiveVideo,
        });
        const first = bytes();
        expect(applyPerformanceConfig(root, { presetId, version: 'latest' }).state).toBe('applied');
        expect(bytes()).toEqual(first);
        expect(sidecar().policyWithheld).toHaveLength(9);
        expect(sidecar().overridesByPreset).toBeUndefined();
        expect(getPerformanceConfigStatus(root)).toMatchObject({ needsSafetyReview: false, heldBackActiveCount: 0 });

        const stale = {
            ...sidecar(),
            overridesByPreset: { [presetId]: Object.fromEntries([...risky.entries].map(([id, op]) => [id, { value: op.value }])) },
            pinnedConvars: { tv_enable_delta_frames: { value: '0.000000', enabled: true } },
        };
        writeFileSync(state, JSON.stringify(stale));
        expect(applyPerformanceConfig(root, { optIns: ['citadel_camera_fov'] }).state).toBe('applied');
        expect(active('citadel_camera_fov')).toBe('100');
        checkProtection();
        cache(release('f'.repeat(40), { convars: [['different_upstream', '1']] }));
        writeFileSync(game, stock);
        expect(getPerformanceConfigStatus(root).state).toBe('wiped');
        expect(reapplyWipedPerformanceConfig(root)).toMatchObject({ state: 'applied', appliedVersion: '23582523' });
        expect(active('different_upstream')).toBeUndefined();
        expect(active('citadel_camera_fov')).toBe('100');
        checkProtection();
    });

    it('repairs an older installation and refuses an undo that would restore hard-blocked values', () => {
        const asAdded = nine.convars.map(([key, value]) => '        ' + key + ' "' + value + '" // grimoire-perf added');
        const begin = '        // ==== Grimoire Performance Config BEGIN (preset=sqooky-default v23582523 @235825230e0d) ====';
        const content = stock.replace(/(ConVars\s*\{)/, '$1\n' + [
            begin, ...asAdded, '        // ==== Grimoire Performance Config END ====',
        ].join('\n')).replace(/MinStreamingPoolSizeMB\s+"1024"/, [
            'MinStreamingPoolSizeMB "500" // grimoire-perf was "1024"',
            '        ExecuteQueuedCommandBuffers "0" // grimoire-perf added',
        ].join('\n'));
        writeFileSync(game, content);
        writeFileSync(state, JSON.stringify({ presetId, version: '23582523' }));
        expect(getPerformanceConfigStatus(root)).toMatchObject({ needsSafetyReview: true, heldBackActiveCount: 9 });
        expect(repairPerformanceWithShield(root).state).toBe('applied');
        checkProtection();
        expect(getPerformanceConfigStatus(root)).toMatchObject({ needsSafetyReview: false, heldBackActiveCount: 0 });
        expect(undoLastPerformanceChange(root).state).toBe('error');
        checkProtection();
    });

    it('allows reviewed engine and texture choices only where permitted and can restore Shield protection', () => {
        expect(applyPerformanceConfig(root, {
            presetId, version: 'latest', safetyShield: false, layers: { 'textures-memory': true },
        }).state).toBe('applied');
        expect(active('thread_pool_option')).toBe('4');
        expect(active('r_texture_pool_size')).toBe('256');
        expect(body().get('RenderSystem/MinStreamingPoolSizeMB')?.value).toBe('500');
        expect(body().has('RenderSystem/ExecuteQueuedCommandBuffers')).toBe(false);
        expect(active('tv_enable_delta_frames')).toBeUndefined();
        expect(getPerformanceConfigStatus(root).needsSafetyReview).toBe(true);
        expect(repairPerformanceWithShield(root).state).toBe('applied');
        checkProtection();
        expect(sidecar().overridesByPreset).toBeUndefined();
    });

    it.each(['repair', 'temporary launch'])('recovers a pre-history source after eviction via %s', (mode) => {
        const content = stock.replace(/(ConVars\s*\{)/, '$1\n' + [
            '        // ==== Grimoire Performance Config BEGIN (preset=sqooky-default vdeadbeef @deadbeef0123) ====',
            '        safe_legacy_option "3" // grimoire-perf added',
            '        tv_enable_delta_frames "false" // grimoire-perf added',
            '        // ==== Grimoire Performance Config END ====',
            '        manual_option "7"',
        ].join('\n'));
        writeFileSync(game, content);
        writeFileSync(video, userVideo.replace('shaderquality" "3"', 'shaderquality" "0"\n    "setting.sv_cheats" "1"'));
        writeFileSync(state, JSON.stringify({
            presetId, version: 'deadbeef', video: {
                path: video, written: { shaderquality: '0', sv_cheats: '1' }, original: { shaderquality: '3', sv_cheats: null },
            },
        }));
        expect(getPerformanceConfigStatus(root)).toMatchObject({ heldBackActiveCount: 2, needsSafetyReview: true });
        if (mode === 'repair') expect(repairPerformanceWithShield(root).state).toBe('applied');
        else {
            expect(suspendPerformanceConfig(root)).toBe(true);
            resumePerformanceConfig(root);
        }
        expect(active('safe_legacy_option')).toBe('3');
        expect(active('manual_option')).toBe('7');
        expect(active('tv_enable_delta_frames')).toBeUndefined();
        expect(settings().sv_cheats).toBeUndefined();
        expect(settings().shaderquality).toBe('0');
        expect(getPerformanceConfigStatus(root)).toMatchObject({
            appliedVersion: 'deadbeef', needsSafetyReview: false, approvedDigest: expect.any(String),
        });
        expect(removePerformanceConfig(root).state).toBe('not-applied');
        expect(settings()).toMatchObject({ ...display, shaderquality: '3' });
        expect(active('safe_legacy_option')).toBeUndefined();
        expect(active('manual_option')).toBe('7');
    });

    it('refuses to undo a repair when only the old managed video file contains a hard block', () => {
        expect(applyPerformanceConfig(root, { presetId, version: 'latest' }).state).toBe('applied');
        const before = sidecar();
        before.video.written.sv_cheats = '1';
        before.video.original.sv_cheats = null;
        writeFileSync(state, JSON.stringify(before));
        writeFileSync(video, readFileSync(video, 'utf8').replace('}', '    "setting.sv_cheats" "1"\n}'));
        expect(repairPerformanceWithShield(root).state).toBe('applied');
        expect(settings().sv_cheats).toBeUndefined();
        expect(undoLastPerformanceChange(root)).toMatchObject({ state: 'error', errorKey: 'recovery' });
        expect(settings().sv_cheats).toBeUndefined();
    });
});

describe('reviewing and committing a revision', () => {
    it('derives exact mode from the reviewed source while retaining hard blocks and separate display consent', () => {
        const normal = getPerformanceUpstreamDiff(root, presetId).preview!;
        const before = bytes();
        const exact = previewExactPerformancePlan(root, normal.planId);
        expect(exact.revision).toBe(normal.revision);
        expect(exact.planId).not.toBe(normal.planId);
        expect(exact.allowDisplayOverrides).toBe(false);
        expect(exact.effectiveConvars.map(([key]) => key)).toContain('thread_pool_option');
        expect(exact.heldBack.filter(e => e.tier === 'blocked')).toEqual(normal.heldBack.filter(e => e.tier === 'blocked'));
        expect(bytes()).toEqual(before);
        expect(commitPerformancePlan(root, exact.planId).state).toBe('applied');
        expect(getPerformanceConfigStatus(root).policy).toMatchObject({ safetyShield: false, allowDisplayOverrides: false });
        expect(body().has('RenderSystem/ExecuteQueuedCommandBuffers')).toBe(false);
        expect(undoLastPerformanceChange(root).state).toBe('not-applied');
        expect(bytes()).toEqual(before);
    });

    it('refuses an exact update if the publisher changes the reviewed source under the same version', () => {
        const normal = getPerformanceUpstreamDiff(root, presetId).preview!;
        const before = bytes();
        cache(release(sha, { convars: [['r_ssao', '1']] }));
        expect(() => previewExactPerformancePlan(root, normal.planId)).toThrow('PERFORMANCE_PLAN_STALE');
        expect(bytes()).toEqual(before);
    });

    it('reviews upstream with protection even when the old preset allowed display, engine and memory cuts', () => {
        expect(applyPerformanceConfig(root, {
            presetId, version: '3.3', safetyShield: false, allowDisplayOverrides: true,
            layers: { 'textures-memory': true }, allowedKeys: ['ConVars/thread_pool_option'],
        }).state).toBe('applied');
        const before = bytes();
        const diff = getPerformanceUpstreamDiff(root, presetId);
        expect(diff.preview?.allowDisplayOverrides).toBe(false);
        expect(diff.preview?.heldBack.map(entry => entry.id)).toContain('ConVars/thread_pool_option');
        expect(bytes()).toEqual(before);
        expect(commitPerformancePlan(root, diff.preview!.planId).state).toBe('applied');
        expect(getPerformanceConfigStatus(root).policy).toEqual({
            safetyShield: true, allowDisplayOverrides: false, layers: {}, allowedKeys: [],
        });
        checkProtection();
    });

    it('carries local layer edits into an upstream review and rejects a draft for another preset', () => {
        const before = bytes();
        expect(() => getPerformanceUpstreamDiff(root, presetId, false, { presetId: 'grimoire-clean' })).toThrow();
        const diff = getPerformanceUpstreamDiff(root, presetId, false, {
            presetId, version: '3.3', replaceLayers: true, layers: { audio: false, 'textures-memory': true },
            pinnedUpdates: { r_shadows: { value: '0', enabled: true } }, safetyShield: false, allowDisplayOverrides: true,
            resetOverrides: true, restoreVideo: true,
        });
        expect(diff.preview?.version).toBe('23582523');
        expect(diff.preview?.allowDisplayOverrides).toBe(false);
        expect(diff.preview?.warnings).toEqual(expect.arrayContaining(['resetOverrides', 'restoreVideo']));
        expect(bytes()).toEqual(before);
        expect(commitPerformancePlan(root, diff.preview!.planId).state).toBe('applied');
        expect(getPerformanceConfigStatus(root).policy).toMatchObject({ layers: { audio: false }, safetyShield: true });
        expect(getPerformanceConfigStatus(root).pinnedConvars?.r_shadows).toEqual({ value: '0', enabled: true });
    });

    it('keeps an older pre-history commit with a reused version label until the user approves its replacement', () => {
        const bundled = getPreset(presetId);
        const marker = 'preset=' + presetId + ' v' + bundled.version + ' @abcdef123456';
        writeFileSync(game, stock.replace(/(ConVars\s*\{)/, '$1\n' + [
            '        // ==== Grimoire Performance Config BEGIN (' + marker + ') ====',
            '        legacy_only "3" // grimoire-perf added',
            '        // ==== Grimoire Performance Config END ====',
        ].join('\n')));
        writeFileSync(state, JSON.stringify({ presetId, version: bundled.version }));
        const original = bytes();
        const diff = getPerformanceUpstreamDiff(root, presetId, true);
        expect(diff.hasUpdate).toBe(true);
        expect(diff.currentVersion).toBe(diff.latestVersion);
        expect(diff.removedCount).toBe(1);
        expect(diff.preview?.revision).toBe(bundled.upstream.commit);
        expect(bytes()).toEqual(original);
        expect(getPerformanceHistory(root)).toEqual([]);

        expect(setPerformanceConvarOverride(root, 'r_aspectratio', '1.7').state).toBe('applied');
        expect(applyPerformanceConfig(root, { optIns: [], layers: { audio: false } }).state).toBe('applied');
        expect(text()).toContain(marker);
        expect(active('legacy_only')).toBe('3');
        expect(active('r_ssao')).toBeUndefined();
        const reviewed = getPerformanceUpstreamDiff(root, presetId, true).preview!;
        expect(commitPerformancePlan(root, reviewed.planId).state).toBe('applied');
        expect(active('legacy_only')).toBeUndefined();
        expect(active('r_aspectratio')).toBe('1.7');
        expect(text()).toContain('@' + bundled.upstream.commit.slice(0, 12));
    });

    it('keeps a mixed-case stock key in place without harvesting a false omission', () => {
        const manual = stock.replace(/(ConVars\s*\{)/, '$1\n        R_SSAO "1" // local');
        writeFileSync(game, manual);
        expect(applyPerformanceConfig(root).state).toBe('applied');
        expect(text().match(/^\s*"?r_ssao"?\s+/gim)).toHaveLength(1);
        expect(text()).toContain('R_SSAO "0" // local');
        const first = bytes();
        expect(applyPerformanceConfig(root).state).toBe('applied');
        expect(sidecar().overridesByPreset).toBeUndefined();
        expect(bytes()).toEqual(first);
        expect(getPerformanceConfigStatus(root).managedConvarValues?.r_ssao).toBe('0');
        expect(removePerformanceConfig(root).state).toBe('not-applied');
        expect(text()).toBe(manual);
    });

    it('distinguishes equal effective plans with different dormant manual edits', () => {
        expect(applyPerformanceConfig(root, { presetId, version: 'latest', optIns: [] }).state).toBe('applied');
        writeFileSync(state, JSON.stringify({
            ...sidecar(), overridesByPreset: { [presetId]: { 'ConVars/citadel_camera_fov': { value: '115' } } },
        }));
        const keep = previewPerformancePlan(root);
        const reset = previewPerformancePlan(root, { resetOverrides: true });
        expect(keep.effectiveConvars).toEqual(reset.effectiveConvars);
        expect(keep.warnings).not.toContain('resetOverrides');
        expect(reset.warnings).toContain('resetOverrides');
        expect(keep.planId).not.toBe(reset.planId);
        expect(commitPerformancePlan(root, keep.planId).state).toBe('applied');
        expect(sidecar().overridesByPreset[presetId]['ConVars/citadel_camera_fov']).toEqual({ value: '115' });
    });
    it('reviews an offline bundled upgrade without accepting a different checked candidate', () => {
        expect(applyPerformanceConfig(root, { presetId, version: '3.3' }).appliedVersion).toBe('3.3');
        const installed = bytes();
        expect(applyPerformanceConfig(root, { presetId, version: '23582523' }).state).toBe('error');
        const bundled = getPerformanceUpstreamDiff(root, presetId, true);
        expect(bundled).toMatchObject({ hasUpdate: true, currentVersion: '3.3', latestVersion: '3.4' });
        expect(bundled.preview?.revision).toBe(getPreset(presetId).upstream.commit);
        expect(bytes()).toEqual(installed);
        expect(commitPerformancePlan(root, bundled.preview!.planId).appliedVersion).toBe('3.4');
        expect(getPerformanceUpstreamDiff(root, presetId).latestVersion).toBe('23582523');
    });

    it('matches a full section path and never writes a namesake under FileSystem', () => {
        const content = stock.replace(/(FileSystem\s*\{)/, '$1\n        NestedOnly\n        {\n            Value "safe"\n        }');
        writeFileSync(game, content);
        const plan = previewPerformancePlan(root, {
            additionalSources: [{ kind: 'custom', id: 'overlay', revision: 'abc123', version: '1',
                sectionOps: [{ path: ['NestedOnly'], key: 'Value', value: 'wrong' }] }],
        });
        expect(plan.skipped).toContainEqual({ id: 'NestedOnly/Value', reason: 'missingSection' });
        expect(commitPerformancePlan(root, plan.planId).state).toBe('applied');
        expect(text()).toContain('Value "safe"');
        expect(text()).not.toContain('Value "wrong"');
    });

    it.each(['gameinfo', 'video', 'state', 'source', 'same tag, changed bytes'])(
        'refuses a stale preview after changes to %s', (change) => {
            const plan = previewPerformancePlan(root, { presetId, version: 'latest' });
            if (change === 'gameinfo') writeFileSync(game, stock + '\n');
            if (change === 'video') writeFileSync(video, userVideo.replace('2560', '1920'));
            if (change === 'state') writeFileSync(state, JSON.stringify({ presetId, version: '23582523' }));
            if (change === 'source') cache(release('e'.repeat(40)));
            if (change === 'same tag, changed bytes') cache(release(sha, { convars: [['another_value', '1']] }));
            const before = bytes();
            expect(commitPerformancePlan(root, plan.planId)).toMatchObject({ state: 'error', errorKey: 'stale' });
            expect(bytes()).toEqual(before);
            expect(getPerformanceHistory(root)).toEqual([]);
        });

    it('binds an Undo action to the write that created it', () => {
        const first = commitPerformancePlan(root, previewPerformancePlan(root).planId);
        expect(first.changeId).toBe(getPerformanceHistory(root)[0].id);
        const before = bytes();
        const second = commitPerformancePlan(root, previewPerformancePlan(root, {
            presetId: 'grimoire-clean', layers: { 'shadows-fog': false },
        }).planId);
        expect(second.changeId).toBeTruthy();
        expect(second.changeId).not.toBe(first.changeId);
        const after = bytes();
        expect(undoLastPerformanceChange(root, first.changeId)).toMatchObject({ state: 'error', errorKey: 'stale' });
        expect(bytes()).toEqual(after);
        expect(undoLastPerformanceChange(root, second.changeId).state).toBe('applied');
        expect(bytes()).toEqual(before);
    });

    it('previews exactly the operations committed and consumes a plan once', () => {
        const preview = previewPerformancePlan(root);
        expect(preview.presetId).toBe('grimoire-clean');
        expect(preview.effectiveSectionOps).toHaveLength(3);
        expect(commitPerformancePlan(root, preview.planId).state).toBe('applied');
        const live = body();
        for (const op of preview.effectiveSectionOps) {
            expect(live.get([...op.path, op.key].join('/'))).toMatchObject({ managed: true, value: op.value });
        }
        for (const [key, value] of preview.effectiveConvars) {
            expect(live.get('ConVars/' + key)).toMatchObject({ managed: true, value });
        }
        expect([...live.values()].filter((e) => e.managed)).toHaveLength(preview.counts.sectionOps + preview.counts.convars);
        expect(commitPerformancePlan(root, preview.planId)).toMatchObject({ state: 'error', errorKey: 'stale' });
        expect(getPerformanceHistory(root)).toHaveLength(1);
        expect(removePerformanceConfig(root).state).toBe('not-applied');
        expect(bytes()).toEqual([stock, userVideo, null]);
    });

    it('keeps an approved tracked body through cache replacement, opt-ins, layer edits, a pin and an explicit update', () => {
        const before = release('a'.repeat(40), {
            sectionOps: [], convars: [['r_ssao', 'false'], ['old_perf', '3'], ['new_perf', '4']],
        });
        cache(before);
        const initial = previewPerformancePlan(root, { presetId, version: 'latest' });
        expect(commitPerformancePlan(root, initial.planId).state).toBe('applied');
        const installed = bytes();
        cache(release(sha, { convars: [...nine.convars, ['r_ssao', '0'], ['new_perf', '8']] }));
        const diff = getPerformanceUpstreamDiff(root, presetId);
        expect(diff).toMatchObject({
            hasUpdate: true, currentVersion: 'aaaaaaaa', latestVersion: '23582523',
            addedCount: 9, removedCount: 1, changedCount: 1,
        });
        expect(diff.riskHighlights).toHaveLength(9);
        expect(bytes()).toEqual(installed);
        expect(applyPerformanceConfig(root, { presetId, version: 'latest', optIns: ['citadel_camera_fov'] }))
            .toMatchObject({ state: 'applied', appliedVersion: 'aaaaaaaa' });
        expect(active('old_perf')).toBe('3');
        expect(active('citadel_camera_fov')).toBe('100');
        const layers = previewPerformancePlan(root, { layers: { 'shadows-fog': false } });
        expect(layers.version).toBe('aaaaaaaa');
        expect(commitPerformancePlan(root, layers.planId).state).toBe('applied');
        expect(active('r_ssao')).toBeUndefined();
        expect(setPerformanceConvarOverride(root, 'r_aspectratio', '1.7778')).toMatchObject({
            state: 'applied', appliedVersion: 'aaaaaaaa',
        });
        expect(sidecar().overridesByPreset).toBeUndefined();
        expect(active('r_aspectratio')).toBe('1.7778');
        expect(commitPerformancePlan(root, diff.preview!.planId).state).toBe('error');
        const rereview = getPerformanceUpstreamDiff(root, presetId);
        expect(commitPerformancePlan(root, rereview.preview!.planId).appliedVersion).toBe('23582523');
        expect(getPerformanceUpstreamDiff(root, presetId)).toMatchObject({ hasUpdate: false, preview: null });
        expect(active('old_perf')).toBeUndefined();
        expect(active('new_perf')).toBe('8');
        checkProtection();
        expect(active('r_aspectratio')).toBe('1.7778');
        expect(applyPerformanceConfig(root, { presetId: 'grimoire-clean' }).state).toBe('applied');
        expect(active('r_aspectratio')).toBe('1.7778');
        expect(removePerformanceConfig(root).state).toBe('not-applied');
        expect(text()).toEqual(stock);
        expect(getPerformanceConfigStatus(root).pinnedConvars?.r_aspectratio).toEqual({ value: '1.7778', enabled: true });
        expect(applyPerformanceConfig(root, { presetId: 'optilock-fps' }).state).toBe('applied');
        expect(active('r_aspectratio')).toBe('1.7778');
    });

    it('keeps every OptiLock display setting protected by default and reverses explicit consent', () => {
        const id = 'optilock-fps';
        expect(getPreset(id).upstream.verbatimVideo).toBe(true);
        const guarded = previewPerformancePlan(root, { presetId: id, safetyShield: false });
        expect(guarded.heldBack.some((e) => e.tier === 'display')).toBe(true);
        expect(guarded.effectiveVideo.some(([key]) => Object.hasOwn(display, key))).toBe(false);
        expect(commitPerformancePlan(root, guarded.planId).state).toBe('applied');
        expect(settings()).toMatchObject(display);
        const explicit = previewPerformancePlan(root, { presetId: id, allowDisplayOverrides: true });
        expect(explicit.effectiveVideo.some(([key]) => Object.hasOwn(display, key))).toBe(true);
        expect(commitPerformancePlan(root, explicit.planId).state).toBe('applied');
        expect(settings()).not.toMatchObject(display);
        expect(repairPerformanceWithShield(root).state).toBe('applied');
        expect(settings()).toMatchObject(display);
        expect(removePerformanceConfig(root).state).toBe('not-applied');
        expect(readPerformanceFile(video)).toBe(userVideo);
    });

    it('composes optional sources without letting removed components become user overrides', () => {
        const overlay: PerformancePlanSource = {
            kind: 'complock', id: 'component', revision: '12345678', version: '1',
            convars: [['r_ssao', '1'], ['component_only', '2']],
            sectionOps: [
                { path: ['SceneSystem'], key: 'ComponentOnly', value: '1' },
                { path: ['FileSystem', 'SearchPaths'], key: 'Game', value: 'forbidden' },
                { path: ['SearchPaths'], key: 'Game', value: 'forbidden' },
            ],
        };
        const preview = previewPerformancePlan(root, { additionalSources: [overlay] });
        expect(preview.heldBack).toHaveLength(2);
        expect(commitPerformancePlan(root, preview.planId).state).toBe('applied');
        expect(text()).not.toContain('forbidden');
        expect(active('component_only')).toBe('2');
        expect(active('r_ssao')).toBe('1');
        expect(applyPerformanceConfig(root, { additionalSources: [] }).state).toBe('applied');
        expect(active('component_only')).toBeUndefined();
        expect(active('r_ssao')).toBe('0');
        expect(text()).not.toContain('ComponentOnly');
        expect(sidecar().overridesByPreset).toBeUndefined();
    });
});

describe('returning to an approved setup', () => {
    it('restores a retained approval by ID, independent of the current release and the working marker', () => {
        expect(applyPerformanceConfig(root, { presetId, version: 'latest' }).state).toBe('applied');
        const [target] = getPerformanceHistory(root);
        expect(target).toMatchObject({ revision: sha, canUndo: true, working: false });
        expect(applyPerformanceConfig(root, { presetId: 'grimoire-clean' }).state).toBe('applied');
        markPerformanceSetupWorking(root, sidecar().approvedDigest);
        const before = bytes();
        expect(restorePerformanceHistoryEntry(root, 'f'.repeat(64)).state).toBe('error');
        expect(bytes()).toEqual(before);
        cache(release('e'.repeat(40), { convars: [['something_else', '4']] }));
        expect(restorePerformanceHistoryEntry(root, target.id)).toMatchObject({ state: 'applied', appliedVersion: '23582523' });
        expect(active('something_else')).toBeUndefined();
        expect(getPerformanceHistory(root)[0]).toMatchObject({ action: 'restore', revision: sha });
        checkProtection();
    });

    it('undoes in reverse order and restores a launch-confirmed release independently of the fetch cache', () => {
        expect(applyPerformanceConfig(root, { presetId, version: 'latest' }).state).toBe('applied');
        const first = bytes();
        const digest = sidecar().approvedDigest;
        markPerformanceSetupWorking(root, digest);
        cache(release('e'.repeat(40), { convars: [['something_else', '4']] }));
        expect(applyPerformanceConfig(root, { presetId: 'grimoire-clean' }).state).toBe('applied');
        const second = bytes();
        expect(removePerformanceConfig(root).state).toBe('not-applied');
        expect(undoLastPerformanceChange(root).state).toBe('applied');
        expect(bytes()).toEqual(second);
        expect(undoLastPerformanceChange(root).state).toBe('applied');
        expect(bytes()).toEqual(first);
        expect(undoLastPerformanceChange(root).state).toBe('not-applied');
        expect(bytes()).toEqual([stock, userVideo, null]);
        writeFileSync(game, stock.replace('Game "citadel"', 'Game "my-local-mod"\n            Game "citadel"'));
        expect(restoreLastWorkingPerformanceSetup(root)).toMatchObject({ state: 'applied', appliedVersion: '23582523' });
        expect(sidecar().approvedDigest).toBe(digest);
        expect(text()).toContain('Game "my-local-mod"');
        expect(active('something_else')).toBeUndefined();
        expect(settings().shaderquality).toBe('0');
        checkProtection();
    });

    it('refuses destructive undo if the user or the game has edited the destination', () => {
        expect(applyPerformanceConfig(root).state).toBe('applied');
        writeFileSync(game, text() + '// external edit\n');
        const live = bytes();
        expect(undoLastPerformanceChange(root)).toMatchObject({ state: 'error', errorKey: 'stale' });
        expect(bytes()).toEqual(live);
    });

    it('suspends just managed files, blocks edits, then restores without advancing history', () => {
        expect(suspendPerformanceConfig(root)).toBe(false);
        expect(applyPerformanceConfig(root, { presetId, version: 'latest' }).state).toBe('applied');
        const installed = bytes();
        const history = getPerformanceHistory(root);
        expect(suspendPerformanceConfig(root)).toBe(true);
        expect(bytes()).toEqual([stock, userVideo, null]);
        expect(applyPerformanceConfig(root)).toMatchObject({ state: 'error', errorKey: 'suspended' });
        expect(() => suspendPerformanceConfig(root)).toThrow('PERFORMANCE_SUSPENDED');
        resumePerformanceConfig(root);
        resumePerformanceConfig(root);
        expect(bytes()).toEqual(installed);
        expect(getPerformanceHistory(root)).toEqual(history);
    });

    it('rebases a temporary launch on game-edited files and stores its revised approval', () => {
        expect(applyPerformanceConfig(root, { presetId, version: 'latest' }).state).toBe('applied');
        expect(suspendPerformanceConfig(root)).toBe(true);
        writeFileSync(game, stock + '// patch\n');
        writeFileSync(video, userVideo.replace('2560', '1920'));
        resumePerformanceConfig(root);
        expect(getPerformanceConfigStatus(root)).toMatchObject({ state: 'applied', appliedVersion: '23582523' });
        expect(text()).toContain('// patch');
        expect(settings()).toMatchObject({ defaultres: '1920', shaderquality: '0' });
        expect(removePerformanceConfig(root).state).toBe('not-applied');
        expect(settings()).toMatchObject({ defaultres: '1920', shaderquality: '3' });
        expect(text()).toEqual(stock + '// patch\n');
    });
});
