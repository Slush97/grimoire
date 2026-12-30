import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PerformancePresetSummary } from '../../types/electron';
import { selectedCard } from './performanceStyles';
import sqookyAvatar from '../../assets/performance-authors/sqooky.png';
import dacooderAvatar from '../../assets/performance-authors/dacooder.jpg';
import eskayAvatar from '../../assets/performance-authors/eskay.png';
import kaizuchanerusAvatar from '../../assets/performance-authors/kaizuchanerus.jpg';

// GameBanana avatars, bundled so opening Settings makes no network request.
// Authors without a GameBanana account we could verify get an initial instead.
const AUTHOR_AVATARS: Record<string, string> = {
  Sqooky: sqookyAvatar,
  dacooder: dacooderAvatar,
  Eskay: eskayAvatar,
  kaizuchanerus: kaizuchanerusAvatar,
};

export default function PresetGrid({ presets, selected, active, disabled, pending, onPick }: {
  presets: PerformancePresetSummary[];
  selected: string;
  active: boolean;
  disabled: boolean;
  pending: string[];
  onPick: (preset: PerformancePresetSummary) => void;
}) {
  const { t } = useTranslation();
  return (
    <div id="settings-performance-fps" role="radiogroup" tabIndex={-1} aria-label={t('performance.presetsLabel')}
      data-state={active ? 'active' : 'inactive'} className="grid gap-3 p-5 sm:grid-cols-2 xl:grid-cols-3">
      {presets.map(item => {
        const checked = active && selected === item.id;
        const loading = pending.includes(item.id);
        const avatar = AUTHOR_AVATARS[item.author];
        return (
          <label key={item.id} data-preset={item.id} data-selected={checked || undefined} aria-busy={loading}
            className={`flex min-w-0 flex-col gap-2 rounded-sm border p-3.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent motion-reduce:transition-none ${
              checked ? selectedCard : 'border-border hover:border-hl/25 hover:bg-hl/5'
            } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
            <input type="radio" name="performance-preset" className="sr-only" checked={checked}
              aria-label={item.name} disabled={disabled} onChange={() => onPick(item)} />
            <span className="flex min-w-0 items-center gap-2">
              {avatar ? <img src={avatar} alt="" className="size-6 shrink-0 rounded-full object-cover ring-1 ring-hl/10" /> :
                <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-bg-tertiary text-xs font-medium text-text-secondary ring-1 ring-hl/10">
                  {item.author.charAt(0)}
                </span>}
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-mod-title text-sm leading-tight wrap-anywhere text-text-primary">{item.name}</span>
                {item.isDefault && <span className="rounded-sm bg-hl/5 px-1.5 py-0.5 text-2xs text-text-secondary">
                  {t('performance.preset.recommended')}
                </span>}
              </span>
              {loading ? <Loader2 aria-hidden className="size-4 shrink-0 text-accent motion-safe:animate-spin" /> :
                <span aria-hidden className={`grid size-4 shrink-0 place-items-center rounded-full border-2 ${
                  checked ? 'border-accent bg-accent' : 'border-hl/25'
                }`}>
                  {checked && <span className="size-1.5 rounded-full bg-accent-foreground" />}
                </span>}
            </span>
            <span className="text-xs leading-relaxed text-pretty text-text-secondary">{t(`performance.preset.tierBlurb.${item.tier}`)}</span>
          </label>
        );
      })}
    </div>
  );
}
