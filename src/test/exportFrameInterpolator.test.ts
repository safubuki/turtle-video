import { describe, expect, it } from 'vitest';
import {
  createExportFrameInterpolator,
  FRAME_INTERPOLATION_CELL_SIZE,
  resolveFrameInterpolationGridSize,
  resolveFrameInterpolationLevelSizes,
  resolveSourceInterpolationSize,
} from '../flavors/standard/export/exportFrameInterpolator';

describe('exportFrameInterpolator の大きさの計算', () => {
  it('縮小ピラミッドは 1/2・1/4・1/8・1/16・1/32（端数は切り上げ）', () => {
    expect(resolveFrameInterpolationLevelSizes(1920, 1080)).toEqual([
      { w: 960, h: 540 },
      { w: 480, h: 270 },
      { w: 240, h: 135 },
      { w: 120, h: 68 },
      { w: 60, h: 34 },
    ]);
    expect(resolveFrameInterpolationLevelSizes(1280, 720)[3]).toEqual({ w: 80, h: 45 });
  });

  it('動きのブロックは 32px 四方（1080p で 60x34）', () => {
    expect(FRAME_INTERPOLATION_CELL_SIZE).toBe(32);
    expect(resolveFrameInterpolationGridSize(1920, 1080)).toEqual({ w: 60, h: 34 });
    expect(resolveFrameInterpolationGridSize(720, 1280)).toEqual({ w: 23, h: 40 });
  });

  it('素の動画フレームの補間サイズはアスペクト比を維持し、元サイズ以下かつ出力画素数以下に抑える', () => {
    // 出力と同解像度: そのまま
    expect(resolveSourceInterpolationSize(1920, 1080, 1920, 1080)).toEqual({ w: 1920, h: 1080 });
    // 4K 素材を 1080p 出力へ: 1920x1080 に抑える
    expect(resolveSourceInterpolationSize(3840, 2160, 1920, 1080)).toEqual({ w: 1920, h: 1080 });
    // 720p 素材を 1080p 出力へ: 無駄に拡大しない
    expect(resolveSourceInterpolationSize(1280, 720, 1920, 1080)).toEqual({ w: 1280, h: 720 });
    // 縦動画を横出力へ・横動画を縦出力へ: 長辺と画素数が出力内ならそのまま保つ
    expect(resolveSourceInterpolationSize(1080, 1920, 1920, 1080)).toEqual({ w: 1080, h: 1920 });
    expect(resolveSourceInterpolationSize(1920, 1080, 1080, 1920)).toEqual({ w: 1920, h: 1080 });
    // 正方形大判素材: 総画素数を出力キャンバス以下（1920*1080）に抑える
    expect(resolveSourceInterpolationSize(1920, 1920, 1920, 1080)).toEqual({ w: 1440, h: 1440 });
    // 不正・極小サイズは null
    expect(resolveSourceInterpolationSize(0, 720, 1280, 720)).toBeNull();
    expect(resolveSourceInterpolationSize(10, 10, 1280, 720)).toBeNull();
  });
});

describe('createExportFrameInterpolator', () => {
  it('小さすぎる・不正な大きさでは作らない', () => {
    expect(createExportFrameInterpolator(0, 720)).toEqual({ ok: false, reason: 'invalid-size' });
    expect(createExportFrameInterpolator(Number.NaN, 720)).toEqual({ ok: false, reason: 'invalid-size' });
  });

  it('WebGL2 が使えない環境では ok:false（書き出しは補間なしで続ける）', () => {
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: () => null,
    } as unknown as HTMLCanvasElement;
    expect(createExportFrameInterpolator(1280, 720, { createCanvas: () => fakeCanvas })).toEqual({
      ok: false,
      reason: 'webgl2-unavailable',
    });
  });

  it('浮動小数点の描画先が無い WebGL2 では ok:false', () => {
    const fakeGl = { getExtension: () => null };
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: () => fakeGl,
    } as unknown as HTMLCanvasElement;
    expect(createExportFrameInterpolator(1280, 720, { createCanvas: () => fakeCanvas })).toEqual({
      ok: false,
      reason: 'float-render-unavailable',
    });
  });
});
