export const DISCOVER_LAST_SEEN_KEY = 'grimoire:discover:last-seen-created-at';

export function readDiscoverLastSeen(): number | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(DISCOVER_LAST_SEEN_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function writeDiscoverLastSeen(createdAt: number): void {
  if (typeof localStorage === 'undefined') return;
  if (!Number.isFinite(createdAt) || createdAt <= 0) return;
  try {
    localStorage.setItem(DISCOVER_LAST_SEEN_KEY, String(createdAt));
  } catch {
    /* quota / private mode */
  }
}

/** Monotonically advance the stored last-seen timestamp (never moves backwards). */
export function advanceDiscoverLastSeen(createdAt: number): void {
  if (!Number.isFinite(createdAt) || createdAt <= 0) return;
  const current = readDiscoverLastSeen();
  if (current === null || createdAt > current) {
    writeDiscoverLastSeen(createdAt);
  }
}

export function newestProfileCreatedAt(profiles: ReadonlyArray<{ created_at: number }>): number {
  return profiles.reduce((latest, profile) => Math.max(latest, profile.created_at), 0);
}

export function countUnseenProfiles(
  profiles: ReadonlyArray<{ created_at: number }>,
  lastSeen: number
): number {
  let count = 0;
  for (const profile of profiles) {
    if (profile.created_at > lastSeen) count++;
  }
  return count;
}

/** Startup-only badge check guard: no background polling once running. */
export function shouldCheckDiscoverBadgeOnStart(params: {
  enabled: boolean;
  discoverActive: boolean;
}): boolean {
  return params.enabled && !params.discoverActive;
}
