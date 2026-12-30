export const panel = 'rounded-sm border border-border bg-bg-secondary';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg-primary';
export const link = `cursor-pointer rounded-sm text-text-secondary underline underline-offset-4 hover:text-text-primary ${focus}`;
export const joined = 'max-w-full overflow-x-auto rounded-sm! [&>button]:rounded-sm! [&>[data-segment-indicator]]:rounded-sm!';
export const checkbox = `size-4 shrink-0 cursor-pointer accent-accent disabled:cursor-not-allowed ${focus}`;
export const quietFocus = `rounded-sm ${focus}`;
export const tuningSwitch = '[&_input:checked+span]:bg-accent [&_input:checked+span>span]:bg-accent-foreground';

export const selectedCard = 'border-accent bg-accent/5';
