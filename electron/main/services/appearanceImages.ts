/**
 * Custom launcher / sidebar background images and app wallpaper media.
 *
 * The user can give Sidebar surfaces a custom uploaded image (stored locally
 * and returned as small base64 data URLs) and give the global app wallpaper a
 * custom image, GIF, or video.
 *
 * Wallpapers are copied directly from disk after a `stat` size check and
 * served through the privileged `grimoire-wallpaper:` protocol with HTTP Range
 * support, avoiding large base64 payloads over IPC or in renderer memory.
 *
 * Layout: userData/appearance-backgrounds/<surface>.<ext>      (baked override)
 *         userData/appearance-backgrounds/wallpaper.<ext>      (active wallpaper)
 *         userData/appearance-backgrounds/sources/<surface>.<ext> + meta.json
 *                                                              (original + crop)
 */
import { createReadStream, existsSync, promises as fs } from 'fs';
import { Readable } from 'stream';
import { randomUUID } from 'crypto';
import { join, extname, basename } from 'path';
import { app, protocol } from 'electron';
import type { AppearanceSurface, AppearanceImageKey } from '../../../src/types/mod';
import type { SetAppearanceWallpaperResult } from '../../../src/types/electron';
import type { CropRect } from './lockerModImages';

export const WALLPAPER_SCHEME = 'grimoire-wallpaper';
export const WALLPAPER_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const WALLPAPER_MAX_VIDEO_BYTES = 30 * 1024 * 1024;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
};

const VIDEO_MIME_BY_EXT: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
};

const WALLPAPER_MIME_BY_EXT: Record<string, string> = {
    ...IMAGE_MIME_BY_EXT,
    ...VIDEO_MIME_BY_EXT,
};

const IMAGE_EXT_BY_MIME: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
};

/** Sidebar surfaces (image-only, support crop editor). */
const SIDEBAR_SURFACES: readonly AppearanceSurface[] = [
    'launchModded',
    'launchVanilla',
    'activeTab',
    'volume',
];

/** All valid appearance keys, guarded so a malformed renderer call can never
 *  write outside the expected filenames. */
const SURFACES: readonly AppearanceImageKey[] = [
    ...SIDEBAR_SURFACES,
    'wallpaper',
];

function isSidebarSurface(value: string): value is AppearanceSurface {
    return (SIDEBAR_SURFACES as readonly string[]).includes(value);
}

function isSurface(value: string): value is AppearanceImageKey {
    return (SURFACES as readonly string[]).includes(value);
}

function hasOwn(record: Record<string, string>, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(record, key);
}

function rootDir(): string {
    return join(app.getPath('userData'), 'appearance-backgrounds');
}

function sourcesDir(): string {
    return join(rootDir(), 'sources');
}

function metaPath(): string {
    return join(rootDir(), 'meta.json');
}

async function ensureDir(dir: string): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
}

export function buildWallpaperUrl(fileName: string, mtimeMs: number): string {
    return `${WALLPAPER_SCHEME}://current/${fileName}?v=${mtimeMs}`;
}

async function readImageAsDataUrl(filePath: string): Promise<string> {
    const ext = extname(filePath).toLowerCase();
    if (!hasOwn(IMAGE_MIME_BY_EXT, ext)) {
        throw new Error(`Unsupported image type: ${ext}`);
    }
    const buf = await fs.readFile(filePath);
    return `data:${IMAGE_MIME_BY_EXT[ext]};base64,${buf.toString('base64')}`;
}

/** Decode an image `data:<mime>;base64,...` URL into bytes + a file extension.
 *  Videos are rejected here so sidebar surfaces stay strictly image-only and
 *  large video payloads never travel as base64 strings over IPC. */
function decodeImageDataUrl(source: string): { buf: Buffer; ext: string } {
    const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(source);
    if (!match) throw new Error('Malformed data URL');
    const mime = match[1].toLowerCase();
    if (!hasOwn(IMAGE_EXT_BY_MIME, mime)) {
        throw new Error(`Unsupported image type: ${mime}`);
    }
    const ext = IMAGE_EXT_BY_MIME[mime];
    const buf = match[2]
        ? Buffer.from(match[3], 'base64')
        : Buffer.from(decodeURIComponent(match[3]), 'utf8');
    return { buf, ext };
}

/** Resolve `source` (an image `data:` URL) into bytes + a file extension. */
function resolveImageBytes(source: string): { buf: Buffer; ext: string } {
    if (!source) throw new Error('Missing image source');
    if (source.startsWith('data:')) return decodeImageDataUrl(source);
    throw new Error('Unsupported image source');
}

/** Delete any stored media file for `stem` (any supported extension) directly under `dir`. */
async function clearKey(dir: string, stem: string): Promise<void> {
    let entries: string[];
    try {
        entries = await fs.readdir(dir);
    } catch {
        return;
    }
    await Promise.all(
        entries
            .filter((name) => {
                if (name === 'sources') return false;
                const ext = extname(name).toLowerCase();
                return hasOwn(WALLPAPER_MIME_BY_EXT, ext) && basename(name, ext) === stem;
            })
            .map((name) => fs.rm(join(dir, name), { force: true }))
    );
}

type FlagsFile = Partial<Record<AppearanceImageKey, { crop?: CropRect }>>;

async function readFlags(): Promise<FlagsFile> {
    try {
        const raw = await fs.readFile(metaPath(), 'utf8');
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as FlagsFile) : {};
    } catch {
        return {};
    }
}

async function writeFlags(flags: FlagsFile): Promise<void> {
    await ensureDir(rootDir());
    await fs.writeFile(metaPath(), JSON.stringify(flags), 'utf8');
}

/** All stored baked overrides: sidebar surfaces as image data URLs, and the
 *  active wallpaper (if present) as a cache-busted `grimoire-wallpaper://` URL. */
export async function getAppearanceImages(): Promise<Partial<Record<AppearanceImageKey, string>>> {
    const dir = rootDir();
    if (!existsSync(dir)) return {};
    const entries = await fs.readdir(dir);
    const out: Partial<Record<AppearanceImageKey, string>> = {};
    for (const name of entries) {
        const ext = extname(name).toLowerCase();
        const stem = basename(name, ext);
        if (stem === 'wallpaper') {
            if (!hasOwn(WALLPAPER_MIME_BY_EXT, ext) || name !== `wallpaper${ext}`) continue;
            try {
                const stat = await fs.stat(join(dir, name));
                if (stat.isFile()) {
                    out.wallpaper = buildWallpaperUrl(name, stat.mtimeMs);
                }
            } catch {
                // unreadable file; leave wallpaper unset
            }
            continue;
        }
        if (!isSidebarSurface(stem)) continue;
        if (!hasOwn(IMAGE_MIME_BY_EXT, ext)) continue;
        try {
            out[stem] = await readImageAsDataUrl(join(dir, name));
        } catch {
            // unreadable file; leave the surface without a custom override
        }
    }
    return out;
}

/** Store `source` (an image `data:` URL) as the baked override for `surface`,
 *  replacing any existing one. Rejects video MIME types on sidebar surfaces. */
export async function setAppearanceImage(
    surface: AppearanceImageKey,
    source: string
): Promise<string> {
    if (!isSurface(surface)) throw new Error(`Unknown appearance surface: ${surface}`);
    const { buf, ext } = resolveImageBytes(source);
    if (surface === 'wallpaper' && buf.length > WALLPAPER_MAX_IMAGE_BYTES) {
        throw new Error('Wallpaper image exceeds size limit');
    }
    const dir = rootDir();
    await ensureDir(dir);
    await clearKey(dir, surface);
    const fileName = `${surface}${ext}`;
    const dest = join(dir, fileName);
    await fs.writeFile(dest, buf);
    if (surface === 'wallpaper') {
        const stat = await fs.stat(dest);
        return buildWallpaperUrl(fileName, stat.mtimeMs);
    }
    return readImageAsDataUrl(dest);
}

/** Validate and copy a user-selected local image/GIF/video file into
 *  `userData/appearance-backgrounds/wallpaper.<ext>` without loading it into
 *  memory. Checks extension and `fs.stat` size limits before copying. */
export async function setAppearanceWallpaperFromFile(
    filePath: string
): Promise<SetAppearanceWallpaperResult> {
    if (typeof filePath !== 'string' || !filePath.trim()) {
        return { ok: false, code: 'INVALID_PATH' };
    }
    const ext = extname(filePath).toLowerCase();
    if (!hasOwn(WALLPAPER_MIME_BY_EXT, ext)) {
        return { ok: false, code: 'UNSUPPORTED_TYPE' };
    }

    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
        stat = await fs.stat(filePath);
    } catch {
        return { ok: false, code: 'NOT_FOUND' };
    }
    if (!stat.isFile()) {
        return { ok: false, code: 'NOT_A_FILE' };
    }

    const isVideo = hasOwn(VIDEO_MIME_BY_EXT, ext);
    const maxBytes = isVideo ? WALLPAPER_MAX_VIDEO_BYTES : WALLPAPER_MAX_IMAGE_BYTES;
    if (stat.size > maxBytes) {
        return {
            ok: false,
            code: isVideo ? 'VIDEO_TOO_LARGE' : 'IMAGE_TOO_LARGE',
            maxBytes,
        };
    }

    const dir = rootDir();
    await ensureDir(dir);
    const fileName = `wallpaper${ext}`;
    const dest = join(dir, fileName);
    const tempPath = join(dir, `wallpaper.${randomUUID()}.tmp`);

    try {
        await fs.copyFile(filePath, tempPath);
        const copiedStat = await fs.stat(tempPath);
        if (copiedStat.size > maxBytes) {
            await fs.rm(tempPath, { force: true });
            return {
                ok: false,
                code: isVideo ? 'VIDEO_TOO_LARGE' : 'IMAGE_TOO_LARGE',
                maxBytes,
            };
        }
        await clearKey(dir, 'wallpaper');
        await fs.rename(tempPath, dest);
        const destStat = await fs.stat(dest);
        return { ok: true, url: buildWallpaperUrl(fileName, destStat.mtimeMs) };
    } catch {
        await fs.rm(tempPath, { force: true }).catch(() => {});
        return { ok: false, code: 'COPY_FAILED' };
    }
}

/** Remove the baked override, the stored original source, and the crop rect for
 *  `surface` (called when the surface switches away from `custom` or wallpaper is cleared). */
export async function removeAppearanceImage(surface: AppearanceImageKey): Promise<void> {
    if (!isSurface(surface)) return;
    await clearKey(rootDir(), surface);
    await clearKey(sourcesDir(), surface);
    const flags = await readFlags();
    if (flags[surface]) {
        delete flags[surface];
        await writeFlags(flags);
    }
}

/** Persist the editable state for `surface`: the ORIGINAL source bytes (under
 *  `sources/`) plus a normalized crop rect (in meta.json), so the crop editor can
 *  reopen on the exact framing. Independent of the baked-override write. */
export async function setAppearanceImageEdit(
    surface: AppearanceSurface,
    source: string,
    crop: CropRect
): Promise<void> {
    if (!isSidebarSurface(surface)) throw new Error(`Unknown appearance surface: ${surface}`);
    const { buf, ext } = resolveImageBytes(source);
    const sub = sourcesDir();
    await ensureDir(sub);
    await clearKey(sub, surface);
    await fs.writeFile(join(sub, `${surface}${ext}`), buf);
    const flags = await readFlags();
    flags[surface] = { crop };
    await writeFlags(flags);
}

/** Read back the editable state for `surface` (original source data URL + crop
 *  rect), or null if either piece is missing. */
export async function getAppearanceImageEdit(
    surface: AppearanceSurface
): Promise<{ source: string; crop: CropRect } | null> {
    if (!isSidebarSurface(surface)) return null;
    const sub = sourcesDir();
    let entries: string[];
    try {
        entries = await fs.readdir(sub);
    } catch {
        return null;
    }
    const match = entries.find((name) => {
        const ext = extname(name).toLowerCase();
        return hasOwn(IMAGE_MIME_BY_EXT, ext) && basename(name, ext) === surface;
    });
    if (!match) return null;
    const crop = (await readFlags())[surface]?.crop;
    if (!crop) return null;
    try {
        const source = await readImageAsDataUrl(join(sub, match));
        return { source, crop };
    } catch {
        return null;
    }
}

export type ParsedByteRange =
    | { kind: 'none' }
    | { kind: 'range'; start: number; end: number }
    | { kind: 'invalid' };

/** Parse a single HTTP `Range: bytes=...` header against a file of `totalSize` bytes. */
export function parseByteRange(rangeHeader: string | null, totalSize: number): ParsedByteRange {
    if (!rangeHeader || !rangeHeader.trim()) return { kind: 'none' };
    if (!Number.isSafeInteger(totalSize) || totalSize <= 0) return { kind: 'invalid' };

    const trimmed = rangeHeader.trim();
    if (!trimmed.toLowerCase().startsWith('bytes=')) return { kind: 'invalid' };
    const spec = trimmed.slice('bytes='.length).trim();
    // Multi-range requests are not needed for local media streaming.
    if (!spec || spec.includes(',')) return { kind: 'invalid' };

    const match = /^(\d*)-(\d*)$/.exec(spec);
    if (!match) return { kind: 'invalid' };

    const [, startStr, endStr] = match;
    if (!startStr && !endStr) return { kind: 'invalid' };

    if (!startStr) {
        const suffixLength = Number(endStr);
        if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return { kind: 'invalid' };
        const start = Math.max(0, totalSize - suffixLength);
        return { kind: 'range', start, end: totalSize - 1 };
    }

    const start = Number(startStr);
    const rawEnd = endStr ? Number(endStr) : totalSize - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(rawEnd)) return { kind: 'invalid' };
    if (start < 0 || start >= totalSize || rawEnd < start) return { kind: 'invalid' };

    return { kind: 'range', start, end: Math.min(rawEnd, totalSize - 1) };
}

/** Serve ONLY the active `wallpaper.<ext>` file under `userData/appearance-backgrounds/`
 *  with MIME type and HTTP Range (206 Partial Content) streaming for video playback. */
export async function handleWallpaperProtocolRequest(request: Request): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }

    let url: URL;
    try {
        url = new URL(request.url);
    } catch {
        return new Response(null, { status: 400 });
    }

    if (url.protocol !== `${WALLPAPER_SCHEME}:` || url.hostname !== 'current') {
        return new Response(null, { status: 404 });
    }

    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length !== 1) return new Response(null, { status: 404 });

    const fileName = segments[0];
    const ext = extname(fileName).toLowerCase();
    if (!hasOwn(WALLPAPER_MIME_BY_EXT, ext) || fileName !== `wallpaper${ext}`) {
        return new Response(null, { status: 404 });
    }

    const filePath = join(rootDir(), fileName);
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
        stat = await fs.stat(filePath);
    } catch {
        return new Response(null, { status: 404 });
    }
    if (!stat.isFile()) return new Response(null, { status: 404 });

    const totalSize = stat.size;
    const mime = WALLPAPER_MIME_BY_EXT[ext];
    const range = parseByteRange(request.headers.get('range'), totalSize);

    if (range.kind === 'invalid') {
        return new Response(null, {
            status: 416,
            headers: {
                'Accept-Ranges': 'bytes',
                'Content-Range': `bytes */${totalSize}`,
            },
        });
    }

    if (range.kind === 'range') {
        const chunkLength = range.end - range.start + 1;
        const headers = {
            'Content-Type': mime,
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${range.start}-${range.end}/${totalSize}`,
            'Content-Length': String(chunkLength),
            'Cache-Control': 'private, max-age=3600',
        };
        if (request.method === 'HEAD') {
            return new Response(null, { status: 206, headers });
        }
        const stream = Readable.toWeb(createReadStream(filePath, { start: range.start, end: range.end })) as unknown as ReadableStream;
        return new Response(stream, { status: 206, headers });
    }

    const headers = {
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(totalSize),
        'Cache-Control': 'private, max-age=3600',
    };
    if (request.method === 'HEAD') {
        return new Response(null, { status: 200, headers });
    }
    if (totalSize === 0) {
        return new Response(new Uint8Array(0), { status: 200, headers });
    }
    const stream = Readable.toWeb(createReadStream(filePath)) as unknown as ReadableStream;
    return new Response(stream, { status: 200, headers });
}

/** Register the `grimoire-wallpaper:` scheme handler. Must be paired with a
 *  `registerSchemesAsPrivileged` entry before app-ready (done in index.ts). */
export function registerWallpaperProtocol(): void {
    protocol.handle(WALLPAPER_SCHEME, handleWallpaperProtocolRequest);
}
