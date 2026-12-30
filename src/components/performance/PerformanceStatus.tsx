import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { reapplyWipedPerformanceConfig, removePerformanceConfig, restorePerformanceConfigBackup } from '../../lib/api';
import type { PerformanceConfigStatus, PerformanceHardwareProfile, PerformanceHistoryEntry } from '../../types/electron';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { Button } from '../common/ui';
import { Notice } from './PerformanceUI';

function formatHardwareSummary(hardware: PerformanceHardwareProfile, t: TFunction) {
  const model = (name: string | null) => name?.replace(/\((?:R|TM)\)|[®™]/gi, '').replace(/\s+/g, ' ').trim();
  const cpu = model(hardware.cpu.model)?.replace(/^AMD (?=Ryzen )/i, '').replace(/\bIntel Core /i, 'Core ')
    .replace(/\s+\d+-Core Processor\b/i, '').replace(/\s+CPU\s*@.*$/i, '').trim();
  const gpu = model(hardware.gpu.model)?.replace(/^AMD Radeon (?=RX )|^NVIDIA GeForce (?=(?:RTX|GTX) )/i, '');
  const details = [
    hardware.gpu.vramMB && t('performance.hub.vram', { value: Math.round(hardware.gpu.vramMB / 1024) }),
    hardware.display?.refreshHz && t('performance.hub.refresh', { value: Math.round(hardware.display.refreshHz) }),
    hardware.renderer !== 'unknown' && t(`performance.hub.${hardware.renderer}`),
  ];
  const summary = (processor?: string | null, graphics?: string | null) =>
    [processor, graphics, ...details].filter(Boolean).join(t('performance.hub.separator'));
  return { text: summary(cpu, gpu), title: summary(hardware.cpu.model, hardware.gpu.model) };
}

export function Hardware({ hardware }: { hardware: PerformanceHardwareProfile | null }) {
  const { t } = useTranslation();
  const info = hardware && formatHardwareSummary(hardware, t);
  return <p data-performance-hardware="" title={info?.title} className="text-xs break-words text-text-secondary tabular-nums">
    {info?.text || t('performance.hub.unknown')}
  </p>;
}

export function ConfigNotices({ status, disabled, onRun, onRetry }: {
  status: PerformanceConfigStatus;
  disabled: boolean;
  onRun: (action: () => Promise<PerformanceConfigStatus>) => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const gameinfo = useGameinfoStore(s => s.gameinfo);
  const loadsMods = gameinfo?.configured || gameinfo?.reason === 'language-paths-missing' || gameinfo?.reason === 'boot-paths-missing';
  if (status.canRestoreBackup) return <Notice warning name="damaged" actions={
    <Button variant="secondary" size="sm" disabled={disabled} onClick={() => onRun(restorePerformanceConfigBackup)}>
      {t('performance.restoreBackup')}
    </Button>
  }>{t('performance.notice.damaged')}</Notice>;
  if (status.state === 'error') return <Notice warning actions={
    <Button variant="secondary" size="sm" disabled={disabled} onClick={onRetry}>{t('common.actions.retry')}</Button>
  }>
    {status.errorKey ? t(`performance.error.${status.errorKey}`) : status.message || t('performance.statusReadError')}
  </Notice>;
  if (status.state === 'wiped') return <Notice warning={!loadsMods} name="wiped" actions={<>
    {loadsMods && <Button size="sm" disabled={disabled} variant="ghost" onClick={() => onRun(removePerformanceConfig)}>
      {t('common.actions.dismiss')}
    </Button>}
    <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onRun(reapplyWipedPerformanceConfig)}>
      {t('performance.restore')}
    </Button>
  </>}>{t(loadsMods ? 'performance.notice.removed' : 'performance.notice.wiped')}</Notice>;
  return null;
}

export function VideoNotice({ status, disabled, onReapply }: {
  status: PerformanceConfigStatus;
  disabled: boolean;
  onReapply: () => void;
}) {
  const { t } = useTranslation();
  if (status.state !== 'applied') return null;
  const missing = (status.videoAvailable ?? 0) > 0 && !status.video;
  if (missing && status.videoFileMissing) return <Notice name="videoPending">{t('performance.notice.videoNoFile')}</Notice>;
  if (missing) return <Notice name="videoPending" actions={
    <Button size="sm" variant="secondary" disabled={disabled} onClick={onReapply}>
      {t('performance.video.apply')}
    </Button>
  }>{t('performance.notice.videoPending')}</Notice>;
  return null;
}

export function MaintenanceNotice({ status, disabled, onReapply }: {
  status: PerformanceConfigStatus;
  disabled: boolean;
  onReapply: () => void;
}) {
  const { t } = useTranslation();
  if (status.state === 'unmanaged') return <Notice>
    {t(status.unmanagedConvarsMatch ? 'performance.notice.unmanaged' : 'performance.notice.unverified')}
  </Notice>;
  if (status.state === 'applied' && status.outdated) return <Notice name="outdated" actions={
    <Button size="sm" variant="secondary" disabled={disabled} onClick={onReapply}>{t('performance.update')}</Button>
  }>{t('performance.notice.outdated')}</Notice>;
  return null;
}

/** A sustained launch marks the approval as working. The player's personal
 * assessment stays local and separate from that automatic recovery signal. */
export function SessionNotice({ latest, status, undo, disabled }: {
  latest?: PerformanceHistoryEntry; status: PerformanceConfigStatus; undo: () => void; disabled: boolean;
}) {
  const { t } = useTranslation();
  const [kept, setKept] = useState(() => localStorage.getItem('performance-session-kept'));
  if (!latest?.working || !latest.approvedDigest || latest.approvedDigest !== status.approvedDigest ||
      latest.id === kept || status.handEdited || latest.action === 'undo' || latest.canUndo === false) return null;
  return (
    <Notice name="session" actions={<>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={undo}>{t('performance.history.undo')}</Button>
      <Button variant="secondary" size="sm" onClick={() => {
        localStorage.setItem('performance-session-kept', latest.id);
        setKept(latest.id);
      }}>{t('performance.hub.keep')}</Button>
    </>}>{t('performance.hub.session')}</Notice>
  );
}
