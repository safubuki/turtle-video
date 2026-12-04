/**
 * @file exportFrameInterpolationSession.ts (standard flavor)
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 60fps 書き出し 1 回ぶんのフレーム補間をまとめる（描画ループから 1 コマ確定ごとに呼ぶ）。
 *
 * - 段取り（どのコマを保留し、どの前後コマから作るか）は exportFrameInterpolationPlan.ts
 * - 補間そのもの（GPU）は exportFrameInterpolator.ts
 * - ここでは、フェード・ディゾルブ区間の除外、スナップショットの差し替え、遅すぎるときの打ち切り、ログ用の集計を行う
 *
 * どの失敗でも、保留したコマは描画済みの実コマのまま encode へ公開される（従来の 60fps と同じ絵）。
 */
import type { MediaItem } from '../../../types';
import { resolveExportDuration } from '../../../utils/exportTimeline';
import type { ExportFrameSnapshotRing } from '../../../utils/exportFrameSnapshot';
import { computeExportKeyframeAvoidRanges, type ExportKeyframeAvoidRange } from './exportKeyframePlan';
import {
  createExportInterpolationScheduler,
  isExportFrameInRanges,
  resolveExportInterpolationGuard,
  type ExportInterpolationGuardReason,
  type ExportInterpolationScheduler,
} from './exportFrameInterpolationPlan';
import {
  createExportFrameInterpolator,
  type CreateExportFrameInterpolatorResult,
  type ExportFrameInterpolator,
  type FrameInterpolatorStats,
  type FrameInterpolatorUnavailableReason,
} from './exportFrameInterpolator';

export interface ExportFrameInterpolationCaptureInput {
  frameIndex: number;
  /** 前に確定したコマから、映っている動画（active / 2 画面の相方）のコマが進んだか */
  videoAdvanced: boolean;
  /** 描画側から見て補間してよいか（動画が映っている・提示数が取れている・ディゾルブや終端でない） */
  eligible: boolean;
  segmentKey: string | null;
}

export type ExportFrameInterpolationDisabledReason =
  | ExportInterpolationGuardReason
  | 'context-lost';

export interface ExportFrameInterpolationSummary {
  width: number;
  height: number;
  /** 補間を指示したコマ数 */
  plannedFrames: number;
  /** 補間した絵へ差し替えたコマ数 */
  interpolatedFrames: number;
  /** 補間に失敗して実コマのまま出したコマ数 */
  failedFrames: number;
  /** カット・コマ飛び・終端などで補間せずに出した保留コマ数 */
  releasedWithoutInterpolation: number;
  /** 重複が続きすぎて補間しなかった回数（静止・低 fps 素材） */
  runOverflowCount: number;
  /** フェード・ディゾルブ区間として補間対象から外したコマ数 */
  skippedInTransitions: number;
  averageCpuMs: number | null;
  maxCpuMs: number | null;
  gpu: FrameInterpolatorStats | null;
  /** 途中で補間をやめた理由（やめていなければ null） */
  disabledReason: ExportFrameInterpolationDisabledReason | null;
  /** 補間をやめたフレーム番号 */
  disabledAtFrame: number | null;
}

export interface ExportFrameInterpolationSession {
  /**
   * 1 コマ確定するたびに呼ぶ（スナップショットを ring へ保存した直後）。
   * 戻り値は encode 側へ公開してよい最後のフレーム番号。null のときは公開を保留する（前の値のまま）。
   */
  onCapture(input: ExportFrameInterpolationCaptureInput, ring: ExportFrameSnapshotRing): number | null;
  /** GPU の読み戻しを回収する（描画ループから毎フレーム。GPU を待たない） */
  poll(): void;
  /** 保留中のコマを公開して集計を返す（終端・停止時）。戻り値の publishThrough まで公開してよい */
  finish(): { publishThrough: number | null; summary: ExportFrameInterpolationSummary };
  dispose(): void;
}

export interface CreateExportFrameInterpolationSessionParams {
  width: number;
  height: number;
  fps: number;
  mediaItems: ReadonlyArray<MediaItem>;
  totalDuration: number;
  /** テスト用: 補間器の生成を差し替える */
  createInterpolator?: (width: number, height: number) => CreateExportFrameInterpolatorResult;
  /** テスト用: 時刻 */
  now?: () => number;
}

export type CreateExportFrameInterpolationSessionResult =
  | { ok: true; session: ExportFrameInterpolationSession; skipRangeCount: number }
  | { ok: false; reason: FrameInterpolatorUnavailableReason | 'no-video'; detail?: string };

const CPU_WINDOW = 20;

export function createExportFrameInterpolationSession(
  params: CreateExportFrameInterpolationSessionParams,
): CreateExportFrameInterpolationSessionResult {
  if (!params.mediaItems.some((item) => item.type === 'video')) {
    return { ok: false, reason: 'no-video' };
  }
  const created = (params.createInterpolator ?? createExportFrameInterpolator)(params.width, params.height);
  if (!created.ok) {
    return { ok: false, reason: created.reason, detail: created.detail };
  }
  const interpolator: ExportFrameInterpolator = created.interpolator;
  const now = params.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const alignment = resolveExportDuration(params.totalDuration, params.fps);
  // フェードイン/アウト・ディゾルブ・フェード黒/白の区間は補間しない（明るさや 2 本の動画が混ざり、動きを読み違えやすい）
  const skipRanges: ExportKeyframeAvoidRange[] = computeExportKeyframeAvoidRanges(
    params.mediaItems,
    alignment,
    params.fps,
    { preMarginFrames: 0 },
  );
  const scheduler: ExportInterpolationScheduler = createExportInterpolationScheduler();
  const cpuSamples: number[] = [];
  let maxCpuMs: number | null = null;
  let cpuTotal = 0;
  let cpuCount = 0;
  let interpolatedFrames = 0;
  let failedFrames = 0;
  let skippedInTransitions = 0;
  let disabledReason: ExportFrameInterpolationDisabledReason | null = null;
  let disabledAtFrame: number | null = null;
  let disposed = false;
  let finalGpuStats: FrameInterpolatorStats | null = null;

  const disable = (reason: ExportFrameInterpolationDisabledReason, frameIndex: number): number | null => {
    if (disabledReason) return null;
    disabledReason = reason;
    disabledAtFrame = frameIndex;
    return scheduler.flush();
  };

  const recordCpu = (ms: number) => {
    cpuSamples.push(ms);
    if (cpuSamples.length > CPU_WINDOW) cpuSamples.shift();
    cpuTotal += ms;
    cpuCount += 1;
    maxCpuMs = maxCpuMs === null ? ms : Math.max(maxCpuMs, ms);
  };

  const session: ExportFrameInterpolationSession = {
    onCapture(input, ring) {
      const frameIndex = Math.floor(input.frameIndex);
      if (disposed || disabledReason) return frameIndex;
      const inTransition = isExportFrameInRanges(frameIndex, skipRanges);
      if (inTransition && input.eligible) skippedInTransitions += 1;
      const step = scheduler.onCapture({
        frameIndex,
        videoAdvanced: input.videoAdvanced,
        eligible: input.eligible && !inTransition,
        segmentKey: input.segmentKey,
      });
      if (step.job) {
        const prev = ring.get(step.job.prevIndex);
        const next = ring.get(step.job.nextIndex);
        for (const target of step.job.targets) {
          const real = ring.get(target.frameIndex);
          if (!prev || !next || !real) {
            failedFrames += 1;
            continue;
          }
          const startedAt = now();
          const output = interpolator.interpolate({
            prevKey: step.job.prevIndex,
            prev,
            nextKey: step.job.nextIndex,
            next,
            real,
            phase: target.phase,
          });
          if (output && ring.replace(target.frameIndex, output)) {
            interpolatedFrames += 1;
          } else {
            failedFrames += 1;
          }
          recordCpu(Math.max(0, now() - startedAt));
          if (!output && interpolator.getStats().contextLost) {
            const flushed = disable('context-lost', frameIndex);
            return flushed ?? step.publishThrough;
          }
        }
        const gpu = interpolator.getStats();
        const guard = resolveExportInterpolationGuard({
          cpuSamples: cpuSamples.length,
          averageCpuMs: cpuSamples.length > 0
            ? cpuSamples.reduce((sum, value) => sum + value, 0) / cpuSamples.length
            : 0,
          gpuLatencySamples: gpu.gpuLatencySamples,
          averageGpuLatencyMs: gpu.averageGpuLatencyMs,
        });
        if (guard) {
          // 補間が描画・書き出しを遅らせている。残りは補間せずに従来の 60fps で書き出す
          const flushed = disable(guard, frameIndex);
          return flushed ?? step.publishThrough;
        }
      }
      return step.publishThrough;
    },
    poll() {
      if (!disposed && !disabledReason) interpolator.poll();
    },
    finish() {
      const publishThrough = scheduler.flush();
      const stats = scheduler.getStats();
      const gpu = disposed ? finalGpuStats : interpolator.getStats();
      return {
        publishThrough,
        summary: {
          width: interpolator.width,
          height: interpolator.height,
          plannedFrames: stats.plannedFrames,
          interpolatedFrames,
          failedFrames,
          releasedWithoutInterpolation: stats.releasedWithoutInterpolation,
          runOverflowCount: stats.runOverflowCount,
          skippedInTransitions,
          averageCpuMs: cpuCount > 0 ? Math.round((cpuTotal / cpuCount) * 100) / 100 : null,
          maxCpuMs: maxCpuMs === null ? null : Math.round(maxCpuMs * 100) / 100,
          gpu,
          disabledReason,
          disabledAtFrame,
        },
      };
    },
    dispose() {
      if (disposed) return;
      finalGpuStats = interpolator.getStats();
      disposed = true;
      interpolator.dispose();
    },
  };

  return { ok: true, session, skipRangeCount: skipRanges.length };
}
