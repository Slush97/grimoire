import { getInstallationScope } from './appSettings';
import { useAppStore } from '../stores/appStore';

type Scope = ReturnType<typeof getInstallationScope>;
const pending = new Map<Scope, Promise<void>>();

export const performanceScope = () => getInstallationScope(useAppStore.getState().settings);

// Register synchronously so Launch Modded also sees a preview that has not
// started yet. A failed write must not poison the next click for this install.
export function queuePerformanceWrite<T>(scope: Scope, write: () => Promise<T>) {
  const previous = pending.get(scope) ?? Promise.resolve();
  const result = previous.then(() => scope === performanceScope() ? write() : undefined);
  const done = () => {
    if (pending.get(scope) === tail) pending.delete(scope);
  };
  const tail: Promise<void> = result.then(done, done);
  pending.set(scope, tail);
  return result;
}

export function isPerformanceWriting(scope = performanceScope()) {
  return pending.has(scope);
}

export async function waitForPendingPerformanceWrite(scope = performanceScope()) {
  // Another click may have appended work while we were waiting.
  while (isPerformanceWriting(scope)) await pending.get(scope);
  return scope === performanceScope();
}
