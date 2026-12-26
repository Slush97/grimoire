// The news computer's sounds, for the toy alone (components/common/LoaderToy.tsx): a clack for each key,
// the hum of its fan and of its tube, a tap on its glass and the crack of the egg on its screen. They are Valve's sounds from the game
// (docs/viewer-backgrounds.md). The files come inlined: the packaged app is a file:// page, which cannot
// fetch them. This module is loaded only when the computer is opened, so they stay out of the app's own
// bundle.
import crack1 from '../assets/preview-loader/sounds/crack-1.mp3?inline';
import crack2 from '../assets/preview-loader/sounds/crack-2.mp3?inline';
import crack3 from '../assets/preview-loader/sounds/crack-3.mp3?inline';
import crack4 from '../assets/preview-loader/sounds/crack-4.mp3?inline';
import fanLoop from '../assets/preview-loader/sounds/fan.ogg?inline';
import humLoop from '../assets/preview-loader/sounds/hum.ogg?inline';
import key1 from '../assets/preview-loader/sounds/key-1.mp3?inline';
import key2 from '../assets/preview-loader/sounds/key-2.mp3?inline';
import key3 from '../assets/preview-loader/sounds/key-3.mp3?inline';
import key4 from '../assets/preview-loader/sounds/key-4.mp3?inline';
import key5 from '../assets/preview-loader/sounds/key-5.mp3?inline';
import key6 from '../assets/preview-loader/sounds/key-6.mp3?inline';
import tap1 from '../assets/preview-loader/sounds/tap-1.mp3?inline';
import tap2 from '../assets/preview-loader/sounds/tap-2.mp3?inline';
import tap3 from '../assets/preview-loader/sounds/tap-3.mp3?inline';
import tap4 from '../assets/preview-loader/sounds/tap-4.mp3?inline';
import tap5 from '../assets/preview-loader/sounds/tap-5.mp3?inline';
import tap6 from '../assets/preview-loader/sounds/tap-6.mp3?inline';
import tap7 from '../assets/preview-loader/sounds/tap-7.mp3?inline';
import tap8 from '../assets/preview-loader/sounds/tap-8.mp3?inline';

const CLACKS = [key1, key2, key3, key4, key5, key6];
const TAPS = [tap1, tap2, tap3, tap4, tap5, tap6, tap7, tap8];
const CRACKS = [crack1, crack2, crack3, crack4];
/** Seconds of each recording that loop without a seam. */
const FAN_LOOP = 6, HUM_LOOP = 4;
// How loud each sound is against the app's volume. The fan's recording is a quiet one and the tube's a
// loud one, hence a level above one and a level far below it.
const KEY_LEVEL = 0.5, TAP_LEVEL = 0.45, CRACK_LEVEL = 0.4, FAN_LEVEL = 1.4, HUM_LEVEL = 0.045;
/** How much louder the tube hums for the moment its picture jolts, and the seconds that lasts. */
const JOLT_SWELL = 5, JOLT_SECONDS = 0.5;

/** Which of a set to play next: any but the last one, so that the same one never sounds twice running. */
export function nextClack(last: number, count: number, random: () => number = Math.random): number {
  if (last < 0 || last >= count || count < 2) return Math.min(count - 1, Math.floor(random() * count));
  const pick = Math.min(count - 2, Math.floor(random() * (count - 1)));
  return pick >= last ? pick + 1 : pick;
}

/** How fast the fan's hum plays, and how loud it is, for the pace the fan turns at (1 at rest). */
export const fanPitch = (pace: number): number => 1 + (Math.abs(pace) - 1) * 0.1;
export const fanLevel = (pace: number): number => FAN_LEVEL * Math.min(1, Math.abs(pace)) * (1 + (Math.abs(pace) - 1) * 0.18);

export interface ToySound {
  /** A key going down. */
  key(): void;
  pitchedKey(semitones: number): void;
  bubble(step: number): void;
  knob(): void;
  latch(): void;
  radioTune(): void;
  degauss(): void;
  powerDown(): void;
  powerUp(): void;
  hookSnap(): void;
  /** A knuckle on the glass. */
  tap(): void;
  /** The egg's shell giving way. */
  crack(): void;
  /** The picture jolting: the tube's hum swells for a moment. */
  jolt(): void;
  /** The pace the fan turns at now. */
  fan(pace: number): void;
  quiet(on: boolean): void;
  mute(muted: boolean): void;
  close(): void;
}

const SILENT: ToySound = {
  pitchedKey() {}, knob() {}, latch() {}, radioTune() {}, degauss() {}, powerDown() {}, powerUp() {}, hookSnap() {},
  quiet() {}, key() {}, tap() {}, crack() {}, jolt() {}, bubble() {}, fan() {}, mute() {}, close() {},
};

/** The bytes of an inlined file (a data: URL). */
function bytesOf(inlined: string): ArrayBuffer {
  const text = atob(inlined.slice(inlined.indexOf(',') + 1));
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes.buffer;
}

/** Starts the computer's sounds at `volume` (0 to 1, the app's own). Silent at zero, or where there is no audio. */
export function openToySound(volume: number, muted = false): ToySound {
  if (!(volume > 0) || typeof AudioContext === 'undefined') return SILENT;
  const context = new AudioContext();
  const level = Math.min(1, volume);
  const out = context.createGain();
  out.gain.value = muted ? 0 : level;
  out.connect(context.destination);
  const decode = (inlined: string) => context.decodeAudioData(bytesOf(inlined));
  let closed = false;

  /** A set of short sounds, one of which plays at each call: never the one before, and never quite the same. */
  const shots = (files: string[], loudness: number) => {
    let buffers: AudioBuffer[] = [], last = -1;
    void Promise.all(files.map(decode)).then((decoded) => { buffers = decoded; }, () => {});
    return (rate = 0.94 + Math.random() * 0.12, strength = 1) => {
      if (!buffers.length || closed) return;
      last = nextClack(last, buffers.length);
      const source = context.createBufferSource(), gain = context.createGain();
      source.buffer = buffers[last];
      source.playbackRate.value = rate;
      gain.gain.value = loudness * strength * (0.8 + Math.random() * 0.2);
      source.connect(gain).connect(out);
      source.start();
    };
  };

  // The switch cuts the loops only. A tap on dead glass still makes a sound.
  const power = context.createGain();
  power.connect(out);
  const tone = (start: number, end: number, duration: number, strength: number) => {
    if (closed) return;
    const osc = context.createOscillator(), gain = context.createGain(), now = context.currentTime;
    osc.frequency.setValueAtTime(start, now);
    osc.frequency.exponentialRampToValueAtTime(end, now + duration);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(strength, now + .009);
    gain.gain.exponentialRampToValueAtTime(.0001, now + duration);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + duration);
  };
  const clack = shots(CLACKS, KEY_LEVEL), tap = shots(TAPS, TAP_LEVEL);
  const detent = () => clack(1.85, .56);

  /** A recording that plays round and round, from silence. `ready` gets its source once it has started. */
  const loop = (file: string, seconds: number, ready: (source: AudioBufferSourceNode) => void) => {
    const gain = context.createGain();
    gain.gain.value = 0;
    gain.connect(power);
    void decode(file).then((buffer) => {
      if (closed) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.loopEnd = Math.min(buffer.duration, seconds);
      source.connect(gain);
      source.start();
      ready(source);
    }, () => {});
    return gain;
  };

  let fan: AudioBufferSourceNode | null = null, pace = 1, hum = HUM_LEVEL;
  const tune = () => {
    if (!fan) return;
    fan.playbackRate.setTargetAtTime(fanPitch(pace), context.currentTime, 0.08);
    fanGain.gain.setTargetAtTime(fanLevel(pace), context.currentTime, 0.2);
  };
  const fanGain = loop(fanLoop, FAN_LOOP, (source) => { fan = source; tune(); });
  const humGain = loop(humLoop, HUM_LOOP, () => humGain.gain.setTargetAtTime(hum, context.currentTime, 0.4));

  return {
    key: clack,
    tap,
    knob: detent,
    latch() {
      clack(.61, .98);
      tap(.72, .45);
      tone(170, 76, .09, .085);
    },
    pitchedKey(semitones) {
      const ratio = 2 ** (semitones / 12);
      clack(ratio, .72);
      tone(335 * ratio, 330 * ratio, .39, .082);
    },
    bubble(step) {
      const pitch = 410 * 1.3 ** step;
      tone(pitch, pitch * 2.2, .16, .07);
    },
    radioTune() {
      if (closed) return;
      detent();
      const now = context.currentTime, duration = .34;
      const hiss = context.createBuffer(1, Math.floor(context.sampleRate * duration), context.sampleRate);
      const samples = hiss.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
      const source = context.createBufferSource(), filter = context.createBiquadFilter(), gain = context.createGain();
      source.buffer = hiss;
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(4100, now);
      filter.frequency.exponentialRampToValueAtTime(610, now + duration);
      gain.gain.setValueAtTime(.18, now);
      gain.gain.linearRampToValueAtTime(0, now + duration);
      source.connect(filter).connect(gain).connect(out);
      source.start();
      tone(1620, 520, .42, .026);
    },
    degauss() {
      tap(.48, .85);
      tone(128, 39, .68, .21);
      tone(115, 52, .56, .13);
    },
    hookSnap() {
      tap(1.68);
      tone(930, 180, .18, .07);
    },
    powerDown() {
      if (closed) return;
      const now = context.currentTime;
      power.gain.cancelAndHoldAtTime(now);
      power.gain.linearRampToValueAtTime(0, now + .22);
      tone(170, 33, .24, .09);
    },
    powerUp() {
      if (closed) return;
      const now = context.currentTime;
      power.gain.cancelAndHoldAtTime(now);
      power.gain.linearRampToValueAtTime(.68, now + .07);
      power.gain.linearRampToValueAtTime(.08, now + .13);
      power.gain.linearRampToValueAtTime(1, now + .52);
      tone(60, 520, .55, .075);
    },
    crack: shots(CRACKS, CRACK_LEVEL),
    jolt() {
      if (closed) return;
      const now = context.currentTime;
      humGain.gain.cancelScheduledValues(now);
      humGain.gain.setTargetAtTime(hum * JOLT_SWELL, now, 0.02);
      humGain.gain.setTargetAtTime(hum, now + JOLT_SECONDS * 0.4, JOLT_SECONDS * 0.3);
    },
    quiet(on) {
      hum = on ? HUM_LEVEL * .28 : HUM_LEVEL;
      if (!closed) {
        humGain.gain.cancelScheduledValues(context.currentTime);
        humGain.gain.setTargetAtTime(hum, context.currentTime, .18);
      }
    },
    fan(next) {
      pace = next;
      tune();
    },
    mute(next) {
      if (!closed) out.gain.setTargetAtTime(next ? 0 : level, context.currentTime, 0.03);
    },
    close() {
      closed = true;
      void context.close().catch(() => {});
    },
  };
}
