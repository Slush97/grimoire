import { canJoinLocalVariantGroup } from '../../lib/localVariantEligibility';
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { gameBananaCategoryLabel } from '../../lib/gameBananaCategories';
import { RequirementWarning } from '../requirements/RequirementWarning';
import { Loader2, Trash2, AlertTriangle, FolderOpen, FilePlus, Files, ImagePlus, Download, Info, Wrench, Hammer, Layers, Scissors, Share2, Beaker, PowerOff, Tag as TagIcon, MoreHorizontal, Link2, Banana, Fingerprint, ExternalLink, Star, ImageDown, Link, ArrowLeftRight, Rotate3d, ArrowUpToLine } from 'lucide-react';
import type { EntrySwapTarget } from '../../lib/modEntries';
import { MenuContent, MenuItem, MenuLabel, MenuRoot, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuViewportAnchor } from '../common/menu';
import { showToast } from '../../stores/toastStore';
import { useAppStore } from '../../stores/appStore';
import { useRequirementsStore } from '../../stores/requirementsStore';
import { modRequirementRefs, requirementKey } from '../../lib/modRequirements';
import { modRestoreKey } from '../../lib/soloRestore';
import { useModBackupsStore } from '../../stores/modBackupsStore';
import { useCategoryStore } from '../../stores/categoryStore';
import { EMPTY_CUSTOM_TAGS, EMPTY_TAG_ORDER, customTagsForMods, useInstalledTagsStore } from '../../stores/installedTagsStore';
import { getInstallationScope } from '../../lib/appSettings';
import { getModBackupIdentity } from '../../lib/modBackupIdentity';
import { restoreModBackup, revealModInFolder } from '../../lib/api';
import { ModBackupsSubmenu } from './ModBackupsSubmenu';
import type { ModConflict } from '../../lib/api';
import type { Mod, GlobalModType } from '../../types/mod';
import type { GameBananaRemoval } from '../../types/gamebanana';
import { isCardSelectClick } from './selection';
import ModThumbnail from '../ModThumbnail';
import { RevealImage } from '../common/RevealImage';
import AudioPreviewPlayer from '../AudioPreviewPlayer';
import PriorityEditor from '../PriorityEditor';
import { getHeroRenderPath, getHeroFacePosition } from '../../lib/lockerUtils';
import { getInstalledGroupTaxonomy, sortInstalledTags } from '../../lib/installedCardTaxonomy';
import { ModTagMenuItems } from './ModTagMenu';
import { formatAbsoluteDate } from '../../lib/dates';
import { formatBytes } from '../../lib/formatBytes';
import { shakeElement } from '../../lib/shakeElement';
import { canOpenImageSource, copyImageToClipboard, resolveImageSource } from '../../lib/imageActions';
import type { ModList } from '../../lib/modLists';
import { ModListSubmenu } from './ModListMenu';
import { Tag, CheckboxMark } from '../common/ui';
import { RemovedTag } from './RemovedTag';
import type { InstalledWindowView as ViewMode } from './installedWindowing';
import { HeroIconStack, RepairIssueIcons, FittingTagList, MOD_TAG_CHIP_CLASS, MOD_TAG_SURFACE_CLASS } from './chips';
import { EMPTY_LIST_IDS } from './emptyIds';
import { ModSafetyBadge } from '../ModSafety';
import { CrashAdvisoryBadge } from '../CrashAdvisories';

// Stable empty fallbacks avoid allocating fresh arrays on every closed card render.
const EMPTY_SWAP_TARGETS: readonly EntrySwapTarget[] = [];

type MenuAnchorRect = { x: number; y: number; width?: number; height?: number };

function measureElementAnchor(element: HTMLElement | null): MenuAnchorRect {
  if (!element) return { x: 0, y: 0, width: 0, height: 0 };
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

const CARD_LABEL_SENTINEL = '\u0000__GRIMOIRE_VAR__\u0000';

function compileOneArgLabel(t: TFunction, key: string, varName: string): (value: string | number) => string {
  const sample = t(key, { [varName]: CARD_LABEL_SENTINEL });
  const index = sample.indexOf(CARD_LABEL_SENTINEL);
  if (index === -1) return () => sample;
  const prefix = sample.slice(0, index);
  const suffix = sample.slice(index + CARD_LABEL_SENTINEL.length);
  return (value) => `${prefix}${value}${suffix}`;
}

function compileGridMetaTitle(t: TFunction): (file: string, size: string, date: string) => string {
  const f = '\u0000__F__\u0000';
  const s = '\u0000__S__\u0000';
  const d = '\u0000__D__\u0000';
  const sample = t('installed.card.gridMetaTitle', { file: f, size: s, date: d });
  if (!sample.includes(f) || !sample.includes(s) || !sample.includes(d)) {
    return () => sample;
  }
  return (file, size, date) => sample.replace(f, file).replace(s, size).replace(d, date);
}

interface CachedCardLabels {
  moreActions: string;
  disableMod: string;
  enableMod: string;
  disabledBadge: string;
  disabledBadgeTitle: string;
  priorityChip: string;
  priorityHint: string;
  nsfw: string;
  overlap: string;
  unknown: string;
  unknownTitle: string;
  updateAvailableTitle: string;
  updateLabel: string;
  favorite: string;
  moreActionsFor: (name: string) => string;
  deleteNamed: (name: string) => string;
  viewDetailsFor: (name: string) => string;
  chooseFilesFor: (name: string) => string;
  deselectNamed: (name: string) => string;
  selectNamed: (name: string) => string;
  gridMetaTitle: (file: string, size: string, date: string) => string;
}

const cardLabelsCache = new WeakMap<TFunction, CachedCardLabels>();

function getCardLabels(t: TFunction): CachedCardLabels {
  let cached = cardLabelsCache.get(t);
  if (cached) return cached;
  cached = {
    moreActions: t('installed.card.moreActions'),
    disableMod: t('installed.card.disableMod'),
    enableMod: t('installed.card.enableMod'),
    disabledBadge: t('locker.global.disabledBadge'),
    disabledBadgeTitle: t('locker.global.disabledBadgeTitle'),
    priorityChip: t('installed.priority.chip'),
    priorityHint: t('installed.priority.hint'),
    nsfw: t('modThumbnail.nsfw'),
    overlap: t('installed.card.overlap'),
    unknown: t('installed.card.unknown'),
    unknownTitle: t('installed.card.unknownTitle'),
    updateAvailableTitle: t('installed.card.updateAvailableTitle'),
    updateLabel: t('profiles.actions.update'),
    favorite: t('installed.card.favorite'),
    moreActionsFor: compileOneArgLabel(t, 'installed.card.moreActionsFor', 'name'),
    deleteNamed: compileOneArgLabel(t, 'installed.card.deleteNamed', 'name'),
    viewDetailsFor: compileOneArgLabel(t, 'installed.card.viewDetailsFor', 'name'),
    chooseFilesFor: compileOneArgLabel(t, 'installed.card.chooseFilesFor', 'name'),
    deselectNamed: compileOneArgLabel(t, 'installed.card.deselectNamed', 'name'),
    selectNamed: compileOneArgLabel(t, 'installed.card.selectNamed', 'name'),
    gridMetaTitle: compileGridMetaTitle(t),
  };
  cardLabelsCache.set(t, cached);
  return cached;
}

// Radix only mounts content when its menu opens. A component boundary also
// defers constructing the item tree, including the full locker-tag roster.
function DeferredMenuItems({ children }: { children: () => ReactNode }) {
  return children();
}

interface ModCardMenuItemsProps {
  mod: ModCardProps['mod'];
  group: ModCardProps['group'];
  cardTaxonomy: ReturnType<typeof getInstalledGroupTaxonomy>;
  tagScope: string | null;
  hideNsfwPreviews: boolean;
  pointerImageSrc: string | null;
  selectMode?: boolean;
  favorite: boolean;
  updatableSourceCount: number;
  soloBusy: boolean;
  fixingUnknown?: boolean;
  lists?: readonly ModList[];
  listIds: readonly string[];
  onOpenDetails?: () => void;
  onViewModPage?: () => void;
  onOpenDoorStuck?: () => void;
  onPinPreview?: () => void;
  onViewAuthor?: () => void;
  onSoloLaunch?: () => void;
  onDelete: () => void;
  onAddVariant?: () => void;
  onViewImprint?: () => void;
  onSetTags?: ModCardProps['onSetTags'];
  onSetPriority?: ModCardProps['onSetPriority'];
  onFixUnknown?: () => void;
  onUnmerge?: () => void;
  onCopyShareCode?: () => void;
  onToggleFavorite?: () => void;
  onToggleList?: (listId: string) => void;
  onCreateList?: () => void;
}

/** Mounted only while a card's context or dropdown menu is open, keeping backup
 *  and requirement store subscriptions off closed cards. */
function ModCardMenuItems({
  mod,
  group,
  cardTaxonomy,
  tagScope,
  hideNsfwPreviews,
  pointerImageSrc,
  selectMode,
  favorite,
  updatableSourceCount,
  soloBusy,
  fixingUnknown,
  lists,
  listIds,
  onOpenDetails,
  onViewModPage,
  onOpenDoorStuck,
  onPinPreview,
  onViewAuthor,
  onSoloLaunch,
  onDelete,
  onAddVariant,
  onViewImprint,
  onSetTags,
  onSetPriority,
  onFixUnknown,
  onUnmerge,
  onCopyShareCode,
  onToggleFavorite,
  onToggleList,
  onCreateList,
}: ModCardMenuItemsProps) {
  const { t } = useTranslation();
  const variants = group?.variants;
  const hasRequirements = useRequirementsStore((state) => (variants ?? [mod]).some((variant) =>
    !!variant.skinEdit?.sources.length || modRequirementRefs(variant).some((ref) => {
      const snapshot = state.snapshots[requirementKey(ref)];
      return snapshot?.status === 'loaded' && snapshot.items.length > 0;
    }),
  ));
  const backups = useModBackupsStore((state) => state.backups);
  const setBackupToDelete = useModBackupsStore((state) => state.setDeleteTarget);
  const backupIdentity = getModBackupIdentity(mod, mod.fileName, mod.name);
  const modBackups = useMemo(
    () => backups.filter((backup) => backup.identityKey === backupIdentity),
    [backups, backupIdentity],
  );
  const [backupBusy, setBackupBusy] = useState(false);
  const [menuBusy, setMenuBusy] = useState(false);

  const restoreBackup = async (backupId: string) => {
    if (backupBusy) return;
    setBackupBusy(true);
    try {
      await restoreModBackup(backupId);
      await useAppStore.getState().loadMods({ silent: true, force: true });
      showToast(t('installed.backups.restored'), { tone: 'success' });
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), { tone: 'error' });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRevealInFolder = () => {
    revealModInFolder(mod.id).catch((err) => {
      console.error('[Installed] Failed to reveal mod in folder:', err);
    });
  };

  const reportMenuError = (context: string, err: unknown) => {
    console.error(`[Installed] ${context}:`, err);
    showToast(err instanceof Error ? err.message : String(err), { tone: 'error', duration: 4000 });
  };

  const menuHeroName = mod.sourceSection === 'Sound' && !mod.thumbnailUrl
    ? cardTaxonomy.previewHeroName
    : null;
  const rawCardImageSource = pointerImageSrc
    ?? mod.thumbnailUrl
    ?? (menuHeroName ? getHeroRenderPath(menuHeroName) : undefined)
    ?? mod.merged?.sources.find((source) => !!source.thumbnailUrl)?.thumbnailUrl;
  const cardImageSource = rawCardImageSource && !(mod.nsfw && hideNsfwPreviews)
    ? resolveImageSource(rawCardImageSource)
    : null;
  const canOpenCardImage = cardImageSource ? canOpenImageSource(cardImageSource) : false;

  const copyCardImage = async () => {
    if (!cardImageSource) return;
    try {
      await copyImageToClipboard(cardImageSource);
      showToast(t('imageContextMenu.imageCopied'), { tone: 'success', duration: 2200 });
    } catch (err) {
      console.error('[Installed] Failed to copy card image:', err);
      showToast(t('imageContextMenu.copyImageFailed'), { tone: 'error', duration: 4000 });
    }
  };

  const copyCardImageAddress = async () => {
    if (!cardImageSource) return;
    try {
      await navigator.clipboard.writeText(cardImageSource);
      showToast(t('imageContextMenu.addressCopied'), { tone: 'success', duration: 2200 });
    } catch (err) {
      console.error('[Installed] Failed to copy card image address:', err);
      showToast(t('imageContextMenu.copyAddressFailed'), { tone: 'error', duration: 4000 });
    }
  };

  const openCardImage = () => {
    if (!cardImageSource) return;
    window.open(cardImageSource, '_blank', 'noopener,noreferrer');
  };

  const applyTags = async (tags: Mod['tagOverrides'] | null, clearCustom = false) => {
    if (!onSetTags || menuBusy) return;
    setMenuBusy(true);
    try {
      await onSetTags(tags);
      if (clearCustom && tagScope) useInstalledTagsStore.getState().clearForMods(tagScope, variants ?? [mod]);
    } catch (err) {
      reportMenuError('Failed to set mod tags', err);
    } finally {
      setMenuBusy(false);
    }
  };

  const applyPriority = async (priority: boolean) => {
    if (!onSetPriority || menuBusy) return;
    setMenuBusy(true);
    try {
      await onSetPriority(priority);
    } catch (err) {
      reportMenuError('Failed to update Global placement', err);
    } finally {
      setMenuBusy(false);
    }
  };

  const hasListActions = !selectMode && !!lists && !!onToggleList && !!onCreateList;
  const favoriteMenuLabel = favorite
    ? t('installed.card.unfavorite')
    : t('installed.card.favorite');
  const localMod = canJoinLocalVariantGroup(mod);
  const localGroup = !!group && localMod;
  const viewDetails = localMod ? group?.onOpenPicker ?? onOpenDetails : group ? group.onViewDetails : onOpenDetails;
  const hasTopActions =
    !!(onAddVariant && localMod) || !!onOpenDetails || !!onViewAuthor || !!(onViewModPage && localMod)
    || !!cardImageSource || !!group;
  const hasSecondaryActions =
    !!onSoloLaunch || !!onFixUnknown
    || !!(mod.merged && (onCopyShareCode || onUnmerge));

  return (
    <>
      {onAddVariant && localMod && (
        <MenuItem icon={FilePlus} onSelect={onAddVariant}>
          {t('installed.card.addVariant')}
        </MenuItem>
      )}
      {viewDetails && (
        <MenuItem icon={Info} onSelect={viewDetails}>
          {localMod ? t('installed.card.chooseFiles') : t('installed.card.viewDetails')}
        </MenuItem>
      )}
      {localMod && onViewModPage && (
        <MenuItem icon={ExternalLink} onSelect={onViewModPage}>
          {t('installed.card.viewDetails')}
        </MenuItem>
      )}
      {group && !localGroup && (
        <MenuItem icon={Files} onSelect={group.onOpenPicker}>
          {t('installed.card.chooseFiles')}
        </MenuItem>
      )}
      {hasRequirements && (
        <MenuItem icon={Link2} onSelect={() => {
          const mods = useAppStore.getState().mods;
          const owner = mods.find(candidate => candidate.id === mod.id);
          if (!owner) return;
          const key = modRestoreKey(owner);
          void useRequirementsStore.getState().load(mods.flatMap(modRequirementRefs)).then(() => {
            const current = useAppStore.getState().mods;
            const latestOwner = current.find(candidate => modRestoreKey(candidate) === key);
            if (latestOwner) useRequirementsStore.getState().manage(latestOwner, current);
          });
        }}>{t('requirements.manageTitle')}</MenuItem>
      )}
      {mod.merged && updatableSourceCount > 0 && onOpenDetails && (
        <MenuItem icon={Download} onSelect={onOpenDetails}>
          {t('mergedContents.updateSources', { count: updatableSourceCount })}
        </MenuItem>
      )}
      {onViewAuthor && (
        <MenuItem icon={Banana} onSelect={onViewAuthor}>
          {t('installed.card.viewAuthorPage')}
        </MenuItem>
      )}
      {cardImageSource && (
        <MenuSub>
          <MenuSubTrigger icon={ImagePlus}>{t('imageContextMenu.image')}</MenuSubTrigger>
          <MenuSubContent>
            <MenuItem icon={ImageDown} onSelect={() => void copyCardImage()}>
              {t('imageContextMenu.copyImage')}
            </MenuItem>
            <MenuItem icon={Link} onSelect={() => void copyCardImageAddress()}>
              {t('imageContextMenu.copyImageAddress')}
            </MenuItem>
            {canOpenCardImage && (
              <MenuItem icon={ExternalLink} onSelect={openCardImage}>
                {t('imageContextMenu.openImage')}
              </MenuItem>
            )}
          </MenuSubContent>
        </MenuSub>
      )}
      <ModBackupsSubmenu
        backups={modBackups}
        busy={backupBusy}
        onRestore={(backupId) => void restoreBackup(backupId)}
        onDelete={setBackupToDelete}
      />
      {(hasTopActions || modBackups.length > 0) && <MenuSeparator />}
      {onToggleFavorite && (
        <MenuItem icon={Star} onSelect={onToggleFavorite}>
          {favoriteMenuLabel}
        </MenuItem>
      )}
      {onSetPriority && (
        <MenuItem
          icon={ArrowUpToLine}
          disabled={menuBusy}
          onSelect={() => void applyPriority(!mod.priorityMod)}
        >
          {mod.priorityMod ? t('installed.priority.clear') : t('installed.priority.make')}
        </MenuItem>
      )}
      {onSetTags && <MenuSub>
        <MenuSubTrigger icon={TagIcon}>{t('installed.tag.setTags')}</MenuSubTrigger>
        <MenuSubContent className="max-h-72 max-w-72 overflow-y-auto">
          <DeferredMenuItems>{() => (
            <ModTagMenuItems mod={mod} variants={variants ?? [mod]} disabled={menuBusy} onApply={applyTags} />
          )}</DeferredMenuItems>
        </MenuSubContent>
      </MenuSub>}
      {hasListActions && lists && onToggleList && onCreateList && (
        <ModListSubmenu
          lists={lists}
          memberIds={listIds}
          onToggle={onToggleList}
          onCreateNew={onCreateList}
        />
      )}
      {hasListActions && <MenuSeparator />}
      <MenuItem icon={FolderOpen} onSelect={handleRevealInFolder}>
        {t('installed.card.revealInFolder')}
      </MenuItem>
      {onAddVariant && !localMod && (
        <MenuItem icon={FilePlus} onSelect={onAddVariant}>
          {t('installed.card.addVariant')}
        </MenuItem>
      )}
      {onViewImprint && (
        <MenuItem icon={Fingerprint} onSelect={onViewImprint}>
          {t('installed.imprintDetails.menuEntry')}
        </MenuItem>
      )}
      {onPinPreview && <MenuItem icon={Rotate3d} onSelect={onPinPreview}>{t('installed.card.pinPreview')}</MenuItem>}
      {onOpenDoorStuck && <MenuItem icon={Hammer} onSelect={onOpenDoorStuck}>{t('installed.card.openDoorStuck')}</MenuItem>}
      {hasSecondaryActions && <MenuSeparator />}
      {onSoloLaunch && (
        <MenuItem icon={Beaker} disabled={soloBusy} onSelect={onSoloLaunch}>
          {t('installed.card.soloLaunch')}
        </MenuItem>
      )}
      {onFixUnknown && (
        <MenuItem
          icon={fixingUnknown ? Loader2 : mod.isUnknown ? Wrench : Link2}
          spinning={fixingUnknown}
          onSelect={onFixUnknown}
        >
          {mod.isUnknown ? t('installed.card.fixUnknownMatch') : t('installed.unknown.linkToGamebanana')}
        </MenuItem>
      )}
      {mod.merged && onCopyShareCode && (
        <MenuItem icon={Share2} onSelect={onCopyShareCode}>
          {t('installed.merge.copyShareCode')}
        </MenuItem>
      )}
      {mod.merged && onUnmerge && (
        <MenuItem icon={Scissors} onSelect={onUnmerge}>
          {t('installed.merge.unmerge')}
        </MenuItem>
      )}
      {!mod.merged && (
        <>
          <MenuSeparator />
          <MenuItem icon={Trash2} tone="danger" onSelect={onDelete}>
            {t('common.actions.delete')}
          </MenuItem>
        </>
      )}
    </>
  );
}

interface ModCardProps {
  mod: {
    safety?: Mod['safety'];
    safetyTarget?: Pick<Mod, 'id' | 'name' | 'safety'>;
    crashModIds?: string[];
    outdatedVdata?: Mod['outdatedVdata'];
    /** Group cards: whether the flagged variant is the enabled one. Defaults to `enabled`. */
    outdatedVdataEnabled?: boolean;
    staleModels?: Mod['staleModels'];
    id: string;
    metaKey?: string;
    name: string;
    fileName: string;
    enabled: boolean;
    priority: number;
    size: number;
    installedAt: string;
    thumbnailUrl?: string;
    movementFx?: Mod['movementFx'];
    audioUrl?: string;
    sourceSection?: string;
    categoryId?: number;
    categoryName?: string;
    nsfw?: boolean;
    gameBananaId?: number;
    sha256?: string;
    skinEdit?: Mod['skinEdit'];
    localGroupId?: string;
    localImport?: boolean;
    isUnknown?: boolean;
    lockerHero?: string;
    lockerHeroSource?: Mod['lockerHeroSource'];
    lockerHeroes?: string[];
    tagOverrides?: Mod['tagOverrides'];
    detectedTags?: Mod['detectedTags'];
    globalType?: GlobalModType;
    /** Lives in the citadel/grimoire priority root: wins every file collision
     *  and is never disabled by the launch shuffle. */
    priorityMod?: boolean;
    merged?: import('../../types/mod').MergedModInfo;
    /** Came from deadlockforge.net over the local install bridge. Drives the
     *  DeadlockForge badge, since these mods have no remote thumbnail. */
    forgeInstall?: import('../../types/mod').ForgeInstallInfo;
  };
  viewMode: ViewMode;
  hideNsfwPreviews: boolean;
  conflicts: ModConflict[];
  soundVolume: number;
  updateAvailable?: boolean;
  /** Set when the mod's GameBanana page was trashed, withheld or made private. */
  removal?: GameBananaRemoval;
  /** Absorbed merge sources whose GameBanana file was replaced or removed. */
  staleSourceCount?: number;
  /** The part of `staleSourceCount` the merged-contents dialog can update.
   *  The rest need a manual extract or unmerge. */
  updatableSourceCount?: number;
  onOpenDetails?: () => void;
  /** The card opens local files rather than a GameBanana page. */
  opensPicker?: boolean;
  /** A local import that carries a GameBanana id: its page stays reachable from the menu. */
  onViewModPage?: () => void;
  onOpenDoorStuck?: () => void;
  /** Pins this card in the 3D preview panel. */
  onPinPreview?: () => void;
  previewMetaKey?: string;
  /** Files the Alt preview can cycle through with the wheel, in picker order. */
  previewKeys?: readonly string[];
  /** Open the mod author's GameBanana profile in the browser. Undefined for
   *  local mods with no GameBanana source. */
  onViewAuthor?: () => void;
  onToggle: () => Promise<boolean> | void;
  swapTargets?: readonly EntrySwapTarget[];
  onSwap?: (outgoingEntryKey: string) => Promise<void>;
  /** Disable every other mod, enable only this one, and launch the game. Used
   *  for A/B testing a single skin. */
  onSoloLaunch?: () => void;
  soloBusy?: boolean;
  onDelete: () => void;
  /** Import local VPKs as variants of this mod. */
  onAddVariant?: () => void;
  /** Open the imprint details modal. Passed only when the mod's wire
   *  `imprinted` flag is true (the parent gates on it); shown in the card's
   *  right-click menu. */
  onViewImprint?: () => void;
  onSetTags?: (tags: Mod['tagOverrides'] | null) => void | Promise<void>;
  /** Toggle this mod's Global (priority root) placement. */
  onSetPriority?: (priority: boolean) => void | Promise<void>;
  onFixUnknown?: () => void;
  fixingUnknown?: boolean;
  /** Reposition commit. Passed through to PriorityEditor; the argument is a
   *  1-based global load-order position, applied via a dense reorder. */
  onCommitPriority?: (newPosition: number) => Promise<void>;
  /** This mod's 1-based global load-order position, shown on the badge. */
  loadPosition?: number;
  /** Count of enabled mods (the badge editor's max position). */
  loadCount?: number;
  /** Open the unmerge confirm flow. Only meaningful when `mod.merged` is set. */
  onUnmerge?: () => void;
  /** Copy the merged mod's share code to the clipboard. */
  onCopyShareCode?: () => void;
  /** When true, the card renders a selection checkbox overlay and clicks
   *  anywhere on the card route to `onSelectToggle` instead of opening
   *  details / firing toggle / delete. */
  selectMode?: boolean;
  shiftHeld?: boolean;
  selected?: boolean;
  onSelectToggle?: React.MouseEventHandler<HTMLElement>;
  /** Personal pin, settable from either section, but it only reorders the
   *  disabled section (favorites sort ahead of other disabled entries). The
   *  enabled section is real load order, so starring an enabled card is a pure
   *  marker: it takes effect once the entry is disabled. */
  favorite?: boolean;
  onToggleFavorite?: () => void;
  /** User lists, for the right-click "Add to list" submenu. Organization only:
   *  membership never enables, disables, or reorders anything. */
  lists?: readonly ModList[];
  listIds?: readonly string[];
  onToggleList?: (listId: string) => void;
  onCreateList?: () => void;
  entryKey?: string;
  /** Present when this card represents grouped files that are variants of one
   *  mod (a GameBanana submission, or a locally imported multi-VPK archive).
   *  Swaps the filename meta for an enabled/total count and adds a "Choose
   *  files" action that opens the picker modal. */
  group?: {
    variants?: readonly Mod[];
    variantCount: number;
    /** Enabled file labels for this group. Empty when fully disabled. */
    enabledCount: number;
    enabledLabels: string[];
    onOpenPicker: () => void;
    /** Opens the group's GameBanana page. Absent for a local group. */
    onViewDetails?: () => void;
    /** `onOpenDetails` (the card click) opens the picker, not a details page. */
    opensPicker?: boolean;
  };
  /** Optional precomputed page-level values to avoid per-card hook & taxonomy overhead. */
  t?: TFunction;
  cardTaxonomy?: ReturnType<typeof getInstalledGroupTaxonomy>;
  tagScope?: string | null;
  revealNsfwOnHover?: boolean;
  /** Hide quick delete action when the measured card width is narrow (<=240px),
   *  avoiding per-card CSS container queries on virtualized grids. */
  hideQuickDelete?: boolean;
}

interface ModMediaPreviewProps {
  mod: ModCardProps['mod'];
  heroName?: string;
  hideNsfwPreviews: boolean;
  soundVolume: number;
  overlayBadges: ReactNode;
  mediaSpacingClasses: string;
  mediaFrameClasses: string;
  audioOverlayClasses: string;
  audioPlayerClassName: string;
  onOpenDetails?: () => void;
  opensPicker: boolean;
  t: TFunction;
}

function SoundPlaceholder({ t }: { t: TFunction }) {
  const bars = [6, 10, 15, 21, 27, 19, 13, 23, 29, 18, 11, 16, 24];
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-bg-tertiary via-bg-secondary to-bg-tertiary text-text-secondary">
      <div className="flex h-8 items-end gap-1 opacity-70">
        {bars.map((height, index) => (
          <span
            key={index}
            className="w-1 rounded-full bg-accent/70"
            style={{ height }}
          />
        ))}
      </div>
      <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-text-secondary/80">
        {t('installed.card.soundPreview')}
      </span>
    </div>
  );
}

function stopMediaDrag(e: React.DragEvent<HTMLElement>) {
  e.preventDefault();
  e.stopPropagation();
}

function ModMediaPreview({
  mod,
  heroName,
  hideNsfwPreviews,
  soundVolume,
  overlayBadges,
  mediaSpacingClasses,
  mediaFrameClasses,
  audioOverlayClasses,
  audioPlayerClassName,
  onOpenDetails,
  opensPicker,
  t,
}: ModMediaPreviewProps) {
  const isSound = mod.sourceSection === 'Sound' && !!mod.audioUrl;
  const canOpen = !!onOpenDetails;
  // Dim the cover art for disabled mods via compositor opacity (no per-card CSS
  // filter pass) so disabled cards read differently without stalling scrolling,
  // while overlay badges (Disabled/Update/Conflict) keep full opacity.
  const mediaDisabledClass = mod.enabled
    ? ''
    : 'opacity-[0.58] transition-opacity duration-200';
  const labels = getCardLabels(t);
  const detailsLabel = canOpen ? (opensPicker ? labels.chooseFilesFor(mod.name) : labels.viewDetailsFor(mod.name)) : undefined;
  // Prefer an explicit mod thumbnail. For sound-only mods without one, fall
  // back to the inferred hero render before using the waveform placeholder.
  const soundHeroName = isSound && !mod.thumbnailUrl
    ? heroName
    : null;
  const soundHeroRenderUrl = soundHeroName ? getHeroRenderPath(soundHeroName) : null;
  const soundHeroFacePosX = soundHeroName ? getHeroFacePosition(soundHeroName).x : 50;
  const image = (
    <ModThumbnail
      src={mod.thumbnailUrl}
      movementFx={mod.movementFx}
      alt={mod.name}
      nsfw={mod.nsfw}
      hideNsfw={hideNsfwPreviews}
      className="w-full h-full"
      enableImageContextMenu={false}
      imageClassName="installed-card-media-zoom origin-center transition-transform duration-200 group-enabled:group-installed-hover:scale-[1.03]"
      mergedSources={mod.merged?.sources}
      forgeInstalled={!!mod.forgeInstall}
    />
  );
  const soundMedia = mod.thumbnailUrl ? image : soundHeroRenderUrl ? (
    <RevealImage
      src={soundHeroRenderUrl}
      alt={soundHeroName ?? mod.name}
      draggable={false}
      className="installed-card-media-zoom block h-full w-full object-cover origin-center transition-transform duration-200 group-enabled:group-installed-hover:scale-[1.03]"
      style={{ objectPosition: `${soundHeroFacePosX}% 25%` }}
    />
  ) : (
    <SoundPlaceholder t={t} />
  );

  if (!isSound) {
    return (
      <div className={`group relative w-full ${mediaFrameClasses} ${mediaSpacingClasses}`}>
      {/* The frame is the button, not the wrapper: its focus ring must not be
          clipped, and the image zoom keys on the button's :enabled state. */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenDetails?.();
        }}
        disabled={!canOpen}
        className="group absolute inset-0 h-full w-full overflow-hidden rounded-lg border border-hl/[0.08] bg-bg-tertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:cursor-default enabled:cursor-pointer"
        aria-label={detailsLabel}
        data-card-action="true"
        data-mod-drag-surface
        draggable={false}
        onDragStart={stopMediaDrag}
      >
        <div className={`h-full w-full ${mediaDisabledClass}`}>{image}</div>
        {canOpen && (
          <div className="installed-card-media-overlay pointer-events-none absolute inset-0 bg-bg-primary/0 transition-colors duration-200 group-installed-hover:bg-bg-primary/20" />
        )}
      </button>
      {overlayBadges}
      </div>
    );
  }

  return (
    <div className={`group relative w-full ${mediaFrameClasses} overflow-hidden rounded-lg bg-bg-tertiary border border-hl/[0.08] ${mediaSpacingClasses}`}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenDetails?.();
        }}
        disabled={!canOpen}
        className="absolute inset-0 h-full w-full focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:cursor-default enabled:cursor-pointer"
        aria-label={detailsLabel}
        data-card-action="true"
        data-mod-drag-surface
        draggable={false}
        onDragStart={stopMediaDrag}
      >
        <div className={`h-full w-full ${mediaDisabledClass}`}>{soundMedia}</div>
        {(mod.thumbnailUrl || soundHeroRenderUrl) && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-bg-primary/80 via-bg-primary/25 to-transparent" />
        )}
        {canOpen && (
          <div className="installed-card-media-overlay pointer-events-none absolute inset-0 bg-bg-primary/0 transition-colors duration-200 group-installed-hover:bg-bg-primary/15" />
        )}
      </button>
      {overlayBadges}
      <div
        className={audioOverlayClasses}
        data-card-action="true"
        data-mod-drag-ignore
        draggable={false}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onDragStart={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <AudioPreviewPlayer
          src={mod.audioUrl!}
          compact
          variant="inline"
          volume={soundVolume}
          className={audioPlayerClassName}
        />
      </div>
    </div>
  );
}

function InstalledTaxonomyChips({
  taxonomy,
  className,
  t,
}: {
  taxonomy: ReturnType<typeof getInstalledGroupTaxonomy>;
  className: string;
  t: TFunction;
}) {
  const labels = useMemo(() => taxonomy.tags.map(label => gameBananaCategoryLabel(label, t)), [taxonomy.tags, t]);
  return (
    <>
      <HeroIconStack heroes={taxonomy.heroNames} />
      <FittingTagList labels={labels} chipClassName={className} />
    </>
  );
}

function MergeSourceUpdateTag({ staleCount, updatableCount, variant, t }: {
  staleCount: number;
  updatableCount: number;
  variant: 'overlay' | 'inline';
  t: TFunction;
}) {
  if (staleCount === 0 && updatableCount === 0) return null;
  const manualCount = Math.max(0, staleCount - updatableCount);
  const title = [
    updatableCount > 0 && t('mergedContents.staleSourcesUpdatable', { count: updatableCount }),
    manualCount > 0 && t('installed.card.staleSourcesTitle', { count: manualCount }),
  ].filter(Boolean).join('\n');
  return <Tag tone="update" variant={variant} icon={Download} className="uppercase tracking-wide"
    title={title}>
    {t('profiles.actions.update')}
  </Tag>;
}

interface ModCardCoreProps extends ModCardProps {
  t: TFunction;
  cardTaxonomy: ReturnType<typeof getInstalledGroupTaxonomy>;
  tagScope: string | null;
  revealNsfwOnHover: boolean;
}

const ModCardCore = memo(function ModCardCore({
  mod,
  viewMode,
  hideNsfwPreviews,
  conflicts,
  soundVolume,
  updateAvailable,
  removal,
  staleSourceCount = 0,
  updatableSourceCount = 0,
  onOpenDetails,
  opensPicker = false,
  onViewModPage,
  onOpenDoorStuck,
  onPinPreview,
  previewMetaKey,
  previewKeys,
  onViewAuthor,
  onToggle,
  swapTargets = EMPTY_SWAP_TARGETS,
  onSwap,
  onSoloLaunch,
  soloBusy = false,
  onDelete,
  onAddVariant,
  onViewImprint,
  onSetTags,
  onSetPriority,
  onFixUnknown,
  fixingUnknown,
  onCommitPriority,
  loadPosition,
  loadCount,
  onUnmerge,
  onCopyShareCode,
  selectMode,
  shiftHeld = false,
  selected,
  onSelectToggle,
  favorite = false,
  onToggleFavorite,
  lists,
  listIds = EMPTY_LIST_IDS,
  onToggleList,
  onCreateList,
  entryKey,
  group,
  t,
  cardTaxonomy,
  tagScope,
  revealNsfwOnHover,
  hideQuickDelete = false,
}: ModCardCoreProps) {
  const pointerInside = useRef(false);
  const menuKeyboard = useRef(false);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const swapButtonRef = useRef<HTMLButtonElement>(null);
  const suppressMoreClick = useRef(false);
  const suppressSwapClick = useRef(false);
  const restoreTriggerFocus = useCallback((target: HTMLButtonElement | null) => {
    if (!target || !menuKeyboard.current) return;
    queueMicrotask(() => {
      if (!target.isConnected) return;
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement) {
        target.focus();
      }
    });
  }, []);
  const menuFocusProps = useMemo(() => ({
    onKeyDownCapture: () => { menuKeyboard.current = true; },
    onPointerDownCapture: () => { menuKeyboard.current = false; },
    onEscapeKeyDown: () => { menuKeyboard.current = true; },
    // Mouse actions need no focus restore; keyboard dismissal returns to the trigger.
    onCloseAutoFocus: (event: Event) => { if (!menuKeyboard.current) event.preventDefault(); },
  }), []);
  const cardRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [contextAnchor, setContextAnchor] = useState<MenuAnchorRect | null>(null);
  const [dropdownAnchor, setDropdownAnchor] = useState<MenuAnchorRect | null>(null);
  const [swapAnchor, setSwapAnchor] = useState<MenuAnchorRect | null>(null);
  const dropdownOpen = dropdownAnchor !== null;
  const swapOpen = swapAnchor !== null;
  const [swapping, setSwapping] = useState(false);
  const swapInFlight = useRef(false);
  // Ordinary hover is styled by CSS. Only Shift-selection needs React state.
  // Remember the pointer separately so pressing Shift over a stationary card
  // still shows the preview before paint.
  useLayoutEffect(() => {
    setHovered(shiftHeld && !selectMode && pointerInside.current);
  }, [shiftHeld, selectMode]);
  const selectionPreview = shiftHeld && hovered && !selectMode;
  const hasConflicts = conflicts.length > 0;
  // Right-clicking one tile of a merged mod's collage should act on that tile,
  // not on the merged mod's first source. Captured from the pointer target
  // before the lazy context menu mounts, and cleared on close or dropdown open.
  const [pointerImageSrc, setPointerImageSrc] = useState<string | null>(null);
  const handleCardContextMenu = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (selectMode) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.target as HTMLElement | null;
    const cell = target?.closest?.('[data-collage-src]');
    setPointerImageSrc(cell?.getAttribute('data-collage-src') ?? null);
    setDropdownAnchor(null);
    setSwapAnchor(null);
    setContextAnchor({ x: event.clientX, y: event.clientY });
  }, [selectMode]);
  const variantStatusLabel = group ? `${group.enabledCount}/${group.variantCount}` : null;
  const enabledTitle = group?.enabledLabels.join(', ') ?? '';
  const variantStatusTitle = !group
    ? ''
    : group.opensPicker
      ? t('installed.card.variantStatusTitle', { labels: enabledTitle || t('installed.card.noFilesEnabled') })
      : t('installed.card.variantFilesTitle', { labels: enabledTitle || t('installed.card.noFilesEnabled') });

  const glassStateClasses = hasConflicts
    ? 'border-state-warning/45 bg-state-warning/[0.07] premium-card-glow premium-card-glow-warning'
    : mod.enabled
      ? 'premium-glass-card premium-card-glow-active'
      : 'premium-glass-card opacity-85';

  // Merged mods get a "stacked card" silhouette via two offset box-shadows
  // that read as cards-behind-the-card. Uses only neutral surface/border
  // tokens so it stays correct under any accent color the user picks.
  // Suppressed in compact view (cards are too small for the offset to look
  // intentional).
  const mergedStackShadow =
    mod.merged && viewMode === 'grid'
      ? 'shadow-[3px_3px_0_0_var(--color-bg-secondary),3px_3px_0_1px_var(--color-border),6px_6px_0_0_var(--color-bg-secondary),6px_6px_0_1px_var(--color-border)] mr-1.5 mb-1.5'
      : '';
  const chipMaxClass =
    viewMode === 'compact' ? 'max-w-[132px]' : 'max-w-[170px]';
  const baseChipClasses = `${MOD_TAG_CHIP_CLASS} ${chipMaxClass}`;
  const metaChipClasses = `${baseChipClasses} ${MOD_TAG_SURFACE_CLASS}`;
  const utilityActionClasses = 'inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition-[opacity,background-color,color] duration-200 hover:bg-bg-tertiary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 cursor-pointer disabled:opacity-60';
  // Keyboard focus reveals actions without leaving mouse-clicked buttons visible.
  // Invisible buttons cannot receive pointer clicks, but remain reachable with Tab.
  const hoverRevealClasses = 'installed-card-hover-action opacity-0 pointer-events-none group-installed-hover/card:opacity-90 group-installed-hover/card:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto';
  const hoverActionVisibilityClasses = hoverRevealClasses;
  const toggleHitboxClasses = 'inline-flex h-7 w-12 items-center justify-center rounded-md cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-bg-primary';
  const toggleTrackClasses = `relative h-6 w-11 rounded-full transition-colors duration-200 ${
    mod.enabled ? 'bg-accent shadow-[0_0_0_1px_rgba(255,122,47,0.25)]' : 'bg-bg-tertiary border border-border group-hover/toggle:border-hl/20'
  }`;
  const isCompact = viewMode === 'compact';
  const shellClasses = 'flex h-full flex-col gap-0 p-2';
  const mediaSpacingClasses = isCompact ? 'mb-2' : 'mb-1.5';
  const mediaFrameClasses = isCompact ? 'h-[116px]' : 'aspect-video';
  const audioOverlayClasses = isCompact
    ? 'absolute bottom-2 left-2 right-2 z-20 flex h-[30px] cursor-pointer items-center rounded-md border border-hl/[0.10] bg-bg-secondary/85 px-2 shadow-sm [&_*]:cursor-pointer'
    : 'absolute bottom-2.5 left-3 right-3 z-20 flex h-[34px] cursor-pointer items-center rounded-md border border-hl/[0.10] bg-bg-secondary/85 px-2.5 shadow-sm [&_*]:cursor-pointer';
  const audioPlayerClassName = isCompact
    ? 'w-full gap-2 [&>button:first-of-type]:h-6 [&>button:first-of-type]:w-6 [&>div]:h-1 [&>span]:text-[10px]'
    : 'w-full gap-2.5 [&>button:first-of-type]:h-7 [&>button:first-of-type]:w-7 [&>div]:h-1 [&>span]:text-[10px]';
  const titleClasses = isCompact
    ? 'text-[14px] font-semibold leading-[18px] truncate'
    : 'text-[15px] font-medium leading-[18px] truncate';

  const labels = getCardLabels(t);
  const gridMetaTitle = useMemo(
    () => labels.gridMetaTitle(mod.fileName, formatBytes(mod.size), formatAbsoluteDate(mod.installedAt)),
    [labels, mod.fileName, mod.size, mod.installedAt],
  );

  const getMenuItemsProps = (): ModCardMenuItemsProps => ({
    mod,
    group,
    cardTaxonomy,
    tagScope,
    hideNsfwPreviews,
    pointerImageSrc,
    selectMode,
    favorite,
    updatableSourceCount,
    soloBusy,
    fixingUnknown,
    lists,
    listIds,
    onOpenDetails,
    onViewModPage,
    onOpenDoorStuck,
    onPinPreview,
    onViewAuthor,
    onSoloLaunch,
    onDelete,
    onAddVariant,
    onViewImprint,
    onSetTags,
    onSetPriority,
    onFixUnknown,
    onUnmerge,
    onCopyShareCode,
    onToggleFavorite,
    onToggleList,
    onCreateList,
  });

  const runSwap = async (key: string) => {
    if (!onSwap || swapInFlight.current) return;
    swapInFlight.current = true;
    setSwapping(true);
    try { await onSwap(key); }
    catch (error) { showToast(String(error), { tone: 'error' }); }
    finally { swapInFlight.current = false; setSwapping(false); }
  };
  const showSwapButton = !mod.enabled && !selectMode && cardTaxonomy.heroNames.length > 0 && swapTargets.length > 0 && !!onSwap;
  const chooseSwapTarget = swapTargets.length > 1 || cardTaxonomy.heroNames.length > 1;
  const openOnMenuKey = (event: ReactKeyboardEvent<HTMLButtonElement>, openMenu: () => void) => {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      menuKeyboard.current = true;
      openMenu();
    }
  };
  const swapActionLabel = showSwapButton ? t('installed.swap.action', { name: mod.name }) : '';
  const swapButton = showSwapButton ? (
    <button
      ref={swapButtonRef}
      type="button"
      disabled={swapping}
      aria-busy={swapping || undefined}
      aria-haspopup={chooseSwapTarget ? 'menu' : undefined}
      aria-expanded={chooseSwapTarget ? swapOpen : undefined}
      data-state={chooseSwapTarget && swapOpen ? 'open' : undefined}
      onPointerDown={event => event.stopPropagation()}
      onClick={event => {
        event.stopPropagation();
        if (suppressSwapClick.current) {
          suppressSwapClick.current = false;
          return;
        }
        if (chooseSwapTarget) {
          if (!swapOpen) {
            menuKeyboard.current = false;
            setContextAnchor(null);
            setDropdownAnchor(null);
            setSwapAnchor(measureElementAnchor(swapButtonRef.current));
          }
        } else if (swapTargets[0]) {
          void runSwap(swapTargets[0].key);
        }
      }}
      onKeyDown={chooseSwapTarget && !swapOpen ? (event) => openOnMenuKey(event, () => {
        setContextAnchor(null);
        setDropdownAnchor(null);
        setSwapAnchor(measureElementAnchor(swapButtonRef.current));
      }) : undefined}
      className={`${utilityActionClasses} ${hoverActionVisibilityClasses} aria-expanded:opacity-100 aria-expanded:pointer-events-auto disabled:cursor-default`}
      title={swapActionLabel} aria-label={swapActionLabel}
      data-card-action="true" data-mod-swap>
      {swapping ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowLeftRight className="h-4 w-4" />}
    </button>
  ) : null;

  const moreButton = (
    <button
      ref={moreButtonRef}
      type="button"
      disabled={selectMode}
      aria-haspopup="menu"
      aria-expanded={dropdownOpen}
      data-state={dropdownOpen ? 'open' : 'closed'}
      onClick={(e) => {
        e.stopPropagation();
        if (suppressMoreClick.current) {
          suppressMoreClick.current = false;
          return;
        }
        if (!dropdownOpen) {
          menuKeyboard.current = false;
          setPointerImageSrc(null);
          setContextAnchor(null);
          setSwapAnchor(null);
          setDropdownAnchor(measureElementAnchor(moreButtonRef.current));
        }
      }}
      onKeyDown={!dropdownOpen ? (event) => openOnMenuKey(event, () => {
        setPointerImageSrc(null);
        setContextAnchor(null);
        setSwapAnchor(null);
        setDropdownAnchor(measureElementAnchor(moreButtonRef.current));
      }) : undefined}
      className={`${utilityActionClasses} ${selectMode ? 'hidden' : `${hoverRevealClasses} aria-expanded:opacity-100 aria-expanded:pointer-events-auto`}`}
      title={labels.moreActions}
      aria-label={labels.moreActionsFor(mod.name)}
      data-card-action="true"
    >
      <MoreHorizontal className="w-4 h-4" />
    </button>
  );

  const showQuickDelete = !mod.merged && !isCompact && !hideQuickDelete;
  const deleteLabel = showQuickDelete ? labels.deleteNamed(mod.name) : '';
  const toggleLabel = mod.enabled ? labels.disableMod : labels.enableMod;

  const actions = (selectMode || selectionPreview) ? (
    <div className={`${toggleHitboxClasses} justify-end!`}><CheckboxMark checked={!!selected} className="h-6! w-6! [&>svg]:h-4 [&>svg]:w-4 [&>svg]:text-accent-foreground" /></div>
  ) : (
    <>
      {/* Small cards keep Delete in the menu so taxonomy chips have room. */}
      {showQuickDelete && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className={`${utilityActionClasses} ${hoverActionVisibilityClasses} text-state-danger hover:bg-state-danger/10 hover:text-state-danger focus-visible:ring-state-danger/60`}
          title={deleteLabel}
          aria-label={deleteLabel}
          data-card-action="true"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      )}
      <div className="relative flex" data-card-action="true">
        {moreButton}
        {dropdownAnchor && !selectMode && (
          <MenuRoot
            kind="dropdown"
            open
            onOpenChange={(open) => {
              if (!open) {
                setDropdownAnchor(null);
                restoreTriggerFocus(moreButtonRef.current);
              }
            }}
          >
            <MenuViewportAnchor
              x={dropdownAnchor.x}
              y={dropdownAnchor.y}
              width={dropdownAnchor.width}
              height={dropdownAnchor.height}
            />
            <MenuContent
              {...menuFocusProps}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                if (menuKeyboard.current) {
                  const active = document.activeElement;
                  if (!active || active === document.body || active === document.documentElement || active.closest('[role="menu"]')) {
                    moreButtonRef.current?.focus();
                  }
                }
              }}
              onPointerDownOutside={(event) => {
                if (moreButtonRef.current?.contains(event.target as Node)) {
                  suppressMoreClick.current = true;
                }
              }}
              className="max-h-[70vh] overflow-y-auto"
              data-card-menu-open
            >
              <ModCardMenuItems {...getMenuItemsProps()} />
            </MenuContent>
          </MenuRoot>
        )}
      </div>
      {showSwapButton && (
        <>
          {swapButton}
          {chooseSwapTarget && swapAnchor && (
            <MenuRoot
              kind="dropdown"
              open
              onOpenChange={(open) => {
                if (!open) {
                  setSwapAnchor(null);
                  restoreTriggerFocus(swapButtonRef.current);
                }
              }}
            >
              <MenuViewportAnchor
                x={swapAnchor.x}
                y={swapAnchor.y}
                width={swapAnchor.width}
                height={swapAnchor.height}
              />
              <MenuContent
                {...menuFocusProps}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  if (menuKeyboard.current) {
                    const active = document.activeElement;
                    if (!active || active === document.body || active === document.documentElement || active.closest('[role="menu"]')) {
                      swapButtonRef.current?.focus();
                    }
                  }
                }}
                onPointerDownOutside={(event) => {
                  if (swapButtonRef.current?.contains(event.target as Node)) {
                    suppressSwapClick.current = true;
                  }
                }}
                side="bottom"
                align="end"
                className="max-h-[50vh] max-w-80 overflow-y-auto"
                data-swap-menu
              >
                <MenuLabel>{t('installed.swap.choose')}</MenuLabel>
                <DeferredMenuItems>{() => swapTargets.map(target => <MenuItem key={target.key}
                  leading={<span className="flex h-[22px] w-[66px] shrink-0 items-center" aria-hidden><HeroIconStack heroes={target.heroNames} /></span>}
                  disabled={swapping} title={target.name} onSelect={() => { void runSwap(target.key); }}>{target.name}</MenuItem>)}</DeferredMenuItems>
              </MenuContent>
            </MenuRoot>
          )}
        </>
      )}
      <button
        onClick={async () => {
          const toggled = await onToggle();
          if (mod.enabled && toggled === false) shakeElement(cardRef.current);
        }}
        aria-pressed={mod.enabled}
        aria-label={toggleLabel}
        title={toggleLabel}
        className={`${toggleHitboxClasses} group/toggle`}
        data-card-action="true"
      >
        <span className={toggleTrackClasses} aria-hidden>
          <span
            className={`absolute top-[2px] left-[2px] h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${
              mod.enabled ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </span>
      </button>
    </>
  );

  const overlayBadges = (
    <div className="always-dark pointer-events-none absolute inset-x-2 top-2 z-10 flex items-start justify-between gap-2">
      {mod.enabled && (
        <div className="pointer-events-auto flex h-5 shrink-0 items-start" data-card-action="true">
          <PriorityEditor
            modName={mod.name}
            value={loadPosition ?? mod.priority}
            max={loadCount ?? 99}
            variant="overlay"
            global={!!mod.priorityMod}
            onCommit={selectMode || selectionPreview ? undefined : onCommitPriority}
            t={t}
          />
        </div>
      )}
      {!mod.enabled && (
        <div className="pointer-events-auto flex shrink-0 flex-wrap items-start gap-1">
          <Tag tone="neutral" variant="overlay" icon={PowerOff} title={labels.disabledBadgeTitle}>
            {labels.disabledBadge}
          </Tag>
          {mod.priorityMod && (
            <Tag tone="accent" variant="overlay" icon={ArrowUpToLine} title={labels.priorityHint}>
              {labels.priorityChip}
            </Tag>
          )}
        </div>
      )}
      <div className="pointer-events-auto ml-auto flex min-w-0 flex-wrap items-start justify-end gap-1">
        {!selectMode && <ModSafetyBadge variant="overlay" id={(mod.safetyTarget ?? mod).id}
          name={(mod.safetyTarget ?? mod).name} snapshot={(mod.safetyTarget ?? mod).safety} />}
        {!selectMode && <CrashAdvisoryBadge variant="overlay" modIds={mod.crashModIds ?? [mod.id]} />}
        {mod.nsfw && (
          <Tag
            tone="danger"
            variant="overlay"
            title={labels.nsfw}
            className="uppercase tracking-wide"
          >
            18+
          </Tag>
        )}
        {hasConflicts && (
          <Tag
            tone="warning"
            variant="overlay"
            icon={AlertTriangle}
            title={conflicts.map((c) => c.details).join(', ')}
            className="uppercase tracking-wide"
          >
            {labels.overlap}
          </Tag>
        )}
        {mod.isUnknown && (
          <Tag
            variant="overlay"
            icon={Wrench}
            title={labels.unknownTitle}
            className="border-cyan-300/70 text-cyan-200"
          >
            {labels.unknown}
          </Tag>
        )}
        {updateAvailable && (
          <Tag
            tone="update"
            variant="overlay"
            icon={Download}
            title={labels.updateAvailableTitle}
            className="uppercase tracking-wide"
          >
            {labels.updateLabel}
          </Tag>
        )}
        {removal && <RemovedTag removal={removal} variant="overlay" />}
        {mod.merged && (
          <Tag
            variant="overlay"
            icon={Layers}
            title={t('installed.card.mergedTitle', { count: mod.merged.sources.length })}
            className="border-hl/20 text-white/90"
          >
            {t('installed.card.mergedBadge', { count: mod.merged.sources.length })}
          </Tag>
        )}
        <MergeSourceUpdateTag staleCount={staleSourceCount} updatableCount={updatableSourceCount}
          variant="overlay" t={t} />
        {group && group.variantCount > 1 && (
          <Tag
            variant="overlay"
            icon={Files}
            title={variantStatusTitle}
            className="border-hl/20 text-white/90 tabular-nums"
          >
            {variantStatusLabel}
          </Tag>
        )}
      </div>
    </div>
  );

  return (
    <div
      ref={cardRef}
      data-mod-entry-key={entryKey}
      data-state={contextAnchor ? 'open' : undefined}
      data-selected={selected || undefined}
      data-mod-preview-key={previewMetaKey ?? mod.metaKey}
      data-mod-preview-variants={previewKeys && previewKeys.length > 1 ? JSON.stringify(previewKeys) : undefined}
      data-nsfw-hover-reveal={revealNsfwOnHover || undefined}
      onKeyDownCapture={menuFocusProps.onKeyDownCapture}
      onPointerDownCapture={menuFocusProps.onPointerDownCapture}
      onPointerEnter={() => {
        pointerInside.current = true;
        if (shiftHeld && !selectMode) setHovered(true);
      }}
      onPointerLeave={() => {
        pointerInside.current = false;
        if (shiftHeld && !selectMode) setHovered(false);
      }}
      onClickCapture={(event) => {
        if (!selectMode && event.shiftKey && onSelectToggle && isCardSelectClick(event.currentTarget, event.target)) {
          event.preventDefault();
          event.stopPropagation();
          onSelectToggle(event);
        }
      }}
      onContextMenu={handleCardContextMenu}
      className={`installed-card group/card relative isolate rounded-xl border ${glassStateClasses} ${mergedStackShadow} ${updateAvailable ? 'update-stripes' : ''} ${shellClasses}`}
    >
      {(selectMode || selectionPreview) && (
        /* Full-card click target. Sits above thumbnail button, toggle, and
            delete (their non-positioned containers stack below this absolute
            z-30 element) so every click in select mode lands here. */
        <button
          type="button"
          onClick={onSelectToggle}
          className="absolute inset-0 z-30 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
          aria-label={selected ? labels.deselectNamed(mod.name) : labels.selectNamed(mod.name)}
          aria-pressed={!!selected}
        />
      )}

      <ModMediaPreview
        mod={mod}
        heroName={cardTaxonomy.previewHeroName}
        hideNsfwPreviews={hideNsfwPreviews}
        soundVolume={soundVolume}
        overlayBadges={overlayBadges}
        mediaSpacingClasses={mediaSpacingClasses}
        mediaFrameClasses={mediaFrameClasses}
        audioOverlayClasses={audioOverlayClasses}
        audioPlayerClassName={audioPlayerClassName}
        onOpenDetails={onOpenDetails}
        opensPicker={group?.opensPicker ?? opensPicker}
        t={t}
      />

      <div className="mt-auto min-w-0 px-0.5">
        <h3 className={`min-w-0 text-text-primary ${titleClasses}`} title={mod.name}>
          {mod.name}
        </h3>
        <div
          className={`${isCompact ? 'mt-1.5' : 'mt-1'} grid min-h-7 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-1.5`}
          title={gridMetaTitle}
        >
          <div className="flex h-7 min-w-0 items-center gap-1 text-xs text-text-secondary">
            {favorite && <Star role="img" aria-label={labels.favorite} className="h-4 w-4 shrink-0 fill-current text-accent" />}
            <RequirementWarning mod={mod}>{(icon, title) => <RepairIssueIcons
              outdated={mod.outdatedVdata} enabled={mod.outdatedVdataEnabled ?? mod.enabled} models={mod.staleModels}
              requirement={selectMode ? undefined : { icon, title }} t={t} />}</RequirementWarning>
            <InstalledTaxonomyChips taxonomy={cardTaxonomy} className={metaChipClasses} t={t} />
          </div>

          <div className={`ml-auto flex flex-shrink-0 items-center justify-end gap-1 ${isCompact ? '' : 'pr-1'}`}>
            {actions}
          </div>
        </div>
      </div>

      {contextAnchor && !selectMode && (
        <MenuRoot
          kind="dropdown"
          open
          onOpenChange={(open) => {
            if (!open) {
              setContextAnchor(null);
              setPointerImageSrc(null);
            }
          }}
        >
          <MenuViewportAnchor x={contextAnchor.x} y={contextAnchor.y} />
          <MenuContent
            {...menuFocusProps}
            side="bottom"
            align="start"
            sideOffset={0}
            className="max-h-[70vh] overflow-y-auto"
            data-card-menu-open
          >
            <ModCardMenuItems {...getMenuItemsProps()} />
          </MenuContent>
        </MenuRoot>
      )}
    </div>
  );
});

function ModCardStandalone(props: ModCardProps) {
  const { t } = useTranslation();
  const heroByCategoryId = useCategoryStore((state) => state.heroByCategoryId);
  const heroNames = useCategoryStore((state) => state.heroNames);
  const pathsByModel = useCategoryStore((state) => state.pathsByModel);
  const taxonomyContext = useMemo(() => ({ heroByCategoryId, heroNames, pathsByModel }), [heroByCategoryId, heroNames, pathsByModel]);
  const tagScope = useAppStore(state => getInstallationScope(state.settings));
  const revealNsfwOnHover = useAppStore(state => state.settings?.revealNsfwOnHover ?? false);
  const customTags = useInstalledTagsStore(state => tagScope ? state.byScope[tagScope] ?? EMPTY_CUSTOM_TAGS : EMPTY_CUSTOM_TAGS);
  const tagOrder = useInstalledTagsStore(state => tagScope ? state.orderByScope[tagScope] ?? EMPTY_TAG_ORDER : EMPTY_TAG_ORDER);
  const variants = props.group?.variants;
  const cardTaxonomy = useMemo(() => {
    const members = variants ?? [props.mod];
    const assignedCustomTags = customTagsForMods(customTags, members);
    const baseTaxonomy = getInstalledGroupTaxonomy(props.mod, members, taxonomyContext);
    const cardTags = sortInstalledTags([
      ...assignedCustomTags.sort((a, b) => a.name.localeCompare(b.name)).map(tag => ({ key: `custom:${tag.id}`, label: tag.name })),
      ...baseTaxonomy.tags.map(label => ({ key: `tag:${label.toLowerCase()}`, label })),
    ], tagOrder);
    return { ...baseTaxonomy, tags: [...new Set(cardTags.map(tag => tag.label))] };
  }, [props.mod, variants, taxonomyContext, customTags, tagOrder]);
  return (
    <ModCardCore
      {...props}
      t={props.t ?? t}
      cardTaxonomy={props.cardTaxonomy ?? cardTaxonomy}
      tagScope={props.tagScope !== undefined ? props.tagScope : tagScope}
      revealNsfwOnHover={props.revealNsfwOnHover !== undefined ? props.revealNsfwOnHover : revealNsfwOnHover}
    />
  );
}

export const ModCard = memo(function ModCard(props: ModCardProps) {
  if (props.t && props.cardTaxonomy && props.tagScope !== undefined && props.revealNsfwOnHover !== undefined) {
    return (
      <ModCardCore
        {...props}
        t={props.t}
        cardTaxonomy={props.cardTaxonomy}
        tagScope={props.tagScope}
        revealNsfwOnHover={props.revealNsfwOnHover}
      />
    );
  }
  return <ModCardStandalone {...props} />;
});
