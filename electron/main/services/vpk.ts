import { openSync, readSync, closeSync, statSync, fstatSync, promises as fsp } from 'fs';
import { heroForSoundCodename } from './heroSoundCodenames';
import { canonicalSupportedHeroName, heroForModelCodename } from './heroCodenames';
import { LEGACY_SOUND_CODENAME_MERGE } from './heroAbilitySlots';
import { parseVpksInWorkers } from './workers';

/**
 * VPK Header Structure (Version 2):
 * - Signature: 4 bytes (0x55AA1234)
 * - Version: 4 bytes
 * - TreeSize: 4 bytes (size of directory tree in bytes)
 *
 * After header comes the directory tree which contains:
 * - Extension strings (null-terminated)
 * - Path strings (null-terminated)
 * - Filename strings (null-terminated)
 *
 * We parse this to extract all file paths the VPK contains.
 */

const VPK_SIGNATURE = 0x55AA1234;

/** Upper bound on a VPK directory tree we are willing to allocate for. Real
 *  trees are well under a megabyte; this is a sanity ceiling, not a format
 *  limit, and it exists so an untrusted header field cannot drive a huge
 *  allocation in the main process. */
export const MAX_VPK_TREE_SIZE = 64 * 1024 * 1024;

/** Upper bound on a single entry's payload. Individual assets are megabytes at
 *  most; this only exists so a bogus entry length cannot drive a huge alloc. */
export const MAX_VPK_ENTRY_SIZE = 256 * 1024 * 1024;

/**
 * Is a length read out of a VPK header plausible for this file?
 *
 * Every size field in a VPK is an untrusted uint32, so it can claim up to
 * 4 GiB regardless of how big the file actually is. Buffer.alloc zero-fills,
 * so an unchecked value lets a tiny crafted file stall or OOM whichever
 * process reads it. Callers must run every declared length through this before
 * allocating for it.
 *
 * Shared rather than inlined because the same header is parsed in four places
 * here plus a copy in the worker pool, and only clamping one of them leaves
 * the others exploitable.
 */
export function isPlausibleVpkLength(
    declared: number,
    fileSize: number,
    offset: number,
    cap = MAX_VPK_TREE_SIZE
): boolean {
    if (!Number.isFinite(declared) || declared < 0) return false;
    if (declared > cap) return false;
    return declared <= Math.max(0, fileSize - offset);
}

/**
 * Read a null-terminated string from a buffer at the given offset using
 * Buffer.indexOf (native memchr) and direct UTF-8 decoding with no slice copy.
 */
function readNullTerminatedString(buffer: Buffer, offset: number): { str: string; bytesRead: number } {
    const end = buffer.indexOf(0, offset);
    if (end === -1) {
        return { str: buffer.toString('utf8', offset, buffer.length), bytesRead: buffer.length - offset + 1 };
    }
    return { str: buffer.toString('utf8', offset, end), bytesRead: end - offset + 1 };
}

// Reusable scratch buffer for single-read VPK header + directory tree fetches.
// Over 95% of Deadlock mod VPKs have directory trees under 64 KiB, so a single
// readSync syscall covers both header and tree with zero per-file Buffer allocs.
const VPK_INITIAL_READ_SIZE = 64 * 1024;
const vpkInitialReadBuffer = Buffer.allocUnsafe(VPK_INITIAL_READ_SIZE);

// Threshold below which in-process async I/O parsing beats worker_threads
// startup overhead (spawning V8 worker isolates costs ~35-50ms, whereas parallel
// libuv async reads + fast tree parsing finish 60-200 VPKs in a few milliseconds).
const WORKER_POOL_MISS_THRESHOLD = 250;
const ASYNC_PARSE_CONCURRENCY = 8;
const asyncReadBufferPool: Buffer[] = [];

function acquireAsyncReadBuffer(): Buffer {
    return asyncReadBufferPool.pop() ?? Buffer.allocUnsafe(VPK_INITIAL_READ_SIZE);
}

function releaseAsyncReadBuffer(buf: Buffer): void {
    if (asyncReadBufferPool.length < ASYNC_PARSE_CONCURRENCY) {
        asyncReadBufferPool.push(buf);
    }
}

// Cache parsed VPK file lists keyed by (path, mtime, size). Conflict
// detection re-parses every enabled VPK on each scan, which previously
// pinned the main process for hundreds of ms with 60+ mods. Invalidates
// automatically when the file changes on disk; entries for deleted/missing
// VPKs are dropped opportunistically.
interface VpkCacheEntry {
    mtimeMs: number;
    size: number;
    paths: string[];
}
const vpkParseCache = new Map<string, VpkCacheEntry>();

// Invalidation epochs guard the async (worker) parse path against a stale
// write-back: a VPK rewritten while a worker parse is in flight, to the same
// size within the same mtime tick, would otherwise land in the cache as if
// current (the Locker card/color/sound writers rewrite VPKs in place and then
// call invalidateVpkParseCache, which is exactly that shape). A worker result
// is only cached when both the per-path epoch and the global epoch still match
// their values at dispatch time. The sync path needs no guard: it parses
// current disk content by definition.
const cacheEpochs = new Map<string, number>();
let globalEpoch = 0;

// Dedupes concurrent async parses of the same path (e.g. a conflict scan and a
// get-mods pre-warm racing): the second caller awaits the first's result.
const inflightParses = new Map<string, Promise<string[] | null>>();

export function invalidateVpkParseCache(vpkPath?: string): void {
    if (vpkPath) {
        vpkParseCache.delete(vpkPath);
        vpkEntryIndexes.delete(vpkPath);
        cacheEpochs.set(vpkPath, (cacheEpochs.get(vpkPath) ?? 0) + 1);
    } else {
        vpkParseCache.clear();
        vpkEntryIndexes.clear();
        globalEpoch++;
    }
}

/** Optional counters callers can pass through a batch of cache lookups to
 *  measure hit rate. Conflict detection uses this to log whether the cache
 *  is doing its job on a given user's machine. */
export interface VpkParseStats {
    hits: number;
    misses: number;
}

/**
 * Parsed VPK file list with on-disk-aware caching. Re-uses the previous
 * parse when (path, mtime, size) is unchanged; otherwise falls through to
 * `parseVpkDirectory` and stores the fresh result.
 */
export function parseVpkDirectoryCached(vpkPath: string, stats?: VpkParseStats): string[] | null {
    let stat;
    try {
        stat = statSync(vpkPath);
    } catch {
        vpkParseCache.delete(vpkPath);
        return null;
    }

    const cached = vpkParseCache.get(vpkPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        if (stats) stats.hits++;
        return cached.paths;
    }

    if (stats) stats.misses++;
    const paths = parseVpkDirectory(vpkPath);
    if (paths !== null) {
        vpkParseCache.set(vpkPath, { mtimeMs: stat.mtimeMs, size: stat.size, paths });
    }
    return paths;
}

/**
 * Parse a batch of VPKs without blocking the main process: cache hits resolve
 * immediately, misses are parsed concurrently across the worker pool, and
 * results are written back into the shared cache so subsequent sync
 * parseVpkDirectoryCached calls hit for free.
 *
 * Failure handling degrades to exactly the pre-worker behavior: a per-file
 * worker error (e.g. file deleted mid-scan) and a wholesale pool failure
 * (including abort) both fall back to the sync parser on the main thread, so
 * callers always get the same results they would have gotten before this
 * function existed.
 */
export async function parseVpkDirectoriesAsync(
    vpkPaths: string[],
    options: {
        signal?: AbortSignal;
        stats?: VpkParseStats;
        knownStats?: ReadonlyMap<string, { mtimeMs: number; size: number }>;
    } = {}
): Promise<Map<string, string[] | null>> {
    const { signal, stats, knownStats } = options;
    const results = new Map<string, string[] | null>();
    const pending: Array<Promise<void>> = [];
    const misses: string[] = [];
    const missesSet = new Set<string>();
    const missStats = new Map<string, { mtimeMs: number; size: number }>();

    for (const vpkPath of vpkPaths) {
        if (results.has(vpkPath) || missesSet.has(vpkPath)) continue;

        let statInfo = knownStats?.get(vpkPath);
        if (!statInfo) {
            try {
                const st = statSync(vpkPath);
                statInfo = { mtimeMs: st.mtimeMs, size: st.size };
            } catch {
                vpkParseCache.delete(vpkPath);
                results.set(vpkPath, null);
                continue;
            }
        }

        const cached = vpkParseCache.get(vpkPath);
        if (cached && cached.mtimeMs === statInfo.mtimeMs && cached.size === statInfo.size) {
            if (stats) stats.hits++;
            results.set(vpkPath, cached.paths);
            continue;
        }
        if (stats) stats.misses++;

        const inflight = inflightParses.get(vpkPath);
        if (inflight) {
            pending.push(inflight.then((paths) => { results.set(vpkPath, paths); }));
            continue;
        }
        missesSet.add(vpkPath);
        misses.push(vpkPath);
        missStats.set(vpkPath, statInfo);
    }

    if (misses.length > 0) {
        const globalEpochAtDispatch = globalEpoch;
        const epochsAtDispatch = new Map<string, number>();
        const resolvers = new Map<string, (paths: string[] | null) => void>();
        for (const vpkPath of misses) {
            epochsAtDispatch.set(vpkPath, cacheEpochs.get(vpkPath) ?? 0);
            const promise = new Promise<string[] | null>((resolve) => {
                resolvers.set(vpkPath, resolve);
            });
            inflightParses.set(vpkPath, promise);
            pending.push(promise.then((paths) => { results.set(vpkPath, paths); }));
        }

        // Settle one path: cache successful parses (only when no invalidation
        // happened since dispatch) so transient I/O errors or premature EOF
        // never poison the cache, then release waiters.
        const finish = (
            vpkPath: string,
            paths: string[] | null,
            fileStat?: { mtimeMs: number; size: number }
        ): void => {
            if (
                paths !== null &&
                fileStat &&
                globalEpoch === globalEpochAtDispatch &&
                (cacheEpochs.get(vpkPath) ?? 0) === epochsAtDispatch.get(vpkPath)
            ) {
                vpkParseCache.set(vpkPath, { mtimeMs: fileStat.mtimeMs, size: fileStat.size, paths });
            }
            inflightParses.delete(vpkPath);
            resolvers.get(vpkPath)?.(paths);
            resolvers.delete(vpkPath);
        };

        if (misses.length <= WORKER_POOL_MISS_THRESHOLD) {
            // Bounded async file I/O overlaps OS open/read syscalls across libuv
            // threads without paying V8 worker isolate startup overhead.
            let nextIdx = 0;
            const workerCount = Math.min(ASYNC_PARSE_CONCURRENCY, misses.length);
            const runWorker = async (): Promise<void> => {
                const scratch = acquireAsyncReadBuffer();
                try {
                    while (nextIdx < misses.length) {
                        const vpkPath = misses[nextIdx++];
                        if (signal?.aborted) {
                            finish(vpkPath, parseVpkDirectoryCached(vpkPath));
                            continue;
                        }
                        const statInfo = missStats.get(vpkPath);
                        const paths = await parseVpkDirectoryAsyncSingle(vpkPath, scratch, statInfo?.size);
                        finish(vpkPath, paths, statInfo);
                    }
                } finally {
                    releaseAsyncReadBuffer(scratch);
                }
            };
            await Promise.all(Array.from({ length: workerCount }, runWorker));
        } else {
            try {
                const workerResults = await parseVpksInWorkers(
                    misses.map((vpkPath) => ({ id: vpkPath, vpkPath })),
                    { signal }
                );
                for (const result of workerResults) {
                    if (result.error) {
                        finish(result.vpkPath, parseVpkDirectoryCached(result.vpkPath));
                    } else {
                        finish(result.vpkPath, result.paths, { mtimeMs: result.mtimeMs, size: result.size });
                    }
                }
            } catch (error) {
                console.warn('[parseVpkDirectoriesAsync] worker pool failed, falling back to sync parse:', error);
                for (const vpkPath of misses) {
                    if (!resolvers.has(vpkPath)) continue;
                    finish(vpkPath, parseVpkDirectoryCached(vpkPath));
                }
            }
        }
    }

    await Promise.all(pending);
    return results;
}

/**
 * Shared in-memory VPK directory tree decoder used by both sync and async paths.
 */
function parseVpkTreeBuffer(vpkPath: string, treeBuffer: Buffer, startOffset: number, treeEnd: number): string[] | null {
    try {
        const paths: string[] = [];
        const treeStart = startOffset;
        let offset = startOffset;
        let properlyTerminated = false;

        // Parse directory tree
        // Structure: extension\0 (path\0 (filename\0 entry_data)*)* until empty extension
        while (offset < treeEnd) {
            const extZero = treeBuffer.indexOf(0, offset);
            const extEnd = extZero === -1 || extZero >= treeEnd ? treeEnd : extZero;
            const extension = extEnd === offset ? '' : treeBuffer.toString('utf8', offset, extEnd);
            offset = extEnd + 1;

            if (extension === '') {
                properlyTerminated = true;
                break; // End of tree (empty extension = proper termination)
            }

            let extensionProperlyTerminated = false;
            const extSuffix = `.${extension}`;

            // Read paths for this extension. Some packers write a root-level file's
            // directory as an empty string instead of a space. An extension always has
            // at least one directory, so an empty first one is the root, not the end.
            let firstPath = true;
            while (offset < treeEnd) {
                const pathZero = treeBuffer.indexOf(0, offset);
                const pathEnd = pathZero === -1 || pathZero >= treeEnd ? treeEnd : pathZero;
                const rawPath = pathEnd === offset ? '' : treeBuffer.toString('utf8', offset, pathEnd);
                offset = pathEnd + 1;

                if (rawPath === '' && !firstPath) {
                    extensionProperlyTerminated = true;
                    break; // End of paths for this extension
                }
                firstPath = false;

                // Space means root directory in VPK format
                const dirPrefix = rawPath === ' ' || rawPath === '' ? '' : `${rawPath}/`;
                const dirPath = rawPath === ' ' ? '' : rawPath;
                let pathProperlyTerminated = false;

                // Read filenames for this path
                while (offset < treeEnd) {
                    const nameZero = treeBuffer.indexOf(0, offset);
                    const nameEnd = nameZero === -1 || nameZero >= treeEnd ? treeEnd : nameZero;
                    if (nameEnd === offset) {
                        offset = nameEnd + 1;
                        pathProperlyTerminated = true;
                        break; // End of filenames for this path
                    }

                    const filename = treeBuffer.toString('utf8', offset, nameEnd);
                    offset = nameEnd + 1;

                    paths.push(dirPrefix ? `${dirPrefix}${filename}${extSuffix}` : `${filename}${extSuffix}`);

                    // Skip the entry data (18 bytes for version 2)
                    // CRC (4) + PreloadBytes (2) + ArchiveIndex (2) + EntryOffset (4) + EntryLength (4) + Terminator (2)
                    offset += 18;

                    // Skip preload data if any
                    if (offset - 14 >= treeStart && offset - 14 < treeEnd - 1) {
                        const preloadBytes = treeBuffer.readUInt16LE(offset - 14);
                        offset += preloadBytes;
                    }
                }

                // Warn if filename loop exited due to buffer exhaustion instead of proper termination
                if (!pathProperlyTerminated) {
                    console.warn(`[parseVpkDirectory] Warning: Filename section for path "${dirPath}" (ext: ${extension}) did not terminate properly - buffer exhausted at offset ${offset - treeStart}/${treeEnd - treeStart}`);
                }
            }

            // Warn if path loop exited due to buffer exhaustion instead of proper termination
            if (!extensionProperlyTerminated) {
                console.warn(`[parseVpkDirectory] Warning: Path section for extension "${extension}" did not terminate properly - buffer exhausted at offset ${offset - treeStart}/${treeEnd - treeStart}`);
            }
        }

        // Validate tree was properly terminated
        if (!properlyTerminated) {
            console.warn(`[parseVpkDirectory] ${vpkPath}: tree did not terminate properly (offset ${offset - treeStart}/${treeEnd - treeStart}). Some files may be missing from conflict detection.`);
        }

        // Check if there's unexpected data after tree termination
        if (properlyTerminated && offset < treeEnd) {
            const remainingBytes = treeEnd - offset;
            if (remainingBytes > 16) {
                console.warn(`[parseVpkDirectory] ${vpkPath}: ${remainingBytes} bytes remaining after tree termination.`);
            }
        }

        return paths;
    } catch (error) {
        console.error(`[parseVpkDirectory] Error parsing ${vpkPath}:`, error);
        return null;
    }
}

async function parseVpkDirectoryAsyncSingle(
    vpkPath: string,
    scratch: Buffer,
    knownFileSize?: number
): Promise<string[] | null> {
    let fh: fsp.FileHandle;
    try {
        fh = await fsp.open(vpkPath, 'r');
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
            return null;
        }
        console.error(`[parseVpkDirectory] Error parsing ${vpkPath}:`, error);
        return null;
    }

    let treeBuffer: Buffer;
    let offset: number;
    let treeEnd: number;
    try {
        const { bytesRead } = await fh.read(scratch, 0, VPK_INITIAL_READ_SIZE, 0);
        if (bytesRead < 12) {
            return null;
        }

        const signature = scratch.readUInt32LE(0);
        if (signature !== VPK_SIGNATURE) {
            return null;
        }

        const version = scratch.readUInt32LE(4);
        const treeSize = scratch.readUInt32LE(8);
        const headerSize = version === 2 ? 28 : 12;
        if (bytesRead < headerSize) {
            return null;
        }

        if (headerSize + treeSize <= bytesRead) {
            treeBuffer = scratch;
            offset = headerSize;
            treeEnd = headerSize + treeSize;
        } else {
            const fileSize = knownFileSize ?? (await fh.stat()).size;
            if (!isPlausibleVpkLength(treeSize, fileSize, headerSize)) {
                console.warn(
                    `[parseVpkDirectory] ${vpkPath}: implausible tree size ${treeSize}, refusing to parse`
                );
                return null;
            }

            treeBuffer = Buffer.allocUnsafe(treeSize);
            const alreadyInBuf = Math.max(0, bytesRead - headerSize);
            if (alreadyInBuf > 0) {
                scratch.copy(treeBuffer, 0, headerSize, headerSize + alreadyInBuf);
            }
            let pos = alreadyInBuf;
            while (pos < treeSize) {
                const readRes = await fh.read(treeBuffer, pos, treeSize - pos, headerSize + pos);
                if (readRes.bytesRead <= 0) break;
                pos += readRes.bytesRead;
            }
            if (pos !== treeSize) {
                return null;
            }
            offset = 0;
            treeEnd = treeSize;
        }
    } catch (error) {
        console.error(`[parseVpkDirectory] Error parsing ${vpkPath}:`, error);
        return null;
    } finally {
        try { await fh.close(); } catch { /* already closed */ }
    }

    return parseVpkTreeBuffer(vpkPath, treeBuffer, offset, treeEnd);
}

/**
 * Parse VPK directory tree to extract all file paths.
 * Returns null if the file is not a valid VPK or can't be parsed.
 */
export function parseVpkDirectory(vpkPath: string, knownFileSize?: number): string[] | null {
    let fd: number;
    try {
        fd = openSync(vpkPath, 'r');
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
            return null;
        }
        console.error(`[parseVpkDirectory] Error parsing ${vpkPath}:`, error);
        return null;
    }

    let treeBuffer: Buffer;
    let treeEnd: number;
    let offset: number;
    try {
        const bytesRead = readSync(fd, vpkInitialReadBuffer, 0, VPK_INITIAL_READ_SIZE, 0);
        if (bytesRead < 12) {
            closeSync(fd);
            return null;
        }

        const signature = vpkInitialReadBuffer.readUInt32LE(0);
        if (signature !== VPK_SIGNATURE) {
            closeSync(fd);
            return null;
        }

        const version = vpkInitialReadBuffer.readUInt32LE(4);
        const treeSize = vpkInitialReadBuffer.readUInt32LE(8);
        const headerSize = version === 2 ? 28 : 12;
        if (bytesRead < headerSize) {
            closeSync(fd);
            return null;
        }

        if (headerSize + treeSize <= bytesRead) {
            // Fast path: header + entire directory tree already in our scratch buffer.
            treeBuffer = vpkInitialReadBuffer;
            offset = headerSize;
            treeEnd = headerSize + treeSize;
            closeSync(fd);
        } else {
            const fileSize = knownFileSize ?? fstatSync(fd).size;
            if (!isPlausibleVpkLength(treeSize, fileSize, headerSize)) {
                console.warn(
                    `[parseVpkDirectory] ${vpkPath}: implausible tree size ${treeSize}, refusing to parse`
                );
                closeSync(fd);
                return null;
            }

            treeBuffer = Buffer.allocUnsafe(treeSize);
            const alreadyInBuf = Math.max(0, bytesRead - headerSize);
            if (alreadyInBuf > 0) {
                vpkInitialReadBuffer.copy(treeBuffer, 0, headerSize, headerSize + alreadyInBuf);
            }
            let pos = alreadyInBuf;
            while (pos < treeSize) {
                const n = readSync(fd, treeBuffer, pos, treeSize - pos, headerSize + pos);
                if (n <= 0) break;
                pos += n;
            }
            closeSync(fd);
            if (pos !== treeSize) {
                return null;
            }
            offset = 0;
            treeEnd = treeSize;
        }
    } catch (error) {
        try { closeSync(fd); } catch { /* already closed */ }
        console.error(`[parseVpkDirectory] Error parsing ${vpkPath}:`, error);
        return null;
    }

    return parseVpkTreeBuffer(vpkPath, treeBuffer, offset, treeEnd);
}

// ArchiveIndex sentinel meaning the entry's data lives inside the _dir.vpk
// itself (in the data section after the directory tree), rather than in a
// separate _NNN.vpk archive. vpkmerge re-embeds everything inline into the dir
// VPK, so a Grimoire-embedded addoninfo.txt always uses this index.
const VPK_DIR_ARCHIVE_INDEX = 0x7fff;

/**
 * Names of sibling chunk archives (`<base>_NNN.vpk`, NNN numeric) for a given
 * `<base>_dir.vpk` file name, out of the file names sharing its folder. A
 * multi-chunk VPK stores entry data in those siblings, so an in-place repack
 * of just the dir VPK would orphan the payload; the imprint anomaly guard
 * keys off a non-empty result. Pure name matching, unit-testable without a
 * real directory. Returns [] when the name is not a `_dir.vpk` at all.
 */
export function findChunkSiblingNames(dirVpkFileName: string, siblingFileNames: string[]): string[] {
    const base = dirVpkFileName.replace(/_dir\.vpk$/i, '');
    if (base === dirVpkFileName) return [];
    const prefix = `${base.toLowerCase()}_`;
    return siblingFileNames.filter((name) => {
        const lower = name.toLowerCase();
        if (!lower.startsWith(prefix) || !lower.endsWith('.vpk')) return false;
        const middle = lower.slice(prefix.length, -'.vpk'.length);
        return /^\d+$/.test(middle);
    });
}

/** One VPK directory entry with its logical payload size. */
export interface VpkEntryStat {
    /** Entry path exactly as parseVpkDirectory would produce it. */
    path: string;
    /** Logical entry byte length: preload bytes + archive entry length. */
    size: number;
    /** Unsigned CRC from the directory, independent of the VPK's own identity. */
    crc32: number;
}

/**
 * Parse a VPK's directory tree into per-entry logical sizes (preload bytes +
 * archive entry length). Built for the imprint repack parity check: it needs
 * the input and output entry trees with sizes, which parseVpkDirectory does
 * not surface. Directory-tree only (no data reads), side-effect free, and
 * uncached (callers compare freshly written temp files). Returns null when
 * the file is not a readable VPK directory.
 */
export function parseVpkEntryStats(vpkPath: string): VpkEntryStat[] | null {
    let fd: number | null = null;
    try {
        fd = openSync(vpkPath, 'r');

        const headerBuffer = Buffer.alloc(12);
        if (readSync(fd, headerBuffer, 0, 12, 0) !== 12 || headerBuffer.readUInt32LE(0) !== VPK_SIGNATURE ||
            ![1, 2].includes(headerBuffer.readUInt32LE(4))) {
            closeSync(fd);
            return null;
        }
        const version = headerBuffer.readUInt32LE(4);
        const treeSize = headerBuffer.readUInt32LE(8);
        const headerSize = version === 2 ? 28 : 12;

        if (!isPlausibleVpkLength(treeSize, fstatSync(fd).size, headerSize)) {
            console.warn(`[vpk] ${vpkPath}: implausible tree size ${treeSize}, refusing to parse`);
            closeSync(fd);
            return null;
        }

        const treeBuffer = Buffer.alloc(treeSize);
        const bytesRead = readSync(fd, treeBuffer, 0, treeSize, headerSize);
        closeSync(fd);
        fd = null;
        if (bytesRead !== treeSize) return null;

        const entries: VpkEntryStat[] = [];
        let offset = 0;
        while (offset < treeBuffer.length) {
            const extResult = readNullTerminatedString(treeBuffer, offset);
            offset += extResult.bytesRead;
            if (extResult.str === '') return entries;
            const extension = extResult.str;

            let firstPath = true;
            while (offset < treeBuffer.length) {
                const pathResult = readNullTerminatedString(treeBuffer, offset);
                offset += pathResult.bytesRead;
                if (pathResult.str === '' && !firstPath) break;
                firstPath = false;
                const dirPath = pathResult.str === ' ' ? '' : pathResult.str;

                while (offset < treeBuffer.length) {
                    const nameResult = readNullTerminatedString(treeBuffer, offset);
                    offset += nameResult.bytesRead;
                    if (nameResult.str === '') break;

                    // Entry metadata block (18 bytes):
                    // CRC(4) PreloadBytes(2) ArchiveIndex(2) EntryOffset(4) EntryLength(4) Terminator(2)
                    if (offset + 18 > treeBuffer.length) return null;
                    const preloadBytes = treeBuffer.readUInt16LE(offset + 4);
                    const entryLength = treeBuffer.readUInt32LE(offset + 12);

                    const fullPath = dirPath
                        ? `${dirPath}/${nameResult.str}.${extension}`
                        : `${nameResult.str}.${extension}`;
                    if (offset + 18 + preloadBytes > treeBuffer.length || treeBuffer.readUInt16LE(offset + 16) !== 0xffff) return null;
                    entries.push({ path: fullPath, size: preloadBytes + entryLength, crc32: treeBuffer.readUInt32LE(offset) });

                    offset += 18 + preloadBytes;
                }
            }
        }
        // Truncation at a directory boundary must not look like a stock file
        // was deleted. A valid tree always ends with an empty extension.
        return null;
    } catch (error) {
        if (fd !== null) {
            try { closeSync(fd); } catch { /* already closed */ }
        }
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
            return null;
        }
        console.warn(`[parseVpkEntryStats] Error parsing ${vpkPath}:`, error);
        return null;
    }
}

/**
 * Read the raw bytes of a single entry out of a VPK, by the exact path string
 * `parseVpkDirectory` would produce for it (case-insensitive). Returns null when
 * the file is not a valid VPK, the entry is absent, or it cannot be read.
 *
 * Reuses the same directory-tree walk as parseVpkDirectory; the only addition is
 * decoding each entry's metadata block (preload bytes inline in the tree +
 * archive data after it) so the bytes can be reassembled. Built for small
 * root-level entries like the embedded addoninfo.txt; it reads the whole entry
 * into memory.
 */
// Lookup index for readVpkEntryBytes, keyed like vpkParseCache on (path,
// mtime, size). A single lookup used to read and walk the whole directory tree
// (~25 ms for pak01's 140K entries), and the 3D preview exporters look up
// dozens of entries per open. Typed arrays keep pak01's index to a few MB on
// top of the tree buffer, which is retained for preload bytes. Small LRU: the
// callers hit pak01 plus the active skin VPKs.
interface VpkEntryIndex {
    mtimeMs: number;
    size: number;
    dataStart: number;
    tree: Buffer;
    slots: Map<string, number>;
    preloadStart: Uint32Array;
    preloadBytes: Uint16Array;
    archiveIndex: Uint16Array;
    entryOffset: Uint32Array;
    entryLength: Uint32Array;
}
/** Import requires complete inline payloads: copying only a split directory VPK loses its chunks. */
export function validateImportVpk(vpkPath: string): void {
    const header = Buffer.alloc(28);
    const descriptor = openSync(vpkPath, 'r');
    try {
        const bytes = readSync(descriptor, header, 0, header.length, 0);
        if (bytes < 12 || header.readUInt32LE(0) !== VPK_SIGNATURE || ![1, 2].includes(header.readUInt32LE(4))
            || header.readUInt32LE(4) === 2 && bytes < 28) {
            throw new Error('Unsupported or incomplete VPK header');
        }
    } finally { closeSync(descriptor); }
    const index = vpkEntryIndex(vpkPath);
    if (!index) throw new Error('Cannot read complete VPK contents');
    // Check the raw directory first so an incomplete tree gets its specific
    // diagnostic before the entry count and payload bounds are validated.
    let offset = 0;
    const readName = () => {
        const end = index.tree.indexOf(0, offset);
        if (end < 0) throw new Error('VPK directory is truncated');
        const present = end > offset;
        offset = end + 1;
        return present;
    };
    while (readName()) {
        let firstPath = true;
        while (true) {
            if (!readName() && !firstPath) break;
            firstPath = false;
            while (readName()) {
                if (offset + 18 > index.tree.length) throw new Error('VPK directory is truncated');
                offset += 18 + index.tree.readUInt16LE(offset + 4);
                if (offset > index.tree.length) throw new Error('VPK preload data is truncated');
            }
        }
    }
    if (index.tree.subarray(offset).some(byte => byte !== 0)) throw new Error('Invalid VPK directory data');
    const stats = parseVpkEntryStats(vpkPath);
    if (!stats?.length || index.slots.size !== stats.length) throw new Error('Cannot read complete VPK contents');
    const dataEnd = header.readUInt32LE(4) === 2 ? index.dataStart + header.readUInt32LE(12) : index.size;
    if (dataEnd + (header.readUInt32LE(4) === 2 ? header.readUInt32LE(16) + header.readUInt32LE(20) + header.readUInt32LE(24) : 0) > index.size) {
        throw new Error('VPK data sections are truncated');
    }
    for (let slot = 0; slot < index.preloadStart.length; slot++) {
        if (index.preloadStart[slot] + index.preloadBytes[slot] > index.tree.length
            || index.tree.readUInt16LE(index.preloadStart[slot] - 2) !== 0xffff) throw new Error('Invalid VPK directory record');
        if (index.entryLength[slot] === 0) continue;
        if (index.archiveIndex[slot] !== VPK_DIR_ARCHIVE_INDEX) throw new Error('Split VPKs must be packed into one self-contained VPK before import');
        if (index.dataStart + index.entryOffset[slot] + index.entryLength[slot] > dataEnd) throw new Error('VPK payload is truncated');
    }
}

const VPK_ENTRY_INDEX_LIMIT = 4;
const vpkEntryIndexes = new Map<string, VpkEntryIndex>();

function buildVpkEntryIndex(vpkPath: string, mtimeMs: number, size: number): VpkEntryIndex | null {
    const fd = openSync(vpkPath, 'r');
    try {
        const headerBuffer = Buffer.alloc(12);
        readSync(fd, headerBuffer, 0, 12, 0);
        if (headerBuffer.readUInt32LE(0) !== VPK_SIGNATURE) return null;

        const version = headerBuffer.readUInt32LE(4);
        const treeSize = headerBuffer.readUInt32LE(8);
        const headerSize = version === 2 ? 28 : 12;
        if (!isPlausibleVpkLength(treeSize, size, headerSize)) {
            console.warn(`[vpk] ${vpkPath}: implausible tree size ${treeSize}, refusing to parse`);
            return null;
        }

        const tree = Buffer.alloc(treeSize);
        readSync(fd, tree, 0, treeSize, headerSize);

        const slots = new Map<string, number>();
        const preloadStart: number[] = [];
        const preloadBytes: number[] = [];
        const archiveIndex: number[] = [];
        const entryOffset: number[] = [];
        const entryLength: number[] = [];

        let offset = 0;
        walk: while (offset < tree.length) {
            const extResult = readNullTerminatedString(tree, offset);
            offset += extResult.bytesRead;
            if (extResult.str === '') break;
            const extension = extResult.str;

            let firstPath = true;
            while (offset < tree.length) {
                const pathResult = readNullTerminatedString(tree, offset);
                offset += pathResult.bytesRead;
                if (pathResult.str === '' && !firstPath) break;
                firstPath = false;
                const dirPath = pathResult.str === ' ' ? '' : pathResult.str;

                while (offset < tree.length) {
                    const nameResult = readNullTerminatedString(tree, offset);
                    offset += nameResult.bytesRead;
                    if (nameResult.str === '') break;
                    // A truncated metadata block ends the walk: entries past it
                    // were unreachable for the old linear scan as well.
                    if (offset + 18 > tree.length) break walk;

                    const fullPath = dirPath
                        ? `${dirPath}/${nameResult.str}.${extension}`
                        : `${nameResult.str}.${extension}`;
                    const key = fullPath.replace(/\\/g, '/').toLowerCase();
                    const preload = tree.readUInt16LE(offset + 4);
                    if (!slots.has(key)) {
                        slots.set(key, preloadStart.length);
                        preloadStart.push(offset + 18);
                        preloadBytes.push(preload);
                        archiveIndex.push(tree.readUInt16LE(offset + 6));
                        entryOffset.push(tree.readUInt32LE(offset + 8));
                        entryLength.push(tree.readUInt32LE(offset + 12));
                    }
                    offset += 18 + preload;
                }
            }
        }

        return {
            mtimeMs,
            size,
            dataStart: headerSize + treeSize,
            tree,
            slots,
            preloadStart: Uint32Array.from(preloadStart),
            preloadBytes: Uint16Array.from(preloadBytes),
            archiveIndex: Uint16Array.from(archiveIndex),
            entryOffset: Uint32Array.from(entryOffset),
            entryLength: Uint32Array.from(entryLength),
        };
    } finally {
        closeSync(fd);
    }
}

function vpkEntryIndex(vpkPath: string): VpkEntryIndex | null {
    let stat;
    try {
        stat = statSync(vpkPath);
    } catch {
        vpkEntryIndexes.delete(vpkPath);
        return null;
    }
    const cached = vpkEntryIndexes.get(vpkPath);
    vpkEntryIndexes.delete(vpkPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        vpkEntryIndexes.set(vpkPath, cached);
        return cached;
    }
    const index = buildVpkEntryIndex(vpkPath, stat.mtimeMs, stat.size);
    if (!index) return null;
    vpkEntryIndexes.set(vpkPath, index);
    if (vpkEntryIndexes.size > VPK_ENTRY_INDEX_LIMIT) {
        vpkEntryIndexes.delete(vpkEntryIndexes.keys().next().value!);
    }
    return index;
}

/** Whether a VPK contains an entry (case-insensitive), via the lookup index. */
export function vpkHasEntry(vpkPath: string, entryPath: string): boolean {
    try {
        return vpkEntryIndex(vpkPath)?.slots.has(entryPath.replace(/\\/g, '/').toLowerCase()) ?? false;
    } catch {
        return false;
    }
}

export function readVpkEntryBytes(vpkPath: string, entryPath: string): Buffer | null {
    try {
        const index = vpkEntryIndex(vpkPath);
        const slot = index?.slots.get(entryPath.replace(/\\/g, '/').toLowerCase());
        if (!index || slot === undefined) return null;

        const preloadStart = index.preloadStart[slot];
        const preload = index.tree.subarray(preloadStart, preloadStart + index.preloadBytes[slot]);
        const entryLength = index.entryLength[slot];
        const entryOffset = index.entryOffset[slot];
        const archiveIndex = index.archiveIndex[slot];
        if (entryLength === 0) return Buffer.from(preload);

        // entryLength is an untrusted uint32: check it against the file that
        // actually holds the data before allocating.
        let archiveData: Buffer;
        if (archiveIndex === VPK_DIR_ARCHIVE_INDEX) {
            const dataOffset = index.dataStart + entryOffset;
            if (!isPlausibleVpkLength(entryLength, index.size, dataOffset, MAX_VPK_ENTRY_SIZE)) {
                throw new Error(`implausible entry length ${entryLength} for ${entryPath}`);
            }
            const fd = openSync(vpkPath, 'r');
            try {
                archiveData = Buffer.alloc(entryLength);
                readSync(fd, archiveData, 0, entryLength, dataOffset);
            } finally {
                closeSync(fd);
            }
        } else {
            const archivePath = vpkPath.replace(/_dir\.vpk$/i, `_${String(archiveIndex).padStart(3, '0')}.vpk`);
            const afd = openSync(archivePath, 'r');
            try {
                if (!isPlausibleVpkLength(entryLength, fstatSync(afd).size, entryOffset, MAX_VPK_ENTRY_SIZE)) {
                    throw new Error(`implausible entry length ${entryLength} for ${entryPath}`);
                }
                archiveData = Buffer.alloc(entryLength);
                readSync(afd, archiveData, 0, entryLength, entryOffset);
            } finally {
                closeSync(afd);
            }
        }
        return Buffer.concat([preload, archiveData]);
    } catch (error) {
        console.warn(`[readVpkEntryBytes] Error reading ${entryPath} from ${vpkPath}:`, error);
        return null;
    }
}

/**
 * Extract hero name from a VPK file path if it's a hero-related file
 * Returns null if not a hero file
 */
export function extractHeroFromPath(filePath: string): string | null {
    // Hero path patterns for Source 2 games (including Deadlock which uses heroes_wip)
    const patterns = [
        // Standard Source 2 patterns
        /models\/heroes\/([^/]+)\//i,
        /materials\/models\/heroes\/([^/]+)\//i,
        /particles\/heroes\/([^/]+)\//i,
        /sounds\/heroes\/([^/]+)\//i,
        /scripts\/heroes\/([^/]+)/i,
        // Deadlock-specific patterns (uses heroes_wip instead of heroes)
        /models\/heroes_wip\/([^/]+)\//i,
        /materials\/models\/heroes_wip\/([^/]+)\//i,
        /materials\/heroes_wip\/([^/]+)\//i,
        /particles\/heroes_wip\/([^/]+)\//i,
        /sounds\/heroes_wip\/([^/]+)\//i,
        /scripts\/heroes_wip\/([^/]+)/i,
    ];

    for (const pattern of patterns) {
        const match = filePath.match(pattern);
        if (match) {
            return match[1].toLowerCase();
        }
    }

    return null;
}

const INSTALLED_HERO_PATH_PATTERNS: ReadonlyArray<{ pattern: RegExp; sound?: boolean }> = [
    { pattern: /(?:^|\/)(?:models|materials(?:\/models)?)\/heroes(?:_wip|_staging)?\/(?:hero_)?([a-z0-9_]+)(?:\/|\.)/ },
    { pattern: /(?:^|\/)particles\/(?:heroes(?:_wip|_staging)?|abilities|weapon_fx)\/([a-z0-9_]+)(?:\/|\.)/ },
    { pattern: /(?:^|\/)scripts\/heroes(?:_wip|_staging)?\/(?:hero_)?([a-z0-9_]+)(?:\/|\.)/ },
    { pattern: /(?:^|\/)sounds\/(?:abilities|heroes(?:_wip|_staging)?|vo)\/([a-z0-9_]+)\//, sound: true },
    { pattern: /(?:^|\/)sounds\/[^/]+\/hero_([a-z0-9_]+)\//, sound: true },
    { pattern: /(?:^|\/)soundevents\/(?:hero|citadel)\/(?:hero_)?([a-z0-9_]+)\.vsndevts(?:_c)?$/, sound: true },
];

function supportedSoundHero(code: string): string | undefined {
    // A known disabled sound hero is not a legacy model alias for another hero.
    const soundHero = heroForSoundCodename(LEGACY_SOUND_CODENAME_MERGE[code] ?? code);
    return soundHero ? canonicalSupportedHeroName(soundHero) : heroForModelCodename(code);
}

/** All supported hero identities named by recognized asset paths in one VPK. */
export function inferHeroesFromVpkPaths(paths: readonly string[]): string[] {
    const heroes = new Set<string>();
    for (const rawPath of paths) {
        const path = rawPath.replace(/\\/g, '/').toLowerCase();
        for (const { pattern, sound } of INSTALLED_HERO_PATH_PATTERNS) {
            const code = path.match(pattern)?.[1];
            if (!code) continue;
            const hero = sound ? supportedSoundHero(code) : heroForModelCodename(code);
            if (hero) heroes.add(hero);
        }
        if (/^panorama\/images\/heroes\//.test(path)) {
            const stem = path.split('/').at(-1)?.split('.')[0] ?? '';
            // Card names append suffixes to both codenames and display names.
            const tokens = stem.split('_');
            while (tokens.length > 0) {
                const hero = heroForModelCodename(tokens.join('_'), 'panorama');
                if (hero) {
                    heroes.add(hero);
                    break;
                }
                tokens.pop();
            }
        }
    }
    return [...heroes].sort((a, b) => a.localeCompare(b));
}

/**
 * Ability-VFX layer roots. A hero's recolorable ability effects live in two
 * particle dirs, keyed by the model/particle codename (Paige = `bookworm`),
 * which is the namespace used by `models/`+`particles/abilities/`, NOT the
 * sound-path namespace:
 *   particles/abilities/<codename>/   (the 4 abilities + ult, melee, dash)
 *   particles/weapon_fx/<codename>/   (primary-fire muzzle/tracer/impact fx)
 * Isolating exactly these lets the recolor be layered onto a different body
 * skin. The ult-dragon material (models/heroes_wip/<codename>/materials/) and
 * ability sounds are deliberately out of scope here: the dragon has no path
 * convention separating it from the body model, so it's handled by a
 * regenerate-from-base hue shift instead of extraction (see docs).
 */
const VFX_LAYER_PATTERNS: RegExp[] = [
    /(?:^|\/)particles\/abilities\/([a-z0-9_]+)\//i,
    /(?:^|\/)particles\/weapon_fx\/([a-z0-9_]+)\//i,
];

export interface VfxLayer {
    /** Model/particle codename the VFX targets (e.g. `bookworm` = Paige). */
    codename: string;
    /** Every `particles/{abilities,weapon_fx}/<codename>/` entry in the VPK. */
    paths: string[];
    /** Split-plan prefixes that select exactly this layer (no leading slash,
     *  to match valve_pak entry paths and vpkmerge's starts_with predicate). */
    prefixes: string[];
}

/**
 * Detect a single-hero ability-VFX layer in a VPK's path list. Returns null
 * when no ability/weapon_fx particles are present, or when more than one
 * codename appears: a single layer must have an unambiguous owner.
 */
export function detectVfxLayer(paths: string[]): VfxLayer | null {
    const byCodename = new Map<string, string[]>();
    for (const filePath of paths) {
        for (const re of VFX_LAYER_PATTERNS) {
            const match = filePath.match(re);
            if (!match) continue;
            const codename = match[1].toLowerCase();
            const list = byCodename.get(codename);
            if (list) list.push(filePath);
            else byCodename.set(codename, [filePath]);
            break;
        }
    }
    if (byCodename.size !== 1) return null;
    const [codename, vfxPaths] = [...byCodename][0];
    return {
        codename,
        paths: vfxPaths.sort(),
        prefixes: [
            `particles/abilities/${codename}/`,
            `particles/weapon_fx/${codename}/`,
        ],
    };
}

/**
 * Convenience wrapper: parse the VPK directory (cached) and detect a VFX layer.
 * Returns null when the VPK can't be parsed or carries no single-hero VFX.
 */
export function detectVfxLayerFromVpk(vpkPath: string): VfxLayer | null {
    const paths = parseVpkDirectoryCached(vpkPath);
    if (!paths || paths.length === 0) return null;
    return detectVfxLayer(paths);
}

/**
 * Best-effort label derived from a VPK's file tree (VPKs have no authored
 * title). Returns null when nothing distinctive matches — caller should
 * fall back to the filename rather than guess.
 */
export function getVpkLabel(vpkPath: string): string | null {
    const paths = parseVpkDirectory(vpkPath);
    if (!paths || paths.length === 0) return null;

    const titleCase = (s: string) =>
        s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim();

    const heroes = new Set<string>();
    for (const p of paths) {
        const hero = extractHeroFromPath(p);
        if (hero) heroes.add(hero);
    }
    if (heroes.size > 0 && heroes.size <= 3) {
        return [...heroes].map(titleCase).join(', ');
    }

    const extractUnique = (pattern: RegExp): string[] => {
        const set = new Set<string>();
        for (const p of paths) {
            const m = p.match(pattern);
            if (m?.[1]) set.add(m[1].toLowerCase());
        }
        return [...set];
    };

    const skyboxes = extractUnique(/materials\/skybox\/([^/]+)\//i);
    if (skyboxes.length === 1) return `${titleCase(skyboxes[0])} skybox`;
    if (skyboxes.length > 1 && skyboxes.length <= 3) {
        return `${skyboxes.map(titleCase).join(', ')} skyboxes`;
    }

    const maps = extractUnique(/^maps\/([^/]+?)(?:\.|\/)/i);
    if (maps.length === 1) return `${titleCase(maps[0])} map`;

    const uiThemes = extractUnique(/panorama\/(?:images|layout|styles)\/(?:hud|themes?)\/([^/]+)\//i);
    if (uiThemes.length === 1) return `${titleCase(uiThemes[0])} UI`;

    return null;
}

/** Batch wrapper around getVpkLabel; omits entries with no label. */
export function getVpkLabels(vpkPaths: Array<{ fileName: string; absPath: string }>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const { fileName, absPath } of vpkPaths) {
        try {
            const label = getVpkLabel(absPath);
            if (label) out[fileName] = label;
        } catch {
            // best-effort; missing label is fine
        }
    }
    return out;
}

/**
 * Get a summary of what a VPK modifies
 */
export function getVpkContentSummary(vpkPath: string): {
    heroes: Set<string>;
    fileCount: number;
    samplePaths: string[];
} {
    const paths = parseVpkDirectory(vpkPath);

    if (!paths) {
        return { heroes: new Set(), fileCount: 0, samplePaths: [] };
    }

    const heroes = new Set<string>();

    for (const path of paths) {
        const hero = extractHeroFromPath(path);
        if (hero) {
            heroes.add(hero);
        }
    }

    return {
        heroes,
        fileCount: paths.length,
        samplePaths: paths.slice(0, 5), // First 5 paths as sample
    };
}
