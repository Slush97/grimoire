import { useEffect, useRef, useState, type RefObject } from 'react';
import { Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { saveStudioCapture } from '../../lib/api';
import { captureTake, probeVideo, type EncoderChoice, type StageCapture } from '../../lib/studio/capture';
import type { StudioClock } from '../../lib/studio/clock';
import { Modal, ModalBody, ModalFooter } from '../common/Modal';
import { Button, ModalHeader, SegmentedControl, Toggle } from '../common/ui';

export function StudioCaptureModal({ captureRef, clock, close }: {
  captureRef: RefObject<StageCapture | null>; clock: StudioClock; close: () => void;
}) {
  const { t } = useTranslation();
  const [encoder, setEncoder] = useState<EncoderChoice | null>();
  const [kind, setKind] = useState<'video' | 'gif' | 'png'>('video');
  const [transparent, setTransparent] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState(false);
  const job = useRef<AbortController | null>(null);
  useEffect(() => {
    let canceled = false;
    const resume = clock.playing;
    clock.pause();
    void probeVideo().then(choice => {
      if (canceled) return;
      setEncoder(choice ?? null);
      if (!choice) setKind(value => value === 'video' ? 'gif' : value);
    });
    return () => {
      canceled = true;
      job.current?.abort();
      if (resume && !clock.playing) clock.toggle();
    };
  }, [clock]);
  const busy = progress !== undefined;
  const format = kind === 'video' ? encoder?.format : kind;
  const start = async () => {
    if (!captureRef.current || !format || job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setProgress(0);
    setError(false);
    try {
      const data = await captureTake(captureRef.current, {
        format, duration: clock.duration, rate: clock.rate, seconds: clock.seconds, transparent, encoder: encoder ?? undefined,
        signal: controller.signal, progress: (done, total) => setProgress(done / total),
      });
      controller.signal.throwIfAborted();
      if (await saveStudioCapture(format, data)) close();
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally { job.current = null; setProgress(undefined); }
  };
  const title = t('foundry.studio.capture');
  return <Modal size="sm" onClose={close} ariaLabel={title} dismissable={!busy}>
    <ModalHeader title={title} onClose={close} closeDisabled={busy} />
    <ModalBody className="space-y-4">
      <SegmentedControl fill value={kind} onChange={setKind} disabled={busy} variant="joined" options={[
        { value: 'video', label: encoder?.format.toUpperCase() ?? t('foundry.studio.video'), disabled: !encoder },
        { value: 'gif', label: 'GIF' }, { value: 'png', label: 'PNG' },
      ]} />
      <p className="text-sm text-text-secondary tabular-nums">
        {kind === 'png' ? t('foundry.studio.snapshot', { time: clock.seconds.toFixed(2) })
          : t('foundry.studio.exportSize', { size: kind === 'gif' ? '640 × 360' : '1280 × 720', fps: kind === 'gif' ? 12 : 30,
            seconds: (clock.duration / clock.rate).toFixed(2) })}
      </p>
      {kind === 'png' && <Toggle label={t('foundry.studio.transparent')} checked={transparent} disabled={busy} onChange={setTransparent} />}
      {encoder === null && <p className="text-xs text-state-warning">{t('foundry.studio.noVideo')}</p>}
      {busy && <div className="flex items-center gap-3 text-sm tabular-nums">
        <progress className="h-2 flex-1 accent-accent" max={1} value={progress} />
        {Math.round(progress * 100)}%
      </div>}
      {error && <p role="alert" className="text-sm text-state-danger">{t('foundry.studio.captureFailed')}</p>}
    </ModalBody>
    <ModalFooter>
      <Button variant="ghost" onClick={() => busy ? job.current?.abort() : close()}>{t('foundry.studio.cancel')}</Button>
      <Button icon={Download} isLoading={busy} disabled={!format || busy} onClick={start}>{t('foundry.studio.save')}</Button>
    </ModalFooter>
  </Modal>;
}
