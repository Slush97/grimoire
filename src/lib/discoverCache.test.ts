import { describe, expect, it } from 'vitest';
import {
  buildDiscoverListCacheKey,
  getDiscoverCacheGeneration,
  invalidateDiscoverCache,
  readDiscoverListCache,
  writeDiscoverListCache,
} from './discoverCache';

describe('discoverCache', () => {
  it('drops stale writes when invalidated while a request was in flight', () => {
    invalidateDiscoverCache();
    const key = buildDiscoverListCacheKey({
      tab: 'top',
      hero: '',
      tags: ['qol'],
      q: '',
      hideNsfw: true,
      viewerId: 'usr_1',
    });
    const startedGen = getDiscoverCacheGeneration();
    invalidateDiscoverCache();

    const wrote = writeDiscoverListCache(
      key,
      { page: 1, page_size: 20, total: 0, profiles: [] },
      startedGen
    );
    expect(wrote).toBe(false);
    expect(readDiscoverListCache(key)).toBeUndefined();

    const freshGen = getDiscoverCacheGeneration();
    expect(
      writeDiscoverListCache(key, { page: 1, page_size: 20, total: 0, profiles: [] }, freshGen)
    ).toBe(true);
    expect(readDiscoverListCache(key)?.data.page).toBe(1);
  });
});
