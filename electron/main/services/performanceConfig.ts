// Apply/remove one of the bundled performance presets by patching the user's
// gameinfo.gi in place (never replacing the file). Every change is tagged with
// an inline "grimoire-perf" marker so removal needs no external state: added
// lines are deleted, edited lines restore the recorded original value, and
// removed lines are uncommented. fixGameinfo (system.ts) only rewrites the
// SearchPaths block, so the two never fight over the same lines.
//
// Presets are generated from pinned upstream commits into
// performanceConfigData.ts (see scripts/gen-performance-presets.mjs). Switching
// preset reverses the applied one by its markers first, so the file always goes
// stock -> preset, never preset -> preset.
//
// Gameplay/visibility convars (enemy outlines, glows, FOV) are held out of the
// generated performance bodies so the UI can expose them individually. The
// creator's visibility/camera values are included by default; users can turn
// any of them off. Developer/testing controls remain explicit opt-ins.
//
// All patching runs on LF-normalized text and the file's original EOL style
// is restored on write: line-based regexes silently fail on CR-terminated
// lines otherwise (JS `.` does not match \r), which would inject duplicate
// convars with ambiguous engine precedence on Windows CRLF files.
//
// Presets whose upstream ships a video.txt also write its render settings into
// the user's video.txt (performanceVideo.ts). That half rides along with every
// apply and remove, but its undo record lives in the sidecar, not in markers.
import { createHash } from 'crypto';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { exactChoice } from '../../../src/lib/performanceSelection';
import { getGameinfoPath } from './deadlock';
import { assertSteamIdle } from './gameBuild';
import { applyVideo, getVideoPath, isVideoPath, revertVideo, videoApplied, type VideoState } from './performanceVideo';
import type {
    PerformanceConfigStatus,
    PerformanceConvarPins,
    PerformancePresetSummary,
} from '../../../src/types/electron';
import type {
    PerformanceHardwareProfile, PerformanceHistoryEntry, PerformanceOperation, PerformancePlanPreview,
    PerformancePlanRequest, PerformancePlanWarning, PerformancePolicyOptions, PerformanceUpstreamDiff,
} from '../../../src/types/performance';
import { keyExcluded, normalizeConvarValue, parseConfig, parseVideoConfig, type ConvarLayout } from './performancePresetGen';
import { currentHardwareProfile } from './performanceHardware';
import { classifyPerformanceOperation, operationId, validPerformanceValue } from './performancePolicy';
import {
    finalizePerformancePlan, performanceDigest, presetPlanSource, resolvePerformancePlan, sourceOperations,
    type PerformanceOverrides as Overrides, type PerformancePlanSource,
} from './performancePlan';
import {
    PerformanceHistory, readPerformanceFile, type ApprovedPerformancePlan, type PerformanceFileChange,
} from './performanceHistory';
import {
    CLASSIFICATION,
    DEFAULT_PRESET_ID,
    getPreset,
    hasVersion,
    PRESETS,
    type PerformancePreset,
    type SectionOp,
    type VideoVariant,
} from './performanceConfigData';

/** Resolves a preset at a version the bundle does not know. The track-latest
 *  path (performanceLatest.ts) registers one that reads its fetch cache, so a
 *  marker written by a track-latest apply still resolves to the exact
 *  definition that wrote the file; without that, harvesting would fall back to
 *  the bundled definition and treat the whole delta as drift. A hook rather
 *  than an import keeps this module free of electron so its tests stay plain. */
export type ExtraPresetResolver = (
    presetId: string,
    version: string | null | undefined
) => PerformancePreset | null;

let extraPresetResolver: ExtraPresetResolver | null = null;

export function setExtraPresetResolver(resolver: ExtraPresetResolver | null): void {
    extraPresetResolver = resolver;
}

/** Resolve a preset at a version: bundled releases first, then whatever the
 *  extra resolver knows (the track-latest cache), then the bundled fallback
 *  behavior getPreset already implements (newest release). The sentinel
 *  version 'latest' never names a bundled release, so it reaches the extra
 *  resolver and means "the newest fetched upstream release". */
function resolvePreset(
    presetId: string | null | undefined,
    version?: string | null
): PerformancePreset {
    const id = presetId ?? DEFAULT_PRESET_ID;
    // Installing a coupled module alone must not opt the player into a
    // performance preset. This empty base is never offered in the picker.
    if (id === 'complock-only') {
        const base = getPreset(DEFAULT_PRESET_ID);
        return {
            ...base, id, name: 'CompLock', author: 'HoppCX & jcStani', version: '1',
            upstream: { ...base.upstream, credit: 'HoppCX & jcStani', url: 'https://deadlockconfig.com/',
                commit: performanceDigest('complock-only'), license: 'CompLock' },
            sectionOps: [], convars: [], convarLayout: [], optIn: [], video: [],
        };
    }
    if (version && !hasVersion(id, version)) {
        const extra = extraPresetResolver?.(id, version);
        if (extra && extra.id === id) return extra;
    }
    return getPreset(presetId, version === 'latest' ? null : version);
}

const MARKER = 'grimoire-perf';
// The BEGIN marker is the authoritative record of what is in the file: which
// preset, which upstream version, and which upstream commit that version was
// generated from. The commit is what makes "is the body in this file the body I
// bundle today?" answerable, because these upstreams version in prose: a
// regenerated preset can carry the same version string and a different body.
// The `@commit` group is optional so markers written before it existed still
// parse; a missing commit reads as "cannot prove it matches".
const BEGIN_RE =
    /Grimoire Performance Config BEGIN \(preset=([\w-]+) v(.+?)(?: @([0-9a-f]{6,40}))?\)/;
const GAMEINFO_BACKUP_SUFFIX = '.grimoire-bak';
// Applied-state sidecar, stored next to gameinfo.gi (game updates replace
// gameinfo.gi but leave foreign files alone). Owned by the main process only,
// so a renderer settings save can never clobber it. Its presence without the
// in-file BEGIN marker is how we detect "a game update wiped the config".
// Deliberately NOT named gameinfo.*: system.ts's findGameinfoCandidates
// surfaces gameinfo.* files as restore candidates and this is not one.
// Besides wiped-detection it carries the user's overrides: hand edits to
// preset-managed lines, harvested on reapply and layered onto every apply,
// so power-user tweaks survive reapplies, preset updates, and game-update
// wipes. Markers always record stock values (never override values), so
// Remove restores the original file regardless of overrides.
const STATE_FILENAME = 'grimoire-performance.json';

/** Only main-process callers can supply operation sources or hardware. */
export interface ApplyOptions extends PerformancePlanRequest {
    hardware?: PerformanceHardwareProfile;
    additionalSources?: PerformancePlanSource[];
    resetPolicy?: boolean;
    /** Diff a bundled update even when a mutable checked release exists. */
    reviewBundled?: boolean;
}

/** The video.txt variant to write: the requested one when the release ships
 *  it, otherwise its default. Null for a release with one video.txt or none. */
function pickVideoVariant(preset: PerformancePreset, wanted: string | null | undefined): VideoVariant | null {
    const variants = preset.videoVariants;
    if (!variants?.length) return null;
    return variants.find((variant) => variant.id === wanted) ?? variants[0];
}

/** The convars a preset writes for a given opt-in selection: its performance
 *  body plus only the opted-in gameplay controls, in preset order. */
function selectedConvars(
    preset: PerformancePreset,
    optIns: string[] | undefined
): ReadonlyArray<readonly [string, string]> {
    if (!optIns?.length) return preset.convars;
    const enabled = new Set(optIns);
    const extra = preset.optIn
        .filter((control) => enabled.has(control.key))
        .map((control) => [control.key, control.value] as const);
    return extra.length ? [...preset.convars, ...extra] : preset.convars;
}

/** Creator-authored settings that form the default experience. Debug and
 *  hideout tooling is intentionally excluded: it is useful for config authors,
 *  but is not part of normal gameplay. */
function creatorDefaultOptIns(preset: PerformancePreset): string[] {
    return preset.optIn
        .filter((control) => control.group !== 'devtools')
        .map((control) => control.key);
}

function statePath(gameinfoPath: string): string {
    return join(dirname(gameinfoPath), STATE_FILENAME);
}

function backupPathFor(gameinfoPath: string): string {
    return `${gameinfoPath}${GAMEINFO_BACKUP_SUFFIX}`;
}

function hasConVars(text: string): boolean {
    const normalized = text.includes('\r\n') ? text.split('\r\n').join('\n') : text;
    return findSectionByPath(normalized, ['ConVars']) !== null;
}

// True when gameinfo.gi is too broken to patch (empty or missing its ConVars
// section, e.g. the user cleared it in the external editor) AND a Grimoire
// backup that is itself intact exists to restore from. Lets the UI offer a
// one-click recovery instead of dead-ending on the "no ConVars section"
// error. `content` is the raw live-file text (any EOL style). The backup is
// validated too: restoring an equally-broken backup would help no one.
function canRestoreBackup(gameinfoPath: string, content: string): boolean {
    if (hasConVars(content)) return false;
    try {
        return hasConVars(readFileSync(backupPathFor(gameinfoPath), 'utf-8'));
    } catch {
        return false; // no backup, or unreadable
    }
}

// ---------------------------------------------------------------------------
// gameinfo.gi text helpers. The file is Valve KV: sections are `Name {...}`,
// entries are `key "value"` (values quoted, keys usually bare), comments are
// `//`. All edits are line-based so untouched lines keep their exact bytes.
// ---------------------------------------------------------------------------

function stripComment(line: string): string {
    const idx = line.indexOf('//');
    return idx >= 0 ? line.slice(0, idx) : line;
}

// Match complete section paths. A bare section name must never select a
// same-named descendant, for example a nested block under FileSystem.
// Ignore braces in comments and strings and support a quoted GameInfo root.
function findSectionByPath(
    content: string,
    path: string[]
): { bodyStart: number; bodyEnd: number } | null {
    const wanted = path.map((segment) => segment.toLowerCase());
    if (wanted[0] !== 'gameinfo') wanted.unshift('gameinfo');
    const tokens = /\/\/[^\n]*|"(?:[^"\\]|\\.)*"|[{}]|[a-z_][\w.]*/gi;
    let name = '';
    let depth = 0;
    let matched = 0;
    let bodyStart = -1;
    let token: RegExpExecArray | null;
    while ((token = tokens.exec(content))) {
        const part = token[0];
        if (part.startsWith('//')) continue;
        if (part === '{') {
            if (depth === matched && wanted[depth] === name.toLowerCase()) {
                matched++;
                if (matched === wanted.length) bodyStart = tokens.lastIndex;
            }
            depth++;
        } else if (part === '}') {
            if (bodyStart >= 0 && depth === wanted.length) return { bodyStart, bodyEnd: token.index };
            if (--depth < 0) return null;
            matched = Math.min(matched, depth);
        } else {
            name = !depth && /^"gameinfo"$/i.test(part) ? 'gameinfo' : part;
            continue;
        }
        name = '';
    }
    return null;
}

// Indentation used by the section's first non-empty line, so injected lines
// match the file's existing style (tabs in the stock file, spaces in some
// community configs).
function detectIndent(body: string): string {
    for (const line of body.split('\n')) {
        const m = /^([ \t]+)\S/.exec(line);
        if (m) return m[1];
    }
    return '\t\t';
}

// Match `key "value"` (or bare-token value) at the start of an uncommented
// line. Returns the pieces needed to rewrite just the value.
function matchEntryLine(
    line: string,
    key: string
): { prefix: string; value: string; suffix: string } | null {
    const escaped = key.replaceAll('.', '\\.');
    const re = new RegExp(`^([ \\t]*"?${escaped}"?[ \\t]+)("[^"]*"|[^\\s/]+)(.*)$`, 'i');
    const m = re.exec(line);
    if (!m) return null;
    // Reject hits where the key only appears inside a comment.
    const beforeKey = stripComment(line);
    if (!new RegExp(`(^|[ \\t"])${escaped}([ \\t"]|$)`, 'i').test(beforeKey)) return null;
    return { prefix: m[1], value: m[2], suffix: m[3] };
}

// The key of an active `key "value"` entry line, or null.
function entryKey(line: string): string | null {
    const m = /^[ \t]*"?([A-Za-z_][\w.]*)"?[ \t]+("[^"]*"|[^\s/]+)/.exec(stripComment(line));
    return m ? m[1] : null;
}

const quote = (v: string) => `"${v.replace(/^"|"$/g, '')}"`;
const unquote = (v: string) => v.replace(/^"|"$/g, '');

// Current values of the active ConVars lines Grimoire manages (tagged with the
// marker), so Reapply can actually change every line reported here. Lines the
// user owns outside the block are left out on purpose.
function managedConvarValues(content: string): Record<string, string> {
    const range = findSectionByPath(content, ['ConVars']);
    if (!range) return {};
    const values: Record<string, string> = {};
    for (const raw of content.slice(range.bodyStart, range.bodyEnd).split('\n')) {
        const line = raw.replace(/\r$/, '');
        if (!line.includes(`// ${MARKER}`)) continue;
        const key = entryKey(line);
        const entry = key ? matchEntryLine(line, key) : null;
        if (key && entry) values[key.toLowerCase()] = unquote(entry.value);
    }
    return values;
}

type ActiveConvarsResult =
    | { kind: 'ok'; convars: Map<string, string> }
    | { kind: 'unsupported' }
    | { kind: 'missing-or-invalid' };

/** Read the active top-level ConVars map without treating comments as settings.
 * Distinguishes unsupported-but-valid Valve KV grammar (duplicate keys, #base,
 * conditionals) from a missing or damaged ConVars section so recovery never
 * misclassifies a working manual file as corrupt. */
function activeConvars(content: string): ActiveConvarsResult {
    const tokens = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|[{}]|[^\s{}"/]+(?:\/(?![/*])[^\s{}"/]*)*/g;
    let depth = 0;
    let sectionDepth = -1;
    let end = 0;
    let previous: string | null = null;
    let key: string | null = null;
    const parents: string[] = [];
    let result: Map<string, string> | null = null;
    for (const token of content.matchAll(tokens)) {
        if (content.slice(end, token.index).trim()) return { kind: 'missing-or-invalid' };
        const raw = token[0];
        end = token.index + raw.length;
        if (raw.startsWith('//') || raw.startsWith('/*')) continue;
        if (raw === '#base' || raw === '#include') return { kind: 'unsupported' };
        if (raw === '{') {
            if (sectionDepth >= 0) {
                if (key === null) return { kind: 'missing-or-invalid' };
                parents.push(key);
                key = null;
            }
            if (depth === 1 && previous?.toLowerCase() === 'convars') {
                if (result) return { kind: 'unsupported' };
                result = new Map();
                sectionDepth = depth + 1;
            }
            depth++;
            previous = null;
        } else if (raw === '}') {
            if (sectionDepth >= 0) {
                if (key !== null) return { kind: 'missing-or-invalid' };
                if (sectionDepth === depth) sectionDepth = -1;
                else parents.pop();
            }
            if (--depth < 0) return { kind: 'missing-or-invalid' };
            previous = null;
        } else {
            const value = unquote(raw);
            if (sectionDepth >= 0 && result) {
                if (raw.startsWith('[')) return { kind: 'unsupported' };
                if (key === null) {
                    key = value.toLowerCase();
                } else {
                    const path = [...parents, key].join('/');
                    if (result.has(path)) return { kind: 'unsupported' };
                    result.set(path, value);
                    key = null;
                }
            }
            previous = value;
        }
    }
    if (depth !== 0 || content.slice(end).trim() || !result) {
        return { kind: 'missing-or-invalid' };
    }
    return { kind: 'ok', convars: result };
}

function sameConvars(a: Map<string, string>, b: Map<string, string>): boolean {
    return a.size === b.size && [...a].every(([key, value]) => b.has(key) &&
        normalizeConvarValue(b.get(key)!) === normalizeConvarValue(value));
}

function unmarkedPerformanceStatus(
    deadlockPath: string,
    gameinfoPath: string,
    content: string,
    live: Map<string, string> | null,
    sidecar: AppliedState
): PerformanceConfigStatus | null {
    let baseline: Map<string, string> | null = null;
    try {
        const parsed = activeConvars(readFileSync(backupPathFor(gameinfoPath), 'utf-8'));
        if (parsed.kind === 'ok') baseline = parsed.convars;
    } catch {
        // The recovery snapshot is best-effort, even on normal installations.
    }
    // Missing metadata does not say what happened. Only offer recovery when
    // the active settings match the known pre-apply snapshot AND the section
    // can actually be patched by reapply.
    if (live && baseline && sameConvars(live, baseline) && hasConVars(content)) return null;

    const approved = approvedFor(deadlockPath, sidecar, sidecar.presetId);
    const preset = approved?.preset ?? definitionFor(deadlockPath, sidecar, sidecar.presetId, sidecar.version);
    const plan = approved?.plan ?? resolvePerformancePlan({
        sources: [presetPlanSource(preset, sidecar.optIns ?? [])],
        hardware: currentHardwareProfile(deadlockPath),
        overrides: allOverrides(sidecar)[sidecar.presetId],
        pinnedConvars: sidecar.pinnedConvars,
    });
    const expected = new Map(plan.effectiveConvars.map(([key, value]) => [key.toLowerCase(), value]));
    const hasBaselineDiff = !!baseline && [...expected].some(([key, value]) => baseline.get(key) !== value);
    const matches = !!live && !!baseline && preset.id === sidecar.presetId &&
        preset.version === sidecar.version && expected.size > 0 && hasBaselineDiff &&
        [...expected].every(([key, value]) => live.has(key) && normalizeConvarValue(live.get(key)!) === normalizeConvarValue(value));

    return {
        ...status('unmanaged', matches
            ? 'The saved preset’s ConVars are still present, but are no longer managed by Grimoire.'
            : 'The saved preset cannot be verified from gameinfo.gi. Grimoire left the file unchanged.'),
        unmanagedConvarsMatch: matches,
        ...(sidecar.pinnedConvars ? { pinnedConvars: sidecar.pinnedConvars } : {}),
    };
}

// ---------------------------------------------------------------------------
// Overrides: harvest hand edits so they survive reapply and wipes
// ---------------------------------------------------------------------------

/** What the file's own BEGIN marker records about the applied preset. `commit`
 *  is null on markers written before it was recorded. */
interface AppliedMarker {
    version: string;
    commit: string | null;
}

function readMarker(match: RegExpExecArray): AppliedMarker {
    return { version: match[2], commit: match[3] ?? null };
}

/** Is the body in the file the body this build generates for that preset?
 *  A marker with no commit cannot prove it, so it counts as "no". */
function isCurrentDefinition(preset: PerformancePreset, marker: AppliedMarker): boolean {
    if (marker.version !== preset.version) return false;
    return marker.commit !== null && preset.upstream.commit.startsWith(marker.commit);
}

// Bare key -> preset value + override key. null marks a bare key that appears
// more than once in the preset (ambiguous: harvesting it could attribute a
// value to the wrong section, so we skip it). Remove-type ops carry no value
// and are not overridable.
//
// Opt-in controls are indexed too, even when the user has not enabled them.
// They are keys this preset owns, and the alternative is worse: an opted-in
// convar in a file whose sidecar is missing or stale (hand-copied gameinfo,
// deleted sidecar) would look like a convar the user added by hand and get
// banked as a permanent override, surviving the user opting back out.
function presetKeyIndex(
    preset: PerformancePreset,
    convars: ReadonlyArray<readonly [string, string]>,
    components: readonly PerformancePlanSource[]
): Map<string, { okey: string; value: string } | null> {
    const idx = new Map<string, { okey: string; value: string } | null>();
    // An enabled opt-in arrives twice (from convars and from preset.optIn)
    // under the same override key; only a key shared by different entries is
    // ambiguous.
    const put = (bare: string, okey: string, value: string) => {
        const key = bare.toLowerCase();
        const prev = idx.get(key);
        if (prev === undefined || prev?.okey.toLowerCase() === okey.toLowerCase()) idx.set(key, { okey, value });
        else idx.set(key, null);
    };
    for (const [key, value] of convars) put(key, `ConVars/${key}`, value);
    for (const control of preset.optIn) put(control.key, `ConVars/${control.key}`, control.value);
    for (const op of preset.sectionOps) {
        if (!op.remove) put(op.key, `${op.path.join('/')}/${op.key}`, op.value!);
    }
    // Harvest against the complete source stack that wrote the file.
    // Otherwise removing a component would bank its settings as user edits.
    for (const op of components.flatMap(sourceOperations)) {
        if (op.path[0] !== 'video.txt' && op.value !== undefined) put(op.key, operationId(op), op.value);
    }
    return idx;
}

// Read the user's deviations out of an applied file (LF-normalized): edits to
// marker-tagged lines, commented-out or deleted preset convars, and the
// user's own convars added inside the marked block. Runs on every reapply, so
// the result is a complete snapshot (reverting a line back to the preset
// value drops its override). Deletions are only detected for ConVars block
// keys: a missing section-op key usually means a game update restructured
// the section, not user intent.
//
// `marker` is what the file's own BEGIN line says was written. When it does not
// match the preset we bundle today, the body on disk was written by a DIFFERENT
// definition of this same preset (a Grimoire update moved it), and most of what
// this function reads stops meaning what it says:
//
//   - a value that differs from the preset value may just be a value the bump
//     changed, not a value the user typed
//   - a marker-added key the preset no longer lists is a key the bump dropped,
//     not a convar the user added
//   - a preset key with no line in the file is a key the bump added, not a line
//     the user deleted
//
// Inferring user intent across that gap pinned stale upstream values forever,
// suppressed every key the new version added, and (worst) re-applied gameplay
// convars the creator-setting split keeps individually controllable. So when
// the definition has moved, only the unambiguous signal counts: a marker line
// the user commented out. Overrides banked while the definitions matched are
// untouched; the caller still layers them.
//
// `rulesMoved` is the milder case: same upstream release, but Grimoire's
// classification changed since the file was written (a key excluded or
// un-excluded, an opt-in moved). Values on the lines we wrote still mean what
// they say; only absence stops proving a deletion.
function harvestOverrides(
    content: string,
    preset: PerformancePreset,
    convars: ReadonlyArray<readonly [string, string]>,
    marker: AppliedMarker | null,
    rulesMoved: boolean,
    components: readonly PerformancePlanSource[]
): Overrides {
    const idx = presetKeyIndex(preset, convars, components);
    const overrides: Overrides = {};
    const addedToken = `// ${MARKER} added`;
    const wasRe = new RegExp(`^(.*?) // ${MARKER} was ("[^"]*"|\\S+)\\s*$`);
    // The file was written by a different definition of this preset, so value
    // and absence inferences are not attributable to the user.
    const drift = marker !== null && !isCurrentDefinition(preset, marker);

    for (const line of content.split('\n')) {
        const addedAt = line.indexOf(addedToken);
        if (addedAt >= 0) {
            const body = line.slice(0, addedAt);
            const isCommented = /^[ \t]*\/\//.test(body);
            const active = isCommented ? body.replace(/^[ \t]*\/\/[ \t]*/, '') : body;
            const key = entryKey(active);
            if (!key) continue;
            const entry = matchEntryLine(active, key);
            const managed = idx.get(key.toLowerCase());
            if (managed === null) continue; // ambiguous bare key
            if (!managed) {
                // Not in the preset: the user's own convar inside our block,
                // unless the preset definition moved under us (see above), or
                // it is a key Grimoire never writes, left by a build that
                // wrote it before the key was excluded (r_lightmap_size).
                if (!drift && !isCommented && entry && !keyExcluded(key, CLASSIFICATION)) {
                    overrides[`ConVars/${key}`] = { value: unquote(entry.value) };
                }
                continue;
            }
            if (isCommented) overrides[managed.okey] = { omit: true };
            else if (!drift && entry && normalizeConvarValue(unquote(entry.value)) !== normalizeConvarValue(managed.value)) {
                overrides[managed.okey] = { value: unquote(entry.value) };
            }
            continue;
        }
        const was = wasRe.exec(line);
        if (was && !drift) {
            const key = entryKey(was[1]);
            const entry = key ? matchEntryLine(was[1], key) : null;
            const managed = key ? idx.get(key.toLowerCase()) : null;
            if (managed && entry && normalizeConvarValue(unquote(entry.value)) !== normalizeConvarValue(managed.value)) {
                overrides[managed.okey] = { value: unquote(entry.value) };
            }
        }
    }

    // Deleted preset convars: every applied convar key is present after an
    // apply (edited in place or injected), so one with no active entry left in
    // the ConVars section was removed by the user. Absence proves nothing once
    // the preset definition or the rules have moved.
    const convarRange = drift || rulesMoved ? null : findSectionByPath(content, ['ConVars']);
    if (convarRange) {
        const activeKeys = new Set(
            content
                .slice(convarRange.bodyStart, convarRange.bodyEnd)
                .split('\n')
                .map((line) => entryKey(line)?.toLowerCase())
                .filter(Boolean)
        );
        for (const [key] of convars) {
            if (!activeKeys.has(key.toLowerCase())) overrides[`ConVars/${key}`] = { omit: true };
        }
    }
    return overrides;
}

// ---------------------------------------------------------------------------
// video.txt
// ---------------------------------------------------------------------------

/** What an apply wrote into video.txt, and which video.txt that was. */
type VideoRecord = VideoState & { path: string };

/** Simulate the full move, including reverting a previous Steam account.
 *  No file is written until the gameinfo and sidecar are ready too. */
function planVideo(
    deadlockPath: string,
    previous: VideoRecord | null,
    settings: ReadonlyArray<readonly [string, string]>,
    restore: boolean,
    unavailable: Map<string, PerformancePlanWarning>
): { state: VideoRecord | null; files: PerformanceFileChange[]; note: string } {
    const files: PerformanceFileChange[] = [];
    const path = getVideoPath(deadlockPath);
    if (previous && (previous.path !== path || !settings.length)) {
        if (!isVideoPath(deadlockPath, previous.path)) throw new Error('PERFORMANCE_INVALID_TARGET');
        const before = readPerformanceFile(previous.path);
        if (before !== null) files.push({ path: previous.path, before, after: revertVideo(before, previous) });
        previous = null;
    }
    if (!settings.length) return { state: null, files, note: '' };
    const before = readPerformanceFile(path);
    const result = before === null ? null : applyVideo(before, settings, previous, restore);
    if (!result?.ok) {
        for (const [key] of settings) unavailable.set('video.txt/' + key, result ? 'videoInvalid' : 'videoMissing');
        return { state: previous, files, note: ' Video settings skipped.' };
    }
    files.push({ path, before, after: result.text });
    const actual = new Map(parseVideoConfig(result.text));
    for (const [key, value] of settings) {
        if (!actual.has(key) || normalizeConvarValue(actual.get(key)!) !== normalizeConvarValue(value)) {
            unavailable.set('video.txt/' + key, 'videoEdited');
        }
    }
    return { state: { ...result.state, path }, files, note: '' };
}

/** Values written to a video.txt the game no longer reads count as not
 *  applied, so the card offers to put them back (into the one it reads). */
function videoStatus(
    deadlockPath: string,
    state: VideoRecord | undefined
): PerformanceConfigStatus['video'] {
    if (!state || !isVideoPath(deadlockPath, state.path)) return undefined;
    const total = Object.keys(state.written).length;
    if (state.path !== getVideoPath(deadlockPath)) return { applied: 0, total };
    try {
        return { applied: videoApplied(readFileSync(state.path, 'utf-8'), state), total };
    } catch {
        return { applied: 0, total };
    }
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

// A tracked release can contain arbitrary prose. Keep it on one comment
// line and out of the marker and brace grammars used to undo the patch.
function safeNote(note: string): boolean {
    return !!note && !note.includes('\0') && !/[\r\n\u2028\u2029{}]|grimoire-perf|Grimoire Performance Config/i.test(note);
}

function authorNotes(indent: string, notes: string[]): string[] {
    return notes.filter(safeNote).map((note) => `${indent}// ${note} [${MARKER}]`);
}

// Apply one op inside its section: edit existing entries in place (tagging
// the original value), or insert a new tagged line after the opening brace.
// Every active occurrence is edited, not just the first: some files (e.g. a
// manually installed OptimizationLock config) carry duplicate keys, and
// leaving one at a different value would reintroduce the engine-precedence
// ambiguity the edit-in-place strategy exists to avoid. Returns the updated
// content, or null when the section doesn't exist (a game update may
// restructure the file; we skip rather than guess).
function applyOp(content: string, op: SectionOp, notes: string[] = []): string | null {
    const range = findSectionByPath(content, op.path);
    if (!range) return null;

    const body = content.slice(range.bodyStart, range.bodyEnd);
    const lines = body.split('\n');

    let edited = false;
    let depth = 0;
    for (let i = 0; i < lines.length; i++) {
        // An op on GameInfo must never rewrite similarly named entries
        // further down, especially Game in FileSystem/SearchPaths.
        const line = stripComment(lines[i]).replace(/"[^"]*"/g, '');
        const nested = depth > 0;
        depth += (line.match(/{/g)?.length ?? 0) - (line.match(/}/g)?.length ?? 0);
        if (nested || depth > 0) continue;
        const entry = matchEntryLine(lines[i], op.key);
        if (!entry) continue;
        if (op.remove) {
            const indent = /^[ \t]*/.exec(lines[i])![0];
            lines[i] = `${indent}// ${MARKER} removed: ${lines[i].trim()}`;
        } else {
            lines[i] = `${entry.prefix}${quote(op.value!)}${entry.suffix} // ${MARKER} was ${entry.value}`;
            // Leave the user's own inline comment and spacing in the undo record.
            if (!edited && notes.length) {
                const indent = /^[ \t]*/.exec(entry.prefix)![0];
                lines[i] = [...authorNotes(indent, notes), lines[i]].join('\n');
            }
        }
        edited = true;
    }
    if (edited) {
        return content.slice(0, range.bodyStart) + lines.join('\n') + content.slice(range.bodyEnd);
    }

    if (op.remove) return content; // nothing to remove; engine default already active
    const indent = detectIndent(body);
    const added = `\n${indent}${op.key} ${quote(op.value!)} // ${MARKER} added`;
    return content.slice(0, range.bodyStart) + added + content.slice(range.bodyStart);
}

interface PreparedApply {
    plan: PerformancePlanPreview;
    files: PerformanceFileChange[];
    approval: ApprovedPerformancePlan;
    result: PerformanceConfigStatus;
}

function approvedFor(
    deadlockPath: string,
    sidecar: AppliedState | null,
    id: string,
    version?: string | null
): ApprovedPerformancePlan | null {
    if (!sidecar?.approvedDigest || sidecar.presetId !== id || (version && sidecar.version !== version)) return null;
    const approval = new PerformanceHistory(deadlockPath).approved(sidecar.approvedDigest);
    if (approval.preset.id !== id || approval.preset.version !== sidecar.version) {
        throw new Error('PERFORMANCE_DAMAGED_SNAPSHOT');
    }
    return approval;
}

function definitionFor(
    deadlockPath: string,
    sidecar: AppliedState | null,
    id: string,
    version: string,
    content?: string
): PerformancePreset {
    const candidate = approvedFor(deadlockPath, sidecar, id, version)?.preset ??
        new PerformanceHistory(deadlockPath).legacySource(id, version) ?? resolvePreset(id, version);
    // A prose version can identify different commits. Before approvals
    // existed, the file's markers may be the only surviving source.
    const marker = content && !sidecar?.approvedDigest ? BEGIN_RE.exec(content) : null;
    if (content && marker && marker[1] === id && marker[2] === version &&
        candidate.id === id && !isCurrentDefinition(candidate, readMarker(marker))) {
        return legacyPresetFromMarkers(content, sidecar);
    }
    return candidate;
}

export function preserveLegacyPerformanceRevision(deadlockPath: string, preset: PerformancePreset): void {
    const history = new PerformanceHistory(deadlockPath);
    history.recover();
    const gameinfo = getGameinfoPath(deadlockPath);
    const sidecar = readAppliedState(gameinfo);
    if (sidecar?.approvedDigest || sidecar?.removed || history.legacySource(preset.id, preset.version)) return;
    const match = BEGIN_RE.exec(readPerformanceFile(gameinfo) ?? '');
    const installed = match
        ? match[1] === preset.id && isCurrentDefinition(preset, readMarker(match))
        : sidecar?.presetId === preset.id && sidecar.version === preset.version;
    if (installed) history.saveLegacySource(preset);
}

function policyFrom(opts: ApplyOptions, previous?: PerformancePolicyOptions): PerformancePolicyOptions {
    const layers = { ...(!opts.replaceLayers && previous?.layers), ...opts.layers };
    if (opts.resetPolicy && layers['textures-memory'] === true) delete layers['textures-memory'];
    return {
        safetyShield: opts.safetyShield ?? previous?.safetyShield ?? true,
        allowDisplayOverrides: opts.allowDisplayOverrides ?? previous?.allowDisplayOverrides ?? false,
        layers,
        allowedKeys: opts.allowedKeys ?? previous?.allowedKeys ?? [],
    };
}

/** The legacy apply sentinel follows an existing approval. A checked
 *  candidate can replace it only via preview and commit. */
function prepareApply(
    deadlockPath: string,
    opts: ApplyOptions,
    reviewLatest: boolean,
    replay?: AppliedState,
    readOnly = false
): PreparedApply | PerformanceConfigStatus {
    const gameinfoPath = getGameinfoPath(deadlockPath);
    const history = new PerformanceHistory(deadlockPath);
    if (readOnly) {
        if (existsSync(history.pending)) throw new Error('PERFORMANCE_RECOVERY_REQUIRED');
    } else history.recover();
    if (!replay && existsSync(history.suspended)) throw new Error('PERFORMANCE_SUSPENDED');
    if (!existsSync(gameinfoPath)) {
        return status('error', 'gameinfo.gi not found. Configure your Deadlock path first.');
    }
    const original = readFileSync(gameinfoPath, 'utf-8');
    const crlf = original.includes('\r\n');
    let content = crlf ? original.split('\r\n').join('\n') : original;
    const sidecarText = readPerformanceFile(statePath(gameinfoPath));
    const sidecar = parseAppliedState(sidecarText);
    const saved = allOverrides(replay ?? sidecar);
    const applied = BEGIN_RE.exec(content);
    const id = opts.presetId ?? applied?.[1] ?? DEFAULT_PRESET_ID;
    const same = !!replay || ((applied?.[1] ?? sidecar?.presetId) === id && !sidecar?.removed);
    const approved = same ? approvedFor(deadlockPath, replay ?? sidecar, id) : null;
    const activeVersion = same ? (replay?.version ?? approved?.preset.version ?? applied?.[2] ?? sidecar?.version) : null;
    const reviewing = reviewLatest && (opts.version === 'latest' || opts.reviewBundled === true);
    const useActive = !reviewing && same && (!opts.version || opts.version === 'latest' || opts.version === activeVersion);
    const priorApproval = applied ? approvedFor(deadlockPath, sidecar, applied[1], applied[2]) : null;
    const appliedPreset = applied ? priorApproval?.preset ??
        definitionFor(deadlockPath, sidecar, applied[1], applied[2], content) : null;
    const checked = reviewing ? opts.reviewBundled ? getPreset(id) : extraPresetResolver?.(id, 'latest') : null;
    if (reviewing && checked?.id !== id) throw new Error('PERFORMANCE_SOURCE_MISSING');
    if (same && !reviewing && !useActive && !hasVersion(id, opts.version)) throw new Error('PERFORMANCE_SOURCE_MISSING');
    const preset = checked ?? (useActive && activeVersion
        ? approved?.preset ?? (!replay ? appliedPreset : null) ??
            history.legacySource(id, activeVersion) ?? resolvePreset(id, activeVersion)
        : resolvePreset(id, opts.version));
    if (useActive && activeVersion && (applied || opts.version) && preset.version !== activeVersion) throw new Error('PERFORMANCE_SOURCE_MISSING');
    if (!/^[\w-]+$/.test(preset.id) || !/^[\w.+/-]+$/.test(preset.version) ||
        !/^[a-f0-9]{6,64}$/i.test(preset.upstream.commit)) throw new Error('PERFORMANCE_INVALID_SOURCE');
    const policy = policyFrom(opts, approved?.policy);
    const activeApproval = priorApproval ?? (sidecar && !sidecar.removed
        ? approvedFor(deadlockPath, sidecar, sidecar.presetId)
        : replay && existsSync(history.suspended) ? approved : null);
    const activeModules = activeApproval?.additionalSources.filter(source => source.kind === 'complock') ?? [];
    const additionalSources = opts.additionalSources ?? (replay
        ? [...(approved?.additionalSources.filter(source => source.kind !== 'complock') ?? []), ...activeModules]
        : approved?.additionalSources ?? activeModules);
    const optIns = (opts.optIns ?? (same && sidecar ? sidecar.optIns ?? [] : creatorDefaultOptIns(preset)))
        .filter((key) => preset.optIn.some((control) => control.key === key));
    const videoVariant = pickVideoVariant(preset, opts.videoVariant === undefined && reviewLatest && same
        ? sidecar?.videoVariant : opts.videoVariant);
    const hardware = opts.hardware ?? currentHardwareProfile(deadlockPath);
    const switching = appliedPreset !== null && appliedPreset.id !== preset.id;

    // Hand edits are harvested against the preset that is actually in the
    // file (its keys and values are the ones on disk) and banked under that
    // preset's id. What we then layer on is the incoming preset's own
    // saved overrides: a value the user chose for one preset is rarely the
    // right value for a differently-tuned one.
    //
    // The marker is passed too: if it does not describe the definition we
    // bundle for that preset today, the file's body predates a Grimoire
    // update and only its unambiguous signals can be read (see
    // harvestOverrides).
    if (!replay && applied && appliedPreset && !opts.resetOverrides) {
        const appliedOptIns = sidecar?.optIns ?? [];
        // A toggled-off opt-in has no line in the file, so the harvest
        // cannot see its banked value. Hold it so toggling back on restores it.
        // A key an enabled pin wrote shows the pin's value, not the user's
        // per-preset one, so hold that too and never bank the pin's value.
        const offKeys = new Set(
            appliedPreset.optIn
                .filter((control) => !appliedOptIns.includes(control.key))
                .map((control) => control.key.toLowerCase())
        );
        const pinnedKeys = new Set(
            Object.entries(sidecar?.pinnedConvars ?? {})
                .filter(([, pin]) => pin.enabled)
                .map(([key]) => key.toLowerCase())
        );
        // Policy and disabled layers deliberately leave no line. Keep
        // any underlying user edit, but never harvest that absence.
        const withheld = new Set([...(sidecar?.policyWithheld ?? []), ...(sidecar?.layerOmissions ?? [])]
            .map((id) => id.toLowerCase()));
        const held = Object.fromEntries(
            Object.entries(saved[appliedPreset.id] ?? {}).filter(([okey]) => {
                if (withheld.has(okey.toLowerCase())) return true;
                if (!okey.startsWith('ConVars/')) return false;
                const key = okey.slice('ConVars/'.length).toLowerCase();
                return offKeys.has(key) || pinnedKeys.has(key);
            })
        );
        const harvested = Object.fromEntries(
            Object.entries(
                harvestOverrides(
                    content,
                    appliedPreset,
                    selectedConvars(appliedPreset, appliedOptIns),
                    readMarker(applied),
                    // Without the sidecar a missing line could have been held
                    // by policy. Only marked edits are unambiguous.
                    sidecar?.classification !== CLASSIFICATION_HASH,
                    priorApproval?.additionalSources ?? []
                )
            ).filter(([okey]) => !withheld.has(okey.toLowerCase()) &&
                !(okey.startsWith('ConVars/') && pinnedKeys.has(okey.slice('ConVars/'.length).toLowerCase())))
        );
        saved[appliedPreset.id] = { ...held, ...harvested };
    }
    // Per-preset hand edits, then the enabled global pins on top. An off
    // pin writes nothing, so the per-preset value or the preset's own
    // value shows through.
    let perPresetOverrides: Overrides = {};
    if (!opts?.resetOverrides) {
        perPresetOverrides = saved[preset.id] ?? {};
    } else {
        delete saved[preset.id];
    }

    const pins: PerformanceConvarPins = { ...((replay ?? sidecar)?.pinnedConvars ?? {}) };
    if (opts?.pinnedUpdates) {
        const nested = nestedConvarNames(original);
        for (const [raw, update] of Object.entries(opts.pinnedUpdates)) {
            const key = raw.trim().toLowerCase();
            if (!/^[a-z_][\w.]*$/.test(key) || key === '__proto__' || nested.has(key) ||
                (update.value != null && !validPerformanceValue(update.value))) {
                throw new Error('PERFORMANCE_INVALID_PIN');
            }
            const current = Object.hasOwn(pins, key) ? pins[key] : undefined;
            if (update.value === null) {
                delete pins[key];
                continue;
            }
            const value = update.value ?? current?.value;
            if (value === undefined) continue;
            pins[key] = {
                value,
                enabled: update.enabled ?? current?.enabled ?? true,
            };
        }
    }

    const sources = [presetPlanSource(preset, optIns, videoVariant?.video), ...additionalSources];
    const plan = resolvePerformancePlan({
        ...policy, sources, hardware, overrides: perPresetOverrides, pinnedConvars: pins,
    });
    // The same warnings must travel with engine, module and upstream reviews.
    if (opts.resetOverrides) plan.warnings.push('resetOverrides');
    if (opts.restoreVideo) plan.warnings.push('restoreVideo');
    const unavailable = new Map<string, PerformancePlanWarning>();
    if (applied || (replay && existsSync(history.suspended))) content = removeMarkers(content);
    for (const op of plan.effectiveSectionOps) {
        const next = applyOp(content, op);
        if (next === null || (op.remove && next === content)) unavailable.set(operationId(op), 'missingSection');
        else content = next;
    }

    // ConVars: edit keys that already exist (stock entries) in place, and
    // inject the rest as one marked block right after `ConVars {`, the
    // insertion point these configs' own instructions use. Never both:
    // a duplicate convar would have ambiguous engine precedence.
    let convarRange = findSectionByPath(content, ['ConVars']);
    if (!convarRange) {
        const restorable = canRestoreBackup(gameinfoPath, original);
        const how = restorable
            ? 'Restore the Grimoire backup below, or verify game files in Steam, then try again.'
            : 'Verify game files in Steam and try again.';
        return status('error', `gameinfo.gi has no ConVars section. ${how}`, 0, restorable);
    }
    const existing = content.slice(convarRange.bodyStart, convarRange.bodyEnd).split('\n');
    const existingKeys = new Set(existing.map((line) => entryKey(line)?.toLowerCase()).filter(Boolean));
    // Hand-installed presets may already have the author's comments.
    const localNotes = new Set(existing.filter((line) => line.includes('//'))
        .map((line) => line.slice(line.indexOf('//') + 2).trim()));
    // Reunite enabled opt-ins with their original sections. Layout may
    // order and annotate a setting, never introduce a key or a value.
    const values = new Map(plan.effectiveConvars);
    const layout = new Map<string, ConvarLayout>();
    for (const row of preset.convarLayout ?? []) {
        if (!values.has(row.key)) continue;
        const before = row.before?.filter((note) => !localNotes.has(note)) ?? [];
        layout.set(row.key, { ...row, before });
    }
    const toInject: Array<readonly [string, string]> = [];
    for (const key of new Set([...layout.keys(), ...values.keys()])) {
        const effective = values.get(key)!;
        if (existingKeys.has(key.toLowerCase())) {
            const row = layout.get(key);
            const notes = [...(row?.before ?? [])];
            if (row?.inline && !localNotes.has(row.inline)) notes.push(row.inline);
            content = applyOp(content, { path: ['ConVars'], key, value: effective }, notes)!;
        } else {
            toInject.push([key, effective]);
        }
    }
    convarRange = findSectionByPath(content, ['ConVars'])!;
    const indent = detectIndent(content.slice(convarRange.bodyStart, convarRange.bodyEnd));
    const width = toInject.length ? Math.max(...toInject.map(([k]) => k.length)) + 1 : 0;
    const optInNote = optIns.length
        ? `${indent}// Includes ${optIns.length} creator gameplay setting${optIns.length === 1 ? '' : 's'} [${MARKER}]`
        : null;
    const block = [
        `${indent}// ==== Grimoire Performance Config BEGIN (preset=${preset.id} v${preset.version} @${preset.upstream.commit.slice(0, 12)}) ====`,
        `${indent}// ${preset.name}: values from ${preset.upstream.credit} (${preset.upstream.license}) [${MARKER}]`,
        `${indent}// ${preset.upstream.url} @ ${preset.upstream.commit.slice(0, 12)} [${MARKER}]`,
        ...(optInNote ? [optInNote] : []),
        `${indent}// remove or change preset via Grimoire Settings [${MARKER}]`,
        ...toInject.flatMap(([k, v]) => {
            const row = layout.get(k);
            const note = row?.inline && safeNote(row.inline) ? ` // ${row.inline}` : '';
            return [
                ...authorNotes(indent, row?.before ?? []),
                `${indent}${k.padEnd(width)}${quote(v)}${note} // ${MARKER} added`,
            ];
        }),
        `${indent}// ==== Grimoire Performance Config END ====`,
    ].join('\n');
    // Insert after the rest of the `ConVars {` line, not immediately after
    // the brace. Some configs leave trailing whitespace there ("\t{\t "),
    // and splicing at the brace would carry those characters onto our END
    // marker line, which Remove deletes whole: the round-trip would then
    // silently drop them. Only skip past whitespace, so a file that opens
    // the block and starts an entry on the same line still splices safely.
    const lineEnd = content.indexOf('\n', convarRange.bodyStart);
    const tail =
        lineEnd >= 0 && !content.slice(convarRange.bodyStart, lineEnd).trim()
            ? lineEnd
            : convarRange.bodyStart;
    content = content.slice(0, tail) + '\n' + block + content.slice(tail);

    // Sanity: line-based edits must never unbalance the file.
    if (braceCount(content) !== braceCount(original)) {
        return status('error', 'Patch produced an unbalanced gameinfo.gi; no changes were written.');
    }

    const finalText = crlf ? content.split('\n').join('\r\n') : content;
    saved[preset.id] = perPresetOverrides;
    const newLook = !!sidecar?.video &&
        (sidecar.presetId !== preset.id || (sidecar.videoVariant ?? null) !== (videoVariant?.id ?? null));
    const video = planVideo(deadlockPath, sidecar?.video ?? null, plan.effectiveVideo,
        opts.restoreVideo === true || newLook, unavailable);
    const files: PerformanceFileChange[] = [
        { path: gameinfoPath, before: original, after: finalText }, ...video.files,
    ];
    const activeVideo = getVideoPath(deadlockPath);
    const videoInput = files.find((f) => f.path === activeVideo);
    // Include even a missing or unparseable video.txt in the revision so
    // a change of Steam account cannot redirect a pending commit.
    const fileDigest = performanceDigest([
        files, sidecarText, activeVideo, videoInput ? videoInput.before : readPerformanceFile(activeVideo),
        policy, pins, optIns, videoVariant?.id, additionalSources,
    ]);
    const preview = finalizePerformancePlan(plan, unavailable, fileDigest);
    const { sourceDigest, effectiveConvars, effectiveSectionOps, effectiveVideo } = preview;
    const approval: ApprovedPerformancePlan = {
        preset, additionalSources, policy,
        plan: { sourceDigest, effectiveConvars, effectiveSectionOps, effectiveVideo },
    };
    const after = serializeAppliedState({
        presetId: preset.id,
        version: preset.version,
        contentHash: sha256(finalText),
        approvedDigest: performanceDigest(approval),
        policyWithheld: preview.heldBack.map((held) => held.id),
        layerOmissions: preview.skipped.filter((e) => e.reason === 'disabled' || e.reason === 'dependency').map((e) => e.id),
        optIns,
        overridesByPreset: saved,
        pinnedConvars: pins,
        video: video.state,
        videoVariant: videoVariant?.id ?? null,
    });
    files.push({ path: statePath(gameinfoPath), before: sidecarText, after });
    const kept = Object.keys(perPresetOverrides).length;
    const switchNote = switching ? ' Replaced ' + appliedPreset.name + '.' : '';
    const keptNote = kept ? ` Kept ${kept} of your override${kept === 1 ? '' : 's'}.` : '';
    const result = status('applied', preset.name + ' v' + preset.version + ' applied.' + switchNote + keptNote + video.note,
        kept, false, preset);
    // Two previews can have identical live operations but different dormant
    // overrides. Bind the id to the exact serialized sidecar as well.
    return { plan: { ...preview, planId: performanceDigest([preview.planId, after]) }, files, approval, result };
}

function writePrepared(
    deadlockPath: string,
    prepared: PreparedApply,
    action: 'apply' | 'repair' | 'restore' = 'apply'
): PerformanceConfigStatus {
    const { files, approval, result } = prepared;
    assertSteamIdle(deadlockPath);
    assertCoupledSettings(prepared.plan);
    const gameinfo = files[0];
    if (gameinfo.before && hasConVars(gameinfo.before)) {
        try {
            writeFileSync(backupPathFor(gameinfo.path), withoutManagedEdits(gameinfo.before), { flag: 'wx' });
        } catch { /* Shared, one-time pre-Grimoire recovery copy. */ }
    }
    const changeId = new PerformanceHistory(deadlockPath).record(files, {
        action, presetId: approval.preset.id, version: approval.preset.version, approvedDigest: performanceDigest(approval),
    }, approval);
    return { ...result, changeId };
}

function assertCoupledSettings(plan: PerformancePlanPreview) {
    if (plan.blockers?.includes('clothConflict')) throw new Error('COMPLOCK_CLOTH_CONFLICT');
}

export function approvedPerformanceSetup(deadlockPath: string) {
    const state = readAppliedState(getGameinfoPath(deadlockPath));
    const approval = state && !state.removed ? approvedFor(deadlockPath, state, state.presetId) : null;
    return {
        presetId: state && !state.removed ? state.presetId : undefined, version: state?.version,
        revision: approval?.preset.upstream.commit, optIns: state?.optIns ?? [],
        policy: approval?.policy, pins: state?.pinnedConvars ?? {}, videoVariant: state?.videoVariant,
        additionalSources: approval?.additionalSources ?? [],
    };
}

/** Do not register a commit token for a third-party setup. The recipient
 * reviews individual choices and can then ask for a normal local plan. */
export function reviewSharedPerformanceSetup(deadlockPath: string, opts: ApplyOptions) {
    const result = prepareApply(deadlockPath, {
        ...opts, resetPolicy: true, safetyShield: true, allowDisplayOverrides: false, allowedKeys: [],
    }, false, undefined, true);
    if (!('plan' in result)) throw new Error('PERFORMANCE_IMPORT_UNAVAILABLE');
    return result.plan;
}

/** Return a dry run. The caller must bind its ID and publish the record
 * together with the reviewed artifacts under the mod mutation lock. */
export function prepareModulePerformance(deadlockPath: string, modules: PerformancePlanSource[], choices?: PerformancePlanRequest) {
    const current = approvedPerformanceSetup(deadlockPath);
    const additionalSources = [...current.additionalSources.filter(s => s.kind !== 'complock'), ...modules];
    if (!choices && performanceDigest(additionalSources) === performanceDigest(current.additionalSources)) return;
    const presetId = choices?.presetId ?? current.presetId ??
        BEGIN_RE.exec(readFileSync(getGameinfoPath(deadlockPath), 'utf8'))?.[1] ?? 'complock-only';
    const last = presetId === 'complock-only' && !additionalSources.length;
    const prepared = prepareApply(deadlockPath, {
        videoVariant: current.videoVariant, ...choices, presetId, additionalSources,
    }, false, undefined, true);
    if (!('plan' in prepared)) throw new Error('COMPLOCK_CONFIG_INVALID');
    const history = new PerformanceHistory(deadlockPath);
    const backup = backupPathFor(getGameinfoPath(deadlockPath));
    const before = prepared.files[0].before;
    return {
        preview: prepared.plan,
        backup: before && !existsSync(backup) && !last
            ? { path: backup, before: null, after: withoutManagedEdits(before) }
            : undefined,
        record: () => {
            // A dry run must explain the conflict before any approval or write.
            assertCoupledSettings(prepared.plan);
            if (last) return history.prepareRecord(removalFiles(deadlockPath), {
                action: 'remove', presetId: null, version: null, approvedDigest: null,
            });
            return history.prepareRecord(prepared.files, {
                action: 'apply', presetId, version: prepared.approval.preset.version,
                approvedDigest: performanceDigest(prepared.approval),
            }, prepared.approval);
        },
    };
}

const pendingPlans = new Map<string, { deadlockPath: string; opts: ApplyOptions }>();

export function previewPerformancePlan(deadlockPath: string | null, opts: ApplyOptions = {}): PerformancePlanPreview {
    if (!deadlockPath) throw new Error('PERFORMANCE_PATH_MISSING');
    const prepared = prepareApply(deadlockPath, opts, true);
    if (!('plan' in prepared)) throw new Error(prepared.message);
    const { plan } = prepared;
    pendingPlans.set(plan.planId, { deadlockPath, opts: structuredClone(opts) });
    if (pendingPlans.size > 24) pendingPlans.delete(pendingPlans.keys().next().value!);
    return plan;
}

/** Keep the reviewed release (including a bundled-only update), layer edits
 * and consent. Reject a changed source before deriving a fresh commit token. */
export function previewExactPerformancePlan(deadlockPath: string | null, planId: string): PerformancePlanPreview {
    const pending = pendingPlans.get(planId);
    if (!deadlockPath || pending?.deadlockPath !== deadlockPath) throw new Error('PERFORMANCE_PLAN_STALE');
    const reviewed = prepareApply(deadlockPath, pending.opts, true);
    if (!('plan' in reviewed) || reviewed.plan.planId !== planId) throw new Error('PERFORMANCE_PLAN_STALE');
    assertCoupledSettings(reviewed.plan);
    return previewPerformancePlan(deadlockPath, exactChoice(pending.opts, reviewed.plan.heldBack));
}

/** The renderer sends only the plan id. Re-read all input files and resolve
 *  the same source again before admitting any bytes to the journal. */
export function commitPerformancePlan(deadlockPath: string | null, planId: string): PerformanceConfigStatus {
    const pending = pendingPlans.get(planId);
    pendingPlans.delete(planId);
    if (!deadlockPath || pending?.deadlockPath !== deadlockPath) return status('error', 'PERFORMANCE_PLAN_STALE');
    try {
        const next = prepareApply(deadlockPath, pending.opts, true);
        if (!('plan' in next) || next.plan.planId !== planId) return status('error', 'PERFORMANCE_PLAN_STALE');
        return writePrepared(deadlockPath, next);
    } catch (err) {
        return status('error', String(err));
    }
}

export function applyPerformanceConfig(
    deadlockPath: string | null,
    opts: ApplyOptions = {}
): PerformanceConfigStatus {
    if (!deadlockPath) return status('error', 'Deadlock path not configured.');
    try {
        const prepared = prepareApply(deadlockPath, opts, false);
        return 'plan' in prepared ? writePrepared(deadlockPath, prepared) : prepared;
    } catch (err) {
        return status('error', String(err));
    }
}

/** Reapply the pure preset, discarding the user's saved overrides. */
export function resetPerformanceConfigOverrides(
    deadlockPath: string | null,
    opts?: Omit<ApplyOptions, 'resetOverrides'>
): PerformanceConfigStatus {
    return applyPerformanceConfig(deadlockPath, { ...opts, resetOverrides: true });
}

/**
 * Pin one convar for every preset, or remove it with `value === null`.
 * Reapplies immediately; the pin follows later applies and preset switches.
 *
 * Uses the file's own preset/version/opt-ins, so pinning cannot move the
 * user to a newer release.
 */
export function setPerformanceConvarOverride(
    deadlockPath: string | null,
    key: string,
    value: string | null
): PerformanceConfigStatus {
    const current = getPerformanceConfigStatus(deadlockPath);
    if (current.state !== 'applied' || !current.appliedPresetId) {
        return status('error', 'Apply a performance config before pinning a value.');
    }
    const base = reapplyOptions(deadlockPath!, current);
    if (typeof base === 'string') return status('error', base);

    // Convar names are case-insensitive in game, and every ConVars key in
    // gameinfo.gi is lowercase, so a pin is too. Otherwise `Fps_Max` would sit
    // next to the preset's `fps_max` as a duplicate line.
    const normalized = key.trim().replace(/^ConVars\//, '').toLowerCase();
    if (!/^[a-z_][\w.]*$/.test(normalized) || normalized === '__proto__') {
        return { ...status('error', 'Invalid convar name.'), errorKey: 'pinInvalid' };
    }
    if (keyExcluded(normalized, CLASSIFICATION)) {
        return { ...status('error', `Cannot pin protected convar ${normalized}.`), errorKey: 'pinProtected' };
    }
    if (value !== null && nestedConvarNames(readFileSync(getGameinfoPath(deadlockPath!), 'utf-8')).has(normalized)) {
        return { ...status('error', `Cannot pin nested convar ${normalized}.`), errorKey: 'pinProtected' };
    }

    const isOptIn = current.appliedRelease?.optIn.some((control) => control.key === normalized) ??
        getPreset(current.appliedPresetId, current.appliedVersion).optIn.some((control) => control.key === normalized);
    if (value !== null && isOptIn && !base.optIns.includes(normalized)) {
        return { ...status('error', `Enable ${normalized} before pinning it.`), errorKey: 'pinGameplay' };
    }

    const raw = value === null ? null : value.trim();
    const pinned =
        raw !== null && raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')
            ? raw.slice(1, -1)
            : raw;
    if (pinned !== null && !validPerformanceValue(pinned)) {
        return { ...status('error', 'Invalid convar value.'), errorKey: 'pinInvalid' };
    }

    return applyPerformanceConfig(deadlockPath, {
        ...base,
        pinnedUpdates: { [normalized]: pinned === null ? { value: null } : { value: pinned, enabled: true } },
    });
}

/** Switch a global pin on or off without losing its value. Turning it off
 *  brings back the per-preset value, or the preset's own one. */
export function setPerformanceConvarOverrideEnabled(
    deadlockPath: string | null,
    key: string,
    enabled: boolean
): PerformanceConfigStatus {
    const current = getPerformanceConfigStatus(deadlockPath);
    if (current.state !== 'applied' || !current.appliedPresetId) {
        return status('error', 'Apply a performance config before changing a pin.');
    }
    const base = reapplyOptions(deadlockPath!, current);
    if (typeof base === 'string') return status('error', base);

    const normalized = key.trim().replace(/^ConVars\//, '').toLowerCase();
    if (!Object.hasOwn(current.pinnedConvars ?? {}, normalized)) {
        return status('error', `${normalized} is not pinned.`);
    }

    return applyPerformanceConfig(deadlockPath, { ...base, pinnedUpdates: { [normalized]: { enabled } } });
}

/** What a pin change reapplies with: exactly the preset, release, opt-ins and
 *  video.txt variant already in the file. A string is the reason it can't. */
function reapplyOptions(
    deadlockPath: string,
    current: PerformanceConfigStatus
): Required<Pick<ApplyOptions, 'presetId' | 'version' | 'optIns' | 'videoVariant'>> | string {
    const presetId = current.appliedPresetId!;
    const version = current.appliedVersion!;
    const gameinfoPath = getGameinfoPath(deadlockPath);
    const sidecar = readAppliedState(gameinfoPath);
    const content = readFileSync(gameinfoPath, 'utf-8');
    const preset = definitionFor(deadlockPath, sidecar, presetId, version, content);
    // A pre-history installation may no longer have its original body.
    if (preset.version !== version) {
        return `${preset.name} v${version} is no longer available. Apply the config again, then change the pin.`;
    }
    // Without a sidecar the file is the only record of which opt-ins are on.
    const managed = sidecar ? null : managedConvarValues(content.replace(/\r\n/g, '\n'));
    const optIns = sidecar
        ? (sidecar.optIns ?? [])
        : preset.optIn.map((control) => control.key).filter((key) => managed![key.toLowerCase()] !== undefined);
    return { presetId, version, optIns, videoVariant: current.appliedVideoVariant ?? null };
}

/** Names inside ConVars that are not plain top-level values: nested blocks
 *  like `rate { min max }` and the keys inside them. Pinning one would inject
 *  a stray line or rewrite every nested `max`. */
function nestedConvarNames(text: string): Set<string> {
    const content = text.replace(/\r\n/g, '\n');
    const range = findSectionByPath(content, ['ConVars']);
    const names = new Set<string>();
    if (!range) return names;
    let depth = 0;
    for (const raw of content.slice(range.bodyStart, range.bodyEnd).split('\n')) {
        const line = stripComment(raw);
        const bare = /^[ \t]*"?([A-Za-z_][\w.]*)"?[ \t]*\{?[ \t]*$/.exec(line);
        if (depth === 0 && bare) names.add(bare[1].toLowerCase());
        if (depth > 0) {
            const key = entryKey(line);
            if (key) names.add(key.toLowerCase());
        }
        for (const ch of line) {
            if (ch === '{') depth++;
            else if (ch === '}') depth--;
        }
    }
    return names;
}

function braceCount(content: string): number {
    let n = 0;
    for (const ch of content) if (ch === '{' || ch === '}') n++;
    return n;
}

// ---------------------------------------------------------------------------
// Remove
// ---------------------------------------------------------------------------

// Reverse every marked line. Input and output are LF-normalized.
function removeMarkers(content: string): string {
    const wasRe = new RegExp(`^(.*?) // ${MARKER} was ("[^"]*"|\\S+)\\s*$`);
    const removedRe = new RegExp(`^([ \\t]*)// ${MARKER} removed: (.*)$`);
    const out: string[] = [];
    for (const line of content.split('\n')) {
        // Block header/footer + injected entries: drop the line entirely.
        // Only lines Grimoire wrote carry these exact markers, so a manually
        // installed OptimizationLock config (full of "OptimizationLock"
        // comments of its own) is never touched.
        if (
            line.includes(`// ${MARKER} added`) ||
            line.includes(`[${MARKER}]`) ||
            /Grimoire Performance Config (BEGIN|END)/.test(line)
        ) {
            continue;
        }
        // Edited stock entry: restore the recorded original value.
        const was = wasRe.exec(line);
        if (was) {
            const key = entryKey(was[1]);
            const entry = key ? matchEntryLine(was[1], key) : null;
            if (entry) {
                out.push(`${entry.prefix}${was[2]}${entry.suffix}`);
                continue;
            }
        }
        // Commented-out stock entry: bring the original line back.
        const removed = removedRe.exec(line);
        if (removed) {
            out.push(`${removed[1]}${removed[2]}`);
            continue;
        }
        out.push(line);
    }
    return out.join('\n');
}

function withoutManagedEdits(text: string): string {
    const restored = removeMarkers(text.replace(/\r\n/g, '\n'));
    return text.includes('\r\n') ? restored.replace(/\n/g, '\r\n') : restored;
}

/** Stage removal from the current bytes, retaining global pins. A wipe may
 *  have removed gameinfo markers while leaving the managed video half. */
function removalFiles(deadlockPath: string): PerformanceFileChange[] {
    const path = getGameinfoPath(deadlockPath);
    const before = readFileSync(path, 'utf8');
    const sidecar = readPerformanceFile(statePath(path));
    const saved = parseAppliedState(sidecar);
    const files: PerformanceFileChange[] = [{ path, before, after: withoutManagedEdits(before) }];
    if (saved?.video) files.push(...planVideo(deadlockPath, saved.video, [], false, new Map()).files);
    const keep = saved?.pinnedConvars && Object.keys(saved.pinnedConvars).length;
    files.push({
        path: statePath(path), before: sidecar,
        after: keep ? JSON.stringify({
            presetId: saved.presetId, version: saved.version, removed: true, pinnedConvars: saved.pinnedConvars,
        }) : null,
    });
    return files;
}

export function removePerformanceConfig(deadlockPath: string | null): PerformanceConfigStatus {
    if (!deadlockPath) return status('error', 'Deadlock path not configured.');
    try {
        const history = new PerformanceHistory(deadlockPath);
        history.recover();
        const modules = approvedPerformanceSetup(deadlockPath).additionalSources.filter(s => s.kind === 'complock');
        if (modules.length) return applyPerformanceConfig(deadlockPath, { presetId: 'complock-only', additionalSources: modules });
        history.record(removalFiles(deadlockPath), {
            action: 'remove', presetId: null, version: null, approvedDigest: null,
        });
        return status('not-applied', 'Performance config removed; stock values restored.');
    } catch (err) {
        return status('error', 'Failed to remove performance config: ' + err);
    }
}

/** Put back what a game update wiped: the preset, release and optional
 *  settings the sidecar recorded, not whatever the Settings card has selected
 *  now. Anything other than a patchable wipe is returned untouched. */
export function reapplyWipedPerformanceConfig(deadlockPath: string | null): PerformanceConfigStatus {
    const current = getPerformanceConfigStatus(deadlockPath);
    if (current.state !== 'wiped' || current.canRestoreBackup) return current;
    const sidecar = readAppliedState(getGameinfoPath(deadlockPath!))!;
    return applyPerformanceConfig(deadlockPath, {
        presetId: sidecar.presetId,
        version: sidecar.version,
        // The sidecar drops an empty list, so absent means "all off", not
        // "creator defaults".
        optIns: sidecar.optIns ?? [],
        videoVariant: sidecar.videoVariant,
    });
}

/** Restore gameinfo.gi from the Grimoire backup (.grimoire-bak), the pristine
 *  pre-apply copy shared with fixGameinfo. Recovery for an emptied or corrupt
 *  file the preset can no longer patch; after restoring, Apply runs normally.
 *  The applied-state sidecar is left intact so the user's saved overrides
 *  re-layer on the next apply. Refuses when no backup exists. */
export function restorePerformanceConfigBackup(
    deadlockPath: string | null
): PerformanceConfigStatus {
    if (!deadlockPath) return status('error', 'Deadlock path not configured.');
    const gameinfoPath = getGameinfoPath(deadlockPath);
    const backupPath = backupPathFor(gameinfoPath);
    if (!existsSync(backupPath)) {
        return status(
            'error',
            'No Grimoire backup of gameinfo.gi to restore. Verify game files in Steam instead.'
        );
    }
    try {
        const history = new PerformanceHistory(deadlockPath);
        history.recover();
        const backup = withoutManagedEdits(readFileSync(backupPath, 'utf-8'));
        if (!hasConVars(backup)) throw new Error('PERFORMANCE_INVALID_BACKUP');
        history.record([{ path: gameinfoPath, before: readPerformanceFile(gameinfoPath), after: backup }],
            { action: 'backup', presetId: null, version: null, approvedDigest: null });
        // Markers are gone (the backup predates any apply) but the sidecar
        // stays, so this reads back as a clean "wiped" state: Reapply re-adds
        // the preset and folds the saved overrides back in.
        const sidecar = readAppliedState(gameinfoPath);
        const savedOverrides = Object.keys(
            allOverrides(sidecar)[sidecar?.presetId ?? DEFAULT_PRESET_ID] ?? {}
        ).length;
        const note = savedOverrides
            ? ` Your ${savedOverrides} saved override${savedOverrides === 1 ? '' : 's'} will be restored on reapply.`
            : '';
        return status(
            'wiped',
            `Restored gameinfo.gi from the Grimoire backup. Reapply to re-add the performance config.${note}`,
            savedOverrides
        );
    } catch (err) {
        return status('error', `Failed to restore gameinfo.gi backup: ${err}`);
    }
}

function managedOperations(content: string): PerformanceOperation[] {
    const operations: PerformanceOperation[] = [];
    const active = parseConfig(content).entries;
    for (const { path, key, value, managed } of active.values()) {
        if (managed) operations.push({ path: path.length ? path : ['GameInfo'], key, value });
    }
    if (content.includes('// grimoire-perf removed:')) {
        for (const [id, { path, key }] of parseConfig(withoutManagedEdits(content)).entries) {
            if (!active.has(id)) operations.push({ path: path.length ? path : ['GameInfo'], key, remove: true });
        }
    }
    return operations;
}

/** A legacy commit may have been evicted before this version of Grimoire
 *  was installed. Rebuild the tagged subset from disk without writing.
 *  Never substitute today's upstream body or claim unmarked local edits. */
function legacyPresetFromMarkers(content: string, state: AppliedState | null): PerformancePreset {
    const match = BEGIN_RE.exec(content);
    if (!match || !PRESETS.some((p) => p.id === match[1])) throw new Error('PERFORMANCE_SOURCE_MISSING');
    const [, id, version, commit] = match;
    const base = getPreset(id);
    const sections: PerformanceOperation[] = [];
    const convars: Array<[string, string]> = [];
    const optIn: PerformancePreset['optIn'] = [];
    for (const op of managedOperations(content)) {
        if (op.path.length !== 1 || op.path[0].toLowerCase() !== 'convars') {
            sections.push(op);
            continue;
        }
        if (op.value === undefined || state?.pinnedConvars?.[op.key]?.enabled) continue;
        const control = CLASSIFICATION.optInKeys.find((c) => c.key === op.key);
        if (control) optIn.push({ key: op.key, value: op.value, group: control.group as typeof optIn[number]['group'] });
        else convars.push([op.key, op.value]);
    }
    const video = Object.entries(state?.video?.written ?? {});
    return {
        id, version, tier: base.tier, name: base.name, author: base.author,
        upstream: { ...base.upstream, ref: version, commit: commit ?? performanceDigest(content).slice(0, 40) },
        tracked: true, sectionOps: sections, convars, optIn, video,
    };
}

function recoverLegacySource(deadlockPath: string, content: string, state: AppliedState | null): AppliedState {
    const preset = legacyPresetFromMarkers(content, state);
    new PerformanceHistory(deadlockPath).saveLegacySource(preset);
    return { ...state, presetId: preset.id, version: preset.version, optIns: preset.optIn.map((item) => item.key) };
}

/** Inspect tagged values, including old writes that are no longer part of
 *  the current generator output. Never claim an unrelated manual setting. */
function managedRisks(
    deadlockPath: string, content: string, state: AppliedState | null, tracked = false,
    targets: Pick<PerformanceFileChange, 'path' | 'after'>[] = []
) {
    const operations = managedOperations(content);
    if (state?.video && isVideoPath(deadlockPath, state.video.path)) {
        try {
            const target = targets.find((file) => file.path === state.video!.path);
            const values = new Map(parseVideoConfig(target ? target.after ?? '' : readFileSync(state.video.path, 'utf8')));
            for (const [key, value] of Object.entries(state.video.written)) {
                const live = values.get(key);
                if (live !== undefined && normalizeConvarValue(live) === normalizeConvarValue(value)) {
                    operations.push({ path: ['video.txt'], key, value });
                }
            }
        } catch { /* videoStatus reports an inaccessible file separately. */ }
    }
    const hardware = currentHardwareProfile(deadlockPath);
    return operations.map((op) => classifyPerformanceOperation(op, hardware, {}, tracked)).filter((e) => e !== null);
}

export function repairPerformanceWithShield(deadlockPath: string | null): PerformanceConfigStatus {
    const current = getPerformanceConfigStatus(deadlockPath);
    if (!deadlockPath || current.state !== 'applied') return current;
    try {
        if (!current.appliedRelease && !current.approvedDigest) {
            const path = getGameinfoPath(deadlockPath);
            recoverLegacySource(deadlockPath, readFileSync(path, 'utf8'), readAppliedState(path));
        }
        const options = reapplyOptions(deadlockPath, current);
        if (typeof options === 'string') return status('error', 'PERFORMANCE_SOURCE_MISSING');
        const prepared = prepareApply(deadlockPath, {
            ...options, safetyShield: true, allowDisplayOverrides: false,
            allowedKeys: [], resetPolicy: true,
        }, false);
        return 'plan' in prepared ? writePrepared(deadlockPath, prepared, 'repair') : prepared;
    } catch (err) {
        return status('error', String(err));
    }
}

export function getPerformanceUpstreamDiff(
    deadlockPath: string | null, presetId: string, bundledOnly = false, draft?: PerformancePlanRequest
): PerformanceUpstreamDiff {
    if (!deadlockPath) throw new Error('PERFORMANCE_PATH_MISSING');
    new PerformanceHistory(deadlockPath).recover();
    const gameinfo = getGameinfoPath(deadlockPath);
    const state = readAppliedState(gameinfo);
    const content = readPerformanceFile(gameinfo) ?? '';
    const marker = BEGIN_RE.exec(content);
    const same = marker ? marker[1] === presetId : state?.presetId === presetId && !state.removed;
    const current = same ? definitionFor(deadlockPath, state, presetId, marker?.[2] ?? state!.version, content) : getPreset(presetId);
    if (draft?.presetId && draft.presetId !== presetId) throw new Error('PERFORMANCE_STALE_PLAN');
    const checked = bundledOnly ? null : extraPresetResolver?.(presetId, 'latest');
    const latest = checked ?? (bundledOnly || (same && hasVersion(presetId, current.version)) ? getPreset(presetId) : null);
    const diff: PerformanceUpstreamDiff = {
        hasUpdate: false, currentVersion: current.version, latestVersion: latest?.version ?? null,
        addedCount: 0, changedCount: 0, removedCount: 0, riskHighlights: [], preview: null,
    };
    if (!latest || latest.id !== presetId || current.id !== presetId) return diff;
    // Compare full source operations, including inactive controls. Do not
    // conflate keys removed upstream with local pins or Shield decisions.
    const collect = (preset: PerformancePreset) => {
        const source = presetPlanSource(preset, preset.optIn.map((c) => c.key),
            pickVideoVariant(preset, same ? state?.videoVariant : null)?.video);
        const values = new Map(sourceOperations(source).map((op) => [
            operationId(op).toLowerCase(), op.remove ? null : normalizeConvarValue(op.value ?? ''),
        ]));
        for (const item of source.withheld ?? []) {
            values.set((item.where + '/' + item.key).toLowerCase(), normalizeConvarValue(item.value ?? ''));
        }
        return values;
    };
    const before = collect(current);
    const after = collect(latest);
    for (const [id, value] of after) {
        if (!before.has(id)) diff.addedCount++;
        else if (before.get(id) !== value) diff.changedCount++;
    }
    for (const id of before.keys()) if (!after.has(id)) diff.removedCount++;
    diff.hasUpdate = !!(diff.addedCount || diff.changedCount || diff.removedCount ||
        current.version !== latest.version || current.upstream.commit !== latest.upstream.commit);
    if (diff.hasUpdate) {
        diff.preview = previewPerformancePlan(deadlockPath, {
            optIns: same ? state?.optIns ?? [] : [], videoVariant: same ? state?.videoVariant : null,
            ...draft, presetId, version: 'latest', reviewBundled: !checked,
            resetPolicy: true, safetyShield: true, allowDisplayOverrides: false, allowedKeys: [],
        });
        diff.riskHighlights = diff.preview.heldBack.filter(({ id }) => {
            const key = id.toLowerCase();
            return !before.has(key) || before.get(key) !== after.get(key);
        });
    }
    return diff;
}

export function getPerformanceHistory(deadlockPath: string | null): PerformanceHistoryEntry[] {
    if (!deadlockPath) return [];
    const history = new PerformanceHistory(deadlockPath);
    history.recover();
    return history.summaries();
}

function reverseFiles(files: PerformanceFileChange[]): PerformanceFileChange[] {
    return files.map(({ path, before, after }) => ({ path, before: after, after: before }));
}

/** Both engine history and combined module snapshots may predate a hard block. */
export function assertPerformanceRestoreAllowed(deadlockPath: string, files: Pick<PerformanceFileChange, 'path' | 'after'>[]) {
    const gameinfo = getGameinfoPath(deadlockPath);
    const sidecar = files.find(f => f.path === statePath(gameinfo));
    const state = sidecar ? parseAppliedState(sidecar.after) : readAppliedState(gameinfo);
    const restored = files.find(f => f.path === gameinfo)?.after ?? '';
    if (managedRisks(deadlockPath, restored, state, false, files).some(e => e.tier === 'blocked')) {
        throw new Error('PERFORMANCE_INVALID_BACKUP');
    }
    return state;
}

export function undoLastPerformanceChange(deadlockPath: string | null, expectedId?: string): PerformanceConfigStatus {
    if (!deadlockPath) return status('error', 'PERFORMANCE_PATH_MISSING');
    try {
        const history = new PerformanceHistory(deadlockPath);
        history.recover();
        if (expectedId && history.list()[0]?.id !== expectedId) return status('error', 'PERFORMANCE_PLAN_STALE');
        const target = history.undoTarget();
        if (!target) return status('error', 'PERFORMANCE_SOURCE_MISSING');
        const files = reverseFiles(target.files);
        const state = assertPerformanceRestoreAllowed(deadlockPath, files);
        const active = state?.removed ? null : state;
        const oldModules = active ? approvedFor(deadlockPath, active, active.presetId)?.additionalSources ?? [] : [];
        const modules = (sources: PerformancePlanSource[]) => performanceDigest(sources.filter(s => s.kind === 'complock'));
        if (modules(oldModules) !== modules(approvedPerformanceSetup(deadlockPath).additionalSources)) {
            return status('error', 'COMPLOCK_ROLLBACK_REQUIRED');
        }
        history.record(files, {
            action: 'undo', presetId: active?.presetId ?? null, version: active?.version ?? null,
            approvedDigest: active?.approvedDigest ?? null,
        });
        return getPerformanceConfigStatus(deadlockPath);
    } catch (err) {
        return status('error', String(err));
    }
}

function replayOptions(state: AppliedState): ApplyOptions {
    return {
        presetId: state.presetId, version: state.version, optIns: state.optIns ?? [],
        videoVariant: state.videoVariant, restoreVideo: true,
    };
}

/** Replay the saved approval on today's base so SearchPaths and game
 *  updates survive. No network or mutable latest cache is involved. */
export function restoreLastWorkingPerformanceSetup(deadlockPath: string | null): PerformanceConfigStatus {
    return restorePerformanceHistoryEntry(deadlockPath);
}

export function restorePerformanceHistoryEntry(deadlockPath: string | null, id?: string): PerformanceConfigStatus {
    if (!deadlockPath) return status('error', 'PERFORMANCE_PATH_MISSING');
    try {
        const history = new PerformanceHistory(deadlockPath);
        history.recover();
        const target = id === undefined ? history.workingTarget() : history.restoreTarget(id);
        const path = statePath(getGameinfoPath(deadlockPath));
        const state = parseAppliedState(target?.files.find((f) => f.path === path)?.after ?? null);
        if (!state?.approvedDigest) return status('error', 'PERFORMANCE_SOURCE_MISSING');
        const prepared = prepareApply(deadlockPath, replayOptions(state), false, state);
        return 'plan' in prepared ? writePrepared(deadlockPath, prepared, 'restore') : prepared;
    } catch (err) {
        return status('error', String(err));
    }
}

/** Record only the approval actually seen at launch, never a later edit. */
export function markPerformanceSetupWorking(deadlockPath: string, digest: string): void {
    const history = new PerformanceHistory(deadlockPath);
    history.recover();
    const gameinfo = getGameinfoPath(deadlockPath);
    const live = readAppliedState(gameinfo);
    if (live?.approvedDigest !== digest || live.removed || !live.contentHash) return;
    const current = readPerformanceFile(gameinfo);
    if (current !== null && live.contentHash === sha256(current)) history.markWorking(digest);
}

/** A temporary launch does not advance history. Its restore record is
 *  committed in the same transaction as the temporary removal. */
export function suspendPerformanceConfig(deadlockPath: string, keepCoupled = true): boolean {
    const history = new PerformanceHistory(deadlockPath);
    history.recover();
    if (existsSync(history.suspended)) throw new Error('PERFORMANCE_SUSPENDED');
    if (!existsSync(getGameinfoPath(deadlockPath))) return false;
    const files = removalFiles(deadlockPath);
    // A temporary modded launch keeps VPKs mounted. Keep only the engine
    // switch required by the mounted No Cloth artifact for that session.
    if (keepCoupled && approvedPerformanceSetup(deadlockPath).additionalSources.some(s =>
        s.kind === 'complock' && s.id === 'complock-cloth')) {
        const text = files[0].after!;
        const coupled = applyOp(text.replace(/\r\n/g, '\n'), { path: ['ConVars'], key: 'cloth_update', value: 'false' });
        if (!coupled) throw new Error('COMPLOCK_CLOTH_CONFLICT');
        files[0].after = text.includes('\r\n') ? coupled.replace(/\n/g, '\r\n') : coupled;
    }
    if (files.every((file) => file.before === file.after)) return false;
    history.transaction([...files, { path: history.suspended, before: null, after: JSON.stringify(files) }]);
    return true;
}

export function resumePerformanceConfig(deadlockPath: string): void {
    const history = new PerformanceHistory(deadlockPath);
    history.recover();
    const raw = readPerformanceFile(history.suspended);
    if (raw === null) return;
    const stored: PerformanceFileChange[] = JSON.parse(raw);
    history.validate(stored);
    let files = reverseFiles(stored);
    const gameinfo = getGameinfoPath(deadlockPath);
    const saved = files.find((file) => file.path === statePath(gameinfo));
    let state = parseAppliedState(saved?.after ?? null);
    if (saved && readPerformanceFile(saved.path) !== saved.before) throw new Error('PERFORMANCE_RECOVERY_CONFLICT');
    const original = files.find((file) => file.path === gameinfo)?.after ?? '';
    const blocked = managedRisks(deadlockPath, original, state, false, files).some((e) => e.tier === 'blocked');
    if (blocked || files.some((f) => readPerformanceFile(f.path) !== f.before)) {
        if (!state?.approvedDigest) state = recoverLegacySource(deadlockPath, original, state);
        // The game can rewrite video.txt on exit. Rebase our owned settings
        // on those bytes so other in-game changes aren't rolled back.
        const prepared = prepareApply(deadlockPath, replayOptions(state), false, state);
        if (!('plan' in prepared)) throw new Error('PERFORMANCE_RECOVERY_CONFLICT');
        assertCoupledSettings(prepared.plan);
        history.saveApproval(prepared.approval);
        files = prepared.files;
    }
    history.transaction([...files, { path: history.suspended, before: raw, after: null }]);
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

/** The selectable presets, flattened for the renderer (which must not import
 *  the generated data module: it lives in the main process). */
export function listPerformancePresets(): PerformancePresetSummary[] {
    return PRESETS.map((family) => {
        // Top-level fields describe the newest release, which is what a caller
        // that never touches the version picker gets. `versions` carries the
        // rest, newest first.
        const newest = family.releases[0];
        const summarize = (release: (typeof family.releases)[number]) => {
            const variants = getPreset(family.id, release.version).videoVariants;
            return {
                version: release.version,
                ref: release.ref,
                refKind: release.refKind,
                commit: release.commit,
                date: release.date,
                settingCount: release.convars.length + release.sectionOps.length,
                videoSettingCount: release.video.length,
                ...(variants ? { videoVariants: variants.map((variant) => variant.id) } : {}),
                optIn: release.optIn.map((control) => ({
                    key: control.key,
                    value: control.value,
                    group: control.group,
                })),
            };
        };
        return {
            id: family.id,
            name: family.name,
            version: newest.version,
            tier: family.tier,
            author: family.author,
            unstable: family.unstable === true,
            isDefault: family.id === DEFAULT_PRESET_ID,
            settingCount: newest.convars.length + newest.sectionOps.length,
            upstream: {
                url: family.upstream.url,
                repo: family.upstream.repo,
                ref: newest.ref,
                refKind: newest.refKind,
                commit: newest.commit,
                license: family.upstream.license,
                credit: family.upstream.credit,
            },
            optIn: newest.optIn.map((control) => ({
                key: control.key,
                value: control.value,
                group: control.group,
            })),
            versions: family.releases.map(summarize),
        };
    });
}

export function getPerformanceConfigStatus(deadlockPath: string | null): PerformanceConfigStatus {
    if (!deadlockPath) return status('not-applied', 'Deadlock path not configured.');
    const gameinfoPath = getGameinfoPath(deadlockPath);
    try {
        new PerformanceHistory(deadlockPath).recover();
        if (!existsSync(gameinfoPath)) return status('not-applied', 'gameinfo.gi not found.');
        const content = readFileSync(gameinfoPath, 'utf-8');
        const begin = BEGIN_RE.exec(content);
        if (begin) {
            // The sidecar records a hash of the exact bytes Grimoire wrote, so
            // a mismatch while the markers are intact means hand edits. Old
            // sidecars without a hash just never set the flag.
            const sidecar = readAppliedState(gameinfoPath);
            const handEdited =
                typeof sidecar?.contentHash === 'string' && sidecar.contentHash !== sha256(content);
            // The marker is authoritative for which preset is in the file: the
            // sidecar can be stale or absent (hand-installed, restored backup).
            const appliedId = begin[1];
            const known = PRESETS.find((p) => p.id === appliedId) ?? null;
            const appliedOverrides = allOverrides(sidecar)[appliedId] ?? {};
            const overrideCount = Object.keys(appliedOverrides).length;
            const savedConvarValues: Record<string, string> = {};
            for (const [okey, override] of Object.entries(appliedOverrides)) {
                if (okey.startsWith('ConVars/') && override.value !== undefined) {
                    savedConvarValues[okey.slice('ConVars/'.length)] = override.value;
                }
            }
            const video = videoStatus(deadlockPath, sidecar?.video);
            const definition = definitionFor(deadlockPath, sidecar, appliedId, begin[2], content);
            const release = known?.releases.find((item) => item.version === begin[2]);
            const activeRisks = managedRisks(deadlockPath, content, sidecar,
                definition.tracked || !isCurrentDefinition(definition, readMarker(begin)));
            const outdated =
                !!known &&
                (!isCurrentDefinition(definition, readMarker(begin)) ||
                    (sidecar !== null && sidecar.classification !== CLASSIFICATION_HASH));
            const appliedName = known?.name ?? appliedId;
            // "Newest we bundle", not "the one the user picked": the selection
            // lives in renderer settings, so the card decides whether a newer
            // release is a nag ("you are behind") or a note ("you rolled back
            // on purpose"). Main only reports the two facts.
            const newestVersion = known?.releases[0].version ?? null;
            // A tracked upstream release is not bundled and is newer, not older.
            const olderBundled =
                !!newestVersion && begin[2] !== newestVersion && !!known?.releases.some((r) => r.version === begin[2]);
            const base =
                olderBundled
                    ? `${appliedName} v${begin[2]} is applied; v${newestVersion} is available (reapply to update).`
                    : `${appliedName} v${begin[2]} is applied.`;
            const overrideNote = overrideCount
                ? ` Keeping ${overrideCount} of your override${overrideCount === 1 ? '' : 's'}.`
                : '';
            return {
                state: 'applied',
                appliedPresetId: appliedId,
                appliedVersion: begin[2],
                ...(isCurrentDefinition(definition, readMarker(begin)) ? {
                    appliedRelease: {
                        version: definition.version,
                        ref: definition.upstream.ref,
                        refKind: definition.upstream.refKind,
                        commit: definition.upstream.commit,
                        date: definition.trackedDate ?? release?.date ?? '',
                        settingCount: definition.convars.length + definition.sectionOps.length,
                        videoSettingCount: definition.video.length,
                        videoVariants: definition.videoVariants?.map((v) => v.id),
                        optIn: definition.optIn,
                    },
                } : {}),
                // For a preset we do not bundle (a marker from a newer or
                // hand-written Grimoire), report the file's own version rather
                // than the default preset's: claiming an update is available
                // from an unrelated preset would be a lie.
                bundledVersion: newestVersion ?? begin[2],
                appliedOptIns: sidecar?.optIns ?? [],
                ...(sidecar?.videoVariant ? { appliedVideoVariant: sidecar.videoVariant } : {}),
                managedConvarValues: managedConvarValues(content),
                savedConvarValues,
                pinnedConvars: sidecar?.pinnedConvars ?? {},
                handEdited,
                ...(outdated ? { outdated } : {}),
                overrideCount,
                ...(video ? { video } : {}),
                videoAvailable: known ? definition.video.length : 0,
                needsSafetyReview: activeRisks.length > 0,
                heldBackActiveCount: activeRisks.length,
                approvedDigest: sidecar?.approvedDigest,
                policy: approvedFor(deadlockPath, sidecar, appliedId, begin[2])?.policy,
                policyWithheld: sidecar?.policyWithheld ?? [],
                ...(existsSync(getVideoPath(deadlockPath)) ? {} : { videoFileMissing: true }),
                message: handEdited
                    ? `${base}${overrideNote} The file has manual edits: Reapply folds them into your overrides.`
                    : `${base}${overrideNote}`,
            };
        }
        // Applied before, but the markers are gone: a game update replaced
        // gameinfo.gi (Valve resets it on major patches), or the user cleared
        // the file by hand. If the file is too broken to patch (no ConVars)
        // and we hold a backup, point at the restore path rather than a
        // Reapply that will only error.
        const wipedSidecar = readAppliedState(gameinfoPath);
        // Removed on purpose, not wiped by a game update: the pins stay so
        // turning the config back on does not require retyping them.
        if (wipedSidecar?.removed) {
            return {
                ...status('not-applied', 'Performance config removed.'),
                ...(wipedSidecar.pinnedConvars ? { pinnedConvars: wipedSidecar.pinnedConvars } : {}),
            };
        }
        if (wipedSidecar) {
            const wipedId = wipedSidecar.presetId ?? DEFAULT_PRESET_ID;
            const savedOverrides = Object.keys(allOverrides(wipedSidecar)[wipedId] ?? {}).length;
            const liveResult = activeConvars(content);
            const liveConvars = liveResult.kind === 'ok' ? liveResult.convars : null;
            const restorable = liveResult.kind === 'missing-or-invalid' && canRestoreBackup(gameinfoPath, content);
            // Resolve at the version the sidecar recorded: a user who rolled
            // back to an older release and then got wiped by a game update
            // should be offered their release back, not quietly moved to the
            // newest one they had already rejected.
            const wipedPreset = definitionFor(deadlockPath, wipedSidecar, wipedId, wipedSidecar.version);
            if (restorable) {
                return status(
                    'wiped',
                    'gameinfo.gi is empty or corrupt. Restore the Grimoire backup (or verify game files in Steam), then reapply.',
                    savedOverrides,
                    true,
                    wipedPreset
                );
            }
            const unmarked = unmarkedPerformanceStatus(deadlockPath, gameinfoPath, content, liveConvars, wipedSidecar);
            if (unmarked) return unmarked;
            const restoreNote = savedOverrides
                ? ` Your ${savedOverrides} saved override${savedOverrides === 1 ? '' : 's'} will be restored too.`
                : '';
            return status(
                'wiped',
                `A game update reset gameinfo.gi and removed ${wipedPreset.name}. Reapply to restore it.${restoreNote}`,
                savedOverrides,
                false,
                wipedPreset
            );
        }
        return status('not-applied', 'Performance config is not applied.');
    } catch (err) {
        return status('error', `Failed to read gameinfo.gi: ${err}`);
    }
}

function status(
    state: PerformanceConfigStatus['state'],
    message: string,
    overrideCount = 0,
    canRestore = false,
    preset?: PerformancePreset
): PerformanceConfigStatus {
    const target = preset ?? getPreset(DEFAULT_PRESET_ID);
    const errorKey = message.includes('PERFORMANCE_PLAN_STALE') ? 'stale' :
        message.includes('PERFORMANCE_SUSPENDED') ? 'suspended' :
        message.includes('PERFORMANCE_SOURCE_MISSING') ? 'missingSource' :
        /PERFORMANCE_(?:DAMAGED|RECOVERY|INVALID_)/.test(message) ? 'recovery' : 'write';
    return {
        state,
        ...(state === 'error' ? { errorKey } as const : {}),
        appliedPresetId: state === 'applied' || state === 'wiped' ? target.id : null,
        appliedVersion: state === 'applied' ? target.version : null,
        bundledVersion: target.version,
        overrideCount,
        ...(canRestore ? { canRestoreBackup: true } : {}),
        message,
    };
}

function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf-8').digest('hex');
}

interface AppliedState {
    approvedDigest?: string;
    policyWithheld?: string[];
    layerOmissions?: string[];
    presetId: string;
    version: string;
    contentHash?: string;
    /** Opt-in gameplay convar keys written for `presetId`. */
    optIns?: string[];
    /** Overrides per preset id. Each preset is tuned differently, so a value
     *  the user picked under one is not carried into another. */
    overridesByPreset?: Record<string, Overrides>;
    /** Pre-multi-preset sidecars stored a single flat map. Read-only: migrated
     *  by `allOverrides` and never written again. */
    overrides?: Overrides;
    /** User-pinned convar values shared by every preset, and by every apply
     *  after a preset switch. Kept here (not in the per-preset map) so a value
     *  entered once follows the user across presets. */
    pinnedConvars?: PerformanceConvarPins;
    /** Set when the user removed the performance config but still has pins to
     *  keep. Presence of a sidecar normally means "wiped by a game update";
     *  this flag distinguishes an intentional removal. */
    removed?: boolean;
    /** Which video.txt the last apply wrote, what it wrote and what it replaced. Absent
     *  when it wrote nothing there (a preset without one, or no video.txt yet). */
    video?: VideoRecord;
    /** Which of the release's video.txt variants that was. Absent for a release
     *  that ships only one. */
    videoVariant?: string;
    /** Fingerprint of the classification rules the body was written under.
     *  Absent on sidecars written before it was recorded. */
    classification?: string;
}

const CLASSIFICATION_HASH = sha256(JSON.stringify(CLASSIFICATION)).slice(0, 16);

/** Overrides keyed by preset id, migrating the flat single-preset shape that
 *  sidecars written before multi-preset support used. That map belongs to
 *  whichever preset was applied at the time, which is what `presetId` records. */
function allOverrides(state: AppliedState | null): Record<string, Overrides> {
    if (!state) return {};
    const byPreset = { ...(state.overridesByPreset ?? {}) };
    if (state.overrides && Object.keys(state.overrides).length) {
        const legacyId = state.presetId ?? DEFAULT_PRESET_ID;
        byPreset[legacyId] = { ...state.overrides, ...(byPreset[legacyId] ?? {}) };
    }
    return byPreset;
}

function parseAppliedState(text: string | null): AppliedState | null {
    if (text === null) return null;
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed.presetId !== 'string') throw new Error('PERFORMANCE_DAMAGED_SIDECAR');
    return parsed;
}

function readAppliedState(gameinfoPath: string): AppliedState | null {
    return parseAppliedState(readPerformanceFile(statePath(gameinfoPath)));
}

function serializeAppliedState(
    state: {
        approvedDigest: string;
        policyWithheld: string[];
        layerOmissions: string[];
        presetId: string;
        version: string;
        contentHash: string;
        optIns: string[];
        overridesByPreset: Record<string, Overrides>;
        pinnedConvars: PerformanceConvarPins;
        video: VideoRecord | null;
        videoVariant: string | null;
    }
): string {
    const trimmed: AppliedState = {
        approvedDigest: state.approvedDigest,
        policyWithheld: state.policyWithheld,
        layerOmissions: state.layerOmissions,
        presetId: state.presetId,
        version: state.version,
        contentHash: state.contentHash,
        classification: CLASSIFICATION_HASH,
    };
    if (state.optIns.length) trimmed.optIns = state.optIns;
    // Drop presets whose override map went empty so the sidecar does not
    // grow a dead entry per preset the user tried.
    const kept = Object.entries(state.overridesByPreset).filter(
        ([, map]) => Object.keys(map).length > 0
    );
    if (kept.length) trimmed.overridesByPreset = Object.fromEntries(kept);
    if (Object.keys(state.pinnedConvars).length) trimmed.pinnedConvars = state.pinnedConvars;
    if (state.video) trimmed.video = state.video;
    if (state.videoVariant) trimmed.videoVariant = state.videoVariant;
    return JSON.stringify(trimmed);
}
