import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { componentUpdate, useComplockStore } from '../../stores/complockStore';
import { useAppStore } from '../../stores/appStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useConflictsStore } from '../../stores/conflictsStore';
import type { CompLockInstalled } from '../../types/complock';
import { Button, Card, Toggle } from '../common/ui';
import { Notice } from './PerformanceUI';
import { link, quietFocus, tuningSwitch } from './performanceStyles';
import { BuilderLinks } from './ModuleInspector';
import ComplockModuleRow from './ComplockModuleRow';
import PatchGuardActions, { PatchGuardMessage } from './PatchGuardActions';
import { componentName } from './complockMessages';
import type { useComplockReview } from './useComplockReview';

const featured = ['soundcap', 'particles', 'ragdolls', 'hud'];

interface Props {
  review: ReturnType<typeof useComplockReview>;
  vram?: number | null;
  focused?: string;
  scrollToSection: boolean;
  showCatalog: boolean;
  onFixCloth?: () => void;
}

function canManage(item: CompLockInstalled) {
  return !item.customVariant && !item.locallyModified && item.detected !== 'embedded' &&
    (item.detected === 'published' || item.detected === 'external' || !!item.externallyManaged);
}

export default function ComplockCard({ review, vram, focused, scrollToSection, showCatalog, onFixCloth }: Props) {
  const { t, i18n } = useTranslation();
  const { setup, catalog, updates, loading, error, checking, loadCatalog, refreshSetup, setupFailed } = useComplockStore();
  const section = useRef<HTMLDivElement>(null);
  const [list, setList] = useState({ showCatalog, all: showCatalog || !!focused && !featured.includes(focused) });
  const [expanded, setExpanded] = useState<string | undefined>(focused);
  const [showUpdates, setShowUpdates] = useState(false);
  const [builders, setBuilders] = useState(false);
  const guard = useGameinfoStore(s => s.gameinfo?.patchGuard);
  const mods = useAppStore(state => state.mods);
  const ignored = useAppStore(state => state.settings?.ignoreConflictsByDefault);
  const busy = review.busy || checking;
  const managed = setup?.installed ?? [];
  const { recovery } = review;
  const external = managed.filter(canManage);
  const groupAdopt = !recovery && setup?.externallyManaged && external.length !== 1;
  const authors = [...new Set(['HoppCX', 'jcStani', 'BreadRollius', ...catalog?.credits ?? []])];
  const components = catalog?.components ?? [];
  const ready = !!catalog || error;
  const showAll = list.showCatalog === showCatalog ? list.all : showCatalog;
  const visible = [
    ...featured.flatMap(id => components.filter(item => item.id === id)),
    ...components.filter(item => !featured.includes(item.id) &&
      (showAll || item.id === focused || managed.some(m => m.componentId === item.id) ||
        review.pending.some(job => job.componentId === item.id))),
  ];
  const unavailable = managed.filter(m => !components.some(item => item.id === m.componentId));
  const available = managed.flatMap(item => {
    const update = componentUpdate(item, updates);
    return update?.state === 'available' && !item.detected && !item.locallyModified && item.pauseState !== 'paused-patch'
      ? [update] : [];
  });
  const paused = setup ? managed.filter(m => m.pauseState === 'paused-patch').map(m => m.componentId)
    : guard?.findings.filter(item => item.paused).map(item => item.componentId) ?? [];
  const activeModules = managed.filter(m => m.enabled && !m.externallyManaged && !m.detected && m.pauseState === 'active').length;

  useEffect(() => { void loadCatalog(); }, [loadCatalog]);
  useEffect(() => {
    if (mods.length) void useConflictsStore.getState().ensureForMods(mods, { ignoreByDefault: ignored });
  }, [mods, ignored]);
  useEffect(() => {
    if (!ready || !section.current || !(focused || scrollToSection)) return;
    const row = focused && Array.from(section.current.querySelectorAll<HTMLElement>('[data-complock-module]'))
      .find(item => item.dataset.complockModule === focused);
    const target = row || section.current;
    if (row) row.querySelector('button')?.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: 'start' });
  }, [focused, scrollToSection, ready]);

  return (
    <Card title={t('performance.hub.complock')} accentEdge="none" contentClassName="p-0!"
      description={t('performance.catalog.credits', { names: new Intl.ListFormat(i18n.resolvedLanguage === 'en' ? 'en-GB' : i18n.resolvedLanguage, { style: 'long' }).format(authors) })}
      action={<a href="https://deadlockconfig.com/" target="_blank" rel="noreferrer noopener" className={`${link} text-xs`}>
        {t('performance.catalog.site')}
      </a>}>
      <div ref={section} id="settings-performance-complock" tabIndex={-1} className="scroll-mt-24">
        {paused.length > 0 && <Notice warning name="patch" actions={<PatchGuardActions ids={paused} review={review} />}>
          <PatchGuardMessage ids={paused} activeModules={activeModules} />
        </Notice>}
        {setup?.canRestoreHud && <Notice name="hud" actions={
          <Button variant="secondary" size="sm" data-complock-switch-back="" disabled={busy} onClick={() => void review.switchBack()}>
            {t('performance.hud.switchBack')}
          </Button>
        }>{t('performance.hud.saved')}</Notice>}
        {available.length > 0 && <div data-attention="updates" className="space-y-2 border-b border-hl/5 px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-text-primary">
            {t('performance.install.available', { count: available.length })}
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" data-complock-updates="" aria-expanded={showUpdates}
                onClick={() => setShowUpdates(!showUpdates)}>
                {t('performance.install.review')}<ChevronDown aria-hidden className={`size-3.5 ${showUpdates ? 'rotate-180' : ''}`} />
              </Button>
              <Button variant="update" size="sm" disabled={busy || !!setup?.externallyManaged}
                onClick={() => void review.updates(available.map(m => m.componentId), false, true)}>
                {t('performance.update')}
              </Button>
            </div>
          </div>
          {showUpdates && <ul className="space-y-1 text-xs text-text-secondary">
            {available.map(item => <li key={item.componentId} className="flex flex-wrap gap-x-3">
              <span className="text-text-primary">{componentName(t, item.componentId, catalog, setup)}</span>
              <span>{t('performance.collection.newRevision', { value: item.revision })}</span>
              <span>{t(item.artifactChanged && item.configChanged ? 'performance.collection.both'
                : item.artifactChanged ? 'performance.collection.file' : 'performance.collection.config')}</span>
            </li>)}
          </ul>}
        </div>}
        {recovery ? <Notice name="ledger" actions={<>
          {recovery.state === 'changed' && <Button variant="ghost" size="sm" disabled={busy}
            onClick={() => void review.adopt(recovery.token)}>{t('performance.catalog.reviewReplacement')}</Button>}
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void review.archiveLedger(recovery.token)}>
            {t('performance.catalog.reset')}
          </Button>
        </>}>
          <p className="font-medium">{t('performance.catalog.changed')}</p>
          <p className="mt-1 text-xs leading-relaxed text-text-secondary">{t('performance.catalog.archiveHint')}</p>
        </Notice> : groupAdopt && <Notice name="adopt" actions={
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void review.adopt()}>
            {t('performance.catalog.adopt')}
          </Button>
        }>{t('performance.catalog.files')}</Notice>}
        {onFixCloth && <Notice warning name="cloth" actions={
          <Button variant="secondary" size="sm" onClick={onFixCloth}>{t('performance.check.reviewSettings')}</Button>
        }>{t('performance.issue.cloth')}</Notice>}
        {(error || setupFailed) && <Notice warning actions={
          <Button variant="secondary" size="sm" disabled={loading} onClick={() => void (setupFailed ? refreshSetup() : loadCatalog(true))}>
            {t('common.actions.retry')}
          </Button>
        }>{t(setupFailed ? 'performance.catalog.setupFailed' : 'performance.catalog.failed')}</Notice>}
        {loading && !catalog && <p role="status" className="px-5 py-3 text-xs text-text-secondary">{t('performance.catalog.loading')}</p>}
        {catalog && (catalog.offline || showAll) && <p className="border-b border-hl/5 px-5 py-2 text-xs text-text-secondary tabular-nums"
          title={t('performance.collection.revision', { value: catalog.revision })}>
          {t(catalog.offline ? 'performance.catalog.offline' : 'performance.catalog.checked', {
            date: new Date(catalog.checkedAt).toLocaleString(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' }),
          })}
        </p>}
        <ul id="performance-modules" aria-label={t('performance.catalog.modules')} className="divide-y divide-hl/5">
          {visible.map(item => {
            const installed = managed.find(m => m.componentId === item.id && !m.customVariant) ??
              managed.find(m => m.componentId === item.id);
            const canAdopt = !recovery && !groupAdopt && installed && canManage(installed);
            const pending = review.pending.filter(job => job.componentId === item.id).at(-1);
            return <ComplockModuleRow key={item.id} item={item} installed={installed}
              pending={pending?.selection} loading={!!pending || !!review.updating?.includes(item.id)} vram={vram}
              disabled={!setup || setupFailed || (!!review.updating && !review.pending.length) || (!!setup.externallyManaged && !canAdopt) || (!!canAdopt && busy)}
              onAdopt={canAdopt ? () => void review.adopt() : undefined}
              expanded={expanded === item.id} onExpand={() => setExpanded(expanded === item.id ? undefined : item.id)}
              onChange={(value, variant) => void review.change(item.id, value, variant)} />;
          })}
          {unavailable.map(item => (
            <li key={`${item.componentId}:${item.modId}`} data-complock-module={item.componentId}
              className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <span className="font-mod-title text-sm text-text-primary">{item.name}</span>
              {canManage(item) && !groupAdopt && !recovery ?
                <Button variant="secondary" size="sm" disabled={busy} data-complock-manage={item.componentId}
                  onClick={() => void review.adopt()}>{t('performance.module.manage')}</Button> :
                <Toggle checked={item.wantedEnabled} aria-label={t('performance.module.select', { name: item.name })}
                  className={tuningSwitch} disabled={busy || !!setup?.externallyManaged || !!item.customVariant ||
                    !!item.locallyModified || !!item.detected || !!item.externallyManaged}
                  onChange={on => void review.change(item.componentId, on ? { componentId: item.componentId } : null)} />}
            </li>
          ))}
        </ul>
        <div className="border-t border-hl/5">
          <button type="button" data-complock-show-all="" aria-expanded={showAll} aria-controls="performance-modules complock-tools"
            className={`${quietFocus} flex w-full cursor-pointer items-center gap-2 px-5 py-3 text-left text-sm text-text-secondary hover:bg-hl/5 hover:text-text-primary focus-visible:ring-inset`}
            onClick={() => setList({ showCatalog, all: !showAll })}>
            <ChevronRight aria-hidden className={`size-4 ${showAll ? 'rotate-90' : ''}`} />
            {t(showAll ? 'performance.catalog.less' : catalog ? 'performance.catalog.all' : 'performance.catalog.more', { count: components.length })}
          </button>
          <div id="complock-tools" hidden={!showAll}>
            {showAll && <div className="space-y-3 px-5 pb-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="ghost" size="sm" data-complock-refresh="" icon={RefreshCw} disabled={busy || loading}
                  isLoading={loading} onClick={() => void loadCatalog(true)}>{t('performance.catalog.refresh')}</Button>
                <Button data-complock-import="" id="settings-performance-import" variant="secondary" size="sm"
                  title={t('performance.catalog.formats')} disabled={busy || !!setup?.externallyManaged}
                  onClick={() => void review.importPack()}>{t('performance.catalog.import')}</Button>
                <Button variant="ghost" size="sm" aria-expanded={builders} onClick={() => setBuilders(!builders)}>
                  {t('performance.module.builders')}<ChevronDown aria-hidden className={`size-3.5 ${builders ? 'rotate-180' : ''}`} />
                </Button>
                {setup?.builderLink && <a href={setup.builderLink} className={`${link} text-xs`} target="_blank" rel="noreferrer noopener">
                  {t('performance.catalog.builder')}
                </a>}
              </div>
              {builders && <div className="space-y-2 text-xs text-text-secondary">
                <p>{t('performance.module.custom')}</p>
                <BuilderLinks />
                {managed.filter(m => m.customVariant).map(m =>
                  <p key={m.modId ?? m.componentId}>{t('performance.module.customStatus', { name: m.name,
                    status: t(m.enabled ? 'performance.module.active' : 'performance.module.disabled') })}</p>)}
              </div>}
              {setup?.externalLedger?.state === 'empty' && <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
                <p>{t('performance.catalog.emptyHint')}</p>
                <Button size="sm" variant="ghost" disabled={busy}
                  onClick={() => void review.archiveLedger(setup.externalLedger!.token)}>{t('performance.catalog.archive')}</Button>
              </div>}
            </div>}
          </div>
        </div>
      </div>
    </Card>
  );
}
