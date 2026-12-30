/**
 * @file projectStore.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description Project save/load store
 */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import type {
  BulkAudioEffect,
  MediaColorAdjust,
  MediaItem,
  AudioTrack,
  BgmClip,
  Caption,
  CaptionSettings,
  NarrationClip,
  VideoTitleSettings,
  WatermarkOverlay,
  EndrollOverlay,
} from '../types';
import {
  getProjectPersistenceAdapter,
  type ProjectData,
  type SaveSlot,
  type ManualSaveSlot,
  type ManualProjectSummary,
  type SerializedMediaItem,
  type SerializedAudioTrack,
  type SerializedCaption,
  type SerializedNarrationClip,
  type SerializedWatermarkOverlay,
  type SerializedEndrollOverlay,
} from './projectPersistence';
import type {
  ProjectLaunchContext,
  ProjectPersistenceHealthSnapshot,
  ProjectPersistenceMode,
} from './projectPersistenceHealth';
import { useLogStore } from './logStore';
import { useAudioStore } from './audioStore';
import { createDiagnosticId } from '../utils/diagnostics';
import versionData from '../../version.json';
import { useUIStore } from './uiStore';
import { normalizeNarrationTtsEngine } from '../utils/gemini38Tts';
import { normalizeScriptPrompt } from '../utils/narrationScript';
import { useCanvasStore, normalizeAspectRatio, type AspectRatio } from './canvasStore';
import { normalizeExportFrameInterpolation, normalizeExportFrameRate } from '../utils/exportFrameRate';
import { useMediaStore } from './mediaStore';
import { useCaptionStore } from './captionStore';
import { useOverlayStore } from './overlayStore';
import { normalizeMediaBlur, normalizeRotation } from '../utils/canvas';
import { normalizeVideoTitleSettings } from '../utils/videoTitle';
import { normalizeWatermarkOverlay } from '../utils/watermarkOverlay';
import { normalizeEndrollOverlay } from '../utils/endrollOverlay';
import { migrateLegacySplitComparePairFades, normalizeSplitCompareSettings } from '../utils/splitCompare';
import { compactSaveThumbnail } from '../utils/saveThumbnail';
import { getEndrollDuration } from '../utils/endrollOverlay';
import {
  computeVideoTimelineDurationFromTrim,
  calculateTotalDuration,
  DEFAULT_SPEED_BADGE_LABEL_STYLE,
  normalizeSpeedBadgeLabelStyle,
  normalizeSpeedBadgePosition,
  normalizeVideoPlaybackSpeed,
  normalizeSpeedRampDuration,
} from '../utils';
import { normalizeMediaZoomAmount, normalizeMediaZoomDirection, hasMediaZoomRange, createMediaZoomRangePatch } from '../utils/mediaZoom';
import { hasMediaPanRange, createMediaPanRangePatch } from '../utils/mediaPan';
import { createMediaStretchStoragePatch } from '../utils/mediaStretch';
import { isBgmKeepRatioReducing, normalizeBgmKeepCurve, normalizeBgmKeepRatio } from '../utils/voiceIsolationMix';
import {
  isDefaultBulkAudioEffect,
  normalizeAudioEffectSettings,
  normalizeBulkAudioEffect,
} from '../utils/audioEffects';
import { normalizeMediaColorAdjust, normalizeMediaColorMatch } from '../utils/mediaColor';

import { MEDIA_VOLUME_MAX } from '../utils/mediaVolume';
export function getProjectStoreErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function isStorageQuotaError(error: unknown): boolean {
  const lower = getProjectStoreErrorMessage(error).toLowerCase();
  return (
    lower.includes('quotaexceeded') ||
    lower.includes('quota exceeded') ||
    lower.includes('quota') ||
    lower.includes('storage') ||
    lower.includes('容量')
  );
}

export type SaveFailureRecoveryAction =
  | 'delete-auto-and-retry'
  | 'reset-database-and-retry'
  | 'inspect-media'
  | 'retry';

export type SaveFailureCategory =
  | 'storage-quota'
  | 'indexeddb-open'
  | 'indexeddb-transaction'
  | 'media-serialization'
  | 'unknown';

export interface SaveFailureInfo {
  operationId: string;
  operation: 'manual' | 'auto';
  category: SaveFailureCategory;
  reason: string;
  occurredAt: string;
  recoveryAction: SaveFailureRecoveryAction;
  storageEstimate: { usage: number; quota: number } | null;
  persistenceMode: ProjectPersistenceMode | null;
  launchContext: ProjectLaunchContext | null;
}

export type AutoSaveRuntimeStatus =
  | 'idle'
  | 'running'
  | 'saved'
  | 'skipped-nochange'
  | 'skipped-empty'
  | 'paused-processing'
  | 'failed';

function isLikelyIndexedDbTransactionError(error: unknown): boolean {
  const lower = getProjectStoreErrorMessage(error).toLowerCase();
  return (
    lower.includes('indexeddb') ||
    lower.includes('aborterror') ||
    lower.includes('unknownerror') ||
    lower.includes('invalidstateerror') ||
    lower.includes('transaction') ||
    lower.includes('database')
  );
}

function isLikelyIndexedDbOpenError(error: unknown): boolean {
  const lower = getProjectStoreErrorMessage(error).toLowerCase();
  return (
    lower.includes('open') ||
    lower.includes('versionerror') ||
    lower.includes('notfounderror') ||
    lower.includes('blocked') ||
    lower.includes('upgrade') ||
    lower.includes('データベースを開')
  );
}

function isLikelyMediaSerializationError(error: unknown): boolean {
  const lower = getProjectStoreErrorMessage(error).toLowerCase();
  return (
    lower.includes('ファイルの読み込みに失敗') ||
    lower.includes('ロゴ画像') ||
    lower.includes('ウォーターマーク') ||
    lower.includes('エンドロール') ||
    lower.includes('failed to fetch') ||
    lower.includes('blob') ||
    lower.includes('readasarraybuffer')
  );
}

function classifySaveFailureCategory(error: unknown): SaveFailureCategory {
  if (isStorageQuotaError(error)) {
    return 'storage-quota';
  }
  if (isLikelyMediaSerializationError(error)) {
    return 'media-serialization';
  }
  if (isLikelyIndexedDbOpenError(error)) {
    return 'indexeddb-open';
  }
  if (isLikelyIndexedDbTransactionError(error)) {
    return 'indexeddb-transaction';
  }
  return 'unknown';
}

function isStorageNearQuota(estimate: { usage: number; quota: number } | null): boolean {
  if (!estimate) return false;
  if (!(estimate.quota > 0)) return false;
  return estimate.usage / estimate.quota >= 0.85;
}

function classifySaveFailureRecoveryAction(params: {
  error: unknown;
  estimate: { usage: number; quota: number } | null;
  hasAutoSave: boolean;
}): SaveFailureRecoveryAction {
  if (isStorageQuotaError(params.error) || (params.hasAutoSave && isStorageNearQuota(params.estimate))) {
    return params.hasAutoSave ? 'delete-auto-and-retry' : 'retry';
  }
  if (isLikelyMediaSerializationError(params.error)) {
    return 'inspect-media';
  }
  if (isLikelyIndexedDbTransactionError(params.error)) {
    return params.hasAutoSave ? 'delete-auto-and-retry' : 'reset-database-and-retry';
  }
  return 'retry';
}

async function buildSaveFailureInfo(params: {
  operationId: string;
  operation: 'manual' | 'auto';
  error: unknown;
  hasAutoSave: boolean;
  health: ProjectPersistenceHealthSnapshot | null;
}): Promise<SaveFailureInfo> {
  let estimate: { usage: number; quota: number } | null = null;
  try {
    estimate = await getProjectPersistenceAdapter().getStorageEstimate();
  } catch {
    // ignore estimate failures
  }

  return {
    operationId: params.operationId,
    operation: params.operation,
    category: classifySaveFailureCategory(params.error),
    reason: getProjectStoreErrorMessage(params.error),
    occurredAt: new Date().toISOString(),
    recoveryAction: classifySaveFailureRecoveryAction({
      error: params.error,
      estimate,
      hasAutoSave: params.hasAutoSave,
    }),
    storageEstimate: estimate,
    persistenceMode: params.health?.persistenceMode ?? null,
    launchContext: params.health?.launchContext ?? null,
  };
}

interface ProjectState {
  isSaving: boolean;
  isLoading: boolean;
  lastAutoSave: string | null;
  lastAutoSaveActivityAt: string | null;
  autoSaveRuntimeStatus: AutoSaveRuntimeStatus;
  autoSaveRestartToken: number;
  lastManualSave: string | null;
  autoThumbnailDataUrl: string | null;
  manualProjects: Record<ManualSaveSlot, ManualProjectSummary | null>;
  autoSaveError: string | null;
  lastSaveFailure: SaveFailureInfo | null;
  saveHealth: ProjectPersistenceHealthSnapshot | null;
  saveHealthError: string | null;

  saveProjectManual: (
    mediaItems: MediaItem[],
    isClipsLocked: boolean,
    bgm: AudioTrack | null,
    isBgmLocked: boolean,
    narrations: NarrationClip[],
    isNarrationLocked: boolean,
    captions: Caption[],
    captionSettings: CaptionSettings,
    isCaptionsLocked: boolean,
    bgmClips?: BgmClip[],
    options?: {
      slot?: ManualSaveSlot;
      title?: string;
      thumbnailDataUrl?: string | null;
      expectedSavedAt?: string | null;
    }
  ) => Promise<void>;

  saveProjectAuto: (
    mediaItems: MediaItem[],
    isClipsLocked: boolean,
    bgm: AudioTrack | null,
    isBgmLocked: boolean,
    narrations: NarrationClip[],
    isNarrationLocked: boolean,
    captions: Caption[],
    captionSettings: CaptionSettings,
    isCaptionsLocked: boolean,
    bgmClips?: BgmClip[]
  ) => Promise<boolean>;

  loadProjectFromSlot: (slot: SaveSlot) => Promise<{
    mediaItems: MediaItem[];
    isClipsLocked: boolean;
    bgm: AudioTrack | null;
    isBgmLocked: boolean;
    narrations: NarrationClip[];
    isNarrationLocked: boolean;
    captions: Caption[];
    captionSettings: CaptionSettings;
    isCaptionsLocked: boolean;
    /** 動画タイトル（Issue #211）。旧データは既定値で補完済み */
    videoTitle: VideoTitleSettings;
    /** 範囲指定ウォーターマーク（Issue #210）。旧データは画像なしで補完済み */
    watermarkOverlay: WatermarkOverlay;
    /** エンドロール。旧データは既定値（無効・5秒・黒）で補完済み */
    endrollOverlay: EndrollOverlay;
    bgmClips: BgmClip[];
    bgmAutoAdjustToTimeline: boolean;
    projectPosterMode: 'auto' | 'manual';
    projectPosterTimelineTime?: number;
    projectPosterDataUrl: string | null;
    projectPosterAspectRatio: AspectRatio;
    bulkVideoMuted?: boolean;
    bulkVideoVolumeEnabled: boolean;
    bulkVideoVolume: number;
    videoAudioNormalizeEnabled: boolean;
    videoAudioNormalizeMode: 'mean' | 'loudest';
    bulkColorEnabled: boolean;
    bulkColorAdjust?: MediaColorAdjust;
    bulkBgmMuted?: boolean;
    bulkBgmVolumeEnabled: boolean;
    bulkBgmVolume: number;
    bgmAudioNormalizeEnabled: boolean;
    bgmAudioNormalizeMode: 'mean' | 'loudest';
    bulkNarrationMuted?: boolean;
    bulkNarrationVolumeEnabled: boolean;
    bulkNarrationVolume: number;
    narrationAudioNormalizeEnabled: boolean;
    narrationAudioNormalizeMode: 'mean' | 'loudest';
    bulkVideoAudioEffect: BulkAudioEffect;
    bulkBgmAudioEffect: BulkAudioEffect;
    bulkNarrationAudioEffect: BulkAudioEffect;
  } | null>;

  deleteAllSaves: () => Promise<void>;
  deleteManualProject: (slot: ManualSaveSlot) => Promise<void>;
  deleteAllManualProjects: () => Promise<void>;
  renameManualProject: (slot: ManualSaveSlot, title: string) => Promise<void>;
  deleteAutoSaveOnly: () => Promise<void>;
  resetSaveDatabase: () => Promise<void>;
  refreshSaveInfo: () => Promise<void>;
  refreshSaveHealth: (
    loader?: (() => Promise<ProjectPersistenceHealthSnapshot | null>) | null,
  ) => Promise<void>;
  updateAutoSaveRuntime: (params: {
    status: AutoSaveRuntimeStatus;
    activityAt?: string | null;
  }) => void;
  requestAutoSaveRestart: () => void;
  clearAutoSaveError: () => void;
  clearLastSaveFailure: () => void;
  clearSaveHealthError: () => void;
}

let projectSaveQueue: Promise<void> = Promise.resolve();

function latestManualSavedAt(summaries: Record<ManualSaveSlot, ManualProjectSummary | null>): string | null {
  return Object.values(summaries).reduce<string | null>((latest, item) =>
    item && (!latest || item.savedAt > latest) ? item.savedAt : latest, null);
}

function isValidArrayBuffer(value: unknown): value is ArrayBuffer {
  return Object.prototype.toString.call(value) === '[object ArrayBuffer]';
}

function enqueueProjectSave<T>(task: () => Promise<T>): Promise<T> {
  const run = projectSaveQueue.catch(() => undefined).then(task);
  projectSaveQueue = run.then(() => undefined, () => undefined);
  return run;
}

async function readSerializableFileData(params: {
  file: File;
  fallbackUrl?: string;
  kind: 'メディア' | 'BGM' | 'ナレーション' | 'ウォーターマーク' | 'エンドロール';
}): Promise<ArrayBuffer> {
  const persistence = getProjectPersistenceAdapter();
  try {
    return await persistence.fileToArrayBuffer(params.file);
  } catch (fileError) {
    if (params.fallbackUrl) {
      try {
        const fallbackData = await persistence.blobUrlToArrayBuffer(params.fallbackUrl);
        useLogStore.getState().warn('SYSTEM', '保存用ファイル読み込み失敗のためURLフォールバックを使用', {
          kind: params.kind,
          fileName: params.file.name,
          error: getProjectStoreErrorMessage(fileError),
        });
        return fallbackData;
      } catch (fallbackError) {
        throw new Error(
          `${params.kind}「${params.file.name}」の読み込みに失敗しました`
          + ` (file: ${getProjectStoreErrorMessage(fileError)} / url: ${getProjectStoreErrorMessage(fallbackError)})`
        );
      }
    }

    throw new Error(
      `${params.kind}「${params.file.name}」の読み込みに失敗しました`
      + ` (${getProjectStoreErrorMessage(fileError)})`
    );
  }
}

async function serializeWatermarkOverlay(
  overlay: WatermarkOverlay,
): Promise<SerializedWatermarkOverlay | undefined> {
  if (!(overlay.file instanceof File)) return undefined;
  const fileData = isValidArrayBuffer(overlay.fileData)
    ? overlay.fileData
    : await readSerializableFileData({
      file: overlay.file,
      fallbackUrl: overlay.url ?? undefined,
      kind: 'ウォーターマーク',
    });
  return {
    fileName: overlay.file.name,
    fileType: overlay.file.type,
    fileLastModified: overlay.file.lastModified,
    fileData,
    enabled: overlay.enabled,
    scope: overlay.scope,
    startTime: overlay.startTime,
    endTime: overlay.endTime,
    positionX: overlay.positionX,
    positionY: overlay.positionY,
    size: overlay.size,
    opacity: overlay.opacity,
    rotation: overlay.rotation,
    mask: overlay.mask,
    maskSize: overlay.maskSize,
    feather: overlay.feather,
    fadeIn: overlay.fadeIn,
    fadeOut: overlay.fadeOut,
    fadeInDuration: overlay.fadeInDuration,
    fadeOutDuration: overlay.fadeOutDuration,
  };
}

function deserializeWatermarkOverlay(
  data: SerializedWatermarkOverlay | null | undefined,
): WatermarkOverlay {
  if (!data || !isValidArrayBuffer(data.fileData)) {
    return normalizeWatermarkOverlay(undefined);
  }
  const file = getProjectPersistenceAdapter().arrayBufferToFile(
    data.fileData,
    data.fileName,
    data.fileType,
  );
  return normalizeWatermarkOverlay({
    ...data,
    file,
    url: URL.createObjectURL(file),
    fileData: data.fileData,
  });
}

async function serializeEndrollOverlay(
  endroll: EndrollOverlay,
): Promise<SerializedEndrollOverlay | undefined> {
  if (!(endroll.file instanceof File)) return undefined;
  const fileData = isValidArrayBuffer(endroll.fileData)
    ? endroll.fileData
    : await readSerializableFileData({
      file: endroll.file,
      fallbackUrl: endroll.url ?? undefined,
      kind: 'エンドロール',
    });
  return {
    fileName: endroll.file.name,
    fileType: endroll.file.type,
    fileLastModified: endroll.file.lastModified,
    fileData,
    enabled: endroll.enabled,
    durationSec: endroll.durationSec,
    backgroundMode: endroll.backgroundMode,
    backgroundColor: endroll.backgroundColor,
    bgmFadeOut: endroll.bgmFadeOut,
    positionX: endroll.positionX,
    positionY: endroll.positionY,
    size: endroll.size,
    opacity: endroll.opacity,
    rotation: endroll.rotation,
    mask: endroll.mask,
    maskSize: endroll.maskSize,
    feather: endroll.feather,
    fadeIn: endroll.fadeIn,
    fadeOut: endroll.fadeOut,
    fadeInDuration: endroll.fadeInDuration,
    fadeOutDuration: endroll.fadeOutDuration,
  };
}

function deserializeEndrollOverlay(
  data: SerializedEndrollOverlay | null | undefined,
): EndrollOverlay {
  if (!data || !isValidArrayBuffer(data.fileData)) {
    return normalizeEndrollOverlay(undefined);
  }
  const file = getProjectPersistenceAdapter().arrayBufferToFile(
    data.fileData,
    data.fileName,
    data.fileType,
  );
  return normalizeEndrollOverlay({
    ...data,
    file,
    url: URL.createObjectURL(file),
    fileData: data.fileData,
  });
}

async function serializeMediaItem(item: MediaItem): Promise<SerializedMediaItem> {
  const fileData = isValidArrayBuffer(item.fileData) ? item.fileData : await readSerializableFileData({
    file: item.file,
    fallbackUrl: item.url,
    kind: 'メディア',
  });
  return {
    id: item.id,
    fileName: item.file.name,
    fileType: item.file.type,
    fileData,
    type: item.type,
    volume: item.volume,
    isMuted: item.isMuted,
    fadeIn: item.fadeIn,
    fadeOut: item.fadeOut,
    fadeInDuration: item.fadeInDuration,
    fadeOutDuration: item.fadeOutDuration,
    duration: item.duration,
    originalDuration: item.originalDuration,
    trimStart: item.trimStart,
    trimEnd: item.trimEnd,
    scale: item.scale,
    zoomDirection: item.zoomDirection === 'in' || item.zoomDirection === 'out'
      ? item.zoomDirection
      : undefined,
    zoomAmount: item.zoomDirection === 'in' || item.zoomDirection === 'out'
      ? normalizeMediaZoomAmount(item.zoomAmount)
      : undefined,
    ...(hasMediaZoomRange(item) ? createMediaZoomRangePatch(item.zoomStartScale!, item.zoomEndScale!) : {}),
    positionX: item.positionX,
    positionY: item.positionY,
    ...(hasMediaPanRange(item) ? {
      panEndPositionX: item.panEndPositionX,
      panEndPositionY: item.panEndPositionY,
    } : {}),
    // 縦横個別のサイズ（変えていなければ何も保存しない＝旧データと同じ形）
    ...createMediaStretchStoragePatch(item),
    rotation: normalizeRotation(item.rotation),
    blur: normalizeMediaBlur(item.blur),
    colorAdjust: normalizeMediaColorAdjust(item.colorAdjust),
    colorMatch: normalizeMediaColorMatch(item.colorMatch) ?? undefined,
    isTransformOpen: item.isTransformOpen,
    isLocked: item.isLocked,
    sourceWidth: item.sourceWidth,
    sourceHeight: item.sourceHeight,
    transitionToNext: item.transitionToNext ?? null,
    splitCompareToNext: normalizeSplitCompareSettings(item.splitCompareToNext),
    thumbnailMode: item.type === 'video'
      ? (item.thumbnailMode === 'manual' ? 'manual' : 'auto')
      : undefined,
    thumbnailSourceTime: item.type === 'video' && Number.isFinite(item.thumbnailSourceTime)
      ? item.thumbnailSourceTime
      : undefined,
    playbackSpeed: item.type === 'video'
      ? normalizeVideoPlaybackSpeed(item.playbackSpeed)
      : undefined,
    showSpeedBadge: item.type === 'video' ? Boolean(item.showSpeedBadge) : undefined,
    // 開始速度（speedRampFromSpeed）は並びからの派生値なので保存しない
    speedRampIn: item.type === 'video' && item.speedRampIn === true ? true : undefined,
    speedRampDuration: item.type === 'video' && item.speedRampIn === true
      ? normalizeSpeedRampDuration(item.speedRampDuration)
      : undefined,
    audioNormalizeEnabled: item.type === 'video'
      ? item.audioNormalizeEnabled !== false
      : undefined,
    audioNormalizeGain: item.type === 'video'
      ? (Number.isFinite(item.audioNormalizeGain) ? item.audioNormalizeGain : 1)
      : undefined,
    // 背景音・人の声を残す割合（1＝そのままは保存しない＝旧データと同じ形）と、時間で変える点（無ければ保存しない）
    ...(item.type === 'video' && isBgmKeepRatioReducing(item.bgmKeepRatio) ? { bgmKeepRatio: normalizeBgmKeepRatio(item.bgmKeepRatio) } : {}),
    ...(item.type === 'video' && isBgmKeepRatioReducing(item.voiceKeepRatio) ? { voiceKeepRatio: normalizeBgmKeepRatio(item.voiceKeepRatio) } : {}),
    ...(item.type === 'video' && normalizeBgmKeepCurve(item.bgmKeepCurve)
      ? { bgmKeepCurve: normalizeBgmKeepCurve(item.bgmKeepCurve) }
      : {}),
    ...(item.type === 'video' && item.audioEffect ? { audioEffect: normalizeAudioEffectSettings(item.audioEffect) } : {}),
    speedBadgeLabelStyle: item.type === 'video'
      ? normalizeSpeedBadgeLabelStyle(item.speedBadgeLabelStyle)
      : undefined,
    speedBadgePositionX: item.type === 'video' && Number.isFinite(item.speedBadgePositionX)
      ? item.speedBadgePositionX
      : undefined,
    speedBadgePositionY: item.type === 'video' && Number.isFinite(item.speedBadgePositionY)
      ? item.speedBadgePositionY
      : undefined,
  };
}

/** 一括音声エフェクト（使っていないものは保存しない＝旧データと同じ形） */
function serializeBulkAudioEffects(): Pick<
  ProjectData,
  'bulkVideoAudioEffect' | 'bulkBgmAudioEffect' | 'bulkNarrationAudioEffect'
> {
  const { bulkVideoAudioEffect } = useMediaStore.getState();
  const { bulkBgmAudioEffect, bulkNarrationAudioEffect } = useAudioStore.getState();
  return {
    ...(isDefaultBulkAudioEffect(bulkVideoAudioEffect) ? {} : { bulkVideoAudioEffect }),
    ...(isDefaultBulkAudioEffect(bulkBgmAudioEffect) ? {} : { bulkBgmAudioEffect }),
    ...(isDefaultBulkAudioEffect(bulkNarrationAudioEffect) ? {} : { bulkNarrationAudioEffect }),
  };
}

function deserializeMediaItem(data: SerializedMediaItem): MediaItem {
  const file = getProjectPersistenceAdapter().arrayBufferToFile(data.fileData, data.fileName, data.fileType);
  const thumbnailMode = data.type === 'video'
    ? (data.thumbnailMode === 'manual' ? 'manual' as const : 'auto' as const)
    : undefined;
  const thumbnailSourceTime = data.type === 'video' && Number.isFinite(data.thumbnailSourceTime)
    ? (data.thumbnailSourceTime as number)
    : undefined;
  const playbackSpeed = data.type === 'video'
    ? normalizeVideoPlaybackSpeed(data.playbackSpeed)
    : undefined;
  const showSpeedBadge = data.type === 'video' ? Boolean(data.showSpeedBadge) : undefined;
  const speedRampIn = data.type === 'video' && data.speedRampIn === true ? true : undefined;
  const speedRampDuration = speedRampIn ? normalizeSpeedRampDuration(data.speedRampDuration) : undefined;
  const audioNormalizeEnabled = data.type === 'video'
    ? data.audioNormalizeEnabled !== false
    : undefined;
  const audioNormalizeGain = data.type === 'video'
    ? (Number.isFinite(data.audioNormalizeGain) && (data.audioNormalizeGain as number) > 0
      ? data.audioNormalizeGain
      : 1)
    : undefined;
  // 背景音・人の声を残す割合（動画のみ。不正値・1 はそのまま）と、時間で変える点（不正な点は捨てる。無ければ一定）
  const bgmKeepRatio = data.type === 'video' && isBgmKeepRatioReducing(data.bgmKeepRatio)
    ? normalizeBgmKeepRatio(data.bgmKeepRatio)
    : undefined;
  const voiceKeepRatio = data.type === 'video' && isBgmKeepRatioReducing(data.voiceKeepRatio)
    ? normalizeBgmKeepRatio(data.voiceKeepRatio)
    : undefined;
  const bgmKeepCurve = data.type === 'video' ? normalizeBgmKeepCurve(data.bgmKeepCurve) : undefined;
  const audioEffect = data.type === 'video' ? normalizeAudioEffectSettings(data.audioEffect) : undefined;
  const speedBadgeLabelStyle = data.type === 'video'
    ? normalizeSpeedBadgeLabelStyle(data.speedBadgeLabelStyle ?? DEFAULT_SPEED_BADGE_LABEL_STYLE)
    : undefined;
  const badgePos = data.type === 'video'
    ? normalizeSpeedBadgePosition(data.speedBadgePositionX, data.speedBadgePositionY)
    : null;
  // 動画は trim + speed から timeline 尺を再計算（旧データで speed 未保存でも 1 で一致）。
  // なめらか接続の尺は並び全体が必要なため、mediaStore.restoreFromSave の同期で取り直す。
  const duration = data.type === 'video'
    ? computeVideoTimelineDurationFromTrim({
      trimStart: data.trimStart,
      trimEnd: data.trimEnd,
      originalDuration: data.originalDuration,
      playbackSpeed,
    })
    : data.duration;
  return {
    id: data.id,
    file,
    fileData: data.fileData,
    type: data.type,
    url: URL.createObjectURL(file),
    volume: data.volume,
    isMuted: data.isMuted,
    fadeIn: data.fadeIn,
    fadeOut: data.fadeOut,
    fadeInDuration: data.fadeInDuration,
    fadeOutDuration: data.fadeOutDuration,
    duration,
    originalDuration: data.originalDuration,
    trimStart: data.trimStart,
    trimEnd: data.trimEnd,
    scale: data.scale,
    zoomDirection: normalizeMediaZoomDirection(data.zoomDirection) === 'none'
      ? undefined
      : normalizeMediaZoomDirection(data.zoomDirection),
    zoomAmount: data.zoomDirection === 'in' || data.zoomDirection === 'out'
      ? normalizeMediaZoomAmount(data.zoomAmount)
      : undefined,
    ...(hasMediaZoomRange(data) ? createMediaZoomRangePatch(data.zoomStartScale!, data.zoomEndScale!) : {}),
    positionX: data.positionX,
    positionY: data.positionY,
    ...(hasMediaPanRange(data)
      ? createMediaPanRangePatch(
        { x: data.positionX, y: data.positionY },
        { x: data.panEndPositionX!, y: data.panEndPositionY! },
      )
      : {}),
    // 縦横個別のサイズ。旧データ（未保存）・壊れた値は縦横比そのまま
    ...createMediaStretchStoragePatch(data),
    rotation: normalizeRotation(data.rotation),
    blur: normalizeMediaBlur(data.blur),
    colorAdjust: normalizeMediaColorAdjust(data.colorAdjust),
    colorMatch: normalizeMediaColorMatch(data.colorMatch),
    isTransformOpen: data.isTransformOpen,
    isLocked: data.isLocked,
    sourceWidth: data.sourceWidth,
    sourceHeight: data.sourceHeight,
    transitionToNext: data.transitionToNext ?? null,
    splitCompareToNext: normalizeSplitCompareSettings(data.splitCompareToNext),
    thumbnailMode,
    thumbnailSourceTime,
    playbackSpeed,
    speedRampIn,
    speedRampDuration,
    showSpeedBadge,
    audioNormalizeEnabled,
    audioNormalizeGain,
    ...(bgmKeepRatio !== undefined ? { bgmKeepRatio } : {}),
    ...(voiceKeepRatio !== undefined ? { voiceKeepRatio } : {}),
    ...(bgmKeepCurve ? { bgmKeepCurve } : {}),
    ...(audioEffect ? { audioEffect } : {}),
    speedBadgeLabelStyle,
    speedBadgePositionX: badgePos?.x,
    speedBadgePositionY: badgePos?.y,
  };
}

// 複数 BGM クリップ使用時、iOS / 旧バージョン互換のため先頭クリップを
// レガシー単一 BGM（AudioTrack）形式へ近似変換してミラー保存する。
function deriveLegacyBgmMirror(bgmClips: BgmClip[]): AudioTrack | null {
  const first = bgmClips[0];
  if (!first) return null;
  const trimStart = Number.isFinite(first.trimStart) ? Math.max(0, first.trimStart) : 0;
  return {
    file: first.file,
    url: first.url,
    blobUrl: first.blobUrl,
    startPoint: trimStart,
    delay: Math.max(0, first.startTime),
    volume: first.volume,
    fadeIn: first.fadeIn ?? false,
    fadeOut: first.fadeOut ?? false,
    fadeInDuration: first.fadeInDuration ?? 2.0,
    fadeOutDuration: first.fadeOutDuration ?? 2.0,
    duration: first.duration,
    isAi: false,
  };
}

async function serializeAudioTrack(track: AudioTrack): Promise<SerializedAudioTrack> {
  let fileData: ArrayBuffer | null = null;
  let blobData: ArrayBuffer | undefined;

  if (track.file instanceof File) {
    fileData = await readSerializableFileData({
      file: track.file,
      fallbackUrl: track.blobUrl || track.url,
      kind: 'BGM',
    });
  }

  if (track.blobUrl) {
    try {
      blobData = await getProjectPersistenceAdapter().blobUrlToArrayBuffer(track.blobUrl);
    } catch {
      // ignore blob fetch errors
    }
  }

  const fileName = track.file instanceof File ? track.file.name : track.file.name;

  return {
    fileName,
    fileType: track.file instanceof File ? track.file.type : 'audio/wav',
    fileData,
    blobData,
    startPoint: track.startPoint,
    delay: track.delay,
    volume: track.volume,
    fadeIn: track.fadeIn,
    fadeOut: track.fadeOut,
    fadeInDuration: track.fadeInDuration,
    fadeOutDuration: track.fadeOutDuration,
    duration: track.duration,
    isAi: track.isAi,
  };
}

function deserializeAudioTrack(data: SerializedAudioTrack): AudioTrack {
  let file: File | { name: string };
  let url: string;
  let blobUrl: string | undefined;

  if (data.fileData) {
    const f = getProjectPersistenceAdapter().arrayBufferToFile(data.fileData, data.fileName, data.fileType);
    file = f;
    url = URL.createObjectURL(f);
  } else if (data.blobData) {
    const blob = new Blob([data.blobData], { type: data.fileType });
    file = { name: data.fileName };
    url = URL.createObjectURL(blob);
    blobUrl = url;
  } else {
    file = { name: data.fileName };
    url = '';
  }

  return {
    file,
    url,
    blobUrl,
    startPoint: data.startPoint,
    delay: data.delay,
    volume: data.volume,
    fadeIn: data.fadeIn,
    fadeOut: data.fadeOut,
    fadeInDuration: data.fadeInDuration,
    fadeOutDuration: data.fadeOutDuration,
    duration: data.duration,
    isAi: data.isAi,
  };
}

async function serializeNarrationClip(clip: NarrationClip): Promise<SerializedNarrationClip> {
  let fileData: ArrayBuffer | null = null;
  let blobData: ArrayBuffer | undefined;

  if (clip.file instanceof File) {
    fileData = await readSerializableFileData({
      file: clip.file,
      fallbackUrl: clip.blobUrl || clip.url,
      kind: 'ナレーション',
    });
  }

  if (clip.blobUrl) {
    try {
      blobData = await getProjectPersistenceAdapter().blobUrlToArrayBuffer(clip.blobUrl);
    } catch {
      // ignore blob fetch errors
    }
  }

  const fileName = clip.file instanceof File ? clip.file.name : clip.file.name;

  return {
    id: clip.id,
    sourceType: clip.sourceType,
    fileName,
    fileType: clip.file instanceof File ? clip.file.type : 'audio/wav',
    fileData,
    blobData,
    startTime: clip.startTime,
    volume: clip.volume,
    isMuted: clip.isMuted,
    trimStart: clip.trimStart,
    trimEnd: clip.trimEnd,
    duration: clip.duration,
    isAiEditable: clip.isAiEditable,
    aiScript: clip.aiScript,
    aiScriptPrompt: clip.aiScriptPrompt,
    aiVoice: clip.aiVoice,
    aiSecondVoice: clip.aiSecondVoice,
    aiSecondDelivery: clip.aiSecondDelivery,
    aiVoiceStyle: clip.aiVoiceStyle,
    aiNarrationScene: clip.aiNarrationScene,
    aiTtsEngine: clip.aiTtsEngine,
    aiTtsTone: clip.aiTtsTone,
    aiTtsPace: clip.aiTtsPace,
    aiTtsStyleDetail: clip.aiTtsStyleDetail,
    fadeIn: clip.fadeIn,
    fadeOut: clip.fadeOut,
    fadeInDuration: clip.fadeInDuration,
    fadeOutDuration: clip.fadeOutDuration,
    audioNormalizeGain: Number.isFinite(clip.audioNormalizeGain) && (clip.audioNormalizeGain as number) > 0
      ? clip.audioNormalizeGain
      : 1,
    ...(clip.audioEffect ? { audioEffect: normalizeAudioEffectSettings(clip.audioEffect) } : {}),
  };
}

function deserializeNarrationClip(data: SerializedNarrationClip): NarrationClip {
  let file: File | { name: string };
  let url: string;
  let blobUrl: string | undefined;

  if (data.fileData) {
    const f = getProjectPersistenceAdapter().arrayBufferToFile(data.fileData, data.fileName, data.fileType);
    file = f;
    url = URL.createObjectURL(f);
  } else if (data.blobData) {
    const blob = new Blob([data.blobData], { type: data.fileType });
    file = { name: data.fileName };
    url = URL.createObjectURL(blob);
    blobUrl = url;
  } else {
    file = { name: data.fileName };
    url = '';
  }

  const audioEffect = normalizeAudioEffectSettings(data.audioEffect);
  const duration = Math.max(0, data.duration);
  const trimStart = Math.max(0, Math.min(duration, data.trimStart ?? 0));
  const trimEnd = Math.max(trimStart, Math.min(duration, data.trimEnd ?? duration));

  return {
    id: data.id,
    sourceType: data.sourceType,
    file,
    url,
    blobUrl,
    startTime: Math.max(0, data.startTime),
    volume: Math.max(0, Math.min(MEDIA_VOLUME_MAX, data.volume)),
    isMuted: Boolean(data.isMuted),
    trimStart,
    trimEnd,
    duration,
    isAiEditable: data.isAiEditable,
    aiScript: data.aiScript,
    aiScriptPrompt: normalizeScriptPrompt(data.aiScriptPrompt),
    aiVoice: data.aiVoice as NarrationClip['aiVoice'],
    aiSecondVoice: data.aiSecondVoice,
    aiSecondDelivery: data.aiSecondDelivery,
    aiVoiceStyle: data.aiVoiceStyle,
    aiNarrationScene: data.aiNarrationScene,
    aiTtsEngine: data.aiTtsEngine ? normalizeNarrationTtsEngine(data.aiTtsEngine) : undefined,
    aiTtsTone: data.aiTtsTone as NarrationClip['aiTtsTone'],
    aiTtsPace: data.aiTtsPace as NarrationClip['aiTtsPace'],
    aiTtsStyleDetail: data.aiTtsStyleDetail,
    fadeIn: data.fadeIn,
    fadeOut: data.fadeOut,
    fadeInDuration: data.fadeInDuration,
    fadeOutDuration: data.fadeOutDuration,
    audioNormalizeGain: Number.isFinite(data.audioNormalizeGain) && (data.audioNormalizeGain as number) > 0
      ? data.audioNormalizeGain
      : 1,
    ...(audioEffect ? { audioEffect } : {}),
  };
}

function convertLegacyNarrationToClip(track: AudioTrack): NarrationClip {
  return {
    id: `legacy_narration_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    sourceType: track.isAi ? 'ai' : 'file',
    file: track.file,
    url: track.url,
    blobUrl: track.blobUrl,
    startTime: Math.max(0, track.delay || 0),
    volume: Math.max(0, Math.min(MEDIA_VOLUME_MAX, track.volume)),
    isMuted: false,
    trimStart: 0,
    trimEnd: Math.max(0, track.duration),
    duration: track.duration,
    isAiEditable: !!track.isAi,
  };
}

function serializeCaption(caption: Caption): SerializedCaption {
  return {
    id: caption.id,
    text: caption.text,
    startTime: caption.startTime,
    endTime: caption.endTime,
    fadeIn: caption.fadeIn,
    fadeOut: caption.fadeOut,
    fadeInDuration: caption.fadeInDuration,
    fadeOutDuration: caption.fadeOutDuration,
    overridePosition: caption.overridePosition,
    overrideFontStyle: caption.overrideFontStyle,
    overrideTextAlign: caption.overrideTextAlign,
    overrideFontSize: caption.overrideFontSize,
    overrideFontColor: caption.overrideFontColor,
    overrideStrokeColor: caption.overrideStrokeColor,
    overrideStrokeWidth: caption.overrideStrokeWidth,
    overrideBlur: caption.overrideBlur,
    overrideBackgroundEnabled: caption.overrideBackgroundEnabled,
    overrideBackgroundColor: caption.overrideBackgroundColor,
    overrideBackgroundOpacity: caption.overrideBackgroundOpacity,
    overrideBackgroundRadius: caption.overrideBackgroundRadius,
    overrideFadeIn: caption.overrideFadeIn,
    overrideFadeOut: caption.overrideFadeOut,
    overrideFadeInDuration: caption.overrideFadeInDuration,
    overrideFadeOutDuration: caption.overrideFadeOutDuration,
    overrideFontSizeCustom: caption.overrideFontSizeCustom,
    overridePositionCustom: caption.overridePositionCustom,
    sequentialFadeMode: caption.sequentialFadeMode,
    sequentialGapSec: caption.sequentialGapSec,
    narrationId: caption.narrationId,
  };
}

function deserializeCaption(data: SerializedCaption): Caption {
  return {
    id: data.id,
    text: data.text,
    startTime: data.startTime,
    endTime: data.endTime,
    fadeIn: data.fadeIn,
    fadeOut: data.fadeOut,
    fadeInDuration: data.fadeInDuration,
    fadeOutDuration: data.fadeOutDuration,
    overridePosition: data.overridePosition,
    overrideFontStyle: data.overrideFontStyle,
    overrideTextAlign: data.overrideTextAlign,
    overrideFontSize: data.overrideFontSize,
    overrideFontColor: data.overrideFontColor,
    overrideStrokeColor: data.overrideStrokeColor,
    overrideStrokeWidth: data.overrideStrokeWidth,
    overrideBlur: data.overrideBlur,
    overrideBackgroundEnabled: data.overrideBackgroundEnabled,
    overrideBackgroundColor: data.overrideBackgroundColor,
    overrideBackgroundOpacity: data.overrideBackgroundOpacity,
    overrideBackgroundRadius: data.overrideBackgroundRadius,
    overrideFadeIn: data.overrideFadeIn,
    overrideFadeOut: data.overrideFadeOut,
    overrideFadeInDuration: data.overrideFadeInDuration,
    overrideFadeOutDuration: data.overrideFadeOutDuration,
    overrideFontSizeCustom: data.overrideFontSizeCustom,
    overridePositionCustom: data.overridePositionCustom,
    sequentialFadeMode: data.sequentialFadeMode,
    sequentialGapSec: data.sequentialGapSec,
    narrationId: data.narrationId,
  };
}

export const useProjectStore = create<ProjectState>()(
  devtools(
    (set, get) => ({
      isSaving: false,
      isLoading: false,
      lastAutoSave: null,
      lastAutoSaveActivityAt: null,
      autoSaveRuntimeStatus: 'idle',
      autoSaveRestartToken: 0,
      lastManualSave: null,
      autoThumbnailDataUrl: null,
      manualProjects: { manual: null, 'manual-2': null, 'manual-3': null },
      autoSaveError: null,
      lastSaveFailure: null,
      saveHealth: null,
      saveHealthError: null,

      saveProjectManual: async (
        mediaItems,
        isClipsLocked,
        bgm,
        isBgmLocked,
        narrations,
        isNarrationLocked,
        captions,
        captionSettings,
        isCaptionsLocked,
        bgmClips = [],
        options
      ) => {
        const operationId = createDiagnosticId('manual-save');
        const slot = options?.slot ?? 'manual';
        set({ isSaving: true });
        useLogStore.getState().info('SYSTEM', '手動保存を開始', {
          operationId,
          mediaCount: mediaItems.length,
          hasBgm: !!bgm,
          narrationCount: narrations.length,
          captionCount: captions.length,
        });

        try {
          const projectData = await enqueueProjectSave(async () => {
            const existing = (await getProjectPersistenceAdapter().getManualProjectSummaries())[slot];
            if (options?.expectedSavedAt !== undefined
              && (existing?.savedAt ?? null) !== options.expectedSavedAt) {
              throw new Error('保存先が別の操作で変更されました。保存一覧を確認してからやり直してください。');
            }
            const serializedMediaItems = await Promise.all(mediaItems.map(serializeMediaItem));
            // bgmClips がある場合は先頭クリップのミラーを bgm として保存（iOS/旧版互換）
            const effectiveBgm = bgmClips.length > 0 ? deriveLegacyBgmMirror(bgmClips) : bgm;
            const serializedBgm = effectiveBgm ? await serializeAudioTrack(effectiveBgm) : null;
            const serializedBgmClips = await Promise.all(bgmClips.map(serializeNarrationClip));
            const serializedNarrations = await Promise.all(narrations.map(serializeNarrationClip));
            const serializedCaptions = captions.map(serializeCaption);
            const serializedWatermark = await serializeWatermarkOverlay(
              useOverlayStore.getState().watermark,
            );
            const serializedEndroll = await serializeEndrollOverlay(
              useOverlayStore.getState().endroll,
            );

            const nextProjectData: ProjectData = {
              slot,
              savedAt: new Date().toISOString(),
              version: versionData.version,
              projectId: existing?.projectId ?? createDiagnosticId('project'),
              title: (options?.title ?? existing?.title ?? '').trim().slice(0, 80),
              durationSec: calculateTotalDuration(mediaItems)
                + getEndrollDuration(useOverlayStore.getState().endroll),
              thumbnailDataUrl: options?.thumbnailDataUrl === undefined
                ? useMediaStore.getState().projectPosterDataUrl
                : options.thumbnailDataUrl,
              mediaItems: serializedMediaItems,
              isClipsLocked,
              bgm: serializedBgm,
              isBgmLocked,
              narrations: serializedNarrations,
              isNarrationLocked,
              captions: serializedCaptions,
              captionSettings,
              isCaptionsLocked,
              bgmClips: serializedBgmClips,
              bgmAutoAdjustToTimeline: useAudioStore.getState().bgmAutoAdjustToTimeline !== false,
              aspectRatio: useCanvasStore.getState().aspectRatio,
              exportFrameRate: useCanvasStore.getState().exportFrameRate,
              exportFrameInterpolation: useCanvasStore.getState().exportFrameInterpolation,
              projectPosterMode: useMediaStore.getState().projectPosterMode,
              projectPosterTimelineTime: useMediaStore.getState().projectPosterTimelineTime,
              projectPosterDataUrl: useMediaStore.getState().projectPosterDataUrl,
              projectPosterAspectRatio: useMediaStore.getState().projectPosterAspectRatio,
              bulkVideoMuted: useMediaStore.getState().bulkVideoMuted,
              bulkVideoVolumeEnabled: useMediaStore.getState().bulkVideoVolumeEnabled,
              bulkVideoVolume: useMediaStore.getState().bulkVideoVolume,
              videoAudioNormalizeEnabled: useMediaStore.getState().videoAudioNormalizeEnabled,
              videoAudioNormalizeMode: useMediaStore.getState().videoAudioNormalizeMode,
              bulkColorEnabled: useMediaStore.getState().bulkColorEnabled,
              bulkColorAdjust: normalizeMediaColorAdjust(useMediaStore.getState().bulkColorAdjust),
              bulkBgmMuted: useAudioStore.getState().bulkBgmMuted,
              bulkBgmVolumeEnabled: useAudioStore.getState().bulkBgmVolumeEnabled,
              bulkBgmVolume: useAudioStore.getState().bulkBgmVolume,
              bgmAudioNormalizeEnabled: useAudioStore.getState().bgmAudioNormalizeEnabled,
              bgmAudioNormalizeMode: useAudioStore.getState().bgmAudioNormalizeMode,
              bulkNarrationMuted: useAudioStore.getState().bulkNarrationMuted,
              bulkNarrationVolumeEnabled: useAudioStore.getState().bulkNarrationVolumeEnabled,
              bulkNarrationVolume: useAudioStore.getState().bulkNarrationVolume,
              narrationAudioNormalizeEnabled: useAudioStore.getState().narrationAudioNormalizeEnabled,
              narrationAudioNormalizeMode: useAudioStore.getState().narrationAudioNormalizeMode,
              ...serializeBulkAudioEffects(),
              // 動画タイトル（Issue #211）。キャプションとは別管理なので
              // captions / captionSettings とは独立したフィールドへ保存する。
              // 呼び出し側の引数を増やさず、保存時にストアから直接読む
              // （bgmAutoAdjustToTimeline / aspectRatio / projectPoster* と同じ方式）
              videoTitle: useCaptionStore.getState().title,
              watermarkOverlay: serializedWatermark,
              endrollOverlay: serializedEndroll,
            };

            await getProjectPersistenceAdapter().saveProject(nextProjectData);
            return nextProjectData;
          });

          useLogStore.getState().info('SYSTEM', '手動保存完了', {
            operationId,
            savedAt: projectData.savedAt,
          });
          set({
            lastManualSave: projectData.savedAt,
            manualProjects: {
              ...get().manualProjects,
              [slot]: {
                slot,
                projectId: projectData.projectId!,
                title: projectData.title ?? '',
                savedAt: projectData.savedAt,
                durationSec: projectData.durationSec ?? 0,
                thumbnailDataUrl: projectData.thumbnailDataUrl ?? null,
              },
            },
            lastAutoSaveActivityAt: projectData.savedAt,
            autoSaveRuntimeStatus: 'idle',
            isSaving: false,
            lastSaveFailure: null,
          });
        } catch (error) {
          const failureInfo = await buildSaveFailureInfo({
            operationId,
            operation: 'manual',
            error,
            hasAutoSave: get().lastAutoSave !== null,
            health: get().saveHealth,
          });
          useLogStore.getState().error('SYSTEM', '手動保存失敗', {
            operationId,
            category: failureInfo.category,
            error: failureInfo.reason,
            recoveryAction: failureInfo.recoveryAction,
            storageEstimate: failureInfo.storageEstimate,
            persistenceMode: failureInfo.persistenceMode,
            launchContext: failureInfo.launchContext,
          });
          set({ isSaving: false, lastSaveFailure: failureInfo });
          throw error;
        }
      },

      saveProjectAuto: async (
        mediaItems,
        isClipsLocked,
        bgm,
        isBgmLocked,
        narrations,
        isNarrationLocked,
        captions,
        captionSettings,
        isCaptionsLocked,
        bgmClips = []
      ) => {
        // 動画タイトル（Issue #211）だけが入力されている状態も「中身あり」として保存する
        const hasVideoTitleText = useCaptionStore.getState().title.text.trim().length > 0;
        const overlayState = useOverlayStore.getState();
        const hasWatermarkImage = overlayState.watermark.file instanceof File;
        const hasEndrollImage = overlayState.endroll.file instanceof File;
        if (
          mediaItems.length === 0 &&
          !bgm &&
          bgmClips.length === 0 &&
          narrations.length === 0 &&
          captions.length === 0 &&
          !hasVideoTitleText &&
          !hasWatermarkImage &&
          !hasEndrollImage
        ) {
          return false;
        }

        const operationId = createDiagnosticId('auto-save');

        useLogStore.getState().debug('SYSTEM', '自動保存を開始', {
          operationId,
          mediaCount: mediaItems.length,
          hasBgm: !!bgm,
          narrationCount: narrations.length,
          captionCount: captions.length,
        });

        try {
          const projectData = await enqueueProjectSave(async () => {
            const serializedMediaItems = await Promise.all(mediaItems.map(serializeMediaItem));
            // bgmClips がある場合は先頭クリップのミラーを bgm として保存（iOS/旧版互換）
            const effectiveBgm = bgmClips.length > 0 ? deriveLegacyBgmMirror(bgmClips) : bgm;
            const serializedBgm = effectiveBgm ? await serializeAudioTrack(effectiveBgm) : null;
            const serializedBgmClips = await Promise.all(bgmClips.map(serializeNarrationClip));
            const serializedNarrations = await Promise.all(narrations.map(serializeNarrationClip));
            const serializedCaptions = captions.map(serializeCaption);
            const serializedWatermark = await serializeWatermarkOverlay(
              useOverlayStore.getState().watermark,
            );
            const serializedEndroll = await serializeEndrollOverlay(
              useOverlayStore.getState().endroll,
            );

            const nextProjectData: ProjectData = {
              slot: 'auto',
              savedAt: new Date().toISOString(),
              version: versionData.version,
              thumbnailDataUrl: await compactSaveThumbnail(useMediaStore.getState().projectPosterDataUrl),
              mediaItems: serializedMediaItems,
              isClipsLocked,
              bgm: serializedBgm,
              isBgmLocked,
              narrations: serializedNarrations,
              isNarrationLocked,
              captions: serializedCaptions,
              captionSettings,
              isCaptionsLocked,
              bgmClips: serializedBgmClips,
              bgmAutoAdjustToTimeline: useAudioStore.getState().bgmAutoAdjustToTimeline !== false,
              aspectRatio: useCanvasStore.getState().aspectRatio,
              exportFrameRate: useCanvasStore.getState().exportFrameRate,
              exportFrameInterpolation: useCanvasStore.getState().exportFrameInterpolation,
              projectPosterMode: useMediaStore.getState().projectPosterMode,
              projectPosterTimelineTime: useMediaStore.getState().projectPosterTimelineTime,
              projectPosterDataUrl: useMediaStore.getState().projectPosterDataUrl,
              projectPosterAspectRatio: useMediaStore.getState().projectPosterAspectRatio,
              bulkVideoMuted: useMediaStore.getState().bulkVideoMuted,
              bulkVideoVolumeEnabled: useMediaStore.getState().bulkVideoVolumeEnabled,
              bulkVideoVolume: useMediaStore.getState().bulkVideoVolume,
              videoAudioNormalizeEnabled: useMediaStore.getState().videoAudioNormalizeEnabled,
              videoAudioNormalizeMode: useMediaStore.getState().videoAudioNormalizeMode,
              bulkColorEnabled: useMediaStore.getState().bulkColorEnabled,
              bulkColorAdjust: normalizeMediaColorAdjust(useMediaStore.getState().bulkColorAdjust),
              bulkBgmMuted: useAudioStore.getState().bulkBgmMuted,
              bulkBgmVolumeEnabled: useAudioStore.getState().bulkBgmVolumeEnabled,
              bulkBgmVolume: useAudioStore.getState().bulkBgmVolume,
              bgmAudioNormalizeEnabled: useAudioStore.getState().bgmAudioNormalizeEnabled,
              bgmAudioNormalizeMode: useAudioStore.getState().bgmAudioNormalizeMode,
              bulkNarrationMuted: useAudioStore.getState().bulkNarrationMuted,
              bulkNarrationVolumeEnabled: useAudioStore.getState().bulkNarrationVolumeEnabled,
              bulkNarrationVolume: useAudioStore.getState().bulkNarrationVolume,
              narrationAudioNormalizeEnabled: useAudioStore.getState().narrationAudioNormalizeEnabled,
              narrationAudioNormalizeMode: useAudioStore.getState().narrationAudioNormalizeMode,
              ...serializeBulkAudioEffects(),
              // 動画タイトル（Issue #211）。キャプションとは別管理なので
              // captions / captionSettings とは独立したフィールドへ保存する。
              // 呼び出し側の引数を増やさず、保存時にストアから直接読む
              // （bgmAutoAdjustToTimeline / aspectRatio / projectPoster* と同じ方式）
              videoTitle: useCaptionStore.getState().title,
              watermarkOverlay: serializedWatermark,
              endrollOverlay: serializedEndroll,
            };

            await getProjectPersistenceAdapter().saveProject(nextProjectData);
            return nextProjectData;
          });
          useLogStore.getState().debug('SYSTEM', '自動保存完了', {
            operationId,
            savedAt: projectData.savedAt,
          });
          set({
            lastAutoSave: projectData.savedAt,
            autoThumbnailDataUrl: projectData.thumbnailDataUrl ?? null,
            lastAutoSaveActivityAt: projectData.savedAt,
            autoSaveRuntimeStatus: 'saved',
            autoSaveError: null,
            lastSaveFailure: null,
          });
          return true;
        } catch (error) {
          const failureInfo = await buildSaveFailureInfo({
            operationId,
            operation: 'auto',
            error,
            hasAutoSave: get().lastAutoSave !== null,
            health: get().saveHealth,
          });
          const message = isStorageQuotaError(error)
            ? '保存容量が不足しています。不要な保存データを削除してください'
            : getProjectStoreErrorMessage(error);
          useLogStore.getState().error('SYSTEM', '自動保存失敗', {
            operationId,
            category: failureInfo.category,
            error: message,
            recoveryAction: failureInfo.recoveryAction,
            storageEstimate: failureInfo.storageEstimate,
            persistenceMode: failureInfo.persistenceMode,
            launchContext: failureInfo.launchContext,
          });
          set({
            autoSaveRuntimeStatus: 'failed',
            autoSaveError: message,
            lastSaveFailure: failureInfo,
          });
          return false;
        }
      },

      loadProjectFromSlot: async (slot) => {
        const operationId = createDiagnosticId(`load-${slot}`);
        set({ isLoading: true });
        useLogStore.getState().info('SYSTEM', 'プロジェクトを読み込み中', {
          operationId,
          slot,
        });

        try {
          const data = await getProjectPersistenceAdapter().loadProject(slot);
          if (!data) {
            useLogStore.getState().warn('SYSTEM', '読み込み対象のプロジェクトが存在しません', {
              operationId,
              slot,
            });
            set({ isLoading: false });
            return null;
          }

          const deserializedMediaItems = data.mediaItems.map(deserializeMediaItem);
          // 2 画面ペアのフェードが保存されていない旧データは、2 枚のカードのフェードから求めて
          // ペア設定へ入れる（以前と同じ見え方のまま開き、次の保存でペア設定として残る）。
          const mediaItems = migrateLegacySplitComparePairFades(
            deserializedMediaItems,
            data.mediaItems.map((item) => item.splitCompareToNext),
          );
          if (mediaItems !== deserializedMediaItems) {
            useLogStore.getState().info('SYSTEM', '2画面のフェードを旧データのカード設定から移行', {
              operationId,
              slot,
              pairCount: mediaItems.filter((item, index) => item !== deserializedMediaItems[index]).length,
            });
          }
          const bgm = data.bgm ? deserializeAudioTrack(data.bgm) : null;
          const bgmClips = (data.bgmClips ?? []).map(deserializeNarrationClip);
          const narrations = (data.narrations && data.narrations.length > 0)
            ? data.narrations.map(deserializeNarrationClip)
            : (data.narration ? [convertLegacyNarrationToClip(deserializeAudioTrack(data.narration))] : []);
          const captions = data.captions.map(deserializeCaption);

          // 出力の向きを復元（旧データは landscape 後方互換）。
          // メディア寸法の反映（applyFromSource）より前に向きを確定させておく。
          const loadedAspectRatio: AspectRatio = normalizeAspectRatio(data.aspectRatio);
          const loadedPosterAspectRatio: AspectRatio = data.projectPosterAspectRatio != null
            ? normalizeAspectRatio(data.projectPosterAspectRatio)
            : loadedAspectRatio;
          const hasCompatibleManualPoster = data.projectPosterMode === 'manual'
            && loadedPosterAspectRatio === loadedAspectRatio;
          const hasCompatiblePosterImage = loadedPosterAspectRatio === loadedAspectRatio;
          useCanvasStore.getState().setAspectRatio(loadedAspectRatio);
          // 書き出しフレームレートを復元（旧データ・未知値は 30fps）
          const loadedExportFrameRate = normalizeExportFrameRate(data.exportFrameRate);
          useCanvasStore.getState().setExportFrameRate(loadedExportFrameRate);
          // 60fps のフレーム補間を復元（旧データ・未知値は ON）
          const loadedExportFrameInterpolation = normalizeExportFrameInterpolation(data.exportFrameInterpolation);
          useCanvasStore.getState().setExportFrameInterpolation(loadedExportFrameInterpolation);

          useLogStore.getState().info('SYSTEM', 'プロジェクト読み込み完了', {
            operationId,
            slot,
            mediaCount: mediaItems.length,
            hasBgm: !!bgm,
            bgmClipCount: bgmClips.length,
            narrationCount: narrations.length,
            captionCount: captions.length,
            aspectRatio: loadedAspectRatio,
            exportFrameRate: loadedExportFrameRate,
            exportFrameInterpolation: loadedExportFrameInterpolation,
            projectPosterAspectRatio: loadedPosterAspectRatio,
            projectPosterMode: hasCompatibleManualPoster ? 'manual' : 'auto',
            savedAt: data.savedAt,
          });
          set({ isLoading: false });

          return {
            mediaItems,
            isClipsLocked: data.isClipsLocked,
            bgm,
            isBgmLocked: data.isBgmLocked,
            narrations,
            isNarrationLocked: data.isNarrationLocked,
            captions,
            captionSettings: data.captionSettings,
            isCaptionsLocked: data.isCaptionsLocked,
            // 動画タイトル（Issue #211）。旧データには無いため既定値で補完する
            videoTitle: normalizeVideoTitleSettings(data.videoTitle),
            // ウォーターマーク（Issue #210）。旧データには無いため画像なしで補完する
            watermarkOverlay: deserializeWatermarkOverlay(data.watermarkOverlay),
            // エンドロール。旧データには無いため既定値（無効・5秒・黒）で補完する
            endrollOverlay: deserializeEndrollOverlay(data.endrollOverlay),
            bgmClips,
            bgmAutoAdjustToTimeline: data.bgmAutoAdjustToTimeline !== false,
            projectPosterMode: hasCompatibleManualPoster ? 'manual' as const : 'auto' as const,
            projectPosterTimelineTime: hasCompatibleManualPoster && Number.isFinite(data.projectPosterTimelineTime)
              ? Math.max(0, data.projectPosterTimelineTime as number)
              : undefined,
            projectPosterDataUrl: hasCompatiblePosterImage ? (data.projectPosterDataUrl ?? null) : null,
            projectPosterAspectRatio: loadedAspectRatio,
            bulkVideoMuted: data.bulkVideoMuted,
            bulkVideoVolumeEnabled: Boolean(data.bulkVideoVolumeEnabled),
            bulkVideoVolume: Number.isFinite(data.bulkVideoVolume)
              ? Math.max(0, Math.min(MEDIA_VOLUME_MAX, data.bulkVideoVolume as number))
              : 1,
            videoAudioNormalizeEnabled: Boolean(data.videoAudioNormalizeEnabled),
            videoAudioNormalizeMode: data.videoAudioNormalizeMode === 'loudest' ? 'loudest' : 'mean',
            bulkColorEnabled: Boolean(data.bulkColorEnabled),
            bulkColorAdjust: normalizeMediaColorAdjust(data.bulkColorAdjust),
            bulkBgmMuted: data.bulkBgmMuted,
            bulkBgmVolumeEnabled: Boolean(data.bulkBgmVolumeEnabled),
            bulkBgmVolume: Number.isFinite(data.bulkBgmVolume)
              ? Math.max(0, Math.min(MEDIA_VOLUME_MAX, data.bulkBgmVolume as number))
              : 1,
            bgmAudioNormalizeEnabled: Boolean(data.bgmAudioNormalizeEnabled),
            bgmAudioNormalizeMode: data.bgmAudioNormalizeMode === 'loudest' ? 'loudest' : 'mean',
            bulkNarrationMuted: data.bulkNarrationMuted,
            bulkNarrationVolumeEnabled: Boolean(data.bulkNarrationVolumeEnabled),
            bulkNarrationVolume: Number.isFinite(data.bulkNarrationVolume)
              ? Math.max(0, Math.min(MEDIA_VOLUME_MAX, data.bulkNarrationVolume as number))
              : 1,
            narrationAudioNormalizeEnabled: Boolean(data.narrationAudioNormalizeEnabled),
            narrationAudioNormalizeMode: data.narrationAudioNormalizeMode === 'loudest' ? 'loudest' : 'mean',
            bulkVideoAudioEffect: normalizeBulkAudioEffect(data.bulkVideoAudioEffect),
            bulkBgmAudioEffect: normalizeBulkAudioEffect(data.bulkBgmAudioEffect),
            bulkNarrationAudioEffect: normalizeBulkAudioEffect(data.bulkNarrationAudioEffect),
          };
        } catch (error) {
          useLogStore.getState().error('SYSTEM', 'プロジェクト読み込み失敗', {
            operationId,
            slot,
            error: error instanceof Error ? error.message : String(error),
          });
          set({ isLoading: false });
          throw error;
        }
      },

      deleteAllSaves: async () => {
        useLogStore.getState().info('SYSTEM', '全保存データを削除');
        await enqueueProjectSave(() => getProjectPersistenceAdapter().deleteAllProjects());
        set({
          lastAutoSave: null,
          autoThumbnailDataUrl: null,
          lastAutoSaveActivityAt: null,
          autoSaveRuntimeStatus: 'idle',
          lastManualSave: null,
          manualProjects: { manual: null, 'manual-2': null, 'manual-3': null },
        });
        useLogStore.getState().info('SYSTEM', '全保存データ削除完了');
      },

      deleteManualProject: async (slot) => {
        await enqueueProjectSave(() => getProjectPersistenceAdapter().deleteProject(slot));
        const summaries = await getProjectPersistenceAdapter().getManualProjectSummaries();
        set({
          manualProjects: summaries,
          lastManualSave: latestManualSavedAt(summaries),
        });
      },

      deleteAllManualProjects: async () => {
        await enqueueProjectSave(() => getProjectPersistenceAdapter().deleteManualProjects());
        set({
          manualProjects: { manual: null, 'manual-2': null, 'manual-3': null },
          lastManualSave: null,
        });
      },

      renameManualProject: async (slot, title) => {
        await enqueueProjectSave(() => getProjectPersistenceAdapter().renameManualProject(slot, title.trim().slice(0, 80)));
        const summaries = await getProjectPersistenceAdapter().getManualProjectSummaries();
        set({ manualProjects: summaries });
      },

      deleteAutoSaveOnly: async () => {
        useLogStore.getState().info('SYSTEM', '自動保存データを削除');
        await enqueueProjectSave(() => getProjectPersistenceAdapter().deleteProject('auto'));
        set({
          lastAutoSave: null,
          autoThumbnailDataUrl: null,
          lastAutoSaveActivityAt: null,
          autoSaveRuntimeStatus: 'idle',
          lastSaveFailure: null,
        });
        useLogStore.getState().info('SYSTEM', '自動保存データ削除完了');
      },

      resetSaveDatabase: async () => {
        useLogStore.getState().warn('SYSTEM', '保存用データベースを初期化');
        await enqueueProjectSave(async () => {
          await getProjectPersistenceAdapter().resetProjectDatabase();
        });
        set({
          lastAutoSave: null,
          autoThumbnailDataUrl: null,
          lastAutoSaveActivityAt: null,
          autoSaveRuntimeStatus: 'idle',
          lastManualSave: null,
          manualProjects: { manual: null, 'manual-2': null, 'manual-3': null },
          autoSaveError: null,
          lastSaveFailure: null,
        });
        useLogStore.getState().info('SYSTEM', '保存用データベース初期化完了');
      },

      refreshSaveInfo: async () => {
        if (useUIStore.getState().isPreviewPlaying) return;
        try {
          const [autoSummary, summaries] = await Promise.all([
            getProjectPersistenceAdapter().getAutoSaveSummary(),
            getProjectPersistenceAdapter().getManualProjectSummaries(),
          ]);
          set((state) => ({
            lastAutoSave: autoSummary?.savedAt ?? null,
            autoThumbnailDataUrl: autoSummary?.thumbnailDataUrl ?? null,
            lastAutoSaveActivityAt: state.lastAutoSaveActivityAt ?? (autoSummary?.savedAt ?? null),
            lastManualSave: latestManualSavedAt(summaries),
            manualProjects: summaries,
          }));
        } catch {
          // ignore
        }
      },

      refreshSaveHealth: async (loader) => {
        if (useUIStore.getState().isPreviewPlaying) return;
        if (!loader) {
          set({ saveHealth: null, saveHealthError: null });
          return;
        }

        const operationId = createDiagnosticId('save-health');
        try {
          const health = await loader();
          set({ saveHealth: health, saveHealthError: null });
          if (health) {
            useLogStore.getState().info('SYSTEM', '保存領域診断を更新', {
              operationId,
              persistenceMode: health.persistenceMode,
              launchContext: health.launchContext,
              storageEstimate: health.storageEstimate,
              supportsStorageEstimate: health.supportsStorageEstimate,
              supportsPersistApi: health.supportsPersistApi,
              warnings: health.warnings,
            });
          }
        } catch (error) {
          const message = getProjectStoreErrorMessage(error);
          useLogStore.getState().warn('SYSTEM', '保存領域診断の取得に失敗', {
            operationId,
            error: message,
          });
          set({ saveHealth: null, saveHealthError: message });
        }
      },

      updateAutoSaveRuntime: ({ status, activityAt }) => set((state) => ({
        autoSaveRuntimeStatus: status,
        lastAutoSaveActivityAt: activityAt === undefined ? state.lastAutoSaveActivityAt : activityAt,
      })),

      requestAutoSaveRestart: () => set((state) => ({
        autoSaveRestartToken: state.autoSaveRestartToken + 1,
      })),

      clearAutoSaveError: () => set({ autoSaveError: null }),
      clearLastSaveFailure: () => set({ lastSaveFailure: null }),
      clearSaveHealthError: () => set({ saveHealthError: null }),
    }),
    { name: 'ProjectStore' }
  )
);
