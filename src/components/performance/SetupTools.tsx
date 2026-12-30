import { ChevronRight, PackageOpen, ScanLine, Share2, SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useComplockStore } from '../../stores/complockStore';
import { panel, quietFocus } from './performanceStyles';
import type { useComplockReview } from './useComplockReview';

export default function SetupTools({ disabled, blocked, exact, skipped, review, onOpen }: {
  disabled: boolean;
  blocked: boolean;
  exact: boolean;
  skipped: number;
  review: ReturnType<typeof useComplockReview>;
  onOpen: (name: 'diagnostics' | 'shield' | 'share') => void;
}) {
  const { t } = useTranslation();
  const external = useComplockStore(s => s.setup?.externallyManaged);
  const tools = [
    { id: 'diagnostics', Icon: ScanLine, title: t('performance.hub.diagnose'), description: t('performance.tools.check') },
    { id: 'shield', Icon: SlidersHorizontal, title: t('performance.shield.title'), description: t('performance.tools.filter'),
      disabled: blocked, status: exact ? t('performance.shield.off') : skipped ? t('performance.shield.skipped', { count: skipped }) : null },
    { id: 'share', Icon: Share2, title: t('performance.hub.share'), description: t('performance.tools.share') },
    { id: 'import', Icon: PackageOpen, title: t('performance.tools.import'), disabled: external,
      description: t(external ? 'performance.tools.external' : 'performance.catalog.formats') },
  ] as const;
  return (
    <section id="settings-performance-tools" tabIndex={-1} className={`${panel} overflow-hidden`} aria-labelledby="performance-tools-title">
      <h3 id="performance-tools-title" className="px-4 pt-4 pb-2 text-base font-medium">{t('performance.tools.title')}</h3>
      <div className="divide-y divide-border/70">
        {tools.map(tool => (
          <button type="button" key={tool.id} id={`settings-performance-${tool.id}`} aria-label={tool.title}
            aria-describedby={`performance-tool-${tool.id}`} disabled={disabled || ('disabled' in tool && tool.disabled)}
            className={`${quietFocus} flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left hover:bg-hl/5 focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-60`}
            onClick={() => tool.id === 'import' ? void review.importPack() : onOpen(tool.id)}>
            <tool.Icon aria-hidden className="size-4 shrink-0 text-text-secondary" />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2 font-medium">
                {tool.title}
                {tool.id === 'shield' && tool.status &&
                  <span className="rounded-sm bg-hl/5 px-2 py-0.5 text-2xs text-text-secondary tabular-nums">{tool.status}</span>}
              </span>
              <span className="mt-0.5 block text-xs text-text-secondary" id={`performance-tool-${tool.id}`}>{tool.description}</span>
            </span>
            <ChevronRight aria-hidden className="size-4 shrink-0 text-text-tertiary" />
          </button>
        ))}
      </div>
    </section>
  );
}
