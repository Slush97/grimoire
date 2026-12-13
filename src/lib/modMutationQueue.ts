let modMutationChain: Promise<unknown> = Promise.resolve();

/**
 * Serialize renderer-initiated mod mutations (toggles, Global moves, reorders,
 * requirement order fixes) so filename-derived mod IDs stay consistent across
 * consecutive actions.
 */
export function enqueueModMutation<T>(fn: () => Promise<T>): Promise<T> {
  const run = modMutationChain.then(fn, fn);
  modMutationChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}
