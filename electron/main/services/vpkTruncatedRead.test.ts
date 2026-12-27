import { mkdtempSync, promises as fsp, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateVpkParseCache, parseVpkDirectoriesAsync, parseVpkDirectory, type VpkParseStats } from './vpk';
import { parseVpksInWorkers } from './workers';

/**
 * Build a valid VPK v2 buffer whose directory tree exceeds the 64 KiB single-read
 * scratch buffer so all three parsers enter the multi-read allocation path.
 */
function buildLargeTreeVpk(entryCount = 2600): { buffer: Buffer; treeSize: number; entryCount: number } {
  const chunks: Buffer[] = [];
  chunks.push(Buffer.from('vtex_c\0', 'utf8'));
  chunks.push(Buffer.from('materials/models/heroes/haze/long_directory_name\0', 'utf8'));
  for (let i = 0; i < entryCount; i++) {
    chunks.push(Buffer.from(`texture_asset_entry_${String(i).padStart(5, '0')}\0`, 'utf8'));
    const meta = Buffer.alloc(18);
    meta.writeUInt16LE(0x7fff, 6);
    meta.writeUInt32LE(0, 8);
    meta.writeUInt32LE(0, 12);
    meta.writeUInt16LE(0xffff, 16);
    chunks.push(meta);
  }
  chunks.push(Buffer.from([0, 0, 0]));

  const treeBuf = Buffer.concat(chunks);
  const header = Buffer.alloc(28);
  header.writeUInt32LE(0x55aa1234, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(treeBuf.length, 8);
  header.writeUInt32LE(0, 12);

  return { buffer: Buffer.concat([header, treeBuf]), treeSize: treeBuf.length, entryCount };
}

describe('VPK directory parsers reject truncated / premature-EOF reads', () => {
  let dir: string;

  beforeEach(() => {
    invalidateVpkParseCache();
    dir = mkdtempSync(join(tmpdir(), 'grimoire-vpk-eof-'));
  });

  afterEach(() => {
    invalidateVpkParseCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns null across sync, async, and worker paths on premature EOF when tree exceeds 64 KiB', async () => {
    const valid = buildLargeTreeVpk(2600);
    expect(valid.treeSize).toBeGreaterThan(64 * 1024);

    // Write only ~70 KiB of a ~115 KiB VPK while supplying the original full size
    // as knownFileSize (simulating a file truncated mid-scan after stat()).
    const truncatedPath = join(dir, 'truncated_large_dir.vpk');
    const truncatedLen = 70 * 1024;
    expect(truncatedLen).toBeLessThan(28 + valid.treeSize);
    writeFileSync(truncatedPath, valid.buffer.subarray(0, truncatedLen));

    const staleFileSize = valid.buffer.length;

    // 1. Sync path
    expect(parseVpkDirectory(truncatedPath, staleFileSize)).toBeNull();

    // 2. Async in-process pool path
    invalidateVpkParseCache();
    const asyncMap = await parseVpkDirectoriesAsync([truncatedPath], {
      knownStats: new Map([[truncatedPath, { mtimeMs: 1, size: staleFileSize }]]),
    });
    expect(asyncMap.get(truncatedPath)).toBeNull();

    // 3. Worker-pool path (both stale pre-truncation size and live stat size)
    const workerResults = await parseVpksInWorkers([
      { id: 'truncated-stale', vpkPath: truncatedPath, knownFileSize: staleFileSize },
      { id: 'truncated-live', vpkPath: truncatedPath },
    ]);
    expect(workerResults).toHaveLength(2);
    expect(workerResults[0].paths).toBeNull();
    expect(workerResults[1].paths).toBeNull();
  });

  it('returns null across sync, async, and worker paths on a truncated VPK v2 header (<28 bytes)', async () => {
    const truncatedHeaderPath = join(dir, 'truncated_v2_header_dir.vpk');
    const buf = Buffer.alloc(20);
    buf.writeUInt32LE(0x55aa1234, 0);
    buf.writeUInt32LE(2, 4);
    buf.writeUInt32LE(0, 8);
    writeFileSync(truncatedHeaderPath, buf);

    const staleFileSize = 1024;
    expect(parseVpkDirectory(truncatedHeaderPath, staleFileSize)).toBeNull();

    invalidateVpkParseCache();
    const asyncMap = await parseVpkDirectoriesAsync([truncatedHeaderPath], {
      knownStats: new Map([[truncatedHeaderPath, { mtimeMs: 1, size: staleFileSize }]]),
    });
    expect(asyncMap.get(truncatedHeaderPath)).toBeNull();

    const workerResults = await parseVpksInWorkers([
      { id: 'truncated-header', vpkPath: truncatedHeaderPath, knownFileSize: staleFileSize },
    ]);
    expect(workerResults[0].paths).toBeNull();
  });

  it('parses an intact >64 KiB VPK tree identically across sync, async, and worker paths', async () => {
    const valid = buildLargeTreeVpk(2600);
    const intactPath = join(dir, 'intact_large_dir.vpk');
    writeFileSync(intactPath, valid.buffer);

    const syncPaths = parseVpkDirectory(intactPath, valid.buffer.length);
    expect(syncPaths).toHaveLength(valid.entryCount);

    invalidateVpkParseCache();
    const asyncMap = await parseVpkDirectoriesAsync([intactPath], {
      knownStats: new Map([[intactPath, { mtimeMs: 1, size: valid.buffer.length }]]),
    });
    expect(asyncMap.get(intactPath)).toEqual(syncPaths);

    const workerResults = await parseVpksInWorkers([
      { id: 'intact-large', vpkPath: intactPath, knownFileSize: valid.buffer.length },
    ]);
    expect(workerResults[0].paths).toEqual(syncPaths);
  });

  it('does not poison vpkParseCache on transient I/O errors or premature EOF', async () => {
    const valid = buildLargeTreeVpk(2600);
    const vpkPath = join(dir, 'transient_error_dir.vpk');
    writeFileSync(vpkPath, valid.buffer);
    const knownStats = new Map([[vpkPath, { mtimeMs: 12345, size: valid.buffer.length }]]);

    // 1. Simulate a transient EBUSY error on open.
    const openSpy = vi.spyOn(fsp, 'open').mockRejectedValueOnce(
      Object.assign(new Error('resource busy'), { code: 'EBUSY' })
    );
    const first = await parseVpkDirectoriesAsync([vpkPath], { knownStats });
    expect(first.get(vpkPath)).toBeNull();
    openSpy.mockRestore();

    // Subsequent read with the exact same stat fingerprint must retry and succeed.
    const retryStats: VpkParseStats = { hits: 0, misses: 0 };
    const second = await parseVpkDirectoriesAsync([vpkPath], { knownStats, stats: retryStats });
    expect(second.get(vpkPath)).toHaveLength(valid.entryCount);
    expect(retryStats).toEqual({ hits: 0, misses: 1 });

    // Once parsed successfully, the next call hits the cache.
    const warmStats: VpkParseStats = { hits: 0, misses: 0 };
    const third = await parseVpkDirectoriesAsync([vpkPath], { knownStats, stats: warmStats });
    expect(third.get(vpkPath)).toEqual(second.get(vpkPath));
    expect(warmStats).toEqual({ hits: 1, misses: 0 });

    // 2. Premature EOF with stale knownStats must also not poison the cache.
    invalidateVpkParseCache();
    writeFileSync(vpkPath, valid.buffer.subarray(0, 70 * 1024));
    const eofRead = await parseVpkDirectoriesAsync([vpkPath], { knownStats });
    expect(eofRead.get(vpkPath)).toBeNull();

    writeFileSync(vpkPath, valid.buffer);
    const recovered = await parseVpkDirectoriesAsync([vpkPath], { knownStats });
    expect(recovered.get(vpkPath)).toHaveLength(valid.entryCount);
  });
});
