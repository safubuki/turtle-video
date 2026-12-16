/**
 * @file mediaStretch.test.ts
 * @description サイズの縦横個別調整（縦横比の変更）: 補間・固定・保存形・変更検知キー・ストア操作（編集・分割・続き・引き継ぎ・リセット・ロック）
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { useMediaStore } from '../stores/mediaStore';
import {
  buildMediaStretchKey,
  createMediaStartStretchPatch,
  createMediaStretchHoldPatch,
  createMediaStretchRangePatch,
  createMediaStretchStoragePatch,
  isMediaStretched,
  isMediaStretchMoving,
  MAX_MEDIA_STRETCH,
  MIN_MEDIA_STRETCH,
  resolveMediaAxisSize,
  resolveMediaStretchFactor,
  resolveMediaStretchRange,
} from '../utils/mediaStretch';
import { createMediaZoomRangePatch, resolveMediaScaleFactor } from '../utils/mediaZoom';
import {
  createMediaMotionPointPatch,
  isMediaMotionActive,
  resolveMediaComposition,
} from '../utils/mediaMotion';
import { buildAutoProjectPosterContentKey } from '../utils/media';
import { resolveSplitCompareAutoOffsetPatch } from '../utils/splitCompare';

function item(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'a', type: 'video', file: new File(['x'], 'test.mp4', { type: 'video/mp4' }), url: 'blob:a',
    volume: 1, isMuted: false, fadeIn: false, fadeOut: false, fadeInDuration: 0.5, fadeOutDuration: 0.5,
    scale: 1, duration: 10, originalDuration: 16, trimStart: 2, trimEnd: 12,
    positionX: 0, positionY: 0, rotation: 0, blur: 0, isLocked: false, isTransformOpen: false,
    ...overrides,
  };
}

/** その時刻の画面上の横・縦の大きさ（サイズ × 倍率） */
function axisAt(source: MediaItem, t: number) {
  return resolveMediaAxisSize(resolveMediaScaleFactor(source, t), resolveMediaStretchFactor(source, t));
}

beforeEach(() => useMediaStore.setState({ mediaItems: [], totalDuration: 0, isClipsLocked: false }));

describe('縦横比の補間', () => {
  it('未設定（旧データ）は縦横比そのまま。描画は従来と同じ 1・1', () => {
    const legacy = item({ scale: 1.5, zoomDirection: 'in', zoomAmount: 1.2 });
    expect(isMediaStretched(legacy)).toBe(false);
    expect(isMediaStretchMoving(legacy)).toBe(false);
    expect(resolveMediaStretchFactor(legacy, 5)).toEqual({ x: 1, y: 1 });
    expect(createMediaStretchStoragePatch(legacy)).toEqual({});
    expect(buildMediaStretchKey(legacy)).toBe('');
  });

  it('縦横比が一定なら、ズーム中でもサイズに対する倍率は一定', () => {
    const source = item({ ...createMediaZoomRangePatch(1, 2), stretchX: 1.5 });
    expect(resolveMediaStretchFactor(source, 0)).toEqual({ x: 1.5, y: 1 });
    expect(resolveMediaStretchFactor(source, 5)).toEqual({ x: 1.5, y: 1 });
    expect(axisAt(source, 5).x).toBeCloseTo(2.25);
    expect(axisAt(source, 5).y).toBeCloseTo(1.5);
    expect(isMediaStretchMoving(source)).toBe(false);
  });

  it('縦横比が動くときは、画面上の横・縦の大きさをそれぞれ線形に補間する（範囲外は端）', () => {
    // 開始 100%×100% → 終了 300%×200%（サイズ 100%→200%、横の倍率 1→1.5）
    const source = item({ ...createMediaZoomRangePatch(1, 2), stretchEndX: 1.5, stretchEndY: 1 });
    expect(isMediaStretchMoving(source)).toBe(true);
    expect(isMediaMotionActive(source)).toBe(true);
    expect(axisAt(source, 0)).toEqual({ x: 1, y: 1 });
    expect(axisAt(source, 5).x).toBeCloseTo(2);
    expect(axisAt(source, 5).y).toBeCloseTo(1.5);
    expect(axisAt(source, 10).x).toBeCloseTo(3);
    expect(axisAt(source, 99).x).toBeCloseTo(3);
    // 構図としても読める
    expect(resolveMediaComposition(source, 10)).toMatchObject({ scale: 2, stretchX: 1.5, stretchY: 1 });
  });

  it('縦横比だけが動くカードも「動いている」', () => {
    const source = item({ stretchX: 2, stretchEndX: 1, stretchEndY: 1 });
    expect(isMediaMotionActive(source)).toBe(true);
    expect(resolveMediaStretchFactor(source, 5).x).toBeCloseTo(1.5);
  });

  it('保存値: 1 と開始と同じ終了は未定義にし、範囲外・不正値はクランプ／1 に寄せる', () => {
    expect(createMediaStretchRangePatch({ x: 1, y: 1 }, { x: 1, y: 1 })).toEqual({
      stretchX: undefined, stretchY: undefined, stretchEndX: undefined, stretchEndY: undefined,
    });
    expect(createMediaStretchRangePatch({ x: 1.5 }, { x: 1.5 })).toEqual({
      stretchX: 1.5, stretchY: undefined, stretchEndX: undefined, stretchEndY: undefined,
    });
    expect(createMediaStretchRangePatch({ x: 1 }, { y: 2 })).toEqual({
      stretchX: undefined, stretchY: undefined, stretchEndX: 1, stretchEndY: 2,
    });
    expect(createMediaStretchRangePatch({ x: 1000, y: 0.0001 }, undefined).stretchX).toBe(MAX_MEDIA_STRETCH);
    expect(createMediaStretchRangePatch({ x: 1000, y: 0.0001 }, undefined).stretchY).toBe(MIN_MEDIA_STRETCH);
    // 壊れた保存値（負・NaN・片方だけの終了）は縦横比そのまま／固定
    const broken = item({ stretchX: -2, stretchY: Number.NaN, stretchEndX: 3 });
    expect(resolveMediaStretchRange(broken)).toEqual({ start: { x: 1, y: 1 }, end: { x: 1, y: 1 } });
    expect(createMediaStretchStoragePatch(broken)).toEqual({});
  });

  it('動かさないときの横・縦は固定なら両端連動、動いていれば開始だけ。末尾で固定もできる', () => {
    const fixed = item({ stretchX: 1.2 });
    expect(createMediaStartStretchPatch(fixed, { y: 0.8 })).toEqual({
      stretchX: 1.2, stretchY: 0.8, stretchEndX: undefined, stretchEndY: undefined,
    });
    const moving = item({ stretchX: 1.2, stretchEndX: 2, stretchEndY: 1 });
    expect(createMediaStartStretchPatch(moving, { x: 1 })).toEqual({
      stretchX: undefined, stretchY: undefined, stretchEndX: 2, stretchEndY: 1,
    });
    expect(createMediaStretchHoldPatch(moving)).toEqual({
      stretchX: 2, stretchY: undefined, stretchEndX: undefined, stretchEndY: undefined,
    });
  });

  it('選んだ時点だけ横・縦を変えられ、もう一方は保つ（動かす欄）', () => {
    const source = item({ ...createMediaZoomRangePatch(1.2, 1.2) });
    const edited = { ...source, ...createMediaMotionPointPatch(source, 'end', { stretchY: 1.5 }) };
    expect(resolveMediaStretchRange(edited)).toEqual({ start: { x: 1, y: 1 }, end: { x: 1, y: 1.5 } });
    expect(edited.zoomStartScale).toBeCloseTo(1.2);
    expect(edited.zoomEndScale).toBeCloseTo(1.2);
    expect(isMediaMotionActive(edited)).toBe(true);
  });

  it('変更検知キー: 縦横比を変えたカードだけキーが変わる', () => {
    const plain = item();
    const stretched = item({ stretchX: 1.5 });
    expect(buildMediaStretchKey(stretched)).not.toBe('');
    const plainKey = buildAutoProjectPosterContentKey([plain], 10, 'landscape');
    expect(buildAutoProjectPosterContentKey([stretched], 10, 'landscape')).not.toBe(plainKey);
    expect(buildAutoProjectPosterContentKey([item({ stretchX: 1 })], 10, 'landscape')).toBe(plainKey);
  });

  it('縦横比を変えたカードは 2 画面表示の横位置の自動調整をしない', () => {
    const apply = {
      role: 'head' as const, wasWanted: false, isWanted: true,
      sourceSize: { width: 1920, height: 1080 }, canvasWidth: 1280,
    };
    expect(resolveSplitCompareAutoOffsetPatch({ ...apply, item: item() })).toEqual({ positionX: -64 });
    expect(resolveSplitCompareAutoOffsetPatch({ ...apply, item: item({ stretchX: 1.3 }) })).toBeNull();
  });
});

describe('ストア: 縦横比の編集・分割・続き・引き継ぎ・リセット', () => {
  it('updateStretch は横・縦を個別に変え、サイズ・回転・ぼかしは変えない。ロック中は変えない', () => {
    const source = item({ ...createMediaZoomRangePatch(1.3, 1.3), rotation: 90, blur: 3 });
    useMediaStore.setState({ mediaItems: [source] });
    useMediaStore.getState().updateStretch('a', { x: 1.5 });
    let edited = useMediaStore.getState().mediaItems[0];
    expect(edited).toMatchObject({ stretchX: 1.5, rotation: 90, blur: 3, scale: 1.3, zoomStartScale: 1.3, zoomEndScale: 1.3 });
    expect(edited.stretchY).toBeUndefined();
    expect(isMediaMotionActive(edited)).toBe(false);
    // サイズ（縦横比を固定）は倍率を保ったまま拡大する
    useMediaStore.getState().updateScale('a', 2);
    edited = useMediaStore.getState().mediaItems[0];
    expect(axisAt(edited, 0).x).toBeCloseTo(3);
    expect(axisAt(edited, 0).y).toBeCloseTo(2);

    const locked = item({ id: 'l', isLocked: true });
    useMediaStore.setState({ mediaItems: [locked] });
    useMediaStore.getState().updateStretch('l', { x: 2 });
    expect(useMediaStore.getState().mediaItems[0]).toBe(locked);
    useMediaStore.setState({ mediaItems: [source], isClipsLocked: true });
    useMediaStore.getState().updateStretch('a', { x: 2 });
    expect(useMediaStore.getState().mediaItems[0]).toBe(source);
  });

  it('サイズのリセット・100%リセット・全体の初期化は縦横比も戻し、「開始倍率で固定」は開始の縦横比で固定する', () => {
    const stretched = item({ ...createMediaZoomRangePatch(1.5, 1.5), stretchX: 1.4, stretchY: 0.8 });
    for (const kind of ['scale', 'zoom-default', 'composition-default'] as const) {
      useMediaStore.setState({ mediaItems: [stretched], isClipsLocked: false });
      useMediaStore.getState().resetTransform('a', kind);
      const reset = useMediaStore.getState().mediaItems[0];
      expect(isMediaStretched(reset)).toBe(false);
      expect(resolveMediaScaleFactor(reset, 0)).toBe(1);
    }
    const moving = item({ stretchX: 1.4, stretchEndX: 2, stretchEndY: 1 });
    useMediaStore.setState({ mediaItems: [moving] });
    useMediaStore.getState().resetTransform('a', 'zoom');
    const held = useMediaStore.getState().mediaItems[0];
    expect(resolveMediaStretchRange(held)).toEqual({ start: { x: 1.4, y: 1 }, end: { x: 1.4, y: 1 } });
  });

  it('分割は分割地点の横・縦の大きさを前半の終了・後半の開始へ引き継ぎ、分割前と同じ軌跡になる', () => {
    const source = item({ ...createMediaZoomRangePatch(1, 2), stretchEndX: 1.5, stretchEndY: 0.75 });
    useMediaStore.setState({ mediaItems: [source] });
    useMediaStore.getState().splitMediaItem(source.id, 4);
    const [first, second] = useMediaStore.getState().mediaItems;
    expect(axisAt(first, first.duration).x).toBeCloseTo(axisAt(source, 4).x);
    expect(axisAt(first, first.duration).y).toBeCloseTo(axisAt(source, 4).y);
    expect(axisAt(second, 0).x).toBeCloseTo(axisAt(source, 4).x);
    expect(axisAt(second, 0).y).toBeCloseTo(axisAt(source, 4).y);
    expect(axisAt(first, 2).x).toBeCloseTo(axisAt(source, 2).x);
    expect(axisAt(second, 3).y).toBeCloseTo(axisAt(source, 7).y);
    expect(axisAt(second, second.duration).x).toBeCloseTo(3);
  });

  it('縦横比を変えていないクリップの分割は縦横比の値を足さない', () => {
    const source = item({ ...createMediaZoomRangePatch(1, 2) });
    useMediaStore.setState({ mediaItems: [source] });
    useMediaStore.getState().splitMediaItem(source.id, 4);
    for (const piece of useMediaStore.getState().mediaItems) {
      expect(isMediaStretched(piece)).toBe(false);
      expect(createMediaStretchStoragePatch(piece)).toEqual({});
    }
  });

  it('続きを追加コピーは末尾の縦横比で固定し、通常コピーは縦横比の設定ごと複製する', () => {
    const source = item({ stretchX: 1.2, stretchEndX: 1.8, stretchEndY: 1 });
    useMediaStore.setState({ mediaItems: [source] });
    useMediaStore.getState().addContinuationMediaItem(source.id);
    const continuation = useMediaStore.getState().mediaItems[1];
    expect(resolveMediaStretchRange(continuation)).toEqual({ start: { x: 1.8, y: 1 }, end: { x: 1.8, y: 1 } });

    useMediaStore.setState({ mediaItems: [source] });
    useMediaStore.getState().duplicateMediaItem(source.id);
    const copy = useMediaStore.getState().mediaItems[1];
    expect(copy).toMatchObject({ stretchX: 1.2, stretchEndX: 1.8, stretchEndY: 1 });
  });

  it('前の素材の最後の構図を引き継ぐと縦横比も引き継ぐ', () => {
    const previous = item({ id: 'p', stretchX: 1.6, stretchY: 0.9 });
    const target = item({ id: 't' });
    useMediaStore.setState({ mediaItems: [previous, target] });
    useMediaStore.getState().inheritPreviousComposition('t');
    const inherited = useMediaStore.getState().mediaItems[1];
    expect(resolveMediaStretchRange(inherited)).toEqual({ start: { x: 1.6, y: 0.9 }, end: { x: 1.6, y: 0.9 } });
  });

  it('setMotionEnd で縦横比を省くと開始の縦横比のまま（縦横比だけが勝手に動き出さない）', () => {
    const source = item({ stretchX: 1.5 });
    useMediaStore.setState({ mediaItems: [source] });
    useMediaStore.getState().setMotionEnd('a', { scale: 1.2, x: 0, y: 0 });
    const moved = useMediaStore.getState().mediaItems[0];
    expect(resolveMediaStretchRange(moved)).toEqual({ start: { x: 1.5, y: 1 }, end: { x: 1.5, y: 1 } });
    expect(isMediaStretchMoving(moved)).toBe(false);
  });
});
