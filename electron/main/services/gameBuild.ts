import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { GameBuild, StockFingerprint } from '../../../src/types/complock';
import { parseVpkEntryStats, readVpkEntryBytes } from './vpk';

function read(path: string): string | null {
    try { return readFileSync(path, 'utf8'); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        return ''; // An existing but unreadable manifest cannot prove Steam is idle.
    }
}

export function readGameBuild(deadlockPath: string): GameBuild {
    const manifest = read(join(deadlockPath, '..', '..', 'appmanifest_1422450.acf'));
    const info = read(join(deadlockPath, 'game/citadel/steam.inf'));
    const number = (key: string) => {
        const value = manifest?.match(new RegExp('"' + key + '"\\s+"(\\d+)"', 'i'))?.[1];
        return value && Number.isSafeInteger(Number(value)) ? Number(value) : null;
    };
    const stateFlags = number('StateFlags');
    return {
        buildId: manifest?.match(/"buildid"\s+"(\d+)"/i)?.[1] ?? null,
        lastUpdated: number('LastUpdated'),
        stateFlags,
        clientVersion: info?.match(/^\s*ClientVersion\s*=\s*"?([\w.-]+)"?/im)?.[1] ?? null,
        // Accept only FullyInstalled. Download, staging, validation and unknown
        // bits all defer writes. An unmanaged copy may have no ACF at all.
        updating: manifest !== null && stateFlags !== 4,
    };
}

export function assertSteamIdle(deadlockPath: string): GameBuild {
    const build = readGameBuild(deadlockPath);
    if (build.updating) throw new Error('STEAM_UPDATING');
    return build;
}

export function resourcePath(path: string): string {
    return path.replace(/\\/g, '/').toLowerCase();
}

/** Read the directory once per pass. A missing entry (null) is distinct from
 * an unreadable index (undefined). Only selected resources need data reads. */
export function stockFingerprints(deadlockPath: string, paths: Iterable<string>, verify?: (path: string) => boolean) {
    const wanted = new Set(Array.from(paths, resourcePath));
    const result: Record<string, StockFingerprint | null> = Object.fromEntries(Array.from(wanted, key => [key, null]));
    if (!wanted.size) return result;
    const vpk = join(deadlockPath, 'game/citadel/pak01_dir.vpk');
    const stats = parseVpkEntryStats(vpk);
    if (!stats?.length) return undefined;
    for (const { path: raw, size, crc32 } of stats) {
        const path = resourcePath(raw);
        if (!wanted.has(path)) continue;
        const fingerprint: StockFingerprint = { size, crc32 };
        if (verify?.(path) && size <= 16 * 1024 ** 2) {
            const bytes = readVpkEntryBytes(vpk, raw);
            if (bytes?.length === size) fingerprint.sha256 = createHash('sha256').update(bytes).digest('hex');
        }
        result[path] = fingerprint;
    }
    return result;
}
