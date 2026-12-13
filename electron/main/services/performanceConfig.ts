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
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { getGameinfoPath } from './deadlock';
import { applyVideo, getVideoPath, revertVideo, videoApplied, type VideoState } from './performanceVideo';
import type {
    PerformanceConfigStatus,
    PerformanceConvarPins,
    PerformancePresetSummary,
} from '../../../src/types/electron';
import { keyExcluded, type ConvarLayout } from './performancePresetGen';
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

/** A user deviation from the preset for one managed key: a different value,
 *  or omit (the user deleted / commented out the preset line). Keys are
 *  `<section path>/<key>`, e.g. `ConVars/citadel_unit_status_use_new`. */
type OverrideEntry = { value?: string; omit?: boolean };
type Overrides = Record<string, OverrideEntry>;

/** One change to the global pin map: set/replace a value, remove the pin with
 *  `value: null`, or toggle it while keeping its value. */
interface ConvarPinUpdate {
    value?: string | null;
    enabled?: boolean;
}

/** Options for one apply. `presetId` picks which bundled preset to write;
 *  `optIns` are the gameplay/visibility convar keys to include (anything not
 *  listed stays out of the file). Undefined uses the creator defaults:
 *  visibility/camera on, developer/testing tools off. An explicit empty list
 *  disables every optional gameplay setting. `version` picks which bundled
 *  upstream release of that preset to write, defaulting to the newest.
 *  A preset whose upstream ships a video.txt always writes it too;
 *  `videoVariant` picks which one when the release ships several. */
export interface ApplyOptions {
    presetId?: string;
    version?: string | null;
    optIns?: string[];
    resetOverrides?: boolean;
    /** Write the preset's video values over ones changed in game since. */
    restoreVideo?: boolean;
    videoVariant?: string | null;
    /** One-shot edits to the global pin map, shared by every preset. */
    pinnedUpdates?: Record<string, ConvarPinUpdate>;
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
function effectiveConvars(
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

// Locate a `name { ... }` block via balanced-brace scanning, searching only
// within [from, to). Returns the body range (inside the braces) or null.
// Comment-only mentions of the name don't match because they are never
// followed by an opening brace on the uncommented part of the text.
function findSection(
    content: string,
    name: string,
    from: number,
    to: number
): { bodyStart: number; bodyEnd: number } | null {
    const re = new RegExp(`(^|[\\s}])${name}\\s*\\{`, 'g');
    re.lastIndex = from;
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) && match.index < to) {
        // Skip matches on commented lines.
        const lineStart = content.lastIndexOf('\n', match.index) + 1;
        const lineText = content.slice(lineStart, content.indexOf('{', match.index));
        if (lineText.includes('//')) continue;

        const bodyStart = content.indexOf('{', match.index) + 1;
        let depth = 1;
        for (let i = bodyStart; i < to; i++) {
            const ch = content[i];
            if (ch === '{') depth++;
            else if (ch === '}') {
                depth--;
                if (depth === 0) return { bodyStart, bodyEnd: i };
            }
        }
        return null; // unbalanced
    }
    return null;
}

function findSectionByPath(
    content: string,
    path: string[]
): { bodyStart: number; bodyEnd: number } | null {
    let range = { bodyStart: 0, bodyEnd: content.length };
    for (const name of path) {
        const next = findSection(content, name, range.bodyStart, range.bodyEnd);
        if (!next) return null;
        range = next;
    }
    return range;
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
    const re = new RegExp(`^([ \\t]*"?${key}"?[ \\t]+)("[^"]*"|[^\\s/]+)(.*)$`);
    const m = re.exec(line);
    if (!m) return null;
    // Reject hits where the key only appears inside a comment.
    const beforeKey = stripComment(line);
    if (!new RegExp(`(^|[ \\t"])${key}([ \\t"]|$)`).test(beforeKey)) return null;
    return { prefix: m[1], value: m[2], suffix: m[3] };
}

// The key of an active `key "value"` entry line, or null.
function entryKey(line: string): string | null {
    const m = /^[ \t]*"?([A-Za-z_]\w*)"?[ \t]+("[^"]*"|[^\s/]+)/.exec(stripComment(line));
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
        if (key && entry) values[key] = unquote(entry.value);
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
    return a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);
}

function unmarkedPerformanceStatus(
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

    const preset = resolvePreset(sidecar.presetId, sidecar.version);
    const overrides: Overrides = { ...(allOverrides(sidecar)[sidecar.presetId] ?? {}) };
    for (const [key, pin] of Object.entries(sidecar.pinnedConvars ?? {})) {
        if (pin.enabled && !keyExcluded(key, CLASSIFICATION)) {
            overrides[`ConVars/${key}`] = { value: pin.value };
        }
    }
    const convars = effectiveConvars(preset, sidecar.optIns);
    const expected = new Map<string, string>();
    for (const [key, value] of convars) {
        const override = overrides[`ConVars/${key}`];
        if (override?.omit) continue;
        expected.set(key.toLowerCase(), override?.value ?? value);
    }
    const presetConvarKeys = new Set(convars.map(([key]) => key));
    const optInKeys = new Set(preset.optIn.map((control) => control.key));
    for (const [okey, override] of Object.entries(overrides)) {
        if (!okey.startsWith('ConVars/') || override.value === undefined) continue;
        const key = okey.slice('ConVars/'.length);
        if (presetConvarKeys.has(key) || optInKeys.has(key)) continue;
        expected.set(key.toLowerCase(), override.value);
    }
    const hasBaselineDiff = !!baseline && [...expected].some(([key, value]) => baseline.get(key) !== value);
    const matches = !!live && !!baseline && preset.id === sidecar.presetId &&
        preset.version === sidecar.version && expected.size > 0 && hasBaselineDiff &&
        [...expected].every(([key, value]) => live.get(key) === value);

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
    convars: ReadonlyArray<readonly [string, string]>
): Map<string, { okey: string; value: string } | null> {
    const idx = new Map<string, { okey: string; value: string } | null>();
    // An enabled opt-in arrives twice (from convars and from preset.optIn)
    // under the same override key; only a key shared by different entries is
    // ambiguous.
    const put = (bare: string, okey: string, value: string) => {
        const prev = idx.get(bare);
        if (prev === undefined) idx.set(bare, { okey, value });
        else if (prev !== null && prev.okey !== okey) idx.set(bare, null);
    };
    for (const [key, value] of convars) put(key, `ConVars/${key}`, value);
    for (const control of preset.optIn) put(control.key, `ConVars/${control.key}`, control.value);
    for (const op of preset.sectionOps) {
        if (!op.remove) put(op.key, `${op.path.join('/')}/${op.key}`, op.value!);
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
    rulesMoved: boolean
): Overrides {
    const idx = presetKeyIndex(preset, convars);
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
            const managed = idx.get(key);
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
            else if (!drift && entry && unquote(entry.value) !== managed.value) {
                overrides[managed.okey] = { value: unquote(entry.value) };
            }
            continue;
        }
        const was = wasRe.exec(line);
        if (was && !drift) {
            const key = entryKey(was[1]);
            const entry = key ? matchEntryLine(was[1], key) : null;
            const managed = key ? idx.get(key) : null;
            if (managed && entry && unquote(entry.value) !== managed.value) {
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
                .map(entryKey)
                .filter(Boolean)
        );
        for (const [key] of convars) {
            if (!activeKeys.has(key)) overrides[`ConVars/${key}`] = { omit: true };
        }
    }
    return overrides;
}

// ---------------------------------------------------------------------------
// video.txt
// ---------------------------------------------------------------------------

/** What an apply wrote into video.txt, and which video.txt that was. */
type VideoRecord = VideoState & { path: string };

/** Take video.txt from whatever an earlier apply left there to `settings`.
 *  When the game now reads a different video.txt (it created the userdata
 *  copy, or another Steam account launched it), the old one is reverted first.
 *  A missing or unrecognizable file skips the video half (the earlier record
 *  is kept, so Remove can still undo it) and the note says so. A file that
 *  cannot be read or written throws: the caller rolls back gameinfo.gi rather
 *  than leave the two halves describing different presets. */
function syncVideo(
    deadlockPath: string,
    previous: VideoRecord | null,
    settings: ReadonlyArray<readonly [string, string]>,
    restore: boolean
): { state: VideoRecord | null; note: string } {
    const path = getVideoPath(deadlockPath);
    if (previous && (previous.path !== path || !settings.length)) {
        revertVideoFile(previous);
        previous = null;
    }
    if (!settings.length) return { state: null, note: '' };
    if (!existsSync(path)) {
        return { state: previous, note: ' Video settings skipped: launch Deadlock once, then apply again.' };
    }
    const text = readFileSync(path, 'utf-8');
    const result = applyVideo(text, settings, previous, restore);
    if (!result.ok) return { state: previous, note: ` ${result.error}, so its settings were skipped.` };
    if (result.text !== text) writeFileSync(path, result.text, 'utf-8');
    const n = Object.keys(result.state.written).length;
    return {
        state: { ...result.state, path },
        note: n ? ` Set ${n} video setting${n === 1 ? '' : 's'}.` : '',
    };
}

/** Throws when video.txt exists but cannot be restored, so Remove keeps the
 *  record instead of forgetting values it never put back. */
function revertVideoFile(state: VideoRecord | undefined): void {
    if (!state || !existsSync(state.path)) return;
    const text = readFileSync(state.path, 'utf-8');
    const restored = revertVideo(text, state);
    if (restored !== text) writeFileSync(state.path, restored, 'utf-8');
}

/** Values written to a video.txt the game no longer reads count as not
 *  applied, so the card offers to put them back (into the one it reads). */
function videoStatus(
    deadlockPath: string,
    state: VideoRecord | undefined
): PerformanceConfigStatus['video'] {
    if (!state) return undefined;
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
    for (let i = 0; i < lines.length; i++) {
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

export function applyPerformanceConfig(
    deadlockPath: string | null,
    opts?: ApplyOptions
): PerformanceConfigStatus {
    if (!deadlockPath) return status('error', 'Deadlock path not configured.');
    const gameinfoPath = getGameinfoPath(deadlockPath);
    if (!existsSync(gameinfoPath)) {
        return status('error', 'gameinfo.gi not found. Configure your Deadlock path first.');
    }

    const preset = resolvePreset(opts?.presetId ?? DEFAULT_PRESET_ID, opts?.version);
    const optIns = (opts?.optIns ?? creatorDefaultOptIns(preset)).filter((key) =>
        preset.optIn.some((control) => control.key === key)
    );
    const convars = effectiveConvars(preset, optIns);

    try {
        const original = readFileSync(gameinfoPath, 'utf-8');
        const crlf = original.includes('\r\n');

        // Work in LF-space (see header comment), restore the EOL style on write.
        let content = crlf ? original.split('\r\n').join('\n') : original;

        const sidecar = readAppliedState(gameinfoPath);
        const saved = allOverrides(sidecar);
        // What is in the file right now, which is not necessarily what we are
        // about to write: the user may be switching presets.
        const applied = BEGIN_RE.exec(content);
        // Resolve the applied preset at the version its own marker records, not
        // at the newest one we bundle. Overrides are harvested against it, so
        // reading a rolled-back file with the newest definition would attribute
        // every difference between the two releases to the user. A version the
        // bundle does not know may still resolve from the track-latest cache.
        const appliedPreset = applied ? resolvePreset(applied[1], applied[2]) : null;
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
        if (applied && appliedPreset && !opts?.resetOverrides) {
            const appliedOptIns = sidecar?.optIns ?? [];
            // A toggled-off opt-in has no line in the file, so the harvest
            // cannot see its banked value. Hold it so toggling back on restores it.
            // A key an enabled pin wrote shows the pin's value, not the user's
            // per-preset one, so hold that too and never bank the pin's value.
            const offKeys = new Set(
                appliedPreset.optIn
                    .map((control) => control.key)
                    .filter((key) => !appliedOptIns.includes(key))
            );
            const pinnedKeys = new Set(
                Object.entries(sidecar?.pinnedConvars ?? {})
                    .filter(([, pin]) => pin.enabled)
                    .map(([key]) => key)
            );
            const held = Object.fromEntries(
                Object.entries(saved[appliedPreset.id] ?? {}).filter(([okey]) => {
                    if (!okey.startsWith('ConVars/')) return false;
                    const key = okey.slice('ConVars/'.length);
                    return offKeys.has(key) || pinnedKeys.has(key);
                })
            );
            const harvested = Object.fromEntries(
                Object.entries(
                    harvestOverrides(
                        content,
                        appliedPreset,
                        effectiveConvars(appliedPreset, appliedOptIns),
                        readMarker(applied),
                        // No sidecar keeps the old marker-only reading.
                        sidecar !== null && sidecar.classification !== CLASSIFICATION_HASH
                    )
                ).filter(([okey]) => !(okey.startsWith('ConVars/') && pinnedKeys.has(okey.slice('ConVars/'.length))))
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

        const pins: PerformanceConvarPins = { ...(sidecar?.pinnedConvars ?? {}) };
        if (opts?.pinnedUpdates) {
            for (const [key, update] of Object.entries(opts.pinnedUpdates)) {
                const current = pins[key];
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

        // A pin on a key a newer build excludes stays in the sidecar but is
        // never written.
        const overrides: Overrides = { ...perPresetOverrides };
        for (const [key, pin] of Object.entries(pins)) {
            if (pin.enabled && !keyExcluded(key, CLASSIFICATION)) overrides[`ConVars/${key}`] = { value: pin.value };
        }

        // Reapplying or switching starts from a clean base, so the file always
        // goes stock -> preset and never accumulates two presets' markers.
        if (applied) content = removeMarkers(content);

        // One-time recovery copy of the oldest version we have seen, shared
        // with fixGameinfo's backup so the user has a single restore point.
        // Only capture a structurally sane file (has ConVars): backing up an
        // already-empty/corrupt gameinfo would poison the single restore point
        // and make "Restore Backup" a no-op.
        const backupPath = backupPathFor(gameinfoPath);
        if (!existsSync(backupPath) && hasConVars(original)) {
            try {
                writeFileSync(backupPath, original, 'utf-8');
            } catch {
                // Best-effort: a failed backup must not block the apply.
            }
        }

        const skipped: string[] = [];
        for (const op of preset.sectionOps) {
            const okey = `${op.path.join('/')}/${op.key}`;
            const override = overrides[okey];
            if (override?.omit) continue;
            const effective =
                override?.value !== undefined && !op.remove
                    ? { ...op, value: override.value }
                    : op;
            const next = applyOp(content, effective);
            if (next === null) skipped.push(okey);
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
        const existingKeys = new Set(existing.map(entryKey).filter(Boolean));
        // Hand-installed presets may already have the author's comments.
        const localNotes = new Set(existing.filter((line) => line.includes('//'))
            .map((line) => line.slice(line.indexOf('//') + 2).trim()));
        // Reunite enabled opt-ins with their original sections. Layout may
        // order and annotate a setting, never introduce a key or a value.
        const values = new Map(convars);
        const layout = new Map<string, ConvarLayout>();
        for (const row of preset.convarLayout ?? []) {
            if (!values.has(row.key) || overrides[`ConVars/${row.key}`]?.omit) continue;
            const before = row.before?.filter((note) => !localNotes.has(note)) ?? [];
            layout.set(row.key, { ...row, before });
        }
        const toInject: Array<readonly [string, string]> = [];
        for (const key of new Set([...layout.keys(), ...values.keys()])) {
            const override = overrides[`ConVars/${key}`];
            if (override?.omit) continue;
            const effective = override?.value ?? values.get(key)!;
            if (existingKeys.has(key)) {
                const row = layout.get(key);
                const notes = [...(row?.before ?? [])];
                if (row?.inline && !localNotes.has(row.inline)) notes.push(row.inline);
                content = applyOp(content, { path: ['ConVars'], key, value: effective }, notes)!;
            } else {
                toInject.push([key, effective]);
            }
        }
        // The user's own convars (added inside the marked block by hand and
        // harvested as overrides) ride along in the injected block. Opt-in keys
        // never do: an override banked for one (a hand edit, or a stale sidecar
        // that predates optIns) must not resurrect it while it is toggled off.
        const presetConvarKeys = new Set(convars.map(([key]) => key));
        const optInKeys = new Set(preset.optIn.map((control) => control.key));
        for (const [okey, override] of Object.entries(overrides)) {
            if (!okey.startsWith('ConVars/') || override.value === undefined) continue;
            const key = okey.slice('ConVars/'.length);
            if (presetConvarKeys.has(key) || optInKeys.has(key)) continue;
            if (existingKeys.has(key)) {
                content = applyOp(content, { path: ['ConVars'], key, value: override.value })!;
            } else {
                toInject.push([key, override.value]);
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
        writeFileSync(gameinfoPath, finalText, 'utf-8');
        saved[preset.id] = perPresetOverrides;
        const videoVariant = pickVideoVariant(preset, opts?.videoVariant);
        // A different config, or the other video.txt of this one, is a new
        // look: all of its values go in, over ones changed in game under the
        // old one. Only a reapply of the same one keeps those.
        const newLook =
            !!sidecar?.video &&
            (sidecar.presetId !== preset.id || (sidecar.videoVariant ?? null) !== (videoVariant?.id ?? null));
        let video: ReturnType<typeof syncVideo>;
        try {
            video = syncVideo(
                deadlockPath,
                sidecar?.video ?? null,
                videoVariant?.video ?? preset.video,
                opts?.restoreVideo === true || newLook
            );
        } catch (err) {
            writeFileSync(gameinfoPath, original, 'utf-8');
            return status(
                'error',
                `video.txt could not be updated, so nothing was changed (${err}). Make sure it is not read-only.`
            );
        }
        writeAppliedState(gameinfoPath, {
            presetId: preset.id,
            version: preset.version,
            contentHash: sha256(finalText),
            optIns,
            overridesByPreset: saved,
            pinnedConvars: pins,
            video: video.state,
            videoVariant: videoVariant?.id ?? null,
        });

        const kept = Object.keys(perPresetOverrides).length;
        const keptNote = kept ? ` Kept ${kept} of your override${kept === 1 ? '' : 's'}.` : '';
        const switchNote = switching ? ` Replaced ${appliedPreset.name}.` : '';
        const note = skipped.length
            ? ` (${skipped.length} setting${skipped.length === 1 ? '' : 's'} skipped: section not found, likely changed by a game update)`
            : '';
        return status(
            'applied',
            `${preset.name} v${preset.version} applied${note}.${switchNote}${keptNote}${video.note}`,
            kept,
            false,
            preset
        );
    } catch (err) {
        return status('error', `Failed to apply performance config: ${err}`);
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
        return status('error', 'Enter a convar name using letters, numbers, underscores or dots.');
    }
    if (keyExcluded(normalized, CLASSIFICATION)) {
        return status('error', `${normalized} is a convar Grimoire never writes and cannot be pinned.`);
    }
    if (value !== null && nestedConvarNames(readFileSync(getGameinfoPath(deadlockPath!), 'utf-8')).has(normalized)) {
        return status('error', `${normalized} is a block in gameinfo.gi or sits inside one, so it cannot be pinned.`);
    }

    const preset = resolvePreset(current.appliedPresetId, current.appliedVersion);
    const isOptIn = preset.optIn.some((control) => control.key === normalized);
    if (value !== null && isOptIn && !base.optIns.includes(normalized)) {
        return status(
            'error',
            `Turn on ${normalized} under the author's gameplay settings before pinning its value.`
        );
    }

    const raw = value === null ? null : value.trim();
    const pinned =
        raw !== null && raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')
            ? raw.slice(1, -1)
            : raw;
    if (pinned !== null && (!pinned || pinned.includes('//') || INVALID_PIN_VALUE.test(pinned))) {
        return status('error', 'Enter a value without quotes, backslashes, braces, // or line breaks.');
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

// Control characters, backslashes and braces would break the quoted value or
// the file's block structure.
// eslint-disable-next-line no-control-regex
const INVALID_PIN_VALUE = /["\\{}\u0000-\u001f\u007f\u2028\u2029]/;

/** What a pin change reapplies with: exactly the preset, release, opt-ins and
 *  video.txt variant already in the file. A string is the reason it can't. */
function reapplyOptions(
    deadlockPath: string,
    current: PerformanceConfigStatus
): Required<Pick<ApplyOptions, 'presetId' | 'version' | 'optIns' | 'videoVariant'>> | string {
    const presetId = current.appliedPresetId!;
    const version = current.appliedVersion!;
    const preset = resolvePreset(presetId, version);
    // A track-latest release drops out of the cache once a newer one is
    // fetched, and resolving it then falls back to a bundled release.
    if (preset.version !== version) {
        return `${preset.name} v${version} is no longer available. Apply the config again, then change the pin.`;
    }
    const gameinfoPath = getGameinfoPath(deadlockPath);
    const sidecar = readAppliedState(gameinfoPath);
    // Without a sidecar the file is the only record of which opt-ins are on.
    const managed = sidecar ? null : managedConvarValues(readFileSync(gameinfoPath, 'utf-8').replace(/\r\n/g, '\n'));
    const optIns = sidecar
        ? (sidecar.optIns ?? [])
        : preset.optIn.map((control) => control.key).filter((key) => managed![key] !== undefined);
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

/** Keep global pins when the config is removed: the sidecar stays, flagged
 *  as an intentional removal, so turning it back on restores them. No pins
 *  keeps the old clear-the-sidecar behavior used for wipe detection. */
function rememberPinsAfterRemove(gameinfoPath: string): void {
    const state = readAppliedState(gameinfoPath);
    const pins = state?.pinnedConvars;
    if (!state || !pins || !Object.keys(pins).length) {
        clearAppliedState(gameinfoPath);
        return;
    }
    try {
        writeFileSync(
            statePath(gameinfoPath),
            JSON.stringify({
                presetId: state.presetId,
                version: state.version,
                removed: true,
                pinnedConvars: pins,
            }),
            'utf-8'
        );
    } catch {
        // Best-effort, as with every other sidecar write.
        clearAppliedState(gameinfoPath);
    }
}

export function removePerformanceConfig(deadlockPath: string | null): PerformanceConfigStatus {
    if (!deadlockPath) return status('error', 'Deadlock path not configured.');
    const gameinfoPath = getGameinfoPath(deadlockPath);
    if (!existsSync(gameinfoPath)) {
        return status('error', 'gameinfo.gi not found.');
    }
    try {
        // A game update that wiped gameinfo.gi leaves video.txt alone, so this
        // runs whether or not the markers are still there.
        revertVideoFile(readAppliedState(gameinfoPath)?.video);
        const content = readFileSync(gameinfoPath, 'utf-8');
        if (!content.includes(MARKER)) {
            if (readAppliedState(gameinfoPath)?.removed) {
                return status('not-applied', 'Performance config is already removed.');
            }
            rememberPinsAfterRemove(gameinfoPath);
            return status('not-applied', 'No performance config to remove.');
        }
        const crlf = content.includes('\r\n');
        const restored = removeMarkers(crlf ? content.split('\r\n').join('\n') : content);
        writeFileSync(gameinfoPath, crlf ? restored.split('\n').join('\r\n') : restored, 'utf-8');
        rememberPinsAfterRemove(gameinfoPath);
        return status('not-applied', 'Performance config removed; stock values restored.');
    } catch (err) {
        return status('error', `Failed to remove performance config: ${err}`);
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
        const backup = readFileSync(backupPath, 'utf-8');
        writeFileSync(gameinfoPath, backup, 'utf-8');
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
    if (!existsSync(gameinfoPath)) return status('not-applied', 'gameinfo.gi not found.');

    try {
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
            const outdated =
                !!known &&
                (!isCurrentDefinition(resolvePreset(appliedId, begin[2]), readMarker(begin)) ||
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
                videoAvailable: known ? resolvePreset(appliedId, begin[2]).video.length : 0,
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
            const wipedPreset = resolvePreset(wipedId, wipedSidecar.version);
            if (restorable) {
                return status(
                    'wiped',
                    'gameinfo.gi is empty or corrupt. Restore the Grimoire backup (or verify game files in Steam), then reapply.',
                    savedOverrides,
                    true,
                    wipedPreset
                );
            }
            const unmarked = unmarkedPerformanceStatus(gameinfoPath, content, liveConvars, wipedSidecar);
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
    return {
        state,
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

function readAppliedState(gameinfoPath: string): AppliedState | null {
    try {
        const raw = readFileSync(statePath(gameinfoPath), 'utf-8');
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed.presetId === 'string' ? parsed : null;
    } catch {
        return null;
    }
}

function writeAppliedState(
    gameinfoPath: string,
    state: {
        presetId: string;
        version: string;
        contentHash: string;
        optIns: string[];
        overridesByPreset: Record<string, Overrides>;
        pinnedConvars: PerformanceConvarPins;
        video: VideoRecord | null;
        videoVariant: string | null;
    }
): void {
    try {
        const trimmed: AppliedState = {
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
        writeFileSync(statePath(gameinfoPath), JSON.stringify(trimmed), 'utf-8');
    } catch {
        // Best-effort: losing the sidecar only degrades wiped-detection to
        // "not applied"; it must never fail the apply/remove itself.
    }
}

function clearAppliedState(gameinfoPath: string): void {
    try {
        const file = statePath(gameinfoPath);
        if (existsSync(file)) unlinkSync(file);
    } catch {
        // Best-effort, as above.
    }
}
