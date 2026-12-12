import { describe, expect, it } from 'vitest';

import { shouldHoldVideoFrameAtClipEnd } from '../flavors/standard/preview/previewPlatform';

/**
 * standard（PC / Android）書き出しのクリップ終端ガード。
 *
 * ended 済みの video へ play() / 同期シークを掛けると position 0 へ巻き戻り、
 * クリップ最後の 1〜2 コマに黒か素材の先頭フレームが書き出される（動画 -> 画像で再発）。
 * ended なら次のクリップの種類によらず最終フレームを保持する。
 */
describe('standard export: 動画クリップ終端の巻き戻りガード', () => {
  const exportBase = {
    clipDuration: 15.041667,
    trimStart: 0,
    trimEnd: 15.041667,
    isExporting: true,
    isIosSafari: false,
    isLastTimelineItem: false,
    fps: 30,
  } as const;

  it('動画 -> 画像の境界で ended 済みなら最終フレームを保持する（実機ログの位置: 残り 0.0417s）', () => {
    expect(
      shouldHoldVideoFrameAtClipEnd({
        ...exportBase,
        clipLocalTime: 15.0,
        videoCurrentTime: 15.041667,
        videoEnded: true,
        nextItemType: 'image',
      }),
    ).toBe(true);
  });

  it('動画 -> 画像の境界で 1 フレーム窓内でも ended 済みなら保持する', () => {
    expect(
      shouldHoldVideoFrameAtClipEnd({
        ...exportBase,
        clipLocalTime: 15.033,
        videoCurrentTime: 15.041667,
        videoEnded: true,
        nextItemType: 'image',
      }),
    ).toBe(true);
  });

  it('動画 -> 画像の境界でも ended していなければ従来どおり保持しない（重複コマを増やさない）', () => {
    expect(
      shouldHoldVideoFrameAtClipEnd({
        ...exportBase,
        clipLocalTime: 15.033,
        videoCurrentTime: 15.035,
        videoEnded: false,
        nextItemType: 'image',
      }),
    ).toBe(false);
  });

  it('動画 -> 動画の境界でも 1 フレーム窓より手前で ended 済みなら保持する', () => {
    expect(
      shouldHoldVideoFrameAtClipEnd({
        ...exportBase,
        clipLocalTime: 15.0,
        videoCurrentTime: 15.041667,
        videoEnded: true,
        nextItemType: 'video',
      }),
    ).toBe(true);
  });

  it('動画 -> 動画の境界で ended していない 1 フレーム窓の外は従来どおり保持しない', () => {
    expect(
      shouldHoldVideoFrameAtClipEnd({
        ...exportBase,
        clipLocalTime: 15.0,
        videoCurrentTime: 15.0,
        videoEnded: false,
        nextItemType: 'video',
      }),
    ).toBe(false);
  });

  it('終端ガード窓（0.2 秒）より前は ended でも保持しない', () => {
    expect(
      shouldHoldVideoFrameAtClipEnd({
        ...exportBase,
        clipLocalTime: 14.5,
        videoCurrentTime: 15.041667,
        videoEnded: true,
        nextItemType: 'image',
      }),
    ).toBe(false);
  });

  it('最終クリップ・プレビューの終端保持は従来どおり', () => {
    expect(
      shouldHoldVideoFrameAtClipEnd({
        ...exportBase,
        isLastTimelineItem: true,
        clipLocalTime: 15.0,
        videoCurrentTime: 15.041667,
        videoEnded: true,
        nextItemType: null,
      }),
    ).toBe(true);
    expect(
      shouldHoldVideoFrameAtClipEnd({
        ...exportBase,
        isExporting: false,
        clipLocalTime: 15.0,
        videoCurrentTime: 15.041667,
        videoEnded: true,
        nextItemType: 'image',
      }),
    ).toBe(true);
  });
});
