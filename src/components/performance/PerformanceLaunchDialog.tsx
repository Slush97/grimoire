import { useTranslation } from 'react-i18next';
import { usePerformanceDraftStore, type PendingPerformanceDraft } from '../../stores/performanceDraftStore';
import { Button } from '../common/ui';
import { PerformanceDialog } from './PerformanceUI';
import { modalHeading, modalWell } from './performanceStyles';

export default function PerformanceLaunchDialog({ onLaunch }: {
  onLaunch: (apply?: PendingPerformanceDraft['apply']) => void;
}) {
  const { t } = useTranslation();
  const draft = usePerformanceDraftStore(s => s.pending && s.launchRequested ? s : null);
  if (!draft) return null;
  const close = () => usePerformanceDraftStore.setState({ launchRequested: false });
  return (
    <PerformanceDialog name="launch-pending" size="md" title={t('performance.launchPending.title')}
      subtitle={t('performance.launchPending.description')} onClose={close}
      footer={<>
        <Button variant="ghost" data-cancel-launch="" onClick={close}>{t('common.actions.cancel')}</Button>
        <Button variant="secondary" data-launch-without-applying="" onClick={() => { close(); onLaunch(); }}>
          {t('performance.launchPending.skip')}
        </Button>
        <Button data-apply-and-launch="" disabled={!draft.canApply} onClick={() => { close(); onLaunch(draft.apply); }}>
          {t('performance.launchPending.apply')}
        </Button>
      </>}>
      <p className={`${modalWell} ${modalHeading} px-4 py-3 wrap-anywhere`}>{draft.summary}</p>
    </PerformanceDialog>
  );
}
