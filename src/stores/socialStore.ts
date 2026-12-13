import { create } from 'zustand';
import {
  getSocialAuthProviders,
  getSocialSessionStatus,
  socialCancelLogin,
  socialDeleteAccount,
  socialLinkProvider,
  socialLogin,
  socialLogout,
  socialOnSessionChanged,
  socialUnlinkProvider,
  type SocialAuthProvider,
  type SocialSessionStatus,
} from '../lib/api';
import { invalidateDiscoverCache } from '../lib/discoverCache';

interface SocialStore {
  status: SocialSessionStatus;
  availableProviders: SocialAuthProvider[];
  providersLoaded: boolean;
  activeProvider: SocialAuthProvider | null;
  loading: boolean;
  error: string | null;
  hydrated: boolean;

  hydrate: () => Promise<void>;
  loadProviders: () => Promise<void>;
  login: (provider?: SocialAuthProvider) => Promise<void>;
  linkProvider: (provider: SocialAuthProvider) => Promise<void>;
  unlinkProvider: (provider: SocialAuthProvider) => Promise<void>;
  cancelLogin: () => Promise<void>;
  logout: () => Promise<void>;
  deleteAccount: () => Promise<void>;
  clearError: () => void;
}

const INITIAL_STATUS: SocialSessionStatus = {
  signedIn: false,
  user: null,
  linkedProviders: [],
  persistenceMode: 'session-only',
  expiresAt: null,
};

// Monotonic revision guards against an earlier hydrate() resolving after a
// fresher session-changed IPC event or login/logout mutation.
let sessionRevision = 0;
let providersInFlight: Promise<void> | null = null;

export const useSocialStore = create<SocialStore>((set, get) => ({
  status: INITIAL_STATUS,
  availableProviders: ['steam'],
  providersLoaded: false,
  activeProvider: null,
  loading: false,
  error: null,
  hydrated: false,

  // Local IPC only (never contacts the Worker at startup).
  hydrate: async () => {
    if (get().hydrated) return;
    const rev = sessionRevision;
    try {
      const status = await getSocialSessionStatus();
      set((state) => ({
        status: rev === sessionRevision ? status : state.status,
        hydrated: true,
      }));
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : String(err),
        hydrated: true,
      });
    }
  },

  // Opt-in network check: called only by Social surfaces (Discover, Social Settings).
  loadProviders: async () => {
    if (get().providersLoaded) return;
    if (providersInFlight) return providersInFlight;
    providersInFlight = (async () => {
      try {
        const providers = await getSocialAuthProviders();
        set({
          availableProviders: providers.length > 0 ? providers : ['steam'],
          providersLoaded: true,
        });
      } catch {
        set({ availableProviders: ['steam'], providersLoaded: true });
      } finally {
        providersInFlight = null;
      }
    })();
    return providersInFlight;
  },

  login: async (provider: SocialAuthProvider = 'steam') => {
    set({ loading: true, activeProvider: provider, error: null });
    try {
      const status = await socialLogin(provider);
      sessionRevision++;
      invalidateDiscoverCache();
      set({ status, loading: false, activeProvider: null, hydrated: true });
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : String(err),
        loading: false,
        activeProvider: null,
      });
      throw err;
    }
  },

  linkProvider: async (provider: SocialAuthProvider) => {
    set({ loading: true, activeProvider: provider, error: null });
    try {
      const status = await socialLinkProvider(provider);
      sessionRevision++;
      set({ status, loading: false, activeProvider: null });
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : String(err),
        loading: false,
        activeProvider: null,
      });
      throw err;
    }
  },

  unlinkProvider: async (provider: SocialAuthProvider) => {
    set({ loading: true, activeProvider: provider, error: null });
    try {
      const status = await socialUnlinkProvider(provider);
      sessionRevision++;
      set({ status, loading: false, activeProvider: null });
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : String(err),
        loading: false,
        activeProvider: null,
      });
      throw err;
    }
  },

  cancelLogin: async () => {
    try {
      await socialCancelLogin();
    } catch {
      /* no-op */
    }
  },

  logout: async () => {
    set({ loading: true, activeProvider: null, error: null });
    try {
      const status = await socialLogout();
      sessionRevision++;
      invalidateDiscoverCache();
      set({ status, loading: false });
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : String(err),
        loading: false,
      });
    }
  },

  deleteAccount: async () => {
    set({ loading: true, activeProvider: null, error: null });
    try {
      const status = await socialDeleteAccount();
      sessionRevision++;
      invalidateDiscoverCache();
      set({ status, loading: false });
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : String(err),
        loading: false,
      });
      throw err;
    }
  },

  clearError: () => set({ error: null }),
}));

// Subscribe once at module load to keep the store in sync when the main
// process broadcasts session changes (server-side invalidation, OS-protocol
// callbacks, account deletion).
socialOnSessionChanged((status) => {
  const prevUserId = useSocialStore.getState().status.user?.id ?? null;
  const nextUserId = status.user?.id ?? null;
  sessionRevision++;
  if (prevUserId !== nextUserId) {
    invalidateDiscoverCache();
  }
  useSocialStore.setState({ status });
});
