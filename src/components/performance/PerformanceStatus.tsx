import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Cpu, ScanLine, Share2, SlidersHorizontal, Undo2 } from 'lucide-react';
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
    className="mt-2 inline-flex max-w-full items-center gap-2 rounded-sm border border-hl/10 bg-bg-sunken/70 px-2.5 py-1 text-2xs text-text-secondary tabular-nums">
    <Cpu className="size-3.5 shrink-0 text-text-tertiary" aria-hidden />
    <span className="min-w-0 break-words">{info?.text || t('performance.hub.unknown')}</span>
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
    <div className={`${panel} overflow-hidden`}>
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="font-reaver text-xl leading-tight text-text-primary" data-performance-status={applied ? 'active' : 'inactive'}>
              {applied ? label : t('performance.hub.off')}
            </h2>
            {applied && <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
              <span className="size-1.5 rounded-sm bg-text-secondary" aria-hidden />{t('performance.hub.active')}
            </span>}
            <span className="text-xs text-text-secondary tabular-nums">{t('performance.hub.modules', { count: activeModules })}</span>
          </div>
          <Hardware hardware={hardware} />
        </div>
        <Toggle className={`${tuningSwitch} ml-auto flex-row-reverse items-center!`} checked={applied} onChange={onToggle}
          aria-label={t('performance.title')}
          disabled={busy || !!status.canRestoreBackup || status.state === 'error'}
          label={<span className={applied ? 'text-text-primary' : 'text-text-secondary'}>
            {t(applied ? 'performance.on' : 'performance.off')}
          </span>} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-shade/15 px-5 py-2">
        <Button id="settings-performance-shield" variant="toolbar" size="sm" icon={SlidersHorizontal} className="tabular-nums"
          title={t('performance.shield.title')}
          onClick={() => onOpen('shield')} disabled={busy || !!status.canRestoreBackup}>
          {t(exact ? 'performance.shield.off' : skipped ? 'performance.shield.skipped' : 'performance.shield.on', { count: skipped })}
        </Button>
        <div className="ml-auto flex flex-wrap justify-end gap-1">
          <Button id="settings-performance-diagnostics" size="sm" variant="ghost" icon={ScanLine} disabled={busy}
            onClick={() => onOpen('diagnostics')}>{t('performance.hub.diagnose')}</Button>
          <Button id="settings-performance-share" size="sm" variant="ghost" icon={Share2} disabled={busy}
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
