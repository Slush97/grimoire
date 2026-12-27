/** Picker order is also the order in the partner menu. New routines have
 * eight beats per loop, so a duet offset stays on the choreography's beat. */
export const DANCES = {
  groove: { duration: 4, bpm: 120, category: 'dances' },
  floss: { duration: 2.4, bpm: 125, category: 'dances' },
  shuffle: { duration: 3.2, bpm: 124, category: 'dances' },
  hype: { duration: 3.2, bpm: 120, category: 'dances' },
  chicken: { duration: 3.6, bpm: 480 / 3.6, category: 'dances' },
  macarena: { duration: 4, bpm: 120, category: 'dances' },
  disco: { duration: 3.2, bpm: 150, category: 'dances' },
  robot: { duration: 3.6, bpm: 480 / 3.6, category: 'dances' },
  taunt: { duration: 2.8, bpm: 480 / 2.8, category: 'funny' },
  trex: { duration: 3.2, bpm: 150, category: 'funny' },
  zombie: { duration: 3.6, bpm: 480 / 3.6, category: 'funny' },
  flex: { duration: 4, bpm: 120, category: 'funny' },
  pose: { duration: 4, bpm: 60, category: 'emotes' },
  airguitar: { duration: 3.2, bpm: 150, category: 'emotes' },
  cheer: { duration: 2.8, bpm: 480 / 2.8, category: 'emotes' },
  cinema: { duration: 3.2, bpm: 150, category: 'emotes' },
} as const;

export type Dance = keyof typeof DANCES;
export type DanceFilter = 'all' | typeof DANCES[Dance]['category'];
export const BUILTINS = Object.keys(DANCES) as Dance[];
