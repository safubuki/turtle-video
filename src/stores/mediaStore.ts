/**
 * メディアストア - Zustand
 * メディアアイテムの状態管理
 */

/**
 * @file mediaStore.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 動画・画像クリップの状態（追加、削除、順序変更、プロパティ更新）を管理するZustandストア。
 */
import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import type { AudioEffectSettings, BgmKeepPoint, BulkAudioEffect, MediaColorAdjust, MediaColorMatch, MediaColorPresetId, MediaItem, MediaZoomDirection, SpeedBadgeLabelStyle, VideoAudioNormalizeMode, VideoPlaybackSpeed } from '../types';
import {
  MEDIA_COLOR_PRESET_STRENGTH_DEFAULT,
  findMediaColorPreset,
  normalizeMediaColorAdjust,
  normalizeMediaColorMatch,
  normalizeMediaColorMatchStrength,
  normalizeMediaColorPresetStrength,
  resolveMediaColorAdjust,
  scaleMediaColorAdjust,
} from '../utils/mediaColor';
import { normalizeAspectRatio, type AspectRatio } from './canvasStore';
import {
  createMediaItem,
  areAllExistingVideosMuted,
  resolveSavedBulkMuted,
  applyBulkMuteToAddedMediaItems,
  applyBulkVolumeToAddedMediaItems,
  calculateTotalDuration,
  clampMediaVolume,
  generateId,
  validateTrim,
  normalizeImageDuration,
  validatePosition,
  revokeObjectUrl,
  getNextRotation,
  normalizeMediaBlur,
  computeAutoThumbnailSourceTime,
  resolveThumbnailAfterTrimChange,
  computeAutoProjectPosterTimelineTime,
  resolveAutoProjectPosterAfterMediaChange,
  computeVideoTimelineDurationFromTrim,
  computeVideoContinuationTrim,
  resolveVideoSplitSourceTime,
  normalizeVideoPlaybackSpeed,
  normalizeSpeedRampDuration,
  syncVideoSpeedRampItems,
  normalizeVideoAudioNormalizeMode,
  normalizeSpeedBadgeLabelStyle,
  normalizeSpeedBadgePosition,
  resolveSpeedBadgePresetPosition,
  DEFAULT_SPEED_BADGE_LABEL_STYLE,
  DEFAULT_VIDEO_AUDIO_NORMALIZE_MODE,
} from '../utils';
import {
  normalizeMediaZoomAmount,
  normalizeMediaZoomDirection,
  resolveMediaZoomRange,
  resolveMediaScaleFactor,
  createMediaZoomRangePatch,
  createMediaStartScalePatch,
  createMediaZoomHoldPatch,
  type MediaTransformResetKind,
} from '../utils/mediaZoom';
import {
  resolveMediaPanRange,
  resolveMediaPosition,
  createMediaPanRangePatch,
  createMediaPanHoldPatch,
  createMediaPanEndpointPatch,
} from '../utils/mediaPan';
import {
  createMediaStartStretchPatch,
  createMediaStretchHoldPatch,
  createMediaStretchRangePatch,
  resolveMediaStretchFactor,
  resolveMediaStretchRange,
  type MediaStretch,
} from '../utils/mediaStretch';
import {
  createDefaultCompositionPatch,
  createInheritCompositionPatch,
  createMediaMotionEndPatch,
  createMediaMotionPointPatch,
  resolvePreviousComposition,
  type MediaComposition,
  type MediaMotionPoint,
} from '../utils/mediaMotion';
import { useLogStore } from './logStore';
import { normalizeBgmKeepCurve, normalizeBgmKeepRatio } from '../utils/voiceIsolationMix';
import {
  DEFAULT_BULK_AUDIO_EFFECT,
  normalizeAudioEffectSettings,
  normalizeBulkAudioEffect,
} from '../utils/audioEffects';

export type ProjectPosterMode = 'auto' | 'manual';

/**
 * 自動ポスターが代表するフレーム（先頭クリップ id + 尺/トリム/速度）が変わったときだけ画像を破棄する。
 * 手動設定は並び替え・削除・トリムでも残す。
 */
function autoPosterPatchIfLeadingClipChanged(
  state: {
    projectPosterMode: ProjectPosterMode;
    mediaItems: MediaItem[];
    totalDuration: number;
  },
  nextItems: MediaItem[],
  nextTotalDuration: number,
): {
  projectPosterDataUrl?: string | null;
  projectPosterTimelineTime?: number;
} {
  const result = resolveAutoProjectPosterAfterMediaChange({
    mode: state.projectPosterMode,
    previousItems: state.mediaItems,
    nextItems,
    previousTotalDuration: state.totalDuration,
    nextTotalDuration,
  });
  if (!result.shouldInvalidateImage) return {};
  useLogStore.getState().info('MEDIA', '自動サムネイルの対象フレームが変わったため再取得待ち', {
    timelineTime: result.timelineTime,
  });
  return {
    projectPosterDataUrl: null,
    projectPosterTimelineTime: result.timelineTime,
  };
}

/**
 * 更新後の並びで、なめらか接続を使うカードの開始速度と尺を取り直す。
 * 変化があれば総尺も取り直す（なめらか接続を使わない並びは何も変えない）。
 */
function withSyncedSpeedRamps(
  state: MediaState,
  next: Partial<MediaState> | MediaState | null | undefined,
): Partial<MediaState> | MediaState {
  if (!next || !next.mediaItems || next.mediaItems === state.mediaItems) return next ?? {};
  const synced = syncVideoSpeedRampItems(next.mediaItems);
  if (synced === next.mediaItems) return next;
  return { ...next, mediaItems: synced, totalDuration: calculateTotalDuration(synced) };
}

interface MediaState {
  // State
  mediaItems: MediaItem[];
  totalDuration: number;
  isClipsLocked: boolean;
  /**
   * プロジェクト全体のポスター（アプリ内表示用）。
   * 出力 MP4 のエクスプローラーアイコンとは別（埋め込みなし）。
   */
  projectPosterMode: ProjectPosterMode;
  /** タイムライン上の秒 */
  projectPosterTimelineTime: number;
  /** 小さい JPEG data URL（表示用・任意） */
  projectPosterDataUrl: string | null;
  /** ポスター画像を生成した時点の出力向き */
  projectPosterAspectRatio: AspectRatio;
  /** 動画の一括ミュート。動画 0 本でも ON にでき、追加動画へ継承する */
  bulkVideoMuted: boolean;
  /** 動画の一括音量。ON のとき全動画の volume を揃える */
  bulkVideoVolumeEnabled: boolean;
  bulkVideoVolume: number;
  /** 動画間の音量揃え。ON のとき参加クリップの RMS を揃える */
  videoAudioNormalizeEnabled: boolean;
  /** 音量揃えの目標。mean=平均、loudest=一番大きい音。旧データは mean */
  videoAudioNormalizeMode: VideoAudioNormalizeMode;
  /** 動画の一括音声エフェクト。カードで個別に選んだもの（audioEffect）を優先する */
  bulkVideoAudioEffect: BulkAudioEffect;
  /** 全体の色合い一括設定。ON のとき個別色合いの上から重ね掛けする（standard 限定 UI） */
  bulkColorEnabled: boolean;
  /** 全体の色合いの 5 項目（明るさ・コントラスト・彩度・色温度・色かぶり）。すべて 0 なら undefined */
  bulkColorAdjust: MediaColorAdjust | undefined;
  /** 全体の色合いで選択中の雰囲気プリセット（実行時 UI 用・未永続） */
  bulkColorPresetId: MediaColorPresetId | null;
  /** 選択中プリセットの強さ（0〜150%、既定 100。実行時 UI 用・未永続） */
  bulkColorPresetStrength: number;
  /**
   * 保存読み込みのたびに増やす実行時カウンタ。
   * カードの開閉は保存せず、この値の変化でセッション表示だけを捨てる。
   */
  clipListRestoreEpoch: number;

  // Actions
  addMediaItems: (files: File[]) => Promise<void>;
  duplicateMediaItem: (id: string) => void;
  /** 現行クリップの終了から素材終端までの続きクリップを直後へ追加する */
  addContinuationMediaItem: (id: string) => void;
  /** 表示時間内の現在位置で動画を分割。両端の倍率を補間し総尺を維持する。 */
  splitMediaItem: (id: string, localTimeSec: number) => void;
  inheritPreviousZoom: (id: string) => void;
  /** 直前カードの終了位置（移動の到達点）で固定する */
  inheritPreviousPan: (id: string) => void;
  removeMediaItem: (id: string) => void;
  moveMediaItem: (index: number, direction: 'up' | 'down') => void;
  updateMediaItem: (id: string, updates: Partial<MediaItem>) => void;

  // Video specific
  setVideoDuration: (id: string, originalDuration: number) => void;
  setMediaSourceDimensions: (id: string, sourceWidth: number, sourceHeight: number) => void;
  updateVideoTrim: (id: string, type: 'start' | 'end', value: number) => void;
  /**
   * プレビュー等で指定した元動画時刻を手動サムネイルに設定する。
   * @returns 成功時 true。範囲外・非動画など無効時は false（モードは変更しない）
   */
  setVideoThumbnailManual: (id: string, sourceTime: number) => boolean;
  /** サムネイルを自動設定（開始+0.2s）へ戻す */
  resetVideoThumbnailToAuto: (id: string) => void;

  /** プロジェクトポスターをプレビュー現在フレームで手動設定 */
  setProjectPosterManual: (
    timelineTime: number,
    dataUrl: string | null,
    aspectRatio: AspectRatio,
  ) => void;
  /** プロジェクトポスターを自動（タイムライン先頭付近）へ戻す */
  resetProjectPosterToAuto: (
    totalDuration: number,
    dataUrl?: string | null,
    aspectRatio?: AspectRatio,
  ) => void;
  /** ポスター画像だけ更新（自動再キャプチャ用） */
  setProjectPosterDataUrl: (dataUrl: string | null, aspectRatio?: AspectRatio) => void;
  /**
   * 出力向き変更後のポスター状態を整合させる。
   * 手動ポスターの向きが不一致なら自動へ戻し、自動ポスターは再取得待ちで画像をクリアする。
   * @returns 手動設定を自動へ戻した場合 true
   */
  reconcileProjectPosterAspectRatio: (
    aspectRatio: AspectRatio,
    totalDuration: number,
  ) => boolean;

  // Image specific
  updateImageDuration: (id: string, duration: number) => void;

  // Transform
  updateScale: (id: string, scale: number) => void;
  /**
   * サイズの縦横個別調整（サイズに掛ける横・縦の倍率。1 = 縦横比そのまま）。
   * 固定表示なら開始・終了を連動し、縦横比が動いていれば開始だけ変える（updateScale と同じ）。
   */
  updateStretch: (id: string, patch: Partial<MediaStretch>) => void;
  /** 表示時間全体のズーム方向。none でも直前の量は残す */
  updateZoomDirection: (id: string, direction: MediaZoomDirection) => void;
  /** ズームの到達倍率（1.1〜1.5） */
  updateZoomAmount: (id: string, amount: number) => void;
  updateZoomEndpoint: (id: string, endpoint: 'start' | 'end', scale: number) => void;
  updatePosition: (id: string, axis: 'x' | 'y', value: number) => void;
  /**
   * 位置の移動（パン）の端点を 1 軸だけ変える（px）。開始は positionX/Y と同じ。
   * 固定中に終了を変えると、開始位置から動き始める。開始＝終了になれば固定へ戻る。
   */
  updatePanEndpoint: (id: string, endpoint: 'start' | 'end', axis: 'x' | 'y', value: number) => void;
  /**
   * 「サイズ・位置・動き」: 開始か終了の一方の構図（サイズ・横・縦の一部）を変える。
   * もう一方は今の値のまま保つ（動かす欄での編集）。
   */
  updateMotionPoint: (id: string, point: MediaMotionPoint, patch: Partial<MediaComposition>) => void;
  /** 終了の構図を指定する。null なら開始と同じにして動きを止める */
  setMotionEnd: (id: string, end: MediaComposition | null) => void;
  /** 直前カードの最後の構図を引き継ぐ（動いていれば開始へ、動いていなければ全体を固定） */
  inheritPreviousComposition: (id: string) => void;
  /** クリップの回転を 90 度単位で1段階進める（0→90→180→270→0 の巡回） */
  rotateClip: (id: string) => void;
  /** クリップ単位のぼかし強度を更新（0〜30px @1080p基準） */
  updateBlur: (id: string, blur: number) => void;
  /** 手動の色合い調整のうち、指定した項目だけ変える（-100〜100）。すべて 0 なら未設定へ戻す */
  updateColorAdjust: (id: string, patch: Partial<MediaColorAdjust>) => void;
  /**
   * 隣の素材に合わせた結果を入れる。スライダーの値（adjust）は今の手動調整を置き換え、
   * スライダーで表しきれない残り（match）は「細かな色ずれの補正」として入れる（無ければ外す）。
   */
  applyColorMatch: (id: string, match: MediaColorMatch | null, adjust: Partial<MediaColorAdjust> | undefined) => void;
  /** 細かな色ずれの補正の効き具合（0〜100%） */
  updateColorMatchStrength: (id: string, strength: number) => void;
  /** 自動補正だけ外す（手動の調整は残す） */
  clearColorMatch: (id: string) => void;
  /** 色合いの設定（手動・自動）をすべて外す */
  resetColor: (id: string) => void;
  /** 全体の色合い一括設定の ON/OFF（OFF でもスライダー値は保持し見比べできる） */
  setBulkColorEnabled: (enabled: boolean) => void;
  /** 全体の色合いの 5 項目のうち指定した項目だけ変える。非ゼロ値が入れば自動で ON にする */
  updateBulkColorAdjust: (patch: Partial<MediaColorAdjust>) => void;
  /** 雰囲気プリセットを強さ付きで適用し、スライダー値へ反映＋自動で ON にする */
  applyBulkColorPreset: (presetId: MediaColorPresetId, strength?: number) => void;
  /** 選択中プリセットの強さ（0〜150%）を変え、5 本スライダーへ連動反映する */
  setBulkColorPresetStrength: (strength: number) => void;
  /** 全体の色合い一括設定をすべて初期値へ戻す（個別設定は触らない） */
  resetBulkColor: () => void;
  resetTransform: (id: string, type: MediaTransformResetKind) => void;
  toggleTransformPanel: (id: string) => void;

  // Audio
  updateVolume: (id: string, volume: number) => void;
  /** 背景音を残す割合（0〜1。動画のみ。1 は元の音＝保存しない。UI の「背景音の除去」の強さは 1 − この値） */
  updateBgmKeepRatio: (id: string, ratio: number) => void;
  /** 人の声を残す割合（0〜1。動画のみ。1 は声をそのまま＝保存しない。UI の「人の声の除去」の強さは 1 − この値） */
  updateVoiceKeepRatio: (id: string, ratio: number) => void;
  /** 背景音・人の声の除去を時間で変える点（undefined で「一定」に戻す。一定の値はそのまま残る） */
  updateBgmKeepCurve: (id: string, curve: BgmKeepPoint[] | undefined) => void;
  /** カードの音声エフェクト（undefined で一括設定に従う。動画のみ） */
  updateAudioEffect: (id: string, effect: AudioEffectSettings | undefined) => void;
  /** 一括音声エフェクトの ON/OFF・種類・強さを変える（カードの個別設定は書き換えない） */
  setBulkVideoAudioEffect: (patch: Partial<BulkAudioEffect>) => void;
  /** すべての動画の個別エフェクトを外し、一括設定にそろえる */
  clearVideoAudioEffects: () => void;
  toggleMute: (id: string) => void;
  /** 動画の再生速度（0.5〜8.0）。タイムライン尺を再計算する */
  updateVideoPlaybackSpeed: (id: string, speed: VideoPlaybackSpeed) => void;
  /** 速度のなめらか接続（直前の動画の速さから、このクリップ先頭で段階的に移る） */
  updateVideoSpeedRampIn: (id: string, enabled: boolean) => void;
  /** なめらか接続にかける時間（0.5 / 1 / 2 秒） */
  updateVideoSpeedRampDuration: (id: string, duration: number) => void;
  /** 一括音量の有効/無効。有効化時は全動画へ現在値を適用する */
  setBulkVideoVolumeEnabled: (enabled: boolean) => void;
  /** 一括音量の値。有効時のみ全動画へ反映する */
  setBulkVideoVolume: (volume: number) => void;
  /** 音量揃えの有効/無効。無効化時はゲインを 1 に戻す */
  setVideoAudioNormalizeEnabled: (enabled: boolean) => void;
  /** 音量揃えの目標（平均 / 一番大きい音） */
  setVideoAudioNormalizeMode: (mode: VideoAudioNormalizeMode) => void;
  /** カード単位で音量揃え対象にするか */
  setVideoAudioNormalizeParticipating: (id: string, participating: boolean) => void;
  /** 解析結果の揃えゲインを一括反映する */
  applyVideoNormalizeGains: (gains: Record<string, number>) => void;
  /** 倍速バッジ表示の ON/OFF */
  updateVideoShowSpeedBadge: (id: string, show: boolean) => void;
  /** バッジ文言スタイル（ja / en） */
  updateVideoSpeedBadgeLabelStyle: (id: string, style: SpeedBadgeLabelStyle) => void;
  /** 倍速バッジ位置（0–100%） */
  updateVideoSpeedBadgePosition: (id: string, axis: 'x' | 'y', value: number) => void;
  /** 倍速バッジ位置を四隅プリセットへ */
  applyVideoSpeedBadgePreset: (
    id: string,
    preset: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right',
  ) => void;
  /**
   * 動画クリップを一括ミュート/解除する。
   * 画像は音声がないため対象外。muted=true でフラグ ON + 全動画ミュート。
   * 動画が無くてもフラグだけ立て、追加時に継承する。
   */
  setAllVideosMuted: (muted: boolean) => void;

  // Fade
  toggleFadeIn: (id: string, enabled: boolean) => void;
  toggleFadeOut: (id: string, enabled: boolean) => void;
  updateFadeInDuration: (id: string, duration: number) => void;
  updateFadeOutDuration: (id: string, duration: number) => void;

  // Lock
  toggleItemLock: (id: string) => void;
  toggleClipsLock: () => void;

  // Clear
  clearAllMedia: () => void;
  /**
   * 動画の一括ミュート / 一括音量 / 音量揃えだけを初期値へ戻す。
   * クリップ削除や `clearAllMedia` ではフラグを残す（追加時の継承用）。
   * プレビューの一括クリアはクリップ削除のあと、これを呼んで初期化する。
   */
  resetBulkVideoAudioSettings: () => void;

  // Restore
  isLocked: boolean;
  restoreFromSave: (
    items: MediaItem[],
    isLocked: boolean,
    poster?: {
      mode?: ProjectPosterMode;
      timelineTime?: number;
      dataUrl?: string | null;
      aspectRatio?: AspectRatio;
    },
    audioSettings?: {
      bulkVideoMuted?: boolean;
      bulkVideoVolumeEnabled?: boolean;
      bulkVideoVolume?: number;
      videoAudioNormalizeEnabled?: boolean;
      videoAudioNormalizeMode?: VideoAudioNormalizeMode;
      bulkVideoAudioEffect?: BulkAudioEffect;
    },
    colorSettings?: {
      bulkColorEnabled?: boolean;
      bulkColorAdjust?: MediaColorAdjust;
    }
  ) => void;
}

export const useMediaStore = create<MediaState>()(
  devtools(
    (rawSet, get) => {
      // すべての更新で、なめらか接続の派生値（開始速度・尺）を並びから取り直す。
      // 直前カードの速度変更・並べ替え・削除・追加・保存読込のどれでも尺がずれないよう、一か所で通す。
      const set = ((partial: unknown, ...rest: unknown[]) => {
        (rawSet as (...args: unknown[]) => void)((state: MediaState) => {
          const next = typeof partial === 'function'
            ? (partial as (s: MediaState) => Partial<MediaState>)(state)
            : (partial as Partial<MediaState>);
          return withSyncedSpeedRamps(state, next);
        }, ...rest);
      }) as typeof rawSet;
      return ({
      // Initial state
      mediaItems: [],
      totalDuration: 0,
      isClipsLocked: false,
      projectPosterMode: 'auto',
      projectPosterTimelineTime: 0.2,
      projectPosterDataUrl: null,
      projectPosterAspectRatio: 'landscape',
      bulkVideoMuted: false,
      bulkVideoVolumeEnabled: false,
      bulkVideoVolume: 1,
      videoAudioNormalizeEnabled: false,
      videoAudioNormalizeMode: 'mean',
      bulkVideoAudioEffect: DEFAULT_BULK_AUDIO_EFFECT,
      bulkColorEnabled: false,
      bulkColorAdjust: undefined,
      bulkColorPresetId: null,
      bulkColorPresetStrength: MEDIA_COLOR_PRESET_STRENGTH_DEFAULT,
      clipListRestoreEpoch: 0,

      // Add media items
      addMediaItems: async (files) => {
        useLogStore.getState().info('MEDIA', 'メディアアイテムを追加', { fileCount: files.length, fileNames: files.map(f => f.name) });
        const newItems: MediaItem[] = [];
        for (const file of files) {
          newItems.push(await createMediaItem(file));
        }
        set((state) => {
          const bulkMuted = state.bulkVideoMuted || areAllExistingVideosMuted(state.mediaItems);
          const mutedItems = applyBulkMuteToAddedMediaItems(newItems, bulkMuted);
          const itemsToAdd = applyBulkVolumeToAddedMediaItems(
            mutedItems,
            state.bulkVideoVolumeEnabled,
            state.bulkVideoVolume,
          );
          const updated = [...state.mediaItems, ...itemsToAdd];
          const totalDuration = calculateTotalDuration(updated);
          useLogStore.getState().info('MEDIA', 'メディアアイテム追加完了', { totalItems: updated.length, totalDuration });
          return {
            mediaItems: updated,
            totalDuration,
            ...autoPosterPatchIfLeadingClipChanged(state, updated, totalDuration),
          };
        });
      },

      // Duplicate media item (Android/PC 向け簡単コピー)
      // 独立した ObjectURL を発行し、元アイテムの直後へ挿入する。
      duplicateMediaItem: (id) => {
        set((state) => {
          const index = state.mediaItems.findIndex((m) => m.id === id);
          if (index < 0) return state;
          const source = state.mediaItems[index];
          const copy: MediaItem = {
            ...source,
            id: generateId(),
            url: URL.createObjectURL(source.file),
            isTransformOpen: false,
            isLocked: false,
            // 並べて比較はカード間の設定。直後へ挿入するコピーまで持つと、
            // 元のペアの相手が入れ替わってしまうため引き継がない。
            splitCompareToNext: null,
          };
          useLogStore.getState().info('MEDIA', 'メディアアイテムを複製', {
            sourceId: source.id,
            newId: copy.id,
            fileName: source.file.name,
            type: source.type,
          });
          const updated = [
            ...state.mediaItems.slice(0, index + 1),
            copy,
            ...state.mediaItems.slice(index + 1),
          ];
          const totalDuration = calculateTotalDuration(updated);
          return {
            mediaItems: updated,
            totalDuration,
            ...autoPosterPatchIfLeadingClipChanged(state, updated, totalDuration),
          };
        });
      },

      // トリム済み動画の余り（現行終了〜素材終端）を直後へ追加する。
      // 同じ区間の複製は duplicateMediaItem のまま。余りが無い／画像は何もしない。
      addContinuationMediaItem: (id) => {
        set((state) => {
          const index = state.mediaItems.findIndex((m) => m.id === id);
          if (index < 0) return state;
          const source = state.mediaItems[index];
          const continuationTrim = computeVideoContinuationTrim({
            type: source.type,
            trimEnd: source.trimEnd,
            originalDuration: source.originalDuration,
          });
          if (!continuationTrim) return state;

          const thumbnail = resolveThumbnailAfterTrimChange({
            mode: 'auto',
            sourceTrimStart: continuationTrim.trimStart,
            sourceTrimEnd: continuationTrim.trimEnd,
          });
          const copy: MediaItem = {
            ...source,
            id: generateId(),
            url: URL.createObjectURL(source.file),
            isTransformOpen: false,
            isLocked: false,
            trimStart: continuationTrim.trimStart,
            trimEnd: continuationTrim.trimEnd,
            duration: computeVideoTimelineDurationFromTrim({
              trimStart: continuationTrim.trimStart,
              trimEnd: continuationTrim.trimEnd,
              originalDuration: source.originalDuration,
              playbackSpeed: source.playbackSpeed,
            }),
            thumbnailMode: thumbnail.thumbnailMode,
            thumbnailSourceTime: thumbnail.thumbnailSourceTime,
            // 並べて比較のペアの相手を入れ替えないよう、続きクリップへは引き継がない
            splitCompareToNext: null,
            ...createMediaZoomHoldPatch(source),
            // 続きは前のカードの到達位置から始めて止まる（ズームと同じく末尾で固定）
            ...createMediaPanHoldPatch(source),
            // 縦横比も末尾の値で固定する
            ...createMediaStretchHoldPatch(source),
          };
          useLogStore.getState().info('MEDIA', '続きクリップを追加', {
            sourceId: source.id,
            newId: copy.id,
            fileName: source.file.name,
            trimStart: copy.trimStart,
            trimEnd: copy.trimEnd,
          });
          const updated = [
            ...state.mediaItems.slice(0, index + 1),
            copy,
            ...state.mediaItems.slice(index + 1),
          ];
          const totalDuration = calculateTotalDuration(updated);
          return {
            mediaItems: updated,
            totalDuration,
            ...autoPosterPatchIfLeadingClipChanged(state, updated, totalDuration),
          };
        });
      },

      // Remove media item
      removeMediaItem: (id) => {
        set((state) => {
          const item = state.mediaItems.find((m) => m.id === id);
          if (item) {
            useLogStore.getState().info('MEDIA', 'メディアアイテムを削除', { id, fileName: item.file.name, type: item.type });
            revokeObjectUrl(item.url);
          }
          const updated = state.mediaItems.filter((m) => m.id !== id);
          const totalDuration = calculateTotalDuration(updated);
          return {
            mediaItems: updated,
            totalDuration,
            ...autoPosterPatchIfLeadingClipChanged(state, updated, totalDuration),
          };
        });
      },

      // Move media item
      moveMediaItem: (index, direction) => {
        set((state) => {
          const items = [...state.mediaItems];
          const targetIndex = direction === 'up' ? index - 1 : index + 1;
          if (targetIndex < 0 || targetIndex >= items.length) return state;
          [items[index], items[targetIndex]] = [items[targetIndex], items[index]];
          // カード間の設定（トランジション・並べて比較）は「何枚目と何枚目の間」に属する。
          // カードを入れ替えても、つなぎ方はその位置に残す（カードと一緒に動かさない）。
          for (const slot of [index, targetIndex]) {
            const original = state.mediaItems[slot];
            items[slot] = {
              ...items[slot],
              transitionToNext: original.transitionToNext ?? null,
              splitCompareToNext: original.splitCompareToNext ?? null,
            };
          }
          // ディゾルブの重なり（両クリップ長でクランプ）や比較ペアの長さ（長いほう）は
          // 並びで変わるため、総尺も取り直す。
          const totalDuration = calculateTotalDuration(items);
          return {
            mediaItems: items,
            totalDuration,
            ...autoPosterPatchIfLeadingClipChanged(state, items, totalDuration),
          };
        });
      },

      // Generic update
      updateMediaItem: (id, updates) => {
        set((state) => {
          const updated = state.mediaItems.map((item) =>
            item.id === id ? { ...item, ...updates } : item
          );
          const totalDuration = calculateTotalDuration(updated);
          return {
            mediaItems: updated,
            totalDuration,
            ...autoPosterPatchIfLeadingClipChanged(state, updated, totalDuration),
          };
        });
      },

      // Set video duration when loaded
      setVideoDuration: (id, originalDuration) => {
        useLogStore.getState().info('MEDIA', '動画の長さを設定', { id, originalDuration });
        set((state) => {
          const updated = state.mediaItems.map((item): MediaItem => {
            if (item.id !== id) return item;
            const isInitialized = item.originalDuration > 0;
            const newTrimStart = isInitialized ? item.trimStart : 0;
            const newTrimEnd = isInitialized && item.trimEnd > 0 ? item.trimEnd : originalDuration;
            const sourceDuration = newTrimEnd - newTrimStart;
            if (item.type !== 'video') {
              return {
                ...item,
                originalDuration,
                trimStart: newTrimStart,
                trimEnd: newTrimEnd,
                duration: sourceDuration > 0 ? sourceDuration : originalDuration,
              };
            }
            const timelineDuration = computeVideoTimelineDurationFromTrim({
              trimStart: newTrimStart,
              trimEnd: newTrimEnd > newTrimStart ? newTrimEnd : originalDuration,
              originalDuration,
              playbackSpeed: item.playbackSpeed,
            });
            // 初回尺確定・auto は開始+0.2s。manual は範囲外なら auto へ
            const thumb = resolveThumbnailAfterTrimChange({
              mode: item.thumbnailMode,
              thumbnailSourceTime: item.thumbnailSourceTime,
              sourceTrimStart: newTrimStart,
              sourceTrimEnd: newTrimEnd,
            });
            // 初回 or 明示 auto は常に自動位置を確定（manual 維持は上記で範囲内のみ）
            const useAuto =
              item.thumbnailMode !== 'manual'
              || !isInitialized
              || thumb.fellBackToAuto;
            return {
              ...item,
              originalDuration,
              trimStart: newTrimStart,
              trimEnd: newTrimEnd,
              duration: timelineDuration > 0
                ? timelineDuration
                : computeVideoTimelineDurationFromTrim({
                  trimStart: 0,
                  trimEnd: originalDuration,
                  originalDuration,
                  playbackSpeed: item.playbackSpeed,
                }),
              thumbnailMode: useAuto ? 'auto' : 'manual',
              thumbnailSourceTime: useAuto
                ? computeAutoThumbnailSourceTime(newTrimStart, newTrimEnd)
                : (item.thumbnailSourceTime ?? thumb.thumbnailSourceTime),
            };
          });
          const totalDuration = calculateTotalDuration(updated);
          return {
            mediaItems: updated,
            totalDuration,
            ...autoPosterPatchIfLeadingClipChanged(state, updated, totalDuration),
          };
        });
      },

      // Set source dimensions (called when video/image metadata loads)
      setMediaSourceDimensions: (id, sourceWidth, sourceHeight) => {
        if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight)
          || sourceWidth <= 0 || sourceHeight <= 0) {
          return;
        }
        set((state) => {
          const updated = state.mediaItems.map((item) => {
            if (item.id !== id) return item;
            if (item.sourceWidth === sourceWidth && item.sourceHeight === sourceHeight) {
              return item;
            }
            return { ...item, sourceWidth, sourceHeight };
          });
          return { mediaItems: updated };
        });
      },

      // Update video trim
      updateVideoTrim: (id, type, value) => {
        set((state) => {
          const updated = state.mediaItems.map((item) => {
            if (item.id !== id) return item;
            const start = type === 'start' ? value : item.trimStart;
            const end = type === 'end' ? value : item.trimEnd;
            const validated = validateTrim(start, end, item.originalDuration);
            if (item.type !== 'video') {
              return {
                ...item,
                trimStart: validated.start,
                trimEnd: validated.end,
                duration: validated.duration,
              };
            }
            // 手動位置が範囲外なら auto へ。auto は開始+0.2s を再計算
            const thumb = resolveThumbnailAfterTrimChange({
              mode: item.thumbnailMode,
              thumbnailSourceTime: item.thumbnailSourceTime,
              sourceTrimStart: validated.start,
              sourceTrimEnd: validated.end,
            });
            if (thumb.fellBackToAuto) {
              useLogStore.getState().info('MEDIA', '手動サムネイルが範囲外のため自動へ戻した', {
                id,
                previousTime: item.thumbnailSourceTime,
                newTime: thumb.thumbnailSourceTime,
              });
            }
            return {
              ...item,
              trimStart: validated.start,
              trimEnd: validated.end,
              duration: computeVideoTimelineDurationFromTrim({
                trimStart: validated.start,
                trimEnd: validated.end,
                originalDuration: item.originalDuration,
                playbackSpeed: item.playbackSpeed,
              }),
              thumbnailMode: thumb.thumbnailMode,
              thumbnailSourceTime: thumb.thumbnailSourceTime,
            };
          });
          const totalDuration = calculateTotalDuration(updated);
          return {
            mediaItems: updated,
            totalDuration,
            ...autoPosterPatchIfLeadingClipChanged(state, updated, totalDuration),
          };
        });
      },

      setVideoThumbnailManual: (id, sourceTime) => {
        if (!Number.isFinite(sourceTime)) return false;
        let applied = false;
        set((state) => {
          const updated = state.mediaItems.map((item) => {
            if (item.id !== id || item.type !== 'video') return item;
            const end = item.trimEnd > item.trimStart
              ? item.trimEnd
              : (item.originalDuration > 0 ? item.originalDuration : item.trimStart);
            if (sourceTime < item.trimStart || sourceTime >= end) {
              return item;
            }
            applied = true;
            useLogStore.getState().info('MEDIA', '動画サムネイルを手動設定', {
              id,
              sourceTime,
              previousMode: item.thumbnailMode ?? 'auto',
            });
            return {
              ...item,
              thumbnailMode: 'manual' as const,
              thumbnailSourceTime: sourceTime,
            };
          });
          return applied ? { mediaItems: updated } : state;
        });
        return applied;
      },

      resetVideoThumbnailToAuto: (id) => {
        set((state) => {
          const updated = state.mediaItems.map((item) => {
            if (item.id !== id || item.type !== 'video') return item;
            const end = item.trimEnd > item.trimStart
              ? item.trimEnd
              : (item.originalDuration > 0 ? item.originalDuration : item.trimStart);
            const thumbnailSourceTime = computeAutoThumbnailSourceTime(item.trimStart, end);
            useLogStore.getState().info('MEDIA', '動画サムネイルを自動設定に戻す', {
              id,
              thumbnailSourceTime,
              previousMode: item.thumbnailMode ?? 'auto',
            });
            return {
              ...item,
              thumbnailMode: 'auto' as const,
              thumbnailSourceTime,
            };
          });
          return { mediaItems: updated };
        });
      },

      setProjectPosterManual: (timelineTime, dataUrl, aspectRatio) => {
        if (!Number.isFinite(timelineTime)) return;
        const t = Math.max(0, timelineTime);
        useLogStore.getState().info('MEDIA', 'プロジェクトポスターを手動設定', {
          timelineTime: t,
          hasImage: Boolean(dataUrl),
          aspectRatio,
        });
        set({
          projectPosterMode: 'manual',
          projectPosterTimelineTime: t,
          projectPosterDataUrl: dataUrl,
          projectPosterAspectRatio: aspectRatio,
        });
      },

      resetProjectPosterToAuto: (totalDuration, dataUrl = null, aspectRatio) => {
        const t = computeAutoProjectPosterTimelineTime(totalDuration);
        useLogStore.getState().info('MEDIA', 'プロジェクトポスターを自動設定に戻す', {
          timelineTime: t,
          hasImage: Boolean(dataUrl),
          aspectRatio,
        });
        set((state) => ({
          projectPosterMode: 'auto',
          projectPosterTimelineTime: t,
          projectPosterDataUrl: dataUrl ?? null,
          projectPosterAspectRatio: aspectRatio ?? state.projectPosterAspectRatio,
        }));
      },

      setProjectPosterDataUrl: (dataUrl, aspectRatio) => {
        set((state) => ({
          projectPosterDataUrl: dataUrl,
          projectPosterAspectRatio: aspectRatio ?? state.projectPosterAspectRatio,
        }));
      },

      reconcileProjectPosterAspectRatio: (aspectRatio, totalDuration) => {
        let resetManual = false;
        set((state) => {
          if (
            state.projectPosterMode === 'manual'
            && state.projectPosterAspectRatio === aspectRatio
          ) {
            return state;
          }
          resetManual = state.projectPosterMode === 'manual';
          const timelineTime = computeAutoProjectPosterTimelineTime(totalDuration);
          useLogStore.getState().info(
            'MEDIA',
            resetManual
              ? '動画形式変更で手動ポスターの比率が不一致のため自動へ戻した'
              : '動画形式変更に合わせて自動ポスターを再取得',
            {
              previousAspectRatio: state.projectPosterAspectRatio,
              aspectRatio,
              timelineTime,
            },
          );
          return {
            projectPosterMode: 'auto',
            projectPosterTimelineTime: timelineTime,
            projectPosterDataUrl: null,
            projectPosterAspectRatio: aspectRatio,
          };
        });
        return resetManual;
      },

      // Update image duration
      updateImageDuration: (id, duration) => {
        const safeDuration = normalizeImageDuration(duration);
        set((state) => {
          const updated = state.mediaItems.map((item) =>
            item.id === id ? { ...item, duration: safeDuration } : item
          );
          const totalDuration = calculateTotalDuration(updated);
          return {
            mediaItems: updated,
            totalDuration,
            ...autoPosterPatchIfLeadingClipChanged(state, updated, totalDuration),
          };
        });
      },

      splitMediaItem: (id, localTimeSec) => {
        set((state) => {
          const index = state.mediaItems.findIndex((item) => item.id === id);
          const source = state.mediaItems[index];
          if (!source || source.type !== 'video' || source.isLocked || state.isClipsLocked
            || !Number.isFinite(localTimeSec)) return state;
          const splitTime = resolveVideoSplitSourceTime(source, localTimeSec);
          if (splitTime == null) return state;
          const range = resolveMediaZoomRange(source);
          const splitScale = resolveMediaScaleFactor(source, localTimeSec);
          const panRange = resolveMediaPanRange(source);
          const splitPosition = resolveMediaPosition(source, localTimeSec);
          const stretchRange = resolveMediaStretchRange(source);
          const splitStretch = resolveMediaStretchFactor(source, localTimeSec);
          const makeThumbnail = (trimStart: number, trimEnd: number) => {
            const { thumbnailMode, thumbnailSourceTime } = resolveThumbnailAfterTrimChange({
              mode: source.thumbnailMode ?? 'auto',
              thumbnailSourceTime: source.thumbnailSourceTime,
              sourceTrimStart: trimStart,
              sourceTrimEnd: trimEnd,
            });
            return { thumbnailMode, thumbnailSourceTime };
          };
          const first: MediaItem = {
            ...source,
            trimEnd: splitTime,
            duration: localTimeSec,
            fadeOut: false,
            transitionToNext: null,
            splitCompareToNext: null,
            ...makeThumbnail(source.trimStart, splitTime),
            ...createMediaZoomRangePatch(range.start, splitScale),
            ...createMediaPanRangePatch(panRange.start, splitPosition),
            ...createMediaStretchRangePatch(stretchRange.start, splitStretch),
          };
          const second: MediaItem = {
            ...source,
            id: generateId(),
            url: URL.createObjectURL(source.file),
            trimStart: splitTime,
            // なめらか接続は分割元の先頭（first）だけが持つ。後半は同じ速さの続きなので持たない。
            duration: source.speedRampIn
              ? computeVideoTimelineDurationFromTrim({
                trimStart: splitTime,
                trimEnd: source.trimEnd,
                originalDuration: source.originalDuration,
                playbackSpeed: source.playbackSpeed,
              })
              : source.duration - localTimeSec,
            speedRampIn: undefined,
            speedRampFromSpeed: undefined,
            fadeIn: false,
            isLocked: false,
            isTransformOpen: false,
            ...makeThumbnail(splitTime, source.trimEnd),
            ...createMediaZoomRangePatch(splitScale, range.end),
            ...createMediaPanRangePatch(splitPosition, panRange.end),
            ...createMediaStretchRangePatch(splitStretch, stretchRange.end),
          };
          const updated = [...state.mediaItems.slice(0, index), first, second, ...state.mediaItems.slice(index + 1)];
          const totalDuration = calculateTotalDuration(updated);
          return {
            mediaItems: updated,
            totalDuration,
            ...autoPosterPatchIfLeadingClipChanged(state, updated, totalDuration),
          };
        });
      },

      inheritPreviousZoom: (id) => {
        set((state) => {
          const index = state.mediaItems.findIndex((item) => item.id === id);
          if (index <= 0 || state.isClipsLocked || state.mediaItems[index].isLocked) return state;
          const patch = createMediaZoomHoldPatch(state.mediaItems[index - 1]);
          return { mediaItems: state.mediaItems.map((item, i) => i === index ? { ...item, ...patch } : item) };
        });
      },

      inheritPreviousPan: (id) => {
        set((state) => {
          const index = state.mediaItems.findIndex((item) => item.id === id);
          if (index <= 0 || state.isClipsLocked || state.mediaItems[index].isLocked) return state;
          const patch = createMediaPanHoldPatch(state.mediaItems[index - 1]);
          return { mediaItems: state.mediaItems.map((item, i) => i === index ? { ...item, ...patch } : item) };
        });
      },

      // Transform - Scale
      updateScale: (id, scale) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.isLocked || state.isClipsLocked) return item;
            return { ...item, ...createMediaStartScalePatch(item, scale) };
          }),
        }));
      },

      updateStretch: (id, patch) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.isLocked || state.isClipsLocked) return item;
            return { ...item, ...createMediaStartStretchPatch(item, patch) };
          }),
        }));
      },

      updateZoomDirection: (id, direction) => {
        const zoomDirection = normalizeMediaZoomDirection(direction);
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.isLocked || state.isClipsLocked) return item;
            const range = resolveMediaZoomRange(item);
            if (zoomDirection === 'none') {
              return { ...item, ...createMediaZoomRangePatch(range.start, range.start) };
            }
            const amount = Math.abs(range.end - range.start) < 1e-9
              ? normalizeMediaZoomAmount(item.zoomAmount)
              : Math.max(range.start, range.end) / Math.min(range.start, range.end);
            return { ...item, ...createMediaZoomRangePatch(
              range.start, zoomDirection === 'in' ? range.start * amount : range.start / amount,
            ) };
          }),
        }));
      },

      updateZoomAmount: (id, amount) => {
        const zoomAmount = normalizeMediaZoomAmount(amount);
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.isLocked || state.isClipsLocked) return item;
            const { start } = resolveMediaZoomRange(item);
            const direction = normalizeMediaZoomDirection(item.zoomDirection);
            return { ...item, ...createMediaZoomRangePatch(start,
              direction === 'in' ? start * zoomAmount : direction === 'out' ? start / zoomAmount : start) };
          }),
        }));
      },

      updateZoomEndpoint: (id, endpoint, scale) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.isLocked || state.isClipsLocked) return item;
            const range = resolveMediaZoomRange(item);
            return { ...item, ...createMediaZoomRangePatch(
              endpoint === 'start' ? scale : range.start,
              endpoint === 'end' ? scale : range.end,
            ) };
          }),
        }));
      },

      // Transform - Position
      updatePosition: (id, axis, value) => {
        const validated = validatePosition(value);
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id) return item;
            return axis === 'x'
              ? { ...item, positionX: validated }
              : { ...item, positionY: validated };
          }),
        }));
      },

      updatePanEndpoint: (id, endpoint, axis, value) => {
        if (!Number.isFinite(value)) return;
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.isLocked || state.isClipsLocked) return item;
            return { ...item, ...createMediaPanEndpointPatch(item, endpoint, axis, value) };
          }),
        }));
      },

      updateMotionPoint: (id, point, patch) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.isLocked || state.isClipsLocked) return item;
            return { ...item, ...createMediaMotionPointPatch(item, point, patch) };
          }),
        }));
      },

      setMotionEnd: (id, end) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.isLocked || state.isClipsLocked) return item;
            return { ...item, ...createMediaMotionEndPatch(item, end) };
          }),
        }));
      },

      inheritPreviousComposition: (id) => {
        set((state) => {
          const index = state.mediaItems.findIndex((item) => item.id === id);
          if (index <= 0 || state.isClipsLocked || state.mediaItems[index].isLocked) return state;
          const previousEnd = resolvePreviousComposition(state.mediaItems[index - 1]);
          return {
            mediaItems: state.mediaItems.map((item, i) => (
              i === index ? { ...item, ...createInheritCompositionPatch(item, previousEnd) } : item
            )),
          };
        });
      },

      // Transform - Rotation（90 度単位で1段階進める。0→90→180→270→0）
      rotateClip: (id) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, rotation: getNextRotation(item.rotation) } : item
          ),
        }));
      },

      // Transform - Blur（1080p基準px。preview/exportではCanvas実寸へ比例変換）
      updateBlur: (id, blur) => {
        const normalized = normalizeMediaBlur(blur);
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, blur: normalized } : item
          ),
        }));
      },

      // Color（standard 限定 UI。描画は mediaColor.ts / mediaColorRenderer.ts）
      updateColorAdjust: (id, patch) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id
              ? { ...item, colorAdjust: normalizeMediaColorAdjust({ ...resolveMediaColorAdjust(item.colorAdjust), ...patch }) }
              : item
          ),
        }));
      },

      applyColorMatch: (id, match, adjust) => {
        const normalizedMatch = normalizeMediaColorMatch(match);
        const normalizedAdjust = normalizeMediaColorAdjust(adjust);
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, colorMatch: normalizedMatch, colorAdjust: normalizedAdjust } : item
          ),
        }));
      },

      updateColorMatchStrength: (id, strength) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id) return item;
            const current = normalizeMediaColorMatch(item.colorMatch);
            if (!current) return item;
            return { ...item, colorMatch: { ...current, strength: normalizeMediaColorMatchStrength(strength) } };
          }),
        }));
      },

      clearColorMatch: (id) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, colorMatch: null } : item
          ),
        }));
      },

      resetColor: (id) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, colorAdjust: undefined, colorMatch: null } : item
          ),
        }));
      },

      setBulkColorEnabled: (enabled) => {
        set({ bulkColorEnabled: Boolean(enabled) });
      },

      updateBulkColorAdjust: (patch) => {
        set((state) => {
          const nextAdjust = normalizeMediaColorAdjust({
            ...resolveMediaColorAdjust(state.bulkColorAdjust),
            ...patch,
          });
          return {
            bulkColorAdjust: nextAdjust,
            bulkColorEnabled: nextAdjust ? true : state.bulkColorEnabled,
            bulkColorPresetId: null,
          };
        });
      },

      applyBulkColorPreset: (presetId, strength = MEDIA_COLOR_PRESET_STRENGTH_DEFAULT) => {
        const preset = findMediaColorPreset(presetId);
        if (!preset) return;
        const normalizedStrength = normalizeMediaColorPresetStrength(strength);
        const scaled = scaleMediaColorAdjust(preset.adjust, normalizedStrength);
        set({
          bulkColorEnabled: true,
          bulkColorAdjust: scaled,
          bulkColorPresetId: preset.id,
          bulkColorPresetStrength: normalizedStrength,
        });
      },

      setBulkColorPresetStrength: (strength) => {
        set((state) => {
          const preset = findMediaColorPreset(state.bulkColorPresetId);
          const normalizedStrength = normalizeMediaColorPresetStrength(strength);
          if (!preset) {
            return { bulkColorPresetStrength: normalizedStrength };
          }
          return {
            bulkColorEnabled: true,
            bulkColorAdjust: scaleMediaColorAdjust(preset.adjust, normalizedStrength),
            bulkColorPresetStrength: normalizedStrength,
          };
        });
      },

      resetBulkColor: () => {
        set({
          bulkColorEnabled: false,
          bulkColorAdjust: undefined,
          bulkColorPresetId: null,
          bulkColorPresetStrength: MEDIA_COLOR_PRESET_STRENGTH_DEFAULT,
        });
      },

      // Reset transform
      resetTransform: (id, type) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.isLocked || state.isClipsLocked) return item;
            if (type === 'scale') {
              // 100%（縦横比そのまま）へ。固定表示なら終了も連動し、動いていれば開始だけ
              return {
                ...item,
                ...createMediaStartScalePatch(item, 1),
                ...createMediaStartStretchPatch(item, { x: 1, y: 1 }),
              };
            }
            if (type === 'zoom') {
              const { start } = resolveMediaZoomRange(item);
              const stretchStart = resolveMediaStretchRange(item).start;
              return {
                ...item,
                ...createMediaZoomRangePatch(start, start),
                ...createMediaStretchRangePatch(stretchStart, stretchStart),
              };
            }
            if (type === 'zoom-default') {
              return {
                ...item,
                ...createMediaZoomRangePatch(1, 1),
                ...createMediaStretchRangePatch(undefined, undefined),
              };
            }
            if (type === 'composition-default') {
              return { ...item, ...createDefaultCompositionPatch() };
            }
            if (type === 'pan') {
              // 開始位置で固定（移動を止める）
              const { start } = resolveMediaPanRange(item);
              return { ...item, ...createMediaPanRangePatch(start, start) };
            }
            if (type === 'x') return { ...item, positionX: 0 };
            if (type === 'y') return { ...item, positionY: 0 };
            if (type === 'rotation') return { ...item, rotation: 0 };
            if (type === 'blur') return { ...item, blur: 0 };
            return item;
          }),
        }));
      },

      // Toggle transform panel
      toggleTransformPanel: (id) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, isTransformOpen: !item.isTransformOpen } : item
          ),
        }));
      },

      // Audio - Volume (max MEDIA_VOLUME_MAX = 300%)
      updateVolume: (id, volume) => {
        set((state) => ({
          bulkVideoVolumeEnabled: false,
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, volume: clampMediaVolume(volume) } : item
          ),
        }));
      },

      updateBgmKeepRatio: (id, ratio) => {
        const normalized = normalizeBgmKeepRatio(ratio);
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.type !== 'video') return item;
            return { ...item, bgmKeepRatio: normalized >= 1 ? undefined : normalized };
          }),
        }));
      },

      updateVoiceKeepRatio: (id, ratio) => {
        const normalized = normalizeBgmKeepRatio(ratio);
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.type !== 'video') return item;
            return { ...item, voiceKeepRatio: normalized >= 1 ? undefined : normalized };
          }),
        }));
      },

      updateBgmKeepCurve: (id, curve) => {
        const normalized = normalizeBgmKeepCurve(curve);
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.type !== 'video') return item;
            return { ...item, bgmKeepCurve: normalized };
          }),
        }));
      },

      updateAudioEffect: (id, effect) => {
        const normalized = normalizeAudioEffectSettings(effect);
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => (
            item.id === id && item.type === 'video' ? { ...item, audioEffect: normalized } : item
          )),
        }));
      },

      setBulkVideoAudioEffect: (patch) => {
        set((state) => ({
          bulkVideoAudioEffect: normalizeBulkAudioEffect({ ...state.bulkVideoAudioEffect, ...patch }),
        }));
      },

      clearVideoAudioEffects: () => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => (
            item.audioEffect ? { ...item, audioEffect: undefined } : item
          )),
        }));
      },

      setBulkVideoVolumeEnabled: (enabled) => {
        set((state) => {
          if (!enabled) {
            return { bulkVideoVolumeEnabled: false };
          }
          const volume = clampMediaVolume(state.bulkVideoVolume);
          return {
            bulkVideoVolumeEnabled: true,
            bulkVideoVolume: volume,
            mediaItems: state.mediaItems.map((item) =>
              item.type === 'video' ? { ...item, volume } : item
            ),
          };
        });
      },

      setBulkVideoVolume: (volume) => {
        const next = clampMediaVolume(volume);
        set((state) => {
          if (!state.bulkVideoVolumeEnabled) {
            return { bulkVideoVolume: next };
          }
          return {
            bulkVideoVolume: next,
            mediaItems: state.mediaItems.map((item) =>
              item.type === 'video' ? { ...item, volume: next } : item
            ),
          };
        });
      },

      setVideoAudioNormalizeEnabled: (enabled) => {
        set((state) => ({
          videoAudioNormalizeEnabled: Boolean(enabled),
          mediaItems: enabled
            ? state.mediaItems
            : state.mediaItems.map((item) =>
              item.type === 'video' ? { ...item, audioNormalizeGain: 1 } : item
            ),
        }));
      },

      setVideoAudioNormalizeMode: (mode) => {
        set({ videoAudioNormalizeMode: normalizeVideoAudioNormalizeMode(mode) });
      },

      setVideoAudioNormalizeParticipating: (id, participating) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id && item.type === 'video'
              ? {
                ...item,
                audioNormalizeEnabled: Boolean(participating),
                audioNormalizeGain: participating ? item.audioNormalizeGain : 1,
              }
              : item
          ),
        }));
      },

      applyVideoNormalizeGains: (gains) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.type !== 'video') return item;
            const nextGain = Number.isFinite(gains[item.id]) ? gains[item.id] : 1;
            if (item.audioNormalizeGain === nextGain) return item;
            return { ...item, audioNormalizeGain: nextGain };
          }),
        }));
      },

      // Audio - Mute
      toggleMute: (id) => {
        set((state) => ({
          bulkVideoMuted: false,
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, isMuted: !item.isMuted } : item
          ),
        }));
      },

      updateVideoPlaybackSpeed: (id, speed) => {
        const nextSpeed = normalizeVideoPlaybackSpeed(speed);
        useLogStore.getState().info('MEDIA', '動画再生速度を更新', { id, speed: nextSpeed });
        set((state) => {
          const updated = state.mediaItems.map((item) => {
            if (item.id !== id || item.type !== 'video') return item;
            return {
              ...item,
              playbackSpeed: nextSpeed,
              duration: computeVideoTimelineDurationFromTrim({
                trimStart: item.trimStart,
                trimEnd: item.trimEnd,
                originalDuration: item.originalDuration,
                playbackSpeed: nextSpeed,
              }),
            };
          });
          const totalDuration = calculateTotalDuration(updated);
          return {
            mediaItems: updated,
            totalDuration,
            ...autoPosterPatchIfLeadingClipChanged(state, updated, totalDuration),
          };
        });
      },

      updateVideoSpeedRampIn: (id, enabled) => {
        useLogStore.getState().info('MEDIA', '速度のなめらか接続を更新', { id, enabled });
        set((state) => {
          const updated = state.mediaItems.map((item) => {
            if (item.id !== id || item.type !== 'video') return item;
            return {
              ...item,
              speedRampIn: enabled ? true : undefined,
              speedRampDuration: normalizeSpeedRampDuration(item.speedRampDuration),
              // 開始速度と尺は set の同期（syncVideoSpeedRampItems）で並びから取り直す
            };
          });
          return { mediaItems: updated };
        });
      },

      updateVideoSpeedRampDuration: (id, duration) => {
        const nextDuration = normalizeSpeedRampDuration(duration);
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id && item.type === 'video'
              ? { ...item, speedRampDuration: nextDuration }
              : item
          ),
        }));
      },

      updateVideoShowSpeedBadge: (id, show) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.type !== 'video') return item;
            const pos = normalizeSpeedBadgePosition(
              item.speedBadgePositionX,
              item.speedBadgePositionY,
            );
            return {
              ...item,
              showSpeedBadge: Boolean(show),
              // 初回 ON 時に既定位置・文言スタイルを埋める
              speedBadgePositionX: item.speedBadgePositionX ?? pos.x,
              speedBadgePositionY: item.speedBadgePositionY ?? pos.y,
              speedBadgeLabelStyle:
                item.speedBadgeLabelStyle ?? DEFAULT_SPEED_BADGE_LABEL_STYLE,
            };
          }),
        }));
      },

      updateVideoSpeedBadgeLabelStyle: (id, style) => {
        const next = normalizeSpeedBadgeLabelStyle(style);
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id && item.type === 'video'
              ? { ...item, speedBadgeLabelStyle: next }
              : item
          ),
        }));
      },

      updateVideoSpeedBadgePosition: (id, axis, value) => {
        const safe = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
        set((state) => ({
          mediaItems: state.mediaItems.map((item) => {
            if (item.id !== id || item.type !== 'video') return item;
            const pos = normalizeSpeedBadgePosition(
              item.speedBadgePositionX,
              item.speedBadgePositionY,
            );
            return {
              ...item,
              speedBadgePositionX: axis === 'x' ? safe : pos.x,
              speedBadgePositionY: axis === 'y' ? safe : pos.y,
            };
          }),
        }));
      },

      applyVideoSpeedBadgePreset: (id, preset) => {
        const pos = resolveSpeedBadgePresetPosition(preset);
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id && item.type === 'video'
              ? {
                ...item,
                speedBadgePositionX: pos.x,
                speedBadgePositionY: pos.y,
              }
              : item
          ),
        }));
      },

      setAllVideosMuted: (muted) => {
        set((state) => ({
          bulkVideoMuted: muted,
          mediaItems: state.mediaItems.map((item) =>
            item.type === 'video' ? { ...item, isMuted: muted } : item
          ),
        }));
      },

      // Fade In
      toggleFadeIn: (id, enabled) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, fadeIn: enabled } : item
          ),
        }));
      },

      // Fade Out
      toggleFadeOut: (id, enabled) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, fadeOut: enabled } : item
          ),
        }));
      },

      // Fade Duration - In
      updateFadeInDuration: (id, duration) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, fadeInDuration: duration } : item
          ),
        }));
      },

      // Fade Duration - Out
      updateFadeOutDuration: (id, duration) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, fadeOutDuration: duration } : item
          ),
        }));
      },

      // Item lock
      toggleItemLock: (id) => {
        set((state) => ({
          mediaItems: state.mediaItems.map((item) =>
            item.id === id ? { ...item, isLocked: !item.isLocked } : item
          ),
        }));
      },

      // Clips section lock
      toggleClipsLock: () => {
        set((state) => {
          const nextIsClipsLocked = !state.isClipsLocked;
          return {
            isClipsLocked: nextIsClipsLocked,
            // 旧 save/restore 契約との互換用 alias。
            // 関連する操作では isClipsLocked と同期する。
            isLocked: nextIsClipsLocked,
          };
        });
      },

      // Clear all
      clearAllMedia: () => {
        const { mediaItems } = get();
        useLogStore.getState().info('MEDIA', '全メディアをクリア', { itemCount: mediaItems.length });
        mediaItems.forEach((item) => revokeObjectUrl(item.url));
        set({
          mediaItems: [],
          totalDuration: 0,
          isClipsLocked: false,
          isLocked: false,
          projectPosterMode: 'auto',
          projectPosterTimelineTime: 0.2,
          projectPosterDataUrl: null,
          projectPosterAspectRatio: 'landscape',
        });
      },

      resetBulkVideoAudioSettings: () => {
        useLogStore.getState().info('MEDIA', '動画の一括音設定を初期化');
        set({
          bulkVideoMuted: false,
          bulkVideoVolumeEnabled: false,
          bulkVideoVolume: 1,
          videoAudioNormalizeEnabled: false,
          videoAudioNormalizeMode: DEFAULT_VIDEO_AUDIO_NORMALIZE_MODE,
          bulkVideoAudioEffect: DEFAULT_BULK_AUDIO_EFFECT,
        });
      },

      // Restore from save (isLockedのエイリアス)
      isLocked: false,
      restoreFromSave: (items, isLocked, poster, audioSettings, colorSettings) => {
        const { mediaItems } = get();
        // 既存のURLを解放
        mediaItems.forEach((item) => revokeObjectUrl(item.url));
        const totalDuration = calculateTotalDuration(items);
        const mode = poster?.mode === 'manual' ? 'manual' as const : 'auto' as const;
        const timelineTime = mode === 'manual' && Number.isFinite(poster?.timelineTime)
          ? Math.max(0, poster!.timelineTime as number)
          : computeAutoProjectPosterTimelineTime(totalDuration);
        const aspectRatio = normalizeAspectRatio(poster?.aspectRatio);
        set({
          mediaItems: items,
          totalDuration,
          isClipsLocked: isLocked,
          isLocked,
          projectPosterMode: mode,
          projectPosterTimelineTime: timelineTime,
          projectPosterDataUrl: poster?.dataUrl ?? null,
          projectPosterAspectRatio: aspectRatio,
          bulkVideoMuted: resolveSavedBulkMuted(
            audioSettings?.bulkVideoMuted,
            areAllExistingVideosMuted(items),
          ),
          bulkVideoVolumeEnabled: Boolean(audioSettings?.bulkVideoVolumeEnabled),
          bulkVideoVolume: clampMediaVolume(audioSettings?.bulkVideoVolume ?? 1),
          videoAudioNormalizeEnabled: Boolean(audioSettings?.videoAudioNormalizeEnabled),
          videoAudioNormalizeMode: normalizeVideoAudioNormalizeMode(audioSettings?.videoAudioNormalizeMode),
          bulkVideoAudioEffect: normalizeBulkAudioEffect(audioSettings?.bulkVideoAudioEffect),
          bulkColorEnabled: Boolean(colorSettings?.bulkColorEnabled),
          bulkColorAdjust: normalizeMediaColorAdjust(colorSettings?.bulkColorAdjust),
          bulkColorPresetId: null,
          bulkColorPresetStrength: MEDIA_COLOR_PRESET_STRENGTH_DEFAULT,
          clipListRestoreEpoch: get().clipListRestoreEpoch + 1,
        });
      },
    });
    },
    { name: 'media-store' }
  )
);

export default useMediaStore;
