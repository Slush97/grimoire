import type { TFunction } from 'i18next';
import type { CompLockCatalog, CompLockSetup } from '../../types/complock';

const issues: Record<string, string> = {
  COMPLOCK_STALE: 'stale',
  COMPLOCK_INVALID_EXTERNAL: 'externalChanged',
  COMPLOCK_ADOPTION_MISMATCH: 'externalChanged',
  COMPLOCK_EXTERNAL: 'external',
  COMPLOCK_LOCALLY_MODIFIED: 'modified',
  COMPLOCK_NOT_PAUSED: 'notPaused',
  COMPLOCK_RESTORE_REQUIRED: 'restore',
  COMPLOCK_PINNED: 'pinned',
  COMPLOCK_INCOMPATIBLE_BUILD: 'build',
  COMPLOCK_HUD_CHOICE: 'choose',
  COMPLOCK_HUD_OWNED: 'locked',
  COMPLOCK_HUD_MISSING: 'hudChanged',
  COMPLOCK_HUD_MODIFIED: 'hudChanged',
  COMPLOCK_AMBIGUOUS_HUD: 'hudChanged',
  COMPLOCK_NO_LOWER_SLOT: 'priority',
  COMPLOCK_NO_SLOT: 'slot',
  COMPLOCK_SLOT_OCCUPIED: 'slot',
  COMPLOCK_INCOMPATIBLE: 'incompatible',
  COMPLOCK_SAFETY_INCOMPLETE: 'safety',
  COMPLOCK_ROLLBACK_STALE: 'rollback',
  COMPLOCK_DOWNLOAD_FAILED: 'download',
  COMPLOCK_OFFLINE: 'download',
  COMPLOCK_BAD_SIGNATURE: 'signature',
  COMPLOCK_CATALOG_ROLLBACK: 'signature',
  COMPLOCK_INVALID_ARTIFACT: 'signature',
  COMPLOCK_TOO_LARGE: 'size',
  COMPLOCK_ROLLBACK_TOO_LARGE: 'size',
  COMPLOCK_PACK_MISMATCH: 'pack',
  COMPLOCK_INVALID_PACK: 'pack',
  COMPLOCK_EMPTY_PACK: 'pack',
  COMPLOCK_UNSAFE_PACK: 'pack',
  COMPLOCK_PACK_TYPE: 'pack',
  COMPLOCK_GAME_RUNNING: 'running',
  COMPLOCK_VANILLA_SESSION: 'running',
  COMPLOCK_UPDATE_BUSY: 'busy',
  COMPLOCK_CLOTH_CONFLICT: 'cloth',
  COMPLOCK_INCOMPLETE_CLOTH: 'cloth',
  COMPLOCK_AMBIGUOUS_COMPONENT: 'ambiguous',
  COMPLOCK_UNKNOWN_VARIANT: 'variant',
  COMPLOCK_INVALID_FOV: 'variant',
};

export function complockIssue(error: unknown) {
  if (String(error).includes('PERFORMANCE_INVALID_BACKUP')) return 'performance.error.recovery';
  const code = String(error).match(/COMPLOCK_[A-Z_]+/)?.[0];
  return 'performance.issue.' + (code && issues[code] || 'other');
}

const known = new Set(['hud', 'gameinfo', 'soundcap', 'particles', 'lowdetailmap', 'brighterlighting',
  'cloth', 'ragdolls', 'hpbars', 'hitsounds', 'ticklines']);

export function componentName(t: TFunction, id: string, catalog?: CompLockCatalog | null, setup?: CompLockSetup | null) {
  if (id === 'gameinfo' || id === 'ragdolls') return t(`performance.component.${id}`);
  return catalog?.components.find(c => c.id === id)?.title ?? setup?.installed.find(c => c.componentId === id)?.name ??
    (known.has(id) ? t(`performance.component.${id}`) : id);
}

export function variantName(t: TFunction, id: string, variantId: string, title?: string) {
  if (id === 'particles' && variantId === 'stock') return t('performance.module.defaultTracers');
  if (title) return title;
  if (id === 'hud' && variantId === 'cumulative') return t('performance.module.cumulative');
  return variantId.replace(/[-_]+/g, ' ').replace(/^./, letter => letter.toUpperCase());
}

export function selectedVariantName(t: TFunction, id: string, variantId: string,
  catalog?: CompLockCatalog | null, setup?: CompLockSetup | null) {
  const title = catalog?.components.find(c => c.id === id)?.variants.find(v => v.id === variantId)?.title ??
    setup?.installed.find(m => m.componentId === id && m.variantId === variantId && !m.customVariant)?.variantTitle;
  return variantName(t, id, variantId, title);
}
