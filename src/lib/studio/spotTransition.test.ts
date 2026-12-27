import { describe, expect, it } from 'vitest';
import { HIDEOUT_SPOT_IDS } from '../hideoutSpots';
import {
  advanceSpot, arrivalSweep, cutToSpot, departureSweep, interruptSpot, requestedSpot,
  selectSpot, sweepAmount, sweepFrame, type SpotTransition,
} from './spotTransition';

const rink = cutToSpot('ice-rink');
const leaving = selectSpot(rink, 'fireplace', true);
const peak = advanceSpot(leaving, 0.21);
const home = { angle: 0.12, elevation: Math.atan(0.075), distance: 6, aim: 1.5 };

describe('Hideout shot timing', () => {
  it('keeps the old room until peak opacity and presents the cut even on a late frame', () => {
    expect(selectSpot(rink, 'ice-rink', true)).toBe(rink);
    expect(advanceSpot(leaving, 0.105)).toMatchObject({ spot: 'ice-rink', opacity: 0.47 });
    expect(advanceSpot(leaving, 0.209)).toMatchObject({ phase: 'depart', spot: 'ice-rink' });
    expect(peak).toMatchObject({ phase: 'arrive', spot: 'fireplace', elapsed: 0, opacity: 0.94 });
    expect(advanceSpot(leaving, 1)).toEqual(peak);
  });

  it('reveals sooner than it settles and hands off at the exact idle pose', () => {
    expect(sweepAmount(peak)).toBe(1);
    expect(advanceSpot(peak, 0.12).opacity).toBeCloseTo(0.47);
    expect(advanceSpot(peak, 0.24)).toMatchObject({ phase: 'arrive', opacity: 0 });
    expect(sweepAmount(advanceSpot(peak, 0.315))).toBeCloseTo(0.125);
    const last = advanceSpot(peak, 0.63);
    expect(last).toEqual(cutToSpot('fireplace'));
    expect(sweepAmount(last)).toBe(0);
    expect(advanceSpot(last, 3)).toBe(last);
  });

  it('bounds both curves and moves monotonically through each phase', () => {
    for (const start of [leaving, peak]) {
      let previous = start;
      for (let i = 1; i <= (start === peak ? 630 : 209); i++) {
        const shot = advanceSpot(start, i / 1000);
        expect(shot.opacity).toBeGreaterThanOrEqual(0);
        expect(shot.opacity).toBeLessThanOrEqual(0.94);
        expect(sweepAmount(shot)).toBeGreaterThanOrEqual(0);
        expect(sweepAmount(shot)).toBeLessThanOrEqual(1);
        const sign = start === peak ? -1 : 1;
        expect(sign * (shot.opacity - previous.opacity)).toBeGreaterThanOrEqual(0);
        expect(sign * (sweepAmount(shot) - sweepAmount(previous))).toBeGreaterThanOrEqual(0);
        previous = shot;
      }
    }
  });

  it('retargets in flight without restarting departure or visiting the stale target', () => {
    const first = advanceSpot(leaving, 0.14);
    const retarget = selectSpot(first, 'news-desk', true);
    expect(retarget).toEqual({ ...first, target: 'news-desk' });
    expect(selectSpot(retarget, 'news-desk', true)).toBe(retarget);
    expect(advanceSpot(retarget, 0.071)).toMatchObject({ phase: 'arrive', spot: 'news-desk' });
    expect(advanceSpot(selectSpot(first, 'ice-rink', true), 0.1).spot).toBe('ice-rink');
  });

  it('dips back down continuously from the live reveal on every new selection', () => {
    let shot: SpotTransition = peak;
    for (const spot of ['main-floor', 'news-desk', 'ice-rink'] as const) {
      const reveal = advanceSpot(shot, 0.09);
      const next = selectSpot(reveal, spot, true);
      expect(next).toMatchObject({ phase: 'depart', opacity: reveal.opacity, spot: reveal.spot });
      expect(advanceSpot(next, 0.1).opacity).toBeGreaterThan(reveal.opacity);
      shot = advanceSpot(next, 0.21);
      expect(shot.spot).toBe(spot);
    }
    expect(advanceSpot(shot, 1)).toEqual(rink);
  });

  it.each([advanceSpot(leaving, 0.1), peak, advanceSpot(peak, 0.12), advanceSpot(peak, 0.4)])(
    'gives orbit control during $phase at $elapsed seconds, preserving only the fade', shot => {
      const manual = interruptSpot(shot);
      expect(manual.opacity).toBe(shot.opacity);
      expect(manual.spot).toBe('fireplace');
      expect(sweepAmount(manual)).toBe(0);
      expect(interruptSpot(manual)).toBe(manual);
      expect(advanceSpot(manual, 0.24)).toEqual(cutToSpot('fireplace'));
    },
  );

  it('cuts immediately when motion is disabled or capture freezes playback', () => {
    for (const shot of [rink, leaving, peak, interruptSpot(peak)]) {
      expect(selectSpot(shot, 'news-desk', false)).toEqual(cutToSpot('news-desk'));
      expect(advanceSpot(shot, 0, true)).toEqual(cutToSpot(requestedSpot(shot)));
    }
  });
});

describe('Hideout camera arcs', () => {
  it('follows spot headings, with opposite travel on a return trip', () => {
    for (const a of HIDEOUT_SPOT_IDS) for (const b of HIDEOUT_SPOT_IDS) {
      if (a === b) continue;
      const outbound = selectSpot(cutToSpot(a), b, true), back = selectSpot(cutToSpot(b), a, true);
      if (outbound.phase !== 'depart' || back.phase !== 'depart') throw Error('Expected departure');
      expect(outbound.direction).toBe(-back.direction);
      const start = advanceSpot(outbound, 0.21);
      expect(start).toMatchObject({ direction: outbound.direction, spot: b });
    }
  });

  it('pulls out and starts wider and higher, continuing the sweep into the exact standard view', () => {
    const depart = departureSweep(home, 1, () => 20);
    const arrival = arrivalSweep(home, 1, () => 20);
    expect(depart(0)).toEqual(home);
    expect(depart(1).angle).toBeGreaterThan(home.angle);
    expect(depart(1).distance).toBeGreaterThan(home.distance);
    const start = arrival.frame(1);
    expect(start.angle).toBeCloseTo(home.angle - 0.32);
    expect(start.distance).toBeCloseTo(home.distance * 1.16);
    const y = (frame: typeof home) => frame.aim + Math.sin(frame.elevation) * frame.distance;
    expect((y(start) - y(home)) / home.distance).toBeCloseTo(0.05, 2);
    expect(arrival.zoom).toBe(1);
    expect(arrival.frame(0)).toEqual(home);
  });

  it('detects an obstruction between endpoints and fits the lens when both arcs are tight', () => {
    const clearance = ({ angle }: typeof home) => angle < 0 && angle > -0.08 ? 3 : 6;
    const arrival = arrivalSweep(home, 1, clearance);
    expect(arrival.frame(1).angle).toBeGreaterThan(home.angle);
    expect(arrival.zoom).toBeLessThan(1);
    expect(arrival.frame(0).distance / arrival.zoom).toBeCloseTo(home.distance);
    for (let i = 0; i <= 60; i++) {
      const pose = arrival.frame(i / 60);
      expect(pose.distance).toBeLessThan(clearance(pose));
    }
  });

  it('starts a new departure exactly at the interrupted pose and limits travel near a wall', () => {
    const pose = sweepFrame(home, true, -1, 0.3);
    const depart = departureSweep(pose, -1, () => pose.distance + 0.08);
    expect(depart(0)).toEqual(pose);
    expect(depart(1).distance).toBeGreaterThan(pose.distance);
    expect(depart(1).distance).toBeLessThanOrEqual(pose.distance + 0.08);
  });
});
