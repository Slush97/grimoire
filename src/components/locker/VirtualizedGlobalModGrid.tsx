import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { LOCKER_CARD_GRID_CLASS } from './ShuffleControls';

interface VirtualizedGlobalModGridProps<T extends { id: string }> {
  items: readonly T[];
  scrollRef: RefObject<HTMLDivElement | null>;
  hasAudioCards?: boolean;
  /** Item ids whose rows must stay mounted even when scrolled offscreen (e.g. active audio preview). */
  pinnedItemIds?: ReadonlySet<string>;
  renderItem: (item: T, index: number) => ReactNode;
}

function parseColumnCount(templateColumns: string): number {
  if (!templateColumns || templateColumns === 'none') return 1;
  const parts = templateColumns.trim().split(/\s+/).filter(Boolean);
  return Math.max(1, parts.length);
}

/**
 * Row-virtualized grid for large Locker Global tabs (HUD, Maps, Music, UI, etc.).
 * Preserves the exact responsive column breakpoints from LOCKER_CARD_GRID_CLASS
 * while keeping mounted DOM nodes bounded when hundreds of global mods exist.
 */
export const VirtualizedGlobalModGrid = memo(function VirtualizedGlobalModGrid<T extends { id: string }>({
  items,
  scrollRef,
  hasAudioCards = false,
  pinnedItemIds,
  renderItem,
}: VirtualizedGlobalModGridProps<T>) {
  'use no memo';
  const gridRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ columns: 2, cardWidth: 320, gap: 16, scrollMargin: 0 });
  const [playingAudioIds, setPlayingAudioIds] = useState<ReadonlySet<string>>(new Set());

  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < items.length; i++) map.set(items[i].id, i);
    return map;
  }, [items]);

  // Drop audio pins for items no longer present in the current tab.
  useEffect(() => {
    setPlayingAudioIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (indexById.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [indexById]);

  // Automatically pin any card with an actively playing <audio> element so
  // scrolling offscreen never unmounts AudioPreviewPlayer and stops playback.
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const onAudioEvent = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLMediaElement)) return;
      const cell = target.closest<HTMLElement>('[data-virtual-global-item-id]');
      const id = cell?.dataset.virtualGlobalItemId;
      if (!id) return;
      const playing = !target.paused && !target.ended;
      setPlayingAudioIds((prev) => {
        if (prev.has(id) === playing) return prev;
        const next = new Set(prev);
        if (playing) next.add(id);
        else next.delete(id);
        return next;
      });
    };
    for (const type of ['play', 'pause', 'ended'] as const) {
      grid.addEventListener(type, onAudioEvent, true);
    }
    return () => {
      for (const type of ['play', 'pause', 'ended'] as const) {
        grid.removeEventListener(type, onAudioEvent, true);
      }
    };
  }, []);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;

    const measure = () => {
      const style = getComputedStyle(grid);
      const columns = parseColumnCount(style.gridTemplateColumns);
      const gap = parseFloat(style.columnGap) || 16;
      const clientWidth = grid.clientWidth;
      if (clientWidth <= 0) return;
      const cardWidth = Math.max(160, (clientWidth - gap * (columns - 1)) / columns);
      const scroller = scrollRef.current;
      let scrollMargin = 0;
      if (scroller) {
        scrollMargin = Math.max(
          0,
          grid.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop,
        );
      }
      setLayout((prev) =>
        prev.columns === columns &&
        Math.abs(prev.cardWidth - cardWidth) < 0.5 &&
        prev.gap === gap &&
        Math.abs(prev.scrollMargin - scrollMargin) < 0.5
          ? prev
          : { columns, cardWidth, gap, scrollMargin },
      );
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;
    let rafId = 0;
    const schedule = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        measure();
      });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(grid);
    if (scrollRef.current) observer.observe(scrollRef.current);
    return () => {
      observer.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [scrollRef]);

  const rowCount = Math.ceil(items.length / layout.columns);
  const estimatedRowHeight = Math.round(((layout.cardWidth - 22) * 9) / 16 + (hasAudioCards ? 104 : 62));

  const pinnedRows = useMemo(() => {
    const rows = new Set<number>();
    if (pinnedItemIds) {
      for (const id of pinnedItemIds) {
        const idx = indexById.get(id);
        if (idx !== undefined) rows.add(Math.floor(idx / layout.columns));
      }
    }
    for (const id of playingAudioIds) {
      const idx = indexById.get(id);
      if (idx !== undefined) rows.add(Math.floor(idx / layout.columns));
    }
    return [...rows].sort((a, b) => a - b);
  }, [pinnedItemIds, playingAudioIds, indexById, layout.columns]);

  const extractRange = useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      const base = defaultRangeExtractor(range);
      if (pinnedRows.length === 0) return base;
      return [...new Set([...base, ...pinnedRows])].sort((a, b) => a - b);
    },
    [pinnedRows],
  );

  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estimatedRowHeight,
    overscan: 2,
    gap: layout.gap,
    scrollMargin: layout.scrollMargin,
    rangeExtractor: extractRange,
  });

  useLayoutEffect(() => {
    rowVirtualizer.measure();
  }, [rowVirtualizer, layout.columns, layout.cardWidth, hasAudioCards]);

  const virtualRows = rowVirtualizer.getVirtualItems();
  const totalHeight = rowVirtualizer.getTotalSize();

  return (
    <div ref={gridRef} className={LOCKER_CARD_GRID_CLASS}>
      <div
        className="relative w-full"
        style={{ height: totalHeight, gridColumn: '1 / -1', overflowAnchor: 'none' }}
      >
        {virtualRows.map((virtualRow) => {
          const start = virtualRow.index * layout.columns;
          const rowItems = items.slice(start, start + layout.columns);
          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              ref={rowVirtualizer.measureElement}
              className="absolute left-0 right-0 grid"
              style={{
                top: virtualRow.start - layout.scrollMargin,
                gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`,
                gap: layout.gap,
              }}
            >
              {rowItems.map((item, colIdx) => (
                <div key={item.id} data-virtual-global-item-id={item.id} className="contents">
                  {renderItem(item, start + colIdx)}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}) as <T extends { id: string }>(props: VirtualizedGlobalModGridProps<T>) => ReactNode;
