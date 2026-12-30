import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { CompLockBenchmark, CompLockComponent, CompLockInstalled, CompLockVariant, CompLockVisual } from '../../types/complock';
import { useAppStore } from '../../stores/appStore';
import { Button } from '../common/ui';
import BeforeAfterCompare from './BeforeAfterCompare';
import { Disclosure } from './PerformanceUI';
import { link } from './performanceStyles';

const builders = {
  hpbars: 'https://deadlockconfig.com/docs/hpbars/',
  hitsounds: 'https://deadlockconfig.com/docs/hitsound/',
};

export function BuilderLinks({ component }: { component?: CompLockComponent }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const enabled = useAppStore(state => state.settings?.complockBuilderEnabled);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
      {(['hpbars', 'hitsounds'] as const).map(id => (!component || component.id === id) && (
        <a key={id} className={link} href={component?.builderUrl ?? builders[id]} target="_blank" rel="noreferrer noopener">
          {t(`performance.module.${id}Builder`)}
        </a>
      ))}
      <button type="button" className={link}
        onClick={() => navigate('/settings/preferences', { state: { highlightSettingId: 'settings-preferences-complock-builder-toggle' } })}>
        {t(enabled ? 'performance.module.bridgeOn' : 'performance.module.bridgeOff')}
      </button>
    </div>
  );
}

function Benchmark({ data, title }: { data: CompLockBenchmark; title: string }) {
  const { t } = useTranslation();
  const unknown = t('performance.benchmark.unknown');
  const pct = (value: number | null) => value === null ? t('performance.benchmark.missing') :
    t('performance.benchmark.pct', { value: value > 0 ? '+' + value : String(value) });
  return (
    <Disclosure title={t('performance.benchmark.title', { name: title })}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 tabular-nums">
        {[
          [t('performance.benchmark.average'), pct(data.avgPct)],
          [t('performance.benchmark.low'), pct(data.onePercentLowPct)],
          [t('performance.benchmark.hardware'), data.hardware],
          [t('performance.benchmark.renderer'), data.renderer],
          [t('performance.benchmark.build'), data.gameBuild],
          [t('performance.benchmark.baseline'), data.baseline],
        ].map(([label, value]) => (
          <div key={label} className="contents">
            <dt>{label}</dt><dd className="text-text-primary">{value ?? unknown}</dd>
          </div>
        ))}
      </dl>
      <p>{t('performance.benchmark.context')}</p>
      {data.methodologyUrl && <a className={link} target="_blank" rel="noreferrer noopener"
        href={data.methodologyUrl}>{t('performance.benchmark.method')}</a>}
    </Disclosure>
  );
}

function hasMeasurements(data: CompLockBenchmark) {
  return data.avgPct !== null || data.onePercentLowPct !== null;
}

function visualPair(items: CompLockVisual[]) {
  // The catalog can mark the side in the area field, or use a shared area
  // and label the two views by title. Never mix areas, clips and stills.
  const isClip = (item: CompLockVisual) => !!(item.clip?.mp4 || item.clip?.webm);
  for (const before of items) {
    const marked = before.area?.toLowerCase() === 'before';
    if (!marked && before.title?.trim().toLowerCase() !== 'before') continue;
    const after = items.find(v => isClip(v) === isClip(before) && (marked
      ? v.area?.toLowerCase() === 'after'
      : v.area === before.area && v.title?.trim().toLowerCase() === 'after'));
    if (after) return { before, after };
  }
}

function Visuals({ component, variant }: { component: CompLockComponent; variant: CompLockVariant }) {
  const usable = (v: CompLockVisual) => v.src || v.clip?.mp4 || v.clip?.webm;
  const selected = variant.visuals.filter(usable);
  const common = component.visuals.filter(usable);
  const stills: CompLockVisual[] = [];
  if (component.before) stills.push({ area: 'before', src: component.before, alt: component.alt });
  if (component.after) stills.push({ area: 'after', src: component.after, alt: component.alt });
  const pair = visualPair(selected) ?? visualPair(stills) ?? visualPair(common);
  const rest = [...selected, ...common, ...stills].filter(v => v !== pair?.before && v !== pair?.after);
  const title = (visual: CompLockVisual) => visual.alt ?? visual.title ?? component.title;
  return (
    <>
      {pair && <BeforeAfterCompare key={variant.id} {...pair} alt={pair.before.alt ?? component.alt ?? component.title} />}
      {rest.length > 0 && (
        <div className={rest.length > 1 ? 'grid gap-3 sm:grid-cols-2' : ''}>
          {rest.map((v, i) => (
            <figure key={i} className="space-y-1">
              <div className="always-dark overflow-hidden rounded-sm bg-bg-sunken">
                {v.clip && (v.clip.webm || v.clip.mp4) ? (
                  <video controls muted playsInline preload="none" poster={v.clip.poster ?? v.src}
                    className="max-h-80 w-full" aria-label={title(v)}>
                    {v.clip.webm && <source src={v.clip.webm} type="video/webm" />}
                    {v.clip.mp4 && <source src={v.clip.mp4} type="video/mp4" />}
                  </video>
                ) : <img loading="lazy" className="max-h-80 w-full object-contain" src={v.src} alt={title(v)} />}
              </div>
              {(v.caption || v.title) && <figcaption>{v.caption ?? v.title}</figcaption>}
            </figure>
          ))}
        </div>
      )}
    </>
  );
}

export default function ModuleInspector({ component, variant, installed }: {
  component: CompLockComponent;
  variant: CompLockVariant;
  installed?: CompLockInstalled;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const builder = component.id === 'hpbars' || component.id === 'hitsounds';
  const hasVariants = component.variants.length > 1;
  const showVariant = hasVariants || hasMeasurements(variant.benchmark);
  return (
    <div className="space-y-3 border-t border-border bg-bg-primary/40 p-4 text-xs leading-relaxed text-text-secondary">
      <Visuals component={component} variant={variant} />
      {(component.id === 'gameinfo' || component.patchFragility !== 'fragile') && (
        <p className="flex flex-wrap items-center gap-2">
          {component.id === 'gameinfo' && <code className="rounded-sm bg-hl/5 px-1.5 font-mono text-2xs">
            {t('performance.module.configFile')}
          </code>}
          {component.patchFragility !== 'fragile' && t(`performance.fragility.${component.patchFragility}`)}
        </p>
      )}
      {variant.description && <p className="text-text-primary">{variant.description}</p>}
      {component.details && <p>{component.details}</p>}
      {component.warning && <p className="text-state-warning">{component.warning}</p>}
      {component.points && <ul className="list-disc space-y-1 pl-4">
        {component.points.map((point, i) => <li key={i}>{point}</li>)}
      </ul>}
      {component.updated && <a className={link} href={component.updated.href} target="_blank" rel="noreferrer noopener">
        {t('performance.module.changelog', { date: component.updated.date, text: component.updated.text })}
      </a>}
      {Object.keys(variant.convars).length > 0 && (
        <div className="space-y-1">
          <p className="font-medium text-text-primary">{t('performance.module.paired')}</p>
          {Object.entries(variant.convars).map(([key, value]) => (
            <code key={key} className="block break-all font-mono">{key}={value}</code>
          ))}
        </div>
      )}
      {component.unsupportedWith.length > 0 && <p className="text-state-warning">
        {t('performance.module.unsupported', { names: component.unsupportedWith.join(', ') })}
      </p>}
      {builder && <BuilderLinks component={component} />}
      {installed?.customVariant && <p>{t('performance.module.custom')}</p>}
      {installed?.pausedReason && <p className="text-state-warning">{t(`performance.patch.${installed.pausedReason}`)}</p>}
      {!!installed?.pausedPaths?.length && (
        <Disclosure title={t('performance.hud.files')} meta={installed.pausedPaths.length}>
          <ul className="space-y-1 break-all font-mono">{installed.pausedPaths.map(path => <li key={path}>{path}</li>)}</ul>
        </Disclosure>
      )}
      {installed?.modId && <Button size="sm" variant="ghost" onClick={() => navigate('/overlap')}>
        {t('performance.module.inspectOverlap')}
      </Button>}
      <div className="divide-y divide-border border-t border-border">
        {showVariant && <Benchmark data={variant.benchmark} title={variant.title} />}
        {(!showVariant || (hasVariants && hasMeasurements(component.benchmark))) &&
          <Benchmark data={component.benchmark} title={component.title} />}
      </div>
    </div>
  );
}
