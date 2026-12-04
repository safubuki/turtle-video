import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_EXPORT_FRAME_RATE,
  HIGH_EXPORT_FRAME_RATE,
  isHighFrameRateSource,
  normalizeExportFrameRate,
  normalizeExportFrameInterpolation,
  DEFAULT_EXPORT_FRAME_INTERPOLATION,
  resolveExportWallPacingFactor,
  resolveSupportedExportFrameRate,
  scaleExportVideoBitrateForFrameRate,
} from '../utils/exportFrameRate';
import {
  applyVideoElementCatchUpPlaybackRate,
  normalizeExportPacingFactor,
  resolveVideoCatchUpState,
  resolveVideoElementPlaybackRateForContext,
} from '../utils/playbackSpeed';
import { useCanvasStore } from '../stores/canvasStore';

describe('exportFrameRate: 正規化と倍率', () => {
  it('保存値・未知値は 30fps、60 だけを 60fps として扱う', () => {
    expect(normalizeExportFrameRate(60)).toBe(60);
    expect(normalizeExportFrameRate(30)).toBe(30);
    expect(normalizeExportFrameRate(undefined)).toBe(30);
    expect(normalizeExportFrameRate('60')).toBe(30);
    expect(normalizeExportFrameRate(120)).toBe(30);
    expect(normalizeExportFrameRate(null)).toBe(30);
  });

  it('ペーシング倍率は 30fps 以下で 1、60fps で 2', () => {
    expect(resolveExportWallPacingFactor(30)).toBe(1);
    expect(resolveExportWallPacingFactor(24)).toBe(1);
    expect(resolveExportWallPacingFactor(60)).toBe(2);
    expect(resolveExportWallPacingFactor(Number.NaN)).toBe(1);
    expect(resolveExportWallPacingFactor(0)).toBe(1);
  });

  it('ビットレートは 30fps では変えず、60fps だけ 1.5 倍にする', () => {
    expect(scaleExportVideoBitrateForFrameRate(12_000_000, 30)).toBe(12_000_000);
    expect(scaleExportVideoBitrateForFrameRate(12_000_000, 60)).toBe(18_000_000);
    expect(scaleExportVideoBitrateForFrameRate(10_000_000, 60)).toBe(15_000_000);
  });

  it('50fps 以上の素材を「60fps 相当」とみなす', () => {
    expect(isHighFrameRateSource(59.94)).toBe(true);
    expect(isHighFrameRateSource(60)).toBe(true);
    expect(isHighFrameRateSource(50)).toBe(true);
    expect(isHighFrameRateSource(120)).toBe(true);
    expect(isHighFrameRateSource(30)).toBe(false);
    expect(isHighFrameRateSource(29.97)).toBe(false);
    expect(isHighFrameRateSource(null)).toBe(false);
    expect(isHighFrameRateSource(undefined)).toBe(false);
  });
});

describe('resolveSupportedExportFrameRate', () => {
  const base = { width: 1920, height: 1080, bitrate: 18_000_000, isIosSafari: false };

  it('30fps 指定はエンコーダに問い合わせず 30fps・倍率 1', async () => {
    const isConfigSupported = vi.fn();
    const result = await resolveSupportedExportFrameRate({
      ...base,
      requested: 30,
      videoEncoder: { isConfigSupported },
    });
    expect(result).toEqual({ requested: 30, fps: 30, pacingFactor: 1, fallbackReason: null });
    expect(isConfigSupported).not.toHaveBeenCalled();
  });

  it('60fps 指定でエンコーダが対応していれば 60fps・倍率 2', async () => {
    const isConfigSupported = vi.fn().mockResolvedValue({ supported: true });
    const result = await resolveSupportedExportFrameRate({
      ...base,
      requested: 60,
      videoEncoder: { isConfigSupported },
    });
    expect(result).toEqual({ requested: 60, fps: 60, pacingFactor: 2, fallbackReason: null });
    expect(isConfigSupported).toHaveBeenCalledWith(expect.objectContaining({
      codec: 'avc1.4d002a',
      width: 1920,
      height: 1080,
      framerate: 60,
    }));
  });

  it('エンコーダが 60fps を扱えないときは 30fps に戻す', async () => {
    const result = await resolveSupportedExportFrameRate({
      ...base,
      requested: 60,
      videoEncoder: { isConfigSupported: vi.fn().mockResolvedValue({ supported: false }) },
    });
    expect(result).toEqual({ requested: 60, fps: 30, pacingFactor: 1, fallbackReason: 'encoder-unsupported' });
  });

  it('確認が例外になったときも書き出しを止めず 30fps に戻す', async () => {
    const result = await resolveSupportedExportFrameRate({
      ...base,
      requested: 60,
      videoEncoder: { isConfigSupported: vi.fn().mockRejectedValue(new Error('boom')) },
    });
    expect(result.fps).toBe(30);
    expect(result.fallbackReason).toBe('probe-failed');
  });

  it('WebCodecs が無い・iOS Safari では 30fps', async () => {
    await expect(resolveSupportedExportFrameRate({ ...base, requested: 60, videoEncoder: null }))
      .resolves.toMatchObject({ fps: 30, fallbackReason: 'webcodecs-unavailable' });
    const isConfigSupported = vi.fn().mockResolvedValue({ supported: true });
    await expect(resolveSupportedExportFrameRate({
      ...base,
      requested: 60,
      isIosSafari: true,
      videoEncoder: { isConfigSupported },
    })).resolves.toMatchObject({ fps: 30, pacingFactor: 1, fallbackReason: 'ios-safari' });
    expect(isConfigSupported).not.toHaveBeenCalled();
  });
});

describe('60fps 書き出しの動画 rate（ペーシング倍率）', () => {
  it('倍率 1（30fps）は従来と同じ値を返す', () => {
    expect(resolveVideoElementPlaybackRateForContext(true, 2)).toBe(1);
    expect(resolveVideoElementPlaybackRateForContext(true, 2, 1)).toBe(1);
    expect(resolveVideoElementPlaybackRateForContext(true, 0.5, 1)).toBe(0.5);
    expect(resolveVideoElementPlaybackRateForContext(true, 1, 1)).toBe(1);
  });

  it('倍率 2（60fps）は書き出し中の rate を半分にする（倍速・等倍・スローとも）', () => {
    expect(resolveVideoElementPlaybackRateForContext(true, 1, 2)).toBe(0.5);
    expect(resolveVideoElementPlaybackRateForContext(true, 4, 2)).toBe(0.5);
    expect(resolveVideoElementPlaybackRateForContext(true, 0.5, 2)).toBe(0.25);
  });

  it('プレビューは倍率を無視する', () => {
    expect(resolveVideoElementPlaybackRateForContext(false, 2, 2)).toBe(2);
    expect(resolveVideoElementPlaybackRateForContext(false, 1, 2)).toBe(1);
  });

  it('不正な倍率は 1 として扱う', () => {
    expect(normalizeExportPacingFactor(undefined)).toBe(1);
    expect(normalizeExportPacingFactor(0.5)).toBe(1);
    expect(normalizeExportPacingFactor(Number.NaN)).toBe(1);
    expect(normalizeExportPacingFactor(2)).toBe(2);
  });

  it('書き出し中は追従補正をせず、倍率で割った rate のまま', () => {
    expect(resolveVideoCatchUpState({
      isExporting: true,
      playbackSpeed: 1,
      videoCurrentTime: 1,
      targetSourceTime: 1.5,
      canCatchUp: true,
      exportPacingFactor: 2,
    })).toEqual({ rate: 0.5, isCatchingUp: false });
  });

  it('2 画面の相手を遅らせる補正は 0.25 未満でも頭打ちにしない（0.125 まで）', () => {
    const video = { playbackRate: 1 } as unknown as HTMLVideoElement;
    applyVideoElementCatchUpPlaybackRate(video, 0.25 * 0.85);
    expect(video.playbackRate).toBeCloseTo(0.2125, 6);
    applyVideoElementCatchUpPlaybackRate(video, 0.05);
    expect(video.playbackRate).toBe(0.125);
  });
});

describe('canvasStore.exportFrameRate', () => {
  it('既定は 30fps で、60 以外は 30fps に正規化して保持する', () => {
    const store = useCanvasStore.getState();
    expect(store.exportFrameRate).toBe(DEFAULT_EXPORT_FRAME_RATE);
    store.setExportFrameRate(HIGH_EXPORT_FRAME_RATE);
    expect(useCanvasStore.getState().exportFrameRate).toBe(60);
    store.setExportFrameRate(45);
    expect(useCanvasStore.getState().exportFrameRate).toBe(30);
  });
});

describe('normalizeExportFrameInterpolation', () => {
  it('既定は ON。false のときだけ OFF（旧データ・未知値は ON）', () => {
    expect(DEFAULT_EXPORT_FRAME_INTERPOLATION).toBe(true);
    expect(normalizeExportFrameInterpolation(true)).toBe(true);
    expect(normalizeExportFrameInterpolation(false)).toBe(false);
    expect(normalizeExportFrameInterpolation(undefined)).toBe(true);
    expect(normalizeExportFrameInterpolation('off')).toBe(true);
  });
});
