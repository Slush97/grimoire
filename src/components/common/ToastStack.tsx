import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useToastStore, type Toast } from '../../stores/toastStore';
import Tx from '../translation/Tx';

const TONE_CLASSES: Record<Toast['tone'], string> = {
  info: 'border-border text-text-primary',
  success: 'border-state-success/40 text-state-success',
  warning: 'border-state-warning/40 text-state-warning',
  error: 'border-state-danger/40 text-state-danger',
};

const EXIT_MS = 200;

export function ToastStack() {
  const toasts = useToastStore((s) => s.toasts);
  if (toasts.length === 0) return null;

  // A sticky action bar can wrap or stop above the bottom of a short page.
  // Follow its top edge, falling back to the viewport when there is no bar.
  return (
    <div data-toast-stack="" className="pointer-events-none fixed bottom-[anchor(top,0px)] left-1/2 z-40 mb-6 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col items-center gap-2 [position-anchor:--sticky-page-actions]">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
}

function ToastItem({ toast }: { toast: Toast }) {
  const { t } = useTranslation();
  const dismissToast = useToastStore((s) => s.dismissToast);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    const fadeTimer = window.setTimeout(() => setClosing(true), Math.max(0, toast.duration - EXIT_MS));
    const removeTimer = window.setTimeout(() => dismissToast(toast.id), toast.duration);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(removeTimer);
    };
  }, [toast.id, toast.duration, dismissToast]);

  const icon = toast.tone === 'warning' || toast.tone === 'error'
    ? <AlertTriangle className="h-4 w-4 flex-shrink-0" />
    : toast.tone === 'success'
      ? <Check className="h-4 w-4 flex-shrink-0" />
      : <Info className="h-4 w-4 flex-shrink-0 text-text-secondary" />;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`pointer-events-auto flex max-w-[460px] items-center gap-2 rounded-sm border bg-bg-secondary px-4 py-2 text-sm shadow-lg shadow-shade/40 ${
        TONE_CLASSES[toast.tone]
      } ${closing ? 'animate-fade-out' : 'animate-fade-in'}`}
    >
      {icon}
      <span className="min-w-0 flex-1">{toast.message}</span>
      {toast.actionLabel && toast.onAction && (
        <button
          type="button"
          onClick={() => {
            toast.onAction?.();
            dismissToast(toast.id);
          }}
          className="shrink-0 cursor-pointer rounded-sm font-semibold underline decoration-current/50 underline-offset-2 transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-accent"
        >
          {toast.actionLabel}
        </button>
      )}
      {toast.dismissable && (
        <button
          type="button"
          onClick={() => dismissToast(toast.id)}
          className="shrink-0 cursor-pointer rounded-sm opacity-70 transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-accent"
          aria-label={t('common.actions.dismiss')}
        >
          <Tx k="common.actions.dismiss" fallback="Dismiss" />
        </button>
      )}
    </div>
  );
}
