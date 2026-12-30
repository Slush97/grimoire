import { join } from 'path';
import { z } from 'zod';
import { getUserDataPath } from '../utils/paths';
import { createComplockCatalog, type CompLockCatalogClient } from '../services/complockCatalog';
import { getActiveDeadlockPath } from '../services/settings';
import { getHardwareProfile } from '../services/performanceHardware';

export const component = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/i);
export const components = z.array(component).min(1).max(128).optional();
let client: CompLockCatalogClient | undefined;

// The renderer can request a refresh but cannot supply a feed, key, cache
// directory, catalog content, or download location.
export function catalogClient() {
    return client ??= createComplockCatalog({ cacheDir: join(getUserDataPath(), 'complock') });
}

export async function complockRoot(profile = true) {
    const root = getActiveDeadlockPath();
    if (!root) throw new Error('PERFORMANCE_PATH_MISSING');
    if (profile) await getHardwareProfile(root);
    if (getActiveDeadlockPath() !== root) throw new Error('COMPLOCK_STALE');
    return root;
}
