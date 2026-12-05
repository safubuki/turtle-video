import { describe, expect, it } from 'vitest';
import {
  createExportInterpolationScheduler,
  createExportMultiTrackInterpolationScheduler,
  EXPORT_INTERPOLATION_GUARD_MIN_SAMPLES,
  EXPORT_INTERPOLATION_MAX_AVG_CPU_MS,
  EXPORT_INTERPOLATION_MAX_AVG_GPU_LATENCY_MS,
  EXPORT_INTERPOLATION_MAX_RUN,
  EXPORT_INTERPOLATION_SNAPSHOT_RING_SIZE,
  EXPORT_INTERPOLATION_SOURCE_RING_SIZE,
  isExportFrameInRanges,
  resolveExportInterpolationGuard,
  type ExportInterpolationCapture,
  type ExportInterpolationTrackCapture,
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

const track = (
  videoId: string,
  videoAdvanced: boolean,
  overrides: Partial<ExportInterpolationTrackCapture> = {},
): ExportInterpolationTrackCapture => ({
  videoId,
  videoAdvanced,
  storedSourceFrame: videoAdvanced,
  allowPending: true,
  canResolvePending: true,
  ...overrides,
});

describe('createExportMultiTrackInterpolationScheduler', () => {
  it('ディゾルブ中に 2 本の 30fps 動画が交互にコマを進める場合も、それぞれ独立に補間して途切れず公開する', () => {
    const scheduler = createExportMultiTrackInterpolationScheduler();

    // f=9: 通常区間（動画 A のみ）
    expect(scheduler.onCapture({ frameIndex: 9, tracks: [track('A', true)] })).toEqual({
      publishThrough: 9,
      readyToRecomposite: [],
    });

    // f=10: ディゾルブ開始（A 止まり・B 初登場で進む）→ A 待ちなので公開保留
    expect(scheduler.onCapture({
      frameIndex: 10,
      tracks: [track('A', false), track('B', true)],
    })).toEqual({
      publishThrough: null,
      readyToRecomposite: [],
    });

    // f=11: A が進み（f=10 の A が確定！）・B は止まる（f=11 は B 待ちで保留）
    const step11 = scheduler.onCapture({
      frameIndex: 11,
      tracks: [track('A', true), track('B', false)],
    });
    expect(step11.publishThrough).toBe(10);
    expect(step11.readyToRecomposite).toEqual([
      {
        frameIndex: 10,
        needsInterpolation: true,
        tracks: [
          { kind: 'interpolate', videoId: 'A', prevFrameIndex: 9, nextFrameIndex: 11, phase: 0.5 },
          { kind: 'real', videoId: 'B', sourceFrameIndex: 10 },
        ],
      },
    ]);

    // f=12: A は止まり・B が進む（f=11 の B が確定！ f=11 が公開される）
    const step12 = scheduler.onCapture({
      frameIndex: 12,
      tracks: [track('A', false), track('B', true)],
    });
    expect(step12.publishThrough).toBe(11);
    expect(step12.readyToRecomposite).toEqual([
      {
        frameIndex: 11,
        needsInterpolation: true,
        tracks: [
          { kind: 'real', videoId: 'A', sourceFrameIndex: 11 },
          { kind: 'interpolate', videoId: 'B', prevFrameIndex: 10, nextFrameIndex: 12, phase: 0.5 },
        ],
      },
    ]);

    // f=13: ディゾルブ終了（A が画面から消え、B のみ通常区間へ継続）
    // f=12 で保留していた A は解放され、B はそのまま補間継続する
    const step13 = scheduler.onCapture({
      frameIndex: 13,
      tracks: [track('B', false)],
    });
    expect(step13.publishThrough).toBe(12);
    expect(step13.readyToRecomposite).toEqual([]);
    expect(scheduler.getStats().releasedWithoutInterpolation).toBe(1);

    // f=14: B が進む → ディゾルブ終了後も B は途切れず補間される
    const step14 = scheduler.onCapture({
      frameIndex: 14,
      tracks: [track('B', true)],
    });
    expect(step14.publishThrough).toBe(14);
    expect(step14.readyToRecomposite).toEqual([
      {
        frameIndex: 13,
        needsInterpolation: true,
        tracks: [{ kind: 'interpolate', videoId: 'B', prevFrameIndex: 12, nextFrameIndex: 14, phase: 0.5 }],
      },
    ]);
  });

  it('2 本の動画が同じフレームで同時に止まっても、両方揃った時点で 2 本とも補間対象として解決する', () => {
    const scheduler = createExportMultiTrackInterpolationScheduler();
    scheduler.onCapture({ frameIndex: 0, tracks: [track('A', true), track('B', true)] });
    expect(scheduler.onCapture({
      frameIndex: 1,
      tracks: [track('A', false), track('B', false)],
    }).publishThrough).toBeNull();
    // f=2 で A だけ進んでも B 待ちのため f=1 はまだ保留
    expect(scheduler.onCapture({
      frameIndex: 2,
      tracks: [track('A', true), track('B', false)],
    }).publishThrough).toBeNull();
    // f=3 で B が進むと f=1（A:0.5, B:1/3）と f=2（A:real(2), B:2/3）が一気に解決される
    const step3 = scheduler.onCapture({
      frameIndex: 3,
      tracks: [track('A', true), track('B', true)],
    });
    expect(step3.publishThrough).toBe(3);
    expect(step3.readyToRecomposite).toHaveLength(2);
    expect(step3.readyToRecomposite[0]).toMatchObject({
      frameIndex: 1,
      tracks: [
        { kind: 'interpolate', videoId: 'A', prevFrameIndex: 0, nextFrameIndex: 2, phase: 0.5 },
        { kind: 'interpolate', videoId: 'B', prevFrameIndex: 0, nextFrameIndex: 3 },
      ],
    });
    const b1 = step3.readyToRecomposite[0].tracks[1];
    expect(b1.kind === 'interpolate' && b1.phase).toBeCloseTo(1 / 3, 9);
    const b2 = step3.readyToRecomposite[1].tracks[1];
    expect(step3.readyToRecomposite[1].tracks[0]).toEqual({ kind: 'real', videoId: 'A', sourceFrameIndex: 2 });
    expect(b2.kind === 'interpolate' && b2.phase).toBeCloseTo(2 / 3, 9);
  });

  it('片方のトラックが 4 連続静止（MAX_RUN 超過）しても、もう片方のトラックの補間は継続する', () => {
    const scheduler = createExportMultiTrackInterpolationScheduler();
    scheduler.onCapture({ frameIndex: 0, tracks: [track('A', true), track('B', true)] });
    // A はずっと静止、B は 30fps（偶数で進む）
    scheduler.onCapture({ frameIndex: 1, tracks: [track('A', false), track('B', false)] });
    scheduler.onCapture({ frameIndex: 2, tracks: [track('A', false), track('B', true)] });
    scheduler.onCapture({ frameIndex: 3, tracks: [track('A', false), track('B', false)] });
    // f=4 で A が MAX_RUN 超過 → A の保留分が解放され、B の補間済みフレームが公開される
    const step4 = scheduler.onCapture({ frameIndex: 4, tracks: [track('A', false), track('B', true)] });
    expect(step4.publishThrough).toBe(4);
    expect(step4.readyToRecomposite.map((r) => r.frameIndex)).toEqual([1, 3]);
    expect(step4.readyToRecomposite[0].tracks).toEqual([
      { kind: 'real', videoId: 'A', sourceFrameIndex: 0 },
      { kind: 'interpolate', videoId: 'B', prevFrameIndex: 0, nextFrameIndex: 2, phase: 0.5 },
    ]);
    expect(scheduler.getStats().runOverflowCount).toBe(1);
    // 以後も A は静止のまま B は 1 コマ遅れで補間し続ける
    expect(scheduler.onCapture({ frameIndex: 5, tracks: [track('A', false), track('B', false)] }).publishThrough).toBeNull();
    const step6 = scheduler.onCapture({ frameIndex: 6, tracks: [track('A', false), track('B', true)] });
    expect(step6.publishThrough).toBe(6);
    expect(step6.readyToRecomposite[0].tracks).toEqual([
      { kind: 'real', videoId: 'A', sourceFrameIndex: 0 },
      { kind: 'interpolate', videoId: 'B', prevFrameIndex: 4, nextFrameIndex: 6, phase: 0.5 },
    ]);
  });

  it('終端付近（allowPending=false）でも動画が進めば直前の保留分を補間完了し、次の待ちは始めない', () => {
    const scheduler = createExportMultiTrackInterpolationScheduler();
    scheduler.onCapture({ frameIndex: 10, tracks: [track('A', true)] });
    expect(scheduler.onCapture({ frameIndex: 11, tracks: [track('A', false)] }).publishThrough).toBeNull();
    const step12 = scheduler.onCapture({
      frameIndex: 12,
      tracks: [track('A', true, { allowPending: false })],
    });
    expect(step12.publishThrough).toBe(12);
    expect(step12.readyToRecomposite).toHaveLength(1);
    // f=13 は直前が allowPending=false でアンカー無しなので即公開
    expect(scheduler.onCapture({
      frameIndex: 13,
      tracks: [track('A', false, { allowPending: false })],
    }).publishThrough).toBe(13);
  });

  it('小さな 1 コマ飛び（1615→1616→欠落1617→1618）でも保留分を破棄せず欠落スロットを含めて 1/3・2/3 で補間する', () => {
    const scheduler = createExportMultiTrackInterpolationScheduler();
    expect(scheduler.onCapture({ frameIndex: 1615, tracks: [track('A', true)] }).publishThrough).toBe(1615);
    expect(scheduler.onCapture({ frameIndex: 1616, tracks: [track('A', false)] }).publishThrough).toBeNull();
    // 1617 が欠落し、1618 で動画が進んだ
    const step1618 = scheduler.onCapture({ frameIndex: 1618, tracks: [track('A', true)] });
    expect(step1618.publishThrough).toBe(1618);
    expect(step1618.readyToRecomposite.map((r) => r.frameIndex)).toEqual([1616, 1617]);
    expect(step1618.readyToRecomposite[0].needsInterpolation).toBe(true);
    expect(step1618.readyToRecomposite[1].needsInterpolation).toBe(true);
    const t0 = step1618.readyToRecomposite[0].tracks[0];
    const t1 = step1618.readyToRecomposite[1].tracks[0];
    expect(t0.kind === 'interpolate' && t0.prevFrameIndex).toBe(1615);
    expect(t0.kind === 'interpolate' && t0.nextFrameIndex).toBe(1618);
    expect(t0.kind === 'interpolate' && t0.phase).toBeCloseTo(1 / 3, 9);
    expect(t1.kind === 'interpolate' && t1.prevFrameIndex).toBe(1615);
    expect(t1.kind === 'interpolate' && t1.nextFrameIndex).toBe(1618);
    expect(t1.kind === 'interpolate' && t1.phase).toBeCloseTo(2 / 3, 9);
    expect(scheduler.getStats()).toMatchObject({
      plannedFrames: 2,
      releasedWithoutInterpolation: 0,
      recoveredGapFrames: 1,
    });
  });

  it('重複継続中の 1 コマ飛び（1824→1825→欠落1826→1827未進行→1828進行）でもアンカーを維持して 3 コマ全て補間する', () => {
    const scheduler = createExportMultiTrackInterpolationScheduler();
    scheduler.onCapture({ frameIndex: 1824, tracks: [track('A', true)] });
    expect(scheduler.onCapture({ frameIndex: 1825, tracks: [track('A', false)] }).publishThrough).toBeNull();
    // 1826 が欠落し、1827 もまだ未進行 → pending=[1825, 1826, 1827] として保留を継続
    expect(scheduler.onCapture({ frameIndex: 1827, tracks: [track('A', false)] }).publishThrough).toBeNull();
    const step1828 = scheduler.onCapture({ frameIndex: 1828, tracks: [track('A', true)] });
    expect(step1828.publishThrough).toBe(1828);
    expect(step1828.readyToRecomposite.map((r) => r.frameIndex)).toEqual([1825, 1826, 1827]);
    const phases = step1828.readyToRecomposite.map((r) => (
      r.tracks[0].kind === 'interpolate' ? r.tracks[0].phase : -1
    ));
    expect(phases[0]).toBeCloseTo(1 / 4, 9);
    expect(phases[1]).toBeCloseTo(2 / 4, 9);
    expect(phases[2]).toBeCloseTo(3 / 4, 9);
    expect(scheduler.getStats().recoveredGapFrames).toBe(1);
  });

  it('大きな飛び（MAX_RUN 超過）やカット跨ぎでは欠落を補間せず安全に解放する', () => {
    const scheduler = createExportMultiTrackInterpolationScheduler();
    scheduler.onCapture({ frameIndex: 10, tracks: [track('A', true)] });
    scheduler.onCapture({ frameIndex: 11, tracks: [track('A', false)] });
    // 5 コマ飛び（gap=4 > MAX_RUN=3）→ 従来どおり補間せず解放
    const bigJump = scheduler.onCapture({ frameIndex: 16, tracks: [track('A', true)] });
    expect(bigJump.publishThrough).toBe(16);
    expect(bigJump.readyToRecomposite).toEqual([]);
    expect(scheduler.getStats().releasedWithoutInterpolation).toBe(1);

    // カット跨ぎの 1 コマ飛び（A→B）→ A と B を混ぜて補間しない
    scheduler.onCapture({ frameIndex: 17, tracks: [track('A', false)] });
    const cutJump = scheduler.onCapture({ frameIndex: 19, tracks: [track('B', true)] });
    expect(cutJump.publishThrough).toBe(19);
    expect(cutJump.readyToRecomposite).toEqual([]);
  });

  it('ソースリングは最悪位相差でも上書きされない十分な枚数を持つ', () => {
    expect(EXPORT_INTERPOLATION_SOURCE_RING_SIZE).toBeGreaterThanOrEqual(EXPORT_INTERPOLATION_MAX_RUN * 2 + 2);
  });
});
