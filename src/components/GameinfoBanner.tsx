import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { AlertTriangle, X } from 'lucide-react';
import { Button, IconButton } from './common/ui';
import PatchGuardActions from './performance/PatchGuardActions';
import { useComplockReview } from './performance/useComplockReview';
import { useAppStore } from '../stores/appStore';
import { showToast } from '../stores/toastStore';
import { useGameinfoStore } from '../stores/gameinfoStore';

// App-wide warning when gameinfo.gi no longer loads mods, mentioning the
// performance config when the same reset removed it. Worded for players: the
// technical detail from the main process is kept as a tooltip for bug reports.
export default function GameinfoBanner() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { gameinfo, perfWiped, fixing, recheck, fix } = useGameinfoStore();
  // Keyed on the text so a different problem still surfaces after hiding one.
  const [dismissed, setDismissed] = useState<string | null>(null);

  // A game update can land while Grimoire is open; the file check is cheap.
  useEffect(() => {
    const onFocus = () => void recheck();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [recheck]);

  const reason = gameinfo && !gameinfo.configured ? gameinfo.reason : null;
  const text =
    reason === 'mods-not-loaded'
      ? t(perfWiped ? 'layout.gameinfo.modsAndPerfOff' : 'layout.gameinfo.modsOff')
      : reason === 'boot-paths-missing'
        ? t('layout.gameinfo.bootPathsOff')
        : reason === 'language-paths-missing'
        ? t('layout.gameinfo.languageOff')
        : reason === 'not-found'
          ? t('layout.gameinfo.notFound')
          : reason === 'unrepairable'
            ? t('layout.gameinfo.unrepairable')
            : reason === 'error'
              ? t('layout.gameinfo.error')
              : null;
  const { pathname } = useLocation();
  const review = useComplockReview();
  const mods = useAppStore(state => state.mods);
  const canFix = !!reason && reason !== 'not-found' && reason !== 'error';
  const paused = gameinfo?.patchGuard?.findings.filter(item => item.paused).map(item => item.componentId) ?? [];
  const key = JSON.stringify([text, paused, gameinfo?.patchGuard?.build.buildId]);
  const showPatch = paused.length > 0 && pathname !== '/settings/performance';
  const active = mods.filter(m => m.enabled && !(m.complock && paused.includes(m.complock.componentId))).length;

  if ((!text && !showPatch) || key === dismissed) return null;

  const onFix = async () => {
    const { perfRestored, perfError } = await fix();
    if (perfRestored) showToast(t('layout.perfRestored'), { tone: 'success' });
    if (perfError) showToast(perfError, { tone: 'error' });
    if (paused.length) await recheck();
  };

  return (
    <div data-post-patch="" className="sticky top-0 z-40 shrink-0 border-b border-state-warning/30 bg-bg-secondary">
      <div className="bg-state-warning/5">
        <div className="mx-auto flex min-h-11 w-full max-w-6xl flex-wrap items-center gap-3 px-4 py-2">
          <AlertTriangle className="size-5 shrink-0 text-state-warning" aria-hidden />
          <p className="min-w-0 flex-1 basis-64 text-sm text-text-primary tabular-nums"
            title={gameinfo?.configured ? undefined : gameinfo?.message}>
            {text}
            {showPatch && <span className="block">
              {t(gameinfo?.configured && mods.length ? 'performance.patch.banner' : 'performance.patch.bannerPaused',
                { count: paused.length, active })}
            </span>}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {canFix && (
              <Button variant="warning" size="sm" onClick={() => void onFix()} isLoading={fixing}>
                {t('layout.fixNow')}
              </Button>
            )}
            {showPatch ? <PatchGuardActions banner ids={paused} review={review} disabled={fixing}
              onReview={() => navigate('/settings/performance?tab=complock')} /> : (
              <Button variant="secondary" size="sm" onClick={() => navigate('/settings')}>
                {t('layout.openSettings')}
              </Button>
            )}
            <IconButton icon={X} size="sm" tone="ghost" onClick={() => setDismissed(key)}
              label={t('layout.hideGameinfoBanner')} title={t('layout.hideGameinfoBannerShort')} />
          </div>
        </div>
      </div>
      {review.dialog}
    </div>
  );
}
