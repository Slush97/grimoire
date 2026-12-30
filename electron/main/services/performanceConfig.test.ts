// Round-trip and isolation tests for the gameinfo.gi performance patcher.
//
// The load-bearing guarantee is that apply -> remove returns the user's file
// byte for byte, for every bundled preset, on both EOL styles, whatever the
// starting file looked like. Everything else in this feature (preset
// switching, opt-ins, overrides, wipe recovery) is layered on top of that, so
// it is asserted here rather than trusted.
//
// The fixture is the stock Deadlock gameinfo.gi the presets were diffed
// against (see scripts/performance-presets.json).
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, utimesSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// Without this, video.txt resolution would find the real Steam userdata.
const h = vi.hoisted(() => ({ steamRoot: '' }));
vi.mock('./steamRoots', () => ({ getSteamRoots: () => [h.steamRoot] }));
import {
    applyPerformanceConfig,
    commitPerformancePlan,
    getPerformanceConfigStatus,
    listPerformancePresets,
    previewPerformancePlan,
    reapplyWipedPerformanceConfig,
    removePerformanceConfig,
    resetPerformanceConfigOverrides,
    setExtraPresetResolver,
    setPerformanceConvarOverride,
    setPerformanceConvarOverrideEnabled,
} from './performanceConfig';
import { CLASSIFICATION, getFamily, getPreset } from './performanceConfigData';
import { parseConfig, pathExcluded } from './performancePresetGen';

const STOCK = readFileSync(join(__dirname, '__fixtures__/stock-gameinfo.gi'), 'utf-8').replace(/\r\n/g, '\n');
const STOCK_CRLF = STOCK.split('\n').join('\r\n');
const PRESETS = listPerformancePresets();

let gameRoot: string;
let gameinfo: string;
let sidecarPath: string;

beforeEach(() => {
    gameRoot = mkdtempSync(join(tmpdir(), 'grimoire-perf-'));
    h.steamRoot = join(gameRoot, 'steam');
    const dir = join(gameRoot, 'game', 'citadel');
    mkdirSync(dir, { recursive: true });
    gameinfo = join(dir, 'gameinfo.gi');
    sidecarPath = join(dir, 'grimoire-performance.json');
    writeFileSync(gameinfo, STOCK, 'utf-8');
});

afterEach(() => {
    rmSync(gameRoot, { recursive: true, force: true });
});

const read = () => readFileSync(gameinfo, 'utf-8');
const write = (text: string) => writeFileSync(gameinfo, text, 'utf-8');
const sidecar = () => (existsSync(sidecarPath) ? JSON.parse(readFileSync(sidecarPath, 'utf-8')) : null);

/** Is `key` set on an active (uncommented) line? */
function activeHas(text: string, key: string): boolean {
    return text
        .split('\n')
        .some((line) => new RegExp(`(^|\\s)"?${key}"?\\s`).test(line.split('//', 1)[0]));
}

/** Change only the value, retaining both the author's note and the undo marker. */
function editInjectedValue(text: string, key: string, value: string): string {
    const entry = new RegExp(`^([ \\t]*"?${key}"?[ \\t]+)("[^"]*"|\\S+)(?=.*// grimoire-perf added)`, 'm');
    expect(text).toMatch(entry);
    return text.replace(entry, `$1"${value}"`);
}

/** Convar keys at the top level of the ConVars block. Nested constraint blocks
 *  (`rate { min/default/max }`) legitimately repeat their keys and are skipped. */
function topLevelConvarCounts(text: string): Map<string, number> {
    const start = text.indexOf('{', text.indexOf('\n    ConVars')) + 1;
    const counts = new Map<string, number>();
    let depth = 0;
    for (const line of text.slice(start).split('\n')) {
        const t = line.trim();
        if (t.startsWith('//')) continue;
        if (depth === 0 && t === '}') break;
        if (depth === 0) {
            const m = /^"?([A-Za-z_][\w.]*)"?\s+("[^"]*"|[^\s/]+)/.exec(t);
            if (m) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
        }
        depth += (t.match(/\{/g) || []).length - (t.match(/\}/g) || []).length;
    }
    return counts;
}

describe('performance presets', () => {
    it('bundles a default preset and unique ids', () => {
        expect(PRESETS.length).toBeGreaterThanOrEqual(4);
        expect(PRESETS.filter((p) => p.isDefault)).toHaveLength(1);
        expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    });

    it('quarantines boot\'s crashing DistanceField edit', () => {
        expect(
            getPreset('boot-max-fps').sectionOps.some((op) => op.key === 'DistanceField')
        ).toBe(false);
    });

    it.each(PRESETS.map((p) => [p.id] as const))(
        '%s: apply then remove restores the file byte for byte (LF)',
        (id) => {
            expect(applyPerformanceConfig(gameRoot, { presetId: id }).state).toBe('applied');
            expect(read()).not.toBe(STOCK);
            expect(removePerformanceConfig(gameRoot).state).toBe('not-applied');
            expect(read()).toBe(STOCK);
        }
    );

    it.each(PRESETS.map((p) => [p.id] as const))(
        '%s: apply then remove restores the file byte for byte (CRLF)',
        (id) => {
            write(STOCK_CRLF);
            expect(applyPerformanceConfig(gameRoot, { presetId: id }).state).toBe('applied');
            removePerformanceConfig(gameRoot);
            expect(read()).toBe(STOCK_CRLF);
        }
    );

    it.each(PRESETS.map((p) => [p.id, p.version] as const))(
        '%s: writes a marker naming the preset and version',
        (id, version) => {
            applyPerformanceConfig(gameRoot, { presetId: id });
            expect(read()).toContain(`preset=${id} v${version}`);
        }
    );

    it.each(PRESETS.map((p) => [p.id] as const))(
        '%s: never writes a duplicate active convar, even with every opt-in on',
        (id) => {
            const preset = PRESETS.find((p) => p.id === id)!;
            applyPerformanceConfig(gameRoot, {
                presetId: id,
                optIns: preset.optIn.map((c) => c.key),
            });
            const dupes = [...topLevelConvarCounts(read())].filter(([, n]) => n > 1);
            expect(dupes).toEqual([]);
        }
    );

    it('is idempotent: applying repeatedly does not accumulate', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-max' });
        const once = read();
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-max' });
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-max' });
        expect(read()).toBe(once);
    });

    it('keeps Sqooky explanations through a pin, reapply and removal', () => {
        const opts = { presetId: 'sqooky-default' };
        const layout = getPreset(opts.presetId).convarLayout!;
        const note = layout.find((row) => row.key === 'r_ssao')?.inline;
        expect(note).toBeTruthy();
        applyPerformanceConfig(gameRoot, opts);
        expect(read().split('\n').find((l) => /^\s*r_ssao\s/.test(l))).toContain(note);
        expect(setPerformanceConvarOverride(gameRoot, 'r_ssao', '1').state).toBe('applied');
        const pinned = read();
        expect(pinned.split('\n').find((l) => /^\s*r_ssao\s+"1"/.test(l))).toContain(note);
        applyPerformanceConfig(gameRoot, opts);
        expect(read()).toBe(pinned);
        removePerformanceConfig(gameRoot);
        expect(read()).toBe(STOCK);
    });

    it('does not duplicate comments from a manually installed config', () => {
        const opts = { presetId: 'sqooky-default' };
        const note = getPreset(opts.presetId).convarLayout!.find((row) => row.key === 'r_ssao')!.inline!;
        const manual = STOCK.replace(/ConVars(\s*)\{/, (open) => open + '\n        r_ssao "1" // ' + note);
        write(manual);
        expect(applyPerformanceConfig(gameRoot, opts).state).toBe('applied');
        expect(read().split(note)).toHaveLength(2);
        removePerformanceConfig(gameRoot);
        expect(read()).toBe(manual);
    });

    it('does not attach stock audio comments to unrelated OptiLock ConVars', () => {
        for (const presetId of ['optilock-fps', 'optilock-max'] as const) {
            const layout = getPreset(presetId).convarLayout!;
            const allBefore = layout.flatMap((row) => row.before ?? []);
            expect(allBefore).not.toContain('Steam audio loading data');
            expect(allBefore).not.toContain('Networking - General');
        }
    });

    // Regression: the block used to splice in immediately after the `{` of
    // `ConVars {`, so trailing whitespace on that line rode along on the END
    // marker and vanished when Remove deleted it.
    it('preserves trailing whitespace after the ConVars opening brace', () => {
        const withTrailing = STOCK.replace(/(\n\s*ConVars\r?\n\s*\{)/, '$1\t ');
        expect(withTrailing).not.toBe(STOCK);
        write(withTrailing);
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        removePerformanceConfig(gameRoot);
        expect(read()).toBe(withTrailing);
    });
});

// Older releases are bundled so a user whose frame rate got worse after an
// upstream bump can go back. They are diffed against the CURRENT baseline, not
// the stock file of their own era, so "an old release still applies cleanly to
// today's gameinfo.gi" is an assumption that has to be tested rather than
// assumed: it is exactly what would rot silently as the game updates.
describe('preset version history', () => {
    /** Every (preset, bundled release) pair. */
    const ALL = PRESETS.flatMap((p) => p.versions.map((v) => [p.id, v.version] as const));

    it('every preset bundles at least one release, newest first', () => {
        for (const preset of PRESETS) {
            expect(preset.versions.length).toBeGreaterThanOrEqual(1);
            // The top-level fields must describe the newest release, or a caller
            // that ignores `versions` silently gets a different preset than the
            // one the card credits.
            expect(preset.versions[0].version).toBe(preset.version);
            const dates = preset.versions.map((v) => v.date);
            expect([...dates].sort().reverse()).toEqual(dates);
        }
    });

    it('no preset offers the same version twice', () => {
        for (const preset of PRESETS) {
            const versions = preset.versions.map((v) => v.version);
            expect(new Set(versions).size).toBe(versions.length);
        }
    });

    // `perf:presets --check` is not in CI (it needs the network), so this is
    // the offline guard against a regenerated body editing an excluded
    // section, e.g. the list-valued RenderModes.
    it.each(ALL)('%s v%s: no section op lands in an excluded section', (id, version) => {
        const ops = getPreset(id, version).sectionOps;
        expect(ops.filter((op) => pathExcluded(op.path, CLASSIFICATION.excludeSections))).toEqual([]);
    });

    it.each(ALL)('%s v%s: apply then remove restores the file byte for byte', (id, version) => {
        expect(applyPerformanceConfig(gameRoot, { presetId: id, version }).state).toBe('applied');
        expect(read()).not.toBe(STOCK);
        expect(removePerformanceConfig(gameRoot).state).toBe('not-applied');
        expect(read()).toBe(STOCK);
    });

    it.each(ALL)('%s v%s: writes a marker naming that release', (id, version) => {
        applyPerformanceConfig(gameRoot, { presetId: id, version });
        expect(read()).toContain(`preset=${id} v${version}`);
        expect(sidecar()?.version).toBe(version);
    });

    it.each(ALL)('%s v%s: no duplicate active convars with every opt-in on', (id, version) => {
        const release = PRESETS.find((p) => p.id === id)!.versions.find(
            (v) => v.version === version
        )!;
        applyPerformanceConfig(gameRoot, {
            presetId: id,
            version,
            optIns: release.optIn.map((c) => c.key),
        });
        const dupes = [...topLevelConvarCounts(read())].filter(([, n]) => n > 1);
        expect(dupes).toEqual([]);
    });

    const rollbackable = PRESETS.filter((p) => p.versions.length > 1);

    it.each(ALL)('%s v%s: layout never changes the active settings', (id, version) => {
        const preset = getPreset(id, version);
        const optIns = preset.optIn.map((c) => c.key);
        const activeValues = () => new Map(
            [...parseConfig(read()).entries].map(([path, entry]) => [path, entry.value])
        );
        expect(applyPerformanceConfig(gameRoot, { presetId: id, version, optIns }).state).toBe('applied');
        const withNotes = activeValues();
        expect(withNotes.size).toBeGreaterThan(100);
        removePerformanceConfig(gameRoot);
        try {
            setExtraPresetResolver(() => ({ ...preset, convarLayout: undefined }));
            const plain = applyPerformanceConfig(gameRoot, { presetId: id, version: 'legacy', optIns });
            expect(plain.state).toBe('applied');
            expect(activeValues()).toEqual(withNotes);
        } finally {
            setExtraPresetResolver(null);
        }
    });

    it('at least one preset has something to roll back to', () => {
        expect(rollbackable.length).toBeGreaterThan(0);
    });

    it.each(rollbackable.map((p) => [p.id] as const))(
        '%s: rolling back from newest to older leaves a clean file',
        (id) => {
            const preset = PRESETS.find((p) => p.id === id)!;
            const older = preset.versions[preset.versions.length - 1].version;
            applyPerformanceConfig(gameRoot, { presetId: id, version: preset.version });
            expect(read()).toContain(`preset=${id} v${preset.version}`);

            // Rolling back goes through the same revert-then-inject path as a
            // preset switch, so the newer release's lines must be gone, not
            // merely overwritten where the two happen to share a key.
            applyPerformanceConfig(gameRoot, { presetId: id, version: older });
            const after = read();
            expect(after).toContain(`preset=${id} v${older}`);
            expect(after).not.toContain(`v${preset.version})`);
            expect([...topLevelConvarCounts(after)].filter(([, n]) => n > 1)).toEqual([]);

            expect(removePerformanceConfig(gameRoot).state).toBe('not-applied');
            expect(read()).toBe(STOCK);
        }
    );

    it('an unknown version falls back to the newest release', () => {
        // A saved pin naming a release that has aged out of the bundle must not
        // error or write nothing: the window slides on every upstream bump.
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default', version: '0.0.1-gone' });
        const newest = PRESETS.find((p) => p.id === 'sqooky-default')!.version;
        expect(read()).toContain(`preset=sqooky-default v${newest}`);
    });

    // Release pairs where the newest holds back a gameplay key the older one
    // does not define at all. Asking for that key while the older release is
    // selected must drop it rather than write an unknown convar.
    const divergentOptIns = rollbackable.flatMap((p) =>
        p.versions.slice(1).flatMap((older) => {
            const onlyInNewest = p.versions[0].optIn
                .map((c) => c.key)
                .filter((key) => !older.optIn.some((c) => c.key === key));
            return onlyInNewest.length ? [[p.id, older.version, onlyInNewest] as const] : [];
        })
    );

    it('some release pair disagrees about opt-ins, so the next test is not vacuous', () => {
        expect(divergentOptIns.length).toBeGreaterThan(0);
    });

    it.each(divergentOptIns)(
        '%s v%s: opt-in keys are honoured per release, not per preset',
        (id, version, onlyInNewest) => {
            const preset = PRESETS.find((p) => p.id === id)!;
            applyPerformanceConfig(gameRoot, {
                presetId: id,
                version,
                // Ask for every newest-release opt-in while an older release is
                // selected: the ones that release does not define must be dropped.
                optIns: preset.versions[0].optIn.map((c) => c.key),
            });
            const text = read();
            for (const key of onlyInNewest) expect(activeHas(text, key)).toBe(false);
        }
    );
});

describe('creator gameplay settings', () => {
    const withOptIns = PRESETS.filter((p) => p.optIn.length > 0);

    it('community presets expose gameplay settings while Clean FPS leaves gameplay alone', () => {
        expect(withOptIns).toEqual(PRESETS.filter((p) => p.id !== 'grimoire-clean'));
        expect(PRESETS.find((p) => p.isDefault)?.id).toBe('grimoire-clean');
    });

    it.each(withOptIns.map((p) => [p.id] as const))(
        '%s: defaults creator visibility/camera on and developer tools off',
        (id) => {
            const preset = PRESETS.find((p) => p.id === id)!;
            applyPerformanceConfig(gameRoot, { presetId: id });
            const text = read();
            for (const control of preset.optIn) {
                expect(activeHas(text, control.key), control.key).toBe(control.group !== 'devtools');
            }
        }
    );

    it.each(withOptIns.map((p) => [p.id] as const))(
        '%s: an explicit empty selection disables every creator gameplay setting',
        (id) => {
            const preset = PRESETS.find((p) => p.id === id)!;
            applyPerformanceConfig(gameRoot, { presetId: id, optIns: [] });
            const text = read();
            const included = preset.optIn.filter((c) => activeHas(text, c.key));
            expect(included.map((c) => c.key)).toEqual([]);
        }
    );

    it.each(withOptIns.map((p) => [p.id] as const))(
        '%s: writes exactly the selected keys and no others',
        (id) => {
            const preset = PRESETS.find((p) => p.id === id)!;
            const chosen = preset.optIn.slice(0, 2).map((c) => c.key);
            applyPerformanceConfig(gameRoot, { presetId: id, optIns: chosen });
            const text = read();
            for (const key of chosen) expect(activeHas(text, key)).toBe(true);
            const unwanted = preset.optIn
                .filter((c) => !chosen.includes(c.key) && activeHas(text, c.key))
                .map((c) => c.key);
            expect(unwanted).toEqual([]);
        }
    );

    it('removing after applying every creator setting still restores the file exactly', () => {
        const preset = PRESETS.find((p) => p.optIn.length)!;
        applyPerformanceConfig(gameRoot, {
            presetId: preset.id,
            optIns: preset.optIn.map((c) => c.key),
        });
        removePerformanceConfig(gameRoot);
        expect(read()).toBe(STOCK);
    });

    it('ignores creator-setting keys the preset does not define', () => {
        applyPerformanceConfig(gameRoot, {
            presetId: 'sqooky-default',
            optIns: ['definitely_not_a_convar'],
        });
        expect(activeHas(read(), 'definitely_not_a_convar')).toBe(false);
    });
});

describe('preset switching', () => {
    it('replaces the previous preset instead of stacking on it', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        const result = applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        const text = read();

        expect(result.state).toBe('applied');
        expect(text).toContain('preset=optilock-fps');
        expect(text).not.toContain('preset=sqooky-default');
        expect(text.match(/Grimoire Performance Config BEGIN/g)).toHaveLength(1);
        expect(getPerformanceConfigStatus(gameRoot).appliedPresetId).toBe('optilock-fps');
    });

    it('restores the stock file after cycling through every preset', () => {
        for (const preset of PRESETS) applyPerformanceConfig(gameRoot, { presetId: preset.id });
        expect(read().match(/Grimoire Performance Config BEGIN/g)).toHaveLength(1);
        removePerformanceConfig(gameRoot);
        expect(read()).toBe(STOCK);
    });

    it('falls back to the default preset for an unknown id', () => {
        const result = applyPerformanceConfig(gameRoot, { presetId: 'no-such-preset' });
        expect(result.state).toBe('applied');
        expect(read()).toContain(`preset=${PRESETS.find((p) => p.isDefault)!.id}`);
    });
});

describe('overrides', () => {
    // Hand-edit whichever key the preset actually injected: which settings a
    // preset owns changes with every upstream bump.
    function editFirstInjectedKey(value: string): string {
        const line = read()
            .split('\n')
            .find((l) => l.includes('// grimoire-perf added') && /^\s*[A-Za-z_]/.test(l))!;
        const key = /^\s*"?([A-Za-z_][\w.]*)"?\s/.exec(line)![1];
        write(editInjectedValue(read(), key, value));
        return key;
    }

    // The key may sit under ConVars or under an engine section (injected
    // section ops carry the same marker), so match on the leaf rather than
    // assuming a path.
    const bankedValue = (presetId: string, key: string): string | undefined => {
        const map: Record<string, { value?: string }> =
            sidecar()?.overridesByPreset?.[presetId] ?? {};
        return Object.entries(map).find(([k]) => k.endsWith(`/${key}`))?.[1]?.value;
    };

    it('harvests a hand edit and keeps it across reapplies', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        const key = editFirstInjectedKey('144');

        const result = applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        expect(result.overrideCount).toBeGreaterThanOrEqual(1);
        expect(read()).toMatch(new RegExp(`${key}\\s+"144"`));
        expect(bankedValue('sqooky-default', key)).toBe('144');
    });

    it('does not carry an override into a differently tuned preset', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        const key = editFirstInjectedKey('144');
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });

        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        expect(read()).not.toMatch(new RegExp(`${key}\\s+"144"`));
        // Still remembered for the preset it was made against.
        expect(bankedValue('sqooky-default', key)).toBe('144');

        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        expect(read()).toMatch(new RegExp(`${key}\\s+"144"`));
    });

    it('drops overrides on reset', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        const key = editFirstInjectedKey('144');
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });

        resetPerformanceConfigOverrides(gameRoot, { presetId: 'sqooky-default' });
        expect(read()).not.toMatch(new RegExp(`${key}\\s+"144"`));
    });

    it('drops an excluded key an earlier build wrote instead of banking it as the user\'s', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-ultra-potato' });
        // What a build from before r_lightmap_size was excluded left behind.
        write(
            read().replace(
                /^(.*Grimoire Performance Config BEGIN.*)$/m,
                '$1\n\t\tr_lightmap_size "0" // grimoire-perf added'
            )
        );

        const result = applyPerformanceConfig(gameRoot, { presetId: 'optilock-ultra-potato' });
        expect(result.overrideCount).toBe(0);
        expect(activeHas(read(), 'r_lightmap_size')).toBe(false);
        expect(bankedValue('optilock-ultra-potato', 'r_lightmap_size')).toBeUndefined();
        removePerformanceConfig(gameRoot);
        expect(read()).toBe(STOCK);
    });

    it('does not read a key the old rules excluded as one the user deleted', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-ultra-potato' });
        // The file as a build that still excluded r_render_portals wrote it.
        write(read().replace(/^.*\br_render_portals\b.*\n/m, ''));
        writeFileSync(sidecarPath, JSON.stringify({ ...sidecar(), classification: 'older-rules' }), 'utf-8');

        const result = applyPerformanceConfig(gameRoot, { presetId: 'optilock-ultra-potato' });
        expect(result.overrideCount).toBe(0);
        expect(activeHas(read(), 'r_render_portals')).toBe(true);
    });

    it('still removes cleanly with overrides in play', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        editFirstInjectedKey('144');
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        removePerformanceConfig(gameRoot);
        expect(read()).toBe(STOCK);
    });
});

describe('game-update wipe recovery', () => {
    const withoutMarkers = (input: string) => input
        .split('\n')
        .filter(line => !line.includes('Grimoire Performance Config') && !line.includes('[grimoire-perf]'))
        .map(line => line.replace(/\s*\/\/ grimoire-perf (?:added|was .*?)\s*$/, ''))
        .join('\n');

    it('keeps manual ConVars unmanaged after Grimoire comments are stripped', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        const unmarked = withoutMarkers(read())
            .replace(/\bConVars\b/, '"ConVars"')
            .replace('r_ssao', '/* a brace } in a comment */ "r_ssao"');
        write(unmarked);
        expect(getPerformanceConfigStatus(gameRoot)).toMatchObject({
            state: 'unmanaged', unmanagedConvarsMatch: true,
        });
        expect(reapplyWipedPerformanceConfig(gameRoot).state).toBe('unmanaged');
        expect(read()).toBe(unmarked);
    });

    it('does not offer destructive recovery for a different hand-edited file', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        const custom = STOCK.replace(/ConVars(\s*)\{/, 'ConVars$1{\n custom_fps_var "75"');
        write(custom);
        expect(getPerformanceConfigStatus(gameRoot)).toMatchObject({
            state: 'unmanaged', unmanagedConvarsMatch: false,
        });
        expect(reapplyWipedPerformanceConfig(gameRoot).state).toBe('unmanaged');
        expect(read()).toBe(custom);
    });

    it('ignores commented-out setting examples when the live values reverted', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        write(STOCK.replace(/ConVars(\s*)\{/, 'ConVars$1{\n // r_ssao "0"'));
        expect(getPerformanceConfigStatus(gameRoot).state).toBe('wiped');
    });

    it('keeps valid quoted ConVars with duplicate keys or #base unmanaged instead of offering backup restore', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        const duplicated = withoutMarkers(read())
            .replace(/\bConVars\b/, '"ConVars"')
            .replace(/"ConVars"(\s*)\{/, '"ConVars"$1{\n\tr_ssao "0"');
        write(duplicated);
        expect(getPerformanceConfigStatus(gameRoot)).toMatchObject({
            state: 'unmanaged', unmanagedConvarsMatch: false,
        });
        expect(getPerformanceConfigStatus(gameRoot).canRestoreBackup).toBeUndefined();
        expect(reapplyWipedPerformanceConfig(gameRoot).state).toBe('unmanaged');
        expect(read()).toBe(duplicated);

        const withBase = `#base "gameinfo_base.gi"\n${STOCK.replace(/\bConVars\b/, '"ConVars"')}`;
        write(withBase);
        expect(getPerformanceConfigStatus(gameRoot)).toMatchObject({
            state: 'unmanaged', unmanagedConvarsMatch: false,
        });
        expect(getPerformanceConfigStatus(gameRoot).canRestoreBackup).toBeUndefined();
    });

    it('does not offer a broken reapply when stock ConVars uses a quoted section header', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        const quotedStock = STOCK.replace(/\bConVars\b/, '"ConVars"');
        write(quotedStock);
        expect(getPerformanceConfigStatus(gameRoot)).toMatchObject({
            state: 'unmanaged', unmanagedConvarsMatch: false,
        });
        expect(reapplyWipedPerformanceConfig(gameRoot).state).toBe('unmanaged');
    });

    it('does not confirm unmanaged match when a baseline-equal preset value or custom pin changed', () => {
        // Pre-seed backup with r_ssao "0" matching the preset value, then modify r_ssao to "1".
        write(STOCK.replace(/ConVars(\s*)\{/, 'ConVars$1{\n\tr_ssao "0"'));
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        setPerformanceConvarOverride(gameRoot, 'my_custom_pin', '42');

        const edited = withoutMarkers(read()).replace(/r_ssao\s+"0"/, 'r_ssao "1"');
        write(edited);
        expect(getPerformanceConfigStatus(gameRoot)).toMatchObject({
            state: 'unmanaged', unmanagedConvarsMatch: false,
        });

        // Reapply cleanly and strip only the custom pin.
        write(STOCK.replace(/ConVars(\s*)\{/, 'ConVars$1{\n\tr_ssao "0"'));
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        const pinRemoved = withoutMarkers(read())
            .split('\n')
            .filter(line => !line.includes('my_custom_pin'))
            .join('\n');
        write(pinRemoved);
        expect(getPerformanceConfigStatus(gameRoot)).toMatchObject({
            state: 'unmanaged', unmanagedConvarsMatch: false,
        });
    });

    it('detects a wipe and re-layers saved overrides on reapply', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        const line = read()
            .split('\n')
            .find((l) => l.includes('// grimoire-perf added') && /^\s*[A-Za-z_]/.test(l))!;
        const key = /^\s*"?([A-Za-z_][\w.]*)"?\s/.exec(line)![1];
        write(editInjectedValue(read(), key, '144'));
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });

        // A game update replaces gameinfo.gi but leaves the sidecar alone.
        write(STOCK);
        const status = getPerformanceConfigStatus(gameRoot);
        expect(status.state).toBe('wiped');
        expect(status.overrideCount).toBe(1);

        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        expect(read()).toMatch(new RegExp(`${key}\\s+"144"`));
    });

    // The banner's one-click repair must put back exactly what was there, even
    // a rolled-back release with some optional settings turned off, not the
    // newest release with creator defaults.
    it('reapplies the wiped preset, release and opt-ins as recorded', () => {
        const preset = PRESETS.find((p) => p.versions.length > 1 && p.versions[1].optIn.length > 1)!;
        const release = preset.versions[1];
        applyPerformanceConfig(gameRoot, {
            presetId: preset.id,
            version: release.version,
            optIns: [release.optIn[0].key],
        });
        const before = read();

        write(STOCK);
        const status = reapplyWipedPerformanceConfig(gameRoot);

        expect(status.state).toBe('applied');
        expect(status.appliedPresetId).toBe(preset.id);
        expect(status.appliedVersion).toBe(release.version);
        expect(getPerformanceConfigStatus(gameRoot).appliedOptIns).toEqual([release.optIn[0].key]);
        expect(read()).toBe(before);
    });

    it('reapplies with every opt-in off when the user turned them all off', () => {
        const preset = PRESETS.find((p) => p.optIn.some((control) => control.group !== 'devtools'))!;
        applyPerformanceConfig(gameRoot, { presetId: preset.id, optIns: [] });
        const before = read();

        write(STOCK);
        reapplyWipedPerformanceConfig(gameRoot);

        expect(getPerformanceConfigStatus(gameRoot).appliedOptIns).toEqual([]);
        expect(read()).toBe(before);
    });

    it('leaves a file that was never wiped alone', () => {
        expect(reapplyWipedPerformanceConfig(gameRoot).state).toBe('not-applied');
        expect(read()).toBe(STOCK);
    });

    // Sidecars written before multi-preset support stored one flat override
    // map; it belongs to whichever preset was applied at the time.
    it('migrates a legacy flat sidecar into the per-preset map', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        writeFileSync(
            sidecarPath,
            JSON.stringify({
                presetId: 'sqooky-default',
                version: '2.4.6',
                overrides: { 'ConVars/r_ssao': { value: '1' } },
            }),
            'utf-8'
        );
        write(STOCK);

        const status = getPerformanceConfigStatus(gameRoot);
        expect(status.state).toBe('wiped');
        expect(status.overrideCount).toBe(1);

        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-default' });
        expect(read()).toMatch(/r_ssao\s+"1"/);
        expect(sidecar().overridesByPreset['sqooky-default']['ConVars/r_ssao'].value).toBe('1');
        expect(sidecar().overrides).toBeUndefined();
    });
});

// A Grimoire update can change what a preset id MEANS: same id, different key
// list and values (sqooky-default went 2.4.6 -> 2.7 exactly this way). The file
// on disk still carries the old body, and the status message invites the user to
// reapply. Nothing about that older body is user intent, and reading it as such
// pinned retired upstream values forever, suppressed every key the new version
// added, and re-applied gameplay convars the creator-setting split keeps separate.
describe('a bundled preset whose definition moved under an applied file', () => {
    const DEFAULT_ID = 'sqooky-default';

    /** Rewrite the applied file to look like an older version of the same
     *  preset wrote it: an older marker version, one convar the current body no
     *  longer lists, one current convar missing entirely, and a gameplay convar
     *  the old body used to apply outright. */
    function rewriteAsOlderVersion(optInKey: string, optInValue: string): string {
        const preset = PRESETS.find((p) => p.id === DEFAULT_ID)!;
        const lines = read().split('\n');
        const beginAt = lines.findIndex((l) => l.includes('Performance Config BEGIN'));
        lines[beginAt] = lines[beginAt].replace(`v${preset.version}`, 'v2.4.6');

        // A key the current body still has, deleted from the file the way an
        // older version that never shipped it would leave things.
        const droppedAt = lines.findIndex(
            (l, i) => i > beginAt && l.includes('// grimoire-perf added') && /^\s*[A-Za-z_]/.test(l)
        );
        const stillBundled = /^\s*"?([A-Za-z_][\w.]*)"?\s/.exec(lines[droppedAt])![1];
        lines.splice(droppedAt, 1);

        const indent = /^[ \t]*/.exec(lines[beginAt])![0];
        lines.splice(
            beginAt + 1,
            0,
            `${indent}retired_upstream_convar "7" // grimoire-perf added`,
            `${indent}${optInKey} "${optInValue}" // grimoire-perf added`
        );
        write(lines.join('\n'));
        return stillBundled;
    }

    it('does not mistake the older body for the user hand-editing the file', () => {
        const preset = PRESETS.find((p) => p.id === DEFAULT_ID)!;
        const control = preset.optIn[0];
        applyPerformanceConfig(gameRoot, { presetId: DEFAULT_ID });
        const stillBundled = rewriteAsOlderVersion(control.key, control.value);

        const result = applyPerformanceConfig(gameRoot, { presetId: DEFAULT_ID, optIns: [] });
        const text = read();

        expect(result.overrideCount).toBe(0);
        expect(sidecar().overridesByPreset).toBeUndefined();
        // A convar the new version retired does not come back as "the user's".
        expect(activeHas(text, 'retired_upstream_convar')).toBe(false);
        // A convar the new version adds is written, not suppressed as a deletion.
        expect(activeHas(text, stillBundled)).toBe(true);
        // And the gameplay convar the old body applied silently stays out.
        expect(activeHas(text, control.key)).toBe(false);
    });

    it('still honours a line the user commented out, the one unambiguous signal', () => {
        applyPerformanceConfig(gameRoot, { presetId: DEFAULT_ID });
        const preset = PRESETS.find((p) => p.id === DEFAULT_ID)!;
        const line = read()
            .split('\n')
            .find((l) => l.includes('// grimoire-perf added') && /^\s*[A-Za-z_]/.test(l))!;
        const key = /^\s*"?([A-Za-z_][\w.]*)"?\s/.exec(line)![1];
        write(
            read()
                .replace(line, line.replace(/^(\s*)/, '$1// '))
                .replace(`v${preset.version}`, 'v2.4.6')
        );

        applyPerformanceConfig(gameRoot, { presetId: DEFAULT_ID });
        expect(activeHas(read(), key)).toBe(false);
        // The key may sit under ConVars or under an engine section, so match on
        // the leaf rather than assuming a path.
        const banked: Record<string, unknown> = sidecar().overridesByPreset[DEFAULT_ID] ?? {};
        expect(Object.entries(banked).find(([k]) => k.endsWith(`/${key}`))?.[1]).toEqual({
            omit: true,
        });
    });

    // These upstreams version in prose (Sqooky publishes no tags at all), so a
    // regenerated preset can easily carry the same version string and a
    // different body. The marker records the pinned commit for that reason.
    it('notices a regenerated preset even when the version string is unchanged', () => {
        const preset = PRESETS.find((p) => p.id === DEFAULT_ID)!;
        const control = preset.optIn[0];
        applyPerformanceConfig(gameRoot, { presetId: DEFAULT_ID });
        write(read().replace(/@[0-9a-f]{12}\)/, '@0123456789ab)'));
        const stillBundled = (() => {
            const lines = read().split('\n');
            const at = lines.findIndex(
                (l) => l.includes('// grimoire-perf added') && /^\s*[A-Za-z_]/.test(l)
            );
            const key = /^\s*"?([A-Za-z_][\w.]*)"?\s/.exec(lines[at])![1];
            const indent = /^[ \t]*/.exec(lines[at])![0];
            lines.splice(at, 1, `${indent}${control.key} "${control.value}" // grimoire-perf added`);
            write(lines.join('\n'));
            return key;
        })();

        const result = applyPerformanceConfig(gameRoot, { presetId: DEFAULT_ID, optIns: [] });
        expect(result.overrideCount).toBe(0);
        expect(activeHas(read(), control.key)).toBe(false);
        expect(activeHas(read(), stillBundled)).toBe(true);
    });

    it('treats a marker with no recorded commit as unprovable rather than current', () => {
        applyPerformanceConfig(gameRoot, { presetId: DEFAULT_ID });
        // A marker in the shape written before the commit was recorded.
        write(read().replace(/ @[0-9a-f]{12}\)/, ')'));
        const indent = /^([ \t]*)\/\/ ==== Grimoire/m.exec(read())![1];
        write(
            read().replace(
                /(\/\/ ==== Grimoire Performance Config BEGIN[^\n]*\n)/,
                `$1${indent}retired_upstream_convar "7" // grimoire-perf added\n`
            )
        );

        const result = applyPerformanceConfig(gameRoot, { presetId: DEFAULT_ID });
        expect(result.overrideCount).toBe(0);
        expect(activeHas(read(), 'retired_upstream_convar')).toBe(false);
        // And the file is still fully reversible afterwards.
        removePerformanceConfig(gameRoot);
        expect(read()).toBe(STOCK);
    });

    it('keeps harvesting hand edits when the version has not moved', () => {
        applyPerformanceConfig(gameRoot, { presetId: DEFAULT_ID });
        const indent = /^([ \t]*)\/\/ ==== Grimoire/m.exec(read())![1];
        write(
            read().replace(
                /(\/\/ ==== Grimoire Performance Config BEGIN[^\n]*\n)/,
                `$1${indent}my_own_convar "3" // grimoire-perf added\n`
            )
        );

        const result = applyPerformanceConfig(gameRoot, { presetId: DEFAULT_ID });
        expect(result.overrideCount).toBe(1);
        expect(activeHas(read(), 'my_own_convar')).toBe(true);
    });
});

describe('opt-ins without a sidecar', () => {
    // The sidecar is the only record of which opt-ins were written. Losing it
    // (hand-copied gameinfo.gi, a wiped userData, a user tidying up) must not
    // turn an opted-in convar into a permanent user override that survives the
    // user turning it back off.
    it('does not turn an opted-in convar into a permanent override', () => {
        const preset = PRESETS.find((p) => p.optIn.length)!;
        const control = preset.optIn[0];
        applyPerformanceConfig(gameRoot, { presetId: preset.id, optIns: [control.key] });
        expect(activeHas(read(), control.key)).toBe(true);

        rmSync(sidecarPath, { force: true });
        applyPerformanceConfig(gameRoot, { presetId: preset.id, optIns: [] });

        expect(activeHas(read(), control.key)).toBe(false);
        expect(sidecar().overridesByPreset).toBeUndefined();
    });
});

describe('toggled-off opt-ins with a banked override', () => {
    const preset = PRESETS.find((p) => p.optIn.length)!;
    const control = preset.optIn[0];
    const edited = control.value === '3.3' ? '4.4' : '3.3';

    it('does not write a hand-edited opt-in once it is toggled off (sidecar predates optIns)', () => {
        applyPerformanceConfig(gameRoot, { presetId: preset.id, optIns: [control.key] });
        write(editInjectedValue(read(), control.key, edited));
        const older = sidecar();
        delete older.optIns;
        writeFileSync(sidecarPath, JSON.stringify(older), 'utf-8');

        applyPerformanceConfig(gameRoot, { presetId: preset.id, optIns: [] });
        expect(activeHas(read(), control.key)).toBe(false);
    });

    it('does not write a banked opt-in override while the opt-in is off, but keeps user convars', () => {
        applyPerformanceConfig(gameRoot, { presetId: preset.id, optIns: [] });
        writeFileSync(
            sidecarPath,
            JSON.stringify({
                ...sidecar(),
                overridesByPreset: {
                    [preset.id]: {
                        [`ConVars/${control.key}`]: { value: edited },
                        'ConVars/my_own_convar': { value: '3' },
                    },
                },
            }),
            'utf-8'
        );
        // A game update wiped the file, so the banked overrides are re-layered as is.
        write(STOCK);

        const result = applyPerformanceConfig(gameRoot, { presetId: preset.id, optIns: [] });
        expect(activeHas(read(), control.key)).toBe(false);
        expect(activeHas(read(), 'my_own_convar')).toBe(true);
        expect(result.message).toContain('Kept 2 of your overrides.');
    });
});

describe('managed convar values reported from the file', () => {
    const preset = PRESETS.find((p) => p.optIn.length)!;
    const control = preset.optIn[0];
    const edited = control.value === '3.3' ? '4.4' : '3.3';
    const editValue = (content: string) => editInjectedValue(content, control.key, edited);

    it('reports what gameinfo.gi actually holds, including hand edits', () => {
        applyPerformanceConfig(gameRoot, { presetId: preset.id, optIns: [control.key] });
        expect(getPerformanceConfigStatus(gameRoot).managedConvarValues?.[control.key]).toBe(control.value);

        write(editValue(read()));
        expect(getPerformanceConfigStatus(gameRoot).managedConvarValues?.[control.key]).toBe(edited);
    });

    it('reads CRLF files (Windows)', () => {
        write(STOCK_CRLF);
        applyPerformanceConfig(gameRoot, { presetId: preset.id, optIns: [control.key] });
        write(editValue(read()));
        expect(getPerformanceConfigStatus(gameRoot).managedConvarValues?.[control.key]).toBe(edited);
    });

    it('leaves out keys that are absent or outside the Grimoire block', () => {
        applyPerformanceConfig(gameRoot, { presetId: preset.id, optIns: [] });
        write(read().replace(/ConVars\s*\{/, (m) => `${m}\n\t\t${control.key} "${edited}"`));
        expect(getPerformanceConfigStatus(gameRoot).managedConvarValues).not.toHaveProperty(control.key);
    });
});

describe('hand-edited opt-ins survive the toggle', () => {
    const preset = PRESETS.find((p) => p.optIn.length)!;
    const control = preset.optIn[0];
    const edited = control.value === '3.3' ? '4.4' : '3.3';
    const editValue = () =>
        write(editInjectedValue(read(), control.key, edited));
    const valueOf = () => getPerformanceConfigStatus(gameRoot).managedConvarValues?.[control.key];
    const on = { presetId: preset.id, optIns: [control.key] };
    const off = { presetId: preset.id, optIns: [] };

    it('keeps a hand edit on an enabled opt-in across reapplies', () => {
        applyPerformanceConfig(gameRoot, on);
        editValue();
        applyPerformanceConfig(gameRoot, on);
        applyPerformanceConfig(gameRoot, on);
        expect(valueOf()).toBe(edited);
    });

    it('holds the edit while toggled off and restores it when toggled back on', () => {
        applyPerformanceConfig(gameRoot, on);
        editValue();
        applyPerformanceConfig(gameRoot, off);
        expect(activeHas(read(), control.key)).toBe(false);
        expect(getPerformanceConfigStatus(gameRoot).savedConvarValues?.[control.key]).toBe(edited);
        applyPerformanceConfig(gameRoot, off);
        applyPerformanceConfig(gameRoot, on);
        expect(valueOf()).toBe(edited);
    });

    it('keeps the held edit across a switch to another preset and back', () => {
        const other = PRESETS.find((p) => p.id !== preset.id)!;
        applyPerformanceConfig(gameRoot, on);
        editValue();
        applyPerformanceConfig(gameRoot, off);
        applyPerformanceConfig(gameRoot, { presetId: other.id, optIns: [] });
        applyPerformanceConfig(gameRoot, on);
        expect(valueOf()).toBe(edited);
    });

    it('keeps a commented-out opt-in omitted after toggling off and on', () => {
        applyPerformanceConfig(gameRoot, on);
        write(
            read().replace(
                new RegExp(`^(\\s*)("?${control.key}"?\\s+("[^"]*"|\\S+).*// grimoire-perf added)`, 'm'),
                '$1// $2'
            )
        );
        applyPerformanceConfig(gameRoot, on);
        applyPerformanceConfig(gameRoot, off);
        applyPerformanceConfig(gameRoot, off);
        applyPerformanceConfig(gameRoot, on);
        expect(activeHas(read(), control.key)).toBe(false);
    });
});

describe('outdated', () => {
    const sidecarPath = () => join(gameRoot, 'game', 'citadel', 'grimoire-performance.json');

    it('is unset right after an apply', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        expect(getPerformanceConfigStatus(gameRoot).outdated).toBeUndefined();
    });

    it('flags a file written from another upstream commit of the same release', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        write(read().replace(/(BEGIN \(preset=optilock-fps v[^ ]+ @)[0-9a-f]+/, '$1e3c48af610e9'));
        expect(getPerformanceConfigStatus(gameRoot).outdated).toBe(true);

        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        expect(getPerformanceConfigStatus(gameRoot).outdated).toBeUndefined();
    });

    it('flags a file written under older rules (a sidecar without the rules fingerprint)', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        const sidecar = JSON.parse(readFileSync(sidecarPath(), 'utf-8'));
        delete sidecar.classification;
        writeFileSync(sidecarPath(), JSON.stringify(sidecar), 'utf-8');
        expect(getPerformanceConfigStatus(gameRoot).outdated).toBe(true);
    });
});

describe('video.txt settings', () => {
    // Shaped like the file Deadlock writes, display settings included.
    const VIDEO = `"video.cfg"
{
\t"Version"\t\t"20"
\t"VendorID"\t\t"4318"
\t"DeviceID"\t\t"11269"
\t"setting.cpu_level"\t\t"2"
\t"setting.gpu_level"\t\t"3"
\t"setting.defaultres"\t\t"2560"
\t"setting.defaultresheight"\t\t"1440"
\t"setting.fullscreen"\t\t"0"
\t"setting.nowindowborder"\t\t"1"
\t"setting.mat_vsync"\t\t"1"
\t"setting.monitor_index"\t\t"1"
\t"setting.r_fullscreen_gamma"\t\t"2.200000"
\t"setting.r_citadel_shadow_quality"\t\t"2"
\t"setting.r_texture_stream_mip_bias"\t\t"0"
}
`;
    const VIDEO_PRESETS = PRESETS.filter((p) => p.versions[0].videoSettingCount > 0);
    const WITHOUT_VIDEO = PRESETS.find((p) => p.versions[0].videoSettingCount === 0)!;
    let videoPath: string;
    const readVideo = () => readFileSync(videoPath, 'utf-8');

    beforeEach(() => {
        const cfg = join(gameRoot, 'game', 'citadel', 'cfg');
        mkdirSync(cfg, { recursive: true });
        videoPath = join(cfg, 'video.txt');
        writeFileSync(videoPath, VIDEO, 'utf-8');
    });

    it('ships video settings for the presets whose upstream has a video.txt', () => {
        expect(VIDEO_PRESETS.map((p) => p.id)).toEqual(
            expect.arrayContaining(['optilock-fps', 'optilock-max', 'sqooky-testing'])
        );
    });

    it('round-trips video.txt and gameinfo.gi for every preset that ships one', () => {
        for (const preset of VIDEO_PRESETS) {
            applyPerformanceConfig(gameRoot, { presetId: preset.id });
            expect(readVideo()).not.toBe(VIDEO);
            removePerformanceConfig(gameRoot);
            expect(readVideo()).toBe(VIDEO);
            expect(read()).toBe(STOCK);
        }
    });

    it('writes render settings but never the display ones', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'sqooky-testing' });
        const text = readVideo();
        expect(text).not.toBe(VIDEO);
        for (const line of [
            '"DeviceID"\t\t"11269"',
            '"setting.defaultres"\t\t"2560"',
            '"setting.defaultresheight"\t\t"1440"',
            '"setting.fullscreen"\t\t"0"',
            '"setting.mat_vsync"\t\t"1"',
            '"setting.monitor_index"\t\t"1"',
            '"setting.r_fullscreen_gamma"\t\t"2.200000"',
        ]) {
            expect(text).toContain(line);
        }
        expect(text).not.toMatch(/setting\.(fps_max|aspectratiomode|knowndevice|r_citadel_outlines)"/);
    });

    it("writes OptiLock's display candidates only with explicit permission", () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps', allowDisplayOverrides: true });
        const text = readVideo();
        expect(text).toContain('"DeviceID"\t\t"11269"');
        expect(text).toContain('"setting.r_citadel_shadow_quality"\t\t"0"');
        expect(text).toContain('"setting.defaultres"\t\t"-1"');
        expect(text).toContain('"setting.fps_max"\t\t"0"');
        // The gameinfo.gi toggle owns outlines.
        expect(text).not.toMatch(/setting\.r_citadel_outlines"/);

        removePerformanceConfig(gameRoot);
        expect(readVideo()).toBe(VIDEO);
    });

    it('leaves video.txt alone for a preset without one, and takes back what another wrote', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        applyPerformanceConfig(gameRoot, { presetId: WITHOUT_VIDEO.id });
        expect(readVideo()).toBe(VIDEO);
        expect(getPerformanceConfigStatus(gameRoot).video).toBeUndefined();
    });

    it('reports how many written values the game has changed since', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        const { video } = getPerformanceConfigStatus(gameRoot);
        expect(video!.total).toBeGreaterThan(0);
        expect(video!.applied).toBe(video!.total);

        writeFileSync(
            videoPath,
            readVideo().replace(/("setting\.r_citadel_shadow_quality"\t\t)"0"/, '$1"2"'),
            'utf-8'
        );
        expect(getPerformanceConfigStatus(gameRoot).video!.applied).toBe(video!.total - 1);
    });

    it('a reapply keeps a value changed in game, and Remove leaves it too', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        const edited = readVideo().replace(/("setting\.cpu_level"\t\t)"1"/, '$1"3"');
        writeFileSync(videoPath, edited, 'utf-8');

        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps', optIns: [] });
        expect(readVideo()).toBe(edited);
        const { video } = getPerformanceConfigStatus(gameRoot);
        expect(video!.applied).toBe(video!.total - 1);

        removePerformanceConfig(gameRoot);
        expect(readVideo()).toBe(VIDEO.replace(/("setting\.cpu_level"\t\t)"2"/, '$1"3"'));
    });

    it('switching to another config writes all of its video values, over ones changed in game', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        writeFileSync(videoPath, readVideo().replace(/("setting\.cpu_level"\t\t)"1"/, '$1"3"'), 'utf-8');

        applyPerformanceConfig(gameRoot, { presetId: 'optilock-max' });
        const { video } = getPerformanceConfigStatus(gameRoot);
        expect(video!.applied).toBe(video!.total);
        removePerformanceConfig(gameRoot);
        expect(readVideo()).toBe(VIDEO);
    });

    it('a number the game reformats does not survive a switch or Remove', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-ultra-potato', videoVariant: 'noShadows', allowDisplayOverrides: true });
        const gamma = () => /"setting\.r_fullscreen_gamma"\t\t"([^"]*)"/.exec(readVideo())?.[1];
        const shipped = gamma()!;
        writeFileSync(videoPath, readVideo().replace(`"${shipped}"`, `"${Number(shipped).toFixed(6)}"`), 'utf-8');

        applyPerformanceConfig(gameRoot, { presetId: 'optilock-ultra-potato', videoVariant: 'shadows' });
        expect(gamma()).not.toBe(Number(shipped).toFixed(6));
        removePerformanceConfig(gameRoot);
        expect(readVideo()).toBe(VIDEO);
    });

    it('putting changed values back still lets Remove restore the originals', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        const applied = readVideo();
        writeFileSync(videoPath, applied.replace(/("setting\.cpu_level"\t\t)"1"/, '$1"3"'), 'utf-8');

        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps', restoreVideo: true });
        expect(readVideo()).toBe(applied);
        removePerformanceConfig(gameRoot);
        expect(readVideo()).toBe(VIDEO);
    });

    it('an unreadable video.txt fails the apply without touching gameinfo.gi', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        const gameinfo = read();
        rmSync(videoPath);
        mkdirSync(videoPath);

        expect(applyPerformanceConfig(gameRoot, { presetId: 'optilock-max' }).state).toBe('error');
        expect(read()).toBe(gameinfo);
        expect(getPerformanceConfigStatus(gameRoot).appliedPresetId).toBe('optilock-fps');
    });

    it('a failed video.txt revert keeps the record so Remove can try again', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        const applied = readVideo();
        rmSync(videoPath);
        mkdirSync(videoPath);

        expect(removePerformanceConfig(gameRoot).state).toBe('error');
        rmSync(videoPath, { recursive: true });
        writeFileSync(videoPath, applied, 'utf-8');
        expect(removePerformanceConfig(gameRoot).state).toBe('not-applied');
        expect(readVideo()).toBe(VIDEO);
        expect(read()).toBe(STOCK);
    });

    it('reports the video settings of the release actually applied', () => {
        rmSync(videoPath);
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        expect(getPerformanceConfigStatus(gameRoot).videoAvailable).toBeGreaterThan(0);
        applyPerformanceConfig(gameRoot, { presetId: WITHOUT_VIDEO.id });
        expect(getPerformanceConfigStatus(gameRoot).videoAvailable).toBe(0);
    });

    it('a game update that wipes gameinfo.gi does not strand the video settings', () => {
        applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        const applied = readVideo();
        write(STOCK);
        expect(reapplyWipedPerformanceConfig(gameRoot).state).toBe('applied');
        expect(readVideo()).toBe(applied);

        write(STOCK);
        removePerformanceConfig(gameRoot);
        expect(readVideo()).toBe(VIDEO);
    });

    it('applies gameinfo.gi even when video.txt does not exist yet', () => {
        rmSync(videoPath);
        const result = applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
        expect(result.state).toBe('applied');
        expect(result.message).toContain('Video settings skipped');
        const status = getPerformanceConfigStatus(gameRoot);
        expect(status.video).toBeUndefined();
        expect(status.videoFileMissing).toBe(true);
    });

    // OptiLock Ultra Potato ships its video.txt with and without shadows.
    describe('variants', () => {
        const ULTRA = 'optilock-ultra-potato';
        const ultra = PRESETS.find((p) => p.id === ULTRA)!;
        const shadowQuality = () =>
            /"setting\.r_citadel_shadow_quality"\t\t"([^"]*)"/.exec(readVideo())?.[1];

        it('are listed only for a release that ships more than one video.txt', () => {
            expect(ultra.versions[0].videoVariants).toEqual(['noShadows', 'shadows']);
            const single = PRESETS.flatMap((p) => p.versions).filter((v) => v !== ultra.versions[0]);
            expect(single.every((v) => v.videoVariants === undefined)).toBe(true);
        });

        it('writes the default variant unless another is picked', () => {
            applyPerformanceConfig(gameRoot, { presetId: ULTRA });
            expect(shadowQuality()).toBe('-1');
            expect(getPerformanceConfigStatus(gameRoot).appliedVideoVariant).toBe('noShadows');
        });

        it('switching variant rewrites only video.txt, and Remove restores both files', () => {
            applyPerformanceConfig(gameRoot, { presetId: ULTRA });
            const gameinfoText = read();
            applyPerformanceConfig(gameRoot, { presetId: ULTRA, videoVariant: 'shadows' });
            expect(shadowQuality()).toBe('0');
            expect(read()).toBe(gameinfoText);
            expect(getPerformanceConfigStatus(gameRoot).appliedVideoVariant).toBe('shadows');

            removePerformanceConfig(gameRoot);
            expect(readVideo()).toBe(VIDEO);
            expect(read()).toBe(STOCK);
        });

        it('falls back to the default for a variant the release does not ship', () => {
            applyPerformanceConfig(gameRoot, { presetId: ULTRA, videoVariant: 'nope' });
            expect(shadowQuality()).toBe('-1');

            applyPerformanceConfig(gameRoot, {
                presetId: ULTRA,
                version: ultra.versions[1].version,
                videoVariant: 'shadows',
            });
            expect(shadowQuality()).toBe('-1');
            expect(getPerformanceConfigStatus(gameRoot).appliedVideoVariant).toBeUndefined();
        });

        it('a game update that wipes gameinfo.gi brings back the variant that was applied', () => {
            applyPerformanceConfig(gameRoot, { presetId: ULTRA, videoVariant: 'shadows' });
            const applied = readVideo();
            write(STOCK);
            expect(reapplyWipedPerformanceConfig(gameRoot).state).toBe('applied');
            expect(readVideo()).toBe(applied);
        });

        it('keeps the authored mip bias for an explicit texture-memory opt-in', () => {
            applyPerformanceConfig(gameRoot, { presetId: ULTRA, layers: { 'textures-memory': true } });
            expect(readVideo()).toContain('"setting.r_texture_stream_mip_bias"\t\t"8"');
        });

        // The generator needs the network, so its variant handling is checked
        // here against what it emitted: the manifest's declarations and pins.
        describe('generated from the pin manifest', () => {
            type Variant = { id: string; file: string; fileByRef?: Record<string, string>; sha256: Record<string, string | null> };
            const manifest = JSON.parse(
                readFileSync(join(__dirname, '../../../scripts/performance-presets.json'), 'utf-8')
            ) as { presets: Array<{ id: string; videoVariants?: Variant[] }> };
            const declared = manifest.presets.filter((p) => p.videoVariants);

            it('declares each variant file, default first, with every name it has had', () => {
                expect(declared.map((p) => p.id)).toContain(ULTRA);
                for (const entry of declared) {
                    expect(getFamily(entry.id).upstream.videoFiles).toEqual(
                        entry.videoVariants!.map((v) => ({
                            variant: v.id,
                            files: [...new Set([v.file, ...Object.values(v.fileByRef ?? {})])],
                        }))
                    );
                }
            });

            it('pins every bundled release to the manifest hash of each variant it ships', () => {
                for (const entry of declared) {
                    const [first, ...rest] = entry.videoVariants!;
                    for (const release of getFamily(entry.id).releases) {
                        expect(release.videoSha256).toBe(first.sha256[release.ref]);
                        expect((release.videoVariants ?? []).map((v) => [v.id, v.sha256])).toEqual(
                            rest.filter((v) => v.sha256[release.ref]).map((v) => [v.id, v.sha256[release.ref]])
                        );
                    }
                }
            });
        });
    });

    describe('Steam userdata video.txt', () => {
        /** A Steam account's Deadlock cfg folder holding video.txt, as the
         *  game creates it; `launched` stamps its machine_convars.vcfg. */
        function userdataVideo(account: string, launched: number): string {
            const cfg = join(h.steamRoot, 'userdata', account, '1422450', 'local', 'cfg');
            mkdirSync(cfg, { recursive: true });
            const convars = join(cfg, 'machine_convars.vcfg');
            writeFileSync(convars, '"config" {}', 'utf-8');
            utimesSync(convars, launched, launched);
            const path = join(cfg, 'video.txt');
            writeFileSync(path, VIDEO, 'utf-8');
            return path;
        }

        it('writes the userdata copy the game reads and leaves the game folder one alone', () => {
            const userdata = userdataVideo('111', 1000);
            applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
            expect(readFileSync(userdata, 'utf-8')).not.toBe(VIDEO);
            expect(readVideo()).toBe(VIDEO);
            const { video } = getPerformanceConfigStatus(gameRoot);
            expect(video!.applied).toBe(video!.total);

            removePerformanceConfig(gameRoot);
            expect(readFileSync(userdata, 'utf-8')).toBe(VIDEO);
        });

        it('picks the account that launched Deadlock last', () => {
            const older = userdataVideo('111', 1000);
            const newer = userdataVideo('222', 2000);
            applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
            expect(readFileSync(older, 'utf-8')).toBe(VIDEO);
            expect(readFileSync(newer, 'utf-8')).not.toBe(VIDEO);
        });

        it('writes the game folder copy while the account that launched last has none', () => {
            const other = userdataVideo('111', 1000);
            const cfg = join(h.steamRoot, 'userdata', '222', '1422450', 'local', 'cfg');
            mkdirSync(cfg, { recursive: true });
            const convars = join(cfg, 'machine_convars.vcfg');
            writeFileSync(convars, '"config" {}', 'utf-8');
            utimesSync(convars, 2000, 2000);

            applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
            expect(readVideo()).not.toBe(VIDEO);
            expect(readFileSync(other, 'utf-8')).toBe(VIDEO);
            expect(existsSync(join(cfg, 'video.txt'))).toBe(false);
        });

        it('moves the settings when the game starts reading the userdata copy', () => {
            applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
            const applied = readVideo();
            const userdata = userdataVideo('111', 1000);
            expect(getPerformanceConfigStatus(gameRoot).video!.applied).toBe(0);

            applyPerformanceConfig(gameRoot, { presetId: 'optilock-fps' });
            expect(readVideo()).toBe(VIDEO);
            expect(readFileSync(userdata, 'utf-8')).toBe(applied);
        });
    });
});

describe('global convar pins', () => {
    const PRESET = 'sqooky-default';
    const OTHER = 'optilock-fps';
    const OUTSIDE = 'grimoire_test_pin';
    // A key the preset injects, so its line carries the preset's value.
    const presetKey = () => getPreset(PRESET).convars.find(([key]) => !activeHas(STOCK, key))!;
    const pin = (key: string, value: string | null) => setPerformanceConvarOverride(gameRoot, key, value);
    const toggle = (key: string, on: boolean) => setPerformanceConvarOverrideEnabled(gameRoot, key, on);
    const valueIn = (text: string, key: string) =>
        new RegExp(`^\\s*${key}\\s+"([^"]*)"`, 'm').exec(text)?.[1];
    const banked = (presetId: string) => sidecar()?.overridesByPreset?.[presetId] ?? {};

    beforeEach(() => {
        applyPerformanceConfig(gameRoot, { presetId: PRESET });
    });

    it('writes a key outside the preset once, drops it when off or removed, and Remove restores the file', () => {
        expect(pin(OUTSIDE, '3').state).toBe('applied');
        expect(valueIn(read(), OUTSIDE)).toBe('3');
        expect(topLevelConvarCounts(read()).get(OUTSIDE)).toBe(1);

        toggle(OUTSIDE, false);
        expect(activeHas(read(), OUTSIDE)).toBe(false);
        expect(sidecar().pinnedConvars[OUTSIDE]).toEqual({ value: '3', enabled: false });

        toggle(OUTSIDE, true);
        pin(OUTSIDE, null);
        expect(activeHas(read(), OUTSIDE)).toBe(false);
        expect(sidecar().pinnedConvars).toBeUndefined();
        expect(banked(PRESET)).toEqual({});

        pin(OUTSIDE, '3');
        removePerformanceConfig(gameRoot);
        expect(read()).toBe(STOCK);
    });

    it('wins over a preset value, and turning it off brings the preset value back', () => {
        const [key, presetValue] = presetKey();
        pin(key, '7');
        expect(valueIn(read(), key)).toBe('7');
        expect(topLevelConvarCounts(read()).get(key)).toBe(1);
        toggle(key, false);
        expect(valueIn(read(), key)).toBe(presetValue);
    });

    it('never banks its own value as a per-preset edit', () => {
        const [key] = presetKey();
        pin(key, '7');
        applyPerformanceConfig(gameRoot, { presetId: PRESET });
        applyPerformanceConfig(gameRoot, { presetId: PRESET });
        expect(banked(PRESET)).toEqual({});
        pin(key, null);
        expect(banked(PRESET)).toEqual({});
    });

    it('keeps a banked per-preset edit underneath, so it comes back when the pin goes', () => {
        const [key, presetValue] = presetKey();
        write(read().replace(new RegExp(`^(\\s*${key}\\s+)"[^"]*"`, 'm'), '$1"99999"'));
        applyPerformanceConfig(gameRoot, { presetId: PRESET });
        expect(banked(PRESET)[`ConVars/${key}`]).toEqual({ value: '99999' });

        pin(key, '7');
        expect(valueIn(read(), key)).toBe('7');
        expect(banked(PRESET)[`ConVars/${key}`]).toEqual({ value: '99999' });

        toggle(key, false);
        expect(valueIn(read(), key)).toBe('99999');
        pin(key, null);
        expect(valueIn(read(), key)).toBe('99999');

        resetPerformanceConfigOverrides(gameRoot, { presetId: PRESET });
        expect(valueIn(read(), key)).toBe(presetValue);
    });

    it('keeps a hand edit made while the pin is off', () => {
        const [key] = presetKey();
        pin(key, '7');
        toggle(key, false);
        write(read().replace(new RegExp(`^(\\s*${key}\\s+)"[^"]*"`, 'm'), '$1"42"'));
        applyPerformanceConfig(gameRoot, { presetId: PRESET });
        expect(banked(PRESET)[`ConVars/${key}`]).toEqual({ value: '42' });
        expect(valueIn(read(), key)).toBe('42');
    });

    it('follows a preset switch, a game-update wipe and a Remove', () => {
        pin(OUTSIDE, '3');
        applyPerformanceConfig(gameRoot, { presetId: OTHER });
        expect(valueIn(read(), OUTSIDE)).toBe('3');

        write(STOCK);
        expect(reapplyWipedPerformanceConfig(gameRoot).state).toBe('applied');
        expect(valueIn(read(), OUTSIDE)).toBe('3');

        removePerformanceConfig(gameRoot);
        expect(read()).toBe(STOCK);
        expect(getPerformanceConfigStatus(gameRoot).pinnedConvars).toEqual({ [OUTSIDE]: { value: '3', enabled: true } });
        expect(removePerformanceConfig(gameRoot).state).toBe('not-applied');

        applyPerformanceConfig(gameRoot, { presetId: PRESET });
        expect(valueIn(read(), OUTSIDE)).toBe('3');
    });

    it('round-trips a CRLF file byte for byte', () => {
        write(STOCK_CRLF);
        applyPerformanceConfig(gameRoot, { presetId: PRESET });
        pin(OUTSIDE, '3');
        pin(presetKey()[0], '7');
        expect(read()).toContain('\r\n');
        removePerformanceConfig(gameRoot);
        expect(read()).toBe(STOCK_CRLF);
    });

    it('stores keys in lowercase, so a case variant replaces the pin instead of adding a line', () => {
        const [key] = presetKey();
        pin(key.toUpperCase(), '7');
        pin(key[0].toUpperCase() + key.slice(1), '8');
        expect(Object.keys(sidecar().pinnedConvars)).toEqual([key]);
        expect(topLevelConvarCounts(read()).get(key)).toBe(1);
        expect(valueIn(read(), key)).toBe('8');
    });

    it('refuses excluded keys in any case, and skips one a newer build excluded', () => {
        const before = read();
        for (const key of ['r_lightmap_size', 'R_LIGHTMAP_SIZE', 'sv_cheats', 'Host_Timescale']) {
            expect(pin(key, '1').state).toBe('error');
        }
        expect(read()).toBe(before);

        writeFileSync(
            sidecarPath,
            JSON.stringify({ ...sidecar(), pinnedConvars: { r_lightmap_size: { value: '0', enabled: true } } }),
            'utf-8'
        );
        applyPerformanceConfig(gameRoot, { presetId: PRESET });
        expect(activeHas(read(), 'r_lightmap_size')).toBe(false);
    });

    it('refuses block names and the keys nested inside them', () => {
        const before = read();
        for (const key of ['rate', 'max', 'min', 'default', 'speaker_config', 'voice_always_sample_mic', 'version']) {
            expect(pin(key, '5').state).toBe('error');
        }
        expect(read()).toBe(before);
    });

    it('refuses values that would break the line or the file', () => {
        const before = read();
        for (const value of ['', 'a\\', '{', '}', 'a"b', 'a // b', 'a\nb', 'a\tb', 'a\0b', 'a b']) {
            expect(pin(OUTSIDE, value).state).toBe('error');
        }
        expect(read()).toBe(before);
        expect(pin(OUTSIDE, '"0.5"').state).toBe('applied');
        expect(valueIn(read(), OUTSIDE)).toBe('0.5');
    });

    it('turns a pin back on when it is pinned again', () => {
        pin(OUTSIDE, '3');
        toggle(OUTSIDE, false);
        pin(OUTSIDE, '4');
        expect(sidecar().pinnedConvars[OUTSIDE]).toEqual({ value: '4', enabled: true });
        expect(valueIn(read(), OUTSIDE)).toBe('4');
    });

    it('does not treat object built-ins as pins', () => {
        expect(toggle('constructor', true).state).toBe('error');
        expect(pin('__proto__', '1').state).toBe('error');
    });

    it('needs an opt-in turned on before pinning it', () => {
        const preset = PRESETS.find((p) => p.optIn.some((control) => control.group !== 'devtools'))!;
        const key = preset.optIn.find((control) => control.group !== 'devtools')!.key;
        applyPerformanceConfig(gameRoot, { presetId: preset.id, optIns: [] });
        expect(pin(key, '1').state).toBe('error');
        applyPerformanceConfig(gameRoot, { presetId: preset.id, optIns: [key] });
        expect(pin(key, '1').state).toBe('applied');
        expect(valueIn(read(), key)).toBe('1');
    });

    it('keeps the opt-ins in the file when the sidecar is gone', () => {
        const preset = PRESETS.find((p) => p.optIn.some((control) => control.group !== 'devtools'))!;
        applyPerformanceConfig(gameRoot, { presetId: preset.id });
        const on = getPerformanceConfigStatus(gameRoot).appliedOptIns!;
        expect(on.length).toBeGreaterThan(0);
        rmSync(sidecarPath);

        expect(pin(OUTSIDE, '3').state).toBe('applied');
        for (const key of on) expect(activeHas(read(), key)).toBe(true);
        expect(getPerformanceConfigStatus(gameRoot).appliedOptIns).toEqual(on);
    });

    it('pins on the approved tracked release even after it leaves the cache', () => {
        const tracked = { ...getPreset(PRESET), version: '9.9-tracked' };
        try {
            setExtraPresetResolver((id, version) => (id === PRESET && version === 'latest' ? tracked : null));
            const review = previewPerformancePlan(gameRoot, { presetId: PRESET, version: 'latest' });
            expect(commitPerformancePlan(gameRoot, review.planId).state).toBe('applied');
            expect(read()).toContain(`v${tracked.version}`);

            setExtraPresetResolver(null);
            expect(pin(OUTSIDE, '3').state).toBe('applied');
            expect(valueIn(read(), OUTSIDE)).toBe('3');
            expect(read()).toContain(`v${tracked.version}`);
        } finally {
            setExtraPresetResolver(null);
        }
    });
});
