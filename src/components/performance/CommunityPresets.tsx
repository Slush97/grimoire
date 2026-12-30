import { Check, ChevronRight, SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useAppStore, type BrowseArtistRef } from '../../stores/appStore';
import type { PerformanceConfigStatus, PerformanceLatestInfo, PerformancePresetSummary, PerformancePresetVersion } from '../../types/electron';
import { Button, SegmentedControl, Toggle } from '../common/ui';
import VersionPicker from './VersionPicker';
import type { EngineChoice } from './performanceDraft';
import { checkbox, joined, link, panel, quietFocus, selectedCard, tuningSwitch } from './performanceStyles';
import { ExactConfigToggle } from './PerformanceUI';
import sqookyAvatar from '../../assets/performance-authors/sqooky.png';
import dacooderAvatar from '../../assets/performance-authors/dacooder.jpg';
import eskayAvatar from '../../assets/performance-authors/eskay.png';
import kaizuchanerusAvatar from '../../assets/performance-authors/kaizuchanerus.jpg';

const SQOOKY_KOFI_URL = 'https://ko-fi.com/sqooky';
/** Presets sourced from this repo get the in-app artist link for its author. */
const SQOOKY_REPO = 'Sqooky/OptimizationLock';

// Sqooky's GameBanana identity, so the credit opens the in-app artist view
// (Browse scoped to their submissions) like any other artist link.
const SQOOKY_ARTIST: BrowseArtistRef = {
  id: 3826762,
  name: 'Sqooky!',
  avatarUrl: 'https://images.gamebanana.com/img/av/69f9ec7828119.png',
  profileUrl: 'https://gamebanana.com/members/3826762',
  kofiUrl: SQOOKY_KOFI_URL,
};

// GameBanana avatars, bundled so opening Settings makes no network request.
// Authors without a GameBanana account we could verify get an initial instead.
const AUTHOR_AVATARS: Record<string, string> = {
  Sqooky: sqookyAvatar,
  dacooder: dacooderAvatar,
  Eskay: eskayAvatar,
  kaizuchanerus: kaizuchanerusAvatar,
};


interface Props {
  choice: EngineChoice;
  status: PerformanceConfigStatus;
  presets: PerformancePresetSummary[];
  preset: PerformancePresetSummary;
  release: PerformancePresetVersion;
  latest: PerformanceLatestInfo | null;
  tracking: boolean;
  onTrack: (enabled: boolean) => void;
  disabled: boolean;
  tuningBusy: boolean;
  onExactChange: (exact: boolean) => void;
  onChange: (choice: EngineChoice) => void;
  onPick: (preset: PerformancePresetSummary, version?: string) => void;
  onCheck: () => void;
  onReview: () => void;
  onComplock: () => void;
}

export default function CommunityPresets({
  choice, status, presets, preset, release, latest, tracking, onTrack, disabled, tuningBusy,
  onChange, onExactChange, onPick, onCheck, onReview, onComplock,
}: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const setBrowseUi = useAppStore(s => s.setBrowseUi);
  const saving = useAppStore(s => s.settingsLoading);
  const applied = status.state === 'applied' && status.appliedPresetId !== 'complock-only';
  const current = status.appliedPresetId === preset.id && applied;
  const videoChanged = current && status.video ? status.video.total - status.video.applied : 0;
  const tracked = latest?.presetId === preset.id && !latest.matchesBundled && latest.ref && latest.date &&
    latest.version && (latest.version !== choice.version || latest.commit !== release.commit)
    ? { ref: latest.ref, date: latest.date } : null;

  const artist = () => {
    setBrowseUi({ submitter: SQOOKY_ARTIST, section: 'Mod', hiddenCreatorOverrideId: SQOOKY_ARTIST.id });
    navigate('/browse');
  };
  return (
    <div className="@container space-y-4">
      <div className="grid gap-3 @min-[32rem]:grid-cols-2 @min-[45rem]:grid-cols-3">
        <div role="radiogroup" aria-label={t('performance.presetsLabel')} data-state={applied ? 'active' : 'inactive'}
          className="contents">
          {presets.map(item => {
            const checked = item.id === choice.presetId;
            const avatar = AUTHOR_AVATARS[item.author];
            return (
              <label key={item.id} data-preset={item.id} data-selected={checked || undefined}
                className={`flex min-w-0 cursor-pointer flex-col gap-3 rounded-sm border p-4 transition-colors motion-reduce:transition-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent ${
                  checked ? selectedCard : 'border-border bg-bg-secondary hover:border-hl/30'
                } ${disabled ? 'cursor-not-allowed' : ''}`}>
                <span className="flex items-start gap-2">
                  <input type="radio" className="sr-only" checked={checked} name="performance-preset"
                    disabled={disabled} onChange={() => onPick(item)} onClick={checked ? () => onPick(item) : undefined} />
                  {avatar ? <img alt="" src={avatar} className="size-7 shrink-0 rounded-full object-cover ring-1 ring-hl/10" /> :
                    <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-bg-tertiary text-xs font-medium text-text-secondary ring-1 ring-hl/10">
                      {item.author.charAt(0)}
                    </span>}
                  <span className="min-w-0 flex-1 self-center font-mod-title text-sm leading-tight text-balance break-words text-text-primary">{item.name}</span>
                  <span className={`mt-1 rounded-sm px-1.5 py-0.5 text-2xs ${
                    item.isDefault ? 'bg-accent/15 text-accent light:text-text-primary' : item.unstable
                      ? 'bg-state-warning/10 text-state-warning' : 'bg-hl/5 text-text-secondary'
                  }`}>
                    {t(item.isDefault ? 'performance.preset.recommended' : item.unstable
                      ? 'performance.preset.experimental' : `performance.preset.tier.${item.tier}`)}
                  </span>
                </span>
                <span className="text-xs leading-relaxed text-pretty text-text-secondary">{t(`performance.preset.tierBlurb.${item.tier}`)}</span>
                <span className="mt-auto flex items-center justify-between gap-2 border-t border-border/40 pt-2.5 text-2xs text-text-tertiary">
                  {item.author}
                  {applied && item.id === status.appliedPresetId && <span className="ml-auto text-text-secondary">{t('performance.hub.active')}</span>}
                  {checked && <Check aria-hidden className="ml-2 size-3.5 text-accent" />}
                </span>
              </label>
            );
          })}
        </div>
        <button type="button" data-preset="complock" disabled={disabled} onClick={onComplock}
          className={`${quietFocus} ${panel} col-span-full flex cursor-pointer flex-wrap items-center justify-between gap-3 px-4 py-3 text-left hover:bg-hl/5`}>
          <span className="grid size-9 shrink-0 place-items-center rounded-sm border border-hl/10 bg-bg-sunken text-text-secondary">
            <SlidersHorizontal className="size-4" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 basis-52">
            <span className="font-mod-title text-sm text-text-primary">{t('performance.hub.complockConfig')}</span>
            <span className="ml-2 text-2xs text-text-tertiary">{t('performance.hub.complockCredit')}</span>
            <span className="mt-0.5 block text-xs text-text-secondary">{t('performance.hub.complockBlurb')}</span>
          </span>
          <span className="ml-auto flex items-center gap-1 text-xs font-medium text-text-primary">
            {t('performance.hub.openComplock')}<ChevronRight className="size-4" aria-hidden />
          </span>
        </button>
      </div>
      <div data-state={applied ? 'active' : 'inactive'} className={`${panel} space-y-4 p-4`}>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1 basis-52">
            <VersionPicker versions={preset.versions} selected={choice.version} tracked={tracked}
              installed={current ? status.appliedRelease : undefined} disabled={disabled}
              onSelect={version => version ? onPick(preset, version) : onReview()} />
          </div>
          {preset.tier !== 'clean' && (
            <Button variant="secondary" size="sm" disabled={disabled} onClick={onCheck} title={t('performance.trackLatest.description')}>
              {t('performance.trackLatest.label')}
            </Button>
          )}
        </div>
        {preset.tier !== 'clean' && <div className="grid gap-4 @min-[40rem]:grid-cols-2">
          <Toggle checked={tracking} onChange={onTrack} disabled={disabled || saving} className={tuningSwitch}
            label={t('performance.trackLatest.toggle')} aria-label={t('performance.trackLatest.toggle')}
            description={t('performance.trackLatest.hint')} />
          <ExactConfigToggle checked={choice.safetyShield === false} disabled={disabled || tuningBusy} onChange={onExactChange} />
        </div>}
        {release.videoSettingCount > 0 && <div className="space-y-2 text-xs text-text-secondary tabular-nums">
          <p>{t('performance.video.description', { count: release.videoSettingCount })}</p>
          {preset.id.startsWith('optilock-') && (
            <label className="flex cursor-pointer items-start gap-2 text-sm text-text-primary">
              <input type="checkbox" className={checkbox} disabled={disabled} checked={choice.allowDisplayOverrides === true}
                onChange={e => onChange({ ...choice, allowDisplayOverrides: e.target.checked })} />
              {t('performance.video.override')}
            </label>
          )}
          {choice.videoVariant && release.videoVariants && <div className="flex flex-wrap items-center gap-3">
            <span>{t('performance.video.variant.label')}</span>
            <SegmentedControl label={t('performance.video.variant.label')} value={choice.videoVariant} size="sm"
              className={joined} variant="joined" disabled={disabled}
              options={release.videoVariants.map(value => ({ value, label: t(`performance.video.variant.${value}`) }))}
              onChange={videoVariant => onChange({ ...choice, videoVariant })} />
          </div>}
          {videoChanged > 0 && <div className="flex flex-wrap items-center gap-2">
            {t('performance.video.changed', { count: videoChanged })}
            <Button size="sm" variant="ghost" disabled={disabled || choice.restoreVideo}
              onClick={() => onChange({ ...choice, restoreVideo: true })}>{t('performance.video.reapply')}</Button>
          </div>}
        </div>}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-text-secondary">
          <span>{t('performance.hub.license', { name: preset.upstream.credit, license: preset.upstream.license })}</span>
          <a href={preset.tier === 'clean' ? preset.upstream.url : `${preset.upstream.url}/tree/${release.commit}`}
            target="_blank" rel="noreferrer noopener" className={link}>{t('performance.source')}</a>
          {preset.upstream.repo === SQOOKY_REPO && <>
            <button type="button" className={link} onClick={artist}>{t('performance.preset.authorMods')}</button>
            <a href={SQOOKY_KOFI_URL} className={link} target="_blank" rel="noreferrer noopener">{t('performance.hub.kofi')}</a>
          </>}
        </div>
      </div>
    </div>
  );
}
