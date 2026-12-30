import { create } from 'zustand';

export type PerformanceApplyResult = 'applied' | 'dialog' | 'failed';

export interface PendingPerformanceDraft {
  pending: true;
  summary: string;
  busy: boolean;
  canApply: boolean;
  apply: () => Promise<PerformanceApplyResult>;
  discard: () => void;
  launchRequested?: boolean;
}

// The mounted pending bar owns the draft. Never keep callbacks across installations or pages.
export const usePerformanceDraftStore = create<PendingPerformanceDraft | { pending: false }>(
  () => ({ pending: false }),
);
