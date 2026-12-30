import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { Card, Button, SegmentedControl, Toggle } from '../common/ui';
import EditorPickerModal from './EditorPickerModal';
import VersionPicker from './VersionPicker';
import GameplayOptIns from './GameplayOptIns';
import ConvarOverrides from './ConvarOverrides';
import { useAppStore, type BrowseArtistRef } from '../../stores/appStore';
import { showToast } from '../../stores/toastStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import {
  applyPerformanceConfig,
  checkPerformanceLatest,
  commitPerformancePlan,
  getPerformanceUpstreamDiff,
  repairPerformanceWithShield,
  undoLastPerformanceChange,
  getPerformanceConfigStatus,
  listPerformancePresets,
  openPerformanceConfigFile,
  reapplyWipedPerformanceConfig,
  removePerformanceConfig,
  resetPerformanceConfigOverrides,
  restorePerformanceConfigBackup,
  setPerformanceConvarOverride,
  setPerformanceConvarOverrideEnabled,
} from '../../lib/api';
import {
  savedOptIns,
  savedVersion,
  hasPinnedVersion,
  savedVideoVariant,
  sortPresetsByTier,
} from '../../lib/performanceSelection';
import sqookyAvatar from '../../assets/performance-authors/sqooky.png';
import dacooderAvatar from '../../assets/performance-authors/dacooder.jpg';
import eskayAvatar from '../../assets/performance-authors/eskay.png';
import kaizuchanerusAvatar from '../../assets/performance-authors/kaizuchanerus.jpg';
import type {
  PerformanceConfigStatus,
  PerformanceLatestInfo,
  PerformanceUpstreamDiff,
  PerformancePresetSummary,
} from '../../types/electron';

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

interface Notice {
  tone: 'warning' | 'danger' | 'neutral';
  text: string;
  action?: { label: string; run: () => void };
  secondary?: { label: string; run: () => void };
}

// Settings card for the bundled community performance configs. Picking a
// config, version or gameplay setting writes it to gameinfo.gi straight away;
// the only other actions put it back after something removed it, or forget it.
export default function PerformanceConfigCard() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<PerformanceConfigStatus | null>(null);
  const [presets, setPresets] = useState<PerformancePresetSummary[]>([]);
  const [latest, setLatest] = useState<PerformanceLatestInfo | null>(null);
  const [review, setReview] = useState<PerformanceUpstreamDiff | null>(null);
  const [busy, setBusy] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const settings = useAppStore((s) => s.settings);
  const saveSettings = useAppStore((s) => s.saveSettings);
  const setBrowseUi = useAppStore((s) => s.setBrowseUi);
  const navigate = useNavigate();

  const applied = status?.state === 'applied';
  const wiped = status?.state === 'wiped';
  // A game update resets the search paths too, so a file that still loads mods
  // had the config taken out on purpose.
  const gameinfoLoadsMods = useGameinfoStore(
    (s) =>
      s.gameinfo?.configured === true ||
      s.gameinfo?.reason === 'language-paths-missing' ||
      s.gameinfo?.reason === 'boot-paths-missing'
  );

  // While a config is in the file, the file is the truth. Otherwise show the
  // saved choice, falling back to the recommended preset.
  const selectedId =
    (applied ? status?.appliedPresetId : null) ??
    settings?.performanceConfigPresetId ??
    presets.find((p) => p.isDefault)?.id ??
    presets[0]?.id ??
    '';
  const selected = presets.find((p) => p.id === selectedId) ?? null;
  const selectedVersion = (applied && status.appliedVersion) || (selected ? savedVersion(settings, selected) : '');
  const selectedRelease = (applied && status.appliedRelease) ||
    selected?.versions.find((v) => v.version === selectedVersion) || selected?.versions[0] || null;
  const selectedOptIns = useMemo(
    () => (applied && status?.appliedOptIns) || (selected ? savedOptIns(settings, selected, selectedVersion) : []),
    [applied, status, settings, selected, selectedVersion]
  );
  const selectedVideoVariant = (applied && status.appliedVideoVariant) ||
    savedVideoVariant(settings, selectedId, selectedRelease);

  const trackLatest = !!selected && selected.tier !== 'clean' && settings?.performanceTrackLatest !== false;
  const pinned = !!selected && hasPinnedVersion(settings, selected);
  const candidate = trackLatest && latest?.presetId === selectedId && !latest.matchesBundled ? latest : null;
  const trackedRelease = applied && candidate?.version && candidate.ref && candidate.date
    ? { ref: candidate.ref, date: candidate.date }
    : null;
  const videoCount = selectedRelease?.videoSettingCount ?? 0;

  const readStatus = useCallback(async (): Promise<PerformanceConfigStatus> => {
    try {
      return await getPerformanceConfigStatus();
    } catch {
      return {
        state: 'error',
        appliedVersion: null,
        bundledVersion: '',
        message: t('performance.statusReadError'),
      };
    }
  }, [t]);
  const refresh = useCallback(() => readStatus().then(setStatus), [readStatus]);

  useEffect(() => {
    void refresh();
    void listPerformancePresets()
      .then(setPresets)
      .catch(() => setPresets([]));
  }, [refresh]);

  // Ask upstream for its newest release while tracking is on. The main
  // process throttles repeat checks, so this is mostly a cache read.
  const settingsLoaded = !!settings;
  useEffect(() => {
    if (!settingsLoaded || !trackLatest || !selectedId) return;
    let stale = false;
    void checkPerformanceLatest(selectedId)
      .then((info) => {
        if (!stale) setLatest(info);
      })
      .catch(() => {
        if (!stale) setLatest(null);
      });
    return () => {
      stale = true;
    };
  }, [settingsLoaded, trackLatest, selectedId]);

  // Hand edits made in an external editor show up without a restart.
  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  // Every write goes through here. The returned status of an apply omits the
  // written opt-ins, so a successful write re-reads the full status.
  const run = async (action: () => Promise<PerformanceConfigStatus>) => {
    setBusy(true);
    setReview(null);
    try {
      const result = await action();
      if (result.state === 'error' && result.errorKey) {
        showToast(t(`performance.error.${result.errorKey}`), { tone: 'error' });
        await refresh();
      } else if (result.state === 'error') setStatus(result);
      else await refresh();
      return result;
    } catch {
      await refresh();
      return null;
    } finally {
      setBusy(false);
      // Keep the app-wide banner in step with what this card just wrote.
      void useGameinfoStore.getState().recheck();
    }
  };

  // Override writes keep the card's applied status on validation errors, so
  // the pin editor stays mounted and shows the service's message inline.
  const runOverride = async (action: () => Promise<PerformanceConfigStatus>) => {
    setBusy(true);
    try {
      const result = await action();
      if (result.state !== 'error') await refresh();
      return result;
    } catch {
      return null;
    } finally {
      setBusy(false);
      void useGameinfoStore.getState().recheck();
    }
  };

  // A settings change names the active revision. Only accepting the
  // displayed diff can replace it with the checked upstream candidate.
  const write = (
    preset: PerformancePresetSummary,
    version: string,
    optIns: string[],
    { restoreVideo = false, videoVariant }: { restoreVideo?: boolean; videoVariant?: string | null } = {}
  ) => {
    const variant = videoVariant !== undefined ? videoVariant
      : preset.id === selectedId && version === selectedVersion ? selectedVideoVariant
      : savedVideoVariant(settings, preset.id, preset.versions.find((v) => v.version === version) ?? preset.versions[0]);
    return run(() => applyPerformanceConfig(preset.id, optIns, version, restoreVideo, variant));
  };

  const reviewUpdate = async (bundledOnly = false) => {
    setBusy(true);
    try {
      const diff = await getPerformanceUpstreamDiff(selectedId, bundledOnly);
      if (diff.hasUpdate && diff.preview) setReview(diff);
      else await refresh();
    } catch {
      showToast(t('performance.error.stale'), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const acceptUpdate = async () => {
    if (!review?.preview || !settings) return;
    const planId = review.preview.planId;
    const result = await run(() => commitPerformancePlan(planId));
    if (result?.state === 'applied') {
      const versions = { ...settings.performanceConfigVersions };
      delete versions[selectedId];
      await saveSettings({ ...settings, performanceConfigVersions: versions });
    }
  };

  const onToggle = async (on: boolean) => {
    if (!selected) return;
    if (on) await write(selected, selectedVersion, selectedOptIns);
    else await run(removePerformanceConfig);
  };

  const onSelectPreset = async (preset: PerformancePresetSummary) => {
    if (!settings || preset.id === selectedId) return;
    const before = settings;
    const previous = status;
    const next = { ...settings, performanceConfigPresetId: preset.id };
    await saveSettings(next);
    if (!applied || !previous) return;
    const version = savedVersion(next, preset);
    const result = await write(preset, version, savedOptIns(next, preset, version));
    if (result?.state !== 'applied') return;
    showToast(t('performance.switched', { preset: t(`performance.preset.tier.${preset.tier}`) }), {
      tone: 'success',
      actionLabel: t('common.actions.undo'),
      onAction: () => {
        void saveSettings(before);
        void run(undoLastPerformanceChange);
      },
    });
  };

  // Selecting the checked revision opens its review without changing settings.
  const onSelectVersion = async (version: string | null) => {
    if (!settings || !selected) return;
    if (version === null) return reviewUpdate();
    if (applied && version === selected.versions[0].version && !trackedRelease && version !== selectedVersion) {
      return reviewUpdate(true);
    }
    const target = version;
    const follow = version === selected.versions[0].version && !trackedRelease;
    const versions = { ...(settings.performanceConfigVersions ?? {}) };
    if (follow) delete versions[selectedId];
    else versions[selectedId] = target;
    const next = { ...settings, performanceConfigVersions: versions };
    await saveSettings(next);
    if (applied) {
      await write(selected, target, savedOptIns(next, selected, target));
    }
  };

  const onChangeOptIns = async (keys: string[]) => {
    if (!settings || !selected) return;
    await saveSettings({
      ...settings,
      performanceConfigOptIns: { ...settings.performanceConfigOptIns, [selectedId]: keys },
    });
    if (applied) await write(selected, selectedVersion, keys);
  };

  const onSelectVideoVariant = async (variant: string) => {
    if (!settings || !selected) return;
    await saveSettings({
      ...settings,
      performanceVideoVariants: { ...settings.performanceVideoVariants, [selectedId]: variant },
    });
    if (applied) await write(selected, selectedVersion, selectedOptIns, { videoVariant: variant });
  };

  const onToggleTrackLatest = async (on: boolean) => {
    if (!settings || !selected) return;
    setLatest(null);
    await saveSettings({ ...settings, performanceTrackLatest: on });
    setReview(null);
  };

  // Global convar pins. The service resolves the applied preset/version
  // itself, so pinning a value never also updates the preset as a side effect.
  const onSetConvar = (key: string, value: string) =>
    runOverride(() => setPerformanceConvarOverride(key, value));

  const onToggleConvar = (key: string, enabled: boolean) =>
    runOverride(() => setPerformanceConvarOverrideEnabled(key, enabled));

  const onRemoveConvar = (key: string) =>
    runOverride(() => setPerformanceConvarOverride(key, null));

  const openFile = async () => {
    setOpenError(null);
    try {
      await openPerformanceConfigFile();
    } catch {
      setOpenError(t('performance.error.editor'));
    }
  };

  const onEditFile = () => {
    // First use: ask which app to open with (.gi maps to text/plain, which
    // often resolves to a word processor). The choice persists in settings.
    if (settings?.externalEditorPath === undefined) setPickerOpen(true);
    else void openFile();
  };

  const onChooseEditor = async (editorPath: string | null) => {
    setPickerOpen(false);
    if (settings) await saveSettings({ ...settings, externalEditorPath: editorPath });
    void openFile();
  };

  const viewSqookyInBrowse = () => {
    // This link says "Mods", so do not inherit a previously selected
    // Sound/WiP section when entering the artist page from Settings.
    setBrowseUi({
      submitter: SQOOKY_ARTIST,
      section: 'Mod',
      hiddenCreatorOverrideId: SQOOKY_ARTIST.id,
    });
    navigate('/browse');
  };

  const bundledActive = selected?.versions.some((v) => v.version === status?.appliedVersion);
  const newestVersion = candidate?.version ?? (bundledActive ? selected?.versions[0].version : null);
  const newestCommit = candidate?.commit ?? (bundledActive ? selected?.versions[0].commit : null);
  const updateAvailable = applied && !pinned && !!newestVersion &&
    (status?.appliedVersion !== newestVersion || (!!newestCommit && !!status.appliedRelease &&
      newestCommit !== status.appliedRelease.commit));
  // Applied without the video settings the applied release ships: an apply
  // from before Grimoire wrote video.txt, or one made before the game created it.
  const videoPending = applied && (status?.videoAvailable ?? 0) > 0 && !status?.video;
  const videoChanged = applied && status?.video ? status.video.total - status.video.applied : 0;

  const notice: Notice | null = !status
    ? null
    : status.state === 'unmanaged'
      ? {
          tone: 'neutral',
          text: status.unmanagedConvarsMatch ? t('performance.notice.unmanaged') : t('performance.notice.unverified'),
        }
    : status.state === 'error'
      ? { tone: 'danger', text: status.errorKey ? t(`performance.error.${status.errorKey}`) : status.message }
      : wiped && status.canRestoreBackup
        ? {
            tone: 'warning',
            text: t('performance.notice.damaged'),
            action: { label: t('performance.restoreBackup'), run: () => void run(restorePerformanceConfigBackup) },
          }
        : wiped && gameinfoLoadsMods
          ? {
              tone: 'neutral',
              text: t('performance.notice.removed'),
              action: { label: t('performance.restore'), run: () => void run(reapplyWipedPerformanceConfig) },
              secondary: { label: t('common.actions.dismiss'), run: () => void run(removePerformanceConfig) },
            }
          : wiped
            ? {
                tone: 'warning',
                text: t('performance.notice.wiped'),
                action: { label: t('performance.restore'), run: () => void run(reapplyWipedPerformanceConfig) },
              }
            : applied && status.needsSafetyReview
              ? {
                  tone: 'warning',
                  text: t('performance.review.active', { count: status.heldBackActiveCount }),
                  action: { label: t('performance.review.repair'), run: () => void run(repairPerformanceWithShield) },
                }
            : updateAvailable && selected
              ? {
                  tone: 'neutral',
                  text: t('performance.notice.update'),
                  action: {
                    label: t('performance.update'),
                    run: () => void reviewUpdate(!candidate?.version),
                  },
                }
              : applied && status.outdated && selected
                ? {
                    tone: 'neutral',
                    text: t('performance.notice.outdated'),
                    action: {
                      label: t('performance.update'),
                      run: () => void write(selected, selectedVersion, selectedOptIns),
                    },
                  }
                : videoPending && status.videoFileMissing
                  ? { tone: 'neutral', text: t('performance.notice.videoNoFile') }
                  : videoPending && selected
                    ? {
                        tone: 'neutral',
                        text: t('performance.notice.videoPending'),
                        action: {
                          label: t('performance.video.apply'),
                          run: () => void write(selected, selectedVersion, selectedOptIns),
                        },
                      }
                    : applied && status.handEdited
                      ? { tone: 'neutral', text: t('performance.notice.handEdited') }
                      : null;

  const overrideCount = status?.overrideCount ?? 0;
  const sortedPresets = sortPresetsByTier(presets);
  // While the switch is off, presets and options stay pickable so users can
  // stage a choice before enabling, but drop accent color and recede so the
  // card cannot be mistaken for active.
  const sectionTone = `transition-[opacity,filter] duration-150 ease-out motion-reduce:transition-none ${
    applied ? '' : 'opacity-60 grayscale'
  }`;

  return (
    <Card
      title={t('performance.title')}
      description={t('performance.description')}
      accentEdge="none"
      className="lg:col-span-2"
      contentClassName="p-0!"
      action={
        <Toggle
          checked={applied}
          onChange={(on) => void onToggle(on)}
          label={
            <span
              className={
                applied
                  ? 'text-text-primary'
                  : 'text-text-secondary transition-colors group-hover:text-text-primary'
              }
            >
              {applied ? t('performance.on') : t('performance.off')}
            </span>
          }
          disabled={busy || !selected || !!status?.canRestoreBackup}
        />
      }
    >
      {review?.preview?.presetId === selectedId && applied && (
        <div className="space-y-3 border-b border-hl/5 px-5 py-3 text-sm" role="region" aria-label={t('performance.review.title')}>
          <p className="text-text-primary">
            {t(review.currentVersion === review.latestVersion ? 'performance.review.revision' : 'performance.review.summary', {
              from: review.currentVersion, to: review.latestVersion,
              added: review.addedCount, changed: review.changedCount, removed: review.removedCount,
            })}
          </p>
          {review.preview.heldBack.length > 0 && (
            <details className="text-xs text-text-secondary">
              <summary className="cursor-pointer">
                {t('performance.review.held', { count: review.preview.heldBack.length })}
              </summary>
              <ul className="mt-2 max-h-48 space-y-2 overflow-auto">
                {review.preview.heldBack.map((entry, index) => (
                  <li key={`${entry.id}-${index}`}>
                    <code className="break-all">{entry.id} {entry.value}</code>
                    {' '}{t(`performance.guardrail.${entry.reason}`)}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void acceptUpdate()} disabled={busy}>{t('performance.review.apply')}</Button>
            <Button size="sm" variant="secondary" onClick={() => setReview(null)} disabled={busy}>
              {t('performance.review.keep')}
            </Button>
          </div>
        </div>
      )}
      {notice && !review && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hl/5 px-5 py-3">
          <p
            className={`text-sm ${
              notice.tone === 'danger'
                ? 'text-state-danger'
                : notice.tone === 'warning'
                  ? 'text-state-warning'
                  : 'text-text-primary'
            }`}
          >
            {notice.text}
          </p>
          <div className="flex items-center gap-2">
            {notice.secondary && (
              <Button size="sm" variant="secondary" onClick={notice.secondary.run} disabled={busy}>
                {notice.secondary.label}
              </Button>
            )}
            {notice.action && (
              <Button size="sm" onClick={notice.action.run} isLoading={busy}>
                {notice.action.label}
              </Button>
            )}
          </div>
        </div>
      )}

      <div
        role="radiogroup"
        aria-label={t('performance.presetsLabel')}
        data-state={applied ? 'active' : 'inactive'}
        className={`grid gap-3 p-5 sm:grid-cols-2 xl:grid-cols-3 ${sectionTone}`}
      >
        {sortedPresets.map((preset) => {
          const checked = preset.id === selectedId;
          const avatar = AUTHOR_AVATARS[preset.author];
          const cardStateClass = checked
            ? applied
              ? 'border-accent bg-accent/5'
              : 'border-dashed border-hl/30 bg-hl/[0.04]'
            : 'border-border hover:border-hl/20';
          return (
            <label
              key={preset.id}
              data-selected={checked ? 'true' : undefined}
              className={`flex gap-3 rounded-sm border p-4 transition-colors has-[:focus-visible]:ring-2 ${
                applied ? 'has-[:focus-visible]:ring-accent' : 'has-[:focus-visible]:ring-hl/60'
              } ${cardStateClass} ${busy ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
            >
              <input
                type="radio"
                name="performance-preset"
                checked={checked}
                onChange={() => void onSelectPreset(preset)}
                disabled={busy}
                className="sr-only"
              />
              <span
                aria-hidden="true"
                className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
                  checked
                    ? applied
                      ? 'border-accent bg-accent'
                      : 'border-text-tertiary bg-transparent'
                    : 'border-hl/25 bg-transparent'
                }`}
              >
                {checked && (
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      applied ? 'bg-accent-foreground' : 'bg-text-tertiary'
                    }`}
                  />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-medium text-text-primary">
                    {t(`performance.preset.tier.${preset.tier}`)}
                  </span>
                  {preset.isDefault && (
                    <span className="text-xs text-text-secondary">{t('performance.preset.recommended')}</span>
                  )}
                  {preset.unstable && (
                    <span className="text-xs text-state-warning">{t('performance.preset.experimental')}</span>
                  )}
                </span>
                <span className="mt-1.5 flex items-center gap-2 text-xs text-text-secondary">
                  {avatar ? (
                    <img src={avatar} alt="" className="h-5 w-5 shrink-0 rounded-full" />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-bg-tertiary text-[10px] font-medium uppercase text-text-secondary"
                    >
                      {preset.author.charAt(0)}
                    </span>
                  )}
                  <span className="min-w-0 truncate" title={preset.name}>
                    {preset.author}
                  </span>
                </span>
                <span className="mt-2 block text-xs text-text-secondary">
                  {t(`performance.preset.tierBlurb.${preset.tier}`)}
                </span>
              </span>
            </label>
          );
        })}
      </div>

      {selectedVideoVariant && selectedRelease?.videoVariants && (
        <div
          data-state={applied ? 'active' : 'inactive'}
          className={`border-t border-hl/5 px-5 py-4 ${sectionTone}`}
        >
          <span className="block text-sm font-medium text-text-primary">
            {t('performance.video.variant.label')}
          </span>
          <p className="mt-0.5 mb-2.5 text-xs text-text-secondary">
            {t('performance.video.variant.description')}
          </p>
          <SegmentedControl
            label={t('performance.video.variant.label')}
            value={selectedVideoVariant}
            onChange={(variant) => void onSelectVideoVariant(variant)}
            options={selectedRelease.videoVariants.map((variant) => ({
              value: variant,
              label: t(`performance.video.variant.${variant}`),
            }))}
            disabled={busy}
            className={busy ? 'opacity-60' : ''}
          />
        </div>
      )}

      {applied && (
        <ConvarOverrides
          overrides={status?.pinnedConvars ?? {}}
          policyWithheld={status?.policyWithheld}
          fileValues={status?.managedConvarValues}
          disabled={busy}
          onSet={onSetConvar}
          onToggle={onToggleConvar}
          onRemove={onRemoveConvar}
        />
      )}

      <div className="border-t border-hl/5">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          aria-expanded={advancedOpen}
          className="flex w-full cursor-pointer items-center justify-between px-5 py-3 text-left text-sm text-text-secondary transition-colors hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {t('performance.advanced')}
          <ChevronDown
            className={`h-4 w-4 shrink-0 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>

        {advancedOpen && selected && selectedRelease && (
          <div
            data-state={applied ? 'active' : 'inactive'}
            className={`space-y-5 px-5 pb-5 ${sectionTone}`}
          >
            <VersionPicker
              versions={selected.versions}
              selected={trackedRelease && !updateAvailable && status?.appliedVersion === candidate?.version ? null : selectedVersion}
              installed={status?.appliedRelease}
              onSelect={(version) => void onSelectVersion(version)}
              disabled={busy}
              tracked={trackedRelease}
            />

            {selected.tier !== 'clean' && <Toggle
              checked={trackLatest}
              onChange={(on) => void onToggleTrackLatest(on)}
              label={t('performance.trackLatest.label')}
              description={t('performance.trackLatest.description')}
              disabled={busy}
            />}

            {videoCount > 0 && (
              <div>
                <p className="text-xs text-text-secondary">
                  {t('performance.video.description', { count: videoCount })}
                </p>
                {videoChanged > 0 && selected && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <p className="text-xs text-text-secondary">
                      {t('performance.video.changed', { count: videoChanged })}
                    </p>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void write(selected, selectedVersion, selectedOptIns, { restoreVideo: true })
                      }
                    >
                      {t('performance.video.reapply')}
                    </Button>
                  </div>
                )}
              </div>
            )}

            <GameplayOptIns
              controls={selectedRelease.optIn}
              selected={selectedOptIns}
              onChange={(keys) => void onChangeOptIns(keys)}
              fileValues={applied ? status?.managedConvarValues : undefined}
              savedValues={applied ? status?.savedConvarValues : undefined}
              disabled={busy}
            />

            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            {applied && (
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="secondary" onClick={onEditFile} disabled={busy}>
                    {t('performance.editFile')}
                  </Button>
                  {settings?.externalEditorPath !== undefined && (
                    <Button size="sm" variant="ghost" onClick={() => setPickerOpen(true)} disabled={busy}>
                      {t('performance.changeEditor')}
                    </Button>
                  )}
                  {overrideCount > 0 && (
                    // Acts on what is in the file, so discarding edits never
                    // also switches preset or moves off a rolled-back release.
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          resetPerformanceConfigOverrides(
                            status?.appliedPresetId ?? selectedId,
                            status?.appliedOptIns ?? [],
                            status?.appliedVersion ?? selectedVersion,
                            status?.appliedVideoVariant ?? null
                          )
                        )
                      }
                    >
                      {t('performance.resetOverrides', { count: overrideCount })}
                    </Button>
                  )}
                </div>
                {openError && <p className="mt-2 text-xs text-state-danger">{openError}</p>}
              </div>
            )}

            <p className="ml-auto flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-secondary">
              <span>
                {selected.upstream.credit} ({selected.upstream.license})
              </span>
              <a
                href={selected.tier === 'clean' ? selected.upstream.url : `${selected.upstream.url}/tree/${selectedRelease.commit}`}
                target="_blank"
                rel="noreferrer noopener"
                className="text-accent hover:underline"
              >
                {t('performance.source')}
              </a>
              {selected.upstream.repo === SQOOKY_REPO && (
                <>
                  <button type="button" onClick={viewSqookyInBrowse} className="cursor-pointer text-accent hover:underline">
                    {t('performance.preset.authorMods')}
                  </button>
                  <a href={SQOOKY_KOFI_URL} target="_blank" rel="noreferrer noopener" className="text-accent hover:underline">
                    Ko-fi
                  </a>
                </>
              )}
            </p>
            </div>
          </div>
        )}
      </div>

      {pickerOpen && (
        <EditorPickerModal
          onClose={() => setPickerOpen(false)}
          onChoose={(editorPath) => void onChooseEditor(editorPath)}
        />
      )}
    </Card>
  );
}
