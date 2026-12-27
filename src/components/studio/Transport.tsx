import { useEffect, useMemo, useState } from 'react';
import { ChevronsLeft, ChevronsRight, Pause, Play, Repeat, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { StudioClock } from '../../lib/studio/clock';
import type { BakedMotion } from '../../lib/studio/bake';
import type { Player } from '../../lib/studio/player';
import { IconButton } from '../common/ui';
import { Select } from '../common/forms';

function stances(take: BakedMotion) {
  return take.contacts.map(track => {
    const result = [];
    for (let i = 0; i < track.length;) {
      if (!track[i]?.planted) { i++; continue; }
      const a = i;
      while (i < track.length && track[i]?.planted) i++;
      result.push({ left: `${a / track.length * 100}%`, width: `${(i - a) / track.length * 100}%` });
    }
    return result;
  });
}

function readClock(clock: StudioClock) {
  const { seconds, playing, loop, rate, duration } = clock;
  return { seconds, playing, loop, rate, duration };
}

export function Transport({ clock, take }: { clock: StudioClock; take: BakedMotion }) {
  const { t } = useTranslation();
  const [state, setState] = useState(() => readClock(clock));
  const rows = useMemo(() => stances(take), [take]);
  const sync = () => setState(readClock(clock));
  useEffect(() => {
    const id = setInterval(() => {
      if (!clock.frozen) setState(old => old.seconds === clock.seconds && old.playing === clock.playing && old.duration === clock.duration
        ? old : readClock(clock));
    }, 33);
    return () => clearInterval(id);
  }, [clock]);
  const { seconds, playing, loop, rate, duration } = state;
  return <div className="shrink-0 space-y-2 border-t border-border bg-bg-secondary px-4 py-3">
    <div className="flex items-center gap-3">
      <div className="flex flex-col text-2xs leading-4 text-text-secondary">
        <span>{t('foundry.studio.left')}</span><span>{t('foundry.studio.right')}</span>
      </div>
      <div className="relative flex flex-1 flex-col gap-1 py-1">
        {rows.map((row, side) => <div key={side} className="relative h-3 bg-bg-sunken">
          {row.map(style => <span key={style.left} style={style} className={`absolute inset-y-0 rounded-sm ${side ? 'bg-hl/20' : 'bg-hl/30'}`} />)}
        </div>)}
        <div className="pointer-events-none absolute inset-0 flex justify-between">
          {Array.from({ length: 17 }, (_, i) => <span key={i} className={`w-px ${i % 4 === 0 ? 'bg-hl/20' : 'bg-hl/5'}`} />)}
        </div>
        <span className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-accent"
          style={{ left: `${100 * seconds / duration}%` }}><span className="absolute -top-0.5 left-1/2 h-1.5 w-2.5 -translate-x-1/2 rounded-sm bg-accent" /></span>
        <input type="range" aria-label={t('foundry.studio.scrub')} min={0} max={duration} step="any" value={seconds}
          className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0 focus-visible:opacity-80"
          onChange={event => { clock.pause(); clock.seek(event.target.valueAsNumber); sync(); }} />
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-1">
      <IconButton icon={RotateCcw} label={t('foundry.studio.rewind')} onClick={() => { clock.seek(0); sync(); }} />
      <IconButton icon={ChevronsLeft} label={t('foundry.studio.previous')} onClick={() => { clock.step(-1); sync(); }} />
      <IconButton icon={playing ? Pause : Play} label={playing ? t('foundry.studio.pause') : t('foundry.studio.play')}
        className="bg-hl/10" onClick={() => { clock.toggle(); sync(); }} />
      <IconButton icon={ChevronsRight} label={t('foundry.studio.next')} onClick={() => { clock.step(1); sync(); }} />
      <IconButton icon={Repeat} label={t('foundry.studio.loop')} aria-pressed={loop}
        className={loop ? 'bg-accent/15 text-accent' : ''} onClick={() => { clock.setLoop(!loop); sync(); }} />
      <div className="ml-2 text-sm tabular-nums text-text-primary">{seconds.toFixed(2)} <span className="text-text-tertiary">/ {duration.toFixed(2)}</span></div>
      <div className="ml-auto">
        <Select inputSize="sm" aria-label={t('foundry.studio.speed')} value={rate}
          onChange={event => { clock.setRate(Number(event.target.value)); sync(); }}>
          {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].map(value => <option key={value} value={value}>{value}×</option>)}
        </Select>
      </div>
    </div>
  </div>;
}

export function FootReadout({ player }: { player: Player }) {
  const { t } = useTranslation();
  const [metrics, setMetrics] = useState(() => player.metrics());
  useEffect(() => {
    const id = setInterval(() => setMetrics(player.metrics()), 150);
    return () => clearInterval(id);
  }, [player]);
  return <div className="space-y-2">
    <div className="flex items-center gap-3 text-xs text-text-secondary">
      {[t('foundry.studio.left'), t('foundry.studio.right')].map((label, i) => {
        const down = i === 0 ? metrics.leftPlanted : metrics.rightPlanted;
        return <span key={label} className="flex items-center gap-1" data-planted={down}>
          <span className={`h-2 w-2 rounded-full ${down ? 'bg-state-success' : 'bg-hl/15'}`} />{label}
        </span>;
      })}
      <span className="ml-auto tabular-nums" title={t('foundry.studio.slipHelp')}>
        {t('foundry.studio.slip', { p95: metrics.p95SlipPct.toFixed(2), max: metrics.maxSlipPct.toFixed(2) })}
      </span>
    </div>
    {!!metrics.limited.length && <p className="text-xs text-state-warning">{t('foundry.studio.clamped')}</p>}
  </div>;
}
