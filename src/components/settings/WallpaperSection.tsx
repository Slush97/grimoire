import { useMemo, useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../../stores/appStore';
import { showOpenDialog } from '../../lib/api';
import { isVideoWallpaperUrl, WALLPAPER_DEFAULTS, WALLPAPER_EXTENSIONS } from '../../lib/wallpaper';
import type { SetAppearanceWallpaperErrorCode } from '../../types/electron';
import { Button, Slider } from '../common/ui';
import Tx from '../translation/Tx';

export default function WallpaperSection() {
  const { t } = useTranslation();
  const settings = useAppStore((s) => s.settings);
  const wallpaper = useAppStore((s) => s.appearanceImages.wallpaper);
  const setAppearanceWallpaperFromFile = useAppStore((s) => s.setAppearanceWallpaperFromFile);
  const removeAppearanceImage = useAppStore((s) => s.removeAppearanceImage);
  const saveSettings = useAppStore((s) => s.saveSettings);

  const savedOpacity = settings?.wallpaperOpacity ?? WALLPAPER_DEFAULTS.wallpaperOpacity;
  const savedBlur = settings?.wallpaperBlur ?? WALLPAPER_DEFAULTS.wallpaperBlur;
  const savedOverlay = settings?.wallpaperOverlay ?? WALLPAPER_DEFAULTS.wallpaperOverlay;
  const saved = useMemo(
    () => ({
      wallpaperOpacity: savedOpacity,
      wallpaperBlur: savedBlur,
      wallpaperOverlay: savedOverlay,
    }),
    [savedOpacity, savedBlur, savedOverlay],
  );

  const [draft, setDraft] = useState(saved);
  const [previousSaved, setPreviousSaved] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (saved !== previousSaved) {
    setPreviousSaved(saved);
    setDraft(saved);
  }

  const formatWallpaperError = (code: SetAppearanceWallpaperErrorCode): string => {
    switch (code) {
      case 'IMAGE_TOO_LARGE':
        return t('settings.appearance.wallpaper.errors.imageTooLarge');
      case 'VIDEO_TOO_LARGE':
        return t('settings.appearance.wallpaper.errors.videoTooLarge');
      case 'UNSUPPORTED_TYPE':
        return t('settings.appearance.wallpaper.errors.unsupportedType');
      default:
        return t('settings.appearance.art.applyError');
    }
  };

  const chooseWallpaper = async () => {
    if (busy) return;
    const path = await showOpenDialog({
      title: t('settings.appearance.wallpaper.choose'),
      filters: [
        {
          name: t('settings.appearance.wallpaper.fileFilter'),
          extensions: [...WALLPAPER_EXTENSIONS],
        },
      ],
    });
    if (!path) return;
    setBusy(true);
    setError(null);
    try {
      const result = await setAppearanceWallpaperFromFile(path);
      if (!result.ok) {
        setError(formatWallpaperError(result.code));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.appearance.art.applyError'));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!settings || busy) return;
    setBusy(true);
    try {
      await saveSettings({ ...settings, ...draft });
    } finally {
      setBusy(false);
    }
  };

  const clearWallpaper = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await removeAppearanceImage('wallpaper');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.appearance.art.applyError'));
    } finally {
      setBusy(false);
    }
  };

  const isDefault =
    draft.wallpaperOpacity === WALLPAPER_DEFAULTS.wallpaperOpacity &&
    draft.wallpaperBlur === WALLPAPER_DEFAULTS.wallpaperBlur &&
    draft.wallpaperOverlay === WALLPAPER_DEFAULTS.wallpaperOverlay;

  const savedIsDefault =
    saved.wallpaperOpacity === WALLPAPER_DEFAULTS.wallpaperOpacity &&
    saved.wallpaperBlur === WALLPAPER_DEFAULTS.wallpaperBlur &&
    saved.wallpaperOverlay === WALLPAPER_DEFAULTS.wallpaperOverlay;

  const changed =
    draft.wallpaperOpacity !== saved.wallpaperOpacity ||
    draft.wallpaperBlur !== saved.wallpaperBlur ||
    draft.wallpaperOverlay !== saved.wallpaperOverlay;

  const reset = async () => {
    if (busy || isDefault) return;
    setDraft(WALLPAPER_DEFAULTS);
    if (settings && !savedIsDefault) {
      setBusy(true);
      try {
        await saveSettings({ ...settings, ...WALLPAPER_DEFAULTS });
      } finally {
        setBusy(false);
      }
    }
  };

  const isVideo = isVideoWallpaperUrl(wallpaper);
  const previewStyle = {
    opacity: draft.wallpaperOpacity / 100,
    filter: draft.wallpaperBlur > 0 ? `blur(${draft.wallpaperBlur}px)` : undefined,
    transform: 'scale(1.04)',
  };

  return (
    <section className="space-y-3" aria-label={t('settings.appearance.wallpaper.title')}>
      <div>
        <h3 className="text-sm font-semibold text-text-primary">
          <Tx k="settings.appearance.wallpaper.title" fallback="App wallpaper" />
        </h3>
        <p className="text-xs text-text-secondary">
          <Tx
            k="settings.appearance.wallpaper.description"
            fallback="Customize the background behind Grimoire's interface."
          />
        </p>
      </div>

      <div className="relative h-32 overflow-hidden rounded-sm border border-hl/10 bg-bg-tertiary">
        {wallpaper ? (
          <>
            {isVideo ? (
              <video
                aria-hidden
                className="absolute inset-0 h-full w-full object-cover"
                src={wallpaper}
                muted
                playsInline
                preload="metadata"
                style={previewStyle}
              />
            ) : (
              <img
                aria-hidden
                alt=""
                draggable={false}
                className="absolute inset-0 h-full w-full select-none object-cover"
                src={wallpaper}
                style={previewStyle}
              />
            )}
            <div
              aria-hidden
              className="absolute inset-0 bg-bg-primary"
              style={{ opacity: draft.wallpaperOverlay / 100 }}
            />
          </>
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-text-tertiary">
            <Tx
              k="settings.appearance.wallpaper.hint"
              fallback="Choose an image or video to use as your app wallpaper."
            />
          </div>
        )}
        <div className="absolute inset-0 flex items-end p-3">
          <span className="rounded-sm border border-hl/10 bg-bg-secondary/80 px-2 py-1 text-xs font-medium text-text-primary backdrop-blur-sm">
            Grimoire
          </span>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          icon={ImagePlus}
          onClick={() => void chooseWallpaper()}
          disabled={busy}
        >
          {wallpaper ? t('settings.appearance.wallpaper.change') : t('settings.appearance.wallpaper.choose')}
        </Button>
        {wallpaper && (
          <Button
            size="sm"
            variant="ghost"
            icon={Trash2}
            onClick={() => void clearWallpaper()}
            disabled={busy}
          >
            {t('settings.appearance.wallpaper.remove')}
          </Button>
        )}
      </div>

      {error && (
        <p role="alert" className="text-xs text-state-danger">
          {error}
        </p>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Slider
          value={draft.wallpaperOpacity}
          min={0}
          max={100}
          onChange={(v) => setDraft((d) => ({ ...d, wallpaperOpacity: v }))}
          label={t('settings.appearance.wallpaper.opacity')}
          formatValue={(v) => `${v}%`}
        />
        <Slider
          value={draft.wallpaperBlur}
          min={0}
          max={20}
          onChange={(v) => setDraft((d) => ({ ...d, wallpaperBlur: v }))}
          label={t('settings.appearance.wallpaper.blur')}
          formatValue={(v) => `${v}px`}
        />
        <Slider
          value={draft.wallpaperOverlay}
          min={0}
          max={85}
          onChange={(v) => setDraft((d) => ({ ...d, wallpaperOverlay: v }))}
          label={t('settings.appearance.wallpaper.overlay')}
          formatValue={(v) => `${v}%`}
        />
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" onClick={() => void apply()} disabled={!changed || busy}>
          <Tx k="settings.appearance.wallpaper.apply" fallback="Apply appearance" />
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void reset()} disabled={isDefault || busy}>
          <Tx k="settings.appearance.wallpaper.reset" fallback="Reset adjustments" />
        </Button>
      </div>
    </section>
  );
}
