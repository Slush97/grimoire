import { accessSync, chmodSync, constants, existsSync, mkdirSync, readdirSync, copyFileSync, unlinkSync, writeFileSync, readFileSync, rmdirSync } from 'fs';
import { join, extname, basename, relative } from 'path';
import { randomBytes } from 'crypto';
import { isUtf8 } from 'buffer';
import AdmZip from 'adm-zip';
import { spawn } from 'child_process';
import { createExtractorFromData } from 'node-unrar-js';
import { path7za as bundled7zaPath } from '7zip-bin';

/**
 * Resolve a node_modules binary path to its asar.unpacked location when packaged.
 * electron-builder rewrites __dirname inside the asar, so bundled binaries
 * (which must be executable on disk) live at app.asar.unpacked instead.
 */
function resolveUnpackedPath(p: string): string {
    return p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
}

/**
 * Give a bundled binary its executable bit if it lost it. Packaged builds set
 * the bit at build time (scripts/after-pack.mjs); this covers installs made
 * before that fix and dev checkouts, where the 7zip-bin tarball's 0644 mode
 * survives. Best effort: a root-owned install cannot be changed from here.
 */
export function ensureExecutable(filePath: string): void {
    if (process.platform === 'win32') return;
    try {
        accessSync(filePath, constants.X_OK);
    } catch {
        try {
            chmodSync(filePath, 0o755);
        } catch {
            // Not ours to change; the PATH fallback still applies.
        }
    }
}

/**
 * Find 7z executable paths, preferring the bundled binary over system installs.
 */
export function find7zPath(): string[] {
    const candidates: string[] = [];

    // 1. Bundled 7za (ships with the app, no user install required)
    const bundled = resolveUnpackedPath(bundled7zaPath);
    if (existsSync(bundled)) {
        ensureExecutable(bundled);
        candidates.push(bundled);
    }

    // 2. Common Windows install paths (faster for huge archives)
    const windowsPaths = [
        'C:\\Program Files\\7-Zip\\7z.exe',
        'C:\\Program Files (x86)\\7-Zip\\7z.exe',
    ];
    for (const p of windowsPaths) {
        if (existsSync(p)) {
            candidates.push(p);
        }
    }

    // 3. PATH fallback
    candidates.push('7z', '7za');

    return candidates;
}

/**
 * Check if a file is an archive that needs extraction
 */
export function isArchive(filePath: string): boolean {
    const ext = extname(filePath).toLowerCase();
    return ext === '.zip' || ext === '.7z' || ext === '.rar';
}

/**
 * Check the archive for the GameBanana 1-Click opt-out markers.
 * Mod authors can disable mod-manager integration by including an empty
 * `.disable_gb1click` (all managers) or `.disable_gb1click_grimoire` (just us)
 * file anywhere in the archive — see https://gamebanana.com/wikis/1999.
 */
export async function checkOneClickOptOut(
    archivePath: string
): Promise<{ disabled: boolean; reason?: string }> {
    let entries: string[];
    try {
        entries = await listArchiveContents(archivePath);
    } catch {
        // If we can't list, let extraction handle the error path.
        return { disabled: false };
    }

    for (const entry of entries) {
        const name = basename(entry).toLowerCase();
        if (name === '.disable_gb1click_grimoire') {
            return { disabled: true, reason: 'The mod author disabled Grimoire 1-Click for this mod.' };
        }
        if (name === '.disable_gb1click') {
            return { disabled: true, reason: 'The mod author disabled all 1-Click installers for this mod.' };
        }
    }
    return { disabled: false };
}

/**
 * Scan an archive's listing for files with extensions that are unusual for a
 * Deadlock mod (executables, scripts, installers). Deadlock mods are pure VPK
 * content packs — there's no legitimate reason to ship a .exe or .dll. The
 * extract pipeline already filters by extension so these files can't reach
 * the game folder, but per the GameBanana 1-Click spec we still surface them
 * to the user before installing.
 */
const SUSPICIOUS_EXTENSIONS = new Set([
    '.exe', '.dll', '.bat', '.cmd', '.com', '.msi', '.scr',
    '.ps1', '.psm1', '.vbs', '.js', '.jar', '.lnk', '.reg', '.hta', '.wsf',
]);

export async function scanSuspiciousFiles(archivePath: string): Promise<string[]> {
    let entries: string[];
    try {
        entries = await listArchiveContents(archivePath);
    } catch {
        return [];
    }

    const flagged: string[] = [];
    for (const entry of entries) {
        const ext = extname(entry).toLowerCase();
        if (SUSPICIOUS_EXTENSIONS.has(ext)) {
            flagged.push(entry);
        }
    }
    return flagged;
}

export interface ExtractedVpk {
    /** Absolute path of the extracted VPK in the destination directory. */
    path: string;
    /** The VPK's original basename inside the archive, used to derive its
     *  installed name. Differs from basename(path) only when a duplicate
     *  basename was suffixed to keep both variants on disk. */
    fileName: string;
    /** Immediate parent folder inside the archive, when present. Multi-variant
     *  mods use these folders as the per-variant label. */
    archiveFolder?: string;
    /** Full normalized relative directory inside the archive (forward-slash
     *  separated, e.g. `Beard/game/citadel/addons`), when nested in folders. */
    archiveDir?: string;
}

/**
 * The immediate parent folder of an archive entry, or undefined when the entry
 * sits at the archive root. Multi-variant mods use these folders (e.g.
 * `Beard/pak83_dir.vpk`, `NoBeard/pak83_dir.vpk`) as the only label that
 * distinguishes otherwise identically-named VPKs.
 */
function archiveParentFolder(entryName: string): string | undefined {
    const parts = entryName.split(/[\\/]/).filter(Boolean);
    return parts.length >= 2 ? parts[parts.length - 2] : undefined;
}

function archiveRelativeDir(entryName: string): string | undefined {
    const parts = entryName.split(/[\\/]/).filter(Boolean);
    return parts.length >= 2 ? parts.slice(0, -1).join('/') : undefined;
}

/**
 * A destination filename guaranteed not to collide with one already taken this
 * extraction. Sibling variant folders routinely ship an identically-named
 * pakNN_dir.vpk; flattening them to the same basename made the second silently
 * overwrite the first (data loss) and left the install referencing a file that
 * no longer existed on disk. Suffixing duplicates keeps every variant.
 */
function uniqueDestName(fileName: string, taken: Set<string>): string {
    if (!taken.has(fileName.toLowerCase())) {
        taken.add(fileName.toLowerCase());
        return fileName;
    }
    const ext = fileName.toLowerCase().endsWith('_dir.vpk') ? fileName.slice(-8) : extname(fileName);
    const stem = fileName.slice(0, fileName.length - ext.length);
    let n = 2;
    let candidate = `${stem}_${n}${ext}`;
    while (taken.has(candidate.toLowerCase())) {
        n++;
        candidate = `${stem}_${n}${ext}`;
    }
    taken.add(candidate.toLowerCase());
    return candidate;
}

function isVpkFileName(fileName: string): boolean {
    return extname(fileName).toLowerCase() === '.vpk';
}

/**
 * adm-zip decodes every entry name as UTF-8 whatever the zip's UTF-8 flag says,
 * so names in a legacy code page (GBK, Shift-JIS from older Windows tools)
 * collapse to U+FFFD and distinct variant folders decode to the same string,
 * which adm-zip 0.6 then rejects as a duplicate. latin1 keeps them distinct.
 */
const zipNameDecoder = {
    efs: true,
    encode: (name: string) => Buffer.from(name, 'utf8'),
    decode: (raw: Buffer) => (isUtf8(raw) ? raw.toString('utf8') : raw.toString('latin1')),
};

function openZip(archivePath: string): AdmZip {
    return new AdmZip(archivePath, { decoder: zipNameDecoder });
}

/** adm-zip refuses zips that list one name twice; 7-Zip reads them. */
function isDuplicateZipEntryError(err: unknown): boolean {
    return err instanceof Error && err.message.startsWith('ADM-ZIP: Duplicate entry name');
}

/**
 * Extract the files `accept` matches by basename (VPKs unless told otherwise)
 * from an archive into a destination directory, flattened.
 */
export async function extractArchive(
    archivePath: string,
    destDir: string,
    accept: (fileName: string) => boolean = isVpkFileName
): Promise<ExtractedVpk[]> {
    const ext = extname(archivePath).toLowerCase();

    switch (ext) {
        case '.zip':
            try {
                return extractZip(archivePath, destDir, accept);
            } catch (err) {
                if (!isDuplicateZipEntryError(err)) throw err;
                return extract7z(archivePath, destDir, accept);
            }
        case '.7z':
            return extract7z(archivePath, destDir, accept);
        case '.rar':
            return extractRar(archivePath, destDir, accept);
        default:
            throw new Error(`Unknown archive format: ${ext}`);
    }
}

/**
 * Extract a ZIP archive
 */
function extractZip(archivePath: string, destDir: string, accept: (fileName: string) => boolean): ExtractedVpk[] {
    const zip = openZip(archivePath);
    const extracted: ExtractedVpk[] = [];
    const taken = new Set<string>();

    for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;

        const fileName = basename(entry.entryName);
        if (!accept(fileName)) continue;

        // Write straight to the chosen name rather than extractEntryTo, which can
        // only flatten to the entry's own basename and so clobbers same-named
        // VPKs from sibling variant folders.
        const destPath = join(destDir, uniqueDestName(fileName, taken));
        writeFileSync(destPath, entry.getData());
        extracted.push({
            path: destPath,
            fileName,
            archiveFolder: archiveParentFolder(entry.entryName),
            archiveDir: archiveRelativeDir(entry.entryName),
        });
    }

    return extracted;
}

/**
 * Extract a 7z archive using the bundled 7za binary (falls back to system 7z).
 */
async function extract7z(archivePath: string, destDir: string, accept: (fileName: string) => boolean): Promise<ExtractedVpk[]> {
    const tempDir = createTempDir('modmanager-7z');

    try {
        for (const tool of find7zPath()) {
            try {
                await runCommand(tool, ['x', '-y', `-o${tempDir}`, archivePath]);
                const vpks = collectFiles(tempDir, accept);
                return copyVpksToDest(vpks, destDir, tempDir);
            } catch {
                // Try next tool
            }
        }

        throw new Error(
            "Failed to extract 7z archive. The bundled extractor failed and no system 7-Zip was found. Please install 7-Zip from https://7-zip.org and try again."
        );
    } finally {
        try {
            rmDirRecursive(tempDir);
        } catch {
            // Ignore cleanup errors
        }
    }
}

/**
 * Extract a RAR archive. Uses node-unrar-js (pure JS, no external binary) by
 * default; falls back to the bundled 7za or system unrar if the in-process
 * extractor fails (e.g. RAR5-specific features it can't handle).
 */
async function extractRar(archivePath: string, destDir: string, accept: (fileName: string) => boolean): Promise<ExtractedVpk[]> {
    // Primary path: pure-JS in-process RAR extractor (no install required).
    try {
        const data = readFileSync(archivePath);
        // Create an ArrayBuffer copy (node-unrar-js expects ArrayBuffer, not Buffer)
        const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
        const extractor = await createExtractorFromData({ data: ab });

        const extracted = extractor.extract({
            files: (header) => !header.flags.directory && accept(basename(header.name)),
        });

        const extractedVpks: ExtractedVpk[] = [];
        const taken = new Set<string>();
        for (const file of extracted.files) {
            if (!file.extraction) continue;
            const fileName = basename(file.fileHeader.name);
            const destPath = join(destDir, uniqueDestName(fileName, taken));
            writeFileSync(destPath, Buffer.from(file.extraction));
            extractedVpks.push({
                path: destPath,
                fileName,
                archiveFolder: archiveParentFolder(file.fileHeader.name),
                archiveDir: archiveRelativeDir(file.fileHeader.name),
            });
        }

        if (extractedVpks.length > 0) {
            return extractedVpks;
        }
        // No VPKs found via in-process — fall through to 7za/unrar in case of
        // odd RAR5 solid archives that node-unrar-js can't iterate.
    } catch (err) {
        console.warn('[extractRar] node-unrar-js failed, falling back to system tools:', err);
    }

    // Fallback path: bundled 7za, system 7z, or system unrar.
    const tempDir = createTempDir('modmanager-rar');
    try {
        for (const tool of [...find7zPath(), 'unrar']) {
            try {
                if (tool === 'unrar') {
                    await runCommand(tool, ['x', '-y', archivePath, tempDir]);
                } else {
                    await runCommand(tool, ['x', '-y', `-o${tempDir}`, archivePath]);
                }
                const vpks = collectFiles(tempDir, accept);
                return copyVpksToDest(vpks, destDir, tempDir);
            } catch {
                // Try next tool
            }
        }

        throw new Error(
            "RAR extraction failed. The bundled extractor could not read this archive. Please install 7-Zip from https://7-zip.org and try again."
        );
    } finally {
        try {
            rmDirRecursive(tempDir);
        } catch {
            // Ignore cleanup errors
        }
    }
}

/**
 * Run a command and wait for it to complete
 * Includes timeout to prevent indefinite hangs (P1 fix #6)
 */
function runCommand(cmd: string, args: string[], timeoutMs = 300000): Promise<void> {
    return new Promise((resolve, reject) => {
        const proc = spawn(cmd, args, { stdio: 'pipe' });
        let stderr = '';
        let killed = false;

        // Set timeout to prevent indefinite hangs (5 minutes default)
        const timeoutId = setTimeout(() => {
            killed = true;
            proc.kill('SIGTERM');
            // Force kill after 5 seconds if still running
            setTimeout(() => {
                if (!proc.killed) {
                    proc.kill('SIGKILL');
                }
            }, 5000);
            reject(new Error(`${cmd} timed out after ${timeoutMs / 1000} seconds`));
        }, timeoutMs);

        proc.stderr?.on('data', (data) => {
            stderr += data.toString();
        });

        proc.on('close', (code) => {
            clearTimeout(timeoutId);
            if (killed) return; // Already rejected by timeout
            if (code === 0) {
                resolve();
            } else {
                reject(new Error(`${cmd} failed with code ${code}: ${stderr}`));
            }
        });

        proc.on('error', (err) => {
            clearTimeout(timeoutId);
            if (killed) return;
            reject(new Error(`${cmd} failed to run: ${err.message}`));
        });
    });
}

/**
 * Recursively collect the files `accept` matches from a directory
 */
function collectFiles(dir: string, accept: (fileName: string) => boolean): string[] {
    const vpks: string[] = [];

    function walk(currentDir: string): void {
        if (!existsSync(currentDir)) return;

        const entries = readdirSync(currentDir, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = join(currentDir, entry.name);
            if (entry.isDirectory()) {
                walk(fullPath);
            } else if (accept(entry.name)) {
                vpks.push(fullPath);
            }
        }
    }

    walk(dir);
    return vpks;
}

/**
 * Copy VPK files to destination directory (flattening structure). `rootDir` is
 * the extraction root, used to recover each VPK's variant folder; same-named
 * VPKs from sibling folders are kept under suffixed names instead of colliding.
 */
function copyVpksToDest(vpks: string[], destDir: string, rootDir: string): ExtractedVpk[] {
    const copied: ExtractedVpk[] = [];
    const taken = new Set<string>();

    for (const vpk of vpks) {
        const fileName = basename(vpk);
        const destPath = join(destDir, uniqueDestName(fileName, taken));
        copyFileSync(vpk, destPath);
        const relPath = relative(rootDir, vpk);
        copied.push({
            path: destPath,
            fileName,
            archiveFolder: archiveParentFolder(relPath),
            archiveDir: archiveRelativeDir(relPath),
        });
    }

    return copied;
}

/**
 * Create a temporary directory with cryptographically secure random name
 * (P0 security fix #3 - prevents race condition attacks)
 */
function createTempDir(prefix: string): string {
    const randomSuffix = randomBytes(16).toString('hex');
    const tmpDir = join(
        process.env.TMPDIR || process.env.TMP || '/tmp',
        `${prefix}-${randomSuffix}`
    );
    mkdirSync(tmpDir, { recursive: true, mode: 0o700 }); // Restrict permissions
    return tmpDir;
}

/**
 * Recursively remove a directory
 */
function rmDirRecursive(dir: string): void {
    if (!existsSync(dir)) return;

    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            rmDirRecursive(fullPath);
        } else {
            unlinkSync(fullPath);
        }
    }

    rmdirSync(dir);
}

/**
 * List contents of an archive (for Mina variants)
 */
export async function listArchiveContents(archivePath: string): Promise<string[]> {
    const ext = extname(archivePath).toLowerCase();

    if (ext === '.zip') {
        try {
            return openZip(archivePath).getEntries().map((e) => e.entryName);
        } catch (err) {
            if (!isDuplicateZipEntryError(err)) throw err;
        }
    }

    // For 7z/rar (and zips adm-zip refuses), use 7z to list - try all candidates
    const candidates = find7zPath();

    const tryCandidate = (index: number): Promise<string[]> => {
        if (index >= candidates.length) {
            return Promise.reject(new Error('Failed to list archive contents. Install 7-Zip and try again.'));
        }

        return new Promise((resolve, reject) => {
            const proc = spawn(candidates[index], ['l', '-ba', archivePath], { stdio: 'pipe' });
            let stdout = '';

            proc.stdout?.on('data', (data) => {
                stdout += data.toString();
            });

            proc.on('close', (code) => {
                if (code === 0) {
                    // Parse 7z output - extract filenames
                    const lines = stdout.split('\n').filter((l) => l.trim());
                    const files = lines
                        .map((line) => {
                            // 7z -ba output format: date time attr size compressed name
                            const parts = line.trim().split(/\s+/);
                            return parts.slice(5).join(' ');
                        })
                        .filter((f) => f);
                    resolve(files);
                } else {
                    // Try next candidate
                    tryCandidate(index + 1).then(resolve).catch(reject);
                }
            });

            proc.on('error', () => {
                // Try next candidate
                tryCandidate(index + 1).then(resolve).catch(reject);
            });
        });
    };

    return tryCandidate(0);
}
