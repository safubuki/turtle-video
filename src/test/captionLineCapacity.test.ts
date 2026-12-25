import { describe, expect, it } from 'vitest';
import { CAPTION_FONT_SIZE_PRESETS, resolveCaptionLineCapacity } from '../utils/captionStyle';

describe('1 行に収まる文字数', () => {
  it('横の動画は標準の大きさで 20 文字以上、縦の動画は 12 文字ほど', () => {
    expect(resolveCaptionLineCapacity(1920, 1080, CAPTION_FONT_SIZE_PRESETS.medium)).toBeCloseTo(22.56, 1);
    expect(resolveCaptionLineCapacity(1080, 1920, CAPTION_FONT_SIZE_PRESETS.medium)).toBeCloseTo(12.69, 1);
  });

  it('解像度が違っても同じで、文字が大きいほど少ない', () => {
    expect(resolveCaptionLineCapacity(1280, 720, 80)).toBeCloseTo(resolveCaptionLineCapacity(1920, 1080, 80));
    expect(resolveCaptionLineCapacity(1920, 1080, 148)).toBeLessThan(resolveCaptionLineCapacity(1920, 1080, 112));
  });
});
