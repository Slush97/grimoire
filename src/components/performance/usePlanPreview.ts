import { useEffect, useState } from 'react';
import { previewPerformancePlan } from '../../lib/api';
import type { PerformancePlanPreview, PerformancePlanRequest } from '../../types/performance';

interface Result {
  request: PerformancePlanRequest;
  plan?: PerformancePlanPreview;
  error?: string;
}

function previewError(error: unknown) {
  const message = String(error);
  if (message.includes('INVALID_PIN')) return 'performance.error.pinInvalid';
  if (message.includes('SUSPENDED')) return 'performance.error.suspended';
  if (message.includes('MISSING') && !message.includes('PATH')) return 'performance.error.missingSource';
  return 'performance.hub.previewFailed';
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
    plan: result?.plan,
    error: request === result?.request ? result?.error : undefined,
  };
}
