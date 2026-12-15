import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Profile } from '../types/electron';
import type { AppSettings, LockerOverview } from '../types/mod';

vi.mock('../i18n', () => ({ default: { t: (key: string) => key }, applyLanguagePreference: vi.fn() }));

import {
  applyHeroCard,
  applyHeroColor,
  applyHeroSound,
  applyProfile,
  applyTrippySkin,
  clearLockerOverrides,
  createProfile,
} from '../lib/api';
import { useAppStore } from './appStore';
import { useLockerOverviewStore } from './lockerOverviewStore';
import { useProfilesStore } from './profilesStore';

const overviewA: LockerOverview = {
  cards: [{ heroName: 'Haze', sourceFileName: 'card.vpk' }],
  sounds: [],
  colors: [],
  trippySkins: [],
};

const overviewB: LockerOverview = {
  cards: [],
  sounds: [{ heroName: 'Abrams', slot: 1, sourceFileName: 'snd.vpk', tuned: false }],
  colors: [{ heroName: 'Haze', heroCodename: 'haze', hue: 180, saturation: 1, brightness: 1, addedAt: '' }],
  trippySkins: [],
};

describe('profile apply and Locker override invalidation', () => {
  let getLockerOverviewMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    getLockerOverviewMock = vi.fn().mockResolvedValueOnce(overviewA).mockResolvedValueOnce(overviewB);
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    });
    vi.stubGlobal('window', {
      electronAPI: {
        getLockerOverview: getLockerOverviewMock,
        applyProfile: vi.fn(async (profileId: string) => ({
          profile: {
            id: profileId,
            name: 'Profile B',
            mods: [],
            createdAt: '',
            updatedAt: '',
          } satisfies Profile,
          failures: [],
        })),
        createProfile: vi.fn(async (name: string) => ({
          id: 'profile-new',
          name,
          mods: [],
          createdAt: '',
          updatedAt: '',
        } satisfies Profile)),
        applyHeroCard: vi.fn(async () => ({ applied: true })),
        applyHeroSound: vi.fn(async () => ({ applied: true })),
        applyHeroColor: vi.fn(async () => ({ applied: true })),
        applyTrippySkin: vi.fn(async () => ({ applied: true })),
        clearLockerOverrides: vi.fn(async () => {}),
      },
    });
    useAppStore.setState({
      settings: {
        deadlockPath: '/deadlock',
        devMode: false,
        activeProfileId: 'profile-a',
      } as unknown as AppSettings,
    });
    useLockerOverviewStore.setState({ overview: null, loaded: false });
    useProfilesStore.setState({ profiles: [], loaded: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('updates shared activeProfileId and invalidates lockerOverviewStore when a profile is applied', async () => {
    await useLockerOverviewStore.getState().load();
    expect(useLockerOverviewStore.getState().overview).toEqual(overviewA);
    expect(useLockerOverviewStore.getState().loaded).toBe(true);

    await applyProfile('profile-b');

    expect(useAppStore.getState().settings?.activeProfileId).toBe('profile-b');
    expect(useLockerOverviewStore.getState().loaded).toBe(false);

    // Next load fetches fresh overview rather than returning stale profile-a overrides.
    await useLockerOverviewStore.getState().load();
    expect(getLockerOverviewMock).toHaveBeenCalledTimes(2);
    expect(useLockerOverviewStore.getState().overview).toEqual(overviewB);
  });

  it('updates shared activeProfileId and invalidates profilesStore when a profile is created', async () => {
    await createProfile('Ranked Setup');
    expect(useAppStore.getState().settings?.activeProfileId).toBe('profile-new');
    expect(useProfilesStore.getState().loaded).toBe(false);
  });

  it('invalidates lockerOverviewStore on hero override mutations even when leaving via sidebar', async () => {
    const mutations = [
      () => applyHeroCard('Haze', 'card.vpk'),
      () => applyHeroSound('Haze', 1, 'snd.vpk'),
      () => applyHeroColor('Haze', 120, 1, 1),
      () => applyTrippySkin('Haze', { style: 'liquid' }),
      () => clearLockerOverrides('all'),
    ];

    for (const mutate of mutations) {
      useLockerOverviewStore.getState().setOverview(overviewA);
      expect(useLockerOverviewStore.getState().loaded).toBe(true);
      await mutate();
      expect(useLockerOverviewStore.getState().loaded).toBe(false);
    }
  });

  it('ignores a delayed force-load response that resolves after applyProfile clears overrides', async () => {
    let resolveDelayed!: (value: LockerOverview) => void;
    const emptyOverview: LockerOverview = { cards: [], sounds: [], colors: [], trippySkins: [] };
    getLockerOverviewMock
      .mockReset()
      .mockImplementationOnce(() => new Promise<LockerOverview>((resolve) => { resolveDelayed = resolve; }))
      .mockResolvedValueOnce(emptyOverview);

    // Simulate LockerOverridesModal starting a forced read while profile A has overrides.
    const modalRead = useLockerOverviewStore.getState().load({ force: true, throwOnError: true });

    // User closes modal, applies profile B (clearing overrides), and navigates so store reloads empty.
    await applyProfile('profile-b');
    expect(useLockerOverviewStore.getState().loaded).toBe(false);
    await useLockerOverviewStore.getState().load();
    expect(useLockerOverviewStore.getState().overview).toEqual(emptyOverview);

    // Delayed old response from modal finally arrives -> must NOT overwrite the empty profile B overview.
    resolveDelayed(overviewA);
    await modalRead;
    expect(useLockerOverviewStore.getState().overview).toEqual(emptyOverview);
    expect(useLockerOverviewStore.getState().loaded).toBe(true);
  });
});
