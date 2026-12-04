import { describe, expect, it } from 'vitest';
import {
  createExportInterpolationScheduler,
  EXPORT_INTERPOLATION_GUARD_MIN_SAMPLES,
  EXPORT_INTERPOLATION_MAX_AVG_CPU_MS,
  EXPORT_INTERPOLATION_MAX_AVG_GPU_LATENCY_MS,
  EXPORT_INTERPOLATION_MAX_RUN,
  EXPORT_INTERPOLATION_SNAPSHOT_RING_SIZE,
  isExportFrameInRanges,
  resolveExportInterpolationGuard,
  type ExportInterpolationCapture,
} from '../flavors/standard/export/exportFrameInterpolationPlan';

const capture = (
  frameIndex: number,
  videoAdvanced: boolean,
  overrides: Partial<ExportInterpolationCapture> = {},
): ExportInterpolationCapture => ({
  frameIndex,
  videoAdvanced,
  eligible: true,
  segmentKey: 'video-1|',
  ...overrides,
});

describe('createExportInterpolationScheduler', () => {
  it('30fps 素材（進む・止まるの交互）は止まったコマを保留し、次に進んだコマで真ん中（0.5）の補間を指示する', () => {
    const scheduler = createExportInterpolationScheduler();
    expect(scheduler.onCapture(capture(0, true))).toEqual({ publishThrough: 0, job: null });
    // 動画が進まなかったコマは公開を保留する
    expect(scheduler.onCapture(capture(1, false))).toEqual({ publishThrough: null, job: null });
    expect(scheduler.onCapture(capture(2, true))).toEqual({
      publishThrough: 2,
      job: { prevIndex: 0, nextIndex: 2, targets: [{ frameIndex: 1, phase: 0.5 }] },
    });
    expect(scheduler.onCapture(capture(3, false))).toEqual({ publishThrough: null, job: null });
    expect(scheduler.onCapture(capture(4, true)).job).toEqual({
      prevIndex: 2,
      nextIndex: 4,
      targets: [{ frameIndex: 3, phase: 0.5 }],
    });
    expect(scheduler.getStats()).toEqual({
      plannedFrames: 2,
      releasedWithoutInterpolation: 0,
      runOverflowCount: 0,
    });
  });

  it('止まったコマが 2 つ続く（24/25fps 素材）ときは 1/3・2/3 の位置で補間する', () => {
    const scheduler = createExportInterpolationScheduler();
    scheduler.onCapture(capture(10, true));
    scheduler.onCapture(capture(11, false));
    scheduler.onCapture(capture(12, false));
    const step = scheduler.onCapture(capture(13, true));
    expect(step.publishThrough).toBe(13);
    expect(step.job?.targets.map((t) => t.frameIndex)).toEqual([11, 12]);
    expect(step.job?.targets[0].phase).toBeCloseTo(1 / 3, 9);
    expect(step.job?.targets[1].phase).toBeCloseTo(2 / 3, 9);
  });

  it('動画が進んだコマ・最初のコマは保留しない（補間の前のコマが無い）', () => {
    const scheduler = createExportInterpolationScheduler();
    // 最初のコマが重複扱いでも、前のコマが無いので即公開
    expect(scheduler.onCapture(capture(0, false)).publishThrough).toBe(0);
    expect(scheduler.onCapture(capture(1, false)).publishThrough).toBe(1);
    expect(scheduler.onCapture(capture(2, true)).publishThrough).toBe(2);
    expect(scheduler.onCapture(capture(3, true)).publishThrough).toBe(3);
  });

  it(`止まったコマが ${EXPORT_INTERPOLATION_MAX_RUN} を超えて続く（静止・低 fps）ときは補間せず、保留分をそのまま公開する`, () => {
    const scheduler = createExportInterpolationScheduler();
    scheduler.onCapture(capture(0, true));
    for (let i = 1; i <= EXPORT_INTERPOLATION_MAX_RUN; i++) {
      expect(scheduler.onCapture(capture(i, false)).publishThrough).toBeNull();
    }
    const overflow = scheduler.onCapture(capture(EXPORT_INTERPOLATION_MAX_RUN + 1, false));
    expect(overflow).toEqual({ publishThrough: EXPORT_INTERPOLATION_MAX_RUN + 1, job: null });
    // 以後の止まったコマも、次に進むまで保留しない
    expect(scheduler.onCapture(capture(EXPORT_INTERPOLATION_MAX_RUN + 2, false)).publishThrough)
      .toBe(EXPORT_INTERPOLATION_MAX_RUN + 2);
    // 進んだコマで補間指示は出ない（前のコマとの間が長すぎる）
    expect(scheduler.onCapture(capture(EXPORT_INTERPOLATION_MAX_RUN + 3, true)).job).toBeNull();
    expect(scheduler.getStats()).toMatchObject({
      plannedFrames: 0,
      releasedWithoutInterpolation: EXPORT_INTERPOLATION_MAX_RUN,
      runOverflowCount: 1,
    });
  });

  it('クリップが切り替わった（カット）ときは前のクリップと補間しない', () => {
    const scheduler = createExportInterpolationScheduler();
    scheduler.onCapture(capture(0, true));
    scheduler.onCapture(capture(1, false));
    const cut = scheduler.onCapture(capture(2, true, { segmentKey: 'video-2|' }));
    expect(cut).toEqual({ publishThrough: 2, job: null });
    expect(scheduler.getStats().releasedWithoutInterpolation).toBe(1);
    // 新しいクリップの中では補間できる
    scheduler.onCapture(capture(3, false, { segmentKey: 'video-2|' }));
    expect(scheduler.onCapture(capture(4, true, { segmentKey: 'video-2|' })).job?.prevIndex).toBe(2);
  });

  it('コマ飛び（描画が追いつかず番号が飛んだ）では補間しない', () => {
    const scheduler = createExportInterpolationScheduler();
    scheduler.onCapture(capture(0, true));
    scheduler.onCapture(capture(1, false));
    expect(scheduler.onCapture(capture(3, true))).toEqual({ publishThrough: 3, job: null });
    // 飛んだ先のコマは次の補間の前のコマになる
    scheduler.onCapture(capture(4, false));
    expect(scheduler.onCapture(capture(5, true)).job?.prevIndex).toBe(3);
  });

  it('補間の対象外（フェード・ディゾルブ・終端など）のコマが来たら保留分を公開し、前のコマも捨てる', () => {
    const scheduler = createExportInterpolationScheduler();
    scheduler.onCapture(capture(0, true));
    scheduler.onCapture(capture(1, false));
    expect(scheduler.onCapture(capture(2, true, { eligible: false }))).toEqual({ publishThrough: 2, job: null });
    // 対象外のコマは前のコマにならない
    expect(scheduler.onCapture(capture(3, false)).publishThrough).toBe(3);
  });

  it('flush は保留分を補間せずに公開し、最後に確定したコマ番号を返す', () => {
    const scheduler = createExportInterpolationScheduler();
    expect(scheduler.flush()).toBeNull();
    scheduler.onCapture(capture(5, true));
    scheduler.onCapture(capture(6, false));
    expect(scheduler.flush()).toBe(6);
    expect(scheduler.getStats().releasedWithoutInterpolation).toBe(1);
    // flush 後は前のコマを持たない
    expect(scheduler.onCapture(capture(7, false)).publishThrough).toBe(7);
    scheduler.reset();
    expect(scheduler.getStats()).toEqual({ plannedFrames: 0, releasedWithoutInterpolation: 0, runOverflowCount: 0 });
  });

  it('スナップショットは前後のコマ + 保留の最大数 + 取り込み遅れの余裕を持つ', () => {
    expect(EXPORT_INTERPOLATION_SNAPSHOT_RING_SIZE).toBeGreaterThanOrEqual(EXPORT_INTERPOLATION_MAX_RUN + 2 + 2);
  });
});

describe('isExportFrameInRanges', () => {
  it('両端を含む', () => {
    const ranges = [{ startFrame: 10, endFrame: 12 }, { startFrame: 30, endFrame: 30 }];
    expect(isExportFrameInRanges(9, ranges)).toBe(false);
    expect(isExportFrameInRanges(10, ranges)).toBe(true);
    expect(isExportFrameInRanges(12, ranges)).toBe(true);
    expect(isExportFrameInRanges(13, ranges)).toBe(false);
    expect(isExportFrameInRanges(30, ranges)).toBe(true);
    expect(isExportFrameInRanges(0, [])).toBe(false);
  });
});

describe('resolveExportInterpolationGuard', () => {
  const enough = EXPORT_INTERPOLATION_GUARD_MIN_SAMPLES;
  it('件数が少ないうちは判定しない', () => {
    expect(resolveExportInterpolationGuard({
      cpuSamples: enough - 1,
      averageCpuMs: 100,
      gpuLatencySamples: enough - 1,
      averageGpuLatencyMs: 1000,
    })).toBeNull();
  });

  it('CPU 時間・GPU の遅れの平均が上限を超えたら止める', () => {
    expect(resolveExportInterpolationGuard({
      cpuSamples: enough,
      averageCpuMs: EXPORT_INTERPOLATION_MAX_AVG_CPU_MS + 0.1,
      gpuLatencySamples: 0,
      averageGpuLatencyMs: null,
    })).toBe('cpu-slow');
    expect(resolveExportInterpolationGuard({
      cpuSamples: enough,
      averageCpuMs: 1,
      gpuLatencySamples: enough,
      averageGpuLatencyMs: EXPORT_INTERPOLATION_MAX_AVG_GPU_LATENCY_MS + 1,
    })).toBe('gpu-slow');
    expect(resolveExportInterpolationGuard({
      cpuSamples: enough,
      averageCpuMs: 1,
      gpuLatencySamples: enough,
      averageGpuLatencyMs: 20,
    })).toBeNull();
  });
});
