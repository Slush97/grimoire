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

interface SocialStore {
  status: SocialSessionStatus;
  availableProviders: SocialAuthProvider[];
  activeProvider: SocialAuthProvider | null;
  loading: boolean;
  error: string | null;
  hydrated: boolean;

  hydrate: () => Promise<void>;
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

export const useSocialStore = create<SocialStore>((set, get) => ({
  status: INITIAL_STATUS,
  availableProviders: ['steam'],
  activeProvider: null,
  loading: false,
  error: null,
  hydrated: false,

  hydrate: async () => {
    if (get().hydrated) return;
    try {
      const [status, providers] = await Promise.all([
        getSocialSessionStatus(),
        getSocialAuthProviders().catch((): SocialAuthProvider[] => ['steam']),
      ]);
      set({
        status,
        availableProviders: providers.length > 0 ? providers : ['steam'],
        hydrated: true,
      });
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : String(err),
        hydrated: true,
      });
    }
  },

  login: async (provider: SocialAuthProvider = 'steam') => {
    set({ loading: true, activeProvider: provider, error: null });
    try {
      const status = await socialLogin(provider);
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

  linkProvider: async (provider: SocialAuthProvider) => {
    set({ loading: true, activeProvider: provider, error: null });
    try {
      const status = await socialLinkProvider(provider);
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
  useSocialStore.setState({ status });
});
