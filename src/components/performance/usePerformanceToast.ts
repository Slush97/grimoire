import { createContext, useCallback, useContext, useRef } from 'react';
import { showToast, useToastStore } from '../../stores/toastStore';

// Engine and module actions share one Undo notice in the hub. Reviews opened
// elsewhere (Installed, patch banner) own their own notice.
export const PerformanceToastContext = createContext<{
  show: (...args: Parameters<typeof showToast>) => void;
  dismiss: () => void;
} | null>(null);

export function usePerformanceToast() {
  const id = useRef<number | null>(null);
  const dismiss = useCallback(() => {
    if (id.current === null) return;
    useToastStore.getState().dismissToast(id.current);
    id.current = null;
  }, []);
  const show = (...args: Parameters<typeof showToast>) => {
    dismiss();
    id.current = showToast(...args);
  };
  return useContext(PerformanceToastContext) ?? { show, dismiss };
}
