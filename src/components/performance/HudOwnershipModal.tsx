import { useTranslation } from 'react-i18next';
import type { HudOwnership, ModCompatibilityFinding } from '../../types/complock';
import { Button } from '../common/ui';
import { Disclosure, PerformanceDialog } from './PerformanceUI';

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
    <PerformanceDialog name="hud" title={t('performance.hud.title')} onClose={onClose} busy={busy}
      footer={<>
        <Button disabled={busy} variant="secondary" onClick={() => onChoose('keep-existing')}>
          {t('performance.hud.keep')}
        </Button>
        <Button disabled={busy || locked} onClick={() => onChoose('switch-to-complock')}>
          {t('performance.hud.switch')}
        </Button>
      </>}>
      <p className="text-text-primary">{t('performance.hud.conflict', { hud })}</p>
      <p>{t('performance.hud.restore')}</p>
      {locked && <p className="text-state-warning">{t('performance.hud.locked')}</p>}
      <Disclosure title={t('performance.hud.files')}>
        {conflicts.map((item, i) => (
          <div key={i}>
            <p className="font-medium text-text-primary">{item.name}</p>
            <ul className="mt-1 space-y-1 break-all font-mono">
              {item.paths.map(path => <li key={path}>{path}</li>)}
            </ul>
          </div>
        ))}
      </Disclosure>
    </PerformanceDialog>
  );
}
