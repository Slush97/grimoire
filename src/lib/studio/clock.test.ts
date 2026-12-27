import { describe, expect, it } from 'vitest';
import { StudioClock } from './clock';

describe('studio transport', () => {
  it('keeps frame steps on a 30 fps grid and ends rewinds paused', () => {
    const clock = new StudioClock();
    clock.start(3.2);
    clock.seek(0.21);
    clock.step(1);
    expect(clock.playing).toBe(false);
    expect(clock.seconds).toBeCloseTo(7 / 30, 12);
    clock.advance(0.1);
    clock.step(-1);
    expect(clock.seconds).toBeCloseTo(0.2, 12);
    clock.seek(-1);
    clock.step(-1);
    expect(clock.seconds).toBe(0);
    expect(clock.revision).toBe(6);
  });
  it('wraps fractional overshoot, stops at a disabled loop and restarts from the beginning', () => {
    const clock = new StudioClock();
    clock.setRate(2);
    clock.seek(3.95);
    clock.advance(0.05);
    expect(clock.seconds).toBeCloseTo(0.05, 12);
    clock.setLoop(false);
    clock.seek(3.95);
    clock.advance(0.05);
    expect(clock.seconds).toBe(4);
    expect(clock.playing).toBe(false);
    clock.toggle();
    expect(clock.playing).toBe(true);
    expect(clock.seconds).toBe(0);
  });
  it('ignores wall time during export and bounds the first frame after a suspended tab', () => {
    const clock = new StudioClock();
    clock.frozen = true;
    clock.advance(1 / 60);
    expect(clock.seconds).toBe(0);
    clock.frozen = false;
    clock.advance(NaN);
    clock.advance(-0.3);
    clock.advance(20);
    expect(clock.seconds).toBe(0.1);
  });
  it('keeps an independent partner in time over the lead loop and resets on a seek', () => {
    const clock = new StudioClock();
    clock.seek(3.99);
    clock.advance(0.03);
    expect(clock.actorTime(false)).toBeCloseTo(0.02, 10);
    expect(clock.actorTime(true) % 2.4).toBeCloseTo(1.62, 10);
    clock.seek(0.57);
    expect(clock.actorTime(true)).toEqual(clock.actorTime(false));
  });
});
