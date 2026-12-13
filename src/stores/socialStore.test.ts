import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  getSessionStatus: vi.fn(),
  getAuthProviders: vi.fn(),
  sessionListener: null as ((status: unknown) => void) | null,
}));

vi.mock('../lib/api', () => ({
  getSocialSessionStatus: () => h.getSessionStatus(),
  getSocialAuthProviders: () => h.getAuthProviders(),
  socialOnSessionChanged: (cb: (status: unknown) => void) => {
    h.sessionListener = cb;
    return () => {};
  },
  socialLogin: vi.fn(),
  socialLinkProvider: vi.fn(),
  socialUnlinkProvider: vi.fn(),
  socialCancelLogin: vi.fn(),
  socialLogout: vi.fn(),
  socialDeleteAccount: vi.fn(),
}));

import { useSocialStore } from './socialStore';

const SIGNED_OUT = {
  signedIn: false,
  user: null,
  linkedProviders: [],
  persistenceMode: 'session-only' as const,
  expiresAt: null,
};

const SIGNED_IN = {
  signedIn: true,
  user: { id: 'usr_1', display_name: 'Tester', avatar_url: null },
  linkedProviders: ['steam' as const],
  persistenceMode: 'persisted' as const,
  expiresAt: 9999999999,
};

describe('useSocialStore hydration and provider discovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSocialStore.setState({
      status: SIGNED_OUT,
      availableProviders: ['steam'],
      providersLoaded: false,
      activeProvider: null,
      loading: false,
      error: null,
      hydrated: false,
    });
  });

  it('hydrate does not call the Worker for auth providers at startup', async () => {
    h.getSessionStatus.mockResolvedValue(SIGNED_OUT);
    await useSocialStore.getState().hydrate();
    expect(h.getSessionStatus).toHaveBeenCalledTimes(1);
    expect(h.getAuthProviders).not.toHaveBeenCalled();
  });

  it('does not overwrite a fresher session-changed event when hydrate resolves late', async () => {
    let resolveHydrate!: (value: typeof SIGNED_OUT) => void;
    h.getSessionStatus.mockReturnValue(
      new Promise<typeof SIGNED_OUT>((resolve) => {
        resolveHydrate = resolve;
      })
    );

    const pending = useSocialStore.getState().hydrate();
    h.sessionListener?.(SIGNED_IN);
    expect(useSocialStore.getState().status.signedIn).toBe(true);

    resolveHydrate(SIGNED_OUT);
    await pending;
    expect(useSocialStore.getState().status.signedIn).toBe(true);
    expect(useSocialStore.getState().status.user?.id).toBe('usr_1');
  });

  it('loads auth providers independently when requested by a social surface', async () => {
    h.getAuthProviders.mockResolvedValue(['steam', 'discord']);
    await useSocialStore.getState().loadProviders();
    expect(useSocialStore.getState().availableProviders).toEqual(['steam', 'discord']);
    expect(useSocialStore.getState().providersLoaded).toBe(true);
  });
});
