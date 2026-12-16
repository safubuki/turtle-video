/**
 * @file mediaStretch.ts
 * @description サイズの縦横個別調整（縦横比の変更）。プレビュー・ミニビュー・サムネイル・書き出しで同じ計算を使う。
 *
 * 契約（ズームの mediaZoom.ts・移動の mediaPan.ts と同じ考え方）:
 * - サイズ（mediaZoom.ts の実効倍率）はこれまでどおり「縦横比を保った大きさ」。縦横を別々にするときは
 *   サイズに横・縦それぞれの倍率を掛ける（画面上の横の大きさ = サイズ × stretchX、縦 = サイズ × stretchY）。
 * - 開始は任意の `stretchX` / `stretchY`（未定義は 1＝縦横比そのまま。旧データと同じ見え方）。
 * - 終了は任意の `stretchEndX` / `stretchEndY`。**両方が有限値のときだけ**開始と別の値を持つ。
 *   どちらか欠けていれば開始と同じ（移動の終了位置と同じ扱い）。
 * - 動かすときは、画面上の横・縦の大きさをそれぞれ開始→終了へ線形に補間する（サイズと同じ進み方）。
 *   縦横比を変えていなければ従来のサイズの補間と完全に同じになる。
 * - 横・縦は**画面の**横・縦。描画では回転より前（画面座標）に掛ける。
 */
import {
  MAX_MEDIA_ZOOM_SCALE,
  MIN_MEDIA_ZOOM_SCALE,
  resolveMediaScaleFactor,
  resolveMediaZoomRange,
  type MediaZoomSource,
} from './mediaZoom';

export interface MediaStretchSource extends MediaZoomSource {
  stretchX?: number;
  stretchY?: number;
  stretchEndX?: number;
  stretchEndY?: number;
}

/** サイズに掛ける横・縦の倍率（1 = 縦横比そのまま） */
export interface MediaStretch {
  x: number;
  y: number;
}

/** サイズが 50〜600% のどの値でも、横・縦を 50〜600% のどこへでも合わせられる範囲 */
export const MIN_MEDIA_STRETCH = MIN_MEDIA_ZOOM_SCALE / MAX_MEDIA_ZOOM_SCALE;
export const MAX_MEDIA_STRETCH = MAX_MEDIA_ZOOM_SCALE / MIN_MEDIA_ZOOM_SCALE;

/** この差未満なら同じ倍率とみなす（100.0% 表示どうしの丸め誤差を吸収する） */
const STRETCH_EPSILON = 1e-6;

export function normalizeMediaStretch(value: unknown, fallback = 1): number {
  const stretch = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  return Math.min(MAX_MEDIA_STRETCH, Math.max(MIN_MEDIA_STRETCH, stretch));
}

function isOne(value: number): boolean {
  return Math.abs(value - 1) < STRETCH_EPSILON;
}

function isSameStretch(a: MediaStretch, b: MediaStretch): boolean {
  return Math.abs(a.x - b.x) < STRETCH_EPSILON && Math.abs(a.y - b.y) < STRETCH_EPSILON;
}

export function hasMediaStretchEnd(source: MediaStretchSource): boolean {
  return Number.isFinite(source.stretchEndX) && Number.isFinite(source.stretchEndY);
}

export function resolveMediaStretchRange(source: MediaStretchSource): { start: MediaStretch; end: MediaStretch } {
  const start = { x: normalizeMediaStretch(source.stretchX), y: normalizeMediaStretch(source.stretchY) };
  if (!hasMediaStretchEnd(source)) return { start, end: { ...start } };
  return {
    start,
    end: { x: normalizeMediaStretch(source.stretchEndX), y: normalizeMediaStretch(source.stretchEndY) },
  };
}

/** 開始か終了のどこかで縦横比を変えているか（変えていなければ従来どおりの描画） */
export function isMediaStretched(source: MediaStretchSource): boolean {
  const { start, end } = resolveMediaStretchRange(source);
  return !isOne(start.x) || !isOne(start.y) || !isOne(end.x) || !isOne(end.y);
}

/** 開始と終了で縦横比が違う（縦横比が変わっていく）か */
export function isMediaStretchMoving(source: MediaStretchSource): boolean {
  const { start, end } = resolveMediaStretchRange(source);
  return !isSameStretch(start, end);
}

/** サイズ・位置と同じ進み具合（localTime / duration の線形） */
function resolveProgress(source: MediaStretchSource, localTimeSec: number): number {
  const duration = typeof source.duration === 'number' && Number.isFinite(source.duration)
    ? Math.max(0, source.duration)
    : 0;
  const localTime = typeof localTimeSec === 'number' && Number.isFinite(localTimeSec) ? localTimeSec : 0;
  return duration <= 0 ? 0 : Math.min(1, Math.max(0, localTime / duration));
}

/**
 * その時刻の横・縦の倍率（その時刻のサイズに対する比）。
 * プレビュー・ミニビュー・サムネイル・書き出し・分割・続き・引き継ぎが使う単一ソース。
 */
export function resolveMediaStretchFactor(source: MediaStretchSource, localTimeSec: number): MediaStretch {
  const { start, end } = resolveMediaStretchRange(source);
  // 縦横比が一定なら、サイズがどう動いても横・縦の大きさの比は一定（線形補間の比も同じ値）
  if (isSameStretch(start, end)) return { ...start };
  const zoom = resolveMediaZoomRange(source);
  const scale = resolveMediaScaleFactor(source, localTimeSec);
  const progress = resolveProgress(source, localTimeSec);
  const width = zoom.start * start.x + (zoom.end * end.x - zoom.start * start.x) * progress;
  const height = zoom.start * start.y + (zoom.end * end.y - zoom.start * start.y) * progress;
  return { x: width / scale, y: height / scale };
}

/** 画面上の横・縦の大きさ（実効倍率。1.5 = 150%）。UI の表示用 */
export function resolveMediaAxisSize(scale: number, stretch: Partial<MediaStretch> | undefined): MediaStretch {
  return {
    x: scale * normalizeMediaStretch(stretch?.x),
    y: scale * normalizeMediaStretch(stretch?.y),
  };
}

export type MediaStretchPatch = {
  stretchX: number | undefined;
  stretchY: number | undefined;
  stretchEndX: number | undefined;
  stretchEndY: number | undefined;
};

/**
 * 開始・終了の倍率から保存値を作る（継承・分割・端点編集の状態生成）。
 * 1 は未定義（旧データと同じ形）、開始と同じ終了は未定義（固定）にする。未指定の軸は 1。
 */
export function createMediaStretchRangePatch(
  start: Partial<MediaStretch> | undefined,
  end: Partial<MediaStretch> | undefined,
): MediaStretchPatch {
  const s = { x: normalizeMediaStretch(start?.x), y: normalizeMediaStretch(start?.y) };
  const e = { x: normalizeMediaStretch(end?.x), y: normalizeMediaStretch(end?.y) };
  const fixed = isSameStretch(s, e);
  return {
    stretchX: isOne(s.x) ? undefined : s.x,
    stretchY: isOne(s.y) ? undefined : s.y,
    stretchEndX: fixed ? undefined : e.x,
    stretchEndY: fixed ? undefined : e.y,
  };
}

/**
 * 保存・読込用。縦横比を変えていなければ何も足さない（旧データと同じ形のまま）。
 * 変えていれば正規化した値のうち、1 以外の開始・開始と違う終了だけを返す。
 */
export function createMediaStretchStoragePatch(
  source: MediaStretchSource,
): Partial<Pick<MediaStretchSource, 'stretchX' | 'stretchY' | 'stretchEndX' | 'stretchEndY'>> {
  if (!isMediaStretched(source)) return {};
  const { start, end } = resolveMediaStretchRange(source);
  const patch = createMediaStretchRangePatch(start, end);
  const out: Partial<Pick<MediaStretchSource, 'stretchX' | 'stretchY' | 'stretchEndX' | 'stretchEndY'>> = {};
  if (patch.stretchX !== undefined) out.stretchX = patch.stretchX;
  if (patch.stretchY !== undefined) out.stretchY = patch.stretchY;
  if (patch.stretchEndX !== undefined) out.stretchEndX = patch.stretchEndX;
  if (patch.stretchEndY !== undefined) out.stretchEndY = patch.stretchEndY;
  return out;
}

/** 変更検知キー用。縦横比を変えていなければ空文字（従来のキーと同じになる） */
export function buildMediaStretchKey(source: MediaStretchSource): string {
  if (!isMediaStretched(source)) return '';
  const { start, end } = resolveMediaStretchRange(source);
  return `${start.x},${start.y}>${end.x},${end.y}`;
}

/** 動かさないときの横・縦。固定なら終了も連動し、縦横比が動いていれば開始だけ変える（サイズと同じ） */
export function createMediaStartStretchPatch(
  source: MediaStretchSource,
  patch: Partial<MediaStretch>,
): MediaStretchPatch {
  const range = resolveMediaStretchRange(source);
  const start = {
    x: typeof patch.x === 'number' && Number.isFinite(patch.x) ? patch.x : range.start.x,
    y: typeof patch.y === 'number' && Number.isFinite(patch.y) ? patch.y : range.start.y,
  };
  return createMediaStretchRangePatch(start, isSameStretch(range.start, range.end) ? start : range.end);
}

/** その時刻（既定は末尾）の縦横比で固定する。続きコピー用 */
export function createMediaStretchHoldPatch(
  source: MediaStretchSource,
  localTimeSec = source.duration ?? 0,
): MediaStretchPatch {
  const stretch = resolveMediaStretchFactor(source, localTimeSec);
  return createMediaStretchRangePatch(stretch, stretch);
}
