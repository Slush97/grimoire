export const panel = 'rounded-sm border border-border bg-bg-secondary';
export const link = 'cursor-pointer rounded-sm text-text-secondary underline underline-offset-4 hover:text-text-primary focus-visible:outline-2 focus-visible:outline-accent';
export const joined = 'max-w-full overflow-x-auto rounded-sm! [&>button]:rounded-sm! [&>[data-segment-indicator]]:rounded-sm!';
export const checkbox = 'size-4 shrink-0 cursor-pointer accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed';
export const quietFocus = 'rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

// Keep the inactive preset treatment without dimming secondary text twice.
export function stagedTone(active: boolean) {
  return `transition-[opacity,filter] duration-150 ease-out motion-reduce:transition-none ${
    active ? '' : 'opacity-60 light:opacity-75 grayscale [&_.text-text-secondary]:text-text-primary'
  }`;
}
