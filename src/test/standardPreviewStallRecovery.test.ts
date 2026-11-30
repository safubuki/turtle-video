import { describe, expect, it } from 'vitest';

import {
  getStandardExportVideoBoundaryStallDecision,
  getStandardPreviewStallKickDecision,
  resolveStandardExportStartWarmupAction,
  shouldDrawExportStallSnapshotFrame,
  shouldDrawFadeStallSnapshotFrame,
  shouldSyncActiveVideoDuringPlayback,
  STANDARD_EXPORT_START_WARMUP_ALIGN_TOLERANCE_SEC,
  STANDARD_EXPORT_VIDEO_BOUNDARY_STALL_TIMEOUT_MS,
  STANDARD_PREVIEW_STALL_KICK_AFTER_MS,
  STANDARD_PREVIEW_STALL_KICK_INTERVAL_MS,
  type StandardPreviewStallKickOptions,
} from '../flavors/standard/preview/previewPlatform';

const exportBoundaryBase = {
  isExporting: true,
  activeItemType: 'video' as const,
  previousItemType: 'video' as const,
  clipLocalTime: 0.02,
  videoReadyState: 1,
  videoPaused: false,
  videoSeeking: false,
  videoWidth: 1280,
  videoHeight: 720,
  videoHasError: false,
  videoCurrentTime: 1,
  targetTime: 1.02,
  stalledForMs: 0,
};

function createKickOptions(
  overrides: Partial<StandardPreviewStallKickOptions> = {},
): StandardPreviewStallKickOptions {
  return {
    isExporting: false,
    isActivePlaying: true,
    isUserSeeking: false,
    videoSeeking: true,
    videoReadyState: 1,
    videoHasError: false,
    stalledForMs: STANDARD_PREVIEW_STALL_KICK_AFTER_MS,
    sinceLastKickMs: Number.POSITIVE_INFINITY,
    ...overrides,
  };
}

describe('getStandardPreviewStallKickDecision', () => {
  it('seeking のまま閾値時間を超えたら seek-stuck で kick する', () => {
    const decision = getStandardPreviewStallKickDecision(createKickOptions());
    expect(decision).toEqual({ shouldKick: true, reason: 'seek-stuck' });
  });

  it('seeking ではないが readyState が低いままなら ready-state-stuck で kick する', () => {
    const decision = getStandardPreviewStallKickDecision(createKickOptions({
      videoSeeking: false,
      videoReadyState: 1,
    }));
    expect(decision).toEqual({ shouldKick: true, reason: 'ready-state-stuck' });
  });

  it('readyState 0 (メタデータ未取得) は load() 回復経路に委ねて kick しない', () => {
    const decision = getStandardPreviewStallKickDecision(createKickOptions({
      videoSeeking: false,
      videoReadyState: 0,
    }));
    expect(decision.shouldKick).toBe(false);
  });

  it('閾値時間前は kick しない', () => {
    const decision = getStandardPreviewStallKickDecision(createKickOptions({
      stalledForMs: STANDARD_PREVIEW_STALL_KICK_AFTER_MS - 1,
    }));
    expect(decision.shouldKick).toBe(false);
  });

  it('前回 kick からの最小間隔を守る', () => {
    const decision = getStandardPreviewStallKickDecision(createKickOptions({
      sinceLastKickMs: STANDARD_PREVIEW_STALL_KICK_INTERVAL_MS - 1,
    }));
    expect(decision.shouldKick).toBe(false);

    const allowed = getStandardPreviewStallKickDecision(createKickOptions({
      sinceLastKickMs: STANDARD_PREVIEW_STALL_KICK_INTERVAL_MS,
    }));
    expect(allowed.shouldKick).toBe(true);
  });

  it('export 中・停止中・ユーザーシーク中・エラー時は kick しない', () => {
    expect(getStandardPreviewStallKickDecision(createKickOptions({ isExporting: true })).shouldKick).toBe(false);
    expect(getStandardPreviewStallKickDecision(createKickOptions({ isActivePlaying: false })).shouldKick).toBe(false);
    expect(getStandardPreviewStallKickDecision(createKickOptions({ isUserSeeking: true })).shouldKick).toBe(false);
    expect(getStandardPreviewStallKickDecision(createKickOptions({ videoHasError: true })).shouldKick).toBe(false);
  });

  it('描画可能 (readyState>=2 かつ非 seeking) なら stall とみなさない', () => {
    const decision = getStandardPreviewStallKickDecision(createKickOptions({
      videoSeeking: false,
      videoReadyState: 4,
    }));
    expect(decision.shouldKick).toBe(false);
  });
});

describe('getStandardExportVideoBoundaryStallDecision', () => {
  it('export の video→video 境界で次動画が未デコードなら時計を止める', () => {
    expect(getStandardExportVideoBoundaryStallDecision(exportBoundaryBase)).toEqual({
      shouldPauseTimeline: true,
      timedOut: false,
    });
  });

  it('描画可能かつ同期済みになったら同じ境界位置から再開する', () => {
    expect(getStandardExportVideoBoundaryStallDecision({
      ...exportBoundaryBase,
      videoReadyState: 3,
      videoCurrentTime: 1.02,
    })).toEqual({
      shouldPauseTimeline: false,
      timedOut: false,
    });
    expect(getStandardExportVideoBoundaryStallDecision({
      ...exportBoundaryBase,
      videoReadyState: 3,
      videoCurrentTime: 1.2,
    }).shouldPauseTimeline).toBe(true);
  });

  it('export 開始 video は future data と play 成立まで時計を止める', () => {
    expect(getStandardExportVideoBoundaryStallDecision({
      ...exportBoundaryBase,
      previousItemType: null,
      videoReadyState: 2,
      videoCurrentTime: 1.02,
    }).shouldPauseTimeline).toBe(true);
    expect(getStandardExportVideoBoundaryStallDecision({
      ...exportBoundaryBase,
      previousItemType: null,
      videoReadyState: 3,
      videoPaused: true,
      videoCurrentTime: 1.02,
    }).shouldPauseTimeline).toBe(true);
    expect(getStandardExportVideoBoundaryStallDecision({
      ...exportBoundaryBase,
      previousItemType: null,
      videoReadyState: 3,
      videoCurrentTime: 1.02,
    }).shouldPauseTimeline).toBe(false);
  });

  it('通常 preview・image→video・境界窓の外には波及しない', () => {
    expect(getStandardExportVideoBoundaryStallDecision({
      ...exportBoundaryBase,
      isExporting: false,
    }).shouldPauseTimeline).toBe(false);
    expect(getStandardExportVideoBoundaryStallDecision({
      ...exportBoundaryBase,
      previousItemType: 'image',
    }).shouldPauseTimeline).toBe(false);
    expect(getStandardExportVideoBoundaryStallDecision({
      ...exportBoundaryBase,
      clipLocalTime: 0.51,
    }).shouldPauseTimeline).toBe(false);
  });

  it('素材エラーは待たず、decoder 停滞は timeout 後に従来挙動へ戻す', () => {
    expect(getStandardExportVideoBoundaryStallDecision({
      ...exportBoundaryBase,
      videoHasError: true,
    })).toEqual({ shouldPauseTimeline: false, timedOut: false });
    expect(getStandardExportVideoBoundaryStallDecision({
      ...exportBoundaryBase,
      stalledForMs: STANDARD_EXPORT_VIDEO_BOUNDARY_STALL_TIMEOUT_MS,
    })).toEqual({ shouldPauseTimeline: false, timedOut: true });
  });
});

describe('shouldDrawFadeStallSnapshotFrame', () => {
  const base = {
    isExporting: false,
    isVideoDrawable: false,
    isInFadeRegion: true,
    shouldBlackoutFadeTail: false,
    activeVideoId: 'video-1',
    snapshotVideoId: 'video-1',
    snapshotWidth: 1280,
    snapshotHeight: 720,
  };

  it('fade region 中にデコーダ固着で実フレームが無いときだけスナップショットを描く', () => {
    expect(shouldDrawFadeStallSnapshotFrame(base)).toBe(true);
  });

  it('実フレームが描画可能なら使わない', () => {
    expect(shouldDrawFadeStallSnapshotFrame({ ...base, isVideoDrawable: true })).toBe(false);
  });

  it('fade region 外は holdFrame による canvas 保持に委ねる', () => {
    expect(shouldDrawFadeStallSnapshotFrame({ ...base, isInFadeRegion: false })).toBe(false);
  });

  it('fade 終端の明示的ブラックアウトは仕様通り黒を優先する', () => {
    expect(shouldDrawFadeStallSnapshotFrame({ ...base, shouldBlackoutFadeTail: true })).toBe(false);
  });

  it('export 中は使わない', () => {
    expect(shouldDrawFadeStallSnapshotFrame({ ...base, isExporting: true })).toBe(false);
  });

  it('別動画のスナップショットや空スナップショットは使わない', () => {
    expect(shouldDrawFadeStallSnapshotFrame({ ...base, snapshotVideoId: 'video-2' })).toBe(false);
    expect(shouldDrawFadeStallSnapshotFrame({ ...base, snapshotVideoId: null })).toBe(false);
    expect(shouldDrawFadeStallSnapshotFrame({ ...base, snapshotWidth: 0 })).toBe(false);
    expect(shouldDrawFadeStallSnapshotFrame({ ...base, activeVideoId: null, snapshotVideoId: null })).toBe(false);
  });
});

describe('shouldSyncActiveVideoDuringPlayback', () => {
  const base = {
    isActivePlaying: true,
    isUserSeeking: false,
    isAndroidPreviewPlayback: false,
    shouldDeferTrimmedHeadSync: false,
    isVideoSeeking: false,
    shouldHoldVideoAtClipEnd: false,
    hasExportPlayFailure: false,
    activeVideoDriftSec: 0.75,
    syncThresholdSec: 0.5,
  };

  it('非 Android 再生・export 中に drift がしきい値を超えたら true を返す', () => {
    expect(shouldSyncActiveVideoDuringPlayback(base)).toBe(true);
  });

  it('drift がしきい値以下・seeking 中・Android プレビュー・クリップ終端保持・play 失敗時は false を返す', () => {
    expect(shouldSyncActiveVideoDuringPlayback({ ...base, activeVideoDriftSec: 0.5 })).toBe(false);
    expect(shouldSyncActiveVideoDuringPlayback({ ...base, isVideoSeeking: true })).toBe(false);
    expect(shouldSyncActiveVideoDuringPlayback({ ...base, isAndroidPreviewPlayback: true })).toBe(false);
    expect(shouldSyncActiveVideoDuringPlayback({ ...base, shouldHoldVideoAtClipEnd: true })).toBe(false);
    expect(shouldSyncActiveVideoDuringPlayback({ ...base, hasExportPlayFailure: true })).toBe(false);
    expect(shouldSyncActiveVideoDuringPlayback({ ...base, isActivePlaying: false })).toBe(false);
    expect(shouldSyncActiveVideoDuringPlayback({ ...base, isUserSeeking: true })).toBe(false);
  });
});

describe('shouldDrawExportStallSnapshotFrame', () => {
  const base = {
    isExporting: true,
    isVideoDrawable: false,
    shouldBlackoutFadeTail: false,
    activeVideoId: 'video-1',
    snapshotVideoId: 'video-1',
    snapshotWidth: 1108,
    snapshotHeight: 854,
  };

  it('export 中に動画が描画不能かつ同一動画の退避スナップショットがあるとき true を返す', () => {
    expect(shouldDrawExportStallSnapshotFrame(base)).toBe(true);
  });

  it('通常プレビュー・描画可能時・fade tail 黒落とし・別動画/空スナップショット時は false を返す', () => {
    expect(shouldDrawExportStallSnapshotFrame({ ...base, isExporting: false })).toBe(false);
    expect(shouldDrawExportStallSnapshotFrame({ ...base, isVideoDrawable: true })).toBe(false);
    expect(shouldDrawExportStallSnapshotFrame({ ...base, shouldBlackoutFadeTail: true })).toBe(false);
    expect(shouldDrawExportStallSnapshotFrame({ ...base, snapshotVideoId: 'video-2' })).toBe(false);
    expect(shouldDrawExportStallSnapshotFrame({ ...base, snapshotVideoId: null })).toBe(false);
    expect(shouldDrawExportStallSnapshotFrame({ ...base, snapshotWidth: 0 })).toBe(false);
    expect(shouldDrawExportStallSnapshotFrame({ ...base, activeVideoId: null, snapshotVideoId: null })).toBe(false);
  });
});

describe('resolveStandardExportStartWarmupAction', () => {
  const base = { readyState: 4, seeking: false, paused: false, currentTime: 0.04, targetTime: 0.24 };

  it('開始位置の手前で再生中なら待つ（再生を止めない）', () => {
    expect(resolveStandardExportStartWarmupAction(base)).toBe('wait');
  });

  it('手前で止まっていれば開始位置まで再生させる', () => {
    expect(resolveStandardExportStartWarmupAction({ ...base, paused: true })).toBe('play');
    expect(resolveStandardExportStartWarmupAction({ ...base, paused: true, readyState: 1 })).toBe('play');
  });

  it('シーク中・メタデータ未取得は待つ', () => {
    expect(resolveStandardExportStartWarmupAction({ ...base, seeking: true, paused: true })).toBe('wait');
    expect(resolveStandardExportStartWarmupAction({ ...base, readyState: 0, paused: true })).toBe('wait');
  });

  it('再生中に開始位置を通過したら（seeked が来なくても）許容内なら終える', () => {
    expect(resolveStandardExportStartWarmupAction({ ...base, currentTime: 0.25 })).toBe('finish');
    expect(resolveStandardExportStartWarmupAction({
      ...base,
      currentTime: 0.24 + STANDARD_EXPORT_START_WARMUP_ALIGN_TOLERANCE_SEC,
    })).toBe('finish');
  });

  it('許容を超えて行き過ぎたら開始位置へ戻す（4 秒先の絵を書き出しの 1 コマ目にしない）', () => {
    expect(resolveStandardExportStartWarmupAction({ ...base, currentTime: 0.3 })).toBe('realign');
    expect(resolveStandardExportStartWarmupAction({ ...base, currentTime: 4.194, paused: true })).toBe('realign');
  });

  it('トリムなし（開始位置 0 で停止済み）は再生せずに終える（従来どおり）', () => {
    expect(resolveStandardExportStartWarmupAction({
      readyState: 4,
      seeking: false,
      paused: true,
      currentTime: 0,
      targetTime: 0,
    })).toBe('finish');
  });

  it('描画できる状態になるまでは開始位置に居ても終えない', () => {
    expect(resolveStandardExportStartWarmupAction({ ...base, readyState: 1, currentTime: 0.24, paused: false })).toBe('wait');
  });
});
