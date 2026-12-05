/**
 * @file exportFrameInterpolationSession.ts (standard flavor)
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 60fps 書き出し 1 回ぶんのフレーム補間をまとめる（描画ループから 1 コマ確定ごとに呼ぶ）。
 *
 * 仕組み（素の動画フレーム単位補間 → 正確な 60fps 時刻での遅延再合成）:
 * - ズーム・パン・回転・色補正・ぼかし・フェード・ディゾルブ・キャプションを掛ける前の
 *   「素の動画フレーム」を動画クリップ（トラック）ごとにソースリングへ保存する
 * - 動画のコマが進まなかった出力コマは公開を保留し、次に動画が進んだコマで
 *   その動画の前後フレーム（P / N）から WebGL2 動き補償で中間フレームを生成する
 * - 出力フレームに映る全動画トラック（最大 2 本: ディゾルブ／2 画面表示）のフレームが揃ったら、
 *   そのフレーム本来の 60fps タイムライン時刻で全エフェクト・キャプションを再合成して
 *   スナップショットリングを差し替えてから公開する
 *
 * これにより、通常再生だけでなくフェードイン／フェードアウト／フェード(黒・白)／ディゾルブ／
 * ズームイン／ズームアウト／パン／2 画面表示でも、動画の中身とエフェクトの双方を 60fps で滑らかに保つ。
 * どの失敗でも、保留したコマは描画済みの実コマのまま encode へ公開される（従来の 60fps と同じ絵）。
 */
import type { MediaItem } from '../../../types';
import type { ExportFrameSnapshotRing } from '../../../utils/exportFrameSnapshot';
import {
  createExportMultiTrackInterpolationScheduler,
  EXPORT_INTERPOLATION_SOURCE_RING_SIZE,
  resolveExportInterpolationGuard,
  type ExportInterpolationGuardReason,
  type ExportMultiTrackInterpolationScheduler,
} from './exportFrameInterpolationPlan';
import {
  createExportFrameInterpolator,
  resolveSourceInterpolationSize,
  type CreateExportFrameInterpolatorResult,
  type ExportFrameInterpolator,
  type FrameInterpolatorStats,
  type FrameInterpolatorUnavailableReason,
} from './exportFrameInterpolator';

export interface ExportFrameInterpolationVideoTrackInput {
  /** 動画クリップ ID */
  videoId: string;
  /** 直前の確定コマから、この動画のコマが進んだか */
  videoAdvanced: boolean;
  /** rVFC の提示数が取れていてデコーダから描画できるか */
  hasValidPresentation: boolean;
  /** 新たな補間待ち（または次のアンカー）を開始してよいか（クリップ終端付近は false） */
  allowPending: boolean;
  /** 現在の素の動画フレーム（HTMLVideoElement など）。未準備なら null */
  source: CanvasImageSource | null;
  /** 元の動画の自然幅（videoWidth） */
  sourceWidth: number;
  /** 元の動画の自然高（videoHeight） */
  sourceHeight: number;
}

export interface ExportFrameInterpolationCompositeOverride {
  videoId: string;
  /** 補間済みまたは保存済みの素の動画フレーム */
  source: CanvasImageSource;
  /** ソースキャンバスの幅（色補正などの転送元サイズ） */
  sourceWidth: number;
  /** ソースキャンバスの高（色補正などの転送元サイズ） */
  sourceHeight: number;
  /** 元の動画の自然幅（layout / fit / zoom 計算を通常コマと一致させる基準） */
  naturalWidth: number;
  /** 元の動画の自然高（layout / fit / zoom 計算を通常コマと一致させる基準） */
  naturalHeight: number;
}

export interface ExportFrameInterpolationCaptureInput {
  frameIndex: number;
  /** このフレームの本来のタイムライン描画時刻（遅延再合成でズーム・フェード・ディゾルブ・字幕を再現） */
  renderTimeSec: number;
  /** このフレームに映っている動画トラック（0〜2 本。ディゾルブ・2 画面は最大 2 本） */
  tracks: ReadonlyArray<ExportFrameInterpolationVideoTrackInput>;
}

export type ExportFrameInterpolationDisabledReason =
  | ExportInterpolationGuardReason
  | 'context-lost';

export interface ExportFrameInterpolationSummary {
  width: number;
  height: number;
  /** 補間を指示したトラック・コマの総数 */
  plannedFrames: number;
  /** 補間した絵へ差し替えた出力コマ数 */
  interpolatedFrames: number;
  /** 補間に失敗して実コマのまま出したコマ数 */
  failedFrames: number;
  /** カット・コマ飛び・終端などで補間せずに出した保留トラック数 */
  releasedWithoutInterpolation: number;
  /** 重複が続きすぎて補間しなかった回数（静止・低 fps 素材） */
  runOverflowCount: number;
  /** 小さなフレーム飛びで欠落したスロットを補間で補完したコマ数 */
  recoveredGapFrames: number;
  /** フェード・ディゾルブ区間でスキップしたコマ数（ソース単位補間では常に 0・ログ互換用） */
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
  /**
   * 保留していた出力フレームを、補間済み（または保存済み）の動画ソースで
   * そのフレーム本来のタイムライン時刻どおりに再合成する副作用なしのコールバック。
   */
  compositeFrame: (
    targetCanvas: HTMLCanvasElement,
    renderTimeSec: number,
    overrides: ReadonlyMap<string, ExportFrameInterpolationCompositeOverride>,
  ) => boolean;
  /**
   * 小さなフレーム飛びで欠落したスロットを補完するときに、
   * そのフレーム番号本来のタイムライン時刻（秒）を返すコールバック（未指定時は frameIndex / fps）。
   */
  resolveFrameRenderTimeSec?: (frameIndex: number) => number;
  /** テスト用: 補間器の生成を差し替える */
  createInterpolator?: (width: number, height: number) => CreateExportFrameInterpolatorResult;
  /** テスト用: 作業キャンバスの生成を差し替える */
  createCanvas?: () => HTMLCanvasElement;
  /** テスト用: 時刻 */
  now?: () => number;
}

export type CreateExportFrameInterpolationSessionResult =
  | { ok: true; session: ExportFrameInterpolationSession; skipRangeCount: number }
  | { ok: false; reason: FrameInterpolatorUnavailableReason | 'no-video'; detail?: string };

interface StoredVideoSourceSlot {
  index: number;
  canvas: HTMLCanvasElement;
  workWidth: number;
  workHeight: number;
  naturalWidth: number;
  naturalHeight: number;
}

interface VideoSourceFrameRing {
  hasAny(): boolean;
  store(
    frameIndex: number,
    source: CanvasImageSource,
    workWidth: number,
    workHeight: number,
    naturalWidth: number,
    naturalHeight: number,
  ): boolean;
  get(frameIndex: number): StoredVideoSourceSlot | null;
  release(): void;
}

const CPU_WINDOW = 20;

function defaultCreateCanvas(): HTMLCanvasElement {
  if (typeof document === 'undefined') {
    return {
      width: 0,
      height: 0,
      getContext: () => null,
    } as unknown as HTMLCanvasElement;
  }
  return document.createElement('canvas');
}

function createVideoSourceFrameRing(
  size: number,
  createCanvas: () => HTMLCanvasElement,
): VideoSourceFrameRing {
  const slotCount = Math.max(2, Math.floor(size));
  const slots: StoredVideoSourceSlot[] = Array.from({ length: slotCount }, () => ({
    index: -1,
    canvas: createCanvas(),
    workWidth: 0,
    workHeight: 0,
    naturalWidth: 0,
    naturalHeight: 0,
  }));
  let writeAt = 0;
  let storedAny = false;

  return {
    hasAny() {
      return storedAny;
    },
    store(frameIndex, source, workWidth, workHeight, naturalWidth, naturalHeight) {
      if (!Number.isFinite(frameIndex) || frameIndex < 0) return false;
      if (workWidth < 16 || workHeight < 16 || naturalWidth <= 0 || naturalHeight <= 0) return false;
      const slot = slots[writeAt];
      const dest = slot.canvas;
      if (dest.width !== workWidth) dest.width = workWidth;
      if (dest.height !== workHeight) dest.height = workHeight;
      const ctx = dest.getContext('2d');
      if (!ctx) return false;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      try {
        ctx.drawImage(source, 0, 0, workWidth, workHeight);
      } catch {
        return false;
      }
      slot.index = Math.floor(frameIndex);
      slot.workWidth = workWidth;
      slot.workHeight = workHeight;
      slot.naturalWidth = naturalWidth;
      slot.naturalHeight = naturalHeight;
      writeAt = (writeAt + 1) % slots.length;
      storedAny = true;
      return true;
    },
    get(frameIndex) {
      if (!Number.isFinite(frameIndex) || frameIndex < 0) return null;
      const idx = Math.floor(frameIndex);
      return slots.find((slot) => slot.index === idx) ?? null;
    },
    release() {
      for (const slot of slots) {
        slot.index = -1;
        slot.workWidth = 0;
        slot.workHeight = 0;
        slot.naturalWidth = 0;
        slot.naturalHeight = 0;
        slot.canvas.width = 0;
        slot.canvas.height = 0;
      }
      writeAt = 0;
      storedAny = false;
    },
  };
}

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
  const createCanvas = params.createCanvas ?? defaultCreateCanvas;
  const now = params.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const scheduler: ExportMultiTrackInterpolationScheduler = createExportMultiTrackInterpolationScheduler();
  const sourceRings = new Map<string, VideoSourceFrameRing>();
  const pendingRenderTimes = new Map<number, number>();
  const compositeCanvas = createCanvas();
  compositeCanvas.width = Math.max(1, Math.round(params.width));
  compositeCanvas.height = Math.max(1, Math.round(params.height));
  // 1 フレーム内で 2 本の動画を同時補間するとき、1 本目の WebGL 出力を退避する一時キャンバス
  let peerScratchCanvas: HTMLCanvasElement | null = null;
  // 異解像度ディゾルブで WebGL 出力キャンバスが有効サイズより大きいとき、左上 (0,0,w,h) だけ切り出す一時キャンバス
  let cropOutputCanvas: HTMLCanvasElement | null = null;

  const cpuSamples: number[] = [];
  let maxCpuMs: number | null = null;
  let cpuTotal = 0;
  let cpuCount = 0;
  let interpolatedFrames = 0;
  let failedFrames = 0;
  let disabledReason: ExportFrameInterpolationDisabledReason | null = null;
  let disabledAtFrame: number | null = null;
  let disposed = false;
  let finalGpuStats: FrameInterpolatorStats | null = null;

  const ensureSourceRing = (videoId: string): VideoSourceFrameRing => {
    let ring = sourceRings.get(videoId);
    if (!ring) {
      ring = createVideoSourceFrameRing(EXPORT_INTERPOLATION_SOURCE_RING_SIZE, createCanvas);
      sourceRings.set(videoId, ring);
    }
    return ring;
  };

  const cleanupUnreferencedRings = () => {
    const referenced = scheduler.getReferencedVideoIds();
    for (const [videoId, sourceRing] of Array.from(sourceRings.entries())) {
      if (!referenced.has(videoId)) {
        sourceRing.release();
        sourceRings.delete(videoId);
      }
    }
  };

  const copyRegionToCanvas = (
    target: HTMLCanvasElement,
    source: HTMLCanvasElement,
    w: number,
    h: number,
  ): HTMLCanvasElement | null => {
    if (target.width !== w) target.width = w;
    if (target.height !== h) target.height = h;
    const ctx = target.getContext('2d');
    if (!ctx) return null;
    try {
      ctx.drawImage(source, 0, 0, w, h, 0, 0, w, h);
    } catch {
      return null;
    }
    return target;
  };

  const copyToScratch = (source: HTMLCanvasElement, w: number, h: number): HTMLCanvasElement | null => {
    if (!peerScratchCanvas) {
      peerScratchCanvas = createCanvas();
    }
    return copyRegionToCanvas(peerScratchCanvas, source, w, h);
  };

  const cropToExactSize = (source: HTMLCanvasElement, w: number, h: number): HTMLCanvasElement | null => {
    if (!cropOutputCanvas) {
      cropOutputCanvas = createCanvas();
    }
    return copyRegionToCanvas(cropOutputCanvas, source, w, h);
  };

  const disable = (reason: ExportFrameInterpolationDisabledReason, frameIndex: number): number | null => {
    if (disabledReason) return null;
    disabledReason = reason;
    disabledAtFrame = frameIndex;
    const flushed = scheduler.flush();
    pendingRenderTimes.clear();
    for (const sourceRing of sourceRings.values()) sourceRing.release();
    sourceRings.clear();
    return flushed;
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

      pendingRenderTimes.set(frameIndex, input.renderTimeSec);

      const trackCaptures = input.tracks.map((track) => {
        const sourceRing = ensureSourceRing(track.videoId);
        let storedSourceFrame = false;
        const shouldStore = track.source !== null
          && track.sourceWidth > 0
          && track.sourceHeight > 0
          && (track.videoAdvanced || !sourceRing.hasAny());
        if (shouldStore && track.source) {
          const workSize = resolveSourceInterpolationSize(
            track.sourceWidth,
            track.sourceHeight,
            params.width,
            params.height,
          );
          if (workSize) {
            storedSourceFrame = sourceRing.store(
              frameIndex,
              track.source,
              workSize.w,
              workSize.h,
              track.sourceWidth,
              track.sourceHeight,
            );
          }
        }
        return {
          videoId: track.videoId,
          videoAdvanced: track.videoAdvanced,
          storedSourceFrame,
          allowPending: track.hasValidPresentation && track.allowPending,
          canResolvePending: track.hasValidPresentation,
        };
      });

      const step = scheduler.onCapture({
        frameIndex,
        tracks: trackCaptures,
      });

      for (const resolvedFrame of step.readyToRecomposite) {
        const recordedRenderTimeSec = pendingRenderTimes.get(resolvedFrame.frameIndex);
        const isGapFillFrame = recordedRenderTimeSec === undefined;
        const renderTimeSec = recordedRenderTimeSec !== undefined
          ? recordedRenderTimeSec
          : (
            params.resolveFrameRenderTimeSec
              ? params.resolveFrameRenderTimeSec(resolvedFrame.frameIndex)
              : (Number.isFinite(params.fps) && params.fps > 0 ? resolvedFrame.frameIndex / params.fps : undefined)
          );
        if (renderTimeSec === undefined || !Number.isFinite(renderTimeSec)) {
          if (resolvedFrame.needsInterpolation) {
            failedFrames += 1;
          }
          continue;
        }
        // 補間不要な仮想ギャップフレームは、リング未登録のときだけ直前実動画からその時刻の絵を補完する
        if (!resolvedFrame.needsInterpolation && (!isGapFillFrame || ring.get(resolvedFrame.frameIndex) !== null)) {
          continue;
        }
        const interpCount = resolvedFrame.tracks.filter((t) => t.kind === 'interpolate').length;
        let interpSeen = 0;
        let interpolatedAnyTrack = false;
        let missingRequiredSource = false;
        const overrides = new Map<string, ExportFrameInterpolationCompositeOverride>();

        for (const tr of resolvedFrame.tracks) {
          const sourceRing = sourceRings.get(tr.videoId);
          if (!sourceRing) {
            missingRequiredSource = true;
            break;
          }
          if (tr.kind === 'real') {
            const slot = tr.sourceFrameIndex !== null ? sourceRing.get(tr.sourceFrameIndex) : null;
            if (!slot) {
              missingRequiredSource = true;
              break;
            }
            overrides.set(tr.videoId, {
              videoId: tr.videoId,
              source: slot.canvas,
              sourceWidth: slot.workWidth,
              sourceHeight: slot.workHeight,
              naturalWidth: slot.naturalWidth,
              naturalHeight: slot.naturalHeight,
            });
            continue;
          }

          interpSeen += 1;
          const prevSlot = sourceRing.get(tr.prevFrameIndex);
          const nextSlot = sourceRing.get(tr.nextFrameIndex);
          if (
            !prevSlot
            || !nextSlot
            || prevSlot.workWidth !== nextSlot.workWidth
            || prevSlot.workHeight !== nextSlot.workHeight
          ) {
            if (prevSlot) {
              overrides.set(tr.videoId, {
                videoId: tr.videoId,
                source: prevSlot.canvas,
                sourceWidth: prevSlot.workWidth,
                sourceHeight: prevSlot.workHeight,
                naturalWidth: prevSlot.naturalWidth,
                naturalHeight: prevSlot.naturalHeight,
              });
            } else {
              missingRequiredSource = true;
              break;
            }
            continue;
          }

          const startedAt = now();
          const output = interpolator.interpolate({
            prevKey: `${tr.videoId}:${tr.prevFrameIndex}`,
            prev: prevSlot.canvas,
            nextKey: `${tr.videoId}:${tr.nextFrameIndex}`,
            next: nextSlot.canvas,
            real: prevSlot.canvas,
            phase: tr.phase,
          });
          recordCpu(Math.max(0, now() - startedAt));

          if (!output && interpolator.getStats().contextLost) {
            const flushed = disable('context-lost', frameIndex);
            return flushed ?? step.publishThrough;
          }

          if (output) {
            let finalSource: CanvasImageSource = output;
            // 同一フレームに 2 本目の補間が続く場合は、WebGL 出力が上書きされる前に一時退避する
            if (interpCount > 1 && interpSeen < interpCount) {
              const copied = copyToScratch(output, prevSlot.workWidth, prevSlot.workHeight);
              finalSource = copied ?? prevSlot.canvas;
            } else if (output.width !== prevSlot.workWidth || output.height !== prevSlot.workHeight) {
              // 異解像度ディゾルブで WebGL 出力キャンバスが大きいときは、左上 (0,0,workW,workH) だけぴったり切り出す
              const cropped = cropToExactSize(output, prevSlot.workWidth, prevSlot.workHeight);
              finalSource = cropped ?? prevSlot.canvas;
            }
            if (finalSource !== prevSlot.canvas) {
              interpolatedAnyTrack = true;
            }
            overrides.set(tr.videoId, {
              videoId: tr.videoId,
              source: finalSource,
              sourceWidth: prevSlot.workWidth,
              sourceHeight: prevSlot.workHeight,
              naturalWidth: prevSlot.naturalWidth,
              naturalHeight: prevSlot.naturalHeight,
            });
          } else {
            // このトラックだけ補間に失敗 → 実動画フレームへフォールバック
            overrides.set(tr.videoId, {
              videoId: tr.videoId,
              source: prevSlot.canvas,
              sourceWidth: prevSlot.workWidth,
              sourceHeight: prevSlot.workHeight,
              naturalWidth: prevSlot.naturalWidth,
              naturalHeight: prevSlot.naturalHeight,
            });
          }
        }

        if (resolvedFrame.needsInterpolation) {
          if (missingRequiredSource || !interpolatedAnyTrack) {
            failedFrames += 1;
          } else {
            if (compositeCanvas.width !== Math.max(1, Math.round(params.width))) {
              compositeCanvas.width = Math.max(1, Math.round(params.width));
            }
            if (compositeCanvas.height !== Math.max(1, Math.round(params.height))) {
              compositeCanvas.height = Math.max(1, Math.round(params.height));
            }
            const composited = params.compositeFrame(compositeCanvas, renderTimeSec, overrides);
            const committed = composited && (
              isGapFillFrame
                ? (ring.replace(resolvedFrame.frameIndex, compositeCanvas) || ring.store(resolvedFrame.frameIndex, compositeCanvas))
                : ring.replace(resolvedFrame.frameIndex, compositeCanvas)
            );
            if (committed) {
              interpolatedFrames += 1;
            } else {
              failedFrames += 1;
            }
          }
        } else if (!missingRequiredSource && overrides.size > 0) {
          // 補間なしで解放された欠落スロット: 直前実動画から本来の時刻で描き、未来コマの逆流を防ぐ
          if (compositeCanvas.width !== Math.max(1, Math.round(params.width))) {
            compositeCanvas.width = Math.max(1, Math.round(params.width));
          }
          if (compositeCanvas.height !== Math.max(1, Math.round(params.height))) {
            compositeCanvas.height = Math.max(1, Math.round(params.height));
          }
          if (params.compositeFrame(compositeCanvas, renderTimeSec, overrides)) {
            ring.store(resolvedFrame.frameIndex, compositeCanvas);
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

      if (step.publishThrough !== null) {
        for (const pendingFrame of Array.from(pendingRenderTimes.keys())) {
          if (pendingFrame <= step.publishThrough) {
            pendingRenderTimes.delete(pendingFrame);
          }
        }
      }
      cleanupUnreferencedRings();

      return step.publishThrough;
    },
    poll() {
      if (!disposed && !disabledReason) interpolator.poll();
    },
    finish() {
      const publishThrough = scheduler.flush();
      pendingRenderTimes.clear();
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
          recoveredGapFrames: stats.recoveredGapFrames ?? 0,
          skippedInTransitions: 0,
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
      pendingRenderTimes.clear();
      for (const sourceRing of sourceRings.values()) sourceRing.release();
      sourceRings.clear();
      compositeCanvas.width = 0;
      compositeCanvas.height = 0;
      if (peerScratchCanvas) {
        peerScratchCanvas.width = 0;
        peerScratchCanvas.height = 0;
        peerScratchCanvas = null;
      }
      if (cropOutputCanvas) {
        cropOutputCanvas.width = 0;
        cropOutputCanvas.height = 0;
        cropOutputCanvas = null;
      }
      interpolator.dispose();
    },
  };

  return { ok: true, session, skipRangeCount: 0 };
}
