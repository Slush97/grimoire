import { lazy, memo, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { isModLoadedInGame, isReorderBlocked } from '../lib/modLocks';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { createPortal } from 'react-dom';
import InstalledSkinPreview from '../components/installed/InstalledSkinPreview';
import { FloatingPanelArea } from '../components/common/FloatingPanelArea';
import { installedDoorStuckTarget, installedHeroPreviewTarget } from '../lib/installedSkinTarget';
import { pinInstalledPreview } from '../lib/installedPreviewPin';
import { installedPropTarget } from '../lib/installedPropPreview';
import { installedMotionTarget } from '../lib/installedMotionPreview';
import { restoreMovementFxDraft } from '../lib/foundryDrafts';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Package,
  Loader2,
  Settings,
  AlertTriangle,
  FolderOpen,
  FilePlus,
  X,
  Search,
  Download,
  CheckSquare,
  Beaker,
  ArrowDownAZ,
} from 'lucide-react';
import { useNavigate, useLocation, type NavigateFunction } from 'react-router-dom';
import { showToast } from '../stores/toastStore';
import { useAppStore, type BrowseArtistRef } from '../stores/appStore';
import { useModUpdatesStore } from '../stores/modUpdatesStore';
import { componentUpdate, useComplockStore } from '../stores/complockStore';
import ComplockCollection from '../components/installed/ComplockCollection';
import { collectComplockEntries, isComplockEntry } from '../components/installed/complockEntries';
import { useModUpdateCheckStore } from '../stores/modUpdateCheckStore';
import { useCategoryStore } from '../stores/categoryStore';
import { categoryModelForSection } from '../lib/categoryPaths';
import { defaultInstalledTagOrder, installedTagChangesForVariants, type InstalledTaxonomyContext } from '../lib/installedCardTaxonomy';
import { getActiveDeadlockPath, getInstallationScope, shouldBlurNsfw } from '../lib/appSettings';
import { openModsFolder, getModDetails, downloadMod, createSnapshot, detectUnknownModFilters, detectUnknownModCacheBulk, cancelUnknownModDetection, onUnknownModDetectionProgress, applyUnknownModMatch, applyUnknownCustomMod, associateUnknownMod, mergeMods, unmergeMod, extractMergeSource, addMergeSources, replaceMergeSources, setModIgnoreUpdates, imprintAllInstalled, onImprintAllInstalledProgress, imprintPreflight, launchModded } from '../lib/api';
import type { UnmergeModResult, ImportCustomModArgs, ImportCustomModResult } from '../lib/api';
import type { ModConflict } from '../lib/api';
import type { Mod, UnknownModDetectionProgress, UnknownModFilterGuess, MergedModSource, MergeSourceReplacement, AssociateUnknownModArgs } from '../types/mod';
import type { GameBananaModDetails, GameBananaItemRef, GameBananaFile, GameBananaRemoval } from '../types/gamebanana';
import {
  mergeSourceModIds,
  planMergeSourceUpdates,
  type MergeSourceUpdateOutcome,
  type MergeSourceUpdateSkip,
} from '../lib/mergeSourceUpdate';
import { useInstalledRequirements } from '../components/requirements/useInstalledRequirements';
import ImportSourceMenu from '../components/interchange/ImportSourceMenu';

// Closed modals are lazy-loaded so the initial Installed route bundle stays lean.
const ModDetailsModal = lazy(() => import('../components/ModDetailsModal'));
const ExportModal = lazy(() => import('../components/interchange/ExportModal'));
const VariantPickerModal = lazy(() => import('../components/VariantPickerModal'));
const ModUpdatesModal = lazy(() => import('../components/installed/ModUpdatesModal'));
const ImportCustomModsModal = lazy(() => import('../components/ImportCustomModsModal'));
const MergeModsModal = lazy(() => import('../components/MergeModsModal'));
const MergedContentsModal = lazy(() => import('../components/MergedContentsModal'));
const ManageModListsModal = lazy(() =>
  import('../components/installed/ManageModListsModal').then((m) => ({ default: m.ManageModListsModal }))
);
const LockerOverridesModal = lazy(() =>
  import('../components/LockerOverridesModal').then((m) => ({ default: m.LockerOverridesModal }))
);
const MakeCustomModModal = lazy(() =>
  import('../components/installed/MakeCustomModModal').then((m) => ({ default: m.MakeCustomModModal }))
);
const UnknownFilterGuessModal = lazy(() =>
  import('../components/installed/unknown/UnknownFixModals').then((m) => ({ default: m.UnknownFilterGuessModal }))
);
const BulkUnknownFixModal = lazy(() =>
  import('../components/installed/unknown/UnknownFixModals').then((m) => ({ default: m.BulkUnknownFixModal }))
);
const ImprintModal = lazy(() =>
  import('../components/installed/imprint/ImprintModal').then((m) => ({ default: m.ImprintModal }))
);
const ImprintDetailsModal = lazy(() =>
  import('../components/installed/imprint/ImprintDetailsModal').then((m) => ({ default: m.ImprintDetailsModal }))
);
import { deriveModNameFromPath } from '../lib/customModImport';
import { useBackdropDismiss } from '../components/common/useBackdropDismiss';
import { modLoadOrder } from '../lib/lockerUtils';
import {
  canJoinLocalVariantGroup,
  canGroupMod,
  localVariantSelectionEligibility,
} from '../lib/localVariantEligibility';
import { useStableCallback } from '../lib/useStableCallback';
import {
  STABLE_KEY_PREFERENCES_MIGRATED_EVENT,
  type StableKeyPreferencesMigratedDetail,
} from '../lib/stableKeyMigration';
import { isDownloadRequestPending, releaseDownloadRequest, requestDownload, usePendingDownloadCompletions } from '../lib/downloadActivity';
import { classifyModFiles } from '../lib/updateFileMatch';
import { decideFileDownload, groupModUpdates, modUpdateGroup, replaceableFilesFor, summarizeUpdateScope } from '../lib/updateActions';
import { installsOutsideMerge, mergeSourceInstalls } from '../lib/updateCheck';
import { updateCheckCache } from '../lib/updateCheckCache';
import { useConflictsStore } from '../stores/conflictsStore';
import { countLockerOverrides, useLockerOverviewStore } from '../stores/lockerOverviewStore';
import {
  getCachedEntryKeys,
  getCachedInstalledTagOrder,
  getCachedUnfilteredVisibleEntries,
  getInstalledLibraryIndex,
  isPriorityMod,
  matchesInstalledSourceFilter,
  type PrecomputedCardTaxonomy,
  type PrecomputedDoorStuckTarget,
} from '../components/installed/installedLibraryIndex';
import { shouldHideQuickDelete } from '../components/installed/installedWindowing';
import { sameEntryCardProps } from '../components/installed/sameEntryCardProps';
import { entryCardShell } from '../components/installed/entryCardShell';
import { isModCardDragTarget } from '../components/installed/cardDragSurface';
import { useInstalledScrollActivity } from '../components/installed/useInstalledScrollActivity';
import { InstalledVirtualGrid } from '../components/installed/InstalledVirtualGrid';
import { useInstalledScrollRestoration } from '../components/installed/useInstalledScrollRestoration';
import { useInstalledEntryReveal } from '../components/installed/useInstalledEntryReveal';
import { useInstalledModSwap } from '../components/installed/useInstalledModSwap';
import { modRestoreKey } from '../lib/soloRestore';
import { buildCachedModDetails, canUseCachedModDetails } from '../lib/cachedModDetails';
import {
  createDisabledEntryComparator,
  modPreferenceKey,
  readStoredDisabledOrder,
  useModFavorites,
  writeStoredDisabledOrder,
} from '../lib/disabledModPrefs';
import {
  type ModList,
  addListMembership,
  buildListMembershipIndex,
  countLiveMembers,
  createList,
  deleteList,
  readStoredModLists,
  renameList,
  reorderList,
  setListIcon,
  setListMembership,
  moveListMembership,
  positionListKey,
  toggleListMembership,
  writeStoredModLists,
} from '../lib/modLists';
import { CreateModListModal } from '../components/installed/ModListMenu';
import { InstalledProfilesMenu } from '../components/installed/InstalledProfilesMenu';
import { Button } from '../components/common/ui';
import type { InstalledWindowView as ViewMode } from '../components/installed/installedWindowing';
import { EmptyState, ConfirmModal } from '../components/common/PageComponents';
import { InstalledSection } from '../components/installed/InstalledSection';
import { InstalledListGroups } from '../components/installed/InstalledListGroups';
import { InstalledSelectionToolbar } from '../components/installed/InstalledSelectionToolbar';
import { buildInstalledListGroups, listSelectionEntries, visibleListOccurrences, readInstalledListPreferences, writeInstalledListPreferences, UNLISTED_GROUP_ID, type InstalledListView } from '../lib/installedListGroups';
import { useInstalledSelection } from '../components/installed/useInstalledSelection';
import { entrySelectionIds, visibleSelectionEntries } from '../components/installed/selection';
import { useShiftKey } from '../components/installed/useShiftKey';
import { InstalledFilterMenu } from '../components/installed/InstalledFilterMenu';
import { sortInstalledEntries, type InstalledSortMode } from '../lib/installedSort';
import { EMPTY_CUSTOM_TAGS, EMPTY_TAG_ORDER, useInstalledTagsStore } from '../stores/installedTagsStore';
import { InstalledOptionsMenu } from '../components/installed/InstalledOptionsMenu';
import { InstalledIssuesButton, InstalledIssuesModal } from '../components/installed/InstalledIssuesModal';
import { useInstalledIssuesStore } from '../stores/installedIssuesStore';
import { ModCard } from '../components/installed/ModCard';
import { EMPTY_LIST_IDS } from '../components/installed/emptyIds';
import { DeleteModsModal, type DeleteModsTarget } from '../components/installed/DeleteModsModal';
import { ModBackupDeletePrompt } from '../components/installed/ModBackupsSubmenu';
import type { FoundUnknownMatch } from '../components/installed/unknown/foundMatch';
import type { ImprintModalState } from '../components/installed/imprint/ImprintModal';
import { InstalledSkeleton } from '../components/installed/InstalledSkeleton';
import { type ModEntry, type EntrySwapTarget, isEntryEnabled, isEntryPriority, clampPriorityBandIndex, spliceDraggedGroupOrder, entryName, entryPrimaryMod, entryDetailsAnchor, entryIsLocal, entryRemoval, entryHeroNames, entryTags, flattenEntries, entryRepresentativeId, entryDisabledPreferenceKey } from '../lib/modEntries';

const installedToolbarIconClass = 'inline-flex h-[38px] w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-sm border border-border bg-bg-secondary text-text-primary transition-colors hover:bg-bg-tertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50';

const UNKNOWN_FIND_QUEUE_CONCURRENCY = 1;
const UNKNOWN_FIND_QUEUE_PAUSE_MS = 35;

function pauseUnknownFindQueue(ms = 0): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function unknownModCacheKey(mod: Pick<Mod, 'id' | 'fileName' | 'size' | 'installedAt' | 'sha256'>): string {
  return [mod.id, mod.fileName, mod.size, mod.installedAt, mod.sha256 ?? ''].join('|');
}

function sameUnknownCache(
  left: Record<string, UnknownModFilterGuess>,
  right: Record<string, UnknownModFilterGuess>
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return leftKeys.length === rightKeys.length && leftKeys.every((key) => left[key] === right[key]);
}

function clearUnknownCacheForMod(
  cache: Record<string, UnknownModFilterGuess>,
  mod: Mod
): Record<string, UnknownModFilterGuess> {
  const next = { ...cache };
  delete next[unknownModCacheKey(mod)];
  delete next[mod.id];
  return next;
}

type ReorderPosition = 'before' | 'after';
type DragSection = 'enabled' | 'disabled';
type DragDraftOrder = {
  section: DragSection;
  keys: string[];
} | null;

const DROP_STATE_RESET_DELAY_MS = 160;

/** Electron prefixes ipcRenderer.invoke rejections with the channel name;
 *  strip it so toasts show only the main-process message. */
function toastErrorMessage(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  return detail.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

/**
 * Sortable grid item: useSortable wrapper + the memoized card, merged into a
 * single memo boundary. Keeping useSortable inside the memo matters: with the
 * hook in an unmemoized wrapper, every page-level re-render re-ran it for
 * every entry (~70-80ms across a full library) even when all the cards
 * skipped. Drag updates still get through because dnd-kit delivers them via
 * context, which bypasses memo.
 */
const SortableEntryCard = memo(function SortableEntryCard({
  sortableDisabled,
  renderContent = true,
  ...cardProps
}: { sortableDisabled: boolean; renderContent?: boolean } & InstalledEntryCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: cardProps.entry.key, disabled: sortableDisabled });

  const shell = entryCardShell();
  const style: CSSProperties = {
    ...shell.style,
    ...(!renderContent ? { height: '100%' } : {}),
    transform: sortableDisabled ? undefined : CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.32 : undefined,
    zIndex: isDragging ? 1 : undefined,
  };

  return (
    <div
      ref={setNodeRef}
      data-installed-entry-key={cardProps.entry.key}
      aria-hidden={!renderContent || undefined}
      className={`${shell.className} ${sortableDisabled ? '' : 'cursor-grab active:cursor-grabbing'}`}
      style={style}
      {...(sortableDisabled ? {} : attributes)}
      {...(sortableDisabled ? {} : listeners)}
      onPointerDown={sortableDisabled ? undefined : (event) => {
        if (isModCardDragTarget(event.target, event.currentTarget)) listeners?.onPointerDown?.(event);
      }}
    >
      {renderContent && <InstalledEntryCard {...cardProps} />}
    </div>
  );
}, sameEntryCardProps);

/** Lists-view grid item: the same shell as SortableEntryCard, without dnd-kit. */
const StaticEntryCard = memo(function StaticEntryCard(cardProps: InstalledEntryCardProps) {
  return (
    <div data-installed-entry-key={cardProps.entry.key} {...entryCardShell()}>
      <InstalledEntryCard {...cardProps} />
    </div>
  );
}, sameEntryCardProps);

// Stable fallback for cards with no conflicts; a fresh [] per render would
// defeat InstalledEntryCard's memo on every page-level state change.
const EMPTY_CONFLICTS: ModConflict[] = [];
interface InstalledEntryCardProps {
  entry: ModEntry;
  viewMode: ViewMode;
  hideNsfwPreviews: boolean;
  soundVolume: number;
  groupClickOpensDetails: boolean;
  conflicts: ModConflict[];
  updateAvailable: boolean;
  removal: GameBananaRemoval | undefined;
  staleSourceCount: number;
  updatableSourceCount: number;
  fixingUnknown: boolean;
  loadPosition: number | undefined;
  loadCount: number;
  selectMode: boolean;
  shiftHeld: boolean;
  selected: boolean;
  soloBusy: boolean;
  favorite: boolean;
  onOpenDetails: (mod: Mod) => void;
  onViewAuthor: (mod: Mod) => void;
  /** Opens the variant picker for a group, by its shared grouping key. */
  onOpenPicker: (groupKey: string) => void;
  /** Opens the GameBanana details for a group, anchored like details navigation. */
  onOpenGroupDetails: (entry: ModEntry) => void;
  onToggle: (entry: ModEntry) => Promise<boolean>;
  swapTargets?: readonly EntrySwapTarget[];
  onSwap: (entry: ModEntry, outgoingEntryKey: string) => Promise<void>;
  onSoloLaunch: (entry: ModEntry) => void;
  onDelete: (entry: ModEntry) => void;
  /** Open the add-variants import dialog for an entry. */
  onAddVariant: (entry: ModEntry) => void;
  /** Open the imprint details modal for a mod whose wire `imprinted` flag is
   *  true. Externally-imprinted files without the local flag simply do not get
   *  the menu entry: the flag is the cheap client hint, and the modal's empty
   *  state covers a stale flag. */
  onViewImprint: (mod: Mod) => void;
  onSetTags: (entry: ModEntry, tags: Mod['tagOverrides'] | null) => Promise<void>;
  /** Move an entry into or out of the citadel/grimoire priority root. */
  onSetPriority?: (entry: ModEntry, priority: boolean) => Promise<void>;
  onFixUnknown: (mod: Mod) => void;
  onCommitPriority?: (modId: string, newPosition: number) => Promise<void>;
  onUnmerge: (mod: Mod) => void;
  onCopyShareCode: (mod: Mod) => void;
  /** Selection key when the same entry renders more than once (Lists view);
   *  undefined means entry.key. Passed as data, not baked into a per-card
   *  onSelectToggle closure, so the memo holds. */
  occurrenceKey: string | undefined;
  onSelectToggle: (entry: ModEntry, shiftKey: boolean, occurrenceKey: string | undefined) => void;
  onToggleFavorite: (entry: ModEntry) => void;
  /** All user lists, for the card's "Add to list" submenu. */
  lists: readonly ModList[];
  /** Ids of the lists this entry belongs to (EMPTY_LIST_IDS when none). */
  listIds: readonly string[];
  onToggleList: (entry: ModEntry, listId: string) => void;
  onCreateList: (entry: ModEntry) => void;
  /** Optional page-level precomputed values to eliminate per-card hook & taxonomy work. */
  t?: TFunction;
  navigate?: NavigateFunction;
  doorStuckEnabled?: boolean;
  tagScope?: string | null;
  revealNsfwOnHover?: boolean;
  cardTaxonomy?: PrecomputedCardTaxonomy;
  doorStuckTarget?: PrecomputedDoorStuckTarget;
  previewKeys?: readonly string[];
  hideQuickDelete?: boolean;
}

/**
 * Memoized per-entry bridge between the page and ModCard. The page passes
 * entry-level handlers with stable identities (useStableCallback) plus
 * primitive or stable-reference data props, so page-level state changes
 * (conflict refresh, update flags, select mode, locker override count) only
 * re-render the cards whose props actually changed instead of all of them.
 * The thin per-card closures ModCard wants are rebuilt here, inside the memo
 * boundary, where they are cheap.
 */
interface InstalledEntryCardCoreProps extends InstalledEntryCardProps {
  t: TFunction;
  navigate: NavigateFunction;
  doorStuckEnabled: boolean;
  tagScope: string | null;
  revealNsfwOnHover: boolean;
  cardTaxonomy?: PrecomputedCardTaxonomy;
  doorStuckTarget: PrecomputedDoorStuckTarget;
  previewKeys: readonly string[];
}

function InstalledEntryCardCore({
  entry,
  viewMode,
  hideNsfwPreviews,
  soundVolume,
  groupClickOpensDetails,
  conflicts,
  updateAvailable,
  removal,
  staleSourceCount,
  updatableSourceCount,
  fixingUnknown,
  loadPosition,
  loadCount,
  selectMode,
  shiftHeld,
  selected,
  soloBusy,
  favorite,
  onOpenDetails,
  onViewAuthor,
  onOpenPicker,
  onOpenGroupDetails,
  onToggle,
  swapTargets,
  onSwap,
  onSoloLaunch,
  onDelete,
  onAddVariant,
  onViewImprint,
  onSetTags,
  onSetPriority,
  onFixUnknown,
  onCommitPriority,
  onUnmerge,
  onCopyShareCode,
  occurrenceKey,
  onSelectToggle,
  onToggleFavorite,
  lists,
  listIds,
  onToggleList,
  onCreateList,
  t,
  navigate,
  doorStuckEnabled,
  tagScope,
  revealNsfwOnHover,
  cardTaxonomy,
  doorStuckTarget: target,
  previewKeys,
  hideQuickDelete,
}: InstalledEntryCardCoreProps) {
  const previewMod = entry.kind === 'single' ? entry.mod : entry.enabledVariants[0] ?? entry.primary;
  const previewKey = previewKeys.includes(previewMod.metaKey) ? previewMod.metaKey : previewKeys[0] ?? previewMod.metaKey;
  const pinPreview = previewKeys.length ? () => pinInstalledPreview([...previewKeys], previewKey) : undefined;
  const openDoorStuck = doorStuckEnabled && target ? () => {
    if ('kind' in target && target.kind === 'movement') {
      const settings = useAppStore.getState().settings;
      const scope = settings?.devMode && settings.devDeadlockPath ? settings.devDeadlockPath : settings?.deadlockPath ?? '';
      if (!restoreMovementFxDraft(localStorage, scope, target.choice)) {
        showToast(t('foundry.draft.failed'), { tone: 'error' });
        return;
      }
    }
    navigate('/foundry', { state: target });
  } : undefined;
  if (entry.kind === 'single') {
    const mod = entry.mod;
    return (
      <ModCard
        mod={mod}
        t={t}
        cardTaxonomy={cardTaxonomy}
        tagScope={tagScope}
        revealNsfwOnHover={revealNsfwOnHover}
        hideQuickDelete={hideQuickDelete}
        onOpenDoorStuck={openDoorStuck}
        previewKeys={previewKeys}
        onPinPreview={pinPreview}
        viewMode={viewMode}
        hideNsfwPreviews={hideNsfwPreviews}
        conflicts={conflicts}
        soundVolume={soundVolume}
        updateAvailable={updateAvailable}
        removal={removal}
        staleSourceCount={staleSourceCount}
        updatableSourceCount={updatableSourceCount}
        entryKey={entry.key}
        onOpenDetails={() => onOpenDetails(mod)}
        opensPicker={canJoinLocalVariantGroup(mod)}
        onViewModPage={canJoinLocalVariantGroup(mod) && mod.gameBananaId ? () => onOpenGroupDetails(entry) : undefined}
        onViewAuthor={mod.gameBananaId ? () => onViewAuthor(mod) : undefined}
        onToggle={() => onToggle(entry)}
        swapTargets={swapTargets}
        onSwap={key => onSwap(entry, key)}
        onSoloLaunch={() => onSoloLaunch(entry)}
        soloBusy={soloBusy}
        onDelete={() => onDelete(entry)}
        // A local mod can adopt variants: the first add mints the group. A
        // merged VPK is excluded, like it is from the GameBanana link flow.
        onAddVariant={canGroupMod(mod) ? () => onAddVariant(entry) : undefined}
        onViewImprint={mod.imprinted ? () => onViewImprint(mod) : undefined}
        onSetTags={tags => onSetTags(entry, tags)}
        onSetPriority={onSetPriority ? (priority) => onSetPriority(entry, priority) : undefined}
        onFixUnknown={
          // Any local (unlinked, non-merged) mod can search GameBanana and
          // link, not just ones flagged "unknown": naming a local mod via
          // Edit Local clears isUnknown but it still has no GameBanana source.
          entryIsLocal(entry) &&
          !mod.merged &&
          !(typeof mod.gameBananaId === 'number' && mod.gameBananaId > 0)
            ? () => onFixUnknown(mod)
            : undefined
        }
        fixingUnknown={fixingUnknown}
        loadPosition={loadPosition}
        loadCount={loadCount}
        onCommitPriority={onCommitPriority ? (p) => onCommitPriority(mod.id, p) : undefined}
        onUnmerge={mod.merged ? () => onUnmerge(mod) : undefined}
        onCopyShareCode={mod.merged ? () => onCopyShareCode(mod) : undefined}
        selectMode={selectMode}
        shiftHeld={shiftHeld}
        selected={selected}
        onSelectToggle={(event) => onSelectToggle(entry, event.shiftKey, occurrenceKey)}
        favorite={favorite}
        // Settable in both sections: starring while enabled pre-pins the entry
        // for the moment it later gets disabled. On an enabled card the star is
        // a marker only, it never reorders the (load-order) enabled section.
        onToggleFavorite={() => onToggleFavorite(entry)}
        lists={lists}
        listIds={listIds}
        onToggleList={(listId) => onToggleList(entry, listId)}
        onCreateList={() => onCreateList(entry)}
      />
    );
  }
  // Group entry. Stand-in `mod` is the primary so the card visuals look
  // right; the `group` prop tells ModCard to swap filename for file
  // selection metadata and offer the file picker in the card menu. A click
  // opens the picker, or the GameBanana page when the setting is on. A local
  // group's primary can carry GameBanana metadata, so the group key decides.
  const hasDetailsPage = !entryIsLocal(entry) && !!entry.gameBananaId;
  const groupOpensPicker = !(groupClickOpensDetails && hasDetailsPage);
  const safetyTarget = entry.variants.find(v => v.safety?.report.verdict === 'blocked' || v.safety?.report.verdict === 'incomplete')
    ?? entry.variants.find(v => v.safety?.report.verdict === 'requires-trust' && !v.safety.trusted)
    ?? entry.variants.find(v => v.safety?.report.verdict === 'requires-trust');
  const outdatedVariant = entry.enabledVariants.find(v => v.outdatedVdata) ?? entry.variants.find(v => v.outdatedVdata);
  return (
    <ModCard
      t={t}
      cardTaxonomy={cardTaxonomy}
      tagScope={tagScope}
      revealNsfwOnHover={revealNsfwOnHover}
      hideQuickDelete={hideQuickDelete}
      onOpenDoorStuck={openDoorStuck}
      previewMetaKey={previewKey}
      previewKeys={previewKeys}
      onPinPreview={pinPreview}
      mod={{
        ...entry.primary,
        priority: (entry.active ?? entry.primary).priority,
        priorityMod: isEntryPriority(entry),
        safetyTarget,
        crashModIds: entry.variants.map(variant => variant.id),
        outdatedVdata: outdatedVariant?.outdatedVdata,
        outdatedVdataEnabled: !!outdatedVariant?.enabled,
        staleModels: entry.variants.flatMap(v => v.staleModels ?? []),
        // Group's overall enable state is "one or more files enabled", not
        // the primary's individual flag (matches sort + section choice).
        enabled: entry.enabledVariants.length > 0,
        // Card meta shows total size across the grouped files.
        size: entry.totalSize,
        nsfw: entry.variants.some(variant => variant.hasLocalGallery) ? entry.variants.some(variant => variant.nsfw) : entry.primary.nsfw,
        installedAt: entry.variants.reduce(
          (latest, v) => (v.installedAt > latest ? v.installedAt : latest),
          entry.primary.installedAt
        ),
      }}
      viewMode={viewMode}
      hideNsfwPreviews={hideNsfwPreviews}
      conflicts={conflicts}
      soundVolume={soundVolume}
      updateAvailable={updateAvailable}
      removal={removal}
      entryKey={entry.key}
      onOpenDetails={groupOpensPicker ? () => onOpenPicker(entry.groupKey) : () => onOpenGroupDetails(entry)}
      onViewModPage={entryIsLocal(entry) && entry.gameBananaId ? () => onOpenGroupDetails(entry) : undefined}
      onViewAuthor={entry.gameBananaId ? () => onViewAuthor(entry.primary) : undefined}
      // Imprints are per file; a group card shows the primary's imprint.
      onViewImprint={entry.primary.imprinted ? () => onViewImprint(entry.primary) : undefined}
      onToggle={() => onToggle(entry)}
      swapTargets={swapTargets}
      onSwap={key => onSwap(entry, key)}
      onSoloLaunch={() => onSoloLaunch(entry)}
      soloBusy={soloBusy}
      onDelete={() => onDelete(entry)}
      onAddVariant={
        entry.variants.every(canGroupMod)
          ? () => onAddVariant(entry)
          : undefined
      }
      onSetTags={tags => onSetTags(entry, tags)}
      onSetPriority={onSetPriority ? (priority) => onSetPriority(entry, priority) : undefined}
      loadPosition={loadPosition}
      loadCount={loadCount}
      onCommitPriority={onCommitPriority ? (p) => onCommitPriority((entry.active ?? entry.primary).id, p) : undefined}
      selectMode={selectMode}
      shiftHeld={shiftHeld}
      selected={selected}
      onSelectToggle={(event) => onSelectToggle(entry, event.shiftKey, occurrenceKey)}
      favorite={favorite}
      onToggleFavorite={() => onToggleFavorite(entry)}
      // A group shares one preference key with its variants, so filing the card
      // files the whole submission. That matches how the star already behaves.
      lists={lists}
      listIds={listIds}
      onToggleList={(listId) => onToggleList(entry, listId)}
      onCreateList={() => onCreateList(entry)}
      group={{
        variants: entry.variants,
        variantCount: entry.variants.length,
        // Display friendly names for enabled files when possible.
        enabledCount: entry.enabledVariants.length,
        enabledLabels: entry.enabledVariants.map((variant) =>
          variant.variantLabel ??
          variant.fileDescription ??
          variant.sourceFileName ??
          variant.fileName
        ),
        onOpenPicker: () => onOpenPicker(entry.groupKey),
        onViewDetails: hasDetailsPage ? () => onOpenGroupDetails(entry) : undefined,
        opensPicker: groupOpensPicker,
      }}
    />
  );
}

function InstalledEntryCardStandalone(props: InstalledEntryCardProps) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const doorStuckEnabled = useAppStore(state => !!state.settings?.experimentalFoundry);
  const tagScope = useAppStore(state => getInstallationScope(state.settings));
  const revealNsfwOnHover = useAppStore(state => state.settings?.revealNsfwOnHover ?? false);
  const taxonomyContext = useCategoryStore(useShallow(state => ({
    heroByCategoryId: state.heroByCategoryId, heroNames: state.heroNames, pathsByModel: state.pathsByModel,
  })));
  const previewMod = props.entry.kind === 'single' ? props.entry.mod : props.entry.enabledVariants[0] ?? props.entry.primary;
  const target = installedDoorStuckTarget(previewMod, taxonomyContext);
  const previewKeys = useMemo(() => (props.entry.kind === 'single' ? [props.entry.mod] : props.entry.variants)
    .filter(variant => installedMotionTarget(variant) || installedHeroPreviewTarget(variant, taxonomyContext) || installedPropTarget(variant))
    .map(variant => variant.metaKey), [props.entry, taxonomyContext]);
  return (
    <InstalledEntryCardCore
      {...props}
      t={props.t ?? t}
      navigate={props.navigate ?? navigate}
      doorStuckEnabled={props.doorStuckEnabled ?? doorStuckEnabled}
      tagScope={props.tagScope !== undefined ? props.tagScope : tagScope}
      revealNsfwOnHover={props.revealNsfwOnHover ?? revealNsfwOnHover}
      doorStuckTarget={props.doorStuckTarget !== undefined ? props.doorStuckTarget : target}
      previewKeys={props.previewKeys ?? previewKeys}
    />
  );
}

export const InstalledEntryCard = memo(function InstalledEntryCard(props: InstalledEntryCardProps) {
  if (
    props.t &&
    props.navigate &&
    props.doorStuckEnabled !== undefined &&
    props.tagScope !== undefined &&
    props.revealNsfwOnHover !== undefined &&
    props.cardTaxonomy &&
    props.doorStuckTarget !== undefined &&
    props.previewKeys !== undefined
  ) {
    return (
      <InstalledEntryCardCore
        {...props}
        t={props.t}
        navigate={props.navigate}
        doorStuckEnabled={props.doorStuckEnabled}
        tagScope={props.tagScope}
        revealNsfwOnHover={props.revealNsfwOnHover}
        cardTaxonomy={props.cardTaxonomy}
        doorStuckTarget={props.doorStuckTarget}
        previewKeys={props.previewKeys}
      />
    );
  }
  return <InstalledEntryCardStandalone {...props} />;
}, sameEntryCardProps);

function previewEntriesForDrag(
  entries: ModEntry[],
  section: DragSection,
  draft: { section: DragSection; keys: string[] } | null
): ModEntry[] {
  if (draft?.section !== section) return entries;
  return orderEntriesByKeys(entries, draft.keys);
}

function orderEntriesByKeys(entries: ModEntry[], keys: string[]): ModEntry[] {
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const ordered = keys
    .map((key) => byKey.get(key))
    .filter((entry): entry is ModEntry => !!entry);
  const seen = new Set(ordered.map((entry) => entry.key));
  const missing = entries.filter((entry) => !seen.has(entry.key));
  return [...ordered, ...missing];
}

let installedPageScrollTop = 0;

const CARD_SIZE_MIN = 220;
const CARD_SIZE_BASE = 118;
const CARD_SIZE_VW = 7;
const CARD_SIZE_VH = 3;
const CARD_SIZE_MAX = 300;
const CARD_SIZE_MULTIPLIER_MIN = 0.8;
const CARD_SIZE_MULTIPLIER_MAX = 2;
const CARD_SIZE_MULTIPLIER_DEFAULT = 1;
const CARD_SIZE_MULTIPLIER_STEP = 0.1;
// Below this multiplier the grid drops to the dense "compact" card (shorter
// media frame, fewer chips, single-line tags). The size slider doesn't expose a
// separate compact toggle: dragging toward the small end past this cutoff flips
// the treatment, same as the old px threshold did before the slider became a
// responsive multiplier.
const CARD_SIZE_COMPACT_MULTIPLIER = 0.95;
const INSTALLED_CARD_SIZE_MULTIPLIER_KEY = 'installedCardSizeMultiplier';

function clampCardSizeMultiplier(value: number): number {
  return Math.min(CARD_SIZE_MULTIPLIER_MAX, Math.max(CARD_SIZE_MULTIPLIER_MIN, value));
}

function readInstalledCardSizeMultiplier(): number {
  const raw = localStorage.getItem(INSTALLED_CARD_SIZE_MULTIPLIER_KEY);
  if (raw == null || raw === '') return CARD_SIZE_MULTIPLIER_DEFAULT;
  const stored = Number(raw);
  return Number.isFinite(stored) ? clampCardSizeMultiplier(stored) : CARD_SIZE_MULTIPLIER_DEFAULT;
}

function getCardSizeCss(multiplier: number): string {
  const nextMultiplier = clampCardSizeMultiplier(multiplier);
  return `clamp(${CARD_SIZE_MIN * nextMultiplier}px, calc(${CARD_SIZE_BASE * nextMultiplier}px + ${CARD_SIZE_VW * nextMultiplier}vw + ${CARD_SIZE_VH * nextMultiplier}vh), ${CARD_SIZE_MAX * nextMultiplier}px)`;
}

function getCardSizeGridStyle(multiplier: number): CSSProperties {
  return {
    '--card-size': getCardSizeCss(multiplier),
    gridTemplateColumns: 'repeat(auto-fill, minmax(var(--card-size), 1fr))',
  } as CSSProperties;
}

const EMPTY_LIST_GROUPS: ReturnType<typeof buildInstalledListGroups> = [];
const EMPTY_ENTRY_LIST_IDS_MAP = new Map<string, string[]>();
const EMPTY_LIST_COUNTS_MAP = new Map<string, number>();
const EMPTY_ENTRY_CONFLICTS_MAP = new Map<string, ModConflict[]>();

export default function Installed() {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  return <FloatingPanelArea viewport={viewport} topBoundary={toolbar}>
    <InstalledPage viewport={viewport} viewportRef={setViewport} toolbarRef={setToolbar} />
  </FloatingPanelArea>;
}

const InstalledPage = memo(function InstalledPage({ viewport, viewportRef, toolbarRef }: {
  viewport: HTMLDivElement | null;
  viewportRef: RefCallback<HTMLDivElement>;
  toolbarRef: RefCallback<HTMLDivElement>;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const loadedGameModIds = useAppStore((state) => state.loadedGameModIds);
  const {
    settings,
    mods,
    modsLoading,
    modsError,
    modsNotice,
    clearModsNotice,
    soloRestore,
    soloMod,
    restoreSoloMods,
    clearSoloRestore,
    loadSettings,
    loadMods,
    toggleMod,
    deleteMod,
    reorderMods,
    reorderPriorityMods,
    setModsPriorityFolder,
    editLocalMod,
    setLocalVariantGroup,
    setVariantLabel,
    importCustomMods,
    soundVolume,
    setInstalledScrollTop,
    setBrowseUi,
  } = useAppStore(useShallow((state) => ({
    settings: state.settings,
    mods: state.mods,
    modsLoading: state.modsLoading,
    modsError: state.modsError,
    modsNotice: state.modsNotice,
    clearModsNotice: state.clearModsNotice,
    soloRestore: state.soloRestore,
    soloMod: state.soloMod,
    restoreSoloMods: state.restoreSoloMods,
    clearSoloRestore: state.clearSoloRestore,
    loadSettings: state.loadSettings,
    loadMods: state.loadMods,
    toggleMod: state.toggleMod,
    deleteMod: state.deleteMod,
    reorderMods: state.reorderMods,
    reorderPriorityMods: state.reorderPriorityMods,
    setModsPriorityFolder: state.setModsPriorityFolder,
    editLocalMod: state.editLocalMod,
    setLocalVariantGroup: state.setLocalVariantGroup,
    setModLockerHero: state.setModLockerHero,
    setModGlobalType: state.setModGlobalType,
    setVariantLabel: state.setVariantLabel,
    importCustomMods: state.importCustomMods,
    soundVolume: state.soundVolume,
    setInstalledScrollTop: state.setInstalledScrollTop,
    setBrowseUi: state.setBrowseUi,
  })));
  const activeDeadlockPath = getActiveDeadlockPath(settings);
  const tagScope = getInstallationScope(settings);
  const customTags = useInstalledTagsStore(state => tagScope ? state.byScope[tagScope] ?? EMPTY_CUSTOM_TAGS : EMPTY_CUSTOM_TAGS);
  const savedTagOrder = useInstalledTagsStore(state => tagScope ? state.orderByScope[tagScope] ?? EMPTY_TAG_ORDER : EMPTY_TAG_ORDER);
  useEffect(() => { if (tagScope) useInstalledTagsStore.getState().load(tagScope); }, [tagScope]);
  const { favorites: disabledFavorites, toggleFavorite } = useModFavorites();
  const [disabledOrder, setDisabledOrder] = useState(readStoredDisabledOrder);
  // User-authored lists (see lib/modLists.ts). Membership never changes what
  // is enabled; only the explicit "Enable all" / "Disable all" actions do.
  const [modLists, setModLists] = useState(readStoredModLists);
  // Grouping changes a standalone mod's stable key (sha256 -> localgroup) and
  // splitting does the reverse. The store migrates localStorage atomically,
  // then signals this mounted page so its component-local mirrors update in
  // the same interaction instead of waiting for a remount.
  useEffect(() => {
    const handleMigration = (
      event: CustomEvent<StableKeyPreferencesMigratedDetail>
    ) => {
      setDisabledOrder([...event.detail.disabledOrder]);
      setModLists(event.detail.modLists.map((list) => ({ ...list, keys: [...list.keys] })));
    };
    window.addEventListener(STABLE_KEY_PREFERENCES_MIGRATED_EVENT, handleMigration);
    return () => window.removeEventListener(STABLE_KEY_PREFERENCES_MIGRATED_EVENT, handleMigration);
  }, []);
  // Entry the "New list" dialog was opened from, so creating also files it.
  const [creatingList, setCreatingList] = useState<{ keys: string[]; modName?: string } | null>(null);
  const [managingLists, setManagingLists] = useState<boolean | string>(false);
  const [listPreferences, setListPreferences] = useState(readInstalledListPreferences);
  const [searchListState, setSearchListState] = useState<{ query: string; collapsed: string[] }>({ query: '', collapsed: [] });
  const listsView = listPreferences.view === 'lists';
  const collapsedLists = useMemo(() => new Set(listPreferences.collapsed), [listPreferences.collapsed]);
  const updateListPreferences = (next: typeof listPreferences) => {
    setListPreferences(next);
    writeInstalledListPreferences(next);
  };
  const setListView = (view: InstalledListView) => updateListPreferences({ ...listPreferences, view });

  // Applying (or saving) a profile from the header control changes what is
  // enabled behind the page's back: there is no event or subscription to hear
  // it on. The force flag is required because loadMods no-ops on a generation
  // guard otherwise, and settings carry the active-profile marker.
  const handleProfileApplied = useCallback(() => {
    void loadMods({ force: true });
    void loadSettings({ force: true });
  }, [loadMods, loadSettings]);

  const heroByCategoryId = useCategoryStore((state) => state.heroByCategoryId);
  const heroNames = useCategoryStore((state) => state.heroNames);
  const pathsByModel = useCategoryStore((state) => state.pathsByModel);
  const loadCategoryTree = useCategoryStore((state) => state.load);
  const taxonomyContext = useMemo<InstalledTaxonomyContext>(
    () => ({ heroByCategoryId, heroNames, pathsByModel }),
    [heroByCategoryId, heroNames, pathsByModel],
  );
  const libraryIndex = useMemo(
    () => getInstalledLibraryIndex(mods, taxonomyContext, customTags, savedTagOrder),
    [mods, taxonomyContext, customTags, savedTagOrder],
  );
  const {
    visibleMods,
    unknownMods,
    pendingImprintCount,
    allEntries,
    enabledEntries,
    disabledEntries,
    entryFacetMeta,
    swapTargets: indexedSwapTargets,
    compactOrder,
    localCount,
    gbCount,
    heroOptions,
    rawTagOptions,
    enabledByLoadOrder,
    priorityByLoadOrder,
    numberedByLoadOrder,
    priorityPositionById,
    loadPositionById,
  } = libraryIndex;
  useInstalledRequirements(visibleMods);
  const issuesOpen = useInstalledIssuesStore(state => state.open);
  const setIssuesOpen = useInstalledIssuesStore(state => state.setOpen);
  const [cardSizeMultiplier, setCardSizeMultiplierState] = useState(readInstalledCardSizeMultiplier);
  const setCardSizeMultiplier = useCallback((nextMultiplier: number) => {
    const clampedMultiplier = clampCardSizeMultiplier(nextMultiplier);
    setCardSizeMultiplierState(clampedMultiplier);
    localStorage.setItem(INSTALLED_CARD_SIZE_MULTIPLIER_KEY, String(clampedMultiplier));
  }, []);
  const cardSizeGridStyle = useMemo(
    () => getCardSizeGridStyle(cardSizeMultiplier),
    [cardSizeMultiplier]
  );
  const viewMode: ViewMode = cardSizeMultiplier < CARD_SIZE_COMPACT_MULTIPLIER ? 'compact' : 'grid';
  // Locker overrides (hero cards + ability sounds) live off the mod list in
  // citadel/grimoire. Read from the shared cached store so switching back from
  // Locker or Browse paints the badge synchronously with zero IPC churn.
  const [lockerOverridesOpen, setLockerOverridesOpen] = useState(false);
  const lockerOverview = useLockerOverviewStore((state) => state.overview);
  const lockerOverrideCount = countLockerOverrides(lockerOverview);
  const refreshLockerOverrideCount = useCallback(async (force = false) => {
    await useLockerOverviewStore.getState().load({ force });
  }, []);
  useEffect(() => {
    void refreshLockerOverrideCount(false);
  }, [refreshLockerOverrideCount]);
  const [search, setSearch] = useState('');
  // Non-default sorting or filtering makes the library a read-only view of
  // load order. The menu owns its own presentation state.
  // Retroactive "Imprint installed mods" (path B). A single state machine drives
  // the shared modal through four phases: an up-front preflight dry-run that
  // classifies every candidate into buckets before the user commits, a live
  // progress phase streaming done/total + current file, and a final report of
  // what was imprinted / skipped / failed. `null` means the modal is closed.
  const [imprintState, setImprintState] = useState<ImprintModalState>(null);
  // "View imprint" details modal target (right-click menu on an imprinted mod's
  // card). The modal fetches the embedded imprint itself; null means closed.
  const [imprintDetailsMod, setImprintDetailsMod] = useState<Mod | null>(null);
  // Guards the bulk-imprint post-await state updates (and its streamed progress
  // callback) against a setState-after-unmount leak if the user navigates away
  // mid-run. Set false on unmount; every post-resolve setImprintState / showToast
  // / loadMods checks it first. UX is unchanged, just leak-proof.
  const imprintMountedRef = useRef(true);
  useEffect(() => {
    imprintMountedRef.current = true;
    return () => {
      imprintMountedRef.current = false;
    };
  }, []);
  const [sortMode, setSortMode] = useState<InstalledSortMode>(() => {
    const stored = localStorage.getItem('installedSortMode');
    return stored === 'recent' || stored === 'name' || stored === 'hero' || stored === 'size' ? stored : 'priority';
  });
  // Source + status are independent toggles (both on = no filter). Source
  // persists; status resets per session like the type selection.
  const [sourceSel, setSourceSel] = useState<('gamebanana' | 'local')[]>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem('installedSourceSel') ?? 'null');
      if (Array.isArray(stored)) {
        const valid = Array.from(
          new Set(stored.filter((v): v is 'gamebanana' | 'local' => v === 'gamebanana' || v === 'local'))
        );
        if (valid.length > 0 || stored.length === 0) return valid;
      }
    } catch {
      /* fall through to default */
    }
    return ['gamebanana', 'local'];
  });
  const [statusSel, setStatusSel] = useState<('enabled' | 'disabled')[]>(['enabled', 'disabled']);
  const [removedOnly, setRemovedOnly] = useState(false);
  const [heroFilter, setHeroFilter] = useState<string[]>([]);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [excludedTagFilter, setExcludedTagFilter] = useState<string[]>([]);
  // Selected list ids. A separate axis from tagFilter (which holds derived
  // category keys) so the two AND together: "in my Ivy list AND tagged Skins"
  // is the useful reading, where folding lists into tagFilter would OR them.
  const [listFilter, setListFilter] = useState<string[]>([]);
  // Every reset path goes through here, so a new filter added above can't be left behind
  // and keep hiding the mod a reset was meant to reveal.
  const clearFilters = useCallback(() => {
    setSourceSel(['gamebanana', 'local']);
    setStatusSel(['enabled', 'disabled']);
    setRemovedOnly(false);
    setHeroFilter([]);
    setTagFilter([]); setExcludedTagFilter([]);
    setListFilter([]);
  }, []);
  useEffect(() => {
    const id = (location.state as { crashSuspectId?: string } | null)?.crashSuspectId;
    const suspect = id && mods.find(mod => mod.id === id);
    if (!suspect) return;
    setSearch(suspect.name);
    clearFilters();
    navigate(location.pathname, { replace: true, state: null });
  }, [location, mods, navigate, clearFilters]);
  const installedHideNsfwPreviews = shouldBlurNsfw(settings);
  const groupClickOpensDetails = settings?.installedGroupClickOpensDetails ?? false;
  // Disabled-section sort, deliberately separate from the top-bar sort above.
  // That one spans both sections and turns the whole page read-only (a sorted
  // enabled list no longer maps to load order). The disabled library is a
  // shelf, not load order, so it can be alphabetized on its own without
  // costing the enabled section its drag handles. 'custom' is the shipped
  // behavior (pinned first, then the manual drag order); 'name' sorts A to Z
  // inside those same pin bands.
  const [disabledSortMode, setDisabledSortMode] = useState<'custom' | 'name'>(() =>
    localStorage.getItem('installedDisabledSort') === 'name' ? 'name' : 'custom'
  );
  useEffect(() => {
    localStorage.setItem('installedSortMode', sortMode);
  }, [sortMode]);
  useEffect(() => {
    localStorage.setItem('installedDisabledSort', disabledSortMode);
  }, [disabledSortMode]);
  useEffect(() => {
    localStorage.setItem('installedSourceSel', JSON.stringify(sourceSel));
  }, [sourceSel]);
  const conflictMap = useConflictsStore((state) => state.conflictMap);
  const conflictPairCount = useConflictsStore((state) => state.conflictCount);
  const [modToDelete, setModToDelete] = useState<DeleteModsTarget | null>(null);
  const [customUnknownMod, setCustomUnknownMod] = useState<Mod | null>(null);
  // Sources for the in-progress merge. Non-null means the modal is open.
  const [mergeSources, setMergeSources] = useState<Mod[] | null>(null);
  // Merged mod whose contents are currently being inspected. Non-null means
  // the contents modal is open.
  const [mergedContentsMod, setMergedContentsMod] = useState<Mod | null>(null);
  const eligibleMergeAdditions = useMemo(() => {
    const sources = mergedContentsMod?.merged?.sources;
    if (!sources) return [];
    return visibleMods.filter((candidate) => {
      if (candidate.id === mergedContentsMod.id || candidate.merged) return false;
      return !sources.some((source) => {
        const sourceSha = source.sha256AtMergeTime?.toLowerCase();
        const candidateSha = candidate.sha256?.toLowerCase();
        if (sourceSha && candidateSha && sourceSha === candidateSha) return true;
        return typeof source.gameBananaFileId === 'number'
          && typeof candidate.gameBananaFileId === 'number'
          && source.gameBananaFileId === candidate.gameBananaFileId;
      });
    });
  }, [mergedContentsMod, visibleMods]);
  // Pending unmerge confirmation. Non-null means the confirm dialog is open.
  const [unmergeTarget, setUnmergeTarget] = useState<Mod | null>(null);
  // Result of the most recent unmerge, surfaced when sources were missing on
  // disk so the user can recover via the share code.
  const [unmergeResult, setUnmergeResult] = useState<{ mod: Mod; result: UnmergeModResult; copied: boolean } | null>(null);
  // Brief inline confirmation when the share code is copied. Cleared on a
  // timer; null when no recent copy.

  // Multi-select state. `selectedIds` always stores mod ids (variants of a
  // selected group expand to every variant id) so bulk handlers can iterate
  // directly without re-deriving from entries.
  const [selectMode, setSelectMode] = useState(false);
  const [selectionBusy, setSelectionBusy] = useState(false);
  const shiftHeld = useShiftKey();
  const [enabledCollapsed, setEnabledCollapsed] = useState(false);
  const [disabledCollapsed, setDisabledCollapsed] = useState(false);
  const getVisibleSelectionRef = useRef<() => ReturnType<typeof visibleSelectionEntries>>(() => []);
  const getVisibleSelection = useCallback(() => getVisibleSelectionRef.current(), []);
  const { selectedIds, setSelectedIds, toggleSelection } = useInstalledSelection(mods, getVisibleSelection);
  // Per-item progress for the in-flight bulk enable/disable. While set, the
  // action bar swaps its buttons for a "Enabling 2/5…" line so users see
  // incremental progress on large selections.
  const [bulkProgress, setBulkProgress] = useState<{
    verb: 'Enabling' | 'Disabling' | 'Tagging';
    done: number;
    total: number;
  } | null>(null);
  // The batch local-import dialog is mounted by Layout, not here: this page
  // early-returns an empty state when it has no mods, so hosting the dialog
  // would unmount it mid-batch on a first-ever import. Only the open flag lives
  // on the page's buttons.
  const openBatchImport = useAppStore((s) => s.openBatchImport);
  // Target of the "Add variant" dialog, which IS hosted here (unlike the plain
  // batch import): it can only be opened from a card, so the page always has
  // mods and can never early-return out from under it. `groupId` is null for a
  // standalone local mod, whose group is minted on the first successful add.
  const [addVariantTarget, setAddVariantTarget] = useState<{
    modIds: string[];
    groupId: string | null;
    modName: string;
    pendingPaths?: string[];
    nsfw?: boolean;
    /** Set once this dialog minted the group, so a retry after a partial
     *  failure joins the same group instead of minting another, and closing
     *  without a single file landing can undo the mint. */
    mintedGroupId?: string;
  } | null>(null);
  const [unknownFilterGuess, setUnknownFilterGuess] = useState<{
    mod: Mod;
    loading: boolean;
    result?: UnknownModFilterGuess;
    error?: string;
    cancelled?: boolean;
  } | null>(null);
  const [unknownFixMode, setUnknownFixMode] = useState<'single' | 'bulk' | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const soloBusyRef = useRef(false);
  const [soloBusy, setSoloBusy] = useState(false);
  const [unknownFilterCache, setUnknownFilterCache] = useState<Record<string, UnknownModFilterGuess>>({});
  const [unknownFilterPendingIds, setUnknownFilterPendingIds] = useState<Set<string>>(new Set());
  const [unknownFilterErrors, setUnknownFilterErrors] = useState<Record<string, string>>({});
  const [unknownDetectionProgress, setUnknownDetectionProgress] = useState<Record<string, UnknownModDetectionProgress>>({});
  const unknownRequestSeqRef = useRef(0);
  const unknownRequestIdsRef = useRef<Record<string, string>>({});
  const unknownModKeyByIdRef = useRef<Record<string, string>>({});
  const unknownProgressQueueRef = useRef<Record<string, UnknownModDetectionProgress>>({});
  const unknownProgressFlushRef = useRef<number | null>(null);

  useEffect(() => {
    const nextKeys: Record<string, string> = {};
    for (const mod of mods) {
      if (mod.isUnknown) {
        nextKeys[mod.id] = unknownModCacheKey(mod);
      }
    }
    unknownModKeyByIdRef.current = nextKeys;

    setUnknownFilterCache((prev) => {
      const next: Record<string, UnknownModFilterGuess> = {};
      for (const mod of mods) {
        if (!mod.isUnknown) continue;
        const key = nextKeys[mod.id];
        const cached = prev[key] ?? prev[mod.id];
        if (cached) next[key] = cached;
      }
      return sameUnknownCache(prev, next) ? prev : next;
    });
  }, [mods]);

  useEffect(() => {
    const flush = () => {
      unknownProgressFlushRef.current = null;
      const queued = Object.values(unknownProgressQueueRef.current);
      unknownProgressQueueRef.current = {};
      if (queued.length === 0) return;

      setUnknownDetectionProgress((prev) => {
        const next = { ...prev };
        for (const progress of queued) {
          next[progress.modId] = progress;
        }
        return next;
      });

      const withResults = queued.filter((progress) => progress.result);
      if (withResults.length > 0) {
        setUnknownFilterCache((prev) => {
          const next = { ...prev };
          for (const progress of withResults) {
            const cacheKey = unknownModKeyByIdRef.current[progress.modId] ?? progress.modId;
            next[cacheKey] = progress.result!;
          }
          return next;
        });
        setUnknownFilterGuess((current) => {
          if (!current) return current;
          const progress = withResults.find((item) => item.modId === current.mod.id);
          return progress?.result
            ? { ...current, result: progress.result, error: undefined, cancelled: false }
            : current;
        });
      }
    };

    const unsubscribe = onUnknownModDetectionProgress((progress) => {
      const activeRequestId = unknownRequestIdsRef.current[progress.modId];
      if (progress.requestId && activeRequestId !== progress.requestId) {
        return;
      }
      unknownProgressQueueRef.current[progress.modId] = progress;
      const immediate = !!progress.result || ['cache-hit', 'found', 'complete', 'cancelled', 'error'].includes(progress.phase);
      if (immediate) {
        if (unknownProgressFlushRef.current !== null) {
          window.clearTimeout(unknownProgressFlushRef.current);
        }
        flush();
      } else if (unknownProgressFlushRef.current === null) {
        unknownProgressFlushRef.current = window.setTimeout(flush, 100);
      }
    });

    return () => {
      unsubscribe();
      if (unknownProgressFlushRef.current !== null) {
        window.clearTimeout(unknownProgressFlushRef.current);
      }
    };
  }, []);

  // Drag-and-drop reorder state. `draggingSection` scopes overlays so dragging
  // an enabled card can't render against a disabled section and vice versa.
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [draggingSection, setDraggingSection] = useState<DragSection | null>(null);
  const [dragDraftOrder, setDragDraftOrder] = useState<DragDraftOrder>(null);
  const dropCommitPendingRef = useRef(false);
  const sortableSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  // Details overlay state
  const [detailsMod, setDetailsMod] = useState<GameBananaModDetails | null>(null);
  const [detailsSection, setDetailsSection] = useState<string>('Mod');
  const [detailsCategoryId, setDetailsCategoryId] = useState<number>(0);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  // True when the overlay is showing cached-catalog data because the live
  // GameBanana fetch failed; drives the offline banner in the modal.
  const [detailsOffline, setDetailsOffline] = useState(false);
  const [detailsIgnoreUpdatesPending, setDetailsIgnoreUpdatesPending] = useState(false);
  // GameBanana id the overlay is showing. Every installed-state value below is
  // derived live from the store off this id rather than snapshotted when the
  // overlay opens: a snapshot went stale the moment the user installed a
  // variant or an update from inside the overlay, so the button stayed on
  // "Install" and the row never picked up its Installed/Active styling.
  const [detailsGameBananaId, setDetailsGameBananaId] = useState<number | null>(null);
  const [detailsDates, setDetailsDates] = useState<{ dateAdded: number; dateModified: number } | null>(null);
  // Local id of the installed mod that triggered the overlay. A successful
  // Update/Reinstall removes this predecessor after the replacement lands.
  const [detailsSourceModId, setDetailsSourceModId] = useState<string | null>(null);
  // Monotonic guard so a slower linked-item fetch can't clobber a newer one.
  const detailsRequestIdRef = useRef(0);
  const updatesAvailable = useModUpdateCheckStore(state => state.updatesAvailable);
  const removedMods = useModUpdateCheckStore(state => state.removed);
  const mergedSourceUpdates = useModUpdateCheckStore(state => state.staleMergeSources);
  const updatableMergeSources = useModUpdateCheckStore(state => state.updatableMergeSources);
  const updatingModIds = useModUpdatesStore(state => state.state.updatingModIds);
  const submittingModIds = useModUpdatesStore(state => state.submittingModIds);
  const moduleUpdates = useComplockStore(state => state.updates);
  const categoryModelStamp = useMemo(() => [...new Set([
    'ModCategory', ...visibleMods.map(mod => categoryModelForSection(mod.sourceSection)),
  ])].sort().join(','), [visibleMods]);
  useEffect(() => {
    const trees = useCategoryStore.getState().treesByModel;
    for (const model of categoryModelStamp.split(',')) {
      if (trees[model] !== undefined) continue;
      // Offline with no cached tree: supplied category names remain usable.
      void loadCategoryTree(model).catch(() => {});
    }
  }, [categoryModelStamp, loadCategoryTree]);
  const finishing = usePendingDownloadCompletions();
  const unavailableUpdateIds = useMemo(() => new Set([
    ...updatingModIds, ...submittingModIds,
    ...finishing.flatMap(item => item.replacementModIds ?? []),
  ]), [updatingModIds, submittingModIds, finishing]);
  const menuUpdateIds = useMemo(
    () => new Set([...updatesAvailable].filter(id => !unavailableUpdateIds.has(id))),
    [updatesAvailable, unavailableUpdateIds],
  );
  const updateModCount = useMemo(
    () => groupModUpdates(visibleMods.filter(mod => !mod.complock), menuUpdateIds).length +
      visibleMods.filter(mod => componentUpdate(mod.complock, moduleUpdates)?.state === 'available').length,
    [visibleMods, menuUpdateIds, moduleUpdates],
  );

  const detailsInstalledMods = useMemo(
    () => modUpdateGroup(visibleMods, detailsGameBananaId, detailsSection),
    [visibleMods, detailsGameBananaId, detailsSection],
  );
  // A mixed state can remain after an interrupted save or a previous per-file
  // toggle. Resume detection for the whole submission when any variant is ignored.
  const detailsIgnoreUpdates = detailsInstalledMods.some(mod => mod.ignoreUpdates);

  // Installed/enabled GameBanana fileIds for the mod the details overlay is
  // showing, aggregated across every sibling in the same submission and section
  // so multi-variant groups flag every owned row. Derived
  // from the visible mods so an install, delete or toggle performed while the
  // overlay is open updates it on the spot, the way Browse feeds the same
  // modal, and a file held only inside a merge does not read as installed.
  const { detailsInstalledFileIds, detailsActiveFileIds } = useMemo(() => {
    const installedFileIds = new Set<number>();
    const activeFileIds = new Set<number>();
    for (const candidate of detailsInstalledMods) {
      if (typeof candidate.gameBananaFileId !== 'number') continue;
      installedFileIds.add(candidate.gameBananaFileId);
      if (candidate.enabled) activeFileIds.add(candidate.gameBananaFileId);
    }
    return { detailsInstalledFileIds: installedFileIds, detailsActiveFileIds: activeFileIds };
  }, [detailsInstalledMods]);
  // Files the user has inside a merge are never proposed as successors.
  const mergedInstalls = useMemo(() => mergeSourceInstalls(visibleMods), [visibleMods]);
  const autoMatchRemainingFiles = settings?.autoMatchRemainingFiles ?? true;

  // The mod page shows every installed file's update or manual replacement.
  // Each download still replaces only its matched or explicitly chosen file.
  const detailsUpdate = useMemo(() => {
    const files = detailsMod?.files ?? [];
    const classification = classifyModFiles(detailsMod?.id ?? -1, files, detailsInstalledMods, mergedInstalls, autoMatchRemainingFiles);
    const source = detailsSourceModId ? mods.find((mod) => mod.id === detailsSourceModId) : undefined;
    const summary = summarizeUpdateScope(classification);
    // The offline fallback has no file rows; keep the card's verdict for the badge.
    const offlineFlag = files.length === 0 && !!source && updatesAvailable.has(source.id);
    return {
      classification,
      flagged: summary.flagged || offlineFlag,
      archived: summary.archived,
      updateFileIds: new Set(summary.targets.keys()),
      replaceableFiles: replaceableFilesFor(summary.needsPick, detailsInstalledMods),
    };
  }, [detailsMod, detailsSourceModId, mods, detailsInstalledMods, mergedInstalls, updatesAvailable, autoMatchRemainingFiles]);

  const [updateAllConfirmOpen, setUpdateAllConfirmOpen] = useState(false);
  const [updateMenuTargetId, setUpdateMenuTargetId] = useState<string | null>(null);
  const requirementRevealId = location.state && typeof location.state === 'object' &&
    'requirementModId' in location.state && typeof location.state.requirementModId === 'string'
    ? location.state.requirementModId : null;
  useEffect(() => {
    if (!requirementRevealId) return;
    setSearch('');
    clearFilters();
    setSortMode('priority');
    setEnabledCollapsed(false);
    setDisabledCollapsed(false);
  }, [requirementRevealId, clearFilters]);
  const startUpdates = useModUpdatesStore((state) => state.start);
  const installedScrollRef = useRef<HTMLDivElement | null>(null);
  const attachViewport = useCallback((element: HTMLDivElement | null) => {
    installedScrollRef.current = element;
    viewportRef(element);
  }, [viewportRef]);
  useInstalledScrollActivity(installedScrollRef);
  useInstalledScrollRestoration(
    installedScrollRef,
    installedPageScrollTop || useAppStore.getState().installedScrollTop,
    (offset) => { installedPageScrollTop = offset; },
    setInstalledScrollTop,
  );

  const openModDetails = async (m: typeof mods[number]) => {
    if (!m.gameBananaId) return;
    const section = m.sourceSection ?? 'Mod';
    const categoryId = m.categoryId ?? 0;
    const requestId = detailsRequestIdRef.current + 1;
    detailsRequestIdRef.current = requestId;
    setDetailsLoading(true);
    setDetailsMod(null);
    setDetailsError(null);
    setDetailsSection(section);
    setDetailsCategoryId(categoryId);
    setDetailsSourceModId(m.id);
    // Installed/active file sets and the update pulse are derived from this id
    // against the live mod list, so nothing to snapshot here.
    setDetailsGameBananaId(m.gameBananaId);
    setDetailsDates(null);
    setDetailsOffline(false);
    const cachedPromise = window.electronAPI.getCachedMod(m.gameBananaId, section).catch(() => null);
    try {
      const details = await getModDetails(m.gameBananaId, section, { includeSubmitter: true });
      const cached = await cachedPromise;
      if (detailsRequestIdRef.current !== requestId) return;
      setDetailsMod(details);
      if (cached) {
        setDetailsDates({ dateAdded: cached.dateAdded, dateModified: cached.dateModified });
      }
    } catch (err) {
      const cached = await cachedPromise;
      if (detailsRequestIdRef.current !== requestId) return;
      // For transient GameBanana failures, fall back to the local catalog
      // record plus the installed mod's own name so the overlay still opens.
      // Permanent and unexpected errors remain visible for diagnosis.
      const fallback = canUseCachedModDetails(err)
        ? buildCachedModDetails(m.gameBananaId, cached, m.name)
        : null;
      if (fallback) {
        setDetailsMod(fallback);
        setDetailsOffline(true);
        if (cached) {
          setDetailsDates({ dateAdded: cached.dateAdded, dateModified: cached.dateModified });
        }
      } else {
        setDetailsError(String(err));
      }
    } finally {
      if (detailsRequestIdRef.current === requestId) {
        setDetailsLoading(false);
      }
    }
  };

  // Stable identities for ModDetailsModal's prev/next props. Inline arrows there
  // broke the modal's memo AND, because it lists these two in its keydown effect
  // deps, re-registered four window listeners on every Installed render (which
  // happens on drag, hover-intent and selection). Declared up here with the
  // other detail-overlay hooks so they stay above this component's early
  // returns; the entries and navigateToDetailsEntry they close over are read at
  // click time, not render time. The props still flip to undefined when
  // navigation is unavailable, so the effect re-runs exactly when it should.
  const navigateToPreviousDetails = useStableCallback(() => {
    if (previousDetailsEntry) navigateToDetailsEntry(previousDetailsEntry);
  });
  const navigateToNextDetails = useStableCallback(() => {
    if (nextDetailsEntry) navigateToDetailsEntry(nextDetailsEntry);
  });

  const closeModDetails = useStableCallback(() => {
    setDetailsMod(null);
    setDetailsError(null);
    setDetailsOffline(false);
    setDetailsSourceModId(null);
    setDetailsGameBananaId(null);
    setDetailsDates(null);
  });

  // Backdrops for the details loading/error overlays. Selecting the error text
  // to copy it and releasing outside the panel used to dismiss the error.
  const detailsLoadingBackdropRef = useBackdropDismiss<HTMLDivElement>(
    closeModDetails,
    detailsLoading
  );
  const detailsErrorBackdropRef = useBackdropDismiss<HTMLDivElement>(
    closeModDetails,
    !!detailsError && !detailsMod
  );

  // Open a GameBanana item linked from description/changelog/comments inside
  // the same details modal (in-app), rather than the OS browser. Works for
  // mods that are not installed too.
  const openLinkedGameBananaItem = useStableCallback(async (item: GameBananaItemRef) => {
    if (detailsMod && item.id === detailsMod.id && item.section === detailsSection) {
      return;
    }

    const requestId = detailsRequestIdRef.current + 1;
    detailsRequestIdRef.current = requestId;

    // Keep the current modal open while loading so we don't flash-close.
    setDetailsError(null);
    setDetailsSection(item.section);
    setDetailsCategoryId(0);

    // A linked item has no clicked entry, so choose an installed sibling as
    // its anchor. The file sets and update pulse follow from that anchor plus
    // the live mod list.
    const linkedCandidates = modUpdateGroup(visibleMods, item.id, item.section);
    // Prefer the sibling that actually carries the update pulse. Choosing the
    // first installed sibling could anchor on a current variant and suppress
    // both the badge and the stale variant's replacement plan.
    const source = linkedCandidates.find((candidate) => updatesAvailable.has(candidate.id))
      ?? linkedCandidates[0]
      ?? null;
    setDetailsGameBananaId(item.id);
    setDetailsSourceModId(source?.id ?? null);
    setDetailsDates(null);

    const cachedPromise = window.electronAPI.getCachedMod(item.id, item.section).catch(() => null);
    try {
      const details = await getModDetails(item.id, item.section, { includeSubmitter: true });
      const cached = await cachedPromise;
      if (detailsRequestIdRef.current !== requestId) return;
      setDetailsMod(details);
      setDetailsOffline(false);
      setDetailsSection(item.section);
      if (cached) {
        setDetailsDates({ dateAdded: cached.dateAdded, dateModified: cached.dateModified });
      }
    } catch (err) {
      const cached = await cachedPromise;
      if (detailsRequestIdRef.current !== requestId) return;
      // Linked items may not be installed, so the only offline fallback is the
      // catalog cache; without a row there we still have to show the error.
      const fallback = canUseCachedModDetails(err)
        ? buildCachedModDetails(item.id, cached)
        : null;
      if (fallback) {
        setDetailsMod(fallback);
        setDetailsOffline(true);
        setDetailsSection(item.section);
        setDetailsDates({ dateAdded: cached!.dateAdded, dateModified: cached!.dateModified });
      } else {
        // The previous item remains mounted while a linked item loads. Clear it
        // before setting the error so the error dialog is not suppressed by its
        // `!detailsMod` guard.
        setDetailsMod(null);
        setDetailsOffline(false);
        setDetailsError(String(err));
      }
    }
  });

  const getUnknownCache = (mod: Mod) => unknownFilterCache[unknownModCacheKey(mod)];

  // Match the update menu: ignore/resume every installed variant, then rescan
  // after the writes so an older in-flight scan cannot retain stale flags.
  const handleToggleIgnoreUpdates = useStableCallback(async () => {
    if (detailsIgnoreUpdatesPending || detailsInstalledMods.length === 0) return;
    const next = !detailsIgnoreUpdates;
    setDetailsIgnoreUpdatesPending(true);
    try {
      for (const mod of detailsInstalledMods) {
        if (!!mod.ignoreUpdates !== next) await setModIgnoreUpdates(mod.id, next);
      }
    } catch (err) {
      console.error('[Installed] toggle ignoreUpdates failed:', err);
      showToast(toastErrorMessage(err), { tone: 'error' });
    } finally {
      await loadMods({ silent: true, force: true });
      setDetailsIgnoreUpdatesPending(false);
    }
  });

  const inspectUnknownModFilters = async (
    mod: Mod,
    force = false,
    mode: 'single' | 'bulk' = 'single',
    focus = true
  ) => {
    setUnknownFixMode(mode);
    if (unknownFilterPendingIds.has(mod.id) && !force) {
      if (focus) setUnknownFilterGuess({ mod, loading: true });
      return;
    }

    const cached = getUnknownCache(mod);
    if (cached && !force) {
      if (focus) setUnknownFilterGuess({ mod, loading: false, result: cached });
      return;
    }

    const requestId = String(++unknownRequestSeqRef.current);
    unknownRequestIdsRef.current[mod.id] = requestId;
    setUnknownFilterPendingIds((prev) => new Set(prev).add(mod.id));
    setUnknownFilterErrors((prev) => {
      const next = { ...prev };
      delete next[mod.id];
      return next;
    });
    setUnknownDetectionProgress((prev) => {
      const next = { ...prev };
      delete next[mod.id];
      return next;
    });
    if (focus) setUnknownFilterGuess({ mod, loading: true });
    try {
      const result = await detectUnknownModFilters(mod.id, requestId);
      if (unknownRequestIdsRef.current[mod.id] !== requestId) return;
      delete unknownRequestIdsRef.current[mod.id];
      setUnknownFilterPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(mod.id);
        return next;
      });
      if (result.crcMatch.status !== 'error') {
        setUnknownFilterCache((prev) => ({ ...prev, [unknownModCacheKey(mod)]: result }));
      }
      setUnknownFilterGuess((current) =>
        current?.mod.id === mod.id ? { mod: current.mod, loading: false, result } : current
      );
    } catch (err) {
      if (unknownRequestIdsRef.current[mod.id] !== requestId) return;
      delete unknownRequestIdsRef.current[mod.id];
      const message = err instanceof Error ? err.message : String(err);
      setUnknownFilterPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(mod.id);
        return next;
      });
      setUnknownFilterErrors((prev) => ({ ...prev, [mod.id]: message }));
      setUnknownFilterGuess((current) => {
        if (current?.mod.id !== mod.id) return current;
        return {
          mod: current.mod,
          loading: false,
          error: message,
        };
      });
    }
  };

  const openUnknownModFix = (mod: Mod, mode: 'single' | 'bulk' = 'single') => {
    setUnknownFixMode(mode);
    setUnknownFilterGuess({ mod, loading: unknownFilterPendingIds.has(mod.id) });
    // The modal opens to the manual search + view-files path. The heavy CRC
    // NETWORK auto-matcher still waits for an explicit "Auto-detect" click (it
    // fans out GameBanana requests that can hit rate limits). But the OFFLINE
    // pass runs on open: the mod's own imprint (embedded Grimoire metadata,
    // always on and ungated) plus the local CRC cache. It issues no network
    // requests, so a self-identifying VPK surfaces its imprint card the moment
    // the modal opens, even with the experimental network matcher off.
    void runUnknownCacheQueue([mod]);
  };

  const applyUnknownMatch = async (mod: Mod, match: FoundUnknownMatch) => {
    if (!match.modId || !match.modName) {
      throw new Error(t('installed.unknown.missingMetadata'));
    }
    delete unknownRequestIdsRef.current[mod.id];
    await cancelUnknownModDetection(mod.id).catch(() => undefined);
    setUnknownFilterPendingIds((prev) => {
      const next = new Set(prev);
      next.delete(mod.id);
      return next;
    });
    await applyUnknownModMatch(mod.id, {
      gameBananaId: match.modId,
      modName: match.modName,
      gameBananaFileId: match.fileId,
      sourceFileName: match.fileName,
      sourceSection: match.section,
      categoryName: match.categoryName,
      thumbnailUrl: match.thumbnailUrl,
      nsfw: match.nsfw,
    });
    await finishUnknownFix(mod);
  };

  // Manual association: the user found the mod on GameBanana (via the in-modal
  // search) and is linking it to their existing local VPK. Tags the file in
  // place, so no download and no archive fetches: the lightweight path that
  // sidesteps the rate-limit pain of the CRC auto-matcher.
  const associateUnknownMatch = async (mod: Mod, args: AssociateUnknownModArgs) => {
    await associateUnknownMod(mod.id, args);
    showToast(t('installed.unknown.linkedTo', { name: args.modName }), { tone: 'success', duration: 2200 });
    await finishUnknownFix(mod);
  };

  // Shared cleanup after an unknown mod is resolved (matched or linked):
  // refresh the list, drop its cached search state, and advance the bulk modal
  // to the next unknown (or close).
  const finishUnknownFix = async (mod: Mod) => {
    await loadMods();
    setUnknownFilterCache((prev) => clearUnknownCacheForMod(prev, mod));
    setUnknownFilterErrors((prev) => {
      const next = { ...prev };
      delete next[mod.id];
      return next;
    });
    setUnknownDetectionProgress((prev) => {
      const next = { ...prev };
      delete next[mod.id];
      return next;
    });
    delete unknownRequestIdsRef.current[mod.id];
    setUnknownFilterPendingIds((prev) => {
      const next = new Set(prev);
      next.delete(mod.id);
      return next;
    });
    if (unknownFixMode === 'bulk') {
      const nextUnknown = unknownMods.find((candidate) => candidate.id !== mod.id);
      if (nextUnknown) {
        openUnknownModFix(nextUnknown, 'bulk');
      } else {
        closeUnknownFix();
      }
    } else {
      closeUnknownFix();
    }
  };

  const closeUnknownFix = () => {
    setUnknownFilterGuess(null);
    setUnknownFixMode(null);
  };

  const cancelUnknownMatch = (mod: Mod) => {
    const cached = getUnknownCache(mod);
    delete unknownRequestIdsRef.current[mod.id];
    void cancelUnknownModDetection(mod.id).catch(() => undefined);
    setUnknownFilterPendingIds((prev) => {
      const next = new Set(prev);
      next.delete(mod.id);
      return next;
    });
    setUnknownFilterErrors((prev) => {
      const next = { ...prev };
      delete next[mod.id];
      return next;
    });
    setUnknownDetectionProgress((prev) => ({
      ...prev,
      [mod.id]: {
        modId: mod.id,
        phase: 'cancelled',
        message: cached ? t('installed.unknown.stoppedCaching') : t('installed.unknown.searchCancelled'),
        result: cached,
      },
    }));
    setUnknownFilterGuess((current) =>
      current?.mod.id === mod.id
        ? { mod: current.mod, loading: false, result: cached ?? current.result, cancelled: !cached && !current.result }
        : current
    );
  };

  const openBulkUnknownFix = (unknowns: Mod[]) => {
    const first = unknowns[0];
    if (!first) return;
    openUnknownModFix(first, 'bulk');
    // The heavy auto-detect sweep is not kicked on open. The bulk modal lists
    // the unknowns so the user can search/link each one manually; the
    // "Auto-detect all" button (behind a rate-limit confirm) still runs the
    // CRC matcher across the batch when explicitly requested.
  };

  const findAllUnknownMods = (unknowns: Mod[]) => {
    const queued = unknowns.filter(
      (mod) => !unknownFilterPendingIds.has(mod.id) && !getUnknownCache(mod)
    );
    void runUnknownFindAllQueue(queued);
  };

  const retryAllNoMatchUnknownMods = (unknowns: Mod[]) => {
    const queued = unknowns.filter(
      (mod) => !unknownFilterPendingIds.has(mod.id) && getUnknownCache(mod)?.crcMatch.status === 'not-found'
    );
    void runUnknownFindQueue(queued, true);
  };

  const runUnknownFindQueue = async (queued: Mod[], force = false) => {
    if (queued.length === 0) return;
    await pauseUnknownFindQueue();
    let nextIndex = 0;
    const workerCount = Math.min(UNKNOWN_FIND_QUEUE_CONCURRENCY, queued.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (nextIndex < queued.length) {
        const mod = queued[nextIndex++];
        await inspectUnknownModFilters(mod, force, 'bulk', false);
        await pauseUnknownFindQueue(UNKNOWN_FIND_QUEUE_PAUSE_MS);
      }
    });
    await Promise.all(workers);
  };

  const runUnknownFindAllQueue = async (queued: Mod[]) => {
    if (queued.length === 0) return;
    const misses = await runUnknownCacheQueue(queued);
    const networkQueue = misses.filter(
      (mod) => !unknownRequestIdsRef.current[mod.id]
    );
    await runUnknownFindQueue(networkQueue);
  };

  const runUnknownCacheQueue = async (queued: Mod[]): Promise<Mod[]> => {
    const active = queued.filter((mod) => !unknownFilterPendingIds.has(mod.id) && !getUnknownCache(mod));
    if (active.length === 0) return [];

    const requestIds = Object.fromEntries(
      active.map((mod) => [mod.id, String(++unknownRequestSeqRef.current)])
    );
    for (const mod of active) {
      unknownRequestIdsRef.current[mod.id] = requestIds[mod.id];
    }
    setUnknownFilterPendingIds((prev) => {
      const next = new Set(prev);
      active.forEach((mod) => next.add(mod.id));
      return next;
    });
    setUnknownFilterErrors((prev) => {
      const next = { ...prev };
      active.forEach((mod) => delete next[mod.id]);
      return next;
    });
    setUnknownDetectionProgress((prev) => {
      const next = { ...prev };
      for (const mod of active) {
        next[mod.id] = {
          modId: mod.id,
          requestId: requestIds[mod.id],
          phase: 'fingerprinting',
          message: t('installed.unknown.checkingCrcCache'),
        };
      }
      return next;
    });

    const byId = new Map(active.map((mod) => [mod.id, mod]));
    const misses: Mod[] = [];
    let results: UnknownModFilterGuess[];
    try {
      results = await detectUnknownModCacheBulk(
        active.map((mod) => ({ modId: mod.id, requestId: requestIds[mod.id] }))
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setUnknownFilterPendingIds((prev) => {
        const next = new Set(prev);
        active.forEach((mod) => next.delete(mod.id));
        return next;
      });
      setUnknownDetectionProgress((prev) => {
        const next = { ...prev };
        for (const mod of active) {
          next[mod.id] = {
            modId: mod.id,
            requestId: requestIds[mod.id],
            phase: 'complete',
            message: t('installed.unknown.cacheCheckFailed', { error: message }),
          };
        }
        return next;
      });
      active.forEach((mod) => {
        if (unknownRequestIdsRef.current[mod.id] === requestIds[mod.id]) {
          delete unknownRequestIdsRef.current[mod.id];
          misses.push(mod);
        }
      });
      return misses;
    }

    for (const result of results) {
      const mod = byId.get(result.modId);
      if (!mod || unknownRequestIdsRef.current[mod.id] !== requestIds[mod.id]) continue;

      delete unknownRequestIdsRef.current[mod.id];
      if (result.crcMatch.status === 'found') {
        setUnknownFilterCache((prev) => ({ ...prev, [unknownModCacheKey(mod)]: result }));
      } else {
        misses.push(mod);
        setUnknownDetectionProgress((prev) => ({
          ...prev,
          [mod.id]: {
            modId: mod.id,
            requestId: requestIds[mod.id],
            phase: 'complete',
            message: t('installed.unknown.noCachedMatch'),
          },
        }));
      }
      setUnknownFilterGuess((current) =>
        current?.mod.id === mod.id ? { mod: current.mod, loading: false, result } : current
      );
    }

    setUnknownFilterPendingIds((prev) => {
      const next = new Set(prev);
      active.forEach((mod) => next.delete(mod.id));
      return next;
    });
    return misses;
  };

  const viewUnknownMatch = (mod: Mod, match: FoundUnknownMatch) => {
    if (!match.modId) return;
    closeUnknownFix();
    void openModDetails({
      ...mod,
      name: match.modName ?? mod.name,
      gameBananaId: match.modId,
      gameBananaFileId: match.fileId,
      sourceSection: match.section,
      categoryName: match.categoryName,
      thumbnailUrl: match.thumbnailUrl,
      nsfw: match.nsfw,
    });
  };

  const makeUnknownCustomMod = (mod: Mod) => {
    closeUnknownFix();
    setCustomUnknownMod(mod);
  };

  const editLocalInstalledMod = async (mod: Mod, args: { name: string; thumbnailDataUrl?: string; nsfw?: boolean }) => {
    await editLocalMod(mod.id, args);
    setUnknownFilterCache((prev) => {
      if (!prev[mod.id]) return prev;
      const next = { ...prev };
      delete next[mod.id];
      return next;
    });
    setUnknownFilterErrors((prev) => {
      if (!prev[mod.id]) return prev;
      const next = { ...prev };
      delete next[mod.id];
      return next;
    });
    delete unknownRequestIdsRef.current[mod.id];
    setUnknownFilterPendingIds((prev) => {
      if (!prev.has(mod.id)) return prev;
      const next = new Set(prev);
      next.delete(mod.id);
      return next;
    });
  };

  const handleDetailsDownload = useStableCallback(async (fileId: number, fileName: string, replaceFileId?: number) => {
    if (!detailsMod) return;
    // Synchronous app-wide guard: covers double clicks and the same target
    // being requested from Browse before React or the backend queue can render.
    if (!requestDownload({ modId: detailsMod.id, fileId, fileName, modName: detailsMod.name })) return;
    setDetailsError(null);
    try {
      // A pick replaces only the stale file it is the confident successor of,
      // a stale file the user confirmed replacing, or the same file on a
      // reinstall. Anything else is an ordinary install beside what is there.
      const decision = decideFileDownload(
        fileId,
        detailsUpdate.classification,
        detailsInstalledMods,
        { replaceFileId },
      );
      if (!isDownloadRequestPending(detailsMod.id, fileId)) return;
      await downloadMod(
        detailsMod.id,
        fileId,
        fileName,
        detailsSection,
        detailsCategoryId,
        detailsMod.name,
        decision.replacedModIds.length > 0,
        decision.replacedModIds,
      );
      await loadMods({ force: true });
      updateCheckCache.invalidate([detailsMod.id]);

      // Keep the overlay open on the freshly installed file so the row flips to
      // Installed/Active and the button to "Reinstall" in place. Re-anchor the
      // source entry first: an update or reinstall deletes the old local id,
      // which navigation and the offline update badge still use.
      const installed = modUpdateGroup(useAppStore.getState().mods, detailsMod.id, detailsSection)
        .find(mod => mod.gameBananaFileId === fileId);
      if (installed) {
        setDetailsSourceModId(installed.id);
      }
    } catch (err) {
      // The error dialog below only renders when no mod is loaded, and the
      // overlay now stays open through the install, so a failure has to be
      // surfaced as a toast or it would be swallowed entirely.
      showToast(toastErrorMessage(err), { tone: 'error', duration: 6000 });
    } finally {
      releaseDownloadRequest(detailsMod.id, fileId);
    }
  });

  const handleUpdateGroup = async (variantIds: readonly string[]) => {
    try {
      await startUpdates(variantIds.filter(id => menuUpdateIds.has(id)));
    } catch (error) {
      showToast(toastErrorMessage(error), { tone: 'error' });
    }
  };

  const handleIgnoreUpdateGroup = async (modIds: string[]) => {
    const ignored = new Set<string>();
    try {
      for (const id of modIds) {
        await setModIgnoreUpdates(id, true);
        ignored.add(id);
      }
    } finally {
      if (ignored.size > 0) {
        useModUpdateCheckStore.setState(state => ({
          updatesAvailable: new Set([...state.updatesAvailable].filter(id => !ignored.has(id))),
        }));
        await loadMods({ silent: true, force: true });
      }
    }
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  // ESC leaves bulk-select mode (same as the toolbar toggle / X). Guarded so it
  // doesn't fire mid bulk-operation or steal ESC from the delete-confirm modal.
  useEffect(() => {
    if (!selectMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (e.target instanceof Element && e.target.closest('[role="menu"]'))) return;
      if (e.key === 'Escape' && !bulkProgress && !selectionBusy && !modToDelete) {
        setSelectMode(false);
        setSelectedIds(new Set());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectMode, bulkProgress, selectionBusy, modToDelete, setSelectedIds]);

  const handleDeleted = (target: DeleteModsTarget) => {
    setModToDelete(null);
    if (target.isBulk) exitSelectMode();
  };

  const isEntrySelected = (entry: ModEntry): boolean => {
    if (entry.kind === 'single') return selectedIds.has(entry.mod.id);
    return entry.variants.length > 0 && entry.variants.every((v) => selectedIds.has(v.id));
  };

  const selectedMods = useMemo(
    () => (selectedIds.size === 0 ? [] : mods.filter((m) => selectedIds.has(m.id))),
    [mods, selectedIds],
  );
  // Grouping as variants is local-only. Merged outputs also stay standalone:
  // their card is the only route to contents, unmerge, and share-code recovery.
  const groupSelectionEligibility = useMemo(
    () => localVariantSelectionEligibility(selectedMods),
    [selectedMods],
  );
  const canGroupSelectionAsVariants = groupSelectionEligibility.eligible;

  // Make the selection one mod with N variants. Every member adopts the first
  // one's name (main does that), so the group card has a coherent title.
  const handleBulkGroupVariants = async () => {
    if (!canGroupSelectionAsVariants) return;
    const targets = selectedMods.map((m) => m.id);
    try {
      await setLocalVariantGroup(targets, { mode: 'mint' });
      showToast(t('installed.variants.grouped', { count: targets.length }), { tone: 'success' });
      exitSelectMode();
    } catch (err) {
      showToast(
        t('installed.variants.groupFailed', { error: toastErrorMessage(err) }),
        { tone: 'error' }
      );
    }
  };

  // Callers snapshot `targets` before the loop so the progress total stays
  // stable even as `mods` updates after each toggle.
  const runBulkToggle = async (targets: Mod[], verb: 'Enabling' | 'Disabling') => {
    setBulkProgress({ verb, done: 0, total: targets.length });
    const session = { bulk: true };
    for (let i = 0; i < targets.length; i++) {
      const key = modRestoreKey(targets[i]);
      const current = useAppStore.getState().mods.find(mod => modRestoreKey(mod) === key);
      const enabled = verb === 'Enabling';
      const ok = current ? current.enabled === enabled || await toggleMod(current.id, session) : false;
      setBulkProgress({ verb, done: i + 1, total: targets.length });
      // Stop the batch as soon as we hit the 99-enabled cap rather than firing
      // a failing enable for every remaining selection.
      if (!ok) break;
    }
    setBulkProgress(null);
  };

  const handleBulkEnable = async () => {
    const targets = selectedMods.filter((m) => !m.enabled);
    if (targets.length > 0) await runBulkToggle(targets, 'Enabling');
    exitSelectMode();
  };

  const handleBulkDisable = async () => {
    const targets = selectedMods.filter((m) => m.enabled);
    if (targets.length > 0) await runBulkToggle(targets, 'Disabling');
    exitSelectMode();
  };

  // Open the imprint modal and run the no-network preflight dry-run. Classifies
  // every installed candidate into buckets (eligible / already imprinted /
  // loaded / auto-managed / anomalous) before the user commits, so the confirm
  // step shows exactly what a bulk run would do. A preflight failure closes the
  // modal and surfaces a toast rather than stranding an empty dialog.
  const openImprintModal = useCallback(async () => {
    setImprintState({ phase: 'preflight' });
    try {
      const preflight = await imprintPreflight();
      setImprintState({ phase: 'review', preflight });
    } catch (err) {
      setImprintState(null);
      showToast(
        t('installed.imprintAll.error', { error: err instanceof Error ? err.message : String(err) }),
        { tone: 'error' }
      );
    }
  }, [t]);

  // Commit the bulk imprint: embed a self-identifying addoninfo.txt into every
  // eligible installed VPK the running game hasn't loaded. Streams progress into
  // the modal, then shows the imprinted / skipped / failed report and refreshes
  // the list so freshly-imprinted sizes update. A run-level failure closes the
  // modal and surfaces a toast. The progress subscription is always torn down.
  const handleImprintAllInstalled = useCallback(async () => {
    setImprintState({ phase: 'running', progress: null });
    const unsubscribe = onImprintAllInstalledProgress((progress) => {
      if (!imprintMountedRef.current) return;
      setImprintState({ phase: 'running', progress });
    });
    try {
      const result = await imprintAllInstalled();
      if (!imprintMountedRef.current) return;
      setImprintState({ phase: 'done', result });
      showToast(t('installed.imprintAll.imprintedSummary', { count: result.imprinted }), {
        tone: 'success',
        duration: 2200,
      });
      await loadMods({ silent: true });
    } catch (err) {
      if (!imprintMountedRef.current) return;
      setImprintState(null);
      showToast(
        t('installed.imprintAll.error', { error: err instanceof Error ? err.message : String(err) }),
        { tone: 'error' }
      );
    } finally {
      unsubscribe();
    }
  }, [loadMods, t]);

  const openBulkDeleteConfirm = () => {
    if (selectedMods.length === 0) return;
    setModToDelete({
      mods: selectedMods,
      name: t('installed.delete.bulkCount', { count: selectedMods.length }),
      isGroup: false,
      isBulk: true,
    });
  };

  // Open the merge modal with the current selection. Existing merges are
  // accepted and flattened to their original source VPKs by the backend.
  const openBulkMerge = () => {
    if (selectedMods.length < 2) return;
    setMergeSources(selectedMods);
  };

  const handleMergeConfirm = async ({
    modIds,
    name,
    strict,
  }: {
    modIds: string[];
    name: string;
    strict: boolean;
  }) => {
    if (!mergeSources) return;
    await mergeMods({ modIds, name, strict });
    setMergeSources(null);
    await loadMods();
    exitSelectMode();
  };

  const handleUnmergeConfirm = async () => {
    if (!unmergeTarget) return;
    const target = unmergeTarget;
    setUnmergeTarget(null);
    try {
      const result = await unmergeMod(target.id);
      await loadMods();
      // Surface the missing-sources recovery dialog only when something
      // actually went missing; the common case is a clean unmerge with
      // every source restored. We write the share code to the clipboard
      // BEFORE opening the dialog so its "is on your clipboard now" copy
      // is true regardless of whether the user clicks OK or Close.
      if (result.missingSourceFileNames.length > 0) {
        let copied = false;
        try {
          await navigator.clipboard.writeText(result.shareCode);
          copied = true;
        } catch (err) {
          console.error('[Installed] clipboard write failed:', err);
        }
        setUnmergeResult({ mod: target, result, copied });
      }
    } catch (err) {
      console.error('[Installed] unmerge failed:', err);
      showToast(t('installed.merge.unmergeFailed', { error: err instanceof Error ? err.message : String(err) }), { tone: 'error' });
    }
  };

  const handleCopyShareCode = async (mod: Mod) => {
    if (!mod.merged?.shareCode) return;
    try {
      await navigator.clipboard.writeText(mod.merged.shareCode);
      showToast(t('installed.merge.shareCodeCopiedToast'), { tone: 'success', duration: 2200 });
    } catch (err) {
      console.error('[Installed] clipboard write failed:', err);
      showToast(
        t('installed.actions.copyFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
        { tone: 'error' },
      );
    }
  };

  // Extract one source out of the open merged mod back to a standalone mod.
  // Errors propagate to the modal, which surfaces them inline; on success we
  // refresh the mod list and either re-sync the modal with the rebuilt merge or
  // close it when the merge collapsed (fewer than two sources left).
  const handleExtractMergeSource = async (source: MergedModSource) => {
    if (!mergedContentsMod) return;
    const result = await extractMergeSource(mergedContentsMod.id, source.fileName);
    await loadMods({ silent: true });
    if (result.collapsed) {
      setMergedContentsMod(null);
      showToast(t('installed.merge.mergeDissolved', { name: source.modName }), { tone: 'success', duration: 2200 });
      return;
    }
    setMergedContentsMod(result.merged);
    showToast(t('installed.merge.extracted', { name: source.modName }), { tone: 'success', duration: 2200 });
  };

  const handleAddMergeSources = async (modIds: string[], strict: boolean) => {
    if (!mergedContentsMod) return;
    const targetId = mergedContentsMod.id;
    const result = await addMergeSources(targetId, modIds, strict);
    await loadMods({ silent: true });
    const refreshed = useAppStore.getState().mods.find((mod) => mod.id === targetId) ?? null;
    setMergedContentsMod(refreshed);
    showToast(
      t('mergedContents.addComplete', { count: result.addedFileNames.length }),
      { tone: 'success', duration: 2800 },
    );
  };

  /**
   * Update every outdated source of the open merge in one pass: resolve each
   * stale source to its current GameBanana file, download the replacements as
   * normal installs, then hand them all to a single `replaceMergeSources`
   * rebuild. One rebuild, not one per source.
   *
   * Sources that can't be confidently resolved (no clear replacement, or a
   * download that produced several VPKs with nothing to say which is the
   * replacement) are reported back rather than guessed at. The merge is left
   * alone for those; the per-source extract button is the manual route.
   */
  const handleUpdateMergeSources = async (): Promise<MergeSourceUpdateOutcome> => {
    const targetId = mergedContentsMod?.id;
    const staleFileNames = targetId ? mergedSourceUpdates.get(targetId) : undefined;
    const sources = mergedContentsMod?.merged?.sources ?? [];
    const stale = sources.filter((source) => staleFileNames?.has(source.fileName));
    if (!targetId || !staleFileNames || stale.length === 0) return { updated: 0, skipped: [] };

    const filesByModId = new Map<number, GameBananaFile[]>();
    const categoryByModId = new Map<number, number>();
    for (const [gbId, section] of mergeSourceModIds(stale)) {
      try {
        const details = await getModDetails(gbId, section);
        filesByModId.set(gbId, details.files ?? []);
        if (typeof details.category?.id === 'number') categoryByModId.set(gbId, details.category.id);
      } catch (err) {
        console.warn(`[MergeUpdate] failed to fetch files for GB mod ${gbId}:`, err);
      }
    }

    // Files installed standalone or inside another merge are never re-downloaded,
    // and those installs compete with this merge's sources for the same uploads.
    const plan = planMergeSourceUpdates(
      sources, staleFileNames, filesByModId, installsOutsideMerge(visibleMods, targetId), autoMatchRemainingFiles,
    );
    const skipped: MergeSourceUpdateSkip[] = plan.unresolved.map((entry) => ({
      modName: entry.source.modName,
      reason: entry.reason,
    }));
    if (plan.resolved.length === 0) return { updated: 0, skipped };

    try {
      await createSnapshot('pre-update');
    } catch (err) {
      console.warn('[MergeUpdate] failed to capture pre-update snapshot:', err);
    }

    // Snapshot the install list so each download's output can be identified as
    // the mods that were not there before it ran.
    const replacements: MergeSourceReplacement[] = [];
    for (const entry of plan.resolved) {
      const before = new Set(useAppStore.getState().mods.map((mod) => mod.id));
      const modName = entry.sources[0].modName;
      try {
        // The fresh file only feeds the merge rebuild, so it must not switch
        // off the user's standalone files from the same mod.
        await downloadMod(
          entry.gameBananaId,
          entry.fileId,
          entry.fileName,
          entry.section,
          categoryByModId.get(entry.gameBananaId) ?? 0,
          modName,
          true,
        );
      } catch (err) {
        console.warn(`[MergeUpdate] download failed for ${modName}:`, err);
        for (const source of entry.sources) skipped.push({ modName: source.modName, reason: 'download-failed' });
        continue;
      }
      await loadMods({ silent: true });
      const installed = useAppStore
        .getState()
        .mods.filter((mod) => !before.has(mod.id) && mod.gameBananaFileId === entry.fileId);
      if (installed.length !== 1 || entry.sources.length !== 1) {
        // Zero means the archive yielded nothing usable. Several new VPKs, or
        // several sources cut from one archive, leave nothing that says which
        // VPK replaces which source. Either way whatever landed stays
        // installed as normal mods.
        const reason = installed.length === 0 ? 'download-failed' : 'multi-vpk';
        for (const source of entry.sources) skipped.push({ modName: source.modName, reason });
        continue;
      }
      replacements.push({ oldFileName: entry.sources[0].fileName, newModId: installed[0].id });
    }

    if (replacements.length === 0) return { updated: 0, skipped };

    await replaceMergeSources(targetId, replacements);
    await loadMods({ silent: true });
    setMergedContentsMod(useAppStore.getState().mods.find((mod) => mod.id === targetId) ?? null);
    return { updated: replacements.length, skipped };
  };

  // Surface a non-fatal store notice (e.g. the 99-enabled cap) through the same
  // transient toast, then clear it from the store so it doesn't re-fire.
  useEffect(() => {
    if (!modsNotice) return;
    showToast(modsNotice, { tone: 'warning' });
    clearModsNotice();
  }, [modsNotice, clearModsNotice]);

  /** Apply one state to every file represented by a grouped card. */
  const setGroupEnabled = async (group: Extract<ModEntry, { kind: 'group' }>, enabled: boolean): Promise<boolean> => {
    const targets = group.variants.filter((v) => v.enabled !== enabled);
    const session = { bulk: true };
    for (const v of targets) {
      const current = useAppStore.getState().mods.find(mod => modRestoreKey(mod) === modRestoreKey(v));
      const ok = current ? current.enabled === enabled || await toggleMod(current.id, session) : false;
      if (!ok) {
        return false;
      }
    }
    return true;
  };

  /** Top-level toggle on a grouped card. If anything is enabled, disable the
   *  whole group; otherwise open the picker so the user can choose the files. */
  const handleGroupToggle = async (group: Extract<ModEntry, { kind: 'group' }>) => {
    if (group.enabledVariants.length > 0) {
      return setGroupEnabled(group, false);
    } else {
      setPickerGroupId(group.groupKey);
      return true;
    }
  };

  const isEntryOrderLocked = (entry: ModEntry) =>
    flattenEntries([entry]).some((mod) => isModLoadedInGame(mod, loadedGameModIds));

  /**
   * Reorder a variant relative to one of its picker-siblings. Used by both
   * the chevron up/down buttons and the picker's drag-and-drop. Returns
   * early when the neighbor lives in a different section. Cross-section
   * moves would silently flip a variant's on/off status, which the picker
   * UI explicitly blocks.
   *
   * The picker shows a group's variants sorted by priority, so the
   * before/after semantics match what the user sees: drop "before" puts
   * the source at the neighbor's slot (loads earlier, wins overlapping
   * files); drop "after" puts it just past the neighbor (loads later).
   *
   * Implementation: splice the source out of its section list, re-find the
   * neighbor's index (it may have shifted when source was removed), splice
   * the source back in before/after the neighbor, then pass the full
   * filename list to reorderMods. The backend renumbers densely 1..N
   * inside each section, so the index changes manifest as pak##_ renames
   * on disk.
   */
  const reorderVariantTo = async (
    source: Mod,
    neighbor: Mod,
    position: ReorderPosition
  ) => {
    if (source.id === neighbor.id) return;
    if (source.enabled !== neighbor.enabled) return;

    // Use `visibleMods` so absorbed merge sources aren't passed to
    // reorderMods: their fileNames are recorded in the merged mod's
    // manifest, and a rename would silently break unmerge recovery.
    const isPriority = (mod: Mod) => !!mod.priorityMod || mod.metaKey.startsWith('grimoire/');
    if (source.enabled && isPriority(source) !== isPriority(neighbor)) return;
    if (source.enabled && isPriority(source)) {
      const priorityMods = visibleMods
        .filter((m) => m.enabled && isPriority(m))
        .sort((a, b) => modLoadOrder(a) - modLoadOrder(b));
      const next = priorityMods.slice();
      const srcIdx = next.findIndex((m) => m.id === source.id);
      if (srcIdx === -1) return;
      next.splice(srcIdx, 1);
      const neighborIdx = next.findIndex((m) => m.id === neighbor.id);
      if (neighborIdx === -1) return;
      const insertAt = position === 'before' ? neighborIdx : neighborIdx + 1;
      next.splice(insertAt, 0, source);
      if (next.every((m, i) => m.id === priorityMods[i]?.id)) return;
      await reorderPriorityMods(next.map((m) => m.id));
      return;
    }

    const enabledMods = visibleMods.filter((m) => m.enabled).sort((a, b) => modLoadOrder(a) - modLoadOrder(b));
    const disabledMods = visibleMods.filter((m) => !m.enabled).sort((a, b) => a.priority - b.priority);
    const section = source.enabled ? enabledMods : disabledMods;
    const next = section.slice();
    const srcIdx = next.findIndex((m) => m.id === source.id);
    if (srcIdx === -1) return;
    next.splice(srcIdx, 1);
    const neighborIdx = next.findIndex((m) => m.id === neighbor.id);
    if (neighborIdx === -1) return;
    const insertAt = position === 'before' ? neighborIdx : neighborIdx + 1;
    next.splice(insertAt, 0, source);
    const unchanged = next.every((m, i) => m.id === section[i]?.id);
    if (unchanged) return;

    const full = source.enabled
      ? [...next, ...disabledMods]
      : [...enabledMods, ...next];
    await reorderMods(full.map((m) => m.id));
  };

  /**
   * Convenience wrapper for the chevron buttons in the variant picker.
   * "Up" / "down" map to swapping with the picker-neighbor in the obvious
   * direction; reorderVariantTo handles the section-safety check.
   */
  const moveVariant = async (
    group: Extract<ModEntry, { kind: 'group' }>,
    target: Mod,
    direction: 'up' | 'down'
  ) => {
    const reorderableSiblings = group.variants.filter((v) => v.enabled === target.enabled);
    const idxInPicker = reorderableSiblings.findIndex((v) => v.id === target.id);
    if (idxInPicker === -1) return;
    const neighborIdx = direction === 'up' ? idxInPicker - 1 : idxInPicker + 1;
    if (neighborIdx < 0 || neighborIdx >= reorderableSiblings.length) return;
    const neighbor = reorderableSiblings[neighborIdx];
    await reorderVariantTo(target, neighbor, direction === 'up' ? 'before' : 'after');
  };

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  // Ctrl/Cmd+A: enter select mode (if not already) and select every visible
  // mod after search filtering. Must live above the early returns below so
  // the hook order is stable across renders. The handler reads the latest
  // `selectAllVisible` and `selectMode` via refs that are assigned
  // synchronously further down, after `selectAllVisible` is declared.
  const selectAllVisibleRef = useRef<() => void>(() => {});
  const selectModeRef = useRef(selectMode);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key !== 'a' && e.key !== 'A') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      // Don't hijack Ctrl+A while the user is in a text field: the search
      // bar and any inline editors should keep their native select-all.
      if (tag === 'input' || tag === 'textarea' || (target?.isContentEditable ?? false)) {
        return;
      }
      e.preventDefault();
      if (selectionBusy || bulkProgress) return;
      if (!selectModeRef.current) setSelectMode(true);
      selectAllVisibleRef.current();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [selectionBusy, bulkProgress]);

  // Completed downloads refresh mods persistently via listenForDownloadLibraryChanges in App.
  const ignoreConflictsByDefault = settings?.ignoreConflictsByDefault ?? false;
  useEffect(() => {
    void useConflictsStore.getState().ensureForMods(mods, { ignoreByDefault: ignoreConflictsByDefault });
  }, [mods, ignoreConflictsByDefault]);

  const { pickerGroupId, pickerEntry, setPickerGroupId, renamePickerMod, swapTargets, beginSwap, toggleVariant } = useInstalledModSwap(allEntries, taxonomyContext, indexedSwapTargets);

  // List membership, deliberately kept OUT of entryFacetMeta: that cache is
  // independent of list assignments, so folding list ids into it would
  // either show stale membership after an assignment or force the whole facet
  // cache to be thrown away on every click. A separate index keyed the same way
  // stays correct and costs one Map lookup.
  const listMembership = useMemo(() => buildListMembershipIndex(modLists), [modLists]);
  // Per-entry list ids with identities that persist across renders (plus the
  // module-level EMPTY_LIST_IDS fallback), same contract as entryConflicts.
  const entryListIds = useMemo(() => {
    if (listMembership.size === 0) return EMPTY_ENTRY_LIST_IDS_MAP;
    const byKey = new Map<string, string[]>();
    for (const entry of allEntries) {
      const ids = listMembership.get(entryDisabledPreferenceKey(entry));
      if (ids?.length) byKey.set(entry.key, ids);
    }
    return byKey;
  }, [allEntries, listMembership]);
  // Counts shown in the filter popover and the manage dialog. Live entries only,
  // so an orphaned key (uninstalled mod) never inflates a list's count.
  const listCounts = useMemo(
    () => (modLists.length === 0 ? EMPTY_LIST_COUNTS_MAP : countLiveMembers(modLists, new Set(allEntries.map(entryDisabledPreferenceKey)))),
    [modLists, allEntries]
  );
  // Shaped for FilterCheckList, which the TAGS block uses too.
  const listFilterOptions = useMemo(
    () => modLists.map((list) => ({ key: list.id, label: list.name, count: listCounts.get(list.id) ?? 0 })),
    [modLists, listCounts]
  );

  // Conflict arrays per entry key, with identities that persist across
  // renders (plus the module-level EMPTY_CONFLICTS fallback) so memoized
  // cards only re-render when their own conflicts change.
  const entryConflicts = useMemo(() => {
    if (conflictMap.size === 0) return EMPTY_ENTRY_CONFLICTS_MAP;
    const byKey = new Map<string, ModConflict[]>();
    for (const entry of allEntries) {
      if (entry.kind === 'single') {
        const conflicts = conflictMap.get(entry.mod.id);
        if (conflicts?.length) byKey.set(entry.key, conflicts);
      } else {
        const aggregate: ModConflict[] = [];
        for (const variant of entry.variants) {
          if (!variant.enabled) continue;
          const conflicts = conflictMap.get(variant.id);
          if (conflicts) aggregate.push(...conflicts);
        }
        if (aggregate.length) byKey.set(entry.key, aggregate);
      }
    }
    return byKey;
  }, [allEntries, conflictMap]);

  // Entry-level handlers for the memoized cards. useStableCallback keeps
  // their identities fixed while the bodies see fresh state; the per-card
  // closures over these live inside InstalledEntryCard, behind its memo
  // boundary, so none of this re-renders the grid.
  const openEntryDetails = useStableCallback((mod: Mod) => {
    if (mod.merged) setMergedContentsMod(mod);
    else if (canJoinLocalVariantGroup(mod)) {
      const entry = allEntries.find(entry => entry.kind === 'single' ? entry.mod.id === mod.id : entry.variants.some(variant => variant.id === mod.id));
      if (entry) setPickerGroupId(entry.key);
    }
    else if (mod.gameBananaId) void openModDetails(mod);
  });
  const openEntryPicker = useStableCallback((groupKey: string) => {
    setPickerGroupId(groupKey);
  });
  const openEntryGroupDetails = useStableCallback((entry: ModEntry) => {
    void openModDetails(entryDetailsAnchor(entry, (id) => updatesAvailable.has(id)));
  });
  // Open an artist's page inside Grimoire by entering Browse's artist mode (the
  // grid scoped to that submitter), the same surface the artist card in a mod's
  // details opens.
  const openArtistPage = useStableCallback((artist: BrowseArtistRef) => {
    if (!artist?.id || artist.id <= 0) return;
    closeModDetails();
    setBrowseUi({ submitter: artist });
    navigate('/browse');
  });
  // Kebab-menu entry point: we don't store the submitter locally, so resolve it
  // from the catalog cache first (instant when the mod is mirrored) and fall
  // back to a live details fetch before opening the artist page.
  const viewEntryAuthor = useStableCallback(async (mod: Mod) => {
    if (!mod.gameBananaId) return;
    try {
      const cached = await window.electronAPI.getCachedMod(mod.gameBananaId, mod.sourceSection ?? 'Mod').catch(() => null);
      let artist: BrowseArtistRef | undefined =
        cached?.submitterId && cached.submitterId > 0
          ? { id: cached.submitterId, name: cached.submitterName ?? t('modDetails.meta.artist'), profileUrl: cached.profileUrl }
          : undefined;
      if (!artist) {
        const details = await getModDetails(mod.gameBananaId, mod.sourceSection ?? 'Mod', {
          includeSubmitter: true,
        });
        const s = details.submitter;
        if (s && s.id > 0) {
          artist = { id: s.id, name: s.name, avatarUrl: s.avatarUrl, profileUrl: s.profileUrl, kofiUrl: s.kofiUrl };
        }
      }
      if (!artist) {
        showToast(t('installed.actions.authorPageNotFound'), { tone: 'error' });
        return;
      }
      openArtistPage(artist);
    } catch (err) {
      showToast(t('installed.card.openAuthorPageFailed', { error: err instanceof Error ? err.message : String(err) }), {
        tone: 'error',
      });
    }
  });
  const toggleEntry = useStableCallback((entry: ModEntry) => {
    return entry.kind === 'group' ? handleGroupToggle(entry) : toggleMod(entry.mod.id);
  });
  const toggleEntryFavorite = useStableCallback((entry: ModEntry) => {
    toggleFavorite(entryDisabledPreferenceKey(entry));
  });

  // List mutations follow the same persist-outside-the-updater rule as the
  // favorite toggle above: modLists.ts is pure, this commits the result.
  const commitModLists = useStableCallback((next: ModList[]) => {
    writeStoredModLists(next);
    setModLists(next);
  });
  const toggleEntryList = useStableCallback((entry: ModEntry, listId: string) => {
    commitModLists(toggleListMembership(modLists, listId, entryDisabledPreferenceKey(entry)));
  });
  const openCreateListFor = useStableCallback((entry: ModEntry) => setCreatingList({ keys: [entryDisabledPreferenceKey(entry)], modName: entryName(entry) }));
  // Create, and file the entry the dialog was opened from into the new list.
  // createList reuses an existing list when the name matches, so typing the
  // name of a list you already have files it there instead of duplicating.
  // Filing is add-only for exactly that reason: a toggle here would un-file a
  // mod that is already in the list whose name was typed.
  // With nothing to file (Manage's create box), a taken name changes nothing,
  // so it reports null and the dialog says the name is in use.
  const createModList = useStableCallback((name: string, keys: readonly string[]): string | null => {
    const { lists, id } = createList(modLists, name, keys);
    const existing = modLists.find((list) => list.id === id);
    if (!id || (existing && keys.length === 0)) return null;
    commitModLists(lists);
    updateListPreferences({ ...listPreferences, collapsed: listPreferences.collapsed.filter((key) => key !== id) });
    setSearchListState((current) => ({ ...current, collapsed: current.collapsed.filter((key) => key !== id) }));
    showToast(keys.length > 0 ? t('installed.lists.addedTo', { name: existing?.name ?? name }) : t('installed.lists.created', { name }), { tone: 'success' });
    return id;
  });
  const renameModList = useStableCallback((id: string, name: string) => {
    // renameList no-ops on a rejected name (blank, or taken by another list)
    // and reports which happened; the dialog uses this to restore the field
    // and explain why.
    const { lists, applied } = renameList(modLists, id, name);
    if (applied) commitModLists(lists);
    return applied;
  });
  const deleteModList = useStableCallback((id: string) => {
    commitModLists(deleteList(modLists, id));
    updateListPreferences({ ...listPreferences, collapsed: listPreferences.collapsed.filter((key) =>
      key !== id) });
    // Drop the selection too, or the grid keeps filtering on a list that no
    // longer exists and shows an empty shelf with no visible cause.
    setListFilter((prev) => prev.filter((selected) => selected !== id));
  });
  // A fully disabled group enables only its primary, same as picking one file
  // in the variant picker: variants are usually alternatives that conflict.
  const setModListEnabled = useStableCallback(async (id: string, enabled: boolean) => {
    if (bulkProgress) return;
    const keys = new Set(modLists.find((list) => list.id === id)?.keys);
    const targets = allEntries
      .filter((entry) => keys.has(entryDisabledPreferenceKey(entry)))
      .flatMap((entry) => {
        if (entry.kind === 'single') return entry.mod.enabled === enabled ? [] : [entry.mod];
        if (!enabled) return entry.enabledVariants;
        return entry.enabledVariants.length > 0 ? [] : [entry.primary];
      });
    if (targets.length > 0) await runBulkToggle(targets, enabled ? 'Enabling' : 'Disabling');
  });
  // "Start with only this mod enabled": solo the entry (disable everything else)
  // then launch. For a group we keep its already-enabled variants, or enable
  // every variant when the whole group is currently off. The prior enabled set
  // is snapshotted by soloMod for the restore banner.
  const soloLaunchEntry = useStableCallback(async (entry: ModEntry) => {
    if (soloBusyRef.current) return;
    soloBusyRef.current = true;
    setSoloBusy(true);
    try {
      const targetMods =
        entry.kind === 'group'
          ? (entry.enabledVariants.length > 0 ? entry.enabledVariants : entry.variants)
          : [entry.mod];
      const targetKeys = targetMods.map(modRestoreKey);
      const label = entry.kind === 'group' ? entry.primary.name : entry.mod.name;
      const { applied, failures, reason } = await soloMod(targetKeys, label);
      if (!applied) {
        if (reason === 'missing') {
          showToast(t('installed.solo.targetMissing'), { tone: 'error' });
        } else if (reason === 'gameRunning') {
          showToast(t('common.gameRunningWarning'), { tone: 'warning' });
        }
        return;
      }
      if (reason === 'safety') {
        showToast(t('installed.solo.safety', { name: label }), { tone: 'warning' });
        return;
      }
      if (failures > 0) {
        showToast(t('installed.solo.partial', { count: failures }), { tone: 'warning' });
      }
      try {
        await launchModded();
      } catch (err) {
        showToast(String(err).replace(/^Error:\s*/, ''), { tone: 'error' });
      }
    } finally {
      soloBusyRef.current = false;
      setSoloBusy(false);
    }
  });
  const restoreSolo = useStableCallback(async () => {
    if (soloBusyRef.current) return;
    soloBusyRef.current = true;
    setSoloBusy(true);
    try {
      const { failures } = await restoreSoloMods();
      if (failures > 0) {
        showToast(t('installed.solo.restorePartial', { count: failures }), { tone: 'warning' });
      }
    } finally {
      soloBusyRef.current = false;
      setSoloBusy(false);
    }
  });
  const deleteEntry = useStableCallback((entry: ModEntry) => {
    if (entry.kind === 'group') {
      setModToDelete({
        mods: entry.variants,
        name: entry.primary.name,
        isGroup: true,
      });
    } else {
      setModToDelete({ mods: [entry.mod], name: entry.mod.name, isGroup: false });
    }
  });
  const viewEntryImprint = useStableCallback((mod: Mod) => setImprintDetailsMod(mod));
  // Picker title edits preserve the current artwork and NSFW setting.
  const renameLocalMod = useStableCallback(async (mod: Mod, newName: string) => {
    await editLocalInstalledMod(mod, {
      name: newName,
      thumbnailDataUrl: mod.thumbnailUrl,
      nsfw: mod.nsfw,
    });
  });

  // LOCAL VARIANT GROUPS
  //
  // Grouping is derived from `localGroupId` (see lib/variantGroups.ts), so the
  // grid regroups on its own once main has written the sidecars: none of these
  // handlers touch entry state.
  const openAddVariant = useStableCallback((entry: ModEntry, pendingPaths?: string[]) => {
    const members = entry.kind === 'group' ? entry.variants : [entry.mod];
    setAddVariantTarget({
      modIds: members.map((m) => m.id),
      // Null for a standalone mod: importVariantsIntoGroup mints the group at
      // import time, so a dialog the user cancels leaves no stray id behind.
      groupId: members[0]?.localGroupId ?? null,
      modName: entry.kind === 'group' ? entry.primary.name : entry.mod.name,
      nsfw: members.some(mod => !!mod.nsfw),
      pendingPaths,
    });
  });
  const importVariantsIntoGroup = useStableCallback(async (items: ImportCustomModArgs[]) => {
    const target = addVariantTarget;
    if (!target) return [];
    let groupId = target.groupId;
    if (!groupId) {
      groupId = await setLocalVariantGroup(target.modIds, { mode: 'mint' });
      if (!groupId) throw new Error(t('installed.variants.createGroupFailed'));
      // Remember it: the dialog stays open on a partial failure, and the retry
      // must land in this group rather than mint a second one.
      const minted = groupId;
      setAddVariantTarget((prev) =>
        prev ? { ...prev, groupId: minted, mintedGroupId: minted } : prev
      );
    }
    // Every row joins the group under the group's name; the per-file label
    // comes from the archive folder or filename, stamped by the import itself.
    return importCustomMods(
      items.map((item) => ({ ...item, name: target.modName, localGroupId: groupId }))
    );
  });
  // Closing without a single file landing undoes a mint from this dialog: the
  // lone member would otherwise keep a group id nothing else shares (harmless
  // on screen, since a one-member group renders as a plain card, but it is
  // state the user never asked for).
  const closeAddVariant = useStableCallback(() => {
    const target = addVariantTarget;
    setAddVariantTarget(null);
    if (!target?.mintedGroupId) return;
    // Read the store, not this render's `mods`: a successful import closes the
    // dialog immediately after updating the store, before React has re-rendered
    // this page, and the stale list would look like nothing joined.
    const members = useAppStore
      .getState()
      .mods.filter((m) => m.localGroupId === target.mintedGroupId);
    if (members.length !== 1) return;
    void setLocalVariantGroup([members[0].id], { mode: 'clear' }).catch(() => {
      // Best effort: the id is invisible either way.
    });
  });
  const reportVariantImport = useStableCallback((results: ImportCustomModResult[]) => {
    const imported = results.reduce((total, r) => total + (r.ok ? r.imported : 0), 0);
    const failed = results.filter((r) => !r.ok);
    if (imported > 0) {
      showToast(t('installed.batchImport.addedVariantsToast', { count: imported }), {
        tone: 'success',
      });
    }
    if (failed.length > 0) {
      showToast(
        t('installed.batchImport.failedToast', { count: failed.length, error: failed[0].error ?? '' }),
        { tone: 'error', duration: 9000 }
      );
    }
  });
  // Detach ONE file from a group. Main dissolves the group when this would
  // leave a single member behind, so no orphan id lingers.
  const detachVariant = useStableCallback(async (variant: Mod) => {
    try {
      await setLocalVariantGroup([variant.id], { mode: 'clear' });
      showToast(t('installed.variants.detached'), { tone: 'success' });
    } catch (err) {
      showToast(
        t('installed.variants.groupFailed', { error: toastErrorMessage(err) }),
        { tone: 'error' }
      );
    }
  });
  const setEntryTags = useStableCallback(async (entry: ModEntry, tags: Mod['tagOverrides'] | null) => {
    const variants = entry.kind === 'group' ? entry.variants : [entry.mod];
    const primary = entry.kind === 'group' ? entry.primary : entry.mod;
    for (const change of installedTagChangesForVariants(primary, variants, tags, taxonomyContext)) {
      await useAppStore.getState().setModTags(change.mod.id, change.tags);
    }
  });
  const setEntryPriority = useStableCallback(async (entry: ModEntry, priority: boolean) => {
    const ids = entry.kind === 'group' ? entry.variants.map((variant) => variant.id) : [entry.mod.id];
    await setModsPriorityFolder(ids, priority);
  });
  const fixUnknownEntry = useStableCallback((mod: Mod) => openUnknownModFix(mod, 'single'));
  // Bridge the later load-order handler through a stable callback.
  const commitLoadPositionRef = useRef<(modId: string, newPosition: number) => Promise<void>>(
    () => Promise.resolve()
  );
  const commitEntryPriority = useStableCallback((modId: string, newPosition: number) =>
    commitLoadPositionRef.current(modId, newPosition)
  );
  const unmergeEntry = useStableCallback((mod: Mod) => setUnmergeTarget(mod));
  const copyEntryShareCode = useStableCallback((mod: Mod) => void handleCopyShareCode(mod));
  const selectToggleEntry = useStableCallback((entry: ModEntry, shiftKey: boolean, occurrenceKey: string = entry.key) => {
    if (selectionBusy || bulkProgress) return;
    setSelectMode(true);
    toggleSelection({ key: occurrenceKey, ids: entrySelectionIds(entry) }, shiftKey);
  });

  const conflictCount = conflictPairCount;
  const unknownFilterCacheById = useMemo(() => {
    const map: Record<string, UnknownModFilterGuess> = {};
    for (const mod of unknownMods) {
      const cached = unknownFilterCache[unknownModCacheKey(mod)] ?? unknownFilterCache[mod.id];
      if (cached) map[mod.id] = cached;
    }
    return map;
  }, [unknownMods, unknownFilterCache]);
  // Auto-matching against GameBanana (CRC + filter search) is the rate-
  // limited path. Gated behind an experimental toggle while it's being
  // reworked; when off, only the manual "Make Custom Mod" path is offered.
  const autoMatchEnabled = settings?.experimentalUnknownModMatching ?? false;
  const selectedUnknownState = unknownFilterGuess
    ? {
        mod: unknownFilterGuess.mod,
        loading: unknownFilterPendingIds.has(unknownFilterGuess.mod.id),
        result: getUnknownCache(unknownFilterGuess.mod) ?? unknownFilterGuess.result,
        error: unknownFilterPendingIds.has(unknownFilterGuess.mod.id)
          ? undefined
          : unknownFilterErrors[unknownFilterGuess.mod.id] ?? unknownFilterGuess.error,
        cancelled: unknownFilterPendingIds.has(unknownFilterGuess.mod.id) ? false : unknownFilterGuess.cancelled,
        progress: unknownDetectionProgress[unknownFilterGuess.mod.id],
      }
    : null;

  const { tagOptions, tagOrder } = useMemo(
    () => getCachedInstalledTagOrder(rawTagOptions, t, pathsByModel, savedTagOrder),
    [rawTagOptions, t, pathsByModel, savedTagOrder],
  );
  const createCustomTag = (name: string) => {
    if (!tagScope || tagOptions.some(tag => tag.label.toLocaleLowerCase() === name.trim().slice(0, 80).toLocaleLowerCase())) return false;
    return useInstalledTagsStore.getState().create(tagScope, name);
  };
  const renameCustomTag = (key: string, name: string) => {
    if (!tagScope || !key.startsWith('custom:') || tagOptions.some(tag => tag.key !== key && tag.label.toLocaleLowerCase() === name.trim().slice(0, 80).toLocaleLowerCase())) return false;
    return useInstalledTagsStore.getState().rename(tagScope, key.slice(7), name);
  };
  const deleteCustomTag = (key: string) => {
    if (!tagScope || !key.startsWith('custom:')) return;
    useInstalledTagsStore.getState().remove(tagScope, key.slice(7));
    setTagFilter(previous => previous.filter(tag => tag !== key));
    setExcludedTagFilter(previous => previous.filter(tag => tag !== key));
  };
  const removedCount = useMemo(
    () => (removedMods.size === 0 ? 0 : allEntries.filter(entry => entryRemoval(entry, removedMods)).length),
    [removedMods, allEntries],
  );
  const enabledCount = enabledEntries.length;
  const disabledCount = disabledEntries.length;
  const priorityModCount = priorityByLoadOrder.length;
  const enabledModCount = numberedByLoadOrder.length;

  const handleCopyEnabledMods = async () => {
    // Use the same enabled list the UI shows (visibleMods / load order), not the
    // raw store: that includes Locker-managed VPKs the Installed grid hides.
    const names = enabledByLoadOrder.map((m) => m.name);
    if (names.length === 0) return;
    try {
      await navigator.clipboard.writeText(names.join('\n'));
      showToast(t('installed.actions.copyEnabledToast', { count: names.length }), {
        tone: 'success',
        duration: 2200,
      });
    } catch (err) {
      showToast(
        t('installed.actions.copyFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
        { tone: 'error' },
      );
    }
  };

  // Filter by search query (substring on name), source (GameBanana vs local
  // import), hero, tags, and user lists, then optionally re-sort. Status
  // (enabled/disabled) is applied per-section below. Drag-and-drop reorder is
  // disabled whenever any of these is active (see viewIsReorderable) because the
  // displayed order no longer maps to load-order priority; the canonical
  // priority order lives on enabledEntries/compactOrder and is untouched.
  const deferredSearch = useDeferredValue(search);
  const searchNeedle = deferredSearch.trim().toLowerCase();
  const toggleList = (key: string) => {
    if (searchNeedle) {
      const next = new Set(searchListState.query === searchNeedle ? searchListState.collapsed : []);
      if (!next.delete(key)) next.add(key);
      setSearchListState({ query: searchNeedle, collapsed: [...next] });
      return;
    }
    const next = new Set(collapsedLists);
    if (!next.delete(key)) next.add(key);
    updateListPreferences({ ...listPreferences, collapsed: [...next] });
  };
  // Both toggles on (length 2) = no filtering on that axis.
  const sourceActive = sourceSel.length !== 2;
  const statusActive = statusSel.length !== 2;
  const heroActive = heroFilter.length > 0;
  const filtersActive =
    sourceActive || statusActive || removedOnly || heroActive || tagFilter.length > 0 || excludedTagFilter.length > 0 || listFilter.length > 0;
  const sortActive = sortMode !== 'priority';
  const viewIsReorderable = !listsView && !searchNeedle && !filtersActive && !sortActive;
  const disabledAlphabetical = disabledSortMode === 'name';
  const filteredEntries = useMemo(() => {
    const unfiltered = !searchNeedle && !sourceActive && !removedOnly && !heroActive && tagFilter.length === 0 && excludedTagFilter.length === 0 && listFilter.length === 0;
    if (unfiltered) {
      return getCachedUnfilteredVisibleEntries({
        enabledEntries,
        disabledEntries,
        entryFacetMeta,
        taxonomyContext,
        sortMode,
        includeEnabled: statusSel.includes('enabled'),
        includeDisabled: statusSel.includes('disabled'),
        disabledAlphabetical,
        disabledOrder,
        disabledFavorites,
      });
    }

    const heroFilterSet = heroFilter.length > 0 ? new Set(heroFilter) : null;
    const tagFilterSet = tagFilter.length > 0 ? new Set(tagFilter) : null;
    const excludedTagSet = excludedTagFilter.length > 0 ? new Set(excludedTagFilter) : null;
    const listFilterSet = listFilter.length > 0 ? new Set(listFilter) : null;
    const allowLocal = sourceSel.includes('local');
    const allowGb = sourceSel.includes('gamebanana');
    const sourceFilterActive = allowLocal !== allowGb;

    const matchesAllFilters = (entry: ModEntry) => {
      const meta = entryFacetMeta.get(entry.key);
      if (searchNeedle) {
        const hay = meta?.searchTextLower ?? entryName(entry).toLowerCase();
        if (!hay.includes(searchNeedle) && !(isComplockEntry(entry) && ('complock ' + hay).includes(searchNeedle))) return false;
      }
      if (sourceFilterActive || (!allowLocal && !allowGb)) {
        if (!matchesInstalledSourceFilter(entry, sourceSel)) return false;
      }
      if (removedOnly && !entryRemoval(entry, removedMods)) return false;
      if (heroFilterSet) {
        const heroes = meta?.heroNames ?? entryHeroNames(entry, taxonomyContext);
        if (!heroes.some((hero) => heroFilterSet.has(hero))) return false;
      }
      if (tagFilterSet || excludedTagSet) {
        const tags = meta?.tags ?? entryTags(entry, taxonomyContext);
        if (tagFilterSet && !tags.some((tag) => tagFilterSet.has(tag.key))) return false;
        if (excludedTagSet && tags.some((tag) => excludedTagSet.has(tag.key))) return false;
      }
      if (listFilterSet) {
        const ids = entryListIds.get(entry.key) ?? EMPTY_LIST_IDS;
        if (!ids.some((id) => listFilterSet.has(id))) return false;
      }
      return true;
    };
    const sortEntries = (entries: ModEntry[]) => sortInstalledEntries(entries, sortMode,
      entry => entryFacetMeta.get(entry.key)?.heroNames ?? entryHeroNames(entry, taxonomyContext));
    const filteredEnabled = enabledEntries.filter(matchesAllFilters);
    const filteredDisabled = disabledEntries.filter(matchesAllFilters);
    const visibleEnabled = statusSel.includes('enabled')
      ? (sortMode === 'priority' ? filteredEnabled : sortEntries(filteredEnabled))
      : [];
    const defaultSortedDisabled = sortMode === 'priority' ? filteredDisabled : sortEntries(filteredDisabled);
    const disabledDefaultIndex = new Map(
      defaultSortedDisabled.map((entry, index) => [entry.key, index])
    );
    const visibleDisabled = statusSel.includes('disabled')
      ? [...defaultSortedDisabled].sort(createDisabledEntryComparator({
          favorites: disabledFavorites,
          manualOrder: sortActive || disabledAlphabetical ? [] : disabledOrder,
          keyOf: entryDisabledPreferenceKey,
          fallback: !sortActive && disabledAlphabetical
            ? (left, right) =>
                entryName(left).localeCompare(entryName(right), undefined, { sensitivity: 'base' })
            : (left, right) =>
                (disabledDefaultIndex.get(left.key) ?? 0) - (disabledDefaultIndex.get(right.key) ?? 0),
        }))
      : [];
    return { visibleEnabled, visibleDisabled };
  }, [searchNeedle, sourceActive, heroActive, sourceSel, removedOnly, removedMods, heroFilter, tagFilter, excludedTagFilter, listFilter, entryFacetMeta, taxonomyContext, entryListIds, sortMode, sortActive, statusSel, enabledEntries, disabledEntries, disabledAlphabetical, disabledOrder, disabledFavorites]);
  const { visibleEnabled, visibleDisabled, components } = useMemo(
    () => collectComplockEntries(filteredEntries, selectMode), [filteredEntries, selectMode],
  );
  const totalMatches = visibleEnabled.length + visibleDisabled.length + components.length;
  const showComponentsFirst = !!searchNeedle || components.some(mod => mod.complock?.pauseState === 'paused-patch');
  const collection = components.length > 0 && (
    <ComplockCollection mods={components} searching={!!searchNeedle} onUpdates={() => setUpdateAllConfirmOpen(true)} />
  );
  const listGroups = useMemo(
    () => (listsView ? buildInstalledListGroups([...visibleEnabled, ...visibleDisabled], modLists, listPreferences.unlistedOrder) : EMPTY_LIST_GROUPS),
    [listsView, visibleEnabled, visibleDisabled, modLists, listPreferences.unlistedOrder],
  );
  const activeCollapsedLists = useMemo(
    () => (searchNeedle ? new Set(searchListState.query === searchNeedle ? searchListState.collapsed : []) : collapsedLists),
    [searchNeedle, searchListState, collapsedLists],
  );
  useLayoutEffect(() => {
    getVisibleSelectionRef.current = () => (
      listsView
        ? listSelectionEntries(listGroups, activeCollapsedLists)
        : visibleSelectionEntries(visibleEnabled, visibleDisabled, enabledCollapsed, disabledCollapsed)
    );
  }, [listsView, listGroups, activeCollapsedLists, visibleEnabled, visibleDisabled, enabledCollapsed, disabledCollapsed]);
  const selectedListKeys = useMemo(
    () => (selectedMods.length === 0 ? [] : [...new Set(selectedMods.map(modPreferenceKey))]),
    [selectedMods],
  );
  const fileSelection = (id: string, add: boolean) => {
    const selectedKeys = new Set(selectedListKeys);
    commitModLists(add
      ? selectedListKeys.reduce((next, key) => addListMembership(next, id, key), modLists)
      : modLists.map((list) => list.id === id ? { ...list, keys: list.keys.filter((key) => !selectedKeys.has(key)) } : list));
  };
  const detailsNavigationEntries = useMemo(() => {
    if (!detailsSourceModId) return [];
    const navigationEntries = listsView
      ? [...new Map(visibleListOccurrences(listGroups, activeCollapsedLists).map(({ entry }) => [entry.key, entry])).values()]
      : [...visibleEnabled, ...visibleDisabled];
    return navigationEntries.filter((entry) => typeof entryPrimaryMod(entry).gameBananaId === 'number');
  }, [detailsSourceModId, listsView, listGroups, activeCollapsedLists, visibleEnabled, visibleDisabled]);
  const detailsNavigationIndex = detailsSourceModId
    ? detailsNavigationEntries.findIndex((entry) =>
        entry.kind === 'single'
          ? entry.mod.id === detailsSourceModId
          : entry.variants.some((variant) => variant.id === detailsSourceModId)
      )
    : -1;
  const previousDetailsEntry =
    detailsNavigationIndex > 0 ? detailsNavigationEntries[detailsNavigationIndex - 1] : undefined;
  const nextDetailsEntry =
    detailsNavigationIndex >= 0 && detailsNavigationIndex < detailsNavigationEntries.length - 1
      ? detailsNavigationEntries[detailsNavigationIndex + 1]
      : undefined;
  const navigateToDetailsEntry = (entry: ModEntry) => {
    void openModDetails(entryDetailsAnchor(entry, (id) => updatesAvailable.has(id)));
  };

  const selectAllVisible = () => {
    setSelectedIds(new Set(
      getVisibleSelection().flatMap((entry) => entry.ids)
    ));
  };

  // Keep the Ctrl/Cmd+A handler (installed above) pointed at the latest
  // closures. Synchronous assignment keeps them current for keyboard events.
  selectAllVisibleRef.current = selectAllVisible;
  selectModeRef.current = selectMode;

  const resetDragState = () => {
    setDraggingKey(null);
    setDraggingSection(null);
    setDragDraftOrder(null);
  };

  const resetDragStateAfterDrop = () =>
    new Promise<void>((resolve) => {
      window.setTimeout(() => {
        resetDragState();
        dropCommitPendingRef.current = false;
        resolve();
      }, DROP_STATE_RESET_DELAY_MS);
    });

  /** Locate the entry that holds a given mod id within a section's entries. */
  const findEntryForModId = useCallback((entries: ModEntry[], id: string): ModEntry | undefined => {
    return entries.find((e) =>
      e.kind === 'single' ? e.mod.id === id : e.variants.some((v) => v.id === id)
    );
  }, []);

  const expandEntryLists = useStableCallback((entry: ModEntry) => {
    if (!listsView) return;
    const reveal = new Set(buildInstalledListGroups([entry], modLists)
      .filter((list) => list.entries.length > 0).map((list) => list.id));
    const collapsed = listPreferences.collapsed.filter((key) => !reveal.has(key));
    if (collapsed.length !== listPreferences.collapsed.length) {
      updateListPreferences({ ...listPreferences, collapsed });
    }
    setSearchListState((current) => {
      const collapsed = current.collapsed.filter((key) => !reveal.has(key));
      return collapsed.length === current.collapsed.length ? current : { ...current, collapsed };
    });
  });

  const openUpdateMenuMod = (modId: string) => {
    const entry = findEntryForModId(allEntries, modId);
    if (!entry) return;
    if (![...visibleEnabled, ...visibleDisabled].some(candidate => candidate.key === entry.key)) {
      setSearch('');
      clearFilters();
    }
    if (isEntryEnabled(entry)) setEnabledCollapsed(false);
    else setDisabledCollapsed(false);
    expandEntryLists(entry);
    setUpdateMenuTargetId(modId);
  };

  const requirementRevealEntry = requirementRevealId
    ? findEntryForModId(allEntries, requirementRevealId) : undefined;
  const updateRevealEntry = updateMenuTargetId
    ? findEntryForModId(allEntries, updateMenuTargetId) : undefined;
  const revealEntryKey = updateRevealEntry?.key ?? requirementRevealEntry?.key ?? null;
  useEffect(() => {
    if (requirementRevealEntry) expandEntryLists(requirementRevealEntry);
  }, [requirementRevealEntry, expandEntryLists]);
  useEffect(() => {
    if (updateMenuTargetId && !updateRevealEntry) setUpdateMenuTargetId(null);
  }, [updateMenuTargetId, updateRevealEntry]);

  useInstalledEntryReveal(installedScrollRef, requirementRevealEntry?.key ?? null, (card) => {
    const remove = () => card.classList.remove('ring-2', 'ring-accent');
    card.classList.add('ring-2', 'ring-accent');
    window.setTimeout(remove, 2500);
    navigate(location.pathname, { replace: true, state: null });
  });

  useInstalledEntryReveal(installedScrollRef, updateRevealEntry?.key ?? null, () => {
    if (!updateRevealEntry) return;
    if (updateRevealEntry.kind === 'group') openEntryPicker(updateRevealEntry.groupKey);
    else openEntryDetails(updateRevealEntry.mod);
    setUpdateMenuTargetId(null);
  });

  const previewEnabled = useMemo(
    () => previewEntriesForDrag(visibleEnabled, 'enabled', dragDraftOrder),
    [visibleEnabled, dragDraftOrder]
  );
  const previewDisabled = useMemo(
    () => previewEntriesForDrag(visibleDisabled, 'disabled', dragDraftOrder),
    [visibleDisabled, dragDraftOrder]
  );
  // dnd-kit broadcasts context changes whenever this array identity changes,
  // even if every key is identical. Keep unrelated page state out of it.
  const enabledSortableKeys = useMemo(() => getCachedEntryKeys(previewEnabled), [previewEnabled]);
  const disabledSortableKeys = useMemo(() => getCachedEntryKeys(previewDisabled), [previewDisabled]);

  const sortableEnabled = viewIsReorderable && !selectMode && !shiftHeld;

  const visibleEntriesForSection = (section: DragSection): ModEntry[] =>
    section === 'enabled' ? visibleEnabled : visibleDisabled;

  const previewEntriesForSection = (section: DragSection): ModEntry[] =>
    section === 'enabled' ? previewEnabled : previewDisabled;

  const handleSortableDragStart = ({ active }: DragStartEvent, section: DragSection) => {
    const activeKey = String(active.id);
    const entry = visibleEntriesForSection(section).find((candidate) => candidate.key === activeKey);
    if (!entry) return;
    setDraggingKey(entry.key);
    setDraggingSection(section);
  };

  const handleSortableDragEnd = async ({ active, over }: DragEndEvent, section: DragSection) => {
    const activeKey = String(active.id);
    const overKey = over ? String(over.id) : null;
    if (!overKey || activeKey === overKey) {
      resetDragState();
      return;
    }

    const entries = visibleEntriesForSection(section);
    const oldIndex = entries.findIndex((entry) => entry.key === activeKey);
    const rawNewIndex = entries.findIndex((entry) => entry.key === overKey);
    if (oldIndex === -1 || rawNewIndex === -1) {
      resetDragState();
      return;
    }
    const newIndex = section === 'enabled'
      ? clampPriorityBandIndex(entries, oldIndex, rawNewIndex)
      : rawNewIndex;
    if (newIndex === oldIndex) {
      resetDragState();
      return;
    }

    const sourceEntry = entries[oldIndex];
    const targetEntry = entries[newIndex];
    if (isReorderBlocked(entries, oldIndex, newIndex, isEntryOrderLocked)) {
      resetDragState();
      return;
    }
    const draftKeys = arrayMove(entries.map((entry) => entry.key), oldIndex, newIndex);
    setDragDraftOrder({ section, keys: draftKeys });
    dropCommitPendingRef.current = true;

    await applyReorder(
      entryRepresentativeId(sourceEntry),
      entryRepresentativeId(targetEntry),
      section,
      draftKeys,
      newIndex > oldIndex
    ).then(resetDragStateAfterDrop, resetDragStateAfterDrop);
  };

  /**
   * Entry-aware drag reorder. Preserves the physical order of all untouched
   * mods (including interleaved multi-variant groups) and splices only the
   * dragged entry's enabled files to the target position.
   */
  const applyReorder = async (
    sourceId: string,
    targetId: string,
    section: DragSection,
    draftKeys: string[],
    placeAfter: boolean
  ): Promise<boolean> => {
    if (sourceId === targetId) return false;
    const entries = section === 'enabled' ? enabledEntries : disabledEntries;
    const sourceEntry = findEntryForModId(entries, sourceId);
    const targetEntry = findEntryForModId(entries, targetId);
    if (!sourceEntry || !targetEntry || sourceEntry.key === targetEntry.key) return false;

    if (section === 'disabled') {
      const orderedEntries = orderEntriesByKeys(entries, draftKeys);
      const nextOrder = orderedEntries.map(entryDisabledPreferenceKey);
      writeStoredDisabledOrder(nextOrder);
      setDisabledOrder(nextOrder);
      return true;
    }

    const sourcePriority = isEntryPriority(sourceEntry);
    const band = sourcePriority ? priorityByLoadOrder : numberedByLoadOrder;
    const movedIds = new Set(
      flattenEntries([sourceEntry])
        .filter((mod) => mod.enabled && isPriorityMod(mod) === sourcePriority)
        .map((mod) => mod.id)
    );
    const targetIds = new Set(
      flattenEntries([targetEntry])
        .filter((mod) => mod.enabled && isPriorityMod(mod) === sourcePriority)
        .map((mod) => mod.id)
    );
    const next = spliceDraggedGroupOrder(band, movedIds, targetIds, placeAfter);
    if (next.length !== band.length || next.every((m, i) => m.id === band[i]?.id)) {
      return false;
    }

    if (sourcePriority) {
      await reorderPriorityMods(next.map((m) => m.id));
      return true;
    }

    await reorderMods(next.map((m) => m.id));
    return true;
  };

  const fixOrder = () => {
    if (compactOrder.length === 0) return;
    reorderMods(compactOrder.map((m) => m.id));
  };

  /**
   * Commit a typed load-order position from the Load editor. The number is a
   * 1-based global position over the enabled mods (1 = loads first), so we move
   * the mod to that index in the global enabled order and hand the full id list
   * to reorderMods, which lays the slots out densely across addon folders. This
   * replaces the old pakNN-rename path, which restarted its number per overflow
   * folder and could collide; repositioning can never "already be in use".
   *
   * Calls the API directly (not the store wrappers) so errors propagate back
   * to PriorityEditor for inline display instead of being swallowed into
   * modsError.
   */
  const commitLoadPosition = async (modId: string, newPosition: number): Promise<void> => {
    const priorityIdx = priorityByLoadOrder.findIndex((m) => m.id === modId);
    if (priorityIdx !== -1) {
      const ordered = priorityByLoadOrder.slice();
      const toIdx = Math.min(Math.max(newPosition - 1, 0), ordered.length - 1);
      if (toIdx === priorityIdx) return;
      const [moved] = ordered.splice(priorityIdx, 1);
      ordered.splice(toIdx, 0, moved);
      await reorderPriorityMods(ordered.map((m) => m.id), { throwOnError: true });
      return;
    }
    const ordered = numberedByLoadOrder.slice();
    const fromIdx = ordered.findIndex((m) => m.id === modId);
    if (fromIdx === -1) throw new Error(t('installed.priorityEditor.modNotFound'));
    // The editor validates 1..N, but a stale render could submit out of range;
    // clamp to a real slot so we never index past the ends.
    const toIdx = Math.min(Math.max(newPosition - 1, 0), ordered.length - 1);
    if (toIdx === fromIdx) return;
    const [moved] = ordered.splice(fromIdx, 1);
    ordered.splice(toIdx, 0, moved);
    await reorderMods(ordered.map((m) => m.id), { throwOnError: true });
  };
  // Keep the stable commitEntryPriority callback (declared above the early
  // returns) pointed at the latest closure. Synchronous assignment, same
  // pattern as selectAllVisibleRef.
  commitLoadPositionRef.current = commitLoadPosition;

  /**
   * Render a single entry as a memoized InstalledEntryCard (which builds the
   * actual ModCard). Centralizes both the "single mod" and "grouped variants"
   * paths so the enabled/disabled sections don't each carry a 40-line inline
   * JSX block. Group cards: see InstalledEntryCard's group branch.
   *
   * Everything passed here is a primitive, a stable reference (memoized
   * entries/conflicts, useStableCallback handlers), or derived per card, so
   * unrelated page state changes leave the card subtrees untouched.
   */
  const doorStuckEnabled = !!settings?.experimentalFoundry;
  const revealNsfwOnHover = settings?.revealNsfwOnHover ?? false;
  const cardPropsFor = (entry: ModEntry, occurrenceKey?: string): InstalledEntryCardProps => {
    const facet = entryFacetMeta.get(entry.key);
    return {
    entry,
    viewMode,
    hideNsfwPreviews: installedHideNsfwPreviews,
    soundVolume,
    groupClickOpensDetails,
    conflicts: entryConflicts.get(entry.key) ?? EMPTY_CONFLICTS,
    updateAvailable:
      entry.kind === 'single'
        ? updatesAvailable.has(entry.mod.id)
        : entry.variants.some((v) => updatesAvailable.has(v.id)),
    removal: entryRemoval(entry, removedMods),
    staleSourceCount:
      entry.kind === 'single' ? (mergedSourceUpdates.get(entry.mod.id)?.size ?? 0) : 0,
    updatableSourceCount:
      entry.kind === 'single' ? (updatableMergeSources.get(entry.mod.id)?.size ?? 0) : 0,
    fixingUnknown: entry.kind === 'single' && unknownFilterPendingIds.has(entry.mod.id),
    loadPosition: isEntryPriority(entry)
      ? priorityPositionById.get(entryRepresentativeId(entry))
      : loadPositionById.get(entryRepresentativeId(entry)),
    loadCount: isEntryEnabled(entry)
      ? isEntryPriority(entry)
        ? priorityModCount
        : enabledModCount
      : 0,
    selectMode,
    shiftHeld,
    selected: isEntrySelected(entry),
    soloBusy,
    favorite: disabledFavorites.has(entryDisabledPreferenceKey(entry)),
    onOpenDetails: openEntryDetails,
    onViewAuthor: viewEntryAuthor,
    onOpenPicker: openEntryPicker,
    onOpenGroupDetails: openEntryGroupDetails,
    onToggle: toggleEntry,
    swapTargets: swapTargets.get(entry.key),
    onSwap: beginSwap,
    onSoloLaunch: soloLaunchEntry,
    onDelete: deleteEntry,
    onAddVariant: openAddVariant,
    onViewImprint: viewEntryImprint,
    onSetTags: setEntryTags,
    onSetPriority: setEntryPriority,
    onFixUnknown: fixUnknownEntry,
    onCommitPriority: listsView || isEntryOrderLocked(entry) ? undefined : commitEntryPriority,
    onUnmerge: unmergeEntry,
    onCopyShareCode: copyEntryShareCode,
    occurrenceKey,
    onSelectToggle: selectToggleEntry,
    onToggleFavorite: toggleEntryFavorite,
    lists: modLists,
    listIds: entryListIds.get(entry.key) ?? EMPTY_LIST_IDS,
    onToggleList: toggleEntryList,
    onCreateList: openCreateListFor,
    t,
    navigate,
    doorStuckEnabled,
    tagScope,
    revealNsfwOnHover,
    cardTaxonomy: facet?.cardTaxonomy,
    doorStuckTarget: facet?.doorStuckTarget,
    previewKeys: facet?.previewKeys,
    };
  };

  const renderEntryCard = (entry: ModEntry) => <InstalledEntryCard {...cardPropsFor(entry)} />;

  const gridClasses = viewMode === 'compact' ? 'grid gap-3' : 'grid gap-4';
  const gridStyle = cardSizeGridStyle;

  const renderSortableSection = (section: DragSection) => {
    const entries = previewEntriesForSection(section);
    // A-Z is a display order, so a drop in the disabled section would have
    // nowhere to be saved. The enabled section keeps its handles either way.
    const sectionSortable =
      sortableEnabled && !(section === 'disabled' && disabledAlphabetical);
    const activeEntry = draggingSection === section
      ? entries.find((entry) => entry.key === draggingKey && !isEntryOrderLocked(entry))
      : undefined;
    return (
      <DndContext
        sensors={sortableSensors}
        collisionDetection={closestCenter}
        onDragStart={(event) => handleSortableDragStart(event, section)}
        onDragEnd={(event) => {
          void handleSortableDragEnd(event, section);
        }}
        onDragCancel={resetDragState}
      >
        <SortableContext
          items={section === 'enabled' ? enabledSortableKeys : disabledSortableKeys}
          strategy={rectSortingStrategy}
        >
          <InstalledVirtualGrid
            entries={entries}
            scrollRef={installedScrollRef}
            scrollElement={viewport}
            initialScrollOffset={installedPageScrollTop}
            gridClassName={gridClasses}
            gridStyle={gridStyle}
            viewMode={viewMode}
            revealEntryKey={revealEntryKey}
            dragging={draggingSection === section && draggingKey !== null}
            draggingKey={draggingSection === section ? draggingKey : null}
            renderEntry={(entry, renderContent, cardWidth) => (
              <SortableEntryCard
                key={entry.key}
                sortableDisabled={!sectionSortable || isEntryOrderLocked(entry)}
                renderContent={renderContent}
                hideQuickDelete={shouldHideQuickDelete(cardWidth)}
                {...cardPropsFor(entry)}
              />
            )}
          />
        </SortableContext>
        {createPortal(
          <DragOverlay zIndex={40} className="pointer-events-none">
            {activeEntry ? (
              <div className="opacity-95 shadow-2xl">
                {renderEntryCard(activeEntry)}
              </div>
            ) : null}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
    );
  };

  if (!activeDeadlockPath) {
    return (
      <EmptyState
        icon={Package}
        title={t('installed.empty.noGamePathTitle')}
        description={t('installed.empty.noGamePath')}
        action={
          <Button onClick={() => navigate('/settings')} icon={Settings}>
            {t('sidebar.openSettings')}
          </Button>
        }
      />
    );
  }

  if (modsLoading) {
    return <InstalledSkeleton viewMode={viewMode} gridStyle={cardSizeGridStyle} />;
  }

  if (modsError) {
    return (
      <EmptyState
        icon={Package}
        title={t('installed.empty.errorTitle')}
        description={modsError ?? undefined}
        variant="error"
        action={<Button onClick={() => loadMods()}>{t('common.actions.retry')}</Button>}
      />
    );
  }

  // No mods at all
  if (mods.length === 0) {
    return (
      <>
        <EmptyState
          icon={Package}
          title={t('installed.empty.noModsTitle')}
          description={t('installed.empty.noMods')}
          action={
            <div className="flex items-center gap-3">
              <Button onClick={() => navigate('/browse')} icon={Search}>
                {t('installed.actions.browseMods')}
              </Button>
              <Button variant="secondary" onClick={() => openBatchImport()} icon={FilePlus}>
                {t('installed.actions.importCustomMod')}
              </Button>
              <ImportSourceMenu onImported={() => void loadMods()} />
            </div>
          }
        />
      </>
    );
  }

  return (
    <div ref={attachViewport} className="h-full overflow-y-auto px-4 pb-5 sm:px-6 [scrollbar-gutter:stable]">
      <InstalledSkinPreview hideNsfw={installedHideNsfwPreviews} />
      <div
        ref={toolbarRef}
        className={`app-sticky-header sticky top-0 z-30 -mx-4 mb-4 border-b border-hl/5 px-4 py-3 sm:-mx-6 sm:px-6 ${
          settings?.sidebarTransparent
            ? 'app-background-fixed'
            : 'bg-bg-primary/95'
        }`}
      >
        <div className="flex flex-wrap items-center gap-2" data-installed-toolbar>
          <div className="flex min-w-0 flex-1 basis-80 flex-wrap items-center gap-2">
            <div className="relative min-w-[11rem] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
              <input type="text" value={search}
                onChange={event => { setSearch(event.target.value); setSearchListState({ query: '', collapsed: [] }); }}
                placeholder={t('installed.filters.searchPlaceholder')}
                className={`h-[38px] w-full rounded-sm border border-border bg-bg-secondary pl-8 ${search ? 'pr-8' : 'pr-3'} text-sm text-text-primary placeholder:text-text-primary/55 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent`} />
              {search && <button type="button"
                onClick={() => { setSearch(''); setSearchListState({ query: '', collapsed: [] }); }}
                aria-label={t('installed.filters.clearSearch')} title={t('installed.filters.clearSearch')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer rounded-sm p-1 text-text-secondary hover:bg-bg-tertiary hover:text-text-primary">
                <X className="h-3.5 w-3.5" />
              </button>}
            </div>
            {conflictCount > 0 && <Button variant="warning" icon={AlertTriangle} className="h-[38px]! rounded-sm!" onClick={() => navigate('/overlap')}>
              {t('installed.status.overlapCount', { count: conflictPairCount })}
            </Button>}
            {updateModCount > 0 && <Button variant="update" icon={Download} className="h-[38px]! rounded-sm!" aria-live="polite"
              title={t('installed.updateAll.hint')} onClick={() => setUpdateAllConfirmOpen(true)}>
              {t('installed.updateAll.updateCount', { count: updateModCount })}
            </Button>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <InstalledIssuesButton />
            <button type="button" onClick={() => openBatchImport()} className={installedToolbarIconClass}
              aria-label={t('installed.actions.addCustomMod')} title={t('installed.actions.addCustomModHint')}>
              <FilePlus className="h-4 w-4" aria-hidden />
            </button>
            <button type="button" onClick={() => void openModsFolder().catch(() => {})} className={installedToolbarIconClass}
              aria-label={t('installed.actions.openModsFolder')} title={t('installed.actions.openModsFolder')}>
              <FolderOpen className="h-4 w-4" aria-hidden />
            </button>
            <Button type="button" variant={selectMode ? 'primary' : 'toolbar'} icon={CheckSquare}
              disabled={!!bulkProgress || selectionBusy} onClick={() => selectMode ? exitSelectMode() : setSelectMode(true)}
              aria-pressed={selectMode} className="h-[38px]! w-[38px]! shrink-0 rounded-sm! p-0!"
              aria-label={selectMode ? t('installed.actions.exitSelectionMode') : t('installed.actions.selectMultiple')}
              title={selectMode ? t('installed.actions.exitSelectionMode') : t('installed.actions.selectMultipleHint')} />
            <InstalledFilterMenu sortMode={sortMode} onSortModeChange={setSortMode}
              cycleTagFilters={settings?.cycleTagFilters ?? false}
              view={listPreferences.view} onViewChange={setListView}
              sourceSel={sourceSel} onSourceChange={setSourceSel} sourceCounts={{ gamebanana: gbCount, local: localCount }}
              removedOnly={removedOnly} onRemovedOnlyChange={setRemovedOnly} removedCount={removedCount}
              statusSel={statusSel} onStatusChange={setStatusSel} statusCounts={{ enabled: enabledCount, disabled: disabledCount }}
              heroFilter={heroFilter} onHeroChange={setHeroFilter} heroOptions={heroOptions}
              tagFilter={tagFilter} onTagChange={setTagFilter} excludedTagFilter={excludedTagFilter} onExcludedTagChange={setExcludedTagFilter} tagOptions={tagOptions}
              tagOrder={tagOrder} onTagOrderChange={keys => { if (tagScope) useInstalledTagsStore.getState().reorder(tagScope, keys); }}
              onResetTagOrder={() => { if (tagScope) useInstalledTagsStore.getState().setOrder(tagScope, defaultInstalledTagOrder(tagOptions, pathsByModel)); }}
              onCreateTag={createCustomTag} onRenameTag={renameCustomTag} onDeleteTag={deleteCustomTag}
              listFilter={listFilter} onListChange={setListFilter} listOptions={listFilterOptions}
              onManageLists={() => setManagingLists(true)} active={filtersActive || listsView}
              onReset={() => {
                setListView('all');
                clearFilters();
              }} />
            <InstalledOptionsMenu
              cardSizeMultiplier={cardSizeMultiplier} onCardSizeChange={setCardSizeMultiplier}
              cardSizeRange={{ min: CARD_SIZE_MULTIPLIER_MIN, max: CARD_SIZE_MULTIPLIER_MAX, step: CARD_SIZE_MULTIPLIER_STEP }}
              lockerOverrideCount={lockerOverrideCount} onLockerOverrides={() => setLockerOverridesOpen(true)}
              showImprint={!!settings?.experimentalVpkImprinting && pendingImprintCount > 0} onImprint={() => void openImprintModal()}
              canFixOrder={viewIsReorderable} onFixOrder={fixOrder}
              canCopyEnabled={enabledModCount > 0} onCopyEnabled={handleCopyEnabledMods}
              onImported={() => void loadMods()} onExport={() => setExportOpen(true)} />
          </div>
        </div>
      </div>

      {soloRestore && (
        <div className="mb-4 flex items-center gap-3 rounded-sm border border-accent/30 bg-accent/10 px-4 py-2.5">
          <Beaker className="h-4 w-4 flex-shrink-0 text-accent" />
          <span className="flex-1 text-sm text-text-primary">
            {t('installed.solo.banner', { name: soloRestore.label })}
          </span>
          <Button variant="secondary" size="sm" disabled={soloBusy} onClick={() => void restoreSolo()}>
            {t('installed.solo.restore')}
          </Button>
          <button
            type="button"
            disabled={soloBusy}
            onClick={() => clearSoloRestore()}
            title={t('common.actions.dismiss')}
            aria-label={t('common.actions.dismiss')}
            className="rounded-sm p-1 text-text-secondary hover:bg-hl/5 hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {lockerOverridesOpen && (
        <Suspense fallback={null}>
          <LockerOverridesModal
            onClose={() => setLockerOverridesOpen(false)}
            onChanged={() => {
              void refreshLockerOverrideCount(true);
              loadMods({ silent: true });
            }}
          />
        </Suspense>
      )}

      {showComponentsFirst && collection && <div className="mb-6">{collection}</div>}

      {!listsView && (searchNeedle || filtersActive) && totalMatches === 0 && (
        <div className="flex flex-col items-center justify-center py-16 text-text-secondary">
          <Search className="w-12 h-12 mb-3 opacity-50" />
          <p className="mb-2">
            {searchNeedle
              ? t('installed.empty.noSearchMatch', { query: search })
              : t('installed.empty.noFilterMatch')}
          </p>
          <Button
            variant="primary"
            size="sm"
            className="mt-1"
            onClick={() => {
              setSearch('');
              clearFilters();
            }}
          >
            {searchNeedle ? t('installed.filters.clearSearch') : t('installed.filters.clearFilters')}
          </Button>
        </div>
      )}

      {/* The header row also carries the profiles control, so it renders even
          with nothing enabled: zero enabled mods is exactly the moment someone
          wants to load a profile. A live search or filter is the one case where
          it stays hidden, because an empty result there is about the query or
          filter, not about the install (and the no-matches empty state above
          should not get a stray button row under it). */}
      {listsView && <InstalledListGroups
        groups={listGroups}
        collapsed={activeCollapsedLists}
        showEmpty={!searchNeedle && !filtersActive}
        onToggle={toggleList}
        onManage={(id) => setManagingLists(id ?? true)}
        dragDisabled={selectMode || shiftHeld || !!bulkProgress}
        pauseUpdates={!!managingLists}
        onMove={(key, sourceId, targetId, beforeKey) => {
          commitModLists(moveListMembership(modLists, {
            key, fromListId: sourceId === UNLISTED_GROUP_ID ? null : sourceId,
            toListId: targetId === UNLISTED_GROUP_ID ? null : targetId, beforeKey,
          }));
          if (targetId === UNLISTED_GROUP_ID) {
            const completeGroups = searchNeedle || filtersActive
              ? buildInstalledListGroups([...enabledEntries, ...disabledEntries], modLists, listPreferences.unlistedOrder) : listGroups;
            const keys = [...new Set([...(listPreferences.unlistedOrder ?? []), ...(completeGroups.find(group => group.id === UNLISTED_GROUP_ID)?.entries.map(entryDisabledPreferenceKey) ?? [])])];
            updateListPreferences({ ...listPreferences, unlistedOrder: positionListKey(keys, key, beforeKey) });
          }
        }}
        onReorder={(id, targetId) => commitModLists(reorderList(modLists, id, targetId))}
        gridClassName={gridClasses}
        gridStyle={gridStyle}
        scrollRef={installedScrollRef}
        scrollElement={viewport}
        viewMode={viewMode}
        revealEntryKey={revealEntryKey}
        renderEntry={(entry, occurrence, cardWidth) => (
          <StaticEntryCard
            hideQuickDelete={cardWidth !== undefined && shouldHideQuickDelete(cardWidth)}
            {...cardPropsFor(entry, occurrence)}
          />
        )}
      />}
      {!listsView && (visibleEnabled.length > 0 || (!searchNeedle && !filtersActive)) && (
        <div className="mb-6">
          <InstalledSection
            title={t('installed.sections.enabled', { count: visibleEnabled.length })}
            count={visibleEnabled.length}
            collapsed={enabledCollapsed}
            onToggle={() => setEnabledCollapsed((collapsed) => !collapsed)}
            actions={
              <InstalledProfilesMenu
                onApplied={() => {
                  handleProfileApplied();
                  // A profile can carry its own Locker effects.
                  void refreshLockerOverrideCount(true);
                }}
              />
            }
          >
            {() => visibleEnabled.length > 0 && renderSortableSection('enabled')}
          </InstalledSection>
        </div>
      )}

      {!listsView && visibleDisabled.length > 0 && (
        <InstalledSection
          title={t('installed.sections.disabled', { count: visibleDisabled.length })}
          count={visibleDisabled.length}
          collapsed={disabledCollapsed}
          onToggle={() => setDisabledCollapsed((collapsed) => !collapsed)}
          actions={
            <button
              type="button"
              onClick={() => setDisabledSortMode(disabledAlphabetical ? 'custom' : 'name')}
              disabled={sortActive}
              aria-pressed={disabledAlphabetical}
              title={
                sortActive ? t('installed.sections.sortToolbarActiveHint') : disabledAlphabetical
                  ? t('installed.sections.sortCustomHint')
                  : t('installed.sections.sortAlphabeticalHint')
              }
              className={`inline-flex flex-shrink-0 cursor-pointer items-center gap-1.5 rounded-sm border px-2 py-1 text-2xs font-semibold transition-colors motion-reduce:transition-none focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:cursor-not-allowed disabled:opacity-50 ${
                disabledAlphabetical
                  ? 'border-accent/40 bg-accent/10 text-accent'
                  : 'border-hl/[0.08] bg-bg-tertiary/50 text-text-secondary hover:border-hl/20 hover:text-text-primary'
              }`}
            >
              <ArrowDownAZ className="h-3.5 w-3.5" />
              {t('installed.sections.sortAlphabetical')}
            </button>
          }
        >
          {() => renderSortableSection('disabled')}
        </InstalledSection>
      )}

      {!showComponentsFirst && collection && (
        <div className={listsView || visibleDisabled.length > 0 ? 'mt-6' : undefined}>{collection}</div>
      )}

      {updateAllConfirmOpen && (
        <Suspense fallback={null}>
          <ModUpdatesModal
            mods={visibleMods}
            updateIds={menuUpdateIds}
            onUpdate={handleUpdateGroup}
            onIgnore={handleIgnoreUpdateGroup}
            onOpen={openUpdateMenuMod}
            onClose={() => setUpdateAllConfirmOpen(false)}
          />
        </Suspense>
      )}

      <InstalledIssuesModal open={issuesOpen} onClose={() => setIssuesOpen(false)} mods={mods}
        onIdentifyUnknown={targets => openBulkUnknownFix(targets)} />

      <DeleteModsModal
        target={modToDelete}
        onCancel={() => setModToDelete(null)}
        onDeleted={handleDeleted}
      />
      <ModBackupDeletePrompt />

      {/* Conditionally rendered so each opening is a fresh mount: draft names
          and armed delete confirmations reset without a sync effect. */}
      {creatingList && (
        <CreateModListModal
          modName={creatingList.modName}
          onClose={() => setCreatingList(null)}
          onCreate={(name) => createModList(name, creatingList.keys)}
        />
      )}
      {managingLists && (
        <Suspense fallback={null}>
          <ManageModListsModal
            lists={modLists}
            entries={allEntries}
            hideNsfw={installedHideNsfwPreviews}
            initialListId={typeof managingLists === 'string' ? managingLists : undefined}
            onMembership={(id, key, member) => commitModLists(setListMembership(modLists, id, key, member))}
            onCreate={(name) => createModList(name, [])}
            counts={listCounts}
            onClose={() => {
              if (!bulkProgress) setManagingLists(false);
            }}
            onRename={renameModList}
            onReorder={(id, overId) => commitModLists(reorderList(modLists, id, overId))}
            onIcon={(id, icon) => commitModLists(setListIcon(modLists, id, icon))}
            onDelete={deleteModList}
            onSetEnabled={setModListEnabled}
            progress={bulkProgress}
          />
        </Suspense>
      )}

      {/* Add variants to an existing local mod. The same batch-import dialog
          as the toolbar's, minus the per-row name: the group owns the name. */}
      {addVariantTarget && (
        <Suspense fallback={null}>
          <ImportCustomModsModal
            addToGroup={{ modName: addVariantTarget.modName, nsfw: addVariantTarget.nsfw }}
            pendingPaths={addVariantTarget.pendingPaths}
            onConsumedPaths={() => setAddVariantTarget(target => target ? { ...target, pendingPaths: undefined } : target)}
            onClose={closeAddVariant}
            onImport={importVariantsIntoGroup}
            onFinished={reportVariantImport}
          />
        </Suspense>
      )}

      {(() => {
        if (pickerGroupId === null) return null;
        // Derive the live entry from current mods so deletes inside the
        // picker reflect immediately. If the group has disappeared (all
        // files deleted or moved), auto-close the picker.
        const liveEntry = pickerEntry;
        if (!liveEntry) {
          // Defer close to avoid setState during render warnings.
          queueMicrotask(() => setPickerGroupId(null));
          return null;
        }
        const variants = liveEntry.kind === 'group' ? liveEntry.variants : [liveEntry.mod];
        const primary = liveEntry.kind === 'group' ? liveEntry.primary : liveEntry.mod;
        const liveVariantIds = new Set(variants.map((v) => v.id));
        const conflictsByVariantId = Object.fromEntries(
          variants.map((variant) => {
            const conflicts = (conflictMap.get(variant.id) ?? [])
              .filter((conflict) => {
                const peerId = conflict.modA === variant.id ? conflict.modB : conflict.modA;
                return liveVariantIds.has(peerId);
              })
              .map((conflict) => {
                const peerName = conflict.modA === variant.id ? conflict.modBName : conflict.modAName;
                return `${peerName}: ${conflict.details}`;
              });
            return [variant.id, conflicts];
          })
        );
        const localGroup = entryIsLocal(liveEntry) && canGroupMod(primary);
        const variantsWithUpdate = new Set(
          variants
            .filter(
              (variant) =>
                typeof variant.gameBananaId === 'number' &&
                variant.gameBananaId > 0 &&
                updatesAvailable.has(variant.id)
            )
            .map((variant) => variant.id),
        );
        return (
          <Suspense fallback={null}>
            <VariantPickerModal
              modName={primary.name}
              onRenameMod={localGroup ? name => renamePickerMod(primary, name, () => renameLocalMod(primary, name)) : undefined}
              variants={variants}
              conflictsByVariantId={conflictsByVariantId}
              onToggle={toggleVariant}
              onMoveVariant={(target, direction) => liveEntry.kind === 'group' ? moveVariant(liveEntry, target, direction) : undefined}
              onReorderVariantTo={(source, neighbor, position) =>
                reorderVariantTo(source, neighbor, position)
              }
              onDeleteVariant={deleteMod}
              onRenameVariant={(variant, label) => setVariantLabel(variant.id, label)}
              onOpenModDetails={
                primary.gameBananaId
                  ? () => {
                      // Stash the picker so the user can return to it after
                      // closing the details modal.
                      setPickerGroupId(null);
                      openModDetails(entryDetailsAnchor(liveEntry, (id) => updatesAvailable.has(id)));
                    }
                  : undefined
              }
              // Keep normal pickers unchanged; their card menu owns file additions.
              onAddVariant={
                localGroup
                  ? (paths) => {
                      setPickerGroupId(null);
                      openAddVariant(liveEntry, paths);
                    }
                  : undefined
              }
              onGalleryChange={localGroup ? images => useAppStore.getState().setLocalModGallery(primary.id, images) : undefined}
              onNsfwChange={localGroup ? nsfw => useAppStore.getState().setModsNsfw(variants.map(variant => variant.id), nsfw) : undefined}
              onDetachVariant={primary.localGroupId ? (variant) => detachVariant(variant) : undefined}
              variantsWithUpdate={variantsWithUpdate}
              onUpdateGroup={
                variantsWithUpdate.size > 0
                  ? () => handleUpdateGroup(variants.map((variant) => variant.id))
                  : undefined
              }
              isUpdating={variants.some(variant => unavailableUpdateIds.has(variant.id))}
              onClose={() => setPickerGroupId(null)}
            />
          </Suspense>
        );
      })()}

      {detailsLoading && createPortal(
        <div
          ref={detailsLoadingBackdropRef}
          className="fixed inset-0 bg-shade/50 flex items-center justify-center z-50 animate-fade-in motion-reduce:animate-none"
        >
          <div
            className="bg-bg-secondary border border-border rounded-sm p-6 flex items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <Loader2 className="w-5 h-5 animate-spin text-accent motion-reduce:animate-none" />
            <span className="text-sm text-text-secondary">{t('installed.details.loading')}</span>
          </div>
        </div>,
        document.body
      )}

      {detailsError && !detailsMod && createPortal(
        <div
          ref={detailsErrorBackdropRef}
          className="fixed inset-0 bg-shade/50 flex items-center justify-center z-50 p-4"
        >
          <div
            className="bg-bg-secondary border border-border rounded-sm p-6 max-w-md"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-state-danger mb-2">{t('installed.details.loadFailed')}</h3>
            <p className="text-sm text-text-secondary mb-4">{detailsError}</p>
            <div className="flex justify-end">
              <Button onClick={closeModDetails}>{t('common.actions.close')}</Button>
            </div>
          </div>
        </div>,
        document.body
      )}

      <Suspense fallback={null}>
        {detailsMod && (
          <ModDetailsModal
            mod={detailsMod}
            section={detailsSection}
            installed={detailsInstalledFileIds.size > 0}
            installedFileIds={detailsInstalledFileIds}
            activeFileIds={detailsActiveFileIds}
            hideNsfwPreviews={installedHideNsfwPreviews}
            dateAdded={detailsDates?.dateAdded}
            dateModified={detailsDates?.dateModified}
            offline={detailsOffline}
            updateAvailable={detailsUpdate.flagged}
            removal={detailsInstalledMods.map(mod => removedMods.get(mod.id)).find(Boolean)}
            updateFileIds={detailsUpdate.updateFileIds}
            archivedByAuthor={detailsUpdate.archived}
            replaceableFiles={detailsUpdate.replaceableFiles}
            onReplace={handleDetailsDownload}
            ignoreUpdates={detailsIgnoreUpdates}
            ignoreUpdatesPending={detailsIgnoreUpdatesPending}
            onToggleIgnoreUpdates={
              detailsInstalledMods.length > 0 ? handleToggleIgnoreUpdates : undefined
            }
            onClose={closeModDetails}
            onViewArtist={openArtistPage}
            onDownload={handleDetailsDownload}
            onNavigatePrevious={previousDetailsEntry ? navigateToPreviousDetails : undefined}
            onNavigateNext={nextDetailsEntry ? navigateToNextDetails : undefined}
            previousLabel={previousDetailsEntry ? entryName(previousDetailsEntry) : undefined}
            nextLabel={nextDetailsEntry ? entryName(nextDetailsEntry) : undefined}
            onOpenGameBananaItem={openLinkedGameBananaItem}
          />
        )}

        {selectedUnknownState && unknownFixMode === 'single' && (
          <UnknownFilterGuessModal
            state={selectedUnknownState}
            hideNsfwPreviews={installedHideNsfwPreviews}
            autoMatchEnabled={autoMatchEnabled}
            onApplyMatch={applyUnknownMatch}
            onAssociate={associateUnknownMatch}
            onViewMatch={viewUnknownMatch}
            onMakeCustom={makeUnknownCustomMod}
            onFind={(mod) => void inspectUnknownModFilters(mod, false, 'single')}
            onRetry={(mod) => void inspectUnknownModFilters(mod, true, 'single')}
            onCancel={cancelUnknownMatch}
            onClose={closeUnknownFix}
          />
        )}

        {selectedUnknownState && unknownFixMode === 'bulk' && (
          <BulkUnknownFixModal
            unknownMods={unknownMods}
            state={selectedUnknownState}
            hideNsfwPreviews={installedHideNsfwPreviews}
            autoMatchEnabled={autoMatchEnabled}
            cache={unknownFilterCacheById}
            pendingIds={unknownFilterPendingIds}
            errors={unknownFilterErrors}
            onSelect={(mod) => openUnknownModFix(mod, 'bulk')}
            onApplyMatch={applyUnknownMatch}
            onAssociate={associateUnknownMatch}
            onViewMatch={viewUnknownMatch}
            onMakeCustom={makeUnknownCustomMod}
            onFindAll={findAllUnknownMods}
            onRetryAll={retryAllNoMatchUnknownMods}
            onFind={(mod) => void inspectUnknownModFilters(mod, false, 'bulk')}
            onRetry={(mod) => void inspectUnknownModFilters(mod, true, 'bulk')}
            onCancel={cancelUnknownMatch}
            onClose={closeUnknownFix}
          />
        )}

        {exportOpen && <ExportModal onClose={() => setExportOpen(false)} />}

        {customUnknownMod && (
          <MakeCustomModModal
            vpkPath={customUnknownMod.path}
            initialName={deriveModNameFromPath(customUnknownMod.fileName)}
            onClose={() => setCustomUnknownMod(null)}
            onSave={async ({ name, thumbnailDataUrl, nsfw }) => {
              await applyUnknownCustomMod(customUnknownMod.id, { name, thumbnailDataUrl, nsfw });
              await loadMods();
              setUnknownFilterCache((prev) => clearUnknownCacheForMod(prev, customUnknownMod));
              setUnknownFilterErrors((prev) => {
                const next = { ...prev };
                delete next[customUnknownMod.id];
                return next;
              });
              setUnknownDetectionProgress((prev) => {
                const next = { ...prev };
                delete next[customUnknownMod.id];
                return next;
              });
              delete unknownRequestIdsRef.current[customUnknownMod.id];
              setUnknownFilterPendingIds((prev) => {
                const next = new Set(prev);
                next.delete(customUnknownMod.id);
                return next;
              });
              setCustomUnknownMod(null);
            }}
          />
        )}

        {mergeSources && (
          <MergeModsModal
            sources={mergeSources}
            hideNsfw={installedHideNsfwPreviews}
            onCancel={() => setMergeSources(null)}
            onConfirm={handleMergeConfirm}
          />
        )}

        {mergedContentsMod && (
          <MergedContentsModal
            mod={mergedContentsMod}
            hideNsfw={installedHideNsfwPreviews}
            onClose={() => setMergedContentsMod(null)}
            onUnmerge={() => setUnmergeTarget(mergedContentsMod)}
            onExtractSource={handleExtractMergeSource}
            staleSourceFileNames={mergedSourceUpdates.get(mergedContentsMod.id)}
            updatableSourceFileNames={updatableMergeSources.get(mergedContentsMod.id)}
            onUpdateSources={handleUpdateMergeSources}
            eligibleMods={eligibleMergeAdditions}
            onAddSources={handleAddMergeSources}
          />
        )}

        {imprintState && (
          <ImprintModal
            state={imprintState}
            onConfirm={() => { void handleImprintAllInstalled(); }}
            onClose={() => setImprintState(null)}
          />
        )}

        {imprintDetailsMod && (
          <ImprintDetailsModal
            key={imprintDetailsMod.id}
            mod={imprintDetailsMod}
            onClose={() => setImprintDetailsMod(null)}
          />
        )}
      </Suspense>

      <ConfirmModal
        isOpen={!!unmergeTarget}
        title={t('installed.merge.unmergeTitle')}
        message={
          unmergeTarget ? (
            <div className="space-y-2">
              <p>
                <Trans
                  i18nKey="installed.merge.unmergeMessage"
                  count={unmergeTarget.merged?.sources.length ?? 0}
                  values={{ name: unmergeTarget.name, count: unmergeTarget.merged?.sources.length ?? 0 }}
                  components={{ name: <span className="text-text-primary font-medium" /> }}
                />
              </p>
              <ul className="text-xs text-text-secondary list-disc pl-5">
                {unmergeTarget.merged?.sources.map((s) => (
                  <li key={s.fileName} className="truncate">{s.modName}</li>
                ))}
              </ul>
            </div>
          ) : null
        }
        variant="danger"
        confirmLabel={t('installed.merge.unmerge')}
        onConfirm={() => void handleUnmergeConfirm()}
        onCancel={() => setUnmergeTarget(null)}
      />

      {unmergeResult && (
        <ConfirmModal
          isOpen
          title={t('installed.merge.missingSourcesTitle')}
          message={
            <div className="space-y-2 text-sm">
              <p>
                {t('installed.merge.missingSourcesBody', {
                  count: unmergeResult.result.recovered.length,
                  recovered: unmergeResult.result.recovered.length,
                  missing: unmergeResult.result.missingSourceFileNames.length,
                })}
              </p>
              <p className="text-text-secondary">
                {unmergeResult.copied
                  ? t('installed.merge.shareCodeCopied')
                  : t('installed.merge.shareCodeCopyFailed')}
              </p>
              <ul className="text-xs text-text-secondary list-disc pl-5 max-h-24 overflow-y-auto">
                {unmergeResult.result.missingSourceFileNames.map((fn) => (
                  <li key={fn} className="font-mono truncate">{fn}</li>
                ))}
              </ul>
            </div>
          }
          confirmLabel={unmergeResult.copied ? t('installed.merge.ok') : t('installed.merge.copyShareCode')}
          cancelLabel={t('common.actions.close')}
          onConfirm={() => {
            if (!unmergeResult.copied) {
              void navigator.clipboard.writeText(unmergeResult.result.shareCode);
            }
            setUnmergeResult(null);
          }}
          onCancel={() => setUnmergeResult(null)}
        />
      )}

      {selectMode && <InstalledSelectionToolbar selectedMods={selectedMods} lists={modLists} canGroup={canGroupSelectionAsVariants} progress={bulkProgress} onBusyChange={setSelectionBusy}
        groupHint={groupSelectionEligibility.eligible ? undefined
          : groupSelectionEligibility.reason === 'gamebanana' ? t('installed.select.groupVariantsGameBananaHint')
          : groupSelectionEligibility.reason === 'local-required' ? t('installed.select.groupVariantsLocalHint')
          : groupSelectionEligibility.reason === 'merged' ? t('installed.select.groupVariantsMergedHint')
          : groupSelectionEligibility.reason === 'placement' ? t('installed.select.groupVariantsPlacementHint')
          : t('installed.select.groupVariantsMinHint')}
        onSelectAll={selectAllVisible} onClear={() => setSelectedIds(new Set())} onExit={exitSelectMode}
        onEnable={() => void handleBulkEnable()} onDisable={() => void handleBulkDisable()} onMerge={openBulkMerge}
        onGroup={() => void handleBulkGroupVariants()} onDelete={openBulkDeleteConfirm}
        onSetList={fileSelection} onCreateList={() => setCreatingList({ keys: selectedListKeys })} />}
    </div>
  );
});
