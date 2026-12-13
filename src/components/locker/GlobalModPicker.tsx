import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpToLine, Check, Search } from 'lucide-react';
import type { Mod } from '../../types/mod';
import { Modal, ModalFooter } from '../common/Modal';
import { Input } from '../common/forms';
import { Button, ModalHeader, Tag } from '../common/ui';

interface GlobalModPickerProps {
  /** Every installed mod. Ones already Global are filtered out here rather than
   *  by the caller, so the list can say so in its empty state. */
  mods: Mod[];
  hideNsfwPreviews: boolean;
  onClose: () => void;
  /** Mark the chosen mods Global. Resolves once every move has been applied. */
  onConfirm: (modIds: string[]) => Promise<void>;
}

/**
 * "Add mods to Global": search installed mods and move the chosen ones into the
 * citadel/grimoire priority root.
 */
export function GlobalModPicker({ mods, hideNsfwPreviews, onClose, onConfirm }: GlobalModPickerProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Candidates are every installed mod that isn't already Global. Locker-managed
  // artifacts (the cards/sounds/colors/trippy VPKs) never appear in the mod list.
  const candidates = useMemo(() => mods.filter((m) => !m.priorityMod), [mods]);

  // Derive the live selection from current candidates so a background reload or
  // partial multi-move failure cannot leave stale ids counted in the footer.
  const resolvableSelected = useMemo(() => {
    const candidateIds = new Set(candidates.map((mod) => mod.id));
    return [...selected].filter((id) => candidateIds.has(id));
  }, [candidates, selected]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pool = q
      ? candidates.filter(
          (m) =>
            m.name.toLowerCase().includes(q) ||
            m.fileName.toLowerCase().includes(q) ||
            m.lockerHero?.toLowerCase().includes(q) ||
            m.categoryName?.toLowerCase().includes(q)
        )
      : candidates;
    // Enabled first, then alphabetical: the mod someone wants to pin is
    // overwhelmingly one they already have on.
    return [...pool].sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [candidates, query]);

  const toggle = (modId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(modId)) next.delete(modId);
      else next.add(modId);
      return next;
    });
  };

  const confirm = async () => {
    if (resolvableSelected.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(resolvableSelected);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      onClose={onClose}
      size="lg"
      dismissable={!busy}
      labelledBy={titleId}
    >
      <ModalHeader
        title={t('locker.globalPicker.title')}
        titleId={titleId}
        onClose={onClose}
        closeLabel={t('common.actions.close')}
        closeDisabled={busy}
      />

      <div className="flex-shrink-0 space-y-3 border-b border-border px-5 pb-4 pt-2">
        <p className="text-xs text-text-secondary">{t('locker.globalPicker.description')}</p>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
          <Input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('locker.globalPicker.searchPlaceholder')}
            className="pl-9"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {filtered.length === 0 ? (
          <p className="px-2 py-8 text-center text-sm text-text-secondary">
            {candidates.length === 0
              ? t('locker.globalPicker.allGlobal')
              : t('locker.globalPicker.noMatches')}
          </p>
        ) : (
          <ul className="space-y-1">
            {filtered.map((mod) => {
              const isSelected = selected.has(mod.id);
              const showArt = mod.thumbnailUrl && !(mod.nsfw && hideNsfwPreviews);
              return (
                <li key={mod.id}>
                  <button
                    type="button"
                    onClick={() => toggle(mod.id)}
                    disabled={busy}
                    aria-pressed={isSelected}
                    className={`flex w-full cursor-pointer items-center gap-3 rounded-sm border px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                      isSelected
                        ? 'border-accent bg-accent/10'
                        : 'border-transparent hover:border-hl/10 hover:bg-bg-tertiary'
                    }`}
                  >
                    <span
                      className={`flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-sm border ${
                        isSelected ? 'border-accent bg-accent text-accent-foreground' : 'border-hl/25'
                      }`}
                    >
                      {isSelected && <Check className="h-3 w-3" />}
                    </span>
                    <span className="h-9 w-16 flex-shrink-0 overflow-hidden rounded-sm border border-hl/[0.08] bg-bg-tertiary">
                      {showArt && (
                        <img src={mod.thumbnailUrl} alt="" className="h-full w-full object-cover" draggable={false} />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-text-primary">{mod.name}</span>
                      <span className="block truncate text-xs text-text-secondary">
                        {mod.lockerHero ?? mod.categoryName ?? mod.fileName}
                      </span>
                    </span>
                    {!mod.enabled && (
                      <Tag tone="neutral" className="flex-shrink-0">
                        {t('locker.globalPicker.disabled')}
                      </Tag>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {error && (
        <p className="flex-shrink-0 border-t border-border px-5 py-2 text-xs text-state-danger">{error}</p>
      )}

      <ModalFooter>
        <span className="mr-auto text-xs text-text-secondary">
          {t('locker.globalPicker.selectedCount', { count: resolvableSelected.length })}
        </span>
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          {t('common.actions.cancel')}
        </Button>
        <Button onClick={() => void confirm()} disabled={resolvableSelected.length === 0 || busy} icon={ArrowUpToLine}>
          {busy ? t('locker.globalPicker.adding') : t('locker.globalPicker.add')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

export default GlobalModPicker;
