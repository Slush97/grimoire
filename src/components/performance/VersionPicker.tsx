import { useTranslation } from 'react-i18next';
import { DropdownSelect } from '../common/forms';
import type { PerformancePresetVersion } from '../../types/electron';

// Option value of the tracked upstream release. Never a bundled version.
const TRACKED = 'latest';

interface VersionPickerProps {
  /** Bundled releases of the selected preset, newest first, never empty. */
  versions: PerformancePresetVersion[];
  /** Null when the installed release matches the checked revision. */
  selected: string | null;
  installed?: PerformancePresetVersion | null;
  /** Called with a bundled version, or null for the tracked release. */
  onSelect: (version: string | null) => void;
  disabled?: boolean;
  /** A checked revision. Selecting it opens the update review. */
  tracked?: { ref: string; date: string } | null;
}

/**
 * Roll a preset back to an older bundled release.
 *
 * Upstream authors tune these configs against whatever hardware they have, and
 * a release that gains frames on one machine can lose them on another (or break
 * something outright, as OptiLock v4.2 did with Doorman's door). Bundling the
 * previous releases means "the update made it worse" has an answer that does not
 * depend on the user hunting down an old gameinfo.gi by hand.
 *
 * The field stays visible even when a preset bundles a single release (the
 * common case: byte-identical releases are collapsed at generation time). It
 * then reads as "this is the release you are about to write", which is worth
 * showing on its own, and the picker row keeps the same shape across presets.
 */
export default function VersionPicker({ versions, selected, installed, onSelect, disabled, tracked }: VersionPickerProps) {
  const { t } = useTranslation();
  const newest = versions[0].version;
  const unbundled = selected && !versions.some((v) => v.version === selected);

  const options = versions.map(entry => ({
    value: entry.version, label: t(entry.version === newest && !tracked
      ? 'performance.version.optionNewest' : 'performance.version.option', { ref: entry.ref, date: entry.date }),
  }));
  if (unbundled) options.unshift({ value: selected, label: installed
    ? t('performance.version.option', { ref: installed.ref, date: installed.date }) : selected });
  if (tracked) options.unshift({ value: TRACKED, label: t('performance.version.optionNewest', tracked) });
  return (
    <div className="space-y-1" data-performance-version="">
      <p className="text-xs text-text-secondary">{t('performance.version.label')}</p>
      <DropdownSelect options={options} value={selected ?? TRACKED} size="sm"
        ariaLabel={t('performance.version.label')} disabled={disabled || options.length < 2}
        onChange={value => onSelect(value === TRACKED ? null : value)} />
    </div>
  );
}
