import { create } from 'zustand';
import type { CompLockCatalog, CompLockModuleMeta, CompLockSetup, CompLockUpdate, ModCompatibilityFinding } from '../types/complock';
import { checkComplockUpdates, getComplockCatalog, getComplockSetup } from '../lib/api';
import { getInstallationScope } from '../lib/appSettings';
import { useAppStore } from './appStore';

// A cached result can predate a pin or a change of variant. A builder file
// can also share a component ID with a published file.
export function componentUpdate(meta: CompLockModuleMeta | undefined, updates: CompLockUpdate[]) {
  if (!meta || meta.pinnedRevision || meta.customVariant || meta.externallyManaged) return;
  return updates.find(u => u.componentId === meta.componentId && u.variantId === meta.variantId &&
    u.revision >= meta.catalogRevision && u.state !== 'custom');
}

interface CompLockState {
  scope: string | null;
  setup: CompLockSetup | null;
  catalog: CompLockCatalog | null;
  updates: CompLockUpdate[];
  overlaps: ModCompatibilityFinding[];
  loading: boolean;
  checking: boolean;
  error: boolean;
  setupFailed: boolean;
  refreshSetup: () => Promise<void>;
  loadCatalog: (force?: boolean) => Promise<void>;
  checkUpdates: (force?: boolean) => Promise<CompLockUpdate[]>;
  changed: (setup: CompLockSetup) => void;
}

const initial = {
  setup: null, catalog: null, updates: [], overlaps: [], loading: false, checking: false,
  error: false, setupFailed: false,
};
let setupRevision = 0;
const scope = () => getInstallationScope(useAppStore.getState().settings);
function activeScope() {
  const key = scope();
  if (useComplockStore.getState().scope !== key) {
    setupRevision++;
    useComplockStore.setState({ ...initial, scope: key });
  }
  return key;
}

/** Local state is shared by Installed, Settings and the patch banner. Only a
 * player action opens the catalog or checks publishers for newer files. */
export const useComplockStore = create<CompLockState>((set, get) => ({
  ...initial,
  scope: null,
  refreshSetup: async () => {
    const key = activeScope();
    const revision = ++setupRevision;
    try {
      const setup = await getComplockSetup();
      if (key === scope() && revision === setupRevision) {
        set({ setup, setupFailed: false, updates: setup.cachedUpdates ?? get().updates });
      }
    } catch {
      if (key === scope() && revision === setupRevision) set({ setup: null, setupFailed: true });
    }
  },
  loadCatalog: async force => {
    const key = activeScope();
    if (get().loading || (get().catalog && !force)) return;
    set({ loading: true, error: false });
    try {
      const catalog = await getComplockCatalog(force);
      if (key !== scope()) return;
      set({ catalog });
      await get().refreshSetup();
      const setup = get().setup;
      if (key === scope() && setup?.installed.length && !setup.cachedUpdates) await get().checkUpdates(false);
    } catch {
      if (key === scope()) set({ error: true });
    } finally {
      if (key === scope()) set({ loading: false });
    }
  },
  checkUpdates: async force => {
    const key = activeScope();
    if (get().checking) return get().updates;
    set({ checking: true });
    try {
      const updates = await checkComplockUpdates(force);
      if (key !== scope()) return [];
      set({ updates });
      if (force && get().catalog) {
        const catalog = await getComplockCatalog(false);
        if (key === scope()) set({ catalog });
      }
      return updates;
    } finally {
      if (key === scope()) set({ checking: false });
    }
  },
  changed: setup => {
    setupRevision++;
    set({ setup, updates: [], overlaps: [], setupFailed: false });
  },
}));
