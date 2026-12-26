import { useMemo, useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../../stores/appStore';
import { readImageDataUrl, showOpenDialog } from '../../lib/api';
import { Button, Slider } from '../common/ui';
import Tx from '../translation/Tx';

const DEFAULTS = { wallpaperOpacity: 34, wallpaperBlur: 0, wallpaperOverlay: 48 };

export default function WallpaperSection() {
  const { t } = useTranslation();
  const settings = useAppStore((s) => s.settings);
  const wallpaper = useAppStore((s) => s.appearanceImages.wallpaper);
  const setAppearanceImage = useAppStore((s) => s.setAppearanceImage);
  const removeAppearanceImage = useAppStore((s) => s.removeAppearanceImage);
  const saveSettings = useAppStore((s) => s.saveSettings);
  const saved = useMemo(() => ({
    wallpaperOpacity: settings?.wallpaperOpacity ?? DEFAULTS.wallpaperOpacity,
    wallpaperBlur: settings?.wallpaperBlur ?? DEFAULTS.wallpaperBlur,
    wallpaperOverlay: settings?.wallpaperOverlay ?? DEFAULTS.wallpaperOverlay,
  }), [settings]);
const [draft, setDraft] = useState(saved);
const [previousSaved, setPreviousSaved] = useState(saved);
const [busy, setBusy] = useState(false);
const [error, setError] = useState<string | null>(null);

if (saved !== previousSaved) {
  setPreviousSaved(saved);
  setDraft(saved);
}

  const chooseWallpaper = async () => {
    if (busy) return;
    const path = await showOpenDialog({
      title: t('settings.appearance.wallpaper.choose'),
      filters: [{ name: 'Images and videos', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'webm'] }],
    });
    if (!path) return;
    setBusy(true);
    setError(null);
    try {
      const dataUrl = await readImageDataUrl(path);
      const isVideo = dataUrl.startsWith('data:video/');
      if (dataUrl.length > (isVideo ? 42 : 28) * 1024 * 1024) {
        throw new Error(isVideo ? 'Please choose a video smaller than 30 MB.' : 'Please choose an image smaller than 20 MB.');
      }
      await setAppearanceImage('wallpaper', dataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.appearance.art.applyError'));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!settings) return;
    await saveSettings({ ...settings, ...draft });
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

  const reset = () => setDraft(DEFAULTS);
  const changed = draft.wallpaperOpacity !== saved.wallpaperOpacity ||
    draft.wallpaperBlur !== saved.wallpaperBlur || draft.wallpaperOverlay !== saved.wallpaperOverlay;

  return (
    <section className="space-y-3" aria-label={t('settings.appearance.wallpaper.title')}>
      <div>
        <h3 className="text-sm font-semibold text-text-primary">
          <Tx k="settings.appearance.wallpaper.title" fallback="App wallpaper" />
        </h3>
        <p className="text-xs text-text-secondary">
          <Tx k="settings.appearance.wallpaper.description" fallback="Use your own image behind Grimoire's interface." />
        </p>
      </div>

      <div className="relative h-32 overflow-hidden rounded-md border border-hl/10 bg-bg-tertiary">
        {wallpaper ? (
          <>
            {wallpaper.startsWith('data:video/') ? (
              <video className="absolute inset-0 h-full w-full object-cover" src={wallpaper} autoPlay muted loop playsInline style={{ opacity: draft.wallpaperOpacity / 100, filter: `blur(${draft.wallpaperBlur}px)`, transform: 'scale(1.04)' }} />
            ) : (
              <div className="absolute inset-0" style={{ backgroundImage: `url("${wallpaper}")`, backgroundPosition: 'center', backgroundSize: 'cover', opacity: draft.wallpaperOpacity / 100, filter: `blur(${draft.wallpaperBlur}px)`, transform: 'scale(1.04)' }} />
            )}
            <div className="absolute inset-0 bg-black" style={{ opacity: draft.wallpaperOverlay / 100 }} />
          </>
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-text-tertiary">
            <Tx k="settings.appearance.wallpaper.hint" fallback="Choose an image to use as your app wallpaper." />
          </div>
        )}
        <div className="absolute inset-0 flex items-end p-3">
          <span className="rounded bg-black/55 px-2 py-1 text-xs font-medium text-white backdrop-blur-sm">Grimoire</span>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => void chooseWallpaper()} disabled={busy}>
          <ImagePlus className="mr-1.5 h-4 w-4" />
          {wallpaper ? t('settings.appearance.wallpaper.change') : t('settings.appearance.wallpaper.choose')}
        </Button>
        {wallpaper && (
          <Button size="sm" variant="ghost" onClick={() => void clearWallpaper()} disabled={busy}>
            <Trash2 className="mr-1.5 h-4 w-4" />
            {t('settings.appearance.wallpaper.remove')}
          </Button>
        )}
      </div>

      {error && <p role="alert" className="text-xs text-state-danger">{error}</p>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Slider value={draft.wallpaperOpacity} min={0} max={100} onChange={(v) => setDraft((d) => ({ ...d, wallpaperOpacity: v }))} label={t('settings.appearance.wallpaper.opacity')} formatValue={(v) => `${v}%`} />
        <Slider value={draft.wallpaperBlur} min={0} max={20} onChange={(v) => setDraft((d) => ({ ...d, wallpaperBlur: v }))} label={t('settings.appearance.wallpaper.blur')} formatValue={(v) => `${v}px`} />
        <Slider value={draft.wallpaperOverlay} min={0} max={85} onChange={(v) => setDraft((d) => ({ ...d, wallpaperOverlay: v }))} label={t('settings.appearance.wallpaper.overlay')} formatValue={(v) => `${v}%`} />
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" onClick={() => void apply()} disabled={!changed}>
          <Tx k="settings.appearance.wallpaper.apply" fallback="Apply appearance" />
        </Button>
        <Button size="sm" variant="ghost" onClick={reset} disabled={!changed}>
          <Tx k="settings.appearance.wallpaper.reset" fallback="Reset adjustments" />
        </Button>
      </div>
    </section>
  );
}
