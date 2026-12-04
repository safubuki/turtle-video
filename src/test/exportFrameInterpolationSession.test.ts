import { describe, expect, it, vi } from 'vitest';
import { createExportFrameInterpolationSession } from '../flavors/standard/export/exportFrameInterpolationSession';
import type {
  CreateExportFrameInterpolatorResult,
  ExportFrameInterpolator,
  FrameInterpolationInput,
  FrameInterpolatorStats,
} from '../flavors/standard/export/exportFrameInterpolator';
import type { ExportFrameSnapshotRing } from '../utils/exportFrameSnapshot';
import type { MediaItem } from '../types';

const FPS = 60;

const videoItem = (id: string, duration: number, extra: Partial<MediaItem> = {}): MediaItem => ({
  id,
  type: 'video',
  duration,
  transitionToNext: null,
  ...extra,
} as unknown as MediaItem);

interface FakeCanvas {
  id: string;
  width: number;
  height: number;
}

/** フレーム番号 → 画（id）を持つだけの ring */
function createFakeRing() {
  const frames = new Map<number, FakeCanvas>();
  const replaced = new Map<number, unknown>();
  const ring: ExportFrameSnapshotRing = {
    size: 8,
    store: (frameIndex) => {
      frames.set(frameIndex, { id: `real-${frameIndex}`, width: 640, height: 360 });
      return true;
    },
    get: (frameIndex) => (frames.get(frameIndex) as unknown as HTMLCanvasElement) ?? null,
    replace: (frameIndex, source) => {
      if (!frames.has(frameIndex)) return false;
      replaced.set(frameIndex, source);
      return true;
    },
    clear: () => frames.clear(),
    release: () => frames.clear(),
  };
  return { ring, frames, replaced };
}

function createFakeInterpolator(options: {
  output?: () => unknown;
  stats?: Partial<FrameInterpolatorStats>;
  onInterpolate?: () => void;
} = {}) {
  const calls: FrameInterpolationInput[] = [];
  const output = { id: 'interp-canvas', width: 640, height: 360 };
  const stats: FrameInterpolatorStats = {
    processedFrames: 0,
    confidenceSamples: 0,
    gatedFrames: 0,
    averageConfidence: null,
    minConfidence: null,
    riskGatedFrames: 0,
    lastConfidence: null,
    lastRisk: null,
    gpuLatencySamples: 0,
    averageGpuLatencyMs: null,
    contextLost: false,
    ...options.stats,
  };
  const dispose = vi.fn();
  const interpolator: ExportFrameInterpolator = {
    width: 640,
    height: 360,
    interpolate: (input) => {
      calls.push(input);
      options.onInterpolate?.();
      return (options.output ? options.output() : output) as HTMLCanvasElement | null;
    },
    poll: vi.fn(),
    getStats: () => ({ ...stats }),
    dispose,
  };
  const create = vi.fn((): CreateExportFrameInterpolatorResult => ({ ok: true, interpolator }));
  return { interpolator, calls, create, dispose, stats };
}

const capture = (frameIndex: number, videoAdvanced: boolean, segmentKey = 'v1|') => ({
  frameIndex,
  videoAdvanced,
  eligible: true,
  segmentKey,
});

describe('createExportFrameInterpolationSession', () => {
  it('動画が無いタイムラインでは作らない', () => {
    const fake = createFakeInterpolator();
    const result = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [{ id: 'img', type: 'image', duration: 3 } as unknown as MediaItem],
      totalDuration: 3,
      createInterpolator: fake.create,
    });
    expect(result).toEqual({ ok: false, reason: 'no-video' });
    expect(fake.create).not.toHaveBeenCalled();
  });

  it('GPU の補間器が使えないときは理由を返す（書き出しは補間なしで続ける）', () => {
    const result = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 5)],
      totalDuration: 5,
      createInterpolator: () => ({ ok: false, reason: 'webgl2-unavailable' }),
    });
    expect(result).toEqual({ ok: false, reason: 'webgl2-unavailable', detail: undefined });
  });

  it('止まったコマを保留し、次に進んだコマで前後の実コマから補間して ring を差し替えてから公開する', () => {
    const fake = createFakeInterpolator();
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 5)],
      totalDuration: 5,
      createInterpolator: fake.create,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring, replaced } = createFakeRing();

    ring.store(0, {} as HTMLCanvasElement);
    expect(session.onCapture(capture(0, true), ring)).toBe(0);
    ring.store(1, {} as HTMLCanvasElement);
    expect(session.onCapture(capture(1, false), ring)).toBeNull();
    expect(fake.calls).toHaveLength(0);
    ring.store(2, {} as HTMLCanvasElement);
    expect(session.onCapture(capture(2, true), ring)).toBe(2);

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({ prevKey: 0, nextKey: 2, phase: 0.5 });
    expect((fake.calls[0].prev as unknown as FakeCanvas).id).toBe('real-0');
    expect((fake.calls[0].next as unknown as FakeCanvas).id).toBe('real-2');
    expect((fake.calls[0].real as unknown as FakeCanvas).id).toBe('real-1');
    expect(replaced.get(1)).toMatchObject({ id: 'interp-canvas' });

    const { summary, publishThrough } = session.finish();
    expect(publishThrough).toBe(2);
    expect(summary).toMatchObject({
      plannedFrames: 1,
      interpolatedFrames: 1,
      failedFrames: 0,
      disabledReason: null,
    });
    session.dispose();
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('フェード区間のコマは補間しない（実コマのまま即公開）', () => {
    const fake = createFakeInterpolator();
    // 先頭 1 秒がフェードイン（60fps で 0〜59 コマ）
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 5, { fadeIn: true, fadeInDuration: 1 } as Partial<MediaItem>)],
      totalDuration: 5,
      createInterpolator: fake.create,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring } = createFakeRing();
    for (let i = 0; i < 6; i++) {
      ring.store(i, {} as HTMLCanvasElement);
      expect(session.onCapture(capture(i, i % 2 === 0), ring)).toBe(i);
    }
    expect(fake.calls).toHaveLength(0);
    // フェードの後は補間する
    ring.store(70, {} as HTMLCanvasElement);
    session.onCapture(capture(70, true), ring);
    ring.store(71, {} as HTMLCanvasElement);
    expect(session.onCapture(capture(71, false), ring)).toBeNull();
    ring.store(72, {} as HTMLCanvasElement);
    expect(session.onCapture(capture(72, true), ring)).toBe(72);
    expect(fake.calls).toHaveLength(1);
    expect(session.finish().summary.skippedInTransitions).toBe(6);
  });

  it('補間に失敗したコマは実コマのまま公開する（ring を差し替えない）', () => {
    const fake = createFakeInterpolator({ output: () => null });
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 5)],
      totalDuration: 5,
      createInterpolator: fake.create,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring, replaced } = createFakeRing();
    [0, 1, 2].forEach((i) => ring.store(i, {} as HTMLCanvasElement));
    session.onCapture(capture(0, true), ring);
    session.onCapture(capture(1, false), ring);
    expect(session.onCapture(capture(2, true), ring)).toBe(2);
    expect(replaced.size).toBe(0);
    expect(session.finish().summary).toMatchObject({ interpolatedFrames: 0, failedFrames: 1 });
  });

  it('補間の CPU 時間が長すぎるときは残りを補間せず、以後は止まったコマも即公開する', () => {
    let clock = 0;
    const fake = createFakeInterpolator({ onInterpolate: () => { clock += 40; } });
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 30)],
      totalDuration: 30,
      createInterpolator: fake.create,
      now: () => clock,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring } = createFakeRing();
    let frame = 0;
    ring.store(frame, {} as HTMLCanvasElement);
    session.onCapture(capture(frame, true), ring);
    for (let pair = 0; pair < 30; pair++) {
      frame += 1;
      ring.store(frame, {} as HTMLCanvasElement);
      session.onCapture(capture(frame, false), ring);
      frame += 1;
      ring.store(frame, {} as HTMLCanvasElement);
      expect(session.onCapture(capture(frame, true), ring)).toBe(frame);
    }
    frame += 1;
    ring.store(frame, {} as HTMLCanvasElement);
    expect(session.onCapture(capture(frame, false), ring)).toBe(frame);
    const { summary } = session.finish();
    expect(summary.disabledReason).toBe('cpu-slow');
    expect(summary.interpolatedFrames).toBeLessThan(30);
    expect(summary.averageCpuMs).toBe(40);
  });

  it('GPU のコンテキストを失ったら残りは補間しない', () => {
    const fake = createFakeInterpolator({ output: () => null, stats: { contextLost: true } });
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 5)],
      totalDuration: 5,
      createInterpolator: fake.create,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring } = createFakeRing();
    [0, 1, 2, 3].forEach((i) => ring.store(i, {} as HTMLCanvasElement));
    session.onCapture(capture(0, true), ring);
    session.onCapture(capture(1, false), ring);
    expect(session.onCapture(capture(2, true), ring)).toBe(2);
    expect(session.onCapture(capture(3, false), ring)).toBe(3);
    expect(session.finish().summary).toMatchObject({ disabledReason: 'context-lost', disabledAtFrame: 2 });
  });
});
