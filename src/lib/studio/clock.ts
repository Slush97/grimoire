import { MathUtils } from 'three';
import { wrapTime } from './motion';

/** One time source for both actors, transport and capture. No wall clock is
 * consulted when seeking or exporting. */
export class StudioClock {
  seconds = 0;
  duration = 4;
  rate = 1;
  playing = true;
  loop = true;
  frozen = false;
  revision = 0;
  // A partner's routine can span more or fewer beats than the lead's loop.
  // Keep its phase continuous across automatic wraps, even on a slow frame.
  loopOffset = 0;

  actorTime(partner: boolean) {
    return this.seconds + (partner ? this.loopOffset : 0);
  }

  start(duration: number) {
    this.duration = duration;
    this.seek(0);
    this.playing = true;
  }

  seek(seconds: number) {
    this.loopOffset = 0;
    this.seconds = MathUtils.clamp(seconds, 0, this.duration);
    this.revision++;
  }

  step(direction: number) {
    this.playing = false;
    this.seek((Math.round(this.seconds * 30) + direction) / 30);
  }

  pause() { this.playing = false; }
  setRate(rate: number) { this.rate = rate; }
  setLoop(enabled: boolean) { this.loop = enabled; }

  toggle() {
    if (!this.playing && this.seconds >= this.duration) this.seek(0);
    this.playing = !this.playing;
  }

  advance(delta: number) {
    if (!this.playing || this.frozen || !Number.isFinite(delta) || delta <= 0) return;
    const next = this.seconds + Math.min(delta, 0.1) * this.rate;
    if (next < this.duration) this.seconds = next;
    else if (this.loop) {
      this.seconds = wrapTime(next, this.duration);
      this.loopOffset += next - this.seconds;
    }
    else { this.seconds = this.duration; this.playing = false; }
  }
}
