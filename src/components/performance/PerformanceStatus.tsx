import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SlidersHorizontal, Undo2 } from 'lucide-react';
import type { TFunction } from 'i18next';
import { reapplyWipedPerformanceConfig, removePerformanceConfig, restorePerformanceConfigBackup } from '../../lib/api';
import type { PerformanceConfigStatus, PerformanceHardwareProfile, PerformanceHistoryEntry } from '../../types/electron';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { Button, Toggle } from '../common/ui';
import { Attention } from './PerformanceUI';
import { panel, tuningSwitch } from './performanceStyles';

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

function Hardware({ hardware }: { hardware: PerformanceHardwareProfile | null }) {
  const { t } = useTranslation();
  const info = hardware && formatHardwareSummary(hardware, t);
  return <p data-performance-hardware="" className="mt-1 text-xs text-text-secondary tabular-nums" title={info?.title}>
    {info?.text || t('performance.hub.unknown')}
  </p>;
}

export function PerformanceStatus({ hardware, status, applied, label, activeModules, exact, skipped, busy, undo, onToggle, onOpen }: {
  hardware: PerformanceHardwareProfile | null;
  status: PerformanceConfigStatus;
  applied: boolean;
  label: string;
  activeModules: number;
  exact: boolean;
  skipped: number;
  busy: boolean;
  undo?: () => void;
  onToggle: (checked: boolean) => void;
  onOpen: (name: 'shield' | 'diagnostics' | 'share') => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={`${panel} flex flex-wrap items-center justify-between gap-3 p-4`}>
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-base font-semibold text-text-primary" data-performance-status={applied ? 'active' : 'inactive'}>
            {applied ? t('performance.hub.active', { name: label }) : t('performance.hub.off')}
          </h2>
          <span className="text-xs text-text-secondary tabular-nums">{t('performance.hub.modules', { count: activeModules })}</span>
        </div>
        <Hardware hardware={hardware} />
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-end gap-4">
          <Button id="settings-performance-shield" variant="toolbar" size="sm" icon={SlidersHorizontal} className="tabular-nums"
            title={t('performance.shield.title')}
            onClick={() => onOpen('shield')} disabled={busy || !!status.canRestoreBackup}>
            {t(exact ? 'performance.shield.off' : skipped ? 'performance.shield.skipped' : 'performance.shield.on', { count: skipped })}
          </Button>
          <Toggle className={tuningSwitch} checked={applied} onChange={onToggle} disabled={busy || !!status.canRestoreBackup || status.state === 'error'}
            label={<span className={applied ? 'text-text-primary' : 'text-text-secondary'}>
              <span className="sr-only">{t('performance.title')} </span>
              {t(applied ? 'performance.on' : 'performance.off')}
            </span>} />
        </div>
        <div className="flex flex-wrap justify-end gap-1">
          <Button id="settings-performance-diagnostics" size="sm" variant="ghost" disabled={busy}
            onClick={() => onOpen('diagnostics')}>{t('performance.hub.diagnose')}</Button>
          <Button id="settings-performance-share" size="sm" variant="ghost" disabled={busy}
            onClick={() => onOpen('share')}>{t('performance.hub.share')}</Button>
          {undo && <Button data-performance-undo="" size="sm" icon={Undo2} variant="ghost" disabled={busy} onClick={undo}>{t('common.actions.undo')}</Button>}
        </div>
      </div>
    </div>
  );
}

export function ConfigNotices({ status, disabled, onRun, onRepair, onReapply }: {
  status: PerformanceConfigStatus;
  disabled: boolean;
  onRun: (action: () => Promise<PerformanceConfigStatus>) => void;
  onRepair: () => void;
  onReapply: () => void;
}) {
  const { t } = useTranslation();
  const gameinfo = useGameinfoStore(s => s.gameinfo);
  const loadsMods = gameinfo?.configured || gameinfo?.reason === 'language-paths-missing' || gameinfo?.reason === 'boot-paths-missing';
  if (status.canRestoreBackup) return <Attention warning name="damaged" actions={
    <Button variant="secondary" size="sm" disabled={disabled} onClick={() => onRun(restorePerformanceConfigBackup)}>
      {t('performance.restoreBackup')}
    </Button>
  }>{t('performance.notice.damaged')}</Attention>;
  if (status.state === 'error') return <Attention warning>
    {status.errorKey ? t(`performance.error.${status.errorKey}`) : status.message || t('performance.statusReadError')}
  </Attention>;
  if (status.state === 'unmanaged') return <Attention>
    {t(status.unmanagedConvarsMatch ? 'performance.notice.unmanaged' : 'performance.notice.unverified')}
  </Attention>;
  if (status.state === 'wiped') return <Attention warning={!loadsMods} name="wiped" actions={<>
    {loadsMods && <Button size="sm" disabled={disabled} variant="ghost" onClick={() => onRun(removePerformanceConfig)}>
      {t('common.actions.dismiss')}
    </Button>}
    <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onRun(reapplyWipedPerformanceConfig)}>
      {t('performance.restore')}
    </Button>
  </>}>{t(loadsMods ? 'performance.notice.removed' : 'performance.notice.wiped')}</Attention>;
  if (status.state !== 'applied') return null;
  if (status.needsSafetyReview) return <Attention name="tuning" actions={
    <Button size="sm" variant="secondary" disabled={disabled} onClick={onRepair}>{t('performance.review.repair')}</Button>
  }>{t('performance.review.active', { count: status.heldBackActiveCount })}</Attention>;
  const missing = (status.videoAvailable ?? 0) > 0 && !status.video;
  if (missing && status.videoFileMissing) return <Attention>{t('performance.notice.videoNoFile')}</Attention>;
  if (status.outdated || missing) return <Attention actions={
    <Button size="sm" variant="secondary" disabled={disabled} onClick={onReapply}>
      {t(missing ? 'performance.video.apply' : 'performance.hub.review')}
    </Button>
  }>{t(missing ? 'performance.notice.videoPending' : 'performance.notice.outdated')}</Attention>;
  if (status.handEdited) return <Attention>{t('performance.notice.handEdited')}</Attention>;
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
    <Attention name="session" actions={<>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={undo}>{t('performance.history.undo')}</Button>
      <Button variant="secondary" size="sm" onClick={() => {
        localStorage.setItem('performance-session-kept', latest.id);
        setKept(latest.id);
      }}>{t('performance.hub.keep')}</Button>
    </>}>{t('performance.hub.session')}</Attention>
  );
}
