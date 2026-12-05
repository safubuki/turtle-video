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

/**
 * 動画クリップごとの素フレームを保持するリングの枚数。
 * ディゾルブ／2 画面表示で 2 本の動画の補間待ちが最大 MAX_RUN ずつズレても、
 * 補間元（P/N）や静止中の最新実フレームが上書きされない余裕を持つ。
 */
export const EXPORT_INTERPOLATION_SOURCE_RING_SIZE = EXPORT_INTERPOLATION_MAX_RUN * 2 + 2;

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
  /** 小さなフレーム飛びで欠落したスロットを補間で補完したコマ数（マルチトラック専用） */
  recoveredGapFrames?: number;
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

export interface ExportInterpolationTrackCapture {
  /** 動画クリップの識別子 */
  videoId: string;
  /** 直前にこの動画を観測したコマから、動画のコマが進んだか */
  videoAdvanced: boolean;
  /** このコマで素の動画フレームをソースリングへ保存したか */
  storedSourceFrame: boolean;
  /** このコマを新たな補間待ち（または次のアンカー）にしてよいか（終端付近は false） */
  allowPending: boolean;
  /** 保留中の待ちをこのコマで補間完了してよいか（rVFC あり・描画可能） */
  canResolvePending: boolean;
}

export interface ExportMultiTrackCapture {
  frameIndex: number;
  /** この出力フレームに映っている動画トラック（0〜2 本。通常 1 本、ディゾルブ／2 画面は最大 2 本） */
  tracks: ReadonlyArray<ExportInterpolationTrackCapture>;
}

export type ExportResolvedTrackSource =
  | { kind: 'real'; videoId: string; sourceFrameIndex: number | null }
  | { kind: 'interpolate'; videoId: string; prevFrameIndex: number; nextFrameIndex: number; phase: number };

export interface ExportResolvedOutputFrame {
  frameIndex: number;
  /** 少なくとも 1 本のトラックで補間が必要か */
  needsInterpolation: boolean;
  /** このフレームに映る全動画トラックの解決結果 */
  tracks: ExportResolvedTrackSource[];
}

export interface ExportMultiTrackStep {
  /** encode 側へ公開してよい最後のフレーム番号（null は保留継続） */
  publishThrough: number | null;
  /** 全トラックが確定し、補間＋再合成を実行すべきフレーム（昇順） */
  readyToRecomposite: ExportResolvedOutputFrame[];
}

export interface ExportMultiTrackInterpolationScheduler {
  onCapture(capture: ExportMultiTrackCapture): ExportMultiTrackStep;
  /** 保留中のコマをすべて補間せずに公開する（終端・補間の打ち切り） */
  flush(): number | null;
  /** 現在キューまたはトラック状態で参照中の動画 ID 一覧（不要なソースリング解放用） */
  getReferencedVideoIds(): Set<string>;
  reset(): void;
  getStats(): ExportInterpolationSchedulerStats;
}

interface MultiTrackState {
  anchorFrame: number | null;
  pendingFrames: number[];
  lastSeenFrame: number | null;
  lastStoredSourceFrame: number | null;
}

type PendingTrackSlot =
  | { kind: 'waiting'; fallbackSourceFrameIndex: number | null }
  | { kind: 'real'; sourceFrameIndex: number | null }
  | { kind: 'interpolate'; prevFrameIndex: number; nextFrameIndex: number; phase: number };

interface PendingOutputEntry {
  frameIndex: number;
  slots: Map<string, PendingTrackSlot>;
  /** 描画の小さなコマ飛びで欠落したスロットを仮想補完したエントリか */
  isGapFill?: boolean;
}

/**
 * 動画クリップ単位（最大 2 本同時）のフレーム補間スケジューラ。
 *
 * ディゾルブや 2 画面表示で 2 本の動画が異なるタイミングでコマを進めるときも、
 * 各動画トラックを独立して保留・補間計画し、出力フレームごとに全トラックが揃った順で
 * 遅延再合成と公開（publishThrough）を進める。
 *
 * 描画ループが 1〜2 コマ飛んだだけの小さなギャップでは、同じ動画トラックが継続していて
 * スパンが上限内なら欠落スロットを仮想の待機エントリとして補完し、前後フレームからの
 * 補間を途切れさせない（カット跨ぎや大きな飛びでは従来どおり安全に解放する）。
 */
export function createExportMultiTrackInterpolationScheduler(
  maxRun: number = EXPORT_INTERPOLATION_MAX_RUN,
): ExportMultiTrackInterpolationScheduler {
  const safeMaxRun = Number.isFinite(maxRun) ? Math.max(1, Math.floor(maxRun)) : EXPORT_INTERPOLATION_MAX_RUN;
  const trackStates = new Map<string, MultiTrackState>();
  const queue: PendingOutputEntry[] = [];
  let lastFrameIndex: number | null = null;
  let plannedFrames = 0;
  let releasedWithoutInterpolation = 0;
  let runOverflowCount = 0;
  let recoveredGapFrames = 0;

  const findEntry = (frameIndex: number): PendingOutputEntry | undefined =>
    queue.find((entry) => entry.frameIndex === frameIndex);

  const releaseTrackPending = (videoId: string, state: MultiTrackState) => {
    for (const pf of state.pendingFrames) {
      const entry = findEntry(pf);
      const slot = entry?.slots.get(videoId);
      if (slot && slot.kind === 'waiting') {
        entry!.slots.set(videoId, { kind: 'real', sourceFrameIndex: slot.fallbackSourceFrameIndex });
        releasedWithoutInterpolation += 1;
      }
    }
    state.pendingFrames = [];
  };

  return {
    onCapture(capture) {
      const frameIndex = Math.floor(capture.frameIndex);
      const prevLastFrameIndex = lastFrameIndex;
      const gap = prevLastFrameIndex !== null ? frameIndex - prevLastFrameIndex - 1 : 0;
      const contiguous = prevLastFrameIndex !== null && gap === 0;
      const canBridgeSmallGap = prevLastFrameIndex !== null && gap >= 1 && gap <= safeMaxRun;
      lastFrameIndex = frameIndex;

      if (!contiguous && !canBridgeSmallGap) {
        for (const [videoId, state] of trackStates) {
          releaseTrackPending(videoId, state);
          state.anchorFrame = null;
        }
      }

      const activeIds = new Set(capture.tracks.map((track) => track.videoId));
      for (const [videoId, state] of Array.from(trackStates.entries())) {
        if (!activeIds.has(videoId)) {
          releaseTrackPending(videoId, state);
          trackStates.delete(videoId);
        }
      }

      // 小さなフレーム飛び（1〜safeMaxRun コマ欠落）では、継続中トラックの前後フレームから
      // 欠落スロットも補間できるよう仮想の待機エントリを昇順で差し込む。
      if (canBridgeSmallGap && prevLastFrameIndex !== null) {
        const bridgableTrackIds = new Set<string>();
        const carryoverRealTrackIds = new Set<string>();
        for (const track of capture.tracks) {
          const state = trackStates.get(track.videoId);
          if (!state || state.lastSeenFrame !== prevLastFrameIndex) continue;
          const spanWithinLimit = state.anchorFrame !== null
            && frameIndex - state.anchorFrame <= safeMaxRun + 1;
          const canContinueAcrossGap = state.anchorFrame !== null
            && spanWithinLimit
            && track.canResolvePending
            && (track.videoAdvanced || track.allowPending)
            && state.pendingFrames.length + gap <= safeMaxRun;
          if (canContinueAcrossGap) {
            bridgableTrackIds.add(track.videoId);
          } else {
            if (
              state.anchorFrame !== null
              && !track.videoAdvanced
              && track.allowPending
              && state.pendingFrames.length + gap >= safeMaxRun
            ) {
              runOverflowCount += 1;
            }
            releaseTrackPending(track.videoId, state);
            state.anchorFrame = null;
            if (state.lastStoredSourceFrame !== null) {
              carryoverRealTrackIds.add(track.videoId);
            }
          }
        }

        if (bridgableTrackIds.size > 0) {
          for (let missingFrame = prevLastFrameIndex + 1; missingFrame < frameIndex; missingFrame += 1) {
            const gapSlots = new Map<string, PendingTrackSlot>();
            for (const videoId of bridgableTrackIds) {
              const state = trackStates.get(videoId);
              if (!state || state.anchorFrame === null) continue;
              state.pendingFrames.push(missingFrame);
              state.lastSeenFrame = missingFrame;
              gapSlots.set(videoId, {
                kind: 'waiting',
                fallbackSourceFrameIndex: state.lastStoredSourceFrame ?? state.anchorFrame,
              });
            }
            for (const videoId of carryoverRealTrackIds) {
              const state = trackStates.get(videoId);
              if (!state || state.lastStoredSourceFrame === null) continue;
              gapSlots.set(videoId, {
                kind: 'real',
                sourceFrameIndex: state.lastStoredSourceFrame,
              });
            }
            if (gapSlots.size > 0) {
              queue.push({ frameIndex: missingFrame, slots: gapSlots, isGapFill: true });
            }
          }
        }
      }

      const slots = new Map<string, PendingTrackSlot>();
      for (const track of capture.tracks) {
        let state = trackStates.get(track.videoId);
        if (!state) {
          state = {
            anchorFrame: null,
            pendingFrames: [],
            lastSeenFrame: null,
            lastStoredSourceFrame: null,
          };
          trackStates.set(track.videoId, state);
        }

        const trackContiguous = (contiguous || canBridgeSmallGap)
          && state.lastSeenFrame !== null
          && frameIndex === state.lastSeenFrame + 1;
        state.lastSeenFrame = frameIndex;
        if (track.storedSourceFrame) {
          state.lastStoredSourceFrame = frameIndex;
        }
        const currentSourceFrame = track.storedSourceFrame
          ? frameIndex
          : state.lastStoredSourceFrame;

        if (
          trackContiguous
          && state.anchorFrame !== null
          && track.canResolvePending
          && track.videoAdvanced
          && track.storedSourceFrame
          && state.pendingFrames.length > 0
        ) {
          const prevIndex = state.anchorFrame;
          const span = frameIndex - prevIndex;
          for (const pf of state.pendingFrames) {
            const entry = findEntry(pf);
            if (entry) {
              entry.slots.set(track.videoId, {
                kind: 'interpolate',
                prevFrameIndex: prevIndex,
                nextFrameIndex: frameIndex,
                phase: (pf - prevIndex) / span,
              });
              plannedFrames += 1;
            }
          }
          state.pendingFrames = [];
          state.anchorFrame = track.allowPending ? frameIndex : null;
          slots.set(track.videoId, { kind: 'real', sourceFrameIndex: frameIndex });
          continue;
        }

        if (
          trackContiguous
          && state.anchorFrame !== null
          && track.allowPending
          && !track.videoAdvanced
          && state.pendingFrames.length < safeMaxRun
        ) {
          state.pendingFrames.push(frameIndex);
          slots.set(track.videoId, {
            kind: 'waiting',
            fallbackSourceFrameIndex: state.lastStoredSourceFrame ?? state.anchorFrame,
          });
          continue;
        }

        if (
          trackContiguous
          && state.anchorFrame !== null
          && track.allowPending
          && !track.videoAdvanced
          && state.pendingFrames.length >= safeMaxRun
        ) {
          runOverflowCount += 1;
        }
        releaseTrackPending(track.videoId, state);
        state.anchorFrame = track.allowPending && track.videoAdvanced && track.storedSourceFrame
          ? frameIndex
          : null;
        slots.set(track.videoId, { kind: 'real', sourceFrameIndex: currentSourceFrame });
      }

      queue.push({ frameIndex, slots });

      let publishThrough: number | null = null;
      const readyToRecomposite: ExportResolvedOutputFrame[] = [];
      while (queue.length > 0) {
        const head = queue[0];
        let hasWaiting = false;
        for (const slot of head.slots.values()) {
          if (slot.kind === 'waiting') {
            hasWaiting = true;
            break;
          }
        }
        if (hasWaiting) break;
        queue.shift();

        const resolvedTracks: ExportResolvedTrackSource[] = [];
        let needsInterpolation = false;
        for (const [videoId, slot] of head.slots) {
          if (slot.kind === 'interpolate') {
            needsInterpolation = true;
            resolvedTracks.push({
              kind: 'interpolate',
              videoId,
              prevFrameIndex: slot.prevFrameIndex,
              nextFrameIndex: slot.nextFrameIndex,
              phase: slot.phase,
            });
          } else if (slot.kind === 'real') {
            resolvedTracks.push({
              kind: 'real',
              videoId,
              sourceFrameIndex: slot.sourceFrameIndex,
            });
          }
        }
        if (head.isGapFill && needsInterpolation) {
          recoveredGapFrames += 1;
        }
        if (needsInterpolation || (head.isGapFill && resolvedTracks.length > 0)) {
          readyToRecomposite.push({
            frameIndex: head.frameIndex,
            needsInterpolation,
            tracks: resolvedTracks,
          });
        }
        publishThrough = head.frameIndex;
      }

      return { publishThrough, readyToRecomposite };
    },
    flush() {
      for (const [videoId, state] of trackStates) {
        releaseTrackPending(videoId, state);
        state.anchorFrame = null;
      }
      queue.length = 0;
      return lastFrameIndex;
    },
    getReferencedVideoIds() {
      const ids = new Set<string>();
      for (const videoId of trackStates.keys()) ids.add(videoId);
      for (const entry of queue) {
        for (const videoId of entry.slots.keys()) ids.add(videoId);
      }
      return ids;
    },
    reset() {
      trackStates.clear();
      queue.length = 0;
      lastFrameIndex = null;
      plannedFrames = 0;
      releasedWithoutInterpolation = 0;
      runOverflowCount = 0;
      recoveredGapFrames = 0;
    },
    getStats() {
      return { plannedFrames, releasedWithoutInterpolation, runOverflowCount, recoveredGapFrames };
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
