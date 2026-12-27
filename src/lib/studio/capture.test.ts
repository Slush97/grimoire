import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureTake, frameSchedule, probeVideo, type CaptureOptions, type StageCapture } from './capture';
import { validCapture } from './files';

const options = (format: CaptureOptions['format'], signal = new AbortController().signal): CaptureOptions => ({
  format, seconds: 0.82, duration: 3.2, transparent: true, rate: 1, signal, progress: vi.fn(),
});

function createStage() {
  const step = vi.fn(), restore = vi.fn();
  const canvas = { toBlob: (done: BlobCallback) => done(new Blob([new Uint8Array([1, 2, 3])])) } as HTMLCanvasElement;
  const render = vi.fn(() => canvas);
  const begin = vi.fn(() => ({ step, render, restore }));
  const stage: StageCapture = { begin };
  return { step, begin, render, restore, stage };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('capture', () => {
  it('maps the two frame rates and variable speed to integral 120 Hz substeps', () => {
    expect(frameSchedule(options('mp4'))).toEqual({ fps: 30, count: 96, ticks: 4, start: 0 });
    expect(frameSchedule({ ...options('gif'), duration: 4 })).toEqual({ fps: 12, count: 48, ticks: 10, start: 0 });
    expect(frameSchedule({ ...options('webm'), rate: 0.25 }).count).toBe(384);
    expect(frameSchedule({ ...options('mp4'), rate: 2 }).count).toBe(48);
    expect(frameSchedule(options('png')).start).toBe(0.82);
    expect(() => frameSchedule({ ...options('mp4'), duration: Infinity })).toThrow();
    expect(() => frameSchedule({ ...options('mp4'), rate: 0 })).toThrow();
  });

  it('pre-rolls a transparent still from the exact scrubbed time and releases the stage', async () => {
    const { step, begin, render, restore, stage } = createStage();
    const data = await captureTake(stage, options('png'));
    expect(begin).toHaveBeenCalledWith(1280, 720, true, true);
    expect(step).toHaveBeenCalledTimes(60);
    expect(step.mock.calls[0][0]).toBeCloseTo(0.82 - 29 / 120);
    expect(step.mock.calls.slice(29).every(([time]) => time === 0.82)).toBe(true);
    expect(render).toHaveBeenCalledWith(0.82);
    expect(data).toEqual(new Uint8Array([1, 2, 3]));
    expect(restore).toHaveBeenCalledOnce();
  });

  it('unfreezes immediately if cancelled during pre-roll or an encoder is missing', async () => {
    const { step, render, restore, stage } = createStage();
    const controller = new AbortController();
    step.mockImplementationOnce(() => controller.abort());
    await expect(captureTake(stage, options('png', controller.signal))).rejects.toMatchObject({ name: 'AbortError' });
    expect(render).not.toHaveBeenCalled();
    expect(restore).toHaveBeenCalledOnce();
    await expect(captureTake(stage, options('webm'))).rejects.toThrow(/codec/);
    expect(restore).toHaveBeenCalledTimes(2);
  });

  it('keeps the declared WebM format when AVC probes fail and closes each video frame', async () => {
    const { begin, stage, step, render, restore } = createStage();
    const close = vi.fn(), timestamps: number[] = [];
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    vi.stubGlobal('VideoFrame', class {
      close = close;
      timestamp: number;
      constructor(_: unknown, init: VideoFrameInit) { this.timestamp = init.timestamp!; }
    });
    vi.stubGlobal('VideoEncoder', class {
      static isConfigSupported({ codec }: VideoEncoderConfig) { return { supported: codec !== 'vp8' }; }
      output: EncodedVideoChunkOutputCallback;
      constructor(init: VideoEncoderInit) { this.output = init.output; }
      configure({ codec }: VideoEncoderConfig) {
        if (codec.startsWith('avc')) throw new Error('Hardware unavailable');
      }
      close() {}
      flush() { return Promise.resolve(); }
      encode(frame: VideoFrame, { keyFrame }: VideoEncoderEncodeOptions) {
        timestamps.push(frame.timestamp);
        this.output({ type: keyFrame ? 'key' : 'delta', timestamp: frame.timestamp, byteLength: 3,
          copyTo: (data: Uint8Array) => data.set([5, 4, 3]) } as EncodedVideoChunk);
      }
    });
    const encoder = await probeVideo();
    expect(encoder?.format).toBe('webm');
    expect(encoder?.config.codec).toBe('vp09.00.31.08');
    const data = await captureTake(stage, { ...options('webm'), encoder, duration: 0.2, rate: 2 });
    expect(validCapture('webm', data)).toBe(true);
    expect(begin).toHaveBeenCalledWith(1280, 720, false, false);
    expect(timestamps).toEqual([0, 0, 33333, 66667]);
    expect(close).toHaveBeenCalledTimes(4);
    expect(step).toHaveBeenCalledTimes(68);
    expect(step.mock.calls[0][0]).toBeCloseTo(-59 * 2 / 120);
    expect(step.mock.calls[59][0]).toBe(0);
    expect(render).toHaveBeenNthCalledWith(3, 2 * 2 / 30);
    expect(restore).toHaveBeenCalledOnce();
  });
});
