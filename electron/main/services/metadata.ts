import { createHash } from 'crypto';
import { createReadStream, readFileSync, writeFileSync, existsSync, renameSync, unlinkSync, statSync, mkdirSync, copyFileSync, readdirSync } from 'fs';
import { join, dirname, basename } from 'path';
import { metaKeyFor } from './deadlock';
import { listInstalledUserVpks } from './modLibrary';
import { resolveVpkIdentity } from './vpkIdentity';
import { getMetadataPath as metadataPathForMode } from '../utils/paths';
import { isDevModeEnabled } from './settings';
import { normalizeCategoryLabel } from '../../../src/lib/categoryPaths';

export interface ModMetadata {
    complock?: import('../../../src/types/complock').CompLockModuleMeta;
    movementFx?: import('../../../src/lib/movementFx').MovementFxChoice;
    modName?: string;      // The human-readable mod name from GameBanana
    /** GameBanana submitter name, captured at download time. Absent for local
     *  mods. Embedded into the imprint (addonauthor / modinfo.author). */
    author?: string;
    thumbnailUrl?: string;
    audioUrl?: string;     // GameBanana audio preview URL (Sound mods)
    gameBananaId?: number;
    gameBananaFileId?: number; // The specific file ID that was downloaded
    vpkIndex?: number;      // Size-sorted index inside a multi-VPK GameBanana file
    archiveVpkPath?: string; // Where the VPK sat in the downloaded archive ("<variant folder>/<name>"); maps parts across updates
    categoryId?: number;
    categoryName?: string; // Hero/category name from GameBanana
    sourceSection?: string;
    nsfw?: boolean;
    isArchived?: boolean;   // True when the downloaded GameBanana file is from the archived files list
    sha256?: string;       // Canonical VPK identity, including an embedded original hash
    variantLabel?: string;  // User-provided label to disambiguate variants of the same mod
    fileDescription?: string;  // GameBanana file "header" (_sDescription) — author's per-file label, used as fallback when the user hasn't named the variant
    sourceFileName?: string;   // Original GameBanana filename stem (e.g. "galaxy_rem_gold") — used as a label fallback when the author didn't set a file header
    /** User-defined variant group. Downloaded and imported members retain their
     *  own identity; localImport distinguishes origin inside mixed groups. */
    localGroupId?: string;
    /** Import origin, independent of embedded GameBanana identity. Legacy entries infer it. */
    localImport?: boolean;
    /** Explicit hero assignment or a preserved legacy local identity.
     *  New automatic results are payload-specific and live in heroDetection. */
    lockerHero?: string;
    tagOverrides?: import('../../../src/types/mod').ModTagOverrides;
    /** Provenance for lockerHero. Missing values are legacy inferred tags. */
    lockerHeroSource?: import('../../../src/types/mod').LockerHeroSource;
    /** Fingerprinted Sound, WiP, HUD, or conservative local-file hero detection. */
    heroDetection?: import('../../../src/types/mod').InstalledHeroDetection;
    propDetection?: import('../../../src/types/mod').InstalledPropDetection;
    bodyModelDetection?: import('../../../src/types/mod').InstalledBodyModelDetection;
    /** Legacy local inference marker, retained with existing local metadata. */
    lockerHeroVpkChecked?: boolean;
    /** Preserved local General classification or an explicit manual override.
     *  Linked submissions otherwise derive their classification from categories. */
    globalType?: import('../../../src/types/mod').GlobalModType | null;
    /** Identifies new manual choices, including null for explicitly unassigned. */
    globalTypeSource?: 'manual';
    /** Legacy local classifier stamp, preserved with existing local metadata. */
    globalTypeClassifierVersion?: number;
    /** Set when this VPK was produced by mergeMods. The share code +
     *  source list are the unroll payload. */
    merged?: import('../../../src/types/mod').MergedModInfo;
    /** Set when this VPK was handed over by deadlockforge.net through the local
     *  install bridge (see services/forgeBridge.ts). Presence marks the mod as
     *  forge-built so the UI can show the bundled DeadlockForge badge rather
     *  than a GameBanana thumbnail (there is none to fetch). */
    forgeInstall?: import('../../../src/types/mod').ForgeInstallInfo;
    /** Set on the single Locker cosmetics VPK that holds applied hero cards.
     *  The card selection set; rebuilt on every apply/revert. Presence marks
     *  the VPK as Locker-managed so other surfaces hide it. */
    lockerCosmetics?: import('../../../src/types/mod').LockerCosmeticsInfo;
    /** Set on the single Locker-managed sound VPK that holds applied per-ability
     *  sounds. The selection set; rebuilt on every apply/revert. Presence marks
     *  the VPK as Locker-managed so other surfaces hide it. Separate from
     *  lockerCosmetics (disjoint paths, independent lifecycle). */
    lockerSounds?: import('../../../src/types/mod').LockerSoundsInfo;
    /** Set on the single Locker-managed colors VPK that holds applied ability
     *  recolors. The selection set; rebuilt on every apply/revert. Presence
     *  marks the VPK as Locker-managed. Separate from lockerCosmetics/lockerSounds
     *  (disjoint paths, independent lifecycle). */
    lockerColors?: import('../../../src/types/mod').LockerColorsInfo;
    /** Set on the single Locker-managed trippy-skins VPK that holds applied
     *  procedural skin paints. The selection set; rebuilt on every apply/revert.
     *  Presence marks the VPK as Locker-managed. Separate from lockerColors
     *  (disjoint paths: body/weapon materials vs particles). */
    lockerTrippySkins?: import('../../../src/types/mod').LockerTrippySkinsInfo;
    /** Per-ability sound classification from the VPK file tree:
     *  an AbilitySoundClassification when the mod has recognized
     *  hero ability/VO sounds, `null` when classified and it has none, and
     *  `undefined` when not yet classified (so enrichMod skips the re-parse). */
    abilitySounds?: import('../../../src/types/mod').AbilitySoundClassification | null;
    /** Set when this VPK was built from a user GLB via the soul-container
     *  import. The orientation/glow transform + tracking status; presence marks
     *  the slot for idempotent re-import (replace the previous build). */
    soulImport?: import('../../../src/types/mod').SoulContainerImportInfo;
    /** Set when this VPK was built from a user GLB via the Spirit Urn import.
     *  The orientation/span transform + tracking status; presence marks the slot
     *  for idempotent re-import (replace the previous build). */
    urnImport?: import('../../../src/types/mod').UrnImportInfo;
    /** Set when this VPK was built via the Foundry hero sound-swap (drop your own
     *  MP3 onto a hero sound event). Labels the mod and records what was swapped;
     *  presence marks the slot as a local sound swap. */
    soundSwap?: import('../../../src/types/mod').SoundSwapInfo;
    /** Set on a Door Stuck skin-editor overlay. Saving the same hero and
     *  sources again replaces the overlay that carries a matching target, and
     *  reopening the editor on it starts from its sources and edits. */
    skinEdit?: import('../../../src/types/skinEditor').SkinEditRecord;
    /** Load-order slot this mod last held while enabled. Disabled mods now
     *  get free-form filenames (no pakNN), so the priority is no longer encoded
     *  in the name; we stash it here on disable and try to restore it on enable
     *  when that slot is still free, so re-enabling returns the mod to roughly
     *  where it was in load order. */
    lastPriority?: number;
    /** Set once this VPK has been re-packed in place with a self-identifying
     *  `addoninfo.txt` embed (path B imprinting, see imprintMods.ts). A UI / idempotency
     *  hint only: it does NOT affect canonical identity (metadata.sha256 stays the
     *  original) and the authoritative imprinted-state is the embed itself, read via
     *  resolveVpkIdentity. */
    imprinted?: boolean;
    /** Meaningful only alongside `imprinted`: the embed exists but is legacy
     *  format or has drifted from this sidecar entry, so a re-imprint is
     *  pending work. A UI hint for the toolbar button's pending count, kept
     *  honest by the startup reconcile (backfillImprintedFlags) and cleared by
     *  every successful (re)imprint; the preflight modal stays the source of
     *  truth for what a bulk run actually does. */
    imprintStale?: boolean;
    /** Manual opt-out from update detection. When true, the renderer
     *  excludes this mod from the "update available" check even if the
     *  installed gameBananaFileId is gone from the live file list. Useful
     *  when the user wants to stay on a specific version after the author
     *  replaces or rearranges files. */
    ignoreUpdates?: boolean;
    /** User marked this mod Global: it lives in the priority root
     *  (citadel/grimoire), which the engine searches before citadel/addons, so
     *  it wins every file collision and the launch shuffle leaves it enabled.
     *  Source of truth for placement, because a disabled mod sits in .disabled/
     *  where the folder can't tell us. Undefined (not false) when unset. */
    priorityMod?: boolean;
    /** Internal list of applied metadata recovery transaction IDs stored on the
     *  synthetic `grimoire:recovery` row so replaying a leftover recovery
     *  journal after a crash or failed unlink is strictly idempotent. */
    appliedRecoveryTxIds?: string[];
}

export const RECOVERY_STATE_KEY = 'grimoire:recovery';
const MAX_APPLIED_RECOVERY_TX_IDS = 64;

function isSyntheticMetadataKey(key: string): boolean {
    return key.startsWith('locker:') || key.startsWith('grimoire:');
}

export type ModMetadataMap = Record<string, ModMetadata>;

/** Old sidecars and backup restores must not revive retired automatic tags. */
export function sanitizeLinkedModMetadata(metadata: ModMetadata): ModMetadata {
    if (!(typeof metadata?.gameBananaId === 'number' && metadata.gameBananaId > 0)) return metadata;
    let result = metadata;
    const remove = (key: keyof ModMetadata) => {
        if (!Object.prototype.hasOwnProperty.call(result, key)) return;
        if (result === metadata) result = { ...metadata };
        delete result[key];
    };
    if (metadata.globalTypeSource !== 'manual') remove('globalType');
    remove('globalTypeClassifierVersion');
    if ((metadata.sourceSection === 'Sound' || metadata.sourceSection === 'Wip')
        && metadata.lockerHeroSource !== 'manual') {
        remove('lockerHero');
        remove('lockerHeroSource');
        remove('lockerHeroVpkChecked');
    }
    return result;
}

type CategoryMetadataResolver = (row: ModMetadata) => { id: number; name: string } | undefined;

function sanitizeMetadata(metadata: ModMetadataMap, resolveCategory?: CategoryMetadataResolver): ModMetadataMap {
    let result = metadata;
    for (const [key, row] of Object.entries(metadata)) {
        let sanitized = sanitizeLinkedModMetadata(row);
        if (resolveCategory && typeof row.gameBananaId === 'number' && row.gameBananaId > 0) {
            const category = resolveCategory(row);
            const name = category && normalizeCategoryLabel(category.name);
            if (category && (category.id !== row.categoryId || name !== row.categoryName)) {
                sanitized = {
                    ...sanitized,
                    categoryId: category.id,
                    categoryName: name,
                };
            }
        }
        if (sanitized === row) continue;
        if (result === metadata) result = { ...metadata };
        result[key] = sanitized;
    }
    return result;
}

/**
 * Whether a sidecar row records an identity: a GameBanana link, a name, a
 * Grimoire-built VPK, or a choice the user made about the file. Startup gives
 * unknown VPKs rows for hashes and automatic hints too. Those fields alone
 * do not mean Grimoire manages the file.
 */
export function hasModIdentity(meta: ModMetadata): boolean {
    return (
        meta.gameBananaId !== undefined ||
        (typeof meta.modName === 'string' && meta.modName.trim().length > 0) ||
        meta.lockerHeroSource === 'manual' ||
        meta.globalTypeSource === 'manual' ||
        meta.tagOverrides !== undefined ||
        meta.merged !== undefined ||
        meta.forgeInstall !== undefined ||
        meta.complock !== undefined ||
        meta.lockerCosmetics !== undefined ||
        meta.lockerSounds !== undefined ||
        meta.lockerColors !== undefined ||
        meta.lockerTrippySkins !== undefined ||
        meta.soulImport !== undefined ||
        meta.urnImport !== undefined ||
        meta.soundSwap !== undefined ||
        meta.localGroupId !== undefined ||
        meta.priorityMod !== undefined
    );
}

// In-memory cache of the parsed metadata.json. Without this, every enrichMod
// call (one per installed mod) re-reads + re-parses the whole sidecar from
// disk on the main thread; users with many mods see noticeable freezes on
// import/get-mods. Invalidated via (path, mtimeMs, size), so mode changes and
// external writes get picked up. saveMetadata refreshes it eagerly to avoid
// an immediate re-read after we just wrote.
interface MetadataCacheEntry {
    path: string;
    mtimeMs: number;
    size: number;
    data: ModMetadataMap;
}
let metadataCache: MetadataCacheEntry | null = null;

export function getMetadataPath(): string {
    return metadataPathForMode(isDevModeEnabled());
}

export function metadataBackupDirectory(path = getMetadataPath()): string {
    return join(dirname(path), `${basename(path, '.json')}.backups`);
}

/**
 * Load metadata, optionally repairing old categories from the local catalog.
 * Only changed data is written; unavailable categories retain their saved values.
 */
export function loadMetadata(resolveCategory?: CategoryMetadataResolver): ModMetadataMap {
    const path = getMetadataPath();

    if (!existsSync(path)) {
        metadataCache = null;
        return {};
    }

    let stat: ReturnType<typeof statSync>;
    let data: ModMetadataMap;
    try {
        stat = statSync(path);
        if (
            metadataCache &&
            metadataCache.path === path &&
            metadataCache.mtimeMs === stat.mtimeMs &&
            metadataCache.size === stat.size
        ) {
            if (!resolveCategory) return metadataCache.data;
            data = metadataCache.data;
        } else {
            const content = readFileSync(path, 'utf-8');
            data = JSON.parse(content) as ModMetadataMap;
        }
    } catch (error) {
        // Returning {} here means every writer that follows treats "I could not
        // read the sidecar" as "there is nothing in the sidecar", and the first
        // one to save (setModMetadata on the next scan, or the startup
        // backfillMissingMetadataHashes, which mints a hash-only row per VPK)
        // commits that as fact. Copy the unreadable bytes aside first so the
        // real content outlives the overwrite: a truncated file after an
        // unclean shutdown, or a read that lost a race with antivirus, is then
        // recoverable instead of being the same total loss by a slower route.
        console.warn('[Metadata] Failed to load metadata, returning empty:', error);
        backupMetadataSidecar('unreadable');
        metadataCache = null;
        return {};
    }

    // Keep migration errors outside the read/parse fallback: a failed backup
    // or atomic write must leave the existing sidecar available for retry.
    const sanitized = sanitizeMetadata(data, resolveCategory);
    if (sanitized !== data) {
        metadataCache = null;
        if (!backupMetadataSidecar('pre-category-tags')) {
            throw new Error('Cannot migrate mod tags without a metadata backup.');
        }
        saveMetadata(sanitized);
        return sanitized;
    }
    metadataCache = { path, mtimeMs: stat.mtimeMs, size: stat.size, data };
    return data;
}

/**
 * Save mod metadata to disk atomically (P1 fix #8)
 * Uses write-to-temp-then-rename pattern to prevent corruption on crash
 */
export function saveMetadata(metadata: ModMetadataMap): void {
    const path = getMetadataPath();
    const tempPath = `${path}.tmp`;
    const sanitized = sanitizeMetadata(metadata);

    try {
        writeFileSync(tempPath, JSON.stringify(sanitized, null, 2), 'utf-8');
        renameSync(tempPath, path);
        try {
            const stat = statSync(path);
            metadataCache = { path, mtimeMs: stat.mtimeMs, size: stat.size, data: sanitized };
        } catch {
            metadataCache = null;
        }
    } catch (error) {
        try {
            if (existsSync(tempPath)) unlinkSync(tempPath);
        } catch { /* ignore */ }
        // Drop the cache, do not leave it. loadMetadata hands its cached map out
        // by reference and every mutating helper edits that object in place
        // before calling us, so a failed write leaves the cache holding changes
        // that never reached disk while its mtime/size still match the
        // untouched file. The next unrelated save would then write those
        // half-applied edits over the good file: one denied write during a
        // prune, and the rows it wanted to drop are gone at the next toggle.
        metadataCache = null;
        throw error;
    }
}

/**
 * Get metadata for a specific mod
 */
export function getModMetadata(fileName: string): ModMetadata | undefined {
    const metadata = loadMetadata();
    return metadata[fileName];
}

/** Called after a journal has replaced the sidecar outside saveMetadata. */
export function invalidateMetadataCache(): void {
    metadataCache = null;
}

/**
 * Set metadata for a specific mod
 */
export function setModMetadata(fileName: string, data: ModMetadata): void {
    const metadata = loadMetadata();
    metadata[fileName] = { ...metadata[fileName], ...data };
    saveMetadata(metadata);
}

/**
 * Set metadata and attach a SHA-256 fingerprint for the installed VPK.
 * Callers pass the path because metadata is keyed by logical pak filename and
 * the same filename may exist in either addons or .disabled.
 *
 * The stored hash is the CANONICAL identity (the original, pre-imprint
 * whole-file sha256), resolved via resolveVpkIdentity: an imprinted VPK yields
 * its embedded original hash, a pristine VPK yields its live hash (which IS
 * the original). Hashing live bytes here would re-stamp an imprinted file's
 * identity to post-imprint bytes and break every record on the original axis
 * (sha256AtMergeTime, sha256AtApplyTime, absorbed-source hiding).
 *
 * INVARIANT: `sha256` is also how saved profiles identify local mods, and the
 * resolver refuses a fileName fallback when the stored and candidate hashes
 * disagree (profileResolver.ts, refused-crossmatch). Any flow that re-stamps
 * the hash of an EXISTING non-Locker VPK in place (same fileName/slot, new
 * bytes) must call retargetProfileModSha(oldSha, newSha) afterwards, or
 * profile apply will silently stop enabling that mod. Flows that allocate a
 * fresh slot, and Locker-managed VPKs (excluded from profiles), are exempt.
 */
export async function setModMetadataWithHash(
    fileName: string,
    data: ModMetadata,
    filePath: string
): Promise<void> {
    const metadataPath = getMetadataPath();
    const { sha256 } = await resolveVpkIdentity(filePath);
    if (getMetadataPath() !== metadataPath) {
        throw new Error('The active metadata mode changed before the mod could be saved.');
    }
    setModMetadata(fileName, {
        ...data,
        sha256,
    });
}

/**
 * Backfill SHA-256 values for metadata written before hashes existed.
 * This runs without renaming/moving files; entries whose VPK no longer exists
 * are skipped and can still be pruned by the normal metadata cleanup path.
 *
 * Hashing a large VPK takes long enough that holding the mod-mutation lock for
 * it would stall every toggle, so the hashes are computed first, unlocked. They
 * are then written inside `runLocked` (a short step that re-reads the sidecar),
 * and only for files that are still the ones that were hashed: same key, size
 * and mtime. A row another writer touched while hashing is left alone.
 */
export async function backfillMissingMetadataHashes(
    deadlockPath: string,
    runLocked: (apply: () => Promise<number>) => Promise<number>
): Promise<number> {
    const metadataPath = getMetadataPath();
    const metadata = loadMetadata();
    const filesByKey = await collectInstalledVpkPaths(deadlockPath);
    const metadataKeysByLower = new Map(
        Object.keys(metadata).map((key) => [key.toLowerCase(), key])
    );
    const hashed: Array<{ key: string; lowerKey: string; filePath: string; size: number; mtimeMs: number; sha256: string }> = [];

    const hashFile = async (key: string, lowerKey: string, filePath: string): Promise<void> => {
        try {
            const stat = statSync(filePath);
            // Canonical (embed-aware) identity: an imprinted file backfills its
            // embedded original hash, never the post-imprint live bytes.
            const { sha256 } = await resolveVpkIdentity(filePath);
            hashed.push({ key, lowerKey, filePath, size: stat.size, mtimeMs: stat.mtimeMs, sha256 });
        } catch (error) {
            console.warn(`[Metadata] Failed to backfill SHA-256 for ${key}:`, error);
        }
    };

    // First repair pre-hash metadata entries that still have a VPK on disk.
    for (const [key, data] of Object.entries(metadata)) {
        if (isValidSha256(data.sha256)) continue;
        const filePath = filesByKey.get(key.toLowerCase());
        if (!filePath) continue;
        await hashFile(key, key.toLowerCase(), filePath);
    }

    // A VPK dropped straight into addons has no sidecar entry at all. Give it
    // the smallest useful row so renderer features can use content identity
    // across enable/disable renames. Unknown-mod semantics remain unchanged:
    // callers classify on gameBananaId/modName, not metadata-row existence.
    for (const [lowerKey, filePath] of filesByKey) {
        if (metadataKeysByLower.has(lowerKey)) continue;
        await hashFile(metaKeyFor(filePath), lowerKey, filePath);
    }

    if (hashed.length === 0) return 0;

    return runLocked(async () => {
        if (getMetadataPath() !== metadataPath) return 0;
        const current = await collectInstalledVpkPaths(deadlockPath);
        if (getMetadataPath() !== metadataPath) return 0;
        const latest = loadMetadata();
        const latestKeysByLower = new Map(Object.keys(latest).map((key) => [key.toLowerCase(), key]));
        let updated = 0;
        for (const entry of hashed) {
            if (current.get(entry.lowerKey) !== entry.filePath) continue;
            const stat = statSync(entry.filePath, { throwIfNoEntry: false });
            if (!stat || stat.size !== entry.size || stat.mtimeMs !== entry.mtimeMs) continue;

            const existingKey = latestKeysByLower.get(entry.lowerKey);
            if (metadataKeysByLower.has(entry.lowerKey)) {
                if (!existingKey || isValidSha256(latest[existingKey].sha256)) continue;
                latest[existingKey].sha256 = entry.sha256;
            } else {
                if (existingKey) continue;
                latest[entry.key] = { sha256: entry.sha256 };
                latestKeysByLower.set(entry.lowerKey, entry.key);
            }
            updated++;
        }
        if (updated > 0) saveMetadata(latest);
        return updated;
    });
}

// Map every installed user VPK to its absolute path, keyed by metaKey
// (lowercased) so it lines up with the metaKey-keyed metadata entries. The
// shared inventory includes Global, addons/overflow, and .disabled while
// excluding the Locker-managed reserved priority VPKs.
async function collectInstalledVpkPaths(deadlockPath: string): Promise<Map<string, string>> {
    const filesByKey = new Map<string, string>();

    for (const vpk of await listInstalledUserVpks(deadlockPath)) {
        const key = vpk.metaKey.toLowerCase();
        if (!filesByKey.has(key)) filesByKey.set(key, vpk.path);
    }

    return filesByKey;
}

function isValidSha256(value: string | undefined): boolean {
    return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
}

/**
 * Give back the identity the orphan prune took from files that were only
 * parked, not gone (Launch Vanilla used to hide Global and overflow mods from
 * it). Each current row with a hash but no identity is matched, by sha256 only
 * (slots get reused, which is what the prune guards against), against the
 * pre-prune backups, newest first; the first identified row with that hash
 * fills in the fields the current row lacks. One synchronous load-merge-save,
 * so no other metadata write can interleave. Never throws; returns the number
 * of rows recovered.
 */
export function recoverPrunedIdentities(): number {
    // Folder healing adds priorityMod even when a file has no known identity.
    const hasRecoverableIdentity = (row: ModMetadata): boolean => hasModIdentity({ ...row, priorityMod: undefined });
    try {
        const metadata = loadMetadata();
        const wanted = new Map<string, ModMetadata[]>();
        for (const [key, row] of Object.entries(metadata)) {
            if (isSyntheticMetadataKey(key) || !isValidSha256(row.sha256) || hasRecoverableIdentity(row)) continue;
            const sha = row.sha256!.toLowerCase();
            wanted.set(sha, [...(wanted.get(sha) ?? []), row]);
        }
        if (wanted.size === 0) return 0;

        const dir = metadataBackupDirectory();
        if (!existsSync(dir)) return 0;
        const backups = readdirSync(dir)
            .filter((name) => name.endsWith('_pre-prune.json'))
            .sort()
            .reverse();

        let recovered = 0;
        for (const name of backups) {
            if (wanted.size === 0) break;
            let backup: ModMetadataMap;
            try {
                backup = JSON.parse(readFileSync(join(dir, name), 'utf-8')) as ModMetadataMap;
            } catch {
                continue;
            }
            for (const old of Object.values(backup)) {
                if (!old || !isValidSha256(old.sha256) || !hasRecoverableIdentity(old)) continue;
                const sha = old.sha256!.toLowerCase();
                const rows = wanted.get(sha);
                if (!rows) continue;
                for (const row of rows) {
                    for (const [field, value] of Object.entries(old)) {
                        // A load-order slot from the old row would point at a slot that may be reused.
                        if (field === 'lastPriority' || field === 'sha256') continue;
                        const target = row as Record<string, unknown>;
                        if (target[field] === undefined) target[field] = value;
                    }
                    recovered++;
                }
                wanted.delete(sha);
            }
        }
        if (recovered > 0) saveMetadata(metadata);
        return recovered;
    } catch (error) {
        console.warn('[Metadata] Pruned-identity recovery failed:', error);
        return 0;
    }
}

/**
 * Copy the metadata sidecar into mod-metadata.backups/<timestamp>_<tag>.json
 * before a batch identity mutation (e.g. the DMM import), so a bad batch can
 * be rolled back by restoring the file. Keeps the newest `keep` backups.
 * Returns the backup path, or null when there is no sidecar yet. Never
 * throws: a failed backup must not block the operation itself, so failures
 * log a warning and return null.
 */
export function backupMetadataSidecar(tag: string, keep = 5): string | null {
    const path = getMetadataPath();
    if (!existsSync(path)) return null;

    try {
        const dir = metadataBackupDirectory(path);
        mkdirSync(dir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupPath = join(dir, `${stamp}_${tag}.json`);
        copyFileSync(path, backupPath);

        // Prune old backups: ISO-stamped names sort chronologically, so a
        // descending sort puts the newest first.
        const stale = readdirSync(dir)
            .filter((name) => name.endsWith('.json'))
            .sort()
            .reverse()
            .slice(keep);
        for (const name of stale) {
            try {
                unlinkSync(join(dir, name));
            } catch { /* ignore prune failure */ }
        }
        return backupPath;
    } catch (error) {
        console.warn('[Metadata] Sidecar backup failed:', error);
        return null;
    }
}

export async function hashFileSha256(filePath: string): Promise<string> {
    const hash = createHash('sha256');

    await new Promise<void>((resolve, reject) => {
        const stream = createReadStream(filePath);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', resolve);
    });

    return hash.digest('hex');
}

/**
 * Remove metadata for a specific mod
 */
export function removeModMetadata(fileName: string): void {
    const metadata = loadMetadata();
    delete metadata[fileName];
    saveMetadata(metadata);
}

// Alias for removeModMetadata
export const deleteModMetadata = removeModMetadata;

/**
 * Every absolute path a metaKey can name, without creating anything.
 *
 * Deliberately raw joins: getAddonsPath / getDisabledPath / getGrimoirePath all
 * mkdir their root on demand, which is exactly how a Deadlock folder that has
 * stopped resolving comes back as a clean empty tree. A function whose whole
 * job is to decide whether a file is really gone must not fabricate the folder
 * it is looking in.
 *
 * metaKeyFor produces three shapes: `grimoire/<file>` for the priority root,
 * `addonsN/<file>` for an overflow root, and a bare `<file>` otherwise, which
 * can be sitting in either citadel/addons or citadel/addons/.disabled. A
 * prefixed key also counts as live when Launch Vanilla has it parked in
 * `.disabled/<folder>/<file>` (see stashSlotPath in launch.ts).
 */
function resolveMetaKeyPaths(deadlockPath: string, key: string): string[] {
    const citadel = join(deadlockPath, 'game', 'citadel');
    const slash = key.indexOf('/');
    if (slash !== -1) {
        const folder = key.slice(0, slash);
        const file = key.slice(slash + 1);
        return [join(citadel, folder, file), join(citadel, 'addons', '.disabled', folder, file)];
    }
    return [join(citadel, 'addons', key), join(citadel, 'addons', '.disabled', key)];
}

/**
 * Drop metadata entries whose VPK no longer exists on disk.
 *
 * Older versions of deleteMod removed the .vpk file but left metadata behind,
 * keyed by the mod's metaKey. When the next mod was assigned the same pakNN_dir.vpk
 * slot, setModMetadata's merge behavior leaked the dead mod's gameBananaId,
 * categoryName, thumbnail, etc. onto the new install (issue #26). Callers
 * pass the current valid set (metaKeys) so users with pre-existing orphans
 * self-heal the next time the mods list is scanned.
 *
 * A key missing from that set is a *candidate*, never a verdict. The scan can
 * come back short for reasons that have nothing to do with the user deleting
 * anything: getAddonFolderPaths falls back to base-only when citadel/ is
 * unreadable (so every overflow-folder mod vanishes from the set at once),
 * scanFolder skips any file whose stat throws (antivirus holding one VPK), and
 * a path that stopped resolving scans as an empty tree. So confirm each
 * candidate against disk before deleting its row, and keep the row whenever the
 * file is there or we cannot tell.
 */
export function pruneOrphanMetadata(validKeys: Set<string>, deadlockPath: string): void {
    const metadata = loadMetadata();
    // Synthetic `locker:*` and `grimoire:*` keys hold internal Grimoire state
    // (Locker selection sets, applied recovery transaction IDs) rather than
    // scanned filenames, so they must never be treated as orphans.
    const candidates = Object.keys(metadata).filter(
        (key) => !isSyntheticMetadataKey(key) && !validKeys.has(key),
    );
    if (candidates.length === 0) return;

    const orphans = candidates.filter(
        (key) => !resolveMetaKeyPaths(deadlockPath, key).some((path) => existsSync(path)),
    );
    const kept = candidates.length - orphans.length;
    if (kept > 0) {
        console.warn(
            `[Metadata] ${kept} of ${candidates.length} prune candidates are still on disk; the scan missed them. Keeping their metadata.`
        );
    }
    if (orphans.length === 0) return;

    // Last line of defence, for the case the check above cannot see: when the
    // whole install is gone, every path misses and every row looks orphaned. A
    // prune that empties a populated sidecar is never a self-heal. Deleting a
    // mod drops its own row synchronously (deleteMod -> removeModMetadata), so
    // orphans are always a minority left behind by an older version or an
    // outside-Grimoire delete. The cost of keeping an orphan is one stale name
    // on a recycled pakNN slot; the cost of the wipe is every name, GameBanana
    // id, thumbnail and hero assignment the user has.
    if (validKeys.size === 0) {
        console.warn(
            `[Metadata] Refusing to prune ${orphans.length} entries against an empty scan: that would clear the sidecar, and no mod list is worth that.`
        );
        return;
    }

    // Cheap insurance on the one operation here that destroys user data. Runs
    // only on a real prune, which is rare (orphans are normally zero), and
    // keeps the last 5.
    backupMetadataSidecar('pre-prune');
    for (const key of orphans) {
        delete metadata[key];
    }
    saveMetadata(metadata);
}

/**
 * Strict metadata loader for transactional writes and deferred recovery.
 * Unlike `loadMetadata()`, refuses to silently return `{}` when an existing
 * sidecar cannot be read or parsed, preventing a transient read error from
 * overwriting existing mod identities with an empty map.
 */
export function loadMetadataStrict(): ModMetadataMap {
    const path = getMetadataPath();
    if (!existsSync(path)) {
        metadataCache = null;
        return {};
    }
    try {
        // Always read live bytes from disk for transactional writes and
        // recovery so permission changes or external edits are never masked
        // by a stale in-memory cache.
        const stat = statSync(path);
        const content = readFileSync(path, 'utf-8');
        const parsed = JSON.parse(content) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Metadata sidecar root is not a JSON object');
        }
        const data = parsed as ModMetadataMap;
        metadataCache = { path, mtimeMs: stat.mtimeMs, size: stat.size, data };
        return data;
    } catch (error) {
        metadataCache = null;
        throw error;
    }
}

/**
 * Atomically migrate metadata for a batch of rename operations.
 *
 * Why batched: when several mods are renamed in one operation (e.g. reorder),
 * a naive loop of setModMetadata(new) + removeModMetadata(old) can clobber
 * values whenever one mod's new name equals another mod's old name. This
 * happens whenever priorities compact (pak03 → pak01 while pak01 → pak02).
 *
 * Snapshot all source values first, delete all old keys, then write all new
 * keys in one load/save cycle.
 */
export function migrateModMetadata(
    migrations: Array<{ from: string; to: string }>
): void {
    if (migrations.length === 0) return;

    const metadata = loadMetadataStrict();

    const pending = migrations
        .filter((m) => m.from !== m.to)
        .map((m) => ({ from: m.from, to: m.to, data: metadata[m.from] }))
        .filter((m) => m.data !== undefined);

    if (pending.length === 0) return;

    for (const m of pending) {
        delete metadata[m.from];
    }
    for (const m of pending) {
        metadata[m.to] = m.data!;
    }

    saveMetadata(metadata);
}

/**
 * Apply key migrations and per-key metadata patches in a single atomic save.
 * If saving fails, mod-metadata.json on disk is untouched and the in-memory
 * cache is invalidated (via saveMetadata).
 *
 * When `options.recoveryTxId` is provided, the transaction ID is committed in
 * the same atomic save under `grimoire:recovery`. Replaying an already-applied
 * `recoveryTxId` returns `false` without modifying or rewriting metadata.
 */
export function applyModMetadataBatch(
    migrations: Array<{ from: string; to: string }>,
    patches: Array<{ key: string; patch: Partial<ModMetadata> }> = [],
    options?: { recoveryTxId?: string }
): boolean {
    if (migrations.length === 0 && patches.length === 0) return false;

    const metadata = loadMetadataStrict();
    const txId = options?.recoveryTxId;
    const appliedTxIds = metadata[RECOVERY_STATE_KEY]?.appliedRecoveryTxIds ?? [];
    if (txId && appliedTxIds.includes(txId)) {
        return false;
    }

    const pending = migrations
        .filter((m) => m.from !== m.to)
        .map((m) => ({ from: m.from, to: m.to, data: metadata[m.from] }))
        .filter((m) => m.data !== undefined);

    for (const m of pending) {
        delete metadata[m.from];
    }
    for (const m of pending) {
        metadata[m.to] = m.data!;
    }
    for (const { key, patch } of patches) {
        const next: ModMetadata = { ...(metadata[key] ?? {}), ...patch };
        for (const [field, value] of Object.entries(next)) {
            if (value === undefined) delete (next as Record<string, unknown>)[field];
        }
        if (Object.keys(next).length === 0) delete metadata[key];
        else metadata[key] = next;
    }

    if (txId) {
        metadata[RECOVERY_STATE_KEY] = {
            appliedRecoveryTxIds: [...appliedTxIds, txId].slice(-MAX_APPLIED_RECOVERY_TX_IDS),
        };
    }

    saveMetadata(metadata);
    return true;
}
