import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const harness = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => harness.userData } }));

import { loadSettings } from './settings';

beforeEach(() => {
    harness.userData = mkdtempSync(join(tmpdir(), 'grimoire-settings-wallpaper-'));
});

afterEach(() => {
    rmSync(harness.userData, { recursive: true, force: true });
});

function load(settings: object) {
    writeFileSync(join(harness.userData, 'settings.json'), JSON.stringify(settings));
    return loadSettings();
}

describe('wallpaper settings defaults and clamping', () => {
    it('applies wallpaper defaults when settings.json is absent or omits wallpaper fields', () => {
        const missing = loadSettings();
        expect(missing.wallpaperOpacity).toBe(34);
        expect(missing.wallpaperBlur).toBe(0);
        expect(missing.wallpaperOverlay).toBe(48);

        const partial = load({ accentColor: '#f97316' });
        expect(partial.wallpaperOpacity).toBe(34);
        expect(partial.wallpaperBlur).toBe(0);
        expect(partial.wallpaperOverlay).toBe(48);
    });

    it('clamps and rounds out-of-range numeric wallpaper values', () => {
        const low = load({ wallpaperOpacity: -25, wallpaperBlur: -3, wallpaperOverlay: -10 });
        expect(low.wallpaperOpacity).toBe(0);
        expect(low.wallpaperBlur).toBe(0);
        expect(low.wallpaperOverlay).toBe(0);

        const high = load({ wallpaperOpacity: 150, wallpaperBlur: 40, wallpaperOverlay: 95 });
        expect(high.wallpaperOpacity).toBe(100);
        expect(high.wallpaperBlur).toBe(20);
        expect(high.wallpaperOverlay).toBe(85);

        const rounded = load({ wallpaperOpacity: 42.6, wallpaperBlur: 7.4, wallpaperOverlay: 50.5 });
        expect(rounded.wallpaperOpacity).toBe(43);
        expect(rounded.wallpaperBlur).toBe(7);
        expect(rounded.wallpaperOverlay).toBe(51);
    });

    it('falls back to defaults for non-numeric or non-finite values', () => {
        const invalid = load({
            wallpaperOpacity: '80',
            wallpaperBlur: null,
            wallpaperOverlay: { value: 10 },
        });
        expect(invalid.wallpaperOpacity).toBe(34);
        expect(invalid.wallpaperBlur).toBe(0);
        expect(invalid.wallpaperOverlay).toBe(48);
    });
});
