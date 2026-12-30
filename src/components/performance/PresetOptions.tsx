import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useAppStore, type BrowseArtistRef } from '../../stores/appStore';
import type { PerformanceConfigStatus, PerformancePresetSummary, PerformancePresetVersion } from '../../types/electron';
import { Button, SegmentedControl, Toggle } from '../common/ui';
import VersionPicker from './VersionPicker';
import type { EngineChoice, EngineEdit } from './performanceChoices';
import { joined, link, tuningSwitch } from './performanceStyles';
import type { usePresetUpdate } from './usePresetUpdate';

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

export function PresetSource({ preset, release }: { preset: PerformancePresetSummary; release: PerformancePresetVersion }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const setBrowseUi = useAppStore(s => s.setBrowseUi);
  const artist = () => {
    setBrowseUi({ submitter: SQOOKY_ARTIST, section: 'Mod', hiddenCreatorOverrideId: SQOOKY_ARTIST.id });
    navigate('/browse');
  };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 text-xs text-text-secondary">
      <span>{t('performance.hub.license', { name: preset.upstream.credit, license: preset.upstream.license })}</span>
      <a href={preset.tier === 'clean' ? preset.upstream.url : `${preset.upstream.url}/tree/${release.commit}`}
        target="_blank" rel="noreferrer noopener" className={link}>{t('performance.source')}</a>
      {preset.upstream.repo === SQOOKY_REPO && <>
        <button type="button" className={link} onClick={artist}>{t('performance.preset.authorMods')}</button>
        <a href={SQOOKY_KOFI_URL} className={link} target="_blank" rel="noreferrer noopener">{t('performance.hub.kofi')}</a>
      </>}
    </div>
  );
}

export function PresetOptions({ choice, status, preset, release, upstream, disabled, onChange, onPick, onReview }: {
  choice: EngineChoice;
  status: PerformanceConfigStatus;
  preset: PerformancePresetSummary;
  release: PerformancePresetVersion;
  upstream: ReturnType<typeof usePresetUpdate>;
  disabled: boolean;
  onChange: (edit: EngineEdit) => void;
  onPick: (preset: PerformancePresetSummary, version: string) => void;
  onReview: () => void;
}) {
  const { t } = useTranslation();
  const saving = useAppStore(s => s.settingsLoading);
  const current = status.state === 'applied' && status.appliedPresetId === preset.id;
  const videoChanged = current && status.video ? status.video.total - status.video.applied : 0;
  const { latest, tracking, setTracking, check, busy } = upstream;
  const tracked = latest?.presetId === preset.id && !latest.matchesBundled && latest.ref && latest.date &&
    latest.version && (latest.version !== choice.version || latest.commit !== release.commit)
    ? { ref: latest.ref, date: latest.date } : null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 basis-52">
          <VersionPicker versions={preset.versions} selected={choice.version} tracked={tracked}
            installed={current ? status.appliedRelease : undefined} disabled={disabled || busy}
            onSelect={version => version ? onPick(preset, version) : onReview()} />
        </div>
        {preset.tier !== 'clean' && <>
          <Toggle checked={tracking} onChange={setTracking} disabled={disabled || saving} className={`${tuningSwitch} self-end py-1`}
            label={t('performance.trackLatest.toggle')} aria-label={t('performance.trackLatest.toggle')} />
          <Button variant="secondary" size="sm" disabled={disabled} onClick={() => void check()}
            isLoading={busy} title={t('performance.trackLatest.description')}>
            {t('performance.trackLatest.label')}
          </Button>
        </>}
      </div>
      {release.videoSettingCount > 0 && <div className="space-y-3 text-xs text-text-secondary tabular-nums">
        {choice.videoVariant && release.videoVariants && <div className="flex flex-wrap items-center gap-3">
          <span>{t('performance.video.variant.label')}</span>
          <SegmentedControl label={t('performance.video.variant.label')} value={choice.videoVariant} size="sm"
            className={joined} variant="joined" disabled={disabled}
            options={release.videoVariants.map(value => ({ value, label: t(`performance.video.variant.${value}`) }))}
            onChange={videoVariant => onChange(base => ({ ...base, videoVariant }))} />
        </div>}
        {preset.id.startsWith('optilock-') && (
          <Toggle checked={choice.allowDisplayOverrides === true} disabled={disabled} className={tuningSwitch}
            onChange={allowDisplayOverrides => onChange(base => ({ ...base, allowDisplayOverrides }))}
            label={t('performance.video.override')} description={t('performance.video.description', { count: release.videoSettingCount })} />
        )}
        {videoChanged > 0 && <div className="flex flex-wrap items-center gap-2">
          {t('performance.video.changed', { count: videoChanged })}
          <Button size="sm" variant="ghost" disabled={disabled}
            onClick={() => onChange(base => ({ ...base, restoreVideo: true }))}>{t('performance.video.reapply')}</Button>
        </div>}
      </div>}
    </div>
  );
}
