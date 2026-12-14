import { describe, it, expect } from 'vitest';
import {
  countUnseenProfiles,
  newestProfileCreatedAt,
  shouldCheckDiscoverBadgeOnStart,
} from './discoverNotifications';

describe('discoverNotifications', () => {
  it('checks on start only when social is enabled and Discover is not already active', () => {
    expect(shouldCheckDiscoverBadgeOnStart({ enabled: true, discoverActive: false })).toBe(true);
    expect(shouldCheckDiscoverBadgeOnStart({ enabled: false, discoverActive: false })).toBe(false);
    expect(shouldCheckDiscoverBadgeOnStart({ enabled: true, discoverActive: true })).toBe(false);
  });

  it('computes newest created_at and unseen count accurately', () => {
    const profiles = [{ created_at: 100 }, { created_at: 250 }, { created_at: 175 }];
    expect(newestProfileCreatedAt(profiles)).toBe(250);
    expect(newestProfileCreatedAt([])).toBe(0);
    expect(countUnseenProfiles(profiles, 150)).toBe(2);
    expect(countUnseenProfiles(profiles, 250)).toBe(0);
  });
});
