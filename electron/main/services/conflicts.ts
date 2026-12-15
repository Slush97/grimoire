import * as modsService from './mods';
import type { Mod } from './mods';
import { parseVpkDirectoriesAsync, type VpkParseStats } from './vpk';
import { loadSettings } from './settings';
import * as metadataService from './metadata';

/**
 * Build a stable order-independent key for a pair of mod ids or identities.
 * Sorts the two values so detection order doesn't matter when checking the ignored list.
 */
export function conflictPairKey(a: string, b: string): string {
    return a < b ? `${a}::${b}` : `${b}::${a}`;
}

// Files to ignore when checking for conflicts (non-game metadata files)
const IGNORED_CONFLICT_FILES = new Set([
    'readme.txt',
    'readme.md',
    'license.txt',
    'license.md',
    'credits.txt',
    'changelog.txt',
    'info.txt',
    // Grimoire imprint metadata (and the legacy pre-redo companion): embedded at
    // the VPK root by the imprint/merge repack, inert to the game, and present in
    // every imprinted mod, so two imprinted mods would otherwise always "conflict".
    'addoninfo.txt',
    'modinfo.json',
    'grimoire_meta.json',
]);

// Exact paths of Source 2 compiler artifacts that any mod touching a given
// subsystem co-ships, regardless of what it actually changes. The panorama
// image compiler writes panorama/image_compiler.vdata_c (an atlas/manifest)
// into every mod that includes any panorama image, so two unrelated mods that
// each touched panorama collide on it even though the real assets they edit
// don't overlap (those are still detected on their own paths). Same class of
// false positive as the default fallback textures below; matched by full path
// so a legitimately-named file elsewhere isn't swept up.
const IGNORED_CONFLICT_PATHS = new Set([
    'panorama/image_compiler.vdata_c',
]);

// Every .txt in the citadel and core paks lives under one of these (bar three
// root-level tool files no mod overrides), and they are real game data: mods
// ship resource/localization/*.txt to rename heroes, so a shared one is a true
// overlap. A .txt anywhere else is a note the game never opens, such as a
// readme or DeadlockForge's deadlockforge/made_with_dlf.txt.
const GAME_READ_TXT_PREFIXES = ['cfg/', 'panorama/', 'resource/', 'scripts/', 'soundstacks/', 'tools/'];

// Path prefixes for files the VPK packer commonly bundles even when the mod
// doesn't really touch them. Two mods both shipping a copy of the engine's
// default fallback textures isn't a real conflict between them — it's just
// the packer dragging in shared dependencies. Filtering these prevents false
// positives like "Graves Shirt vs Ghost Bride Vindicta" caused entirely by
// materials/default/default_*_tga_*.vtex_c overlaps.
const IGNORED_CONFLICT_PREFIXES = [
    'materials/default/default_',
];

/**
 * Check if a file path should be ignored for conflict detection
 */
export function shouldIgnoreFile(filePath: string): boolean {
    const normalizedPath = filePath.toLowerCase();
    if (IGNORED_CONFLICT_PATHS.has(normalizedPath)) return true;
    const fileName = normalizedPath.split('/').pop() || normalizedPath;
    if (IGNORED_CONFLICT_FILES.has(fileName)) return true;
    if (fileName.endsWith('.txt') && !GAME_READ_TXT_PREFIXES.some((prefix) => normalizedPath.startsWith(prefix))) {
        return true;
    }
    for (const prefix of IGNORED_CONFLICT_PREFIXES) {
        if (normalizedPath.startsWith(prefix)) return true;
    }
    return false;
}

interface ConflictFileIndex {
    sources: string[][];
    filesByMod: string[][];
    ownersByFile: Map<string, number[]>;
}

// The VPK parser reuses arrays while its (path, mtime, size) fingerprint and
// invalidation epoch are unchanged. Keep just the latest index, and rebuild
// when any source array or its position changes. Settings are applied later
// so ignores and metadata edits never require invalidating this index.
let lastFileIndex: ConflictFileIndex | undefined;

function conflictFileIndex(sources: string[][]): ConflictFileIndex {
    const previous = lastFileIndex;
    if (previous && previous.sources.length === sources.length &&
        sources.every((files, i) => files === previous.sources[i])) {
        return previous;
    }

    // Track first owner as a bare index so unique paths (99%+ of a real VPK)
    // never allocate a [i] array or a per-mod Set. Only paths seen in 2+ mods
    // are promoted to owner lists and retained in filesByMod.
    const firstOwner = new Map<string, number>();
    const ownersByFile = new Map<string, number[]>();
    const sharedModFlags = new Uint8Array(sources.length);

    for (let i = 0; i < sources.length; i++) {
        const files = sources[i];
        for (let f = 0; f < files.length; f++) {
            const file = files[f];
            const first = firstOwner.get(file);
            if (first === undefined) {
                firstOwner.set(file, i);
                continue;
            }
            if (first === i) continue; // Duplicate within the same mod
            let owners = ownersByFile.get(file);
            if (!owners) {
                if (shouldIgnoreFile(file)) {
                    // Mark with -1 sentinel so subsequent mods skip shouldIgnoreFile too.
                    firstOwner.set(file, -1);
                    continue;
                }
                owners = [first, i];
                ownersByFile.set(file, owners);
                sharedModFlags[first] = 1;
                sharedModFlags[i] = 1;
            } else if (first === -1) {
                continue;
            } else if (owners[owners.length - 1] !== i) {
                owners.push(i);
                sharedModFlags[i] = 1;
            }
        }
    }

    const filesByMod: string[][] = new Array(sources.length);
    for (let i = 0; i < sources.length; i++) {
        if (!sharedModFlags[i]) {
            filesByMod[i] = [];
            continue;
        }
        const files = sources[i];
        const shared: string[] = [];
        const seen = new Set<string>();
        for (let f = 0; f < files.length; f++) {
            const file = files[f];
            if (ownersByFile.has(file) && !seen.has(file)) {
                seen.add(file);
                shared.push(file);
            }
        }
        filesByMod[i] = shared;
    }

    lastFileIndex = {
        sources,
        filesByMod,
        ownersByFile,
    };
    return lastFileIndex;
}

export interface ModConflict {
    modA: string;      // mod ID
    modAName: string;  // mod display name
    modB: string;      // mod ID
    modBName: string;  // mod display name
    modAIdentity: string; // stable ignore identity
    modBIdentity: string; // stable ignore identity
    ignoreKey: string;    // stable sorted pair key
    conflictType: 'priority' | 'file';
    details: string;
    /** For `file` conflicts: every overlapping path still flagged for this pair
     *  (after subtracting any individually ignored files). Drives the per-file
     *  ignore UI. Undefined for `priority` conflicts. */
    files?: string[];
}

function normalizeIdentityPart(value: string): string {
    return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** The addon folder an enabled mod lives in, derived from its metaKey: the bare
 *  filename (no slash) means the base citadel/addons; `addonsN/<file>` means
 *  overflow folder N. Used to scope pakNN priority-collision grouping per folder. */
function folderOf(mod: Mod): string {
    const slash = mod.metaKey.indexOf('/');
    return slash === -1 ? 'addons' : mod.metaKey.slice(0, slash);
}

/** Message for a priority (same-slot) conflict. Two mods only reach here when
 *  they share a folder AND a pakNN, so naming the slot (and the overflow folder,
 *  when not base) is enough to tell the user which slot to change. */
function priorityConflictDetail(mod: Mod): string {
    const folder = folderOf(mod);
    const pak = `pak${String(mod.priority).padStart(2, '0')}`;
    return folder === 'addons' ? `Both use ${pak}` : `Both use ${folder}/${pak}`;
}

/** Header line for a file (overlapping-path) conflict. Caps the inline preview
 *  at three names; the full list rides along on ModConflict.files for the
 *  per-file ignore UI. */
function fileConflictDetail(files: string[]): string {
    return `${files.length} shared file(s): ${files.slice(0, 3).join(', ')}${files.length > 3 ? '...' : ''}`;
}

function modConflictIdentityFromMeta(
    mod: Mod,
    metadata: metadataService.ModMetadata | undefined,
    knownMtimeMs?: number
): string {
    if (typeof metadata?.gameBananaId === 'number' && metadata.gameBananaId > 0) {
        if (typeof metadata.gameBananaFileId === 'number' && metadata.gameBananaFileId > 0) {
            return `gb:${metadata.gameBananaId}:file:${metadata.gameBananaFileId}`;
        }
        if (metadata.sourceFileName) {
            return `gb:${metadata.gameBananaId}:source:${normalizeIdentityPart(metadata.sourceFileName)}`;
        }
        return `gb:${metadata.gameBananaId}:mod`;
    }

    if (knownMtimeMs !== undefined && Number.isFinite(knownMtimeMs)) {
        return `local:${mod.size}:${Math.trunc(knownMtimeMs)}`;
    }
    const parsed = Date.parse(mod.installedAt);
    const installedStamp = Number.isFinite(parsed)
        ? String(parsed)
        : normalizeIdentityPart(mod.installedAt);
    return `local:${mod.size}:${installedStamp}`;
}

export function modConflictIdentity(mod: Mod): string {
    return modConflictIdentityFromMeta(mod, metadataService.getModMetadata(mod.metaKey));
}

function readMetadataSnapshot(): metadataService.ModMetadataMap | null {
    // Load the sidecar map once per scan when available (avoids repeating
    // statSync(settings.json) + statSync(metadata.json) for every enabled mod).
    // Unit tests that mock only `getModMetadata` fall back cleanly.
    try {
        const loadMetadata = metadataService.loadMetadata;
        return typeof loadMetadata === 'function' ? loadMetadata() : null;
    } catch {
        return null;
    }
}

export function migrateIgnoredConflictKeysForMods(keys: string[], mods: Mod[]): string[] {
    const idToIdentity = new Map<string, string>();
    for (const mod of mods) {
        idToIdentity.set(mod.id, modConflictIdentity(mod));
    }

    const migrated = keys.map((key) => {
        const parts = key.split('::');
        if (parts.length !== 2) return key;

        const modAIdentity = idToIdentity.get(parts[0]);
        const modBIdentity = idToIdentity.get(parts[1]);
        if (!modAIdentity || !modBIdentity) return key;

        return conflictPairKey(modAIdentity, modBIdentity);
    });

    return Array.from(new Set(migrated));
}

function createConflict(
    modA: Mod,
    modB: Mod,
    modAIdentity: string,
    modBIdentity: string,
    conflictType: ModConflict['conflictType'],
    details: string,
    files?: string[]
): ModConflict {
    return {
        modA: modA.id,
        modAName: modA.name,
        modB: modB.id,
        modBName: modB.name,
        modAIdentity,
        modBIdentity,
        ignoreKey: conflictPairKey(modAIdentity, modBIdentity),
        conflictType,
        details,
        files,
    };
}

interface ConflictResultCache {
    deadlockPath: string;
    modSignature: string;
    ignoreSignature: string;
    sources: string[][];
    conflicts: ModConflict[];
}

let lastConflictResult: ConflictResultCache | undefined;

function buildIgnoreSignature(settings: ReturnType<typeof loadSettings>): string {
    if (settings.ignoreConflictsByDefault) return 'all';
    const ignored = settings.ignoredConflicts;
    const ignoredMods = settings.ignoredConflictMods;
    const ignoredGlobal = settings.ignoredConflictFilesGlobal;
    const ignoredFiles = settings.ignoredConflictFiles;
    const hasFiles = ignoredFiles && Object.keys(ignoredFiles).length > 0;
    if (!ignored?.length && !ignoredMods?.length && !ignoredGlobal?.length && !hasFiles) {
        return '';
    }
    return JSON.stringify([ignored ?? [], ignoredMods ?? [], ignoredGlobal ?? [], ignoredFiles ?? {}]);
}

/**
 * Detect conflicts between installed mods
 * Two mods conflict if they have overlapping file paths.
 */
export async function detectConflicts(deadlockPath: string): Promise<ModConflict[]> {
    // Track scan duration + cache hit rate so user-supplied diagnostic
    // reports tell us whether the conflict scan is actually the thing
    // freezing the main process on their machine. Without this we can
    // only infer from code review.
    const scanStart = Date.now();
    const vpkStats: VpkParseStats = { hits: 0, misses: 0 };

    const mods = await modsService.scanMods(deadlockPath, { enabledOnly: true });
    const metaMap = readMetadataSnapshot();
    const lookupMeta = (metaKey: string) => (metaMap ? metaMap[metaKey] : metadataService.getModMetadata(metaKey));

    // The Locker cosmetics VPK and the Locker sound VPK deliberately override
    // the paths of the mods they pulled from (that's how a chosen card / sound
    // wins), so they would otherwise report a file conflict against every
    // source. Exclude them.
    const enabledMods: Mod[] = [];
    const identityByIndex: string[] = [];
    const knownStats = new Map<string, { mtimeMs: number; size: number }>();
    let readStatSnapshot: ((mod: Mod) => { mtimeMs: number; size: number } | undefined) | undefined;
    try {
        const fn = modsService.getModStatSnapshot;
        if (typeof fn === 'function') readStatSnapshot = fn;
    } catch {
        // Unit tests mocking only `scanMods` omit `getModStatSnapshot`.
    }
    for (const m of mods) {
        if (!m.enabled) continue;
        const meta = lookupMeta(m.metaKey);
        if (meta?.lockerCosmetics || meta?.lockerSounds) continue;
        const st = readStatSnapshot?.(m);
        enabledMods.push(m);
        identityByIndex.push(modConflictIdentityFromMeta(m, meta, st?.mtimeMs));
        if (st) knownStats.set(m.path, st);
    }

    if (enabledMods.length < 2) {
        lastFileIndex = undefined;
        lastConflictResult = undefined;
        console.log(`[detectConflicts] enabled=${enabledMods.length} took=${Date.now() - scanStart}ms (trivial)`);
        return [];
    }

    const settings = loadSettings();
    if (settings.ignoreConflictsByDefault) {
        lastConflictResult = undefined;
        return [];
    }

    // Parse VPK file lists. Cache hits resolve immediately in O(1); misses use
    // pooled async reads (worker pool for huge batches). Reuse exact file stats
    // already captured by scanMods so warm scans avoid repeating 60+ statSyncs.
    const parsedVpks = await parseVpkDirectoriesAsync(
        enabledMods.map((mod) => mod.path),
        { stats: vpkStats, knownStats: knownStats.size > 0 ? knownStats : undefined }
    );

    const modsWithFiles: Mod[] = [];
    const modsWithFilesIdentity: string[] = [];
    const sources: string[][] = [];
    const modSigParts = new Array<string>(enabledMods.length);
    for (let i = 0; i < enabledMods.length; i++) {
        const mod = enabledMods[i];
        const identity = identityByIndex[i];
        modSigParts[i] = `${mod.id}\0${mod.name}\0${mod.metaKey}\0${folderOf(mod)}\0${mod.priority}\0${identity}`;
        const files = parsedVpks.get(mod.path);
        if (files && files.length > 0) {
            modsWithFiles.push(mod);
            modsWithFilesIdentity.push(identity);
            sources.push(files);
        }
    }

    const modSignature = modSigParts.join('\n');
    const ignoreSignature = buildIgnoreSignature(settings);
    const cached = lastConflictResult;
    if (
        cached &&
        cached.deadlockPath === deadlockPath &&
        cached.modSignature === modSignature &&
        cached.ignoreSignature === ignoreSignature &&
        cached.sources.length === sources.length &&
        sources.every((files, i) => files === cached.sources[i])
    ) {
        return cached.conflicts.slice();
    }

    const conflicts: ModConflict[] = [];

    // Priority conflicts (same pak number). Track which pairs are already
    // reported so the later file-conflict pass skips them in O(1).
    const reportedPairs = new Set<string>();
    const markReported = (a: Mod, b: Mod) => reportedPairs.add(conflictPairKey(a.id, b.id));
    const wasReported = (a: Mod, b: Mod) => reportedPairs.has(conflictPairKey(a.id, b.id));

    const priorityMap = new Map<string, Array<{ mod: Mod; identity: string }>>();
    for (let i = 0; i < enabledMods.length; i++) {
        const mod = enabledMods[i];
        const key = `${folderOf(mod)}#${mod.priority}`;
        const existing = priorityMap.get(key);
        const entry = { mod, identity: identityByIndex[i] };
        if (existing) existing.push(entry);
        else priorityMap.set(key, [entry]);
    }

    for (const modsWithPriority of priorityMap.values()) {
        if (modsWithPriority.length > 1) {
            for (let i = 0; i < modsWithPriority.length; i++) {
                for (let j = i + 1; j < modsWithPriority.length; j++) {
                    const a = modsWithPriority[i];
                    const b = modsWithPriority[j];
                    conflicts.push(createConflict(a.mod, b.mod, a.identity, b.identity, 'priority', priorityConflictDetail(a.mod)));
                    markReported(a.mod, b.mod);
                }
            }
        }
    }

    const ignoredFilesByKey = new Map<string, Set<string>>();
    for (const [key, files] of Object.entries(settings.ignoredConflictFiles ?? {})) {
        if (Array.isArray(files) && files.length > 0) {
            ignoredFilesByKey.set(key, new Set(files));
        }
    }
    const globalIgnored = new Set(settings.ignoredConflictFilesGlobal ?? []);

    // Index file owners instead of walking every file for every possible pair.
    const index = conflictFileIndex(sources);

    for (let i = 0; i < modsWithFiles.length; i++) {
        const modA = modsWithFiles[i];
        const identityA = modsWithFilesIdentity[i];
        const overlapsByMod = new Map<number, string[]>();
        for (const file of index.filesByMod[i]) {
            if (globalIgnored.has(file)) continue;
            for (const j of index.ownersByFile.get(file)!) {
                if (j <= i || wasReported(modA, modsWithFiles[j])) continue;
                const overlapping = overlapsByMod.get(j);
                if (overlapping) overlapping.push(file);
                else overlapsByMod.set(j, [file]);
            }
        }
        for (const j of [...overlapsByMod.keys()].sort((a, b) => a - b)) {
            const modB = modsWithFiles[j];
            if (wasReported(modA, modB)) continue;
            const overlapping = overlapsByMod.get(j)!;

            if (overlapping.length > 0) {
                const identityB = modsWithFilesIdentity[j];
                const ignoreKey = conflictPairKey(identityA, identityB);
                const ignoredForPair = ignoredFilesByKey.get(ignoreKey);
                const remaining = ignoredForPair
                    ? overlapping.filter((file) => !ignoredForPair.has(file))
                    : overlapping;

                if (remaining.length > 0) {
                    conflicts.push(createConflict(
                        modA,
                        modB,
                        identityA,
                        identityB,
                        'file',
                        fileConflictDetail(remaining),
                        remaining
                    ));
                    markReported(modA, modB);
                }
            }
        }
    }

    const ignored = new Set(settings.ignoredConflicts ?? []);
    const ignoredMods = new Set(settings.ignoredConflictMods ?? []);
    const filtered = conflicts.filter((c) =>
        !ignored.has(c.ignoreKey) &&
        !ignored.has(conflictPairKey(c.modA, c.modB)) &&
        !ignoredMods.has(c.modAIdentity) &&
        !ignoredMods.has(c.modBIdentity)
    );

    lastConflictResult = {
        deadlockPath,
        modSignature,
        ignoreSignature,
        sources,
        conflicts: filtered,
    };

    console.log(
        `[detectConflicts] enabled=${enabledMods.length} ` +
        `pairs=${filtered.length} ` +
        `vpkCache=${vpkStats.hits}/${vpkStats.hits + vpkStats.misses} ` +
        `took=${Date.now() - scanStart}ms`
    );
    return filtered.slice();
}
