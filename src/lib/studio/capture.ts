import { GIFEncoder } from 'gifenc';
import { gifFramePalette } from '../viewerGif';
import { TICKS_PER_SECOND } from './bake';
import { MAX_CAPTURE_BYTES, type CaptureFormat } from './files';
import { muxMp4, type VideoSample } from './mp4Muxer';
import { muxWebm } from './webmMuxer';

export const VIDEO_SIZE = { width: 1280, height: 720 };
export const GIF_SIZE = { width: 640, height: 360 };

export interface OfflineSession {
  step: (seconds: number) => void;
  render: (seconds: number) => HTMLCanvasElement;
  restore: () => void;
}

export interface StageCapture {
  begin: (width: number, height: number, transparent: boolean, snapshot: boolean) => OfflineSession;
}

export interface EncoderChoice {
  format: 'mp4' | 'webm';
  config: VideoEncoderConfig;
}

export interface CaptureOptions {
  format: CaptureFormat;
  duration: number;
  rate: number;
  seconds: number;
  transparent: boolean;
  encoder?: EncoderChoice;
  signal: AbortSignal;
  progress: (done: number, total: number) => void;
}

function copyDescription(data: AllowSharedBufferSource) {
  return ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice() : new Uint8Array(data).slice();
}

/** Some hosts advertise AVC but fail at configure or emit no decoder record.
 * Run one real keyframe through the same encoder and container before offering it. */
export async function probeVideo(onlyWebM = false): Promise<EncoderChoice | undefined> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return;
  const canvas = document.createElement('canvas');
  Object.assign(canvas, VIDEO_SIZE);
  canvas.getContext('2d')?.fillRect(0, 0, canvas.width, canvas.height);
  for (const codec of ['avc1.42001f', 'avc1.4d002a', 'vp09.00.31.08', 'vp8']) {
    const avc = codec.startsWith('avc');
    if (avc && onlyWebM) continue;
    const config: VideoEncoderConfig = {
      codec, ...VIDEO_SIZE, bitrate: 8_000_000, framerate: 30, latencyMode: 'realtime',
      ...(avc ? { avc: { format: 'avc' as const } } : {}),
    };
    const choice: EncoderChoice = { format: avc ? 'mp4' : 'webm', config };
    let writer: ReturnType<typeof videoWriter> | undefined;
    try {
      if (!(await VideoEncoder.isConfigSupported(config)).supported) continue;
      writer = videoWriter(choice);
      await writer.frame(canvas, 0);
      await writer.finish(1);
      return choice;
    } catch {
      // Continue to the next supported codec and keep its real extension.
    } finally { writer?.close(); }
  }
}

function videoWriter(choice: EncoderChoice) {
  const samples: VideoSample[] = [];
  let description: Uint8Array | undefined;
  let failure: Error | undefined;
  let bytes = 0;
  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      if (failure) return;
      if ((bytes += chunk.byteLength) > MAX_CAPTURE_BYTES - 1024 * 1024) { failure = new Error('size'); return; }
      const config = metadata?.decoderConfig?.description;
      if (config) {
        const next = copyDescription(config);
        if (description && (next.length !== description.length || next.some((b, i) => b !== description![i]))) {
          failure = new Error('Encoder changed configuration');
          return;
        }
        description = next;
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, key: chunk.type === 'key', timestamp: chunk.timestamp });
    },
    error(error) { failure = error; },
  });
  try { encoder.configure(choice.config); } catch (err) { encoder.close(); throw err; }
  const timestamp = (i: number) => Math.round(i * 1e6 / 30);
  return {
    async frame(canvas: HTMLCanvasElement, i: number) {
      if (failure) throw failure;
      const frame = new VideoFrame(canvas, { timestamp: timestamp(i), duration: timestamp(i + 1) - timestamp(i) });
      try { encoder.encode(frame, { keyFrame: i % 30 === 0 }); }
      finally { frame.close(); }
      if (encoder.encodeQueueSize >= 4) await encoder.flush();
    },
    async finish(count: number) {
      if (failure) throw failure;
      await encoder.flush();
      if (failure) throw failure;
      if (samples.length !== count) throw new Error('Missing encoded frame');
      const track = { samples, ...VIDEO_SIZE, fps: 30 };
      if (choice.format === 'mp4') {
        if (!description) throw new Error('Missing AVC configuration');
        return muxMp4(track, description);
      }
      return muxWebm(track, choice.config.codec === 'vp8' ? 'vp8' : 'vp9');
    },
    close() { if (encoder.state !== 'closed') encoder.close(); },
  };
}

export function frameSchedule({ format, duration, rate, seconds }: Pick<CaptureOptions, 'format' | 'duration' | 'rate' | 'seconds'>) {
  const fps = format === 'gif' ? 12 : 30;
  if (!(duration > 0 && duration <= 120 && rate >= 0.25 && rate <= 2)) throw new Error('duration');
  const count = format === 'png' ? 1 : Math.max(1, Math.ceil(duration * fps / rate - 1e-5));
  return { fps, count, ticks: TICKS_PER_SECOND / fps, start: format === 'png' ? seconds : 0 };
}

const yieldToUI = () => new Promise<void>(resolve => setTimeout(resolve, 0));

export async function captureTake(stage: StageCapture, options: CaptureOptions) {
  const { format, signal, rate, encoder, progress } = options;
  signal.throwIfAborted();
  const { count, ticks, start } = frameSchedule(options);
  const { width, height } = format === 'gif' ? GIF_SIZE : VIDEO_SIZE;
  const session = stage.begin(width, height, format === 'png' && options.transparent, format === 'png');
  let video: ReturnType<typeof videoWriter> | undefined;
  try {
    if (format === 'mp4' || format === 'webm') {
      if (!encoder || encoder.format !== format) throw new Error('Unsupported video codec');
      video = videoWriter(encoder);
    }
    const gif = format === 'gif' ? GIFEncoder() : null;
    const scratch = gif ? Object.assign(document.createElement('canvas'), { width, height }) : null;
    const context = scratch?.getContext('2d', { willReadFrequently: true });
    if (gif && !context) throw new Error('Canvas readback unavailable');
    // Start the cloth in motion so a raised knee does not trap a coat panel.
    // Stills get an additional quarter second at rest, as on a paused stage.
    for (let i = 0; i < 60; i++) {
      signal.throwIfAborted();
      const remaining = Math.max(0, (format === 'png' ? 29 : 59) - i);
      session.step(start - remaining * rate / TICKS_PER_SECOND);
      if (i % 8 === 7) await yieldToUI();
    }
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      if (i) for (let k = 1; k <= ticks; k++) session.step(start + ((i - 1) * ticks + k) * rate / TICKS_PER_SECOND);
      const canvas = session.render(start + i * ticks * rate / TICKS_PER_SECOND);
      if (format === 'png') {
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
          b => b ? resolve(b) : reject(new Error('PNG encoding failed')), 'image/png'));
        return new Uint8Array(await blob.arrayBuffer());
      }
      if (gif && context) {
        context.drawImage(canvas, 0, 0);
        const pixels = context.getImageData(0, 0, width, height).data;
        const { palette, indices, transparentIndex } = gifFramePalette(pixels, width);
        // GIF delays are integer centiseconds. Round boundaries, not intervals.
        const delay = 10 * (Math.round((i + 1) * 100 / 12) - Math.round(i * 100 / 12));
        gif.writeFrame(indices, width, height, { palette, delay, repeat: 0, dispose: 2,
          transparent: transparentIndex >= 0, transparentIndex: Math.max(0, transparentIndex) });
        if (gif.bytesView().length > MAX_CAPTURE_BYTES - 1) throw new Error('size');
      } else if (video) await video.frame(canvas, i);
      progress(i + 1, count);
      await yieldToUI();
    }
    signal.throwIfAborted();
    if (gif) { gif.finish(); return gif.bytes(); }
    return await video!.finish(count);
  } finally {
    video?.close();
    session.restore();
  }
}
