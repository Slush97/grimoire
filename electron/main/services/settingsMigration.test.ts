/**
 * Regression coverage for the experimentalVpkTagging -> experimentalVpkImprinting
 * legacy-key migration in loadSettings (see settings.ts). Mocks electron's
 * app.getPath the same way dmmMigration.nondestructive.test.ts does, pointing
 * getSettingsPath at a real temp file.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { vi } from 'vitest';

const h = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => h.userData } }));

import { loadSettings, saveSettings } from './settings';

function settingsPath(): string {
  return join(h.userData, 'settings.json');
}

beforeEach(() => {
  h.userData = mkdtempSync(join(tmpdir(), 'settings-migration-'));
});

describe('retained mod backups preference', () => {
  it('keeps retained mod backups off by default and persists an opt-in', () => {
    expect(loadSettings().keepModBackups).toBe(false);
    saveSettings({ ...loadSettings(), keepModBackups: true });
    expect(loadSettings().keepModBackups).toBe(true);
    saveSettings({ ...loadSettings(), keepModBackups: false });
    expect(loadSettings().keepModBackups).toBe(false);
  });
});

describe('remaining-file update matching preference', () => {
  it('defaults to enabled for new and existing settings', () => {
    expect(loadSettings().autoMatchRemainingFiles).toBe(true);
    writeFileSync(settingsPath(), JSON.stringify({ autoEnableDownloads: false }));
    expect(loadSettings().autoMatchRemainingFiles).toBe(true);
  });

  it('preserves an explicit opt-out when settings are saved and loaded', () => {
    saveSettings({ ...loadSettings(), autoMatchRemainingFiles: false });
    expect(loadSettings().autoMatchRemainingFiles).toBe(false);
  });
});

describe('loadSettings legacy experimentalVpkTagging migration', () => {
  it('defaults old or invalid update-channel preferences to stable', () => {
    expect(loadSettings().updateChannel).toBe('stable');
    writeFileSync(settingsPath(), JSON.stringify({ updateChannel: 'beta' }));
    expect(loadSettings().updateChannel).toBe('stable');
    writeFileSync(settingsPath(), JSON.stringify({ updateChannel: 'nightly' }));
    expect(loadSettings().updateChannel).toBe('nightly');
  });
  it('migrates a legacy experimentalVpkTagging:true to experimentalVpkImprinting:true', () => {
    writeFileSync(settingsPath(), JSON.stringify({ experimentalVpkTagging: true }));
    expect(loadSettings().experimentalVpkImprinting).toBe(true);
  });

  it('lets an explicit experimentalVpkImprinting:false win over legacy true', () => {
    writeFileSync(
      settingsPath(),
      JSON.stringify({ experimentalVpkTagging: true, experimentalVpkImprinting: false })
    );
    expect(loadSettings().experimentalVpkImprinting).toBe(false);
  });

  it('defaults to false when neither key is present', () => {
    writeFileSync(settingsPath(), JSON.stringify({}));
    expect(loadSettings().experimentalVpkImprinting).toBe(false);
  });

  it('defaults to false when no settings file exists at all', () => {
    expect(loadSettings().experimentalVpkImprinting).toBe(false);
  });

  it('honors an explicit experimentalVpkImprinting:true with no legacy key', () => {
    writeFileSync(settingsPath(), JSON.stringify({ experimentalVpkImprinting: true }));
    expect(loadSettings().experimentalVpkImprinting).toBe(true);
  });
});

describe('loadSettings hidden creator normalization', () => {
  it('defaults hidden creators to an empty list for existing settings', () => {
    writeFileSync(settingsPath(), JSON.stringify({}));
    expect(loadSettings().hiddenCreators).toEqual([]);
  });

  it('keeps valid ids, trims names, and deduplicates by stable id', () => {
    writeFileSync(
      settingsPath(),
      JSON.stringify({
        hiddenCreators: [
          { id: 42, name: ' First name ' },
          { id: 7, name: 'Another creator' },
          { id: 42, name: 'Renamed creator' },
        ],
      })
    );

    expect(loadSettings().hiddenCreators).toEqual([
      { id: 42, name: 'Renamed creator' },
      { id: 7, name: 'Another creator' },
    ]);
  });

  it('drops malformed entries from hand-edited settings', () => {
    writeFileSync(
      settingsPath(),
      JSON.stringify({
        hiddenCreators: [
          null,
          { id: 0, name: 'Zero' },
          { id: -1, name: 'Negative' },
          { id: 1.5, name: 'Fractional' },
          { id: 9, name: '   ' },
          { id: '12', name: 'String id' },
          { id: 12, name: 'Valid' },
        ],
      })
    );

    expect(loadSettings().hiddenCreators).toEqual([{ id: 12, name: 'Valid' }]);
  });
});

describe('loadSettings hidden mod normalization', () => {
  it('defaults hidden mods to an empty list for existing settings', () => {
    writeFileSync(settingsPath(), JSON.stringify({}));
    expect(loadSettings().hiddenMods).toEqual([]);
  });

  it('keeps valid entries and drops malformed ones', () => {
    writeFileSync(
      settingsPath(),
      JSON.stringify({
        hiddenMods: [
          { id: 723290, name: ' Kitty Paw Cursor ', section: 'Mod' },
          { id: 0, name: 'Zero', section: 'Mod' },
          { id: '5', name: 'String id', section: 'Mod' },
          { id: 723290, name: 'Kitty Paw Cursor v2', section: 'Mod' },
          { id: 12, name: 'No section' },
          { id: 13, name: 'Unknown section', section: 'Tool' },
          { id: 11, name: 'Other mod', section: 'Mod' },
        ],
      })
    );

    expect(loadSettings().hiddenMods).toEqual([
      { id: 723290, name: 'Kitty Paw Cursor v2', section: 'Mod' },
      { id: 11, name: 'Other mod', section: 'Mod' },
    ]);
  });

  it('keeps the same id hidden in different sections apart', () => {
    writeFileSync(
      settingsPath(),
      JSON.stringify({
        hiddenMods: [
          { id: 95100, name: 'A sound', section: 'Sound' },
          { id: 95100, name: 'A wip', section: 'Wip' },
        ],
      })
    );

    expect(loadSettings().hiddenMods).toEqual([
      { id: 95100, name: 'A sound', section: 'Sound' },
      { id: 95100, name: 'A wip', section: 'Wip' },
    ]);
  });
});

describe('loadSettings theme', () => {
  const load = (saved: object) => {
    writeFileSync(settingsPath(), JSON.stringify(saved));
    return loadSettings();
  };

  it('defaults to dark for existing settings', () => {
    expect(load({}).theme).toBe('dark');
    expect(load({ oledMode: false }).theme).toBe('dark');
  });

  it('carries the old OLED toggle over as the OLED theme and drops the key', () => {
    const settings = load({ oledMode: true });

    expect(settings.theme).toBe('oled');
    expect(settings).not.toHaveProperty('oledMode');
  });

  it('keeps a saved theme, also over a leftover OLED toggle', () => {
    expect(load({ theme: 'light' }).theme).toBe('light');
    expect(load({ theme: 'light', oledMode: true }).theme).toBe('light');
  });

  it('falls back to dark for a theme it does not know', () => {
    expect(load({ theme: 'sepia' }).theme).toBe('dark');
  });
});

describe('loadSettings legacy NSFW keys -> nsfwContentMode', () => {
  const load = (legacy: object) => {
    writeFileSync(settingsPath(), JSON.stringify(legacy));
    return loadSettings();
  };

  it('defaults to blur when no NSFW key is present', () => {
    expect(load({}).nsfwContentMode).toBe('blur');
  });

  it('keeps a Browse hide choice', () => {
    expect(load({ browseNsfwContentMode: 'hide', installedHideNsfwPreviews: false }).nsfwContentMode).toBe('hide');
  });

  it('shows only when both the Browse mode and the blur toggle were off', () => {
    expect(load({ browseNsfwContentMode: 'show', installedHideNsfwPreviews: false }).nsfwContentMode).toBe('show');
    expect(load({ browseNsfwContentMode: 'show', installedHideNsfwPreviews: true }).nsfwContentMode).toBe('blur');
    expect(load({ browseNsfwContentMode: 'blur', installedHideNsfwPreviews: false }).nsfwContentMode).toBe('blur');
  });

  it('migrates a pre-split hideNsfwPreviews:false to show', () => {
    expect(load({ hideNsfwPreviews: false }).nsfwContentMode).toBe('show');
  });

  it('lets an explicit nsfwContentMode win over legacy keys', () => {
    expect(load({ nsfwContentMode: 'show', browseNsfwContentMode: 'hide' }).nsfwContentMode).toBe('show');
  });

  it('strips the legacy keys', () => {
    const settings = load({ hideNsfwPreviews: true, browseNsfwContentMode: 'blur', installedHideNsfwPreviews: true });
    expect(settings).not.toHaveProperty('hideNsfwPreviews');
    expect(settings).not.toHaveProperty('browseNsfwContentMode');
    expect(settings).not.toHaveProperty('installedHideNsfwPreviews');
  });
});

describe('loadSettings gameBananaFileServer normalization', () => {
  const load = (saved: object) => {
    writeFileSync(settingsPath(), JSON.stringify(saved));
    return loadSettings();
  };

  it('defaults to null when unset or missing on disk', () => {
    expect(loadSettings().gameBananaFileServer).toBeNull();
    expect(load({}).gameBananaFileServer).toBeNull();
  });

  it('keeps valid filecache server names', () => {
    expect(load({ gameBananaFileServer: 'filecache47' }).gameBananaFileServer).toBe('filecache47');
    expect(load({ gameBananaFileServer: 'filecache0' }).gameBananaFileServer).toBe('filecache0');
  });

  it.each([
    ['empty string', ''],
    ['missing digits', 'filecache'],
    ['full hostname', 'filecache47.gamebanana.com'],
    ['path injection', 'filecache47/evil'],
    ['uppercase', 'FILECACHE47'],
    ['whitespace', ' filecache47 '],
    ['non-string', 47],
    ['explicit null', null],
  ])('normalizes %s to null', (_label, value) => {
    expect(load({ gameBananaFileServer: value }).gameBananaFileServer).toBeNull();
  });
});
