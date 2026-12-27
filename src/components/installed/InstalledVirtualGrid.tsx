import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { installedColumnCount, installedGridOffset, installedPinnedRows, installedRowEstimate, type InstalledWindowView } from './installedWindowing';

/** Lists view mixes drop slots in with mods, so items only need a stable key. */
type GridItem = { key: string };
type InstalledVirtualGridProps<T extends GridItem> = {
  entries: readonly T[];
  scrollRef: RefObject<HTMLDivElement | null>;
  /** Reactive viewport element when available, letting layout measurement run
   *  in the same commit the scroller mounts instead of waiting an extra rAF. */
  scrollElement?: HTMLDivElement | null;
  /** Saved scroll position to target on initial mount before scroll restoration
   *  updates scrollTop, preventing a throwaway mount of row 0 cards. */
  initialScrollOffset?: number;
  gridClassName: string;
  gridStyle?: CSSProperties;
  viewMode: InstalledWindowView;
  renderEntry: (entry: T, renderContent: boolean, cardWidth: number) => ReactNode;
  getEntryKey?: (entry: T) => string;
  revealEntryKey?: string | null;
  draggingKey?: string | null;
  dragging?: boolean;
};

const entryKey = (entry: GridItem) => entry.key;
const FOCUSABLE = 'button, a[href], input, select, textarea, audio[controls], [tabindex]';

function focusableElements(cell: HTMLElement): HTMLElement[] {
  return [...cell.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) =>
    element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
    (element.checkVisibility?.() ?? true),
  );
}

/** Measure natural card heights while keeping every card under one React parent. */
function useRowMeasurements(
  keys: readonly string[],
  indexByKey: ReadonlyMap<string, number>,
  columns: number,
  layout: string,
  resizeRow: (index: number, size: number) => void,
) {
  const cells = useRef(new Map<string, HTMLDivElement>());
  const heights = useRef(new Map<string, number>());
  const queued = useRef(new Set<string>());
  const frame = useRef(0);
  const observer = useRef<ResizeObserver | null>(null);
  const configuration = useRef({ keys, indexByKey, columns, resizeRow });
  const schedule = useCallback((key: string) => {
    queued.current.add(key);
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const { keys, indexByKey, columns, resizeRow } = configuration.current;
      const rows = new Set<number>();
      // Complete layout reads before resizeItem can adjust row offsets.
      for (const key of queued.current) {
        const cell = cells.current.get(key);
        const index = indexByKey.get(key);
        if (!cell || index === undefined) continue;
        const height = cell.getBoundingClientRect().height || cell.offsetHeight;
        if (height > 0) heights.current.set(key, height);
        rows.add(Math.floor(index / columns));
      }
      queued.current.clear();
      for (const row of rows) {
        let height = 0;
        for (const key of keys.slice(row * columns, (row + 1) * columns)) {
          height = Math.max(height, heights.current.get(key) ?? 0);
        }
        if (height > 0) resizeRow(row, height);
      }
    });
  }, []);
  useLayoutEffect(() => {
    configuration.current = { keys, indexByKey, columns, resizeRow };
    for (const key of cells.current.keys()) schedule(key);
  }, [keys, indexByKey, columns, layout, resizeRow, schedule]);
  useLayoutEffect(() => {
    const pending = queued.current;
    const resizeObserver = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        const key = (target as HTMLElement).dataset.installedWindowKey;
        if (key) schedule(key);
      }
    });
    observer.current = resizeObserver;
    for (const cell of cells.current.values()) resizeObserver.observe(cell);
    return () => {
      resizeObserver.disconnect();
      observer.current = null;
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
      pending.clear();
    };
  }, [schedule]);
  return useCallback((cell: HTMLDivElement | null) => {
    if (!cell) return;
    const key = cell.dataset.installedWindowKey!;
    cells.current.set(key, cell);
    observer.current?.observe(cell);
    schedule(key);
    return () => {
      observer.current?.unobserve(cell);
      if (cells.current.get(key) === cell) {
        cells.current.delete(key);
        heights.current.delete(key);
      }
    };
  }, [schedule]);
}

/** Range changes stay inside this boundary instead of rendering the entire page. */
export const InstalledVirtualGrid = memo(function InstalledVirtualGrid<T extends GridItem>({
  entries, scrollRef, scrollElement, initialScrollOffset = 0, gridClassName, gridStyle, viewMode, renderEntry,
  getEntryKey = entryKey, revealEntryKey = null, draggingKey = null, dragging = false,
}: InstalledVirtualGridProps<T>) {
  'use no memo';
  const gridRef = useRef<HTMLDivElement>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState({ columns: 1, width: 0, columnGap: 0, rowGap: 0, margin: 0, ready: false, viewMode });
  const geometryRef = useRef(geometry);
  const resizeAnchor = useRef<{ key: string; delta: number } | null>(null);
  const [interactiveKeys, setInteractiveKeys] = useState<ReadonlySet<string>>(new Set());
  const interactiveKeysRef = useRef(interactiveKeys);
  const [pendingFocus, setPendingFocus] = useState<{ key: string; backwards: boolean } | null>(null);
  // Paint the visible viewport first on mount, then expand overscan to 2 rows
  // once idle or scrolling starts so route switches avoid building offscreen cards.
  const [overscanReady, setOverscanReady] = useState(false);
  const [nearViewport, setNearViewport] = useState(true);
  const initialOffsetRef = useRef(Math.max(0, initialScrollOffset));
  const sawScrollRef = useRef(false);
  const measureNowRef = useRef<(() => void) | null>(null);
  const prevEntriesLengthRef = useRef(entries.length);
  const keys = useMemo(() => entries.map(getEntryKey), [entries, getEntryKey]);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const indexByKey = useMemo(() => new Map(keys.map((key, index) => [key, index])), [keys]);
  const columnCount = geometry.columns;
  const rowCount = Math.ceil(entries.length / columnCount);
  const rowCountRef = useRef(rowCount);
  rowCountRef.current = rowCount;
  const overscanRowsRef = useRef(overscanReady ? 2 : 0);
  overscanRowsRef.current = overscanReady ? 2 : 0;
  const pinnedRows = useMemo(() => {
    const pinned = new Set(interactiveKeys);
    if (pendingFocus) pinned.add(pendingFocus.key);
    for (const target of [revealEntryKey, draggingKey]) {
      if (!target) continue;
      const index = indexByKey.get(target) ?? entries.findIndex((entry) => entry.key === target);
      if (index >= 0 && index !== undefined) pinned.add(keys[index]);
    }
    return installedPinnedRows(pinned, indexByKey, columnCount);
  }, [interactiveKeys, pendingFocus, revealEntryKey, draggingKey, indexByKey, entries, keys, columnCount]);
  const syncNearViewport = useCallback(() => {
    const scroller = scrollRef.current ?? scrollElement;
    const g = geometryRef.current;
    const rows = rowCountRef.current;
    if (!g.ready || !scroller || rows <= 0) {
      setNearViewport((previous) => (previous ? previous : true));
      return;
    }
    const viewportHeight = scroller.clientHeight || scroller.offsetHeight;
    if (viewportHeight <= 0) {
      setNearViewport((previous) => (previous ? previous : true));
      return;
    }
    const rowEst = installedRowEstimate(g.width, g.viewMode) + g.rowGap;
    const measuredSpacerHeight = spacerRef.current?.offsetHeight ?? 0;
    const approxTotalHeight = Math.max(rows * rowEst, measuredSpacerHeight);
    const overscanPx = rowEst * overscanRowsRef.current;
    const rawScrollTop = scroller.scrollTop;
    if (rawScrollTop > 0) sawScrollRef.current = true;
    const effectiveScrollTop = !sawScrollRef.current && rawScrollTop === 0 && initialOffsetRef.current > 0
      ? initialOffsetRef.current
      : rawScrollTop;
    const gridTop = g.margin;
    const gridBottom = gridTop + approxTotalHeight;
    const effectiveScrollHeight = Math.max(scroller.scrollHeight, gridBottom);
    const clampedScrollTop = effectiveScrollHeight > 0
      ? Math.min(effectiveScrollTop, Math.max(0, effectiveScrollHeight - viewportHeight))
      : effectiveScrollTop;
    const viewTop = clampedScrollTop - overscanPx;
    const viewBottom = clampedScrollTop + viewportHeight + overscanPx;
    const nextNear = !(gridBottom < viewTop || gridTop > viewBottom);
    setNearViewport((previous) => (previous === nextNear ? previous : nextNear));
  }, [scrollRef, scrollElement]);
  // TanStack Virtual memoizes rangeExtractor calls strictly by
  // (startIndex, endIndex, overscan, count, rangeExtractor). Driving offscreen
  // culling through reactive `nearViewport` state guarantees single-row grids
  // (where startIndex/endIndex stay [0, 0]) get a fresh extractor reference and
  // remount immediately whenever scrolling or filtering brings them into view.
  const extractRange = useCallback((range: Parameters<typeof defaultRangeExtractor>[0]) => {
    if (!nearViewport) {
      return pinnedRows.length > 0 ? [...pinnedRows] : [];
    }
    const base = defaultRangeExtractor(range);
    if (pinnedRows.length === 0) return base;
    return [...new Set([...base, ...pinnedRows])].sort((a, b) => a - b);
  }, [nearViewport, pinnedRows]);
  const getRowKey = useCallback((index: number) => keys[index * columnCount] ?? index, [keys, columnCount]);
  // This boundary reads mutable TanStack measurements imperatively, so keep it uncompiled.
  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current ?? scrollElement ?? null,
    estimateSize: () => installedRowEstimate(geometry.width, viewMode),
    initialOffset: initialOffsetRef.current,
    overscan: overscanReady ? 2 : 0,
    gap: geometry.rowGap,
    scrollMargin: geometry.margin,
    useAnimationFrameWithResizeObserver: true,
    rangeExtractor: extractRange,
    getItemKey: getRowKey,
  });
  rowVirtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    const liveScrollTop = (scrollRef.current ?? scrollElement)?.scrollTop ?? instance.scrollOffset ?? 0;
    return item.start < liveScrollTop;
  };
  const resizeRow = useCallback((index: number, height: number) => {
    const current = rowVirtualizer.measurementsCache[index]?.size;
    if (current !== undefined && Math.abs(current - height) < 1.5) return;
    rowVirtualizer.resizeItem(index, height);
  }, [rowVirtualizer]);
  const measureCell = useRowMeasurements(keys, indexByKey, columnCount, `${geometry.width}:${viewMode}`, resizeRow);

  useLayoutEffect(() => { geometryRef.current = geometry; }, [geometry]);
  useLayoutEffect(() => { interactiveKeysRef.current = interactiveKeys; }, [interactiveKeys]);
  useEffect(() => {
    // Once initial scroll restoration has settled, stop falling back to the
    // saved mount offset so subsequent filters/searches never read stale offset.
    if (initialOffsetRef.current <= 0) return;
    const timer = window.setTimeout(() => {
      initialOffsetRef.current = 0;
      syncNearViewport();
    }, 550);
    return () => window.clearTimeout(timer);
  }, [syncNearViewport]);
  useEffect(() => {
    const scroller = scrollRef.current ?? scrollElement;
    if (!scroller) return;
    scroller.addEventListener('scroll', syncNearViewport, { passive: true });
    return () => scroller.removeEventListener('scroll', syncNearViewport);
  }, [scrollRef, scrollElement, syncNearViewport]);
  useEffect(() => {
    if (overscanReady) return;
    const scroller = scrollRef.current ?? scrollElement;
    const activate = () => setOverscanReady(true);
    const timer = window.setTimeout(activate, 180);
    scroller?.addEventListener('scroll', activate, { passive: true, once: true });
    return () => {
      window.clearTimeout(timer);
      scroller?.removeEventListener('scroll', activate);
    };
  }, [overscanReady, scrollRef, scrollElement]);
  useEffect(() => {
    setInteractiveKeys((previous) => {
      const retained = new Set([...previous].filter((key) => indexByKey.has(key)));
      return retained.size === previous.size ? previous : retained;
    });
    setPendingFocus((previous) => previous && !indexByKey.has(previous.key) ? null : previous);
  }, [indexByKey]);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    let frame = 0;
    let observer: ResizeObserver | undefined;
    let siblingObserver: MutationObserver | undefined;
    let boundScroller: HTMLDivElement | null = null;
    let onGridResizeEvent: ((event: Event) => void) | null = null;
    const connect = () => {
      frame = 0;
      const scroller = scrollRef.current ?? scrollElement;
      // Child layout effects can run before the enclosing scroller's ref is
      // attached. Retry after the commit instead of leaving geometry unbound.
      if (!scroller) { frame = requestAnimationFrame(connect); return; }
      boundScroller = scroller;
      const measure = () => {
        const style = getComputedStyle(grid);
        const previous = geometryRef.current;
        const columns = installedColumnCount(style.gridTemplateColumns);
        const columnGap = parseFloat(style.columnGap) || (viewMode === 'compact' ? 12 : 16);
        const rowGap = parseFloat(style.rowGap) || columnGap;
        const width = Math.max(0, (grid.clientWidth - columnGap * (columns - 1)) / columns);
        // A hidden or not-yet-laid-out grid has no usable card geometry.
        // ResizeObserver will retry when its container acquires a width.
        if (width <= 0) return;
        const margin = installedGridOffset(grid, scroller);
        if (previous.ready && (previous.columns !== columns || previous.width !== width) &&
          scroller.scrollTop >= previous.margin && scroller.scrollTop < previous.margin + rowVirtualizer.getTotalSize()) {
          const row = rowVirtualizer.getVirtualItems().find((candidate) => candidate.end > scroller.scrollTop);
          const key = row && keysRef.current[row.index * previous.columns];
          if (row && key) resizeAnchor.current = { key, delta: Math.max(0, scroller.scrollTop - row.start) };
        }
        setGeometry((previous) => previous.columns === columns && previous.width === width &&
          previous.columnGap === columnGap && previous.rowGap === rowGap && previous.margin === margin && previous.ready
          && previous.viewMode === viewMode ? previous : { columns, width, columnGap, rowGap, margin, ready: true, viewMode });
      };
      measureNowRef.current = measure;
      const scheduleMeasure = () => {
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure(); });
      };
      const observeAncestors = () => {
        observer?.disconnect();
        observer = new ResizeObserver(scheduleMeasure);
        observer.observe(grid);
        // Earlier sections can move this grid without changing its dimensions.
        let ancestor: HTMLElement | null = grid;
        while (ancestor && ancestor !== scroller) {
          for (let sibling = ancestor.previousElementSibling; sibling; sibling = sibling.previousElementSibling) observer.observe(sibling);
          ancestor = ancestor.parentElement;
          if (ancestor) observer.observe(ancestor);
        }
      };
      measure();
      observeAncestors();
      // Preceding sections (such as Enabled) can mount or unmount during filtering
      // without changing the scroller box dimensions; watch direct children along
      // the ancestor chain so we re-measure margin and re-attach ResizeObservers.
      siblingObserver = new MutationObserver(() => {
        observeAncestors();
        measure();
      });
      let parentNode: HTMLElement | null = grid.parentElement;
      while (parentNode) {
        siblingObserver.observe(parentNode, { childList: true });
        if (parentNode === scroller) break;
        parentNode = parentNode.parentElement;
      }
      onGridResizeEvent = (event: Event) => {
        if (event.target === grid) return;
        measure();
      };
      scroller.addEventListener('installed-virtual-grid-resize', onGridResizeEvent);
    };
    connect();
    return () => {
      measureNowRef.current = null;
      observer?.disconnect();
      siblingObserver?.disconnect();
      if (boundScroller && onGridResizeEvent) {
        boundScroller.removeEventListener('installed-virtual-grid-resize', onGridResizeEvent);
        // Notify sibling grids synchronously if this section unmounts (e.g. filtering to Disabled only).
        boundScroller.dispatchEvent(new Event('installed-virtual-grid-resize'));
      }
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scrollRef, scrollElement, gridClassName, gridStyle, viewMode, rowVirtualizer]);

  useLayoutEffect(() => {
    if (prevEntriesLengthRef.current === entries.length) return;
    prevEntriesLengthRef.current = entries.length;
    // Filtering or search can resize an earlier grid in the same commit; re-read
    // our vertical offset synchronously before paint so newly visible rows mount.
    initialOffsetRef.current = 0;
    measureNowRef.current?.();
  }, [entries.length]);

  useLayoutEffect(() => {
    rowVirtualizer.measure();
  }, [rowVirtualizer, geometry.width, geometry.margin, columnCount, viewMode, rowCount]);
  useLayoutEffect(() => {
    const anchor = resizeAnchor.current;
    if (!anchor) return;
    resizeAnchor.current = null;
    const index = indexByKey.get(anchor.key);
    if (index === undefined) return;
    rowVirtualizer.getVirtualItems();
    const row = rowVirtualizer.measurementsCache[Math.floor(index / columnCount)];
    if (row) {
      // measure() schedules a React update. Reserve its new height immediately
      // so the browser cannot clamp this scroll against the previous columns.
      if (spacerRef.current) spacerRef.current.style.height = `${rowVirtualizer.getTotalSize()}px`;
      rowVirtualizer.scrollToOffset(row.start + Math.min(anchor.delta, Math.max(0, row.size - 1)));
    }
  }, [rowVirtualizer, geometry.width, columnCount, viewMode, indexByKey]);
  const totalHeight = rowVirtualizer.getTotalSize();
  useLayoutEffect(() => {
    syncNearViewport();
    gridRef.current?.dispatchEvent(new Event('installed-virtual-grid-resize', { bubbles: true }));
  }, [totalHeight, geometry.margin, geometry.ready, geometry.width, geometry.rowGap, geometry.viewMode, columnCount, rowCount, overscanReady, syncNearViewport]);

  const refreshCell = useCallback((cell: HTMLElement) => {
    const key = cell.dataset.installedWindowKey;
    if (!key || !cell.isConnected) return;
    const pinned = cell.contains(document.activeElement) || cell.matches('[data-state="open"]') ||
      !!cell.querySelector('[data-state="open"]') || [...cell.querySelectorAll('audio')].some((audio) => !audio.paused && !audio.ended);
    setInteractiveKeys((previous) => {
      if (previous.has(key) === pinned) return previous;
      const next = new Set(previous);
      if (pinned) next.add(key); else next.delete(key);
      return next;
    });
  }, []);

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const onInteraction = (event: Event) => {
      const cell = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-installed-window-key]') : null;
      if (!cell) return;
      refreshCell(cell);
      // focusout fires before activeElement has moved to its next owner.
      if (event.type === 'focusout') {
        const timer = setTimeout(() => { timers.delete(timer); refreshCell(cell); }, 0);
        timers.add(timer);
      }
    };
    const eventTypes = ['focusin', 'focusout', 'play', 'pause', 'ended'];
    for (const type of eventTypes) grid.addEventListener(type, onInteraction, true);
    const observer = new MutationObserver((mutations) => {
      const cells = new Set<HTMLElement>();
      for (const mutation of mutations) {
        const cell = mutation.target instanceof Element ? mutation.target.closest<HTMLElement>('[data-installed-window-key]') : null;
        if (cell) cells.add(cell);
      }
      for (const cell of cells) refreshCell(cell);
    });
    observer.observe(grid, { subtree: true, attributes: true, attributeFilter: ['data-state'] });
    return () => {
      observer.disconnect();
      for (const type of eventTypes) grid.removeEventListener(type, onInteraction, true);
      for (const timer of timers) clearTimeout(timer);
    };
  }, [refreshCell]);

  const hasInteractiveKeys = interactiveKeys.size > 0;
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid || !hasInteractiveKeys) return;
    // Only observe subtree childList mutations while at least one card is pinned
    // for focus/audio/menu interaction, avoiding mutation record churn during
    // ordinary virtualized scrolling.
    const observer = new MutationObserver((mutations) => {
      const cells = new Set<HTMLElement>();
      for (const mutation of mutations) {
        const cell = mutation.target instanceof Element ? mutation.target.closest<HTMLElement>('[data-installed-window-key]') : null;
        if (cell && interactiveKeysRef.current.has(cell.dataset.installedWindowKey!)) cells.add(cell);
      }
      for (const cell of cells) refreshCell(cell);
    });
    observer.observe(grid, { subtree: true, childList: true });
    return () => observer.disconnect();
  }, [hasInteractiveKeys, refreshCell]);

  useLayoutEffect(() => {
    if (!pendingFocus) return;
    const cell = [...(gridRef.current?.querySelectorAll<HTMLElement>('[data-installed-window-key]') ?? [])]
      .find((candidate) => candidate.dataset.installedWindowKey === pendingFocus.key);
    if (!cell) return;
    const controls = focusableElements(cell);
    const target = pendingFocus.backwards ? controls.at(-1) : controls[0];
    target?.focus();
    setPendingFocus(null);
  }, [pendingFocus]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab' || event.defaultPrevented || !(event.target instanceof HTMLElement)) return;
    const cell = event.target.closest<HTMLElement>('[data-installed-window-key]');
    const key = cell?.dataset.installedWindowKey;
    if (!cell || !key) return;
    const controls = focusableElements(cell);
    if (event.target !== (event.shiftKey ? controls[0] : controls.at(-1))) return;
    const index = indexByKey.get(key);
    if (index === undefined) return;
    const nextKey = keys[index + (event.shiftKey ? -1 : 1)];
    if (!nextKey) return;
    const mounted = [...(gridRef.current?.querySelectorAll<HTMLElement>('[data-installed-window-key]') ?? [])]
      .some((candidate) => candidate.dataset.installedWindowKey === nextKey && candidate.querySelector(FOCUSABLE));
    if (!mounted) {
      event.preventDefault();
      setPendingFocus({ key: nextKey, backwards: event.shiftKey });
    }
  };

  const virtualRows = rowVirtualizer.getVirtualItems();
  const heavyRows = new Set(virtualRows.map((row) => row.index));
  // The scroller ref may attach after our first layout effect. Construct cards
  // only once it and the grid width are measured, never at the zero-width default.
  const rows = !geometry.ready ? [] : dragging ? rowVirtualizer.measurementsCache : virtualRows;
  return <div
    ref={gridRef}
    className={gridClassName}
    style={gridStyle}
    data-installed-virtual-grid=""
    data-installed-window-grid=""
    data-installed-window-ready={geometry.ready ? 'true' : 'false'}
    onKeyDownCapture={onKeyDown}
  >
    <div ref={spacerRef} className="relative w-full" style={{ height: totalHeight, gridColumn: '1 / -1', overflowAnchor: 'none' }}>
      {rows.flatMap((row) => {
        const renderContent = heavyRows.has(row.index);
        const start = row.index * columnCount;
        return entries.slice(start, start + columnCount).map((entry, offset) => <div
          key={keys[start + offset]}
          ref={renderContent ? measureCell : undefined}
          className="absolute top-0 flex min-w-0 flex-col"
          style={{
            top: row.start - geometry.margin,
            left: offset * (geometry.width + geometry.columnGap),
            width: geometry.width,
            height: renderContent ? undefined : row.size,
            contain: 'layout style',
          }}
          data-installed-window-row={row.index}
          data-installed-window-key={keys[start + offset]}
          data-installed-window-entry-key={entry.key}
        >{renderEntry(entry, renderContent, geometry.width)}</div>);
      })}
    </div>
  </div>;
}) as <T extends GridItem>(props: InstalledVirtualGridProps<T>) => ReactNode;
