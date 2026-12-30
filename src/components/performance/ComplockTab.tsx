import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { adoptComplockInstall, resolveHudOwnership } from '../../lib/api';
import { componentUpdate, useComplockStore } from '../../stores/complockStore';
import { useAppStore } from '../../stores/appStore';
import { useConflictsStore } from '../../stores/conflictsStore';
import type { CompLockInstalled } from '../../types/complock';
import { Button, IconButton } from '../common/ui';
import { Attention } from './PerformanceUI';
import { link, panel } from './performanceStyles';
import { BuilderLinks } from './ModuleInspector';
import ComplockModuleRow from './ComplockModuleRow';
import { complockIssue } from './complockMessages';
import { editModule, type ModuleEdits } from './performanceDraft';
import { refreshAfterComplock, type useComplockReview } from './useComplockReview';
import { usePerformanceToast } from './usePerformanceToast';

const featured = ['soundcap', 'particles', 'ragdolls', 'hud'];

interface Props {
  review: ReturnType<typeof useComplockReview>;
  edits: ModuleEdits;
  setEdits: (edits: ModuleEdits) => void;
  disabled: boolean;
  vram?: number | null;
  focused?: string;
  scrollToSection: boolean;
  onChanged: () => void;
}

function canManage(item: CompLockInstalled) {
  return !item.customVariant && !item.locallyModified && item.detected !== 'embedded' &&
    (item.detected === 'published' || item.detected === 'external' || !!item.externallyManaged);
}

export default function ComplockTab({ review, edits, setEdits, disabled, vram, focused, scrollToSection, onChanged }: Props) {
  const { t, i18n } = useTranslation();
  const { show: showToast } = usePerformanceToast();
  const { setup, catalog, updates, loading, error, checking, loadCatalog, setupFailed } = useComplockStore();
  const section = useRef<HTMLElement>(null);
  const [all, setAll] = useState(!!focused && !featured.includes(focused));
  const [expanded, setExpanded] = useState<string | undefined>(focused);
  const [restoring, setRestoring] = useState(false);
  const mods = useAppStore(state => state.mods);
  const ignored = useAppStore(state => state.settings?.ignoreConflictsByDefault);
  const busy = disabled || review.busy || restoring || checking;
  const managed = setup?.installed ?? [];
  const { recovery } = review;
  const canAdopt = setup?.externallyManaged || managed.some(canManage);
  const adopt = () => void review.prepare({ load: adoptComplockInstall });
  const authors = [...new Set(['HoppCX', 'jcStani', 'BreadRollius', ...catalog?.credits ?? []])];
  const components = catalog?.components ?? [];
  const ready = !!catalog || error;
  const visible = [
    ...featured.flatMap(id => components.filter(item => item.id === id)),
    ...components.filter(item => !featured.includes(item.id) &&
      (all || item.id === focused || item.id in edits || managed.some(m => m.componentId === item.id))),
  ];
  const unavailable = managed.filter(m => !components.some(item => item.id === m.componentId));
  const unknown = managed.some(m => m.detected === 'embedded' || m.locallyModified);
  const available = managed.filter(m => m.pauseState !== 'paused-patch' && !m.detected && !m.locallyModified &&
    componentUpdate(m, updates)?.state === 'available');

  useEffect(() => { void loadCatalog(); }, [loadCatalog]);
  useEffect(() => {
    if (mods.length) void useConflictsStore.getState().ensureForMods(mods, { ignoreByDefault: ignored });
  }, [mods, ignored]);
  useEffect(() => {
    // Wait for the rows to give the page its full height before following a deep link.
    if (!ready || !section.current) return;
    const row = focused && Array.from(section.current.querySelectorAll<HTMLElement>('[data-complock-module]'))
      .find(item => item.dataset.complockModule === focused);
    if (row) row.querySelector('button')?.focus({ preventScroll: true });
    else if (scrollToSection) section.current.scrollIntoView?.({ block: 'start' });
  }, [focused, scrollToSection, ready]);

  const switchBack = async () => {
    setRestoring(true);
    try {
      await refreshAfterComplock(await resolveHudOwnership('keep-existing'));
      onChanged();
    } catch (e) { showToast(t(complockIssue(e)), { tone: 'error' }); }
    finally { setRestoring(false); }
  };

  return (
    <section ref={section} id="settings-performance-complock" tabIndex={-1} aria-labelledby="performance-complock-title"
      className="scroll-mt-4 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 id="performance-complock-title" className="text-base font-medium text-text-primary">{t('performance.hub.complock')}</h3>
          {available.length > 0 && (
            <Button variant="ghost" size="sm" data-complock-updates="" disabled={busy}
              title={t('performance.install.review')} aria-label={t('performance.install.available', { count: available.length })}
              className="text-state-update! tabular-nums"
              onClick={() => void review.updates(available.map(m => m.componentId))}>
              {t('performance.collection.available', { count: available.length })}
            </Button>
          )}
          <p className="text-xs text-text-secondary">
            <span>{t('performance.catalog.credits', { names: new Intl.ListFormat(i18n.resolvedLanguage).format(authors) })}</span>
            {t('performance.hub.separator')}
            <a href="https://deadlockconfig.com/" target="_blank" rel="noreferrer noopener" className={link}>
              {t('performance.catalog.site')}
            </a>
          </p>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Button data-complock-show-all="" variant="ghost" size="sm" aria-expanded={all} aria-controls="performance-modules"
            onClick={() => setAll(!all)}>
            {t(all ? 'performance.catalog.less' : catalog ? 'performance.catalog.all' : 'performance.catalog.more', { count: components.length })}
            <ChevronDown aria-hidden className={`size-4 ${all ? 'rotate-180' : ''}`} />
          </Button>
          <IconButton data-complock-refresh="" icon={RefreshCw} label={t('performance.catalog.refresh')} size="sm" tone="ghost"
            className={loading ? 'motion-safe:[&_svg]:animate-spin' : undefined} disabled={busy || loading}
            onClick={() => void loadCatalog(true)} />
        </div>
      </div>
      {catalog && (catalog.offline || all) && <p className="text-xs text-text-secondary tabular-nums"
        title={t('performance.collection.revision', { value: catalog.revision })}>
        {t(catalog.offline ? 'performance.catalog.offline' : 'performance.catalog.checked', {
          date: new Date(catalog.checkedAt).toLocaleString(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' }),
        })}
      </p>}
      {recovery ? <Attention name="ledger" className="light:border-hl/20 light:bg-bg-tertiary" actions={<>
        {recovery.state === 'changed' && <Button variant="ghost" size="sm" disabled={busy}
          onClick={() => void review.prepare({ load: () => adoptComplockInstall(undefined, recovery.token) })}>
          {t('performance.catalog.reviewReplacement')}
        </Button>}
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void review.archiveLedger(recovery.token)}>
          {t(recovery.state === 'empty' ? 'performance.catalog.archive' : 'performance.catalog.reset')}
        </Button>
      </>}>
        <p className="font-medium">{t(recovery.state === 'empty' ? 'performance.catalog.empty' : 'performance.catalog.changed')}</p>
        <p className="mt-1 text-xs leading-relaxed text-text-secondary">
          {t(recovery.state === 'empty' ? 'performance.catalog.emptyHint' : 'performance.catalog.archiveHint')}
        </p>
      </Attention> : canAdopt && <Attention name="adopt" className="light:border-hl/20 light:bg-bg-tertiary" actions={
        <Button variant="secondary" size="sm" disabled={busy} onClick={adopt}>{t('performance.catalog.adopt')}</Button>
      }>{t('performance.catalog.files')}</Attention>}
      {unknown && !recovery && <Attention name="modified" warning>{t('performance.catalog.modified')}</Attention>}
      {setup?.canRestoreHud && <Attention name="hud-backup" actions={
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void switchBack()}>{t('performance.hud.switchBack')}</Button>
      }>{t('performance.hud.saved')}</Attention>}
      {(error || setupFailed) && <p role="alert" className="text-sm text-state-warning">
        {t(setupFailed ? 'performance.catalog.setupFailed' : 'performance.catalog.failed')}
      </p>}
      {loading && !catalog && <p role="status" className="text-sm text-text-secondary">{t('performance.catalog.loading')}</p>}
      <div id="performance-modules" className="space-y-3">
        <ul aria-label={t('performance.catalog.modules')} className="@container space-y-2">
          {visible.map(item => {
            const installed = managed.find(m => m.componentId === item.id && !m.customVariant) ??
              managed.find(m => m.componentId === item.id);
            const onAdopt = !recovery && installed && canManage(installed) ? adopt : undefined;
            return <ComplockModuleRow key={item.id} item={item} installed={installed}
              edit={edits[item.id]} update={componentUpdate(installed, updates)}
              vram={vram} busy={busy || setupFailed || (!!setup?.externallyManaged && !onAdopt)} onAdopt={onAdopt}
              expanded={expanded === item.id} onExpand={() => setExpanded(expanded === item.id ? undefined : item.id)}
              onEdit={value => setEdits(editModule(edits, item.id, value, installed))}
              onUpdate={restore => void review.updates([item.id], restore)} />;
          })}
          {unavailable.map(item => (
            <li key={`${item.componentId}:${item.modId}`} data-complock-module={item.componentId}
              className={`${panel} flex flex-wrap items-center justify-between gap-2 px-4 py-3`}>
              <span className="font-mod-title text-base">{item.name}</span>
              <span className="text-xs text-text-secondary">{t(item.pauseState === 'paused-patch' ? 'performance.module.paused'
                : item.enabled ? 'performance.module.active' : 'performance.module.disabled')}</span>
            </li>
          ))}
        </ul>
        {all && <>
          <div className="flex flex-wrap items-center gap-3">
            <Button data-complock-import="" variant="secondary" size="sm" title={t('performance.catalog.formats')}
              disabled={busy || !!setup?.externallyManaged} onClick={() => void review.importPack()}>
              {t('performance.catalog.import')}
            </Button>
            {setup?.builderLink && <a href={setup.builderLink} className={`${link} text-xs`} target="_blank" rel="noreferrer noopener">
              {t('performance.catalog.builder')}
            </a>}
          </div>
          <div className={`${panel} space-y-2 p-4`}>
            <h4 className="text-sm font-medium text-text-primary">{t('performance.module.builders')}</h4>
            <p className="text-xs text-text-secondary">{t('performance.module.custom')}</p>
            <BuilderLinks />
            {managed.filter(m => m.customVariant).map(m =>
              <p key={m.modId ?? m.componentId} className="text-xs text-text-secondary">
                {t('performance.module.customStatus', { name: m.name,
                  status: t(m.enabled ? 'performance.module.active' : 'performance.module.disabled') })}
              </p>)}
          </div>
        </>}
      </div>
    </section>
  );
}
