import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs, type Stats } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const host = vi.hoisted(() => ({ root: '', protocolHandle: vi.fn() }));
vi.mock('electron', () => ({
    app: { getPath: () => host.root },
    protocol: { handle: host.protocolHandle },
}));

import {
    WALLPAPER_MAX_IMAGE_BYTES,
    WALLPAPER_MAX_VIDEO_BYTES,
    WALLPAPER_SCHEME,
    getAppearanceImages,
    handleWallpaperProtocolRequest,
    parseByteRange,
    removeAppearanceImage,
    setAppearanceImage,
    setAppearanceWallpaperFromFile,
} from './appearanceImages';

let sourceDir = '';

beforeEach(async () => {
    host.root = await fs.mkdtemp(join(tmpdir(), 'appearance-images-userdata-'));
    sourceDir = await fs.mkdtemp(join(tmpdir(), 'appearance-images-src-'));
});

afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(host.root, { recursive: true, force: true });
    await fs.rm(sourceDir, { recursive: true, force: true });
});

describe('appearanceImages wallpaper validation and storage', () => {
    it('validates allowed extensions and missing/directory paths', async () => {
        expect(await setAppearanceWallpaperFromFile('')).toEqual({ ok: false, code: 'INVALID_PATH' });

        const badExt = join(sourceDir, 'wallpaper.svg');
        await fs.writeFile(badExt, '<svg/>');
        expect(await setAppearanceWallpaperFromFile(badExt)).toEqual({ ok: false, code: 'UNSUPPORTED_TYPE' });

        const missing = join(sourceDir, 'missing.png');
        expect(await setAppearanceWallpaperFromFile(missing)).toEqual({ ok: false, code: 'NOT_FOUND' });

        const dirWithExt = join(sourceDir, 'folder.png');
        await fs.mkdir(dirWithExt);
        expect(await setAppearanceWallpaperFromFile(dirWithExt)).toEqual({ ok: false, code: 'NOT_A_FILE' });
    });

    it('enforces image and video size limits via fs.stat without reading or copying oversized files', async () => {
        const bigImage = join(sourceDir, 'huge.png');
        const bigVideo = join(sourceDir, 'huge.mp4');
        await fs.writeFile(bigImage, 'tiny');
        await fs.writeFile(bigVideo, 'tiny');

        const readFileSpy = vi.spyOn(fs, 'readFile');
        const copyFileSpy = vi.spyOn(fs, 'copyFile');
        const statSpy = vi.spyOn(fs, 'stat');

        statSpy.mockResolvedValueOnce({
            isFile: () => true,
            size: WALLPAPER_MAX_IMAGE_BYTES + 1,
        } as unknown as Stats);
        expect(await setAppearanceWallpaperFromFile(bigImage)).toEqual({
            ok: false,
            code: 'IMAGE_TOO_LARGE',
            maxBytes: WALLPAPER_MAX_IMAGE_BYTES,
        });

        statSpy.mockResolvedValueOnce({
            isFile: () => true,
            size: WALLPAPER_MAX_VIDEO_BYTES + 1,
        } as unknown as Stats);
        expect(await setAppearanceWallpaperFromFile(bigVideo)).toEqual({
            ok: false,
            code: 'VIDEO_TOO_LARGE',
            maxBytes: WALLPAPER_MAX_VIDEO_BYTES,
        });

        expect(readFileSpy).not.toHaveBeenCalled();
        expect(copyFileSpy).not.toHaveBeenCalled();
    });

    it('copies, replaces across extensions, returns a grimoire-wallpaper URL, and clears cleanly', async () => {
        const pngPath = join(sourceDir, 'bg.PNG');
        await fs.writeFile(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));

        const first = await setAppearanceWallpaperFromFile(pngPath);
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        expect(first.url).toMatch(new RegExp(`^${WALLPAPER_SCHEME}://current/wallpaper\\.png\\?v=\\d+(\\.\\d+)?$`));

        const bgDir = join(host.root, 'appearance-backgrounds');
        expect(await fs.readdir(bgDir)).toEqual(['wallpaper.png']);

        const mp4Path = join(sourceDir, 'loop.mp4');
        await fs.writeFile(mp4Path, Buffer.from('0123456789'));
        const second = await setAppearanceWallpaperFromFile(mp4Path);
        expect(second.ok).toBe(true);
        if (!second.ok) return;
        expect(second.url).toMatch(new RegExp(`^${WALLPAPER_SCHEME}://current/wallpaper\\.mp4\\?v=\\d+(\\.\\d+)?$`));
        expect(await fs.readdir(bgDir)).toEqual(['wallpaper.mp4']);

        const images = await getAppearanceImages();
        expect(images.wallpaper).toBe(second.url);

        await removeAppearanceImage('wallpaper');
        expect(await fs.readdir(bgDir)).toEqual([]);
        expect((await getAppearanceImages()).wallpaper).toBeUndefined();
    });

    it('keeps sidebar surfaces image-only and rejects video MIME types', async () => {
        const pngDataUrl = `data:image/png;base64,${Buffer.from('png').toString('base64')}`;
        const saved = await setAppearanceImage('launchModded', pngDataUrl);
        expect(saved).toBe(pngDataUrl);

        await expect(
            setAppearanceImage('launchModded', `data:video/mp4;base64,${Buffer.from('mp4').toString('base64')}`)
        ).rejects.toThrow('Unsupported image type');
        await expect(
            setAppearanceImage('activeTab', `data:video/webm;base64,${Buffer.from('webm').toString('base64')}`)
        ).rejects.toThrow('Unsupported image type');

        // Even a stray video file on disk under a sidebar stem is ignored.
        await fs.writeFile(join(host.root, 'appearance-backgrounds', 'activeTab.mp4'), Buffer.from('vid'));
        const images = await getAppearanceImages();
        expect(images.launchModded).toBe(pngDataUrl);
        expect(images.activeTab).toBeUndefined();
    });
});

describe('parseByteRange', () => {
    it('handles absent, full, open-ended, clamped, and suffix ranges', () => {
        expect(parseByteRange(null, 100)).toEqual({ kind: 'none' });
        expect(parseByteRange('', 100)).toEqual({ kind: 'none' });
        expect(parseByteRange('bytes=0-9', 100)).toEqual({ kind: 'range', start: 0, end: 9 });
        expect(parseByteRange('bytes=10-', 100)).toEqual({ kind: 'range', start: 10, end: 99 });
        expect(parseByteRange('bytes=90-500', 100)).toEqual({ kind: 'range', start: 90, end: 99 });
        expect(parseByteRange('bytes=-10', 100)).toEqual({ kind: 'range', start: 90, end: 99 });
        expect(parseByteRange('bytes=-500', 100)).toEqual({ kind: 'range', start: 0, end: 99 });
    });

    it('rejects malformed, out-of-bounds, multi-range, and empty-file ranges', () => {
        expect(parseByteRange('items=0-5', 100)).toEqual({ kind: 'invalid' });
        expect(parseByteRange('bytes=0-1, 2-3', 100)).toEqual({ kind: 'invalid' });
        expect(parseByteRange('bytes=20-10', 100)).toEqual({ kind: 'invalid' });
        expect(parseByteRange('bytes=100-105', 100)).toEqual({ kind: 'invalid' });
        expect(parseByteRange('bytes=-', 100)).toEqual({ kind: 'invalid' });
        expect(parseByteRange('bytes=-0', 100)).toEqual({ kind: 'invalid' });
        expect(parseByteRange('bytes=0-0', 0)).toEqual({ kind: 'invalid' });
    });
});

describe('handleWallpaperProtocolRequest', () => {
    it('streams full and 206 Range responses for the active wallpaper and blocks other paths', async () => {
        const mp4Path = join(sourceDir, 'clip.mp4');
        await fs.writeFile(mp4Path, Buffer.from('0123456789'));
        const result = await setAppearanceWallpaperFromFile(mp4Path);
        expect(result.ok).toBe(true);
        if (!result.ok) return;

        // Also store a sidebar image and confirm the wallpaper protocol cannot read it.
        await setAppearanceImage('launchModded', `data:image/png;base64,${Buffer.from('secret').toString('base64')}`);

        const full = await handleWallpaperProtocolRequest(new Request(result.url));
        expect(full.status).toBe(200);
        expect(full.headers.get('Content-Type')).toBe('video/mp4');
        expect(full.headers.get('Accept-Ranges')).toBe('bytes');
        expect(full.headers.get('Content-Length')).toBe('10');
        expect(await full.text()).toBe('0123456789');

        const partial = await handleWallpaperProtocolRequest(
            new Request(result.url, { headers: { Range: 'bytes=2-5' } })
        );
        expect(partial.status).toBe(206);
        expect(partial.headers.get('Content-Type')).toBe('video/mp4');
        expect(partial.headers.get('Accept-Ranges')).toBe('bytes');
        expect(partial.headers.get('Content-Range')).toBe('bytes 2-5/10');
        expect(partial.headers.get('Content-Length')).toBe('4');
        expect(await partial.text()).toBe('2345');

        const head = await handleWallpaperProtocolRequest(new Request(result.url, { method: 'HEAD' }));
        expect(head.status).toBe(200);
        expect(head.headers.get('Content-Length')).toBe('10');
        expect(await head.text()).toBe('');

        const invalidRange = await handleWallpaperProtocolRequest(
            new Request(result.url, { headers: { Range: 'bytes=50-60' } })
        );
        expect(invalidRange.status).toBe(416);
        expect(invalidRange.headers.get('Content-Range')).toBe('bytes */10');

        const post = await handleWallpaperProtocolRequest(new Request(result.url, { method: 'POST' }));
        expect(post.status).toBe(405);

        expect((await handleWallpaperProtocolRequest(new Request(`${WALLPAPER_SCHEME}://current/launchModded.png`))).status).toBe(404);
        expect((await handleWallpaperProtocolRequest(new Request(`${WALLPAPER_SCHEME}://current/meta.json`))).status).toBe(404);
        expect((await handleWallpaperProtocolRequest(new Request(`${WALLPAPER_SCHEME}://current/../settings.json`))).status).toBe(404);
        expect((await handleWallpaperProtocolRequest(new Request(`${WALLPAPER_SCHEME}://other/wallpaper.mp4`))).status).toBe(404);
        expect((await handleWallpaperProtocolRequest(new Request(`${WALLPAPER_SCHEME}://current/wallpaper.png`))).status).toBe(404);
    });
});
