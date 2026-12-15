import { memo, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { CameraOff, FileWarning } from 'lucide-react';
import { getHeroChipIconPath } from '../../lib/lockerUtils';
import type { Mod } from '../../types/mod';
import soulUrn from '../../assets/soul-urn.png';

// Batch minWidth writes after synchronous useLayoutEffect reads across all mounted
// FittingTagList instances so 40+ cards mounting in one commit share a single layout
// pass instead of triggering 40+ consecutive forced synchronous reflows.
const pendingMinWidthWrites = new Map<HTMLElement, string>();
let minWidthFlushScheduled = false;

function scheduleMinWidthWrite(element: HTMLElement, value: string): void {
  if (element.style.minWidth === value && !pendingMinWidthWrites.has(element)) return;
  pendingMinWidthWrites.set(element, value);
  if (minWidthFlushScheduled) return;
  minWidthFlushScheduled = true;
  queueMicrotask(() => {
    minWidthFlushScheduled = false;
    for (const [node, width] of pendingMinWidthWrites) {
      if (node.isConnected && node.style.minWidth !== width) {
        node.style.minWidth = width;
      }
    }
    pendingMinWidthWrites.clear();
  });
}

// Shared geometry and neutral colors for Installed cards and import tag controls.
export const MOD_TAG_CHIP_CLASS = 'inline-flex h-[22px] min-w-0 items-center overflow-hidden rounded-md px-1.5 text-2xs font-semibold leading-none';
export const MOD_TAG_SURFACE_CLASS = 'border border-hl/[0.06] bg-bg-tertiary/65 text-text-secondary/80';

export function ChipText({ children }: { children: ReactNode }) {
  return <span className="relative top-[1.5px] min-w-0 truncate leading-[14px]">{children}</span>;
}

export function MetaTextChip({ label, className, title }: { label: string; className: string; title?: string }) {
  return <span className={className} title={title ?? label}><ChipText>{label}</ChipText></span>;
}

function OverlappingIcons({ items, maxWidth, title, iconSize = 22, ...attributes }: {
  items: { id: string; content: ReactNode; title?: string }[];
  maxWidth: number;
  title: string;
  iconSize?: 16 | 20 | 22;
} & HTMLAttributes<HTMLSpanElement>) {
  if (items.length === 0) return null;
  return (
    <span
      role="img"
      aria-label={title}
      title={title}
      className="relative isolate inline-block shrink-0"
      style={{ width: Math.min(maxWidth, items.length * iconSize), height: iconSize, minWidth: iconSize }}
      {...attributes}
    >
      {items.map((item, index) => (
        <span key={item.id} title={item.title} className="absolute top-0 flex items-center" style={{ width: iconSize, height: iconSize, left: items.length === 1 ? 0 : `calc((100% - ${iconSize}px) * ${index / (items.length - 1)})` }}>
          {item.content}
        </span>
      )).reverse()}
    </span>
  );
}

/** Earlier heroes paint in front; the overflow urn stays behind every hero. */
export const HeroIconStack = memo(function HeroIconStack({ heroes, maxVisible = 6, iconSize = 22, maxWidth = 66 }: {
  heroes: readonly string[]; maxVisible?: number; iconSize?: 16 | 20 | 22; maxWidth?: number;
}) {
  const icons = heroes.length > maxVisible ? [...heroes.slice(0, maxVisible - 1), null] : heroes;
  const iconClassName = iconSize === 16 ? 'h-4 w-4' : iconSize === 20 ? 'h-5 w-5' : 'h-[22px] w-[22px]';
  return <OverlappingIcons data-hero-stack maxWidth={maxWidth} iconSize={iconSize} title={heroes.join(', ')} items={icons.map(hero => ({
    id: hero ?? 'overflow',
    content: hero !== null ? <HeroTagLabel heroName={hero} iconClassName={iconClassName} iconOnly /> : (
      <img src={soulUrn} alt="" aria-hidden="true" draggable={false} className={`block ${iconClassName} object-contain grayscale brightness-50 opacity-70`} />
    ),
  }))} />;
});

interface RepairIssueIconsProps {
  outdated?: Mod['outdatedVdata'];
  enabled: boolean;
  models?: Mod['staleModels'];
  requirement?: { icon: ReactNode; title: string };
  t?: TFunction;
}

function RepairIssueIconsInner({ outdated, enabled, models, requirement, t }: RepairIssueIconsProps & { t: TFunction }) {
  const items: { id: string; title: string; content: ReactNode }[] = [];
  if (outdated?.length) items.push({
    id: 'data',
    title: outdated.map(v => t('installed.card.outdatedDataTitle', { count: v.missing, file: v.entry, sample: v.sample.join(', ') })).join('\n\n'),
    content: <span className="flex h-[22px] w-[22px] items-center justify-center"><FileWarning aria-hidden className={`h-4 w-4 ${enabled ? 'text-state-danger' : 'text-state-warning'}`} /></span>,
  });
  if (models?.length) items.push({
    id: 'camera',
    title: t('installed.card.staleModelTitle', { files: models.map(m => m.entry.slice(m.entry.lastIndexOf('/') + 1).replace(/_c$/, '')).join(', ') }),
    content: <span className="flex h-[22px] w-[22px] items-center justify-center"><CameraOff aria-hidden className="h-4 w-4 text-state-warning" /></span>,
  });
  if (requirement?.icon) items.push({ id: 'requirements', title: requirement.title, content: requirement.icon });
  return <OverlappingIcons data-issue-stack role={requirement?.icon ? 'group' : 'img'} maxWidth={110}
    title={items.map(item => item.title).join('\n\n')} items={items} />;
}

function RepairIssueIconsStandalone(props: RepairIssueIconsProps) {
  const { t } = useTranslation();
  return <RepairIssueIconsInner {...props} t={t} />;
}

export function RepairIssueIcons(props: RepairIssueIconsProps) {
  if (!props.outdated?.length && !props.models?.length && !props.requirement?.icon) return null;
  if (props.t) return <RepairIssueIconsInner {...props} t={props.t} />;
  return <RepairIssueIconsStandalone {...props} />;
}

/** Fit a prefix of the ordered labels, reserving the exact overflow-chip width. */
export const FittingTagList = memo(function FittingTagList({ labels, chipClassName }: { labels: readonly string[]; chipClassName: string }) {
  const rowRef = useRef<HTMLSpanElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const [visibleCount, setVisibleCount] = useState(labels.length);
  useLayoutEffect(() => {
    const row = rowRef.current;
    const probe = probeRef.current;
    if (!row || !probe) return;
    let lastRowWidth = -1;
    let lastProbeWidth = -1;
    const measure = () => {
      const available = row.getBoundingClientRect().width;
      const children = probe.children;
      const count = labels.length;
      const widths = new Array<number>(children.length);
      let allZero = true;
      let probeSum = 0;
      for (let i = 0; i < children.length; i++) {
        const w = children[i].getBoundingClientRect().width;
        widths[i] = w;
        probeSum += w;
        if (w !== 0) allZero = false;
      }
      if (available <= 0 && allZero) return;
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      lastRowWidth = available;
      lastProbeWidth = probeSum + Math.max(0, children.length - 1) * gap;
      let used = 0;
      let fitting = 0;
      for (let index = 0; index < count; index++) {
        used += widths[index] + (index > 0 ? gap : 0);
        const remaining = count - index - 1;
        const reserve = remaining > 0 ? gap + widths[count + remaining - 1] : 0;
        if (used + reserve <= available + 0.1) fitting = index + 1;
      }
      const minimumWidth = widths[count * 2 - 1] ?? 0;
      // Only write minWidth when tags actually overflow or the row is narrower
      // than the overflow chip; skipping redundant writes when all tags fit
      // avoids dirtying layout a second time on 99% of newly mounted cards.
      if (fitting < count || available < minimumWidth) {
        scheduleMinWidthWrite(row, `${minimumWidth}px`);
      } else if (row.style.minWidth) {
        scheduleMinWidthWrite(row, '');
      }
      setVisibleCount(previous => previous === fitting ? previous : fitting);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      // ResizeObserver fires once immediately after observe(); skip that redundant
      // pass when the reported widths already match what useLayoutEffect measured.
      if (entries.length > 0 && lastRowWidth >= 0) {
        let changed = false;
        for (const entry of entries) {
          const w = entry.contentRect.width;
          if (entry.target === row && Math.abs(w - lastRowWidth) > 0.5) {
            changed = true;
            break;
          }
          if (entry.target === probe && Math.abs(w - lastProbeWidth) > 0.5) {
            changed = true;
            break;
          }
        }
        if (!changed) return;
      }
      measure();
    });
    observer.observe(row);
    observer.observe(probe);
    return () => {
      observer.disconnect();
      pendingMinWidthWrites.delete(row);
    };
  }, [labels, chipClassName]);
  if (labels.length === 0) return null;
  const clampedVisible = Math.min(visibleCount, labels.length);
  const shown = labels.slice(0, clampedVisible);
  const hidden = labels.slice(clampedVisible);
  return (
    <span ref={rowRef} className="relative flex h-[22px] min-w-0 flex-1 items-center gap-1.5" data-fitting-tags>
      <span aria-hidden="true" className="pointer-events-none invisible absolute inset-0 overflow-hidden">
        <span ref={probeRef} className="flex w-max items-center gap-1.5" data-tag-measure>
          {labels.map(label => <MetaTextChip key={label} label={label} className={`${chipClassName} shrink-0`} />)}
          {labels.map((_, index) => <MetaTextChip key={`overflow-${index}`} label={`+${index + 1}`} className={`${chipClassName} shrink-0`} />)}
        </span>
      </span>
      {shown.map(label => <MetaTextChip key={label} label={label} className={`${chipClassName} shrink-0`} />)}
      {hidden.length > 0 && <MetaTextChip label={`+${hidden.length}`} title={hidden.join('\n')} className={`${chipClassName} shrink-0`} />}
    </span>
  );
});

export const HeroTagLabel = memo(function HeroTagLabel({ heroName, iconClassName = 'h-4 w-4', iconOnly = false }: { heroName: string; iconClassName?: string; iconOnly?: boolean }) {
  const src = getHeroChipIconPath(heroName);
  const [failedSrc, setFailedSrc] = useState<string>();
  const showIcon = failedSrc !== src;
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 align-middle leading-none">
      {showIcon && (
        <img
          src={src}
          alt=""
          aria-hidden="true"
          className={`${iconClassName} block flex-shrink-0 rounded-full object-cover`}
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(src)}
        />
      )}
      {iconOnly && showIcon ? <span className="sr-only">{heroName}</span> : <ChipText>{heroName}</ChipText>}
    </span>
  );
});

