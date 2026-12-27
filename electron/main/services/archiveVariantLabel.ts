/**
 * Pure archive-folder and variant-label resolution for extracted VPKs.
 *
 * Deadlock mods on GameBanana are frequently archived with game-install
 * boilerplate folders (`addons/holliday_remodel_dir.vpk`,
 * `game/citadel/addons/pak01_dir.vpk`, or a single wrapper folder named after
 * the mod). Treating that parent folder unconditionally as a `variantLabel`
 * shadows the GameBanana file's real `fileDescription` and `sourceFileName`,
 * turning every installed variant of a mod into "Addons".
 *
 * Rules:
 * - Single-VPK archives never derive a `variantLabel` from internal folders:
 *   GameBanana's per-file `fileDescription` / `sourceFileName` already names
 *   the file, and there are no sibling VPKs inside the archive to disambiguate.
 * - Multi-VPK archives strip leading/trailing Deadlock install-path boilerplate
 *   folders and any common wrapper prefix shared by every VPK in the archive.
 * - When folders don't distinguish sibling VPKs inside a multi-VPK archive
 *   (e.g. `addons/red_dir.vpk` and `addons/blue_dir.vpk`), fall back to distinct
 *   descriptive VPK filename stems (never bare `pakNN` names).
 */

const BOILERPLATE_ARCHIVE_FOLDERS = new Set([
    'addons',
    'citadel',
    'game',
    'deadlock',
    'grimoire',
    'deadworks_addons',
    'vpk',
    'vpks',
]);

/** Normalize a folder segment or label into a lowercase token key for comparison. */
export function normalizeArchiveFolderKey(value: string): string {
    return value
        .trim()
        .toLowerCase()
        .replace(/[\s_-]+/g, '_');
}

/** True when a folder name (or its prettified label) is Deadlock install-path boilerplate. */
export function isBoilerplateArchiveFolder(segment: string): boolean {
    const key = normalizeArchiveFolderKey(segment);
    if (!key) return true;
    return BOILERPLATE_ARCHIVE_FOLDERS.has(key) || /^addons\d+$/.test(key);
}

/** Title-case a variant folder or VPK stem for display: `Tailed_mod_Beard` -> `Tailed Mod Beard`. */
export function prettifyArchiveLabel(value: string): string {
    return value
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Split a relative archive directory path into non-empty folder segments. */
export function archiveDirSegments(archiveDir: string | undefined): string[] {
    if (!archiveDir) return [];
    return archiveDir.split(/[\\/]/).map((s) => s.trim()).filter(Boolean);
}

/** Immediate parent folder of an archive entry path (`a/b/c.vpk` -> `b`). */
export function archiveParentFolderOf(entryPath: string | undefined): string | undefined {
    if (!entryPath) return undefined;
    const parts = entryPath.split(/[\\/]/).map((s) => s.trim()).filter(Boolean);
    return parts.length >= 2 ? parts[parts.length - 2] : undefined;
}

/**
 * Strip leading and trailing Deadlock install-path boilerplate segments
 * (`Deadlock/game/citadel/addons`, `Beard/game/citadel/addons`, etc.).
 */
export function meaningfulArchiveFolders(archiveDir: string | undefined): string[] {
    const segments = archiveDirSegments(archiveDir);
    let start = 0;
    let end = segments.length;
    while (start < end && isBoilerplateArchiveFolder(segments[start])) start++;
    while (end > start && isBoilerplateArchiveFolder(segments[end - 1])) end--;
    return segments.slice(start, end);
}

/** Deepest non-boilerplate folder inside an archive directory, if any. */
export function meaningfulArchiveFolder(archiveDir: string | undefined): string | undefined {
    const folders = meaningfulArchiveFolders(archiveDir);
    return folders[folders.length - 1];
}

export interface ArchiveVpkLocation {
    /** Original VPK basename inside the archive (e.g. `pak83_dir.vpk`). */
    sourceFileName: string;
    /** Immediate parent folder inside the archive (legacy/mock fallback). */
    archiveFolder?: string;
    /** Full normalized relative directory inside the archive (`Beard/addons`). */
    archiveDir?: string;
}

/**
 * For each VPK extracted from an archive, return the meaningful folder segments
 * that actually distinguish it from its siblings in the same archive.
 */
export function resolveDistinguishingFolders(
    entries: readonly Pick<ArchiveVpkLocation, 'archiveFolder' | 'archiveDir'>[],
): string[][] {
    if (entries.length <= 1) return entries.map(() => []);

    const chains = entries.map((entry) => meaningfulArchiveFolders(entry.archiveDir ?? entry.archiveFolder));

    // Strip any leading folder prefix shared (case-insensitively) by every VPK
    // in the archive, such as a single top-level wrapper folder.
    let prefixLen = 0;
    const minLen = Math.min(...chains.map((chain) => chain.length));
    while (prefixLen < minLen) {
        const candidate = chains[0][prefixLen].toLowerCase();
        if (chains.every((chain) => chain[prefixLen].toLowerCase() === candidate)) {
            prefixLen++;
        } else {
            break;
        }
    }

    return chains.map((chain) => chain.slice(prefixLen));
}

/**
 * Extract a descriptive stem from a VPK filename, stripping `_dir.vpk`/`.vpk`
 * and any leading `pakNN_` load-order prefix. Returns undefined for bare
 * `pakNN_dir.vpk` names that carry no descriptive words.
 */
function descriptiveVpkStem(fileName: string): string | undefined {
    const stem = fileName
        .replace(/_dir\.vpk$/i, '')
        .replace(/\.vpk$/i, '')
        .replace(/^pak\d{2,3}_?/i, '')
        .trim();
    if (!stem) return undefined;
    const label = prettifyArchiveLabel(stem);
    return label.length > 0 ? label : undefined;
}

/**
 * Compute per-VPK `variantLabel` values for VPKs extracted from one archive.
 *
 * Returns `undefined` for every entry in a single-VPK archive so GameBanana's
 * per-file `fileDescription` and `sourceFileName` take effect cleanly.
 */
export function resolveArchiveVariantLabels(
    entries: readonly ArchiveVpkLocation[],
): Array<string | undefined> {
    if (entries.length <= 1) return entries.map(() => undefined);

    const distinguishing = resolveDistinguishingFolders(entries);
    const folderLabels = distinguishing.map((segments) => {
        const parts = segments.map(prettifyArchiveLabel).filter((part) => part.length > 0);
        return parts.length > 0 ? parts.join(' / ') : undefined;
    });
    const stemLabels = entries.map((entry) => descriptiveVpkStem(entry.sourceFileName));

    // Count peers sharing each folder label (case-insensitively).
    const peersByFolder = new Map<string, number[]>();
    folderLabels.forEach((label, index) => {
        const key = label ? label.toLowerCase() : '';
        const group = peersByFolder.get(key);
        if (group) group.push(index);
        else peersByFolder.set(key, [index]);
    });

    // Stems only carry differentiating signal if they aren't identical across the archive.
    const allStemKeys = new Set(stemLabels.map((stem) => stem?.toLowerCase() ?? ''));

    return entries.map((_, index) => {
        const folder = folderLabels[index];
        const stem = stemLabels[index];
        const peers = peersByFolder.get(folder ? folder.toLowerCase() : '') ?? [index];

        if (folder) {
            if (peers.length === 1) return folder;
            const peerStems = new Set(peers.map((peer) => stemLabels[peer]?.toLowerCase() ?? ''));
            if (stem && peerStems.size > 1) return `${folder} / ${stem}`;
            return folder;
        }

        if (!stem) return undefined;
        if (peers.length > 1) {
            const peerStems = new Set(peers.map((peer) => stemLabels[peer]?.toLowerCase() ?? ''));
            return peerStems.size > 1 ? stem : undefined;
        }
        return allStemKeys.size > 1 ? stem : undefined;
    });
}

/**
 * Detect a bogus auto-stamped `variantLabel` left behind by earlier builds
 * that copied any archive parent folder (such as `addons/`) onto single-VPK
 * GameBanana downloads, shadowing `fileDescription` and `sourceFileName`.
 */
export function hasBogusArchiveVariantLabel(metadata: {
    localImport?: boolean;
    variantLabel?: string;
    variantLabelSource?: 'manual';
    fileDescription?: string;
    sourceFileName?: string;
    vpkIndex?: number;
    archiveVpkPath?: string;
    modName?: string;
}): boolean {
    if (metadata.localImport === true) return false;
    if (metadata.variantLabelSource === 'manual') return false;
    const label = metadata.variantLabel?.trim();
    if (!label) return false;

    // Only clear when a GameBanana per-file label exists underneath to take over.
    const hasFallbackLabel = !!(metadata.fileDescription?.trim() || metadata.sourceFileName?.trim());
    if (!hasFallbackLabel) return false;

    if (isBoilerplateArchiveFolder(label)) return true;

    // Single-VPK archive whose auto-stamped folder label merely repeated the mod's
    // own title (e.g. `Holliday_Remodel/pak01_dir.vpk` -> "Holliday Remodel").
    if (metadata.vpkIndex === undefined && metadata.archiveVpkPath && metadata.modName) {
        const parent = archiveParentFolderOf(metadata.archiveVpkPath);
        if (
            parent &&
            prettifyArchiveLabel(parent) === label &&
            normalizeArchiveFolderKey(label) === normalizeArchiveFolderKey(metadata.modName)
        ) {
            return true;
        }
    }

    return false;
}
