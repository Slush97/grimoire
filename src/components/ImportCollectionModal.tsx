import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { gameBananaCategoryLabel } from '../lib/gameBananaCategories';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  Loader2,
  Download,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  Ban,
  FileText,
} from 'lucide-react';
import {
  getCollection,
  getCollectionItems,
  getModDetails,
  downloadMod,
  createProfileFromGameBananaIds,
} from '../lib/api';
import { classifyGameBananaImportInput } from '../lib/bulkGameBananaImport';
import { Button, ModalHeader } from './common/ui';
import { Textarea } from './common/forms';
import { Modal } from './common/Modal';
import ModThumbnail from './ModThumbnail';
import type {
  GameBananaCollection,
  GameBananaCollectionItem,
  GameBananaFile,
  GameBananaModDetails,
  GameBananaPreviewMedia,
} from '../types/gamebanana';
import {
  getModThumbnail,
  getPrimaryFile,
} from '../types/gamebanana';

// GameBanana game id for Deadlock. Items in other games can't be installed.
const DEADLOCK_GAME_ID = 20948;

// Item types Grimoire can install. Matches Browse.tsx SECTION_WHITELIST.
const SUPPORTED_MODEL_NAMES = new Set(['Mod', 'Sound', 'Wip']);

interface ImportCollectionModalProps {
  hideNsfwPreviews: boolean;
  installedIds: Set<number>;
  queuedIds: Set<number>;
  activeDeadlockPath: string | null;
  onClose: () => void;
  /** Browse shares this paste field with the existing portable-profile preview. */
  onImportProfile?: (input: string) => void;
}

type SkipReason =
  | { kind: 'wrong-game'; gameName?: string }
  | { kind: 'unsupported-type'; modelName: string }
  | { kind: 'no-files' }
  | { kind: 'files-unavailable' };

// Live status mirrors the main-process queue so users see what's actually
// happening rather than a single ambiguous "queued" label.
type RowStatus =
  | 'idle'           // not submitted
  | 'resolving'      // fetching mod details (variant lookup or pre-queue)
  | 'queued'         // accepted by main-process queue, waiting
  | 'downloading'    // currently the active download
  | 'installed'      // download-complete event received
  | 'cancelled'      // user removed from queue or stopped batch
  | 'failed';        // download-error event received or details fetch threw

interface ItemRow {
  item: GameBananaCollectionItem;
  selectable: boolean;
  skip?: SkipReason;
  status: RowStatus;
  statusMessage?: string;
  details?: GameBananaModDetails;
  detailsLoading?: boolean;
  detailsError?: string;
  // File ids the user explicitly checked. Empty means "fall back to the most
  // popular file" so single-variant rows don't require interaction. Multi-
  // select lets users grab e.g. several heroes from one Sounds listing.
  pickedFileIds: number[];
  variantsOpen?: boolean;
  // Per-file progress tracking. expectedFileIds is the snapshot taken at
  // queue time (pickedFileIds or [primary]); installed/failed sets are
  // populated by download events so the aggregate row status reflects all
  // requested files, not just the first to finish.
  expectedFileIds?: number[];
  installedFileIds?: Set<number>;
  failedFileIds?: Set<number>;
}

function classifySkip(item: GameBananaCollectionItem): SkipReason | undefined {
  if (!SUPPORTED_MODEL_NAMES.has(item.modelName)) {
    return { kind: 'unsupported-type', modelName: item.modelName };
  }
  if (item.gameId !== undefined && item.gameId !== DEADLOCK_GAME_ID) {
    return { kind: 'wrong-game', gameName: item.gameName };
  }
  if (!item.hasFiles) {
    return { kind: 'no-files' };
  }
  return undefined;
}

function initialStatus(
  item: GameBananaCollectionItem,
  installedIds: Set<number>,
  queuedIds: Set<number>
): RowStatus {
  if (installedIds.has(item.id)) return 'installed';
  if (queuedIds.has(item.id)) return 'queued';
  return 'idle';
}

function buildRows(
  items: GameBananaCollectionItem[],
  installedIds: Set<number>,
  queuedIds: Set<number>
): ItemRow[] {
  return items.map((item) => {
    const skip = classifySkip(item);
    return {
      item,
      selectable: !skip,
      skip,
      status: skip ? 'idle' : initialStatus(item, installedIds, queuedIds),
      pickedFileIds: [],
    };
  });
}

function skipReasonLabel(reason: SkipReason, t: TFunction): string {
  switch (reason.kind) {
    case 'wrong-game':
      return reason.gameName ? t('importCollection.skip.game', { game: reason.gameName }) : t('importCollection.skip.differentGame');
    case 'unsupported-type':
      return t('importCollection.skip.unsupportedType', { model: reason.modelName });
    case 'no-files':
      return t('importCollection.skip.noFiles');
    case 'files-unavailable':
      return t('importCollection.skip.filesUnavailable');
  }
}

// Render file preview thumbnail via the same getter as collection items so
// the picker UI stays visually consistent.
function previewThumb(media: GameBananaPreviewMedia | undefined): string | undefined {
  return getModThumbnail({ previewMedia: media } as Parameters<typeof getModThumbnail>[0]);
}

export default function ImportCollectionModal({
  hideNsfwPreviews,
  installedIds,
  queuedIds,
  activeDeadlockPath,
  onClose,
  onImportProfile,
}: ImportCollectionModalProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const [input, setInput] = useState('');
  const [collection, setCollection] = useState<GameBananaCollection | null>(null);
  const [rows, setRows] = useState<ItemRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loadingItems, setLoadingItems] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [resolveNotice, setResolveNotice] = useState<string | null>(null);
  const [sourceKind, setSourceKind] = useState<'collection' | 'links' | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  // Per-import filter: when on, NSFW items are treated as skipped (shown with
  // an "NSFW" reason, deselected, and never queued). Off by default; a one-off
  // choice rather than a saved setting.
  const [skipNsfw, setSkipNsfw] = useState(false);
  // We use a separate "submitting" flag rather than blocking on the
  // submission loop. Once items are in the main-process queue, the modal
  // stays interactive (cancel buttons, variant pickers for not-yet-queued
  // rows, etc.).
  const [submitting, setSubmitting] = useState(false);
  // Whether the user has opted into seeing every variant up-front. Off by
  // default to avoid the API-spam cost on large collections. When on, we
  // fetch details for every selectable row and auto-expand pickers for any
  // mod with multiple files (e.g. LowPolyDox: full / lite / per-hero).
  const [showAllVariants, setShowAllVariants] = useState(false);
  const [variantScanProgress, setVariantScanProgress] = useState<
    { done: number; total: number } | null
  >(null);
  // Snapshot of which ids were submitted in the active batch. Determines
  // which mods belong in a post-install profile if the user opts in.
  const [batchIds, setBatchIds] = useState<Set<number>>(new Set());
  const [profileStatus, setProfileStatus] = useState<
    | { kind: 'idle' }
    | { kind: 'creating' }
    | { kind: 'created'; profileName: string }
    | { kind: 'failed'; message: string }
  >({ kind: 'idle' });

  // Cancel token for in-flight pagination + submission. Bumping invalidates
  // older in-flight loops so a second resolve/queue click doesn't race.
  const loadTokenRef = useRef(0);
  const submitTokenRef = useRef(0);
  const fileReadTokenRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const readInputFile = async (file: File) => {
    const token = ++fileReadTokenRef.current;
    try {
      const text = await file.text();
      if (mountedRef.current && token === fileReadTokenRef.current) { setInput(text); setResolveError(null); }
    } catch (error) {
      if (mountedRef.current && token === fileReadTokenRef.current)
        setResolveError(error instanceof Error ? error.message : String(error));
    }
  };
  // Ref mirror of rows for event handlers that need current state without
  // re-subscribing on every change.
  const rowsRef = useRef<ItemRow[]>(rows);
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);


  // Track which mod ids this modal owns so global queue events don't bleed
  // into rows that came from elsewhere (e.g. the user kicked off a download
  // from Browse while the modal is open).
  const trackedIdsRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    const next = new Set<number>();
    for (const r of rows) next.add(r.item.id);
    trackedIdsRef.current = next;
  }, [rows]);

  // ───────── Live state from main-process queue events ─────────

  const updateRow = useCallback((id: number, patch: Partial<ItemRow>) => {
    setRows((prev) => prev.map((r) => (r.item.id === id ? { ...r, ...patch } : r)));
  }, []);

  useEffect(() => {
    const unsubQueue = window.electronAPI.onDownloadQueueUpdated((data) => {
      const queuedHere = new Set(data.queue.map((q) => q.modId));
      const currentId = data.currentDownload?.modId;
      setRows((prev) =>
        prev.map((r) => {
          if (!trackedIdsRef.current.has(r.item.id)) return r;
          // Don't clobber final states (installed / failed / cancelled).
          if (r.status === 'installed' || r.status === 'failed' || r.status === 'cancelled') {
            return r;
          }
          if (currentId === r.item.id) {
            return r.status === 'downloading' ? r : { ...r, status: 'downloading' };
          }
          if (queuedHere.has(r.item.id)) {
            return r.status === 'queued' ? r : { ...r, status: 'queued' };
          }
          // If we previously marked it 'queued' or 'downloading' but it's
          // gone from the main queue now, leave it alone. A complete/error
          // event will arrive (or already did) to set the terminal state.
          return r;
        })
      );
    });

    const unsubComplete = window.electronAPI.onDownloadComplete(({ modId, fileId }) => {
      if (!trackedIdsRef.current.has(modId)) return;
      // Multi-variant: a row may expect several fileIds. Only flip the row
      // to 'installed' once every expected file has landed; until then mark
      // the file done and keep the aggregate status as 'downloading'.
      setRows((prev) =>
        prev.map((r) => {
          if (r.item.id !== modId) return r;
          const installed = new Set(r.installedFileIds ?? []);
          installed.add(fileId);
          const expected = r.expectedFileIds;
          const allDone =
            expected !== undefined &&
            expected.length > 0 &&
            expected.every((id) => installed.has(id));
          return {
            ...r,
            installedFileIds: installed,
            status: allDone ? 'installed' : r.status,
            statusMessage: allDone ? undefined : r.statusMessage,
          };
        })
      );
    });

    const unsubError = window.electronAPI.onDownloadError(({ modId, fileId, message }) => {
      if (!trackedIdsRef.current.has(modId)) return;
      // Any file failing fails the whole row. Track which files failed so a
      // future "retry just the failures" UX can target them, but flip the
      // aggregate immediately so the user knows something went wrong.
      setRows((prev) =>
        prev.map((r) => {
          if (r.item.id !== modId) return r;
          const failed = new Set(r.failedFileIds ?? []);
          failed.add(fileId);
          return {
            ...r,
            failedFileIds: failed,
            status: 'failed',
            statusMessage: message,
          };
        })
      );
    });

    return () => {
      unsubQueue();
      unsubComplete();
      unsubError();
    };
  }, [updateRow]);

  // Whether the active batch has settled (every submitted row is in a
  // terminal state). Drives the post-install "save as profile" prompt.
  const batchSettled = useMemo(() => {
    if (batchIds.size === 0) return false;
    const batchRows = rows.filter((r) => batchIds.has(r.item.id));
    if (batchRows.length === 0) return false;
    return batchRows.every(
      (r) =>
        r.status === 'installed' ||
        r.status === 'failed' ||
        r.status === 'cancelled' ||
        // Rows flipped to a skip reason post-resolve (files-unavailable) count
        // as terminal too: they were dropped from selection but tracked here.
        !r.selectable
    );
  }, [batchIds, rows]);

  // Ids that actually installed in this batch (the candidates for a profile).
  const installedBatchIds = useMemo(
    () =>
      rows
        .filter((r) => batchIds.has(r.item.id) && r.status === 'installed')
        .map((r) => r.item.id),
    [batchIds, rows]
  );

  const handleSaveProfile = useCallback(async () => {
    if (!collection) return;
    if (installedBatchIds.length === 0) return;
    setProfileStatus({ kind: 'creating' });
    try {
      const profile = await createProfileFromGameBananaIds(collection.name, installedBatchIds);
      setProfileStatus({ kind: 'created', profileName: profile.name });
    } catch (err) {
      setProfileStatus({
        kind: 'failed',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [collection, installedBatchIds]);

  // ───────── Resolving a collection or pasted item links ─────────

  const resolveImport = useCallback(async () => {
    if (loadingItems || submitting) return;
    fileReadTokenRef.current++;
    const trimmed = input.trim();
    // Profiles can contain GameBanana URLs. Route their envelope first so the
    // link parser never treats references inside profile JSON as a link list.
    if (onImportProfile && (trimmed.startsWith('mp1:') || trimmed.startsWith('{'))) {
      onImportProfile(trimmed);
      return;
    }
    const source = classifyGameBananaImportInput(input);
    if (source.kind === 'invalid') {
      setResolveError(t(onImportProfile ? 'browse.import.invalidInput' : 'importCollection.invalidInput'));
      return;
    }

    setResolveError(null);
    setResolveNotice(null);
    setCollection(null);
    setSourceKind(null);
    setRows([]);
    setSelected(new Set());
    setTotalCount(0);
    setLoadingItems(true);

    const token = ++loadTokenRef.current;

    try {
      let finalRows: ItemRow[];

      if (source.kind === 'collection') {
        setSourceKind('collection');
        const meta = await getCollection(source.collectionId);
        if (!mountedRef.current || loadTokenRef.current !== token) return;
        setCollection(meta);

        const collected: GameBananaCollectionItem[] = [];
        let page = 1;
        while (page <= 100) {
          const resp = await getCollectionItems(source.collectionId, page);
          if (!mountedRef.current || loadTokenRef.current !== token) return;
          if (resp.records.length === 0) break;
          collected.push(...resp.records);
          setTotalCount(resp.totalCount);
          setRows(buildRows(collected, installedIds, queuedIds));
          if (resp.isComplete) break;
          if (page === 1 && resp.totalCount && collected.length >= resp.totalCount) break;
          page += 1;
        }

        finalRows = buildRows(collected, installedIds, queuedIds);
      } else {
        const links = source.result;
        setSourceKind('links');
        setCollection({
          id: 0,
          name: t('importCollection.pastedLinksName'),
          dateAdded: 0,
          dateModified: 0,
        });
        setTotalCount(links.items.length);

        const skippedParts: string[] = [];
        if (links.duplicateCount > 0) {
          skippedParts.push(t('importCollection.duplicatesSkipped', { count: links.duplicateCount }));
        }
        if (links.invalidInputs.length > 0) {
          skippedParts.push(t('importCollection.invalidSkipped', { count: links.invalidInputs.length }));
        }
        if (links.overflowCount > 0) {
          skippedParts.push(t('importCollection.overflowSkipped', { count: links.overflowCount }));
        }
        setResolveNotice(skippedParts.length > 0 ? skippedParts.join(' · ') : null);

        const directRows: Array<ItemRow | undefined> = new Array(links.items.length);
        await Promise.all(
          links.items.map(async (ref, index) => {
            let row: ItemRow;
            const placeholder: GameBananaCollectionItem = {
              id: ref.id,
              modelName: ref.section,
              name: `${ref.section} #${ref.id}`,
              profileUrl: ref.url,
              dateAdded: 0,
              dateModified: 0,
              likeCount: 0,
              viewCount: 0,
              hasFiles: true,
              nsfw: false,
            };

            try {
              const details = await getModDetails(ref.id, ref.section, { includeSubmitter: true });
              const item: GameBananaCollectionItem = {
                ...placeholder,
                name: details.name,
                hasFiles: (details.files?.length ?? 0) > 0,
                nsfw: details.nsfw,
                gameId: details.gameId,
                gameName: details.gameName,
                submitter: details.submitter,
                previewMedia: details.previewMedia,
                rootCategory: details.category,
              };
              row = { ...buildRows([item], installedIds, queuedIds)[0], details };
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              row = {
                item: placeholder,
                selectable: false,
                status: 'failed',
                statusMessage: message,
                detailsError: message,
                pickedFileIds: [],
              };
            }

            if (!mountedRef.current || loadTokenRef.current !== token) return;
            directRows[index] = row;
            setRows(directRows.filter((candidate): candidate is ItemRow => candidate !== undefined));
          })
        );

        finalRows = directRows.filter((candidate): candidate is ItemRow => candidate !== undefined);
      }

      if (!mountedRef.current || loadTokenRef.current !== token) return;
      setRows(finalRows);
      // Pre-select every installable, not-already-handled item. The obvious
      // intent when opening a collection is to grab the bulk of it.
      setSelected(
        new Set(
          finalRows
            .filter((r) => r.selectable && r.status === 'idle')
            .map((r) => r.item.id)
        )
      );
    } catch (err) {
      if (!mountedRef.current || loadTokenRef.current !== token) return;
      setResolveError(String(err instanceof Error ? err.message : err));
    } finally {
      if (mountedRef.current && loadTokenRef.current === token) {
        setLoadingItems(false);
      }
    }
  }, [input, installedIds, queuedIds, loadingItems, submitting, onImportProfile, t]);

  // ───────── Variant picker (lazy resolve) ─────────

  // Lazy-fetch a row's mod details so we know its file list. Cached on the
  // row so subsequent opens are instant and queue-time doesn't re-fetch.
  // If GameBanana returns no files (typically a DMCA/takedown: the Items
  // endpoint still reports _bHasFiles=true but the detail endpoint has
  // _aFiles=null), mark the row unavailable and drop it from selection so
  // the user doesn't try to queue a download that can't succeed.
  const ensureDetails = useCallback(
    async (row: ItemRow): Promise<GameBananaModDetails | null> => {
      if (row.details) return row.details;
      updateRow(row.item.id, { detailsLoading: true, detailsError: undefined });
      try {
        const details = await getModDetails(row.item.id, row.item.modelName);
        if (!details.files || details.files.length === 0) {
          updateRow(row.item.id, {
            details,
            detailsLoading: false,
            selectable: false,
            skip: { kind: 'files-unavailable' },
            status: 'idle',
          });
          setSelected((prev) => {
            if (!prev.has(row.item.id)) return prev;
            const next = new Set(prev);
            next.delete(row.item.id);
            return next;
          });
          return details;
        }
        updateRow(row.item.id, { details, detailsLoading: false });
        return details;
      } catch (err) {
        updateRow(row.item.id, {
          detailsLoading: false,
          detailsError: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
    },
    [updateRow]
  );

  const toggleVariants = useCallback(
    async (row: ItemRow) => {
      const opening = !row.variantsOpen;
      updateRow(row.item.id, { variantsOpen: opening });
      if (opening) {
        await ensureDetails(row);
      }
    },
    [ensureDetails, updateRow]
  );

  // Toggle a file on or off in the row's pickedFileIds set. Empty set means
  // "no explicit pick" and the queue falls back to the primary file; one or
  // more picks means "download exactly these files".
  const toggleVariantPick = useCallback(
    (row: ItemRow, file: GameBananaFile) => {
      setRows((prev) =>
        prev.map((r) => {
          if (r.item.id !== row.item.id) return r;
          const has = r.pickedFileIds.includes(file.id);
          const nextPicks = has
            ? r.pickedFileIds.filter((id) => id !== file.id)
            : [...r.pickedFileIds, file.id];
          return { ...r, pickedFileIds: nextPicks };
        })
      );
    },
    []
  );

  // Toggle "Show all variants". Turning on fetches details for every
  // selectable row that doesn't have them yet and opens the inline picker
  // for any mod with more than one file. Turning off collapses everything
  // we expanded. Per-row state set by individual chevron clicks is left
  // alone (the user's explicit action wins).
  const handleToggleShowAllVariants = useCallback(async () => {
    if (showAllVariants) {
      setShowAllVariants(false);
      setRows((prev) =>
        prev.map((r) =>
          r.selectable && r.variantsOpen && (r.details?.files?.length ?? 0) > 1
            ? { ...r, variantsOpen: false }
            : r
        )
      );
      return;
    }

    setShowAllVariants(true);
    const targets = rowsRef.current.filter(
      (r) => r.selectable && !r.details && !r.detailsLoading
    );
    setVariantScanProgress({ done: 0, total: targets.length });

    let done = 0;
    await Promise.all(
      targets.map(async (r) => {
        await ensureDetails(r);
        done += 1;
        setVariantScanProgress({ done, total: targets.length });
      })
    );

    setRows((prev) =>
      prev.map((r) => {
        if (!r.selectable) return r;
        if ((r.details?.files?.length ?? 0) > 1) {
          return r.variantsOpen ? r : { ...r, variantsOpen: true };
        }
        return r;
      })
    );
    setVariantScanProgress(null);
  }, [showAllVariants, ensureDetails]);

  // ───────── Selection ─────────

  // A row can't be queued when it carries a structural skip (wrong game,
  // unsupported type, no files) or when the per-import NSFW filter is on and
  // the item is NSFW.
  const isRowBlocked = useCallback(
    (r: ItemRow) => !r.selectable || (skipNsfw && r.item.nsfw),
    [skipNsfw]
  );

  // Turning the NSFW filter on drops any already-selected NSFW rows so they
  // can't slip into the queue. Turning it back off leaves selection as-is
  // (the user can Select all to re-add them).
  useEffect(() => {
    if (!skipNsfw) return;
    setSelected((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const r of rowsRef.current) {
        if (r.item.nsfw && next.delete(r.item.id)) changed = true;
      }
      return changed ? next : prev;
    });
  }, [skipNsfw]);

  const eligibleRows = useMemo(
    () => rows.filter((r) => !isRowBlocked(r) && r.status === 'idle'),
    [rows, isRowBlocked]
  );

  const skippedCount = useMemo(
    () => rows.filter((r) => isRowBlocked(r)).length,
    [rows, isRowBlocked]
  );

  const allEligibleSelected =
    eligibleRows.length > 0 && eligibleRows.every((r) => selected.has(r.item.id));

  const toggleSelect = useCallback((id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelected((prev) => {
      if (allEligibleSelected) return new Set();
      const next = new Set(prev);
      for (const r of eligibleRows) next.add(r.item.id);
      return next;
    });
  }, [allEligibleSelected, eligibleRows]);

  // ───────── Cancel ─────────

  const cancelRow = useCallback(async (row: ItemRow) => {
    if (row.status !== 'queued') return;
    // removeFromQueue rejects the original downloadMod promise. Our submit
    // loop catches that as a "Cancelled by user" message and skips marking
    // it failed. We still optimistically mark the row cancelled here so the
    // UI reacts immediately.
    await window.electronAPI.removeFromQueue(row.item.id);
    updateRow(row.item.id, { status: 'cancelled' });
  }, [updateRow]);

  const cancelAll = useCallback(async () => {
    // Bump the submit token so the submission loop bails before queueing
    // anything else.
    submitTokenRef.current += 1;
    const queuedNow = rowsRef.current.filter((r) => r.status === 'queued');
    for (const row of queuedNow) {
      await window.electronAPI.removeFromQueue(row.item.id);
      updateRow(row.item.id, { status: 'cancelled' });
    }
    setSubmitting(false);
  }, [updateRow]);

  // ───────── Submission ─────────

  const handleQueue = useCallback(async () => {
    if (!activeDeadlockPath) return;
    if (selected.size === 0) return;

    setSubmitting(true);
    setProfileStatus({ kind: 'idle' });
    const token = ++submitTokenRef.current;
    const initialQueue = rowsRef.current.filter(
      (r) => selected.has(r.item.id) && r.status === 'idle' && !(skipNsfw && r.item.nsfw)
    );

    // Pre-fetch details for every selected row we don't have yet so each row
    // knows its files before queueing. ensureDetails is cache-aware and
    // its underlying API calls are rate-limited in the main process, so a
    // big collection just trickles instead of hammering GameBanana.
    const needsFetch = initialQueue.filter((r) => !r.details);
    if (needsFetch.length > 0) {
      await Promise.all(needsFetch.map((r) => ensureDetails(r)));
      if (!mountedRef.current || submitTokenRef.current !== token) {
        setSubmitting(false);
        return;
      }
    }

    // Refresh the snapshot so each row carries its now-cached details.
    const toQueue = rowsRef.current.filter(
      (r) => selected.has(r.item.id) && r.status === 'idle' && r.selectable && !(skipNsfw && r.item.nsfw)
    );
    setBatchIds(new Set(toQueue.map((r) => r.item.id)));

    for (const row of toQueue) {
      if (!mountedRef.current || submitTokenRef.current !== token) break;

      const details = row.details;
      if (!details?.files || details.files.length === 0) {
        // ensureDetails already marked this row unavailable (and removed it
        // from the selected set) when it discovered the empty file list, so
        // we just skip. No need to flag it failed here.
        continue;
      }

      // Resolve the picked ids back to actual GameBananaFile objects (some
      // could have disappeared between selection and queue), then fall back
      // to the most-popular file when the row has no explicit picks.
      const pickedFiles =
        row.pickedFileIds.length > 0
          ? row.pickedFileIds
              .map((id) => details.files!.find((f) => f.id === id))
              .filter((f): f is GameBananaFile => !!f)
          : [];
      const filesToFire =
        pickedFiles.length > 0 ? pickedFiles : [getPrimaryFile(details.files)];

      // Snapshot expectations so download events can aggregate completion
      // into a single row status even when multiple files share the modId.
      updateRow(row.item.id, {
        status: 'queued',
        statusMessage: undefined,
        expectedFileIds: filesToFire.map((f) => f.id),
        installedFileIds: new Set<number>(),
        failedFileIds: new Set<number>(),
      });

      for (const file of filesToFire) {
        // Fire-and-forget: the main-process queue serializes downloads, and
        // we drive UI state off its events. The catch is only to detect the
        // user-cancellation rejection so we don't double-mark as failed.
        void downloadMod(
          row.item.id,
          file.id,
          file.fileName,
          row.item.modelName,
          row.item.rootCategory?.id,
          details.name ?? row.item.name
        ).catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          if (message === 'Cancelled by user') {
            // cancelRow / cancelAll already flipped the UI; nothing to do.
            return;
          }
          // download-error event normally handles this, but if the rejection
          // beats the event (or we lose the event), surface the failure.
          const current = rowsRef.current.find((r) => r.item.id === row.item.id);
          if (current && current.status !== 'failed' && current.status !== 'cancelled') {
            updateRow(row.item.id, { status: 'failed', statusMessage: message });
          }
        });
      }
    }

    setSubmitting(false);
  }, [activeDeadlockPath, ensureDetails, selected, skipNsfw, updateRow]);

  // ───────── Footer summary ─────────

  const counts = useMemo(() => {
    let queued = 0;
    let downloading = 0;
    let installed = 0;
    let failed = 0;
    for (const r of rows) {
      if (r.status === 'queued') queued += 1;
      else if (r.status === 'downloading') downloading += 1;
      else if (r.status === 'installed') installed += 1;
      else if (r.status === 'failed') failed += 1;
    }
    return { queued, downloading, installed, failed };
  }, [rows]);

  const batchInFlight = counts.queued + counts.downloading > 0;

  return (
    <Modal
      onClose={onClose}
      labelledBy={titleId}
      size="xl"
      // Escape/backdrop close: but only when we're not mid-submission (don't
      // yank the modal out from under a running batch).
      dismissable={!submitting}
    >
        <ModalHeader
          title={onImportProfile ? t('profiles.actions.import') : t('importCollection.title')}
          titleId={titleId}
          subtitle={onImportProfile ? t('browse.import.pasteHint') : t('importCollection.pasteHint')}
          onClose={onClose}
          closeLabel={t('common.actions.close')}
          closeDisabled={submitting}
        />

        {/* Input */}
        <div className="border-b border-border px-5 pb-5 pt-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void resolveImport();
            }}
            className="space-y-3"
          >
            <Textarea
              value={input}
              onChange={(e) => { fileReadTokenRef.current++; setInput(e.target.value); }}
              placeholder={onImportProfile ? t('browse.import.placeholder') : t('importCollection.placeholder')}
              disabled={loadingItems || submitting}
              rows={3}
              className="w-full min-h-20 font-mono text-xs"
              aria-label={onImportProfile ? t('browse.import.inputLabel') : t('importCollection.inputLabel')}
            />
            <div className={`flex flex-wrap items-center gap-2 ${onImportProfile ? 'justify-start' : 'justify-end'}`}>
              <Button type="submit" disabled={loadingItems || submitting || !input.trim()}>
                {loadingItems ? <Loader2 className="w-4 h-4 animate-spin" /> : onImportProfile ? t('browse.import.preview') : t('importCollection.actions.fetch')}
              </Button>
              {onImportProfile && <>
                <Button type="button" variant="ghost" size="sm" icon={FileText} disabled={loadingItems || submitting}
                  onClick={() => fileInputRef.current?.click()}>
                  {t('importProfile.orLoadFromFile')}
                </Button>
                <input ref={fileInputRef} type="file" accept=".json,.modprofile.json" className="hidden" disabled={loadingItems || submitting}
                  onChange={event => {
                    const file = event.currentTarget.files?.[0];
                    if (file) void readInputFile(file);
                    event.currentTarget.value = '';
                  }} />
              </>}
            </div>
          </form>
          {resolveError && (
            <p className="mt-2 text-xs text-state-danger flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
              {resolveError}
            </p>
          )}
          {resolveNotice && (
            <p className="mt-2 text-xs text-state-warning flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
              {resolveNotice}
            </p>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {!collection && !loadingItems && (
            <div className="p-10 text-center text-text-secondary text-sm">
              {t('importCollection.noCollectionLoaded')}
            </div>
          )}

          {collection && (
            <div className="px-6 pt-4 pb-2">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <h3 className="text-base font-semibold text-text-primary">{collection.name}</h3>
                  {collection.submitter && (
                    <p className="text-xs text-text-secondary mt-0.5">
                      {t('browse.card.byAuthor', { name: collection.submitter.name })}
                    </p>
                  )}
                </div>
                {sourceKind === 'collection' && (
                  <a
                    href={`https://gamebanana.com/collections/${collection.id}`}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-xs text-text-secondary hover:text-accent flex items-center gap-1 flex-shrink-0"
                  >
                    {t('importCollection.viewOnGameBanana')}
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
              <div className="mt-3 text-xs text-text-secondary flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>{t('importCollection.itemsTotal', { count: totalCount })}</span>
                <span>{t('importCollection.readyToQueue', { count: eligibleRows.length })}</span>
                {skippedCount > 0 && <span>{t('importCollection.skippedCount', { count: skippedCount })}</span>}
              </div>
            </div>
          )}

          {rows.length > 0 && (
            <div className="sticky top-0 bg-bg-secondary/95 backdrop-blur border-b border-hl/5 z-10">
              <div className="px-6 py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer w-fit">
                    <input
                      type="checkbox"
                      checked={allEligibleSelected}
                      onChange={toggleSelectAll}
                      disabled={eligibleRows.length === 0}
                      className="accent-accent cursor-pointer"
                    />
                    <span>
                      {allEligibleSelected ? t('importCollection.deselectAll') : t('importCollection.selectAll', { count: eligibleRows.length })}
                    </span>
                  </label>
                  <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer w-fit">
                    <input
                      type="checkbox"
                      checked={skipNsfw}
                      onChange={(e) => setSkipNsfw(e.target.checked)}
                      className="accent-accent cursor-pointer"
                    />
                    <span>{t('importCollection.skipNsfw')}</span>
                  </label>
                </div>
                <button
                  type="button"
                  onClick={() => void handleToggleShowAllVariants()}
                  disabled={variantScanProgress !== null}
                  className="text-xs inline-flex items-center gap-1.5 px-2 py-1 rounded-sm border border-hl/10 text-text-secondary hover:text-text-primary hover:border-hl/20 disabled:opacity-60 disabled:cursor-default cursor-pointer"
                  title={t('importCollection.scanTitle')}
                >
                  {variantScanProgress ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>
                        {t('importCollection.loadingVariants', { done: variantScanProgress.done, total: variantScanProgress.total })}
                      </span>
                    </>
                  ) : showAllVariants ? (
                    <>
                      <ChevronDown className="w-3.5 h-3.5" />
                      <span>{t('importCollection.hideAllVariants')}</span>
                    </>
                  ) : (
                    <>
                      <ChevronRight className="w-3.5 h-3.5" />
                      <span>{t('importCollection.showAllVariants')}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          <ul className="divide-y divide-hl/5">
            {rows.map((row) => {
              const thumb = previewThumb(row.item.previewMedia);
              const nsfwSkipped = skipNsfw && row.item.nsfw && !row.skip;
              const checked = selected.has(row.item.id) && !isRowBlocked(row);
              const lockedRow = isRowBlocked(row) || row.status !== 'idle';

              const fileCount = row.details?.files?.length ?? 0;
              const pickedFiles = row.details?.files
                ? row.pickedFileIds
                    .map((id) => row.details!.files!.find((f) => f.id === id))
                    .filter((f): f is GameBananaFile => !!f)
                : [];
              const pickedSummary =
                pickedFiles.length === 1
                  ? pickedFiles[0].fileName
                  : pickedFiles.length > 1
                    ? t('importCollection.variantsPicked', { count: pickedFiles.length })
                    : null;

              return (
                <li
                  key={row.item.id}
                  className="px-6 py-4 transition-colors"
                >
                  <div className="flex items-center gap-4">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSelect(row.item.id)}
                      disabled={lockedRow}
                      className="w-4 h-4 accent-accent cursor-pointer disabled:cursor-not-allowed"
                      aria-label={t('importCollection.selectItem', { name: row.item.name })}
                    />
                    <ModThumbnail
                      src={thumb}
                      alt={row.item.name}
                      nsfw={row.item.nsfw}
                      hideNsfw={hideNsfwPreviews}
                      className="w-20 h-14 flex-shrink-0 rounded-sm bg-bg-tertiary"
                    />
                    <div className="min-w-0 flex-1">
                      <a
                        href={row.item.profileUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="text-base font-medium text-text-primary hover:text-accent truncate block"
                        title={row.item.name}
                      >
                        {row.item.name}
                      </a>
                      <div className="text-xs text-text-secondary flex items-center flex-wrap gap-x-2 gap-y-1 mt-1">
                        <span className="px-2 py-0.5 rounded-sm bg-hl/5 border border-hl/5 font-medium">
                          {row.item.modelName}
                        </span>
                        {row.item.submitter && <span>{t('browse.card.byAuthor', { name: row.item.submitter.name })}</span>}
                        {row.item.rootCategory?.name && <span>· {gameBananaCategoryLabel(row.item.rootCategory.name, t)}</span>}
                        {/* Variants chevron sits inline with metadata so the
                            right side only carries the status. Hides on
                            non-selectable / non-idle rows where it would
                            have no effect. */}
                        {row.selectable && row.status === 'idle' && (
                          <button
                            type="button"
                            onClick={() => toggleVariants(row)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-sm text-text-secondary hover:text-text-primary hover:bg-hl/5 cursor-pointer"
                            title={t('importCollection.chooseAVariant')}
                          >
                            {row.variantsOpen ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                            {row.detailsLoading ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : fileCount > 1 ? (
                              <span>{t('importCollection.variantCount', { count: fileCount })}</span>
                            ) : fileCount === 1 ? (
                              <span>{t('importCollection.oneFile')}</span>
                            ) : (
                              <span>{t('importCollection.files')}</span>
                            )}
                          </button>
                        )}
                        {pickedSummary && (
                          <span
                            className="text-accent truncate max-w-[260px]"
                            title={pickedFiles.map((f) => f.fileName).join('\n')}
                          >
                            · {pickedSummary}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Status / cancel. Packs against the title block so
                        the row doesn't carry a giant empty stripe. */}
                    <div className="text-sm flex-shrink-0 text-right">
                      {row.skip ? (
                        <span className="text-text-tertiary">{skipReasonLabel(row.skip, t)}</span>
                      ) : nsfwSkipped ? (
                        <span className="text-text-tertiary">{t('importCollection.skippedNsfw')}</span>
                      ) : row.status === 'installed' ? (
                        <span className="text-state-success inline-flex items-center gap-1.5 justify-end">
                          <CheckCircle2 className="w-4 h-4" /> {t('nav.installed')}
                        </span>
                      ) : row.status === 'resolving' ? (
                        <span className="text-text-secondary inline-flex items-center gap-1.5 justify-end">
                          <Loader2 className="w-4 h-4 animate-spin" /> {t('importCollection.status.resolving')}
                        </span>
                      ) : row.status === 'queued' ? (
                        <button
                          type="button"
                          onClick={() => cancelRow(row)}
                          className="text-accent inline-flex items-center gap-1.5 justify-end hover:text-state-danger cursor-pointer"
                          title={t('downloadQueue.removeFromQueue')}
                        >
                          <Ban className="w-4 h-4" /> {t('importCollection.status.queued')}
                        </button>
                      ) : row.status === 'downloading' ? (
                        <span className="text-accent inline-flex items-center gap-1.5 justify-end">
                          <Loader2 className="w-4 h-4 animate-spin" /> {t('importCollection.status.downloading')}
                        </span>
                      ) : row.status === 'cancelled' ? (
                        <span className="text-text-tertiary inline-flex items-center gap-1.5 justify-end">
                          {t('importCollection.status.cancelled')}
                        </span>
                      ) : row.status === 'failed' ? (
                        <span
                          className="text-state-danger inline-flex items-center gap-1.5 justify-end"
                          title={row.statusMessage}
                        >
                          <AlertTriangle className="w-4 h-4" /> {t('importCollection.status.failed')}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Variant picker */}
                  {row.variantsOpen && (
                    <div className="ml-[100px] mt-3 mb-1">
                      {row.detailsLoading && (
                        <div className="text-xs text-text-secondary flex items-center gap-1.5">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          {t('importCollection.loadingFiles')}
                        </div>
                      )}
                      {row.detailsError && (
                        <div className="text-xs text-state-danger flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          {row.detailsError}
                        </div>
                      )}
                      {!row.detailsLoading && !row.detailsError && row.details && (!row.details.files || row.details.files.length === 0) && (
                        <div className="text-xs text-text-tertiary flex items-start gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                          <span>
                            {t('importCollection.noFiles')}
                          </span>
                        </div>
                      )}
                      {!row.detailsLoading && !row.detailsError && row.details?.files && row.details.files.length > 0 && (
                        <>
                          {row.details.files.length > 1 && (
                            <p className="text-2xs text-text-tertiary mb-1.5">
                              {t('importCollection.variantHint')}
                            </p>
                          )}
                          <ul className="space-y-1">
                            {row.details.files.map((file) => {
                              const explicit = row.pickedFileIds.includes(file.id);
                              const isDefault =
                                row.pickedFileIds.length === 0 &&
                                file.id === getPrimaryFile(row.details!.files!).id;
                              const isPicked = explicit || isDefault;
                            return (
                              <li key={file.id}>
                                <label
                                  className={`flex items-center gap-2.5 px-3 py-2 rounded-sm cursor-pointer text-sm border ${
                                    isPicked
                                      ? 'bg-accent/10 border-accent/40 text-text-primary'
                                      : 'border-transparent hover:bg-hl/5 text-text-secondary'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={explicit}
                                    onChange={() => toggleVariantPick(row, file)}
                                    className="accent-accent cursor-pointer"
                                  />
                                  <span className="truncate flex-1" title={file.fileName}>
                                    {file.fileName}
                                  </span>
                                  {file.isArchived && (
                                    <span className="text-text-tertiary text-2xs uppercase tracking-wide">{t('common.status.archived')}</span>
                                  )}
                                  <span
                                    className="text-text-tertiary text-xs tabular-nums inline-flex items-center gap-1"
                                    title={t('browse.filePicker.downloadsFormatted', { count: file.downloadCount, formatted: file.downloadCount.toLocaleString() })}
                                  >
                                    <Download className="w-3 h-3" />
                                    {file.downloadCount.toLocaleString()}
                                  </span>
                                </label>
                              </li>
                            );
                          })}
                          </ul>
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {loadingItems && (
            <div className="px-6 py-4 text-xs text-text-secondary flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              {totalCount > 0
                ? t('importCollection.loadingItemsProgress', { loaded: rows.length, total: totalCount })
                : t('importCollection.loadingItems')}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex-shrink-0 border-t border-border">
          {/* Post-install prompt: only appears once every submitted item has
              reached a terminal state and at least one mod actually installed.
              Lets the user save the batch as a profile without making the
              decision up front. */}
          {batchSettled && installedBatchIds.length > 0 && (
            <div className="px-5 pt-3 pb-1 flex items-center justify-between gap-3 text-sm">
              <div className="text-text-secondary min-w-0 flex items-center gap-2">
                <span className="text-text-primary font-medium">
                  {t('importCollection.saveAsProfilePrompt', { count: installedBatchIds.length })}
                </span>
                {collection && (
                  <span className="text-text-tertiary truncate" title={collection.name}>
                    (“{collection.name}”)
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {profileStatus.kind === 'idle' && (
                  <Button size="sm" onClick={handleSaveProfile}>
                    {t('importCollection.actions.saveAsProfile')}
                  </Button>
                )}
                {profileStatus.kind === 'creating' && (
                  <span className="text-text-secondary inline-flex items-center gap-1.5 text-xs">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {t('importCollection.status.creatingProfile')}
                  </span>
                )}
                {profileStatus.kind === 'created' && (
                  <span className="text-state-success inline-flex items-center gap-1.5 text-xs">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {t('importCollection.status.profileSaved')}
                  </span>
                )}
                {profileStatus.kind === 'failed' && (
                  <span
                    className="text-state-danger inline-flex items-center gap-1.5 text-xs"
                    title={profileStatus.message}
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {t('importCollection.status.profileFailed')}
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="px-5 py-3 flex items-center justify-between gap-3">
            <div className="text-xs text-text-secondary">
              {submitting && counts.queued + counts.downloading === 0
                ? t('importCollection.status.submitting')
                : batchInFlight
                  ? `${t('importCollection.summary.downloading', { count: counts.downloading })} · ${t('importCollection.summary.queued', { count: counts.queued })} · ${t('importCollection.summary.installed', { count: counts.installed })}${counts.failed > 0 ? ` · ${t('importCollection.summary.failed', { count: counts.failed })}` : ''}`
                  : counts.installed + counts.failed > 0
                    ? `${t('importCollection.summary.installed', { count: counts.installed })}${counts.failed > 0 ? ` · ${t('importCollection.summary.failed', { count: counts.failed })}` : ''}`
                    : selected.size > 0
                      ? t('importCollection.summary.selected', { count: selected.size })
                      : t('importCollection.selectItemsToQueue')}
            </div>
            <div className="flex items-center gap-2">
              {batchInFlight ? (
                <Button variant="danger" onClick={cancelAll}>
                  {t('importCollection.actions.cancelRemaining')}
                </Button>
              ) : (
                <Button variant="secondary" onClick={onClose} disabled={submitting}>
                  {counts.installed > 0 || counts.failed > 0 ? t('common.actions.done') : t('common.actions.cancel')}
                </Button>
              )}
              <Button
                icon={Download}
                onClick={handleQueue}
                disabled={
                  submitting ||
                  selected.size === 0 ||
                  !activeDeadlockPath ||
                  rows.length === 0 ||
                  !rows.some(
                    (r) => selected.has(r.item.id) && r.status === 'idle'
                  )
                }
                isLoading={submitting && counts.queued + counts.downloading === 0}
              >
                {selected.size > 0
                  ? t('importCollection.actions.queueCount', { count: selected.size })
                  : t('importCollection.actions.queue')}
              </Button>
            </div>
          </div>
        </div>
    </Modal>
  );
}
