// Renderer-facing types for the Grimoire Social client surface. Wire-format
// types (ProfileSummary, LikeResponse, etc.) come from @grimoire/social-types.
// This file holds the IPC-only shapes that stay local.

import type { AuthProvider, UserPublic } from '@grimoire/social-types';

/** Whether the session token survives an app restart on this OS.
 *  - 'os-keychain': stored via safeStorage backed by a real keychain.
 *  - 'session-only': in-memory only (Linux without libsecret, per ADR-011).
 */
export type SocialPersistenceMode = 'os-keychain' | 'session-only';

export interface SocialSessionStatus {
    signedIn: boolean;
    user: UserPublic | null;
    linkedProviders: AuthProvider[];
    persistenceMode: SocialPersistenceMode;
    /** Unix seconds when the session expires, or null when signed out. */
    expiresAt: number | null;
}
