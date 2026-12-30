/**
 * @file exportFrameRate.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 書き出しフレームレート（30fps 標準 / 60fps なめらか）の純ロジック【standard 限定】。
 *
 * 60fps は「動画出力オプション」で選んだときと、動画がすべて 60fps 相当のとき（hooks/useAutoExportFrameRate.ts）に使う。
 * 既定は 30fps で、30fps の経路は従来と同じ値になる。
 *
 * 60fps の書き出しは、タイムラインを壁時計の半分の速さで進める（ペーシング倍率 2）。
 * 出力 1 コマを確定するには rAF が約 2 回必要（13-204 の取り込み判定）だが、60Hz 画面で
 * 60fps をそのまま進めると rAF が 1 コマに 1 回しかなく、同じ絵の重複が 8〜9% 出た（13-338 の検証）。
 * 半速にすると 1 コマに rAF 2 回を確保でき、1 秒あたりのデコード・エンコード量も 30fps と同じになる。
 * そのぶん書き出し時間は約 2 倍になる。
 */

/** 書き出しフレームレート（プロジェクトごとに保存） */
export type ExportFrameRate = 30 | 60;

/**
 * 60fps 書き出しで、動画のコマが進まなかったコマを前後のコマから補間するか（プロジェクトごとに保存・既定 ON）。
 * 30fps の動画も 60fps らしい動きになる。保存値が無い旧データ・未知値は ON。
 */
export const DEFAULT_EXPORT_FRAME_INTERPOLATION = true;

export function normalizeExportFrameInterpolation(value: unknown): boolean {
  return value !== false;
}

export const DEFAULT_EXPORT_FRAME_RATE: ExportFrameRate = 30;
export const HIGH_EXPORT_FRAME_RATE: ExportFrameRate = 60;

/** ペーシング倍率 1 の基準 fps（出力 1 コマに rAF 2 回を確保できる上限） */
export const EXPORT_PACING_BASE_FPS = 30;

/** 「60fps 相当の素材」とみなす fps の下限（50 / 59.94 / 60 / 120 など） */
export const HIGH_FRAME_RATE_SOURCE_MIN_FPS = 50;

/** 60fps 書き出しのビットレート倍率（同じ画質を保つ目安。一般的な配信推奨値も 30fps の約 1.5 倍） */
export const HIGH_FRAME_RATE_EXPORT_BITRATE_SCALE = 1.5;

/** H.264 Main Level 4.2（既存の書き出しと同じ）。1080p60 まで扱える */
const EXPORT_FRAME_RATE_PROBE_CODEC = 'avc1.4d002a';

/** 保存値・入力値を 30 / 60 へ正規化する（旧データ・未知値は 30） */
export function normalizeExportFrameRate(value: unknown): ExportFrameRate {
  return value === HIGH_EXPORT_FRAME_RATE ? HIGH_EXPORT_FRAME_RATE : DEFAULT_EXPORT_FRAME_RATE;
}

/**
 * 書き出しの壁時計ペーシング倍率。タイムラインは壁時計 1 秒あたり 1/倍率 秒進み、
 * 動画の playbackRate も 1/倍率 になる。30fps 以下は 1（従来どおり）、60fps は 2。
 */
export function resolveExportWallPacingFactor(fps: unknown): number {
  const safeFps = Number.isFinite(fps) && (fps as number) > 0 ? (fps as number) : EXPORT_PACING_BASE_FPS;
  return safeFps > EXPORT_PACING_BASE_FPS ? safeFps / EXPORT_PACING_BASE_FPS : 1;
}

/** 書き出しビットレートを fps に合わせて補正する（30fps は入力値のまま） */
export function scaleExportVideoBitrateForFrameRate(bitrate: number, fps: unknown): number {
  if (!Number.isFinite(bitrate) || bitrate <= 0) return bitrate;
  return normalizeExportFrameRate(fps) === HIGH_EXPORT_FRAME_RATE
    ? Math.round(bitrate * HIGH_FRAME_RATE_EXPORT_BITRATE_SCALE)
    : bitrate;
}

/** 素材の fps が「60fps 相当」か */
export function isHighFrameRateSource(fps: number | null | undefined): boolean {
  return Number.isFinite(fps) && (fps as number) >= HIGH_FRAME_RATE_SOURCE_MIN_FPS;
}

/** 動画素材の fps の内訳。none=動画なし、high=すべて 60fps 相当、mixed=30fps などと混在、standard=60fps 相当なし */
export type SourceFrameRateKind = 'none' | 'standard' | 'mixed' | 'high';

/** fps を調べられなかった素材（null）は、60fps と言い切れないので 60fps 相当に数えない */
export function classifySourceFrameRates(frameRates: readonly (number | null)[]): SourceFrameRateKind {
  if (frameRates.length === 0) return 'none';
  const highCount = frameRates.filter(isHighFrameRateSource).length;
  if (highCount === 0) return 'standard';
  return highCount === frameRates.length ? 'high' : 'mixed';
}

/** 60fps の 1 コマごとに新しい絵がある素材の下限（59.94 は足りる。50 は 6 コマに 1 回足りない） */
const FULL_HIGH_FRAME_RATE_MIN_FPS = 57;

/** 60fps で書き出すとき、コマの足りない素材（30 / 50fps など）が含まれるか */
export function needsFrameInterpolationForHighFrameRate(frameRates: readonly (number | null)[]): boolean {
  return frameRates.some((fps) => fps === null || fps < FULL_HIGH_FRAME_RATE_MIN_FPS);
}

export type ExportFrameRateFallbackReason =
  | 'requested-30'
  | 'webcodecs-unavailable'
  | 'ios-safari'
  | 'encoder-unsupported'
  | 'probe-failed';

export interface ResolvedExportFrameRate {
  requested: ExportFrameRate;
  fps: ExportFrameRate;
  pacingFactor: number;
  /** 60fps を選んだのに 30fps へ戻した理由（戻していなければ null） */
  fallbackReason: ExportFrameRateFallbackReason | null;
}

export interface ResolveSupportedExportFrameRateInput {
  requested: unknown;
  width: number;
  height: number;
  bitrate: number;
  isIosSafari: boolean;
  /** テスト用に差し替え可能。既定は globalThis.VideoEncoder */
  videoEncoder?: {
    isConfigSupported?: (config: VideoEncoderConfig) => Promise<VideoEncoderSupport>;
  } | null;
}

function toResolved(
  requested: ExportFrameRate,
  fps: ExportFrameRate,
  fallbackReason: ExportFrameRateFallbackReason | null,
): ResolvedExportFrameRate {
  return { requested, fps, pacingFactor: resolveExportWallPacingFactor(fps), fallbackReason };
}

/**
 * 書き出し開始時に、実際に使う fps を決める。
 *
 * - 30fps 指定はそのまま（エンコーダの確認もしない。従来と同じ経路）
 * - 60fps 指定は VideoEncoder.isConfigSupported で 60fps の H.264 を確認し、通らなければ 30fps に戻す
 *   （確認 API が無い・例外のときも 30fps。書き出し自体を失敗させない）
 * - iOS Safari（MediaRecorder の実時間録画）は 30fps 固定。半速ペーシングをかけると録画がスローになる
 */
export async function resolveSupportedExportFrameRate(
  input: ResolveSupportedExportFrameRateInput,
): Promise<ResolvedExportFrameRate> {
  const requested = normalizeExportFrameRate(input.requested);
  if (requested === DEFAULT_EXPORT_FRAME_RATE) {
    return toResolved(requested, DEFAULT_EXPORT_FRAME_RATE, null);
  }
  if (input.isIosSafari) {
    return toResolved(requested, DEFAULT_EXPORT_FRAME_RATE, 'ios-safari');
  }
  const encoder = input.videoEncoder !== undefined
    ? input.videoEncoder
    : (typeof VideoEncoder !== 'undefined' ? VideoEncoder : null);
  if (!encoder || typeof encoder.isConfigSupported !== 'function') {
    return toResolved(requested, DEFAULT_EXPORT_FRAME_RATE, 'webcodecs-unavailable');
  }
  try {
    const support = await encoder.isConfigSupported({
      codec: EXPORT_FRAME_RATE_PROBE_CODEC,
      width: Math.max(2, Math.round(input.width)),
      height: Math.max(2, Math.round(input.height)),
      bitrate: input.bitrate,
      framerate: HIGH_EXPORT_FRAME_RATE,
    });
    if (support?.supported) {
      return toResolved(requested, HIGH_EXPORT_FRAME_RATE, null);
    }
    return toResolved(requested, DEFAULT_EXPORT_FRAME_RATE, 'encoder-unsupported');
  } catch {
    return toResolved(requested, DEFAULT_EXPORT_FRAME_RATE, 'probe-failed');
  }
}
