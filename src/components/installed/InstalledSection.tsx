import { useId, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { SectionHeader } from '../common/PageComponents';

interface InstalledSectionProps {
  title: string;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  meta?: ReactNode;
  actions?: ReactNode;
  /** Avoid constructing the card tree until the section is expanded. */
  children: () => ReactNode;
}

export function InstalledSection({
  title, count, collapsed, onToggle, meta, actions, children,
}: InstalledSectionProps) {
  const contentId = useId();
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <SectionHeader className="!mb-0 !text-xs !font-semibold">
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={contentId}
            onClick={onToggle}
            className="flex cursor-pointer select-none flex-wrap items-center gap-2 rounded-sm py-1 text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <Chevron className="h-4 w-4" aria-hidden />
            <span>{title} ({count})</span>
            {meta}
          </button>
        </SectionHeader>
        {actions}
      </div>
      <div id={contentId} hidden={collapsed}>
        {!collapsed && children()}
      </div>
    </section>
  );
}
