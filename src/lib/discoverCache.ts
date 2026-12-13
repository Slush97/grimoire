import type { SocialListProfilesResponse, SocialProfileTag } from './api';

export const DISCOVER_LIST_CACHE_TTL_MS = 45_000;
const MAX_CACHE_ENTRIES = 24;

export interface CachedDiscoverListEntry {
  data: SocialListProfilesResponse;
  fetchedAt: number;
}

const discoverListCache = new Map<string, CachedDiscoverListEntry>();
let cacheGeneration = 0;

export function buildDiscoverListCacheKey(params: {
  tab: 'top' | 'trending' | 'new';
  hero: string;
  tags: readonly SocialProfileTag[];
  q: string;
  hideNsfw: boolean;
  viewerId: string;
}): string {
  return JSON.stringify([
    params.tab,
    params.hero,
    [...params.tags].sort(),
    params.q,
    params.hideNsfw,
    params.viewerId,
  ]);
}

export function getDiscoverCacheGeneration(): number {
  return cacheGeneration;
}

export function readDiscoverListCache(key: string): CachedDiscoverListEntry | undefined {
  return discoverListCache.get(key);
}

/** Write only if no invalidation occurred since the request started. */
export function writeDiscoverListCache(
  key: string,
  data: SocialListProfilesResponse,
  expectedGeneration: number
): boolean {
  if (expectedGeneration !== cacheGeneration) return false;
  if (discoverListCache.has(key)) discoverListCache.delete(key);
  discoverListCache.set(key, { data, fetchedAt: Date.now() });
  while (discoverListCache.size > MAX_CACHE_ENTRIES) {
    const oldest = discoverListCache.keys().next().value;
    if (oldest === undefined) break;
    discoverListCache.delete(oldest);
  }
  return true;
}

export function invalidateDiscoverCache(): void {
  cacheGeneration++;
  discoverListCache.clear();
}
