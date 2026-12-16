/**
 * @file mediaZoom.ts
 * @description クリップ表示時間全体のズーム倍率。プレビューと書き出しで同じ計算を使う。
 */
import type { MediaZoomDirection } from '../types';
import { MIN_SCALE, MAX_SCALE } from '../constants';

export const DEFAULT_MEDIA_ZOOM_AMOUNT = 1.2;
export const MIN_MEDIA_ZOOM_AMOUNT = 1.1;
export const MAX_MEDIA_ZOOM_AMOUNT = 1.5;
export const MIN_MEDIA_ZOOM_SCALE = MIN_SCALE;
export const MAX_MEDIA_ZOOM_SCALE = MAX_SCALE * MAX_MEDIA_ZOOM_AMOUNT;

/**
 * 「サイズ」スライダーの目盛り（%）。値の範囲 50〜600% をそのまま等分すると、
 * よく使う 50〜200% が短くなり 1 目盛り（1px）あたり約 3% 動いて粗い。
 * 50〜200% は 0.5% 刻み、200〜300% は 1% 刻み、300〜600% は 5% 刻みにして、
 * バーの約 65% を 50〜200% に割り当てる（数値欄と −/+ は従来どおり 0.1% 単位）。
 */
export const MEDIA_SIZE_SLIDER_STOPS: readonly number[] = (() => {
  const min = Math.round(MIN_MEDIA_ZOOM_SCALE * 100);
  const max = Math.round(MAX_MEDIA_ZOOM_SCALE * 100);
  const bands: Array<{ until: number; step: number }> = [
    { until: 200, step: 0.5 },
    { until: 300, step: 1 },
    { until: max, step: 5 },
  ];
  const stops: number[] = [];
  let value = min;
  for (const band of bands) {
    while (value < band.until - 1e-9 && value < max - 1e-9) {
      stops.push(Number(value.toFixed(1)));
      value += band.step;
    }
  }
  stops.push(max);
  return stops;
})();

/** 「サイズ」（横・縦も同じ）の −/+ 1 回の増減（%） */
export const MEDIA_SIZE_STEPPER_STEP = 1;

/**
 * サイズの −/+ の次の値（%）。1% ずつ増減し、黒帯除去（102.5%）や切り抜き（例 133.3%）のような
 * 端数のある値からは、押した向きの整数へそろえる（102.5 で＋なら 103、−なら 102）。
 * 以降は 1% 単位のまま進む。数値欄の 0.1% 入力・スライダーの目盛りは変えない。
 */
export function resolveMediaSizeStep(fromPercent: number, direction: 1 | -1): number {
  const rounded = Math.round(fromPercent);
  if (Math.abs(fromPercent - rounded) < 1e-6) return rounded + direction * MEDIA_SIZE_STEPPER_STEP;
  return direction > 0 ? Math.ceil(fromPercent) : Math.floor(fromPercent);
}

export type MediaTransformResetKind = 'scale' | 'x' | 'y' | 'rotation' | 'blur' | 'zoom' | 'zoom-default' | 'pan'
  /** サイズ 100%・中央・動きなし（「サイズ・位置・動き」の「100%・中央に戻す」） */
  | 'composition-default';

export interface MediaZoomSource {
  scale?: number;
  duration?: number;
  zoomDirection?: MediaZoomDirection | null;
  zoomAmount?: number | null;
  zoomStartScale?: number;
  zoomEndScale?: number;
}

/** UIと保存倍率の変換はここだけで行う。 */
export function mediaScaleToPercent(scale: number): number {
  return Math.round(scale * 1000) / 10;
}

export function mediaPercentToScale(percent: number): number {
  return percent / 100;
}

export function normalizeMediaZoomScale(value: unknown, fallback = 1): number {
  const scale = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(MAX_MEDIA_ZOOM_SCALE, Math.max(MIN_MEDIA_ZOOM_SCALE, scale));
}

function baseScale(source: MediaZoomSource): number {
  return typeof source.scale === 'number' && Number.isFinite(source.scale) && source.scale > 0
    ? source.scale : 1;
}

export function hasMediaZoomRange(source: MediaZoomSource): boolean {
  return Number.isFinite(source.zoomStartScale) && Number.isFinite(source.zoomEndScale);
}

/** 旧データは基礎倍率×相対ズーム、新データは実効倍率の両端。 */
export function resolveMediaZoomRange(source: MediaZoomSource): { start: number; end: number } {
  if (hasMediaZoomRange(source)) {
    return {
      start: normalizeMediaZoomScale(source.zoomStartScale),
      end: normalizeMediaZoomScale(source.zoomEndScale),
    };
  }
  const scale = baseScale(source);
  const direction = normalizeMediaZoomDirection(source.zoomDirection);
  const amount = normalizeMediaZoomAmount(source.zoomAmount);
  return {
    start: direction === 'out' ? scale * amount : scale,
    end: direction === 'in' ? scale * amount : scale,
  };
}

/** 継承・分割・端点編集の状態生成。将来の中心点もこの契約へ追加する。 */
export function createMediaZoomRangePatch(start: number, end: number) {
  const zoomStartScale = normalizeMediaZoomScale(start);
  const zoomEndScale = normalizeMediaZoomScale(end);
  const zoomDirection: MediaZoomDirection = Math.abs(zoomEndScale - zoomStartScale) < 1e-9
    ? 'none' : zoomEndScale > zoomStartScale ? 'in' : 'out';
  return { scale: zoomStartScale, zoomStartScale, zoomEndScale, zoomDirection, zoomAmount: undefined };
}

/** サイズは開始倍率と同じ値。固定表示なら終了も連動し、ズーム中なら終了は保つ。 */
export function createMediaStartScalePatch(source: MediaZoomSource, scale: number) {
  const range = resolveMediaZoomRange(source);
  const start = normalizeMediaZoomScale(scale, range.start);
  return createMediaZoomRangePatch(start, Math.abs(range.end - range.start) < 1e-9 ? start : range.end);
}

export interface MediaZoomEndpointPreview {
  id: string;
  endpoint: 'start' | 'end';
}

/** 最終フレームの取得は区間内、倍率の計算は端点そのものを使う。 */
export function resolveMediaZoomEndpointPreview<T extends MediaZoomSource & { id: string; duration: number }>(
  items: readonly T[],
  selection: MediaZoomEndpointPreview | null | undefined,
  isPlaying = false,
  isExporting = false,
) {
  if (!selection || isPlaying || isExporting) return null;
  const index = items.findIndex((item) => item.id === selection.id);
  if (index < 0) return null;
  const duration = Math.max(0, items[index].duration);
  return {
    id: selection.id,
    index,
    localTime: selection.endpoint === 'start' ? 0 : Math.max(0, duration - 0.001),
    scaleTime: selection.endpoint === 'start' ? 0 : duration,
  };
}

export function createMediaZoomHoldPatch(source: MediaZoomSource, localTimeSec = source.duration ?? 0) {
  const scale = resolveMediaScaleFactor(source, localTimeSec);
  return createMediaZoomRangePatch(scale, scale);
}

export function normalizeMediaZoomDirection(value: unknown): MediaZoomDirection {
  return value === 'in' || value === 'out' ? value : 'none';
}

export function normalizeMediaZoomAmount(value: unknown): number {
  const amount = typeof value === 'number' ? value : DEFAULT_MEDIA_ZOOM_AMOUNT;
  if (!Number.isFinite(amount)) return DEFAULT_MEDIA_ZOOM_AMOUNT;
  return Math.min(MAX_MEDIA_ZOOM_AMOUNT, Math.max(MIN_MEDIA_ZOOM_AMOUNT, amount));
}

/**
 * 基礎拡大率に対するその時刻の倍率（従来の相対倍率APIとの互換用）。
 * 新しい実効端点で固定した場合は none でも 1 以外になり得る。
 */
export function resolveMediaZoomMultiplier(source: MediaZoomSource, localTimeSec: number): number {
  return resolveMediaScaleFactor(source, localTimeSec) / baseScale(source);
}

/** プレビュー・書き出し・継承・分割が使う実効倍率の単一ソース。 */
export function resolveMediaScaleFactor(source: MediaZoomSource, localTimeSec: number): number {
  const { start, end } = resolveMediaZoomRange(source);
  const duration = typeof source.duration === 'number' && Number.isFinite(source.duration)
    ? Math.max(0, source.duration)
    : 0;
  const localTime = typeof localTimeSec === 'number' && Number.isFinite(localTimeSec)
    ? localTimeSec
    : 0;
  const progress = duration <= 0 ? 0 : Math.min(1, Math.max(0, localTime / duration));
  return start + (end - start) * progress;
}
