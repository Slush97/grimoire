import type { SocialProfileTag } from '../../lib/api';

const TAG_KEY_MAP: Record<SocialProfileTag, string> = {
  'vanilla-plus': 'discover.tags.vanillaPlus',
  'lore-friendly': 'discover.tags.loreFriendly',
  anime: 'discover.tags.anime',
  meme: 'discover.tags.meme',
  seasonal: 'discover.tags.seasonal',
  overhaul: 'discover.tags.overhaul',
  competitive: 'discover.tags.competitive',
  fps: 'discover.tags.fps',
  qol: 'discover.tags.qol',
  hud: 'discover.tags.hud',
  audio: 'discover.tags.audio',
  vfx: 'discover.tags.vfx',
};

export function getProfileTagLabelKey(tag: SocialProfileTag): string {
  return TAG_KEY_MAP[tag];
}
