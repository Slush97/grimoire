import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Cpu, Undo2 } from 'lucide-react';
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
  return <p data-performance-hardware="" title={info?.title}
    className="mt-1 inline-flex max-w-full items-center gap-2 rounded-sm border border-hl/10 bg-bg-sunken/70 px-2 py-1 text-2xs text-text-secondary tabular-nums">
    <Cpu className="size-3.5 shrink-0 text-text-tertiary" aria-hidden />
    <span className="min-w-0 break-words">{info?.text || t('performance.hub.unknown')}</span>
  </p>;
}

export function PerformanceStatus({ hardware, status, applied, label, busy, undo, onToggle }: {
  hardware: PerformanceHardwareProfile | null;
  status: PerformanceConfigStatus;
  applied: boolean;
  label: string;
  busy: boolean;
  undo?: () => void;
  onToggle: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={`${panel} flex flex-wrap items-center justify-between gap-4 p-4`}>
      <div className="min-w-0 flex-1 basis-48">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="font-reaver text-2xl leading-tight text-text-primary" data-performance-status={applied ? 'active' : 'inactive'}>
            {applied ? label : t('performance.hub.off')}
          </h2>
          {applied && <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
            <span aria-hidden>•</span>{t('performance.hub.active')}
          </span>}
        </div>
        <Hardware hardware={hardware} />
      </div>
      <div className="ml-auto flex items-center gap-4">
        {undo && <Button data-performance-undo="" size="sm" icon={Undo2} variant="ghost" disabled={busy} onClick={undo}>
          {t('common.actions.undo')}
        </Button>}
        <Toggle className={`${tuningSwitch} flex-row-reverse items-center!`} checked={applied} onChange={onToggle}
          aria-label={t('performance.title')}
          disabled={busy || !!status.canRestoreBackup || status.state === 'error'}
          label={t(applied ? 'performance.on' : 'performance.off')} />
      </div>
    </div>
  );
}

export function ConfigNotices({ status, disabled, onRun }: {
  status: PerformanceConfigStatus;
  disabled: boolean;
  onRun: (action: () => Promise<PerformanceConfigStatus>) => void;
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
  if (status.state === 'wiped') return <Attention warning={!loadsMods} name="wiped" actions={<>
    {loadsMods && <Button size="sm" disabled={disabled} variant="ghost" onClick={() => onRun(removePerformanceConfig)}>
      {t('common.actions.dismiss')}
    </Button>}
    <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onRun(reapplyWipedPerformanceConfig)}>
      {t('performance.restore')}
    </Button>
  </>}>{t(loadsMods ? 'performance.notice.removed' : 'performance.notice.wiped')}</Attention>;
  return null;
}

export function MaintenanceNotices({ status, disabled, onReapply }: {
  status: PerformanceConfigStatus;
  disabled: boolean;
  onReapply: () => void;
}) {
  const { t } = useTranslation();
  if (status.state === 'unmanaged') return <Attention>
    {t(status.unmanagedConvarsMatch ? 'performance.notice.unmanaged' : 'performance.notice.unverified')}
  </Attention>;
  if (status.state !== 'applied') return null;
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
