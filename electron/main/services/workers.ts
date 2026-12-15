import { availableParallelism } from 'os';
import { Worker } from 'worker_threads';

export interface FileFingerprintTask {
    id: string;
    filePath: string;
}

export interface FileFingerprintResult {
    id: string;
    filePath: string;
    size: number;
    mtimeMs: number;
    crc32: string;
    error?: string;
}

export interface FileFingerprintWorkerOptions {
    concurrency?: number;
    signal?: AbortSignal;
    onResult?: (result: FileFingerprintResult) => void;
}

/** House default for bounded per-file work pools (worker threads or
 *  subprocess fan-out): cores minus one, capped at 8. Exported so callers
 *  running their own pools (e.g. the bulk imprint's vpkmerge subprocesses)
 *  share the same number instead of hardcoding a copy. */
export const DEFAULT_WORKER_CONCURRENCY = Math.max(1, Math.min(8, availableParallelism() - 1));

// Long-lived worker: waits for task messages and fingerprints one file per
// message, so the pool reuses threads across a batch instead of paying worker
// startup for every file.
const FINGERPRINT_WORKER_SCRIPT = String.raw`
const { parentPort } = require('worker_threads');
const { createReadStream, promises: fs } = require('fs');

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < table.length; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) {
      value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    }
    table[i] = value >>> 0;
  }
  return table;
})();

async function crc32File(filePath) {
  let crc = 0xffffffff;
  const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
  for await (const chunk of stream) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    for (let index = 0; index < buffer.length; index++) {
      crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ buffer[index]) & 0xff];
    }
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

parentPort.on('message', async (task) => {
  try {
    const stats = await fs.stat(task.filePath);
    const crc32 = await crc32File(task.filePath);
    parentPort.postMessage({
      id: task.id,
      filePath: task.filePath,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      crc32,
    });
  } catch (err) {
    parentPort.postMessage({
      id: task.id,
      filePath: task.filePath,
      size: 0,
      mtimeMs: 0,
      crc32: '',
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
`;

/**
 * Fingerprint a batch of files (size + CRC-32) across a small pool of reused
 * worker threads. Results are returned in task order. Per-file read/stat errors
 * come back on the individual result's `error` field; the returned promise only
 * rejects on abort or a catastrophic worker failure.
 */
export function fingerprintFilesInWorkers(
    tasks: FileFingerprintTask[],
    options: FileFingerprintWorkerOptions = {}
): Promise<FileFingerprintResult[]> {
    if (tasks.length === 0) return Promise.resolve([]);

    const concurrency = Math.max(1, Math.min(options.concurrency ?? DEFAULT_WORKER_CONCURRENCY, tasks.length));
    const results = new Array<FileFingerprintResult>(tasks.length);

    return new Promise<FileFingerprintResult[]>((resolve, reject) => {
        const { signal } = options;
        const workers: Worker[] = [];
        const inFlight = new Map<Worker, number>();
        let nextIndex = 0;
        let completed = 0;
        let settled = false;

        const cleanup = (): void => {
            signal?.removeEventListener('abort', onAbort);
            for (const worker of workers) void worker.terminate();
        };
        const fail = (err: Error): void => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
        };
        const succeed = (): void => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(results);
        };
        const onAbort = (): void => fail(new Error('File fingerprint worker cancelled'));

        if (signal?.aborted) {
            reject(new Error('File fingerprint worker cancelled'));
            return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });

        const dispatch = (worker: Worker): void => {
            if (settled || nextIndex >= tasks.length) return;
            const index = nextIndex++;
            inFlight.set(worker, index);
            worker.postMessage(tasks[index]);
        };

        for (let i = 0; i < concurrency; i++) {
            const worker = new Worker(FINGERPRINT_WORKER_SCRIPT, { eval: true });
            workers.push(worker);

            worker.on('message', (result: FileFingerprintResult) => {
                const index = inFlight.get(worker);
                inFlight.delete(worker);
                if (typeof index === 'number') {
                    results[index] = result;
                    options.onResult?.(result);
                    completed++;
                }
                if (completed >= tasks.length) {
                    succeed();
                    return;
                }
                dispatch(worker);
            });
            worker.on('error', (err) => fail(err));
            worker.on('exit', (code) => {
                if (!settled && code !== 0) {
                    fail(new Error(`File fingerprint worker exited with code ${code}`));
                }
            });

            dispatch(worker);
        }
    });
}

/** Fingerprint a single file via a one-worker pool. */
export async function fingerprintFileInWorker(
    task: FileFingerprintTask,
    signal?: AbortSignal
): Promise<FileFingerprintResult> {
    const [result] = await fingerprintFilesInWorkers([task], { concurrency: 1, signal });
    return result;
}

export interface VpkParseTask {
    id: string;
    vpkPath: string;
    /** Optional pre-stat file size override (used when caller already stat'd the file
     *  or by tests simulating a mid-scan truncation race). */
    knownFileSize?: number;
}

export interface VpkParseResult {
    id: string;
    vpkPath: string;
    /** Stat captured BEFORE the read, so a cache entry keyed on it can only be
     *  older-or-equal to the parsed content, never newer. */
    mtimeMs: number;
    size: number;
    /** null = stat succeeded but the file is not a parseable VPK (matches the
     *  sync parseVpkDirectory contract). */
    paths: string[] | null;
    /** Set when stat/read threw (e.g. file deleted mid-scan). */
    error?: string;
}

export interface VpkParseWorkerOptions {
    concurrency?: number;
    signal?: AbortSignal;
    onResult?: (result: VpkParseResult) => void;
}

// Long-lived worker mirroring FINGERPRINT_WORKER_SCRIPT's lifecycle: one VPK
// parse per task message, threads reused across the batch.
//
// The tree parser below is a mechanical copy of parseVpkDirectory in vpk.ts
// (keep in sync with vpk.ts). It cannot be imported because this script is
// eval'd inside the worker; eval is the proven packaged-build path (a bundled
// worker entry file would need asar-aware resolution).
//
// console.warn calls inside the parser still reach the terminal (worker
// stdout/stderr is piped to the parent) but without main-process log context.
const VPK_PARSE_WORKER_SCRIPT = String.raw`
const { parentPort } = require('worker_threads');
const { openSync, readSync, closeSync, statSync, fstatSync } = require('fs');

const VPK_SIGNATURE = 0x55AA1234;

// Mirror of isPlausibleVpkLength / MAX_VPK_TREE_SIZE in vpk.ts. This worker is
// an eval'd source string so it cannot import them, so keep the two in step.
const MAX_VPK_TREE_SIZE = 64 * 1024 * 1024;
const INITIAL_READ_SIZE = 64 * 1024;
const initialReadBuffer = Buffer.allocUnsafe(INITIAL_READ_SIZE);

function parseVpkDirectory(vpkPath, knownFileSize) {
  let fd;
  try {
    fd = openSync(vpkPath, 'r');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    console.error('[parseVpkDirectory:worker] Error parsing ' + vpkPath + ':', error);
    return null;
  }

  let treeBuffer;
  let treeEnd;
  let offset = 0;
  try {
    const bytesRead = readSync(fd, initialReadBuffer, 0, INITIAL_READ_SIZE, 0);
    if (bytesRead < 12) {
      closeSync(fd);
      return null;
    }

    const signature = initialReadBuffer.readUInt32LE(0);
    if (signature !== VPK_SIGNATURE) {
      closeSync(fd);
      return null;
    }

    const version = initialReadBuffer.readUInt32LE(4);
    const treeSize = initialReadBuffer.readUInt32LE(8);
    const headerSize = version === 2 ? 28 : 12;
    if (bytesRead < headerSize) {
      closeSync(fd);
      return null;
    }

    if (headerSize + treeSize <= bytesRead) {
      treeBuffer = initialReadBuffer;
      offset = headerSize;
      treeEnd = headerSize + treeSize;
      closeSync(fd);
    } else {
      const fileSize = typeof knownFileSize === 'number' ? knownFileSize : fstatSync(fd).size;
      if (
        !Number.isFinite(treeSize) ||
        treeSize < 0 ||
        treeSize > MAX_VPK_TREE_SIZE ||
        treeSize > Math.max(0, fileSize - headerSize)
      ) {
        closeSync(fd);
        return null;
      }

      treeBuffer = Buffer.allocUnsafe(treeSize);
      const alreadyInBuf = Math.max(0, bytesRead - headerSize);
      if (alreadyInBuf > 0) {
        initialReadBuffer.copy(treeBuffer, 0, headerSize, headerSize + alreadyInBuf);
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
    try { closeSync(fd); } catch {}
    console.error('[parseVpkDirectory:worker] Error parsing ' + vpkPath + ':', error);
    return null;
  }

  try {
    const paths = [];
    const treeStart = offset;
    let properlyTerminated = false;

    while (offset < treeEnd) {
      const extZero = treeBuffer.indexOf(0, offset);
      const extEnd = extZero === -1 || extZero >= treeEnd ? treeEnd : extZero;
      const extension = extEnd === offset ? '' : treeBuffer.toString('utf8', offset, extEnd);
      offset = extEnd + 1;

      if (extension === '') {
        properlyTerminated = true;
        break;
      }

      let extensionProperlyTerminated = false;
      const extSuffix = '.' + extension;

      // As in vpk.ts: an empty first directory is the root, not the end of the list.
      let firstPath = true;
      while (offset < treeEnd) {
        const pathZero = treeBuffer.indexOf(0, offset);
        const pathEnd = pathZero === -1 || pathZero >= treeEnd ? treeEnd : pathZero;
        const rawPath = pathEnd === offset ? '' : treeBuffer.toString('utf8', offset, pathEnd);
        offset = pathEnd + 1;

        if (rawPath === '' && !firstPath) {
          extensionProperlyTerminated = true;
          break;
        }
        firstPath = false;

        const dirPrefix = rawPath === ' ' || rawPath === '' ? '' : rawPath + '/';
        const dirPath = rawPath === ' ' ? '' : rawPath;
        let pathProperlyTerminated = false;

        while (offset < treeEnd) {
          const nameZero = treeBuffer.indexOf(0, offset);
          const nameEnd = nameZero === -1 || nameZero >= treeEnd ? treeEnd : nameZero;
          if (nameEnd === offset) {
            offset = nameEnd + 1;
            pathProperlyTerminated = true;
            break;
          }

          const filename = treeBuffer.toString('utf8', offset, nameEnd);
          offset = nameEnd + 1;

          paths.push(dirPrefix ? dirPrefix + filename + extSuffix : filename + extSuffix);

          offset += 18;

          if (offset - 14 >= treeStart && offset - 14 < treeEnd - 1) {
            const preloadBytes = treeBuffer.readUInt16LE(offset - 14);
            offset += preloadBytes;
          }
        }

        if (!pathProperlyTerminated) {
          console.warn('[parseVpkDirectory:worker] Warning: Filename section for path "' + dirPath + '" (ext: ' + extension + ') did not terminate properly - buffer exhausted at offset ' + (offset - treeStart) + '/' + (treeEnd - treeStart));
        }
      }

      if (!extensionProperlyTerminated) {
        console.warn('[parseVpkDirectory:worker] Warning: Path section for extension "' + extension + '" did not terminate properly - buffer exhausted at offset ' + (offset - treeStart) + '/' + (treeEnd - treeStart));
      }
    }

    if (!properlyTerminated) {
      console.warn('[parseVpkDirectory:worker] ' + vpkPath + ': tree did not terminate properly (offset ' + (offset - treeStart) + '/' + (treeEnd - treeStart) + '). Some files may be missing from conflict detection.');
    }

    if (properlyTerminated && offset < treeEnd) {
      const remainingBytes = treeEnd - offset;
      if (remainingBytes > 16) {
        console.warn('[parseVpkDirectory:worker] ' + vpkPath + ': ' + remainingBytes + ' bytes remaining after tree termination.');
      }
    }

    return paths;
  } catch (error) {
    console.error('[parseVpkDirectory:worker] Error parsing ' + vpkPath + ':', error);
    return null;
  }
}

parentPort.on('message', (task) => {
  try {
    const stats = statSync(task.vpkPath);
    const paths = parseVpkDirectory(
      task.vpkPath,
      typeof task.knownFileSize === 'number' ? task.knownFileSize : stats.size
    );
    parentPort.postMessage({
      id: task.id,
      vpkPath: task.vpkPath,
      mtimeMs: stats.mtimeMs,
      size: stats.size,
      paths,
    });
  } catch (err) {
    parentPort.postMessage({
      id: task.id,
      vpkPath: task.vpkPath,
      mtimeMs: 0,
      size: 0,
      paths: null,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
`;

/**
 * Parse a batch of VPK directory trees across a small pool of reused worker
 * threads. Results are returned in task order. Per-file stat/read errors come
 * back on the individual result's `error` field; the returned promise only
 * rejects on abort or a catastrophic worker failure.
 *
 * Deliberately a clone of fingerprintFilesInWorkers rather than a shared
 * generic pool, so the shipped fingerprint path stays untouched.
 */
export function parseVpksInWorkers(
    tasks: VpkParseTask[],
    options: VpkParseWorkerOptions = {}
): Promise<VpkParseResult[]> {
    if (tasks.length === 0) return Promise.resolve([]);

    const concurrency = Math.max(1, Math.min(options.concurrency ?? DEFAULT_WORKER_CONCURRENCY, tasks.length));
    const results = new Array<VpkParseResult>(tasks.length);

    return new Promise<VpkParseResult[]>((resolve, reject) => {
        const { signal } = options;
        const workers: Worker[] = [];
        const inFlight = new Map<Worker, number>();
        let nextIndex = 0;
        let completed = 0;
        let settled = false;

        const cleanup = (): void => {
            signal?.removeEventListener('abort', onAbort);
            for (const worker of workers) void worker.terminate();
        };
        const fail = (err: Error): void => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
        };
        const succeed = (): void => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(results);
        };
        const onAbort = (): void => fail(new Error('VPK parse worker cancelled'));

        if (signal?.aborted) {
            reject(new Error('VPK parse worker cancelled'));
            return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });

        const dispatch = (worker: Worker): void => {
            if (settled || nextIndex >= tasks.length) return;
            const index = nextIndex++;
            inFlight.set(worker, index);
            worker.postMessage(tasks[index]);
        };

        for (let i = 0; i < concurrency; i++) {
            const worker = new Worker(VPK_PARSE_WORKER_SCRIPT, { eval: true });
            workers.push(worker);

            worker.on('message', (result: VpkParseResult) => {
                const index = inFlight.get(worker);
                inFlight.delete(worker);
                if (typeof index === 'number') {
                    results[index] = result;
                    options.onResult?.(result);
                    completed++;
                }
                if (completed >= tasks.length) {
                    succeed();
                    return;
                }
                dispatch(worker);
            });
            worker.on('error', (err) => fail(err));
            worker.on('exit', (code) => {
                if (!settled && code !== 0) {
                    fail(new Error(`VPK parse worker exited with code ${code}`));
                }
            });

            dispatch(worker);
        }
    });
}
