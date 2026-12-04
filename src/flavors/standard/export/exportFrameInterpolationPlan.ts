/**
 * @file exportFrameInterpolationPlan.ts (standard flavor)
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 60fps 書き出しのフレーム補間で「どのコマを、どの前後の実コマから作り直すか」を決める純ロジック。
 *
 * 60fps 書き出しで 30fps の動画を描くと、動画のコマが進まない出力コマ（前のコマと同じ絵）が 1 つおきに出る。
 * 書き出しの描画ループは出力コマを 1 枚ずつ確定するので、このモジュールは確定したコマを順に受け取り、
 *
 * - 動画が進まなかったコマ（重複コマ）は、次に動画が進んだコマが来るまで encode 側への公開を保留する
 * - 動画が進んだコマが来たら、直前に進んだコマ（P）と今のコマ（N）の間の位置（phase）で、保留したコマを補間する指示を返す
 * - カット・ディゾルブ・フェード・コマ飛び・長い静止（MAX_RUN を超える重複）では補間せず、保留分をそのまま公開する
 *
 * 補間の指示に従えなかった場合（GPU が使えない等）も、保留したコマは描画済みの実コマのまま公開されるので、
 * 書き出しは従来の 60fps と同じ絵になる。
 */

/**
 * 補間する重複コマの連続数の上限。30fps 素材は 1、24/25fps 素材は 1〜2、30fps 素材の 0.5 倍速スローは 3。
 * これを超える静止（一時停止した絵・15fps 未満の素材）は補間しない。
 */
export const EXPORT_INTERPOLATION_MAX_RUN = 3;

/**
 * 補間中に必要なスナップショットの数: P + 保留（最大 MAX_RUN）+ N に、encode 側の取り込み遅れの余裕を足す。
 * 補間しない書き出しは従来どおり 3 枚（exportFrameSnapshot.ts）。
 */
export const EXPORT_INTERPOLATION_SNAPSHOT_RING_SIZE = EXPORT_INTERPOLATION_MAX_RUN + 5;

export interface ExportInterpolationCapture {
  frameIndex: number;
  /** 前に確定したコマから、映っている動画のコマが進んだか（動画が映っていないコマは true） */
  videoAdvanced: boolean;
  /** 補間してよいコマか（動画が映っている・提示数が取れている・フェード/ディゾルブの外） */
  eligible: boolean;
  /** 映っている動画の組（active と 2 画面の相方）。変わったらカットとして扱う */
  segmentKey: string | null;
}

export interface ExportInterpolationTarget {
  frameIndex: number;
  /** P→N の間の位置（0〜1。30fps 素材は 0.5） */
  phase: number;
}

export interface ExportInterpolationJob {
  prevIndex: number;
  nextIndex: number;
  targets: ExportInterpolationTarget[];
}

export interface ExportInterpolationStep {
  /** encode 側へ公開してよい最後のフレーム番号（null は公開を保留して前の値のまま） */
  publishThrough: number | null;
  job: ExportInterpolationJob | null;
}

export interface ExportInterpolationSchedulerStats {
  /** 補間を指示したコマ数 */
  plannedFrames: number;
  /** 保留したが補間せずにそのまま公開したコマ数（カット・コマ飛び・終端など） */
  releasedWithoutInterpolation: number;
  /** 重複が MAX_RUN を超えて補間をあきらめた回数（静止・低 fps 素材） */
  runOverflowCount: number;
}

export interface ExportInterpolationScheduler {
  onCapture(capture: ExportInterpolationCapture): ExportInterpolationStep;
  /** 保留中のコマを補間せずに公開する（終端・補間の停止）。公開してよい最後のフレーム番号を返す */
  flush(): number | null;
  reset(): void;
  getStats(): ExportInterpolationSchedulerStats;
}

export function createExportInterpolationScheduler(
  maxRun: number = EXPORT_INTERPOLATION_MAX_RUN,
): ExportInterpolationScheduler {
  const safeMaxRun = Number.isFinite(maxRun) ? Math.max(1, Math.floor(maxRun)) : EXPORT_INTERPOLATION_MAX_RUN;
  let anchor: { index: number; key: string } | null = null;
  let pending: number[] = [];
  let lastIndex: number | null = null;
  let plannedFrames = 0;
  let releasedWithoutInterpolation = 0;
  let runOverflowCount = 0;

  const release = () => {
    releasedWithoutInterpolation += pending.length;
    pending = [];
  };

  return {
    onCapture(capture) {
      const frameIndex = Math.floor(capture.frameIndex);
      const contiguous = lastIndex !== null && frameIndex === lastIndex + 1;
      lastIndex = frameIndex;
      const sameSegment = anchor !== null
        && capture.segmentKey !== null
        && capture.segmentKey === anchor.key;
      const canContinue = capture.eligible && contiguous && sameSegment;

      if (canContinue && !capture.videoAdvanced && pending.length < safeMaxRun) {
        pending.push(frameIndex);
        return { publishThrough: null, job: null };
      }

      if (canContinue && capture.videoAdvanced && pending.length > 0 && anchor) {
        const span = frameIndex - anchor.index;
        const job: ExportInterpolationJob = {
          prevIndex: anchor.index,
          nextIndex: frameIndex,
          targets: pending.map((index) => ({ frameIndex: index, phase: (index - anchor!.index) / span })),
        };
        plannedFrames += pending.length;
        pending = [];
        anchor = { index: frameIndex, key: capture.segmentKey as string };
        return { publishThrough: frameIndex, job };
      }

      if (canContinue && !capture.videoAdvanced && pending.length >= safeMaxRun) {
        runOverflowCount += 1;
      }
      release();
      anchor = capture.eligible && capture.videoAdvanced && capture.segmentKey !== null
        ? { index: frameIndex, key: capture.segmentKey }
        : null;
      return { publishThrough: frameIndex, job: null };
    },
    flush() {
      release();
      anchor = null;
      return lastIndex;
    },
    reset() {
      anchor = null;
      pending = [];
      lastIndex = null;
      plannedFrames = 0;
      releasedWithoutInterpolation = 0;
      runOverflowCount = 0;
    },
    getStats() {
      return { plannedFrames, releasedWithoutInterpolation, runOverflowCount };
    },
  };
}

/** フレーム番号が区間（両端含む）のどれかに入るか */
export function isExportFrameInRanges(
  frameIndex: number,
  ranges: ReadonlyArray<{ startFrame: number; endFrame: number }>,
): boolean {
  return ranges.some((range) => frameIndex >= range.startFrame && frameIndex <= range.endFrame);
}

/**
 * 補間を止める目安（書き出し中に計測して、超えたら残りは補間せずに書き出す）。
 * 補間の CPU 時間は描画ループを止めるので小さく保つ。GPU の遅れは非同期の読み戻しで測る。
 */
export const EXPORT_INTERPOLATION_MAX_AVG_CPU_MS = 12;
export const EXPORT_INTERPOLATION_MAX_AVG_GPU_LATENCY_MS = 150;
export const EXPORT_INTERPOLATION_GUARD_MIN_SAMPLES = 12;

export type ExportInterpolationGuardReason = 'cpu-slow' | 'gpu-slow';

export function resolveExportInterpolationGuard(input: {
  cpuSamples: number;
  averageCpuMs: number;
  gpuLatencySamples: number;
  averageGpuLatencyMs: number | null;
}): ExportInterpolationGuardReason | null {
  if (
    input.cpuSamples >= EXPORT_INTERPOLATION_GUARD_MIN_SAMPLES
    && input.averageCpuMs > EXPORT_INTERPOLATION_MAX_AVG_CPU_MS
  ) {
    return 'cpu-slow';
  }
  if (
    input.gpuLatencySamples >= EXPORT_INTERPOLATION_GUARD_MIN_SAMPLES
    && input.averageGpuLatencyMs !== null
    && input.averageGpuLatencyMs > EXPORT_INTERPOLATION_MAX_AVG_GPU_LATENCY_MS
  ) {
    return 'gpu-slow';
  }
  return null;
}
