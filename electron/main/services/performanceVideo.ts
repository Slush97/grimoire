// The video.txt half of a performance preset. Several upstream configs ship a
// video.txt next to their gameinfo.gi and look wrong without it, because the
// gameinfo.gi values assume those render settings. Grimoire writes the preset's
// `setting.*` values into the user's own video.txt in place; the header
// (Version, VendorID, DeviceID) and every display setting stay the user's (see
// `video.exclude` in scripts/performance-presets.json).
//
// Since the 2026-09-29 update Deadlock keeps its cfg in Steam userdata
// (`userdata/<account>/1422450/local/cfg/`) and reads video.txt from there,
// falling back to game/citadel/cfg/video.txt only while the userdata copy does
// not exist yet. Writing the game folder's copy when the userdata one exists
// does nothing in game.
//
// Unlike gameinfo.gi, Deadlock rewrites video.txt itself whenever the user
// changes a graphics setting in game, and that rewrite keeps no comments. An
// inline marker would not survive it, so what Grimoire changed lives in the
// applied-state sidecar instead: per key, the value written and the value it
// replaced. Revert only touches a key that still holds the value Grimoire
// wrote; one the user or the game has changed since is theirs now.
import { existsSync, readdirSync, statSync } from 'fs';
import { join, relative, resolve, sep } from 'path';
import { getCitadelPath } from './deadlock';
import { getSteamRoots } from './steamRoots';
import { normalizeConvarValue } from './performancePresetGen';

const DEADLOCK_APP_ID = '1422450';

export interface VideoState {
    /** Value each key had before Grimoire wrote it; null when it was absent. */
    original: Record<string, string | null>;
    /** Value Grimoire wrote, per key. */
    written: Record<string, string>;
}

/** The userdata video.txt Deadlock reads, or null while it reads the game
 *  folder one. With several Steam accounts, the one that launched Deadlock
 *  last: the game rewrites machine_convars.vcfg next to it on every launch,
 *  while video.txt only changes with a setting. That account is picked whether
 *  or not it has a video.txt yet, because until it does the game falls back to
 *  the game folder copy, not to another account's. */
function userdataVideoPath(): string | null {
    let best: { cfg: string; launched: number } | null = null;
    for (const root of getSteamRoots()) {
        let accounts: string[];
        try {
            accounts = readdirSync(join(root, 'userdata'));
        } catch {
            continue;
        }
        for (const account of accounts) {
            if (!/^\d+$/.test(account)) continue;
            const cfg = join(root, 'userdata', account, DEADLOCK_APP_ID, 'local', 'cfg');
            const stamp = [join(cfg, 'machine_convars.vcfg'), join(cfg, 'video.txt')].find(existsSync);
            if (!stamp) continue;
            const launched = statSync(stamp).mtimeMs;
            if (!best || launched > best.launched) best = { cfg, launched };
        }
    }
    if (!best) return null;
    const path = join(best.cfg, 'video.txt');
    return existsSync(path) ? path : null;
}

export function getVideoPath(deadlockPath: string): string {
    return userdataVideoPath() ?? join(getCitadelPath(deadlockPath), 'cfg', 'video.txt');
}

/** A sidecar can refer to a previously active Steam account. Never let a
 *  copied or damaged sidecar turn that into an arbitrary write path. */
export function isVideoPath(deadlockPath: string, file: string): boolean {
    if (resolve(file) === resolve(getCitadelPath(deadlockPath), 'cfg', 'video.txt')) return true;
    return getSteamRoots().some((root) => {
        const path = relative(join(root, 'userdata'), file).split(sep).join('/');
        return /^\d+\/1422450\/local\/cfg\/video\.txt$/.test(path);
    });
}

const SETTING_RE = /^([ \t]*)"setting\.([A-Za-z_]\w*)"([ \t]+)"([^"\r\n]*)"/;

// The game rewrites video.txt in its own number format ("3.0" comes back as
// "3.000000") and replaces a "-1" resolution with the one it picked. Neither
// is the user changing a setting, so neither may keep a value from being
// switched or put back.
const AUTO_RESOLUTION = new Set(['defaultres', 'defaultresheight']);

function sameValue(current: string | undefined, value: string): boolean {
    if (current === value) return true;
    if (current === undefined || !current.trim() || !value.trim()) return false;
    return normalizeConvarValue(current) === normalizeConvarValue(value);
}

function holdsWritten(key: string, current: string | undefined, written: string): boolean {
    return sameValue(current, written) || (written === '-1' && current !== undefined && AUTO_RESOLUTION.has(key));
}

function toLines(text: string): { lines: string[]; crlf: boolean } {
    const crlf = text.includes('\r\n');
    return { lines: (crlf ? text.split('\r\n').join('\n') : text).split('\n'), crlf };
}

function fromLines(lines: string[], crlf: boolean): string {
    const text = lines.join('\n');
    return crlf ? text.split('\n').join('\r\n') : text;
}

/** setting.* values as the engine reads them (the last occurrence wins). */
function currentValues(lines: string[]): Map<string, string> {
    const values = new Map<string, string>();
    for (const line of lines) {
        const m = SETTING_RE.exec(line);
        if (m) values.set(m[2], m[4]);
    }
    return values;
}

/** Set every occurrence of `key` to `value`, or delete them all for null.
 *  Returns whether the key had any line. */
function setValue(lines: string[], key: string, value: string | null): boolean {
    let found = false;
    for (let i = lines.length - 1; i >= 0; i--) {
        const m = SETTING_RE.exec(lines[i]);
        if (!m || m[2] !== key) continue;
        found = true;
        if (value === null) lines.splice(i, 1);
        else lines[i] = `${m[1]}"setting.${key}"${m[3]}"${value}"${lines[i].slice(m[0].length)}`;
    }
    return found;
}

/** Put back the value each key had before Grimoire wrote it, where the file
 *  still holds what Grimoire wrote. */
export function revertVideo(text: string, state: VideoState): string {
    const { lines, crlf } = toLines(text);
    const current = currentValues(lines);
    for (const [key, value] of Object.entries(state.written)) {
        if (!holdsWritten(key, current.get(key), value)) continue;
        setValue(lines, key, state.original[key] ?? null);
    }
    return fromLines(lines, crlf);
}

export type ApplyVideoResult =
    | { ok: true; text: string; state: VideoState }
    | { ok: false; error: string };

/** Take video.txt from what `previous` wrote (null: nothing) to `settings`.
 *  Existing entries are edited in place; missing ones go in before the closing
 *  brace, formatted like the file's own entries. A value changed in game since
 *  `previous` is the user's, so it stays unless `restore` asks for the preset
 *  value back; it remains in the record either way, which is how the card can
 *  count it and offer to put it back. */
export function applyVideo(
    text: string,
    settings: ReadonlyArray<readonly [string, string]>,
    previous: VideoState | null = null,
    restore = false
): ApplyVideoResult {
    const before = currentValues(toLines(text).lines);
    const changed = new Set(
        previous && !restore
            ? Object.keys(previous.written).filter((key) => !holdsWritten(key, before.get(key), previous.written[key]))
            : []
    );
    const { lines, crlf } = toLines(previous ? revertVideo(text, previous) : text);
    let close = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].trim() === '}') {
            close = i;
            break;
        }
        if (lines[i].trim()) break;
    }
    if (close < 0 || !lines.some((line) => line.includes('{'))) {
        return { ok: false, error: 'video.txt is not in the format Deadlock writes' };
    }

    const current = currentValues(lines);
    const sample = lines.map((line) => SETTING_RE.exec(line)).find(Boolean);
    const indent = sample?.[1] ?? '\t';
    const gap = sample?.[3] ?? '\t\t';

    const state: VideoState = { original: {}, written: {} };
    const missing: string[] = [];
    for (const [key, value] of settings) {
        // A key an earlier apply wrote keeps its pre-Grimoire original.
        const original =
            previous && key in previous.written ? (previous.original[key] ?? null) : (current.get(key) ?? null);
        if (changed.has(key)) {
            state.original[key] = original;
            state.written[key] = value;
            continue;
        }
        if (sameValue(current.get(key), value)) continue;
        state.original[key] = original;
        state.written[key] = value;
        if (!setValue(lines, key, value)) missing.push(`${indent}"setting.${key}"${gap}"${value}"`);
    }
    lines.splice(close, 0, ...missing);
    return { ok: true, text: fromLines(lines, crlf), state };
}

/** How many of the values Grimoire wrote the file still holds. */
export function videoApplied(text: string, state: VideoState): number {
    const current = currentValues(toLines(text).lines);
    return Object.entries(state.written).filter(([key, value]) => holdsWritten(key, current.get(key), value)).length;
}
