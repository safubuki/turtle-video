import { describe, expect, it, vi } from 'vitest';
import {
  createExportFrameInterpolationSession,
  type ExportFrameInterpolationCaptureInput,
  type ExportFrameInterpolationCompositeOverride,
} from '../flavors/standard/export/exportFrameInterpolationSession';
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
  lastDrawnSource?: unknown;
  getContext: () => {
    imageSmoothingEnabled: boolean;
    imageSmoothingQuality: string;
    drawImage: (source: unknown) => void;
  };
}

function createFakeCanvasFactory() {
  let seq = 0;
  const created: FakeCanvas[] = [];
  const createCanvas = (): HTMLCanvasElement => {
    seq += 1;
    const canvas: FakeCanvas = {
      id: `work-canvas-${seq}`,
      width: 0,
      height: 0,
      getContext: () => ({
        imageSmoothingEnabled: true,
        imageSmoothingQuality: 'high',
        drawImage: (source: unknown) => {
          canvas.lastDrawnSource = source;
        },
      }),
    };
    created.push(canvas);
    return canvas as unknown as HTMLCanvasElement;
  };
  return { createCanvas, created };
}

/** フレーム番号 → 画（id）を持つだけの ring */
function createFakeRing() {
  const frames = new Map<number, { id: string; width: number; height: number }>();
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
  output?: (input: FrameInterpolationInput) => unknown;
  stats?: Partial<FrameInterpolatorStats>;
  onInterpolate?: () => void;
} = {}) {
  const calls: FrameInterpolationInput[] = [];
  const defaultOutput = { id: 'interp-canvas', width: 640, height: 360 };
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
      return (options.output ? options.output(input) : defaultOutput) as HTMLCanvasElement | null;
    },
    poll: vi.fn(),
    getStats: () => ({ ...stats }),
    dispose,
  };
  const create = vi.fn((): CreateExportFrameInterpolatorResult => ({ ok: true, interpolator }));
  return { interpolator, calls, create, dispose, stats };
}

const fakeVideoSource = (tag: string, w = 640, h = 360) =>
  ({ tag, videoWidth: w, videoHeight: h }) as unknown as CanvasImageSource;

const singleCapture = (
  frameIndex: number,
  videoAdvanced: boolean,
  videoId = 'v1',
  sourceTag = `${videoId}-src-${frameIndex}`,
): ExportFrameInterpolationCaptureInput => ({
  frameIndex,
  renderTimeSec: frameIndex / FPS,
  tracks: [
    {
      videoId,
      videoAdvanced,
      hasValidPresentation: true,
      allowPending: true,
      source: fakeVideoSource(sourceTag),
      sourceWidth: 640,
      sourceHeight: 360,
    },
  ],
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
      compositeFrame: vi.fn(() => true),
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
      compositeFrame: vi.fn(() => true),
      createInterpolator: () => ({ ok: false, reason: 'webgl2-unavailable' }),
    });
    expect(result).toEqual({ ok: false, reason: 'webgl2-unavailable', detail: undefined });
  });

  it('止まったコマを保留し、次に進んだコマで素の動画フレームを補間して本来の時刻で再合成・差し替えする', () => {
    const fake = createFakeInterpolator();
    const { createCanvas } = createFakeCanvasFactory();
    const compositeCalls: Array<{
      renderTimeSec: number;
      overrides: Map<string, ExportFrameInterpolationCompositeOverride>;
    }> = [];
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 5)],
      totalDuration: 5,
      compositeFrame: (_canvas, renderTimeSec, overrides) => {
        compositeCalls.push({ renderTimeSec, overrides: new Map(overrides) });
        return true;
      },
      createInterpolator: fake.create,
      createCanvas,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring, replaced } = createFakeRing();

    ring.store(0, {} as HTMLCanvasElement);
    expect(session.onCapture(singleCapture(0, true), ring)).toBe(0);
    ring.store(1, {} as HTMLCanvasElement);
    expect(session.onCapture(singleCapture(1, false), ring)).toBeNull();
    expect(fake.calls).toHaveLength(0);
    ring.store(2, {} as HTMLCanvasElement);
    expect(session.onCapture(singleCapture(2, true), ring)).toBe(2);

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({ prevKey: 'v1:0', nextKey: 'v1:2', phase: 0.5 });
    // 素の動画フレーム補間では real === prev を渡して高速パスを使う
    expect(fake.calls[0].real).toBe(fake.calls[0].prev);
    expect(compositeCalls).toHaveLength(1);
    expect(compositeCalls[0].renderTimeSec).toBeCloseTo(1 / FPS, 9);
    expect(compositeCalls[0].overrides.get('v1')?.source).toMatchObject({ id: 'interp-canvas' });
    expect(replaced.has(1)).toBe(true);

    const { summary, publishThrough } = session.finish();
    expect(publishThrough).toBe(2);
    expect(summary).toMatchObject({
      plannedFrames: 1,
      interpolatedFrames: 1,
      failedFrames: 0,
      skippedInTransitions: 0,
      disabledReason: null,
    });
    session.dispose();
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('フェードイン／フェードアウト区間でもスキップせず素の動画フレームを補間して再合成する', () => {
    const fake = createFakeInterpolator();
    const { createCanvas } = createFakeCanvasFactory();
    const compositeTimes: number[] = [];
    // 先頭 1 秒フェードイン + 末尾 1 秒フェードアウト
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 5, { fadeIn: true, fadeInDuration: 1, fadeOut: true, fadeOutDuration: 1 } as Partial<MediaItem>)],
      totalDuration: 5,
      compositeFrame: (_canvas, renderTimeSec) => {
        compositeTimes.push(renderTimeSec);
        return true;
      },
      createInterpolator: fake.create,
      createCanvas,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring, replaced } = createFakeRing();

    for (let i = 0; i <= 4; i++) {
      ring.store(i, {} as HTMLCanvasElement);
      const pub = session.onCapture(singleCapture(i, i % 2 === 0), ring);
      if (i % 2 === 1) expect(pub).toBeNull();
      else expect(pub).toBe(i);
    }

    expect(fake.calls).toHaveLength(2);
    expect(compositeTimes).toEqual([1 / FPS, 3 / FPS]);
    expect(replaced.has(1)).toBe(true);
    expect(replaced.has(3)).toBe(true);
    expect(session.finish().summary).toMatchObject({
      interpolatedFrames: 2,
      skippedInTransitions: 0,
    });
  });

  it('ディゾルブ中の 2 本の動画が同時に止まっても、1 本目の WebGL 出力を退避してから 2 本目を補間し両方渡して再合成する', () => {
    const fake = createFakeInterpolator({
      output: (input) => ({ id: `interp-${input.prevKey}->${input.nextKey}`, width: 640, height: 360 }),
    });
    const { createCanvas } = createFakeCanvasFactory();
    const compositeLog: Array<{
      renderTimeSec: number;
      v1: unknown;
      v2: unknown;
    }> = [];
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [
        videoItem('v1', 3, { transitionToNext: { type: 'dissolve', duration: 1 } }),
        videoItem('v2', 3),
      ],
      totalDuration: 5,
      compositeFrame: (_canvas, renderTimeSec, overrides) => {
        compositeLog.push({
          renderTimeSec,
          v1: overrides.get('v1')?.source,
          v2: overrides.get('v2')?.source,
        });
        return true;
      },
      createInterpolator: fake.create,
      createCanvas,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring, replaced } = createFakeRing();

    const both = (frameIndex: number, aAdv: boolean, bAdv: boolean): ExportFrameInterpolationCaptureInput => ({
      frameIndex,
      renderTimeSec: frameIndex / FPS,
      tracks: [
        {
          videoId: 'v1',
          videoAdvanced: aAdv,
          hasValidPresentation: true,
          allowPending: true,
          source: fakeVideoSource(`v1-${frameIndex}`),
          sourceWidth: 640,
          sourceHeight: 360,
        },
        {
          videoId: 'v2',
          videoAdvanced: bAdv,
          hasValidPresentation: true,
          allowPending: true,
          source: fakeVideoSource(`v2-${frameIndex}`),
          sourceWidth: 640,
          sourceHeight: 360,
        },
      ],
    });

    ring.store(0, {} as HTMLCanvasElement);
    expect(session.onCapture(both(0, true, true), ring)).toBe(0);
    ring.store(1, {} as HTMLCanvasElement);
    expect(session.onCapture(both(1, false, false), ring)).toBeNull();
    ring.store(2, {} as HTMLCanvasElement);
    expect(session.onCapture(both(2, true, true), ring)).toBe(2);

    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]).toMatchObject({ prevKey: 'v1:0', nextKey: 'v1:2', phase: 0.5 });
    expect(fake.calls[1]).toMatchObject({ prevKey: 'v2:0', nextKey: 'v2:2', phase: 0.5 });
    expect(compositeLog).toHaveLength(1);
    expect(compositeLog[0].renderTimeSec).toBeCloseTo(1 / FPS, 9);
    // 1 本目（v1）は退避キャンバスへコピーされ、2 本目（v2）の WebGL 出力と別オブジェクトで渡される
    expect((compositeLog[0].v1 as FakeCanvas).lastDrawnSource).toMatchObject({ id: 'interp-v1:0->v1:2' });
    expect(compositeLog[0].v2).toMatchObject({ id: 'interp-v2:0->v2:2' });
    expect(replaced.has(1)).toBe(true);
  });

  it('異解像度で WebGL 出力キャンバスが有効サイズより大きいとき、有効サイズぶんだけ切り出して compositeFrame へ渡す', () => {
    // 出力キャンバスが 640x640（拡大済み）で、対象トラックの作業サイズが 640x360 の状況を模擬
    const fake = createFakeInterpolator({
      output: () => ({ id: 'oversized-webgl-canvas', width: 640, height: 640 }),
    });
    const { createCanvas } = createFakeCanvasFactory();
    const receivedOverrides: ExportFrameInterpolationCompositeOverride[] = [];
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 5)],
      totalDuration: 5,
      compositeFrame: (_canvas, _t, overrides) => {
        const ov = overrides.get('v1');
        if (ov) receivedOverrides.push(ov);
        return true;
      },
      createInterpolator: fake.create,
      createCanvas,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring, replaced } = createFakeRing();

    [0, 1, 2].forEach((i) => ring.store(i, {} as HTMLCanvasElement));
    session.onCapture(singleCapture(0, true), ring);
    session.onCapture(singleCapture(1, false), ring);
    expect(session.onCapture(singleCapture(2, true), ring)).toBe(2);

    expect(receivedOverrides).toHaveLength(1);
    const cropped = receivedOverrides[0].source as unknown as FakeCanvas;
    expect(cropped.width).toBe(640);
    expect(cropped.height).toBe(360);
    expect(cropped.lastDrawnSource).toMatchObject({ id: 'oversized-webgl-canvas' });
    expect(replaced.has(1)).toBe(true);
  });

  it('補間に失敗したコマは実コマのまま公開する（ring を差し替えない）', () => {
    const fake = createFakeInterpolator({ output: () => null });
    const { createCanvas } = createFakeCanvasFactory();
    const compositeFrame = vi.fn(() => true);
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 5)],
      totalDuration: 5,
      compositeFrame,
      createInterpolator: fake.create,
      createCanvas,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring, replaced } = createFakeRing();
    [0, 1, 2].forEach((i) => ring.store(i, {} as HTMLCanvasElement));
    session.onCapture(singleCapture(0, true), ring);
    session.onCapture(singleCapture(1, false), ring);
    expect(session.onCapture(singleCapture(2, true), ring)).toBe(2);
    expect(compositeFrame).not.toHaveBeenCalled();
    expect(replaced.size).toBe(0);
    expect(session.finish().summary).toMatchObject({ interpolatedFrames: 0, failedFrames: 1 });
  });

  it('補間の CPU 時間が長すぎるときは残りを補間せず、以後は止まったコマも即公開する', () => {
    let clock = 0;
    const fake = createFakeInterpolator({ onInterpolate: () => { clock += 40; } });
    const { createCanvas } = createFakeCanvasFactory();
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 30)],
      totalDuration: 30,
      compositeFrame: () => true,
      createInterpolator: fake.create,
      createCanvas,
      now: () => clock,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring } = createFakeRing();
    let frame = 0;
    ring.store(frame, {} as HTMLCanvasElement);
    session.onCapture(singleCapture(frame, true), ring);
    for (let pair = 0; pair < 30; pair++) {
      frame += 1;
      ring.store(frame, {} as HTMLCanvasElement);
      session.onCapture(singleCapture(frame, false), ring);
      frame += 1;
      ring.store(frame, {} as HTMLCanvasElement);
      expect(session.onCapture(singleCapture(frame, true), ring)).toBe(frame);
    }
    frame += 1;
    ring.store(frame, {} as HTMLCanvasElement);
    expect(session.onCapture(singleCapture(frame, false), ring)).toBe(frame);
    const { summary } = session.finish();
    expect(summary.disabledReason).toBe('cpu-slow');
    expect(summary.interpolatedFrames).toBeLessThan(30);
    expect(summary.averageCpuMs).toBe(40);
  });

  it('GPU のコンテキストを失ったら残りは補間しない', () => {
    const fake = createFakeInterpolator({ output: () => null, stats: { contextLost: true } });
    const { createCanvas } = createFakeCanvasFactory();
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 5)],
      totalDuration: 5,
      compositeFrame: () => true,
      createInterpolator: fake.create,
      createCanvas,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring } = createFakeRing();
    [0, 1, 2, 3].forEach((i) => ring.store(i, {} as HTMLCanvasElement));
    session.onCapture(singleCapture(0, true), ring);
    session.onCapture(singleCapture(1, false), ring);
    expect(session.onCapture(singleCapture(2, true), ring)).toBe(2);
    expect(session.onCapture(singleCapture(3, false), ring)).toBe(3);
    expect(session.finish().summary).toMatchObject({ disabledReason: 'context-lost', disabledAtFrame: 2 });
  });

  it('小さな 1 コマ飛びが起きても欠落スロットを本来の 60fps 時刻で補間・再合成してリングへ補完する', () => {
    const fake = createFakeInterpolator();
    const { createCanvas } = createFakeCanvasFactory();
    const compositeTimes: number[] = [];
    const created = createExportFrameInterpolationSession({
      width: 640,
      height: 360,
      fps: FPS,
      mediaItems: [videoItem('v1', 5)],
      totalDuration: 5,
      compositeFrame: (_canvas, renderTimeSec) => {
        compositeTimes.push(renderTimeSec);
        return true;
      },
      resolveFrameRenderTimeSec: (idx) => idx / FPS + 0.0005,
      createInterpolator: fake.create,
      createCanvas,
    });
    if (!created.ok) throw new Error('session not created');
    const { session } = created;
    const { ring, frames, replaced } = createFakeRing();

    ring.store(10, {} as HTMLCanvasElement);
    expect(session.onCapture(singleCapture(10, true), ring)).toBe(10);
    ring.store(11, {} as HTMLCanvasElement);
    expect(session.onCapture(singleCapture(11, false), ring)).toBeNull();
    // フレーム 12 が描画飛びで ring へ入らず、13 で動画が進んだ
    ring.store(13, {} as HTMLCanvasElement);
    expect(session.onCapture(singleCapture(13, true), ring)).toBe(13);

    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]).toMatchObject({ prevKey: 'v1:10', nextKey: 'v1:13' });
    expect(fake.calls[0].phase).toBeCloseTo(1 / 3, 9);
    expect(fake.calls[1]).toMatchObject({ prevKey: 'v1:10', nextKey: 'v1:13' });
    expect(fake.calls[1].phase).toBeCloseTo(2 / 3, 9);
    // 11 は通常どおり replace、欠落していた 12 は store でリングへ登録される
    expect(replaced.has(11)).toBe(true);
    expect(frames.has(12)).toBe(true);
    expect(compositeTimes).toHaveLength(2);
    expect(compositeTimes[0]).toBeCloseTo(11 / FPS, 9);
    expect(compositeTimes[1]).toBeCloseTo(12 / FPS + 0.0005, 9);
    expect(session.finish().summary).toMatchObject({
      plannedFrames: 2,
      interpolatedFrames: 2,
      failedFrames: 0,
      recoveredGapFrames: 1,
    });
  });
});
