import { useTranslation } from 'react-i18next';
import type { HudOwnership, ModCompatibilityFinding } from '../../types/complock';
import { Button } from '../common/ui';
import { Disclosure, PerformanceDialog, ValueRow } from './PerformanceUI';
import { modalDescription, modalDisclosures, modalWell, valueTable } from './performanceStyles';

export default function HudOwnershipModal({ findings, onChoose, onClose, busy }: {
  findings: ModCompatibilityFinding[];
  onChoose: (choice: HudOwnership) => void;
  onClose: () => void;
  busy?: boolean;
}) {
  const { t } = useTranslation();
  const conflicts = findings.filter(f => f.kind === 'coupled-hud');
  const locked = conflicts.some(f => f.locker || !f.modId);
  const hud = [...new Set(conflicts.map(f => f.name ?? t('performance.hud.existing')))].join(', ');
  return (
    <PerformanceDialog name="hud" title={t('performance.hud.title')} subtitle={t('performance.hud.conflict')}
      onClose={onClose} busy={busy}
      footer={<>
        <Button disabled={busy} variant="secondary" onClick={() => onChoose('keep-existing')}>
          {t('performance.hud.keep')}
        </Button>
        <Button disabled={busy || locked} onClick={() => onChoose('switch-to-complock')}>
          {t('performance.hud.switch')}
        </Button>
      </>}>
      <div className={modalWell}>
        <dl className={valueTable}>
          <ValueRow label={t('performance.hud.current')}>{hud}</ValueRow>
          <ValueRow label={t('performance.hud.replacement')}>{t('performance.component.hud')}</ValueRow>
        </dl>
        <div className={`${modalDescription} space-y-2 border-t border-border/60 px-4 py-3`}>
          <p>{t('performance.hud.restore')}</p>
          {locked && <p className="text-state-warning">{t('performance.hud.locked')}</p>}
        </div>
      </div>
      {conflicts.some(item => item.paths.length > 0) && <div className={modalDisclosures}>
        <Disclosure title={t('performance.hud.files')}>
          {conflicts.map((item, i) => item.paths.length > 0 && (
            <div key={i}>
              <p className="wrap-anywhere font-medium text-text-primary">{item.name ?? t('performance.hud.existing')}</p>
              <ul className="mt-1 space-y-1 break-all font-mono">
                {item.paths.map(path => <li key={path}>{path}</li>)}
              </ul>
            </div>
          ))}
        </Disclosure>
      </div>}
    </PerformanceDialog>
  );
}
