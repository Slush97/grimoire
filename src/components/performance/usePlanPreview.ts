import { useEffect, useRef, useState } from 'react';
import { previewExactPerformancePlan, previewPerformancePlan } from '../../lib/api';
import type { PerformanceApplyResult } from '../../stores/performanceDraftStore';
import type { PerformancePlanPreview, PerformancePlanRequest } from '../../types/performance';
import type { EngineChoice } from './performanceDraft';

interface Result {
  request: PerformancePlanRequest;
  plan?: PerformancePlanPreview;
  error?: string;
}

function previewError(error: unknown) {
  const message = String(error);
  if (message.includes('STALE')) return 'performance.error.stale';
  if (message.includes('INVALID_PIN')) return 'performance.error.pinInvalid';
  if (message.includes('SUSPENDED')) return 'performance.error.suspended';
  if (message.includes('MISSING') && !message.includes('PATH')) return 'performance.error.missingSource';
  return 'performance.hub.previewFailed';
}

export interface EngineReview extends Result {
  request: EngineChoice;
}

/** A click always requests a fresh token, independent of the background counts.
 * A failed or blocked preview stays available for inspection without writing. */
export function useEngineReview() {
  const [review, setReview] = useState<EngineReview>();
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  useEffect(() => {
    const current = sequence;
    return () => { current.current++; };
  }, []);
  const close = () => {
    sequence.current++;
    setReview(undefined);
    setBusy(false);
  };
  const prepare = async (request: EngineChoice,
    apply?: (plan: PerformancePlanPreview, request: EngineChoice) => Promise<PerformanceApplyResult>,
    exactFrom?: string): Promise<PerformanceApplyResult> => {
    const seq = ++sequence.current;
    setBusy(true);
    if (!apply) setReview({ request, plan: review?.plan });
    try {
      const plan = await (exactFrom ? previewExactPerformancePlan(exactFrom) : previewPerformancePlan(request));
      if (seq !== sequence.current) return 'failed';
      if (apply && !plan.blockers?.length) return await apply(plan, request);
      setReview({ request, plan });
      return 'dialog';
    } catch (error) {
      if (seq !== sequence.current) return 'failed';
      setReview({ request, error: previewError(error) });
      return 'dialog';
    } finally {
      if (seq === sequence.current) setBusy(false);
    }
  };
  return { review, busy, prepare, close };
}

/** Never enable an apply button using the previous selection's token. */
export function usePlanPreview(request: PerformancePlanRequest | null) {
  const [result, setResult] = useState<Result>();
  useEffect(() => {
    if (!request) return;
    let stale = false;
    void previewPerformancePlan(request).then(plan => {
      if (!stale) setResult({ request, plan });
    }).catch(error => {
      if (!stale) setResult({ request, error: previewError(error) });
    });
    return () => { stale = true; };
  }, [request]);
  return {
    busy: !!request && request !== result?.request,
    plan: request ? result?.plan : undefined,
    current: request === result?.request ? result?.plan : undefined,
    error: request === result?.request ? result?.error : undefined,
  };
}
