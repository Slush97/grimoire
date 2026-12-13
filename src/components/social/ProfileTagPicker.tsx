import { useTranslation } from 'react-i18next';
import { Sparkles } from 'lucide-react';
import {
  PROFILE_TAGS,
  MAX_PROFILE_TAGS,
  type ProfileTag as SocialProfileTag,
} from '@grimoire/social-types';
import { getProfileTagLabelKey } from './profileTagLabels';

interface ProfileTagPickerProps {
  selected: readonly SocialProfileTag[];
  onChange: (next: SocialProfileTag[]) => void;
  suggested?: readonly SocialProfileTag[];
  disabled?: boolean;
}

export default function ProfileTagPicker({
  selected,
  onChange,
  suggested = [],
  disabled = false,
}: ProfileTagPickerProps) {
  const { t } = useTranslation();
  const atLimit = selected.length >= MAX_PROFILE_TAGS;

  const toggle = (tag: SocialProfileTag) => {
    if (disabled) return;
    if (selected.includes(tag)) {
      onChange(selected.filter((item) => item !== tag));
    } else if (!atLimit) {
      onChange([...selected, tag]);
    }
  };

  const applySuggested = () => {
    if (disabled || suggested.length === 0) return;
    onChange(suggested.slice(0, MAX_PROFILE_TAGS));
  };

  const hasUnappliedSuggestions =
    suggested.length > 0 &&
    (selected.length === 0 || suggested.some((tag) => !selected.includes(tag)));

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-text-secondary">
          {t('social.tags.label', { max: MAX_PROFILE_TAGS })}
        </span>
        <div className="flex items-center gap-2">
          {hasUnappliedSuggestions && (
            <button
              type="button"
              onClick={applySuggested}
              disabled={disabled}
              className="inline-flex items-center gap-1 text-2xs text-accent hover:text-accent-hover transition-colors cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3 h-3" />
              {t('social.tags.applySuggested')}
            </button>
          )}
          <span className="text-2xs text-text-tertiary tabular-nums">
            {selected.length}/{MAX_PROFILE_TAGS}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {PROFILE_TAGS.map((tag) => {
          const isSelected = selected.includes(tag);
          const isSuggested = !isSelected && suggested.includes(tag);
          const isDisabled = disabled || (!isSelected && atLimit);
          return (
            <button
              key={tag}
              type="button"
              onClick={() => toggle(tag)}
              disabled={isDisabled}
              aria-pressed={isSelected}
              className={`px-2 py-1 rounded-sm text-xs border transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 disabled:cursor-not-allowed ${
                isSelected
                  ? 'bg-accent/15 border-accent text-text-primary'
                  : isSuggested
                    ? 'bg-bg-tertiary border-accent/40 text-text-primary hover:border-accent'
                    : 'bg-bg-tertiary border-hl/10 text-text-secondary hover:text-text-primary hover:border-hl/20'
              }`}
            >
              {t(getProfileTagLabelKey(tag))}
            </button>
          );
        })}
      </div>
    </div>
  );
}
