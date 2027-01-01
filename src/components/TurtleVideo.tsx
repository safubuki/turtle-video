/**
 * @file TurtleVideo.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 動画編集アプリケーションのメインコンポーネント。タイムライン管理、再生制御、レンダリングループ、および各種セクションの統合を行う。
 */
import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';

import type { AppFlavor } from '../app/resolveAppFlavor';
import { getAppFlavorUiCapabilities } from '../app/appFlavorUi';
import type {
  BgmKeepPoint,
  MediaItem,
  MediaColorAdjust,
  MediaColorPresetId,
  AudioTrack,
  NarrationClip,
  NarrationScriptStyle,
  NarrationScriptModel,
  AiNarrationTakeCandidate,
  AiNarrationTakeCount,
  WatermarkOverlay,
  EndrollOverlay,
  ExportOutputOptions,
} from '../types';
import type { ExportRuntime } from './turtle-video/exportRuntime';
import type { SectionHelpKey } from '../constants/sectionHelp';
import type { PreviewRuntime } from './turtle-video/previewRuntime';
import type { SaveRuntime } from './turtle-video/saveRuntime';
import {
  VOICE_OPTIONS,
  DEFAULT_NARRATION_TTS_ENGINE,
  IMAGE_DURATION_STEP,
} from '../constants';
import { resolveCanvasReferenceDimensions, useCanvasStore } from '../stores/canvasStore';
import type { AspectRatio } from '../stores/canvasStore';

import type { ExportPreparationStep } from '../hooks/export-strategies/types';
import { usePreventUnload } from '../hooks/usePreventUnload';
import { usePreventWindowFileDrop } from '../hooks/useFileDropZone';
import { useTimelineWaveform } from '../hooks/useTimelineWaveform';
import { useAutoExportFrameRate } from '../hooks/useAutoExportFrameRate';
import { DEFAULT_EXPORT_FRAME_INTERPOLATION, DEFAULT_EXPORT_FRAME_RATE } from '../utils/exportFrameRate';
import { findAdjacentSilenceBoundary, planClippingFixUpdates, planVolumeMaximizeUpdates } from '../utils/timelineWaveform';
import { useProjectStore } from '../stores/projectStore';

// Utils
import {
  captureCanvasAsImage,
  renderFrameToSizedCanvas,
  copyCanvasIntoSnapshot,
  createCaptionFreeSnapshot,
  waitForPreviewFrameSettled,
  waitForVideoFrameAtTime,
} from '../utils/canvas';
import { resolveCaptureFrameTarget } from '../utils/previewCaptureFrame';
import {
  buildAiNarrationTakeFileName,
  preserveOriginalFileName,
  resolveAiNarrationFileName,
} from '../utils/fileNames';
import { ensureWavTrailingSilence } from '../utils/audio';
import {
  AI_NARRATION_TAKE_INTERVAL_MS,
  AI_NARRATION_TAKE_RETRY_COOLDOWN_MS,
  runSequentialNarrationTakes,
  type AiNarrationTakeProgress,
} from '../utils/aiNarrationTakes';
import { fetchGeminiWithRetry } from '../utils/geminiRetry';
import { describeGeminiException, readGeminiHttpError, toSpeechErrorInfo, type GeminiErrorInfo } from '../utils/geminiErrors';
import {
  generateNarrationScript,
  getSavedScriptModel,
  getScriptModelLabel,
  saveScriptModel,
  type AiScriptStatus,
} from '../utils/narrationScriptGeneration';
import { DEFAULT_SCRIPT_SECONDS, estimateNarrationSeconds, normalizeScriptPrompt, snapScriptSeconds } from '../utils/narrationScript';
import { DEFAULT_NARRATION_DELIVERY, buildGemini38TtsRequest, GEMINI_38_INTERACTIONS_URL, normalizeNarrationTtsEngine, readGemini38OutputAudio } from '../utils/gemini38Tts';
import { saveBlobWithClientFileStrategy, saveObjectUrlWithClientFileStrategy } from '../utils/fileSave';
import {
  buildCaptionLayerVideoFileName,
  buildCaptionSubtitleFileName,
  DEFAULT_EXPORT_OUTPUT_OPTIONS,
  normalizeExportOutputOptions,
  resolveCaptionLayerFormatDescriptor,
} from '../utils/captionLayerExport';
import {
  buildSubtitleFileContent,
  subtitleMimeType,
} from '../utils/captionSubtitle';
import { openFilesWithPicker, shouldUseMediaOpenFilePicker } from '../utils/platform';
import { computeTransitionTimelineRanges } from '../utils/transitionTimeline';
import { resolveFocusedClipId } from '../utils/clipCardDisclosure';
import {
  holdVideoForBackgroundCapture,
  isVideoHeldByBackgroundCapture,
  releaseVideoFromBackgroundCapture,
} from '../utils/backgroundCaptureVideoHold';
import { resolveMediaZoomEndpointPreview, type MediaTransformResetKind, type MediaZoomEndpointPreview } from '../utils/mediaZoom';
import { buildGlobalMediaColorKey, buildMediaColorKey, resolveEffectiveGlobalColorAdjust } from '../utils/mediaColor';
import { computeClipColorMatchToNeighbor, type ColorMatchDirection } from '../utils/mediaColorSampler';
import type { ColorSnapshot } from './media/ClipColorPanel';
import type { MediaComposition, MediaMotionPoint } from '../utils/mediaMotion';
import { buildMediaStretchKey, type MediaStretch } from '../utils/mediaStretch';
import { isBgmRemovalActive, isVoiceRemovalActive } from '../utils/voiceIsolationMix';
import { releaseLiveAudioEffect } from '../utils/audioEffectLiveChain';
import { isDefaultBulkAudioEffect, resolveBulkAudioEffect } from '../utils/audioEffects';
import {
  getMixedAudioKey,
  getMixedVoiceAudio,
  getVoiceIsolationFileKey,
  releaseUnusedMixedAudio,
  releaseUnusedVoiceTracks,
  requestVoiceIsolation,
} from '../utils/voiceIsolationService';
import { getEndrollDuration } from '../utils/endrollOverlay';
import { planNarrationCaptions, type VoiceRun } from '../utils/narrationCaptionAlign';
import { DEFAULT_CAPTION_GRAPHEMES, estimateCaptionWidth } from '../utils/narrationCaptionPlan';
import { CAPTION_FONT_SIZE_CUSTOM_MIN, resolveCaptionBaseFontSize, resolveCaptionLineCapacity } from '../utils/captionStyle';
import { getSavedCaptionsWithNarration, saveCaptionsWithNarration } from '../utils/narrationCaptionPreference';
import { analyzeNarrationWaveform } from '../hooks/useNarrationWaveform';
import { snapTimeToLimitEnd } from '../utils/timeStepperInput';
import {
  computeVideoTrimFromPreviewPosition,
  buildAutoProjectPosterContentKey,
  resolveAutoProjectPosterCaptureTime,
  resolveAutoProjectPosterCaptureIdentity,
  resolveAutoProjectPosterCaptureTarget,
  isCanvasEffectivelyBlank,
  createPosterDataUrlFromCanvas,
  isSupportedLogoImageFile,
  snapshotLogoImageFile,
  normalizeImageDuration,
  resolveImageDurationFromPreviewPosition,
} from '../utils/media';
import { computeTimelineDurationFromSource, resolveVideoSpeedRampForItem } from '../utils/playbackSpeed';
import {
  resolveTitleMiniPreviewCaptureTarget,
  resolveTitleMiniPreviewFrameTimes,
} from '../utils/titleOpeningFrame';

// Zustand Stores
import { useMediaStore, useAudioStore, useUIStore, useCaptionStore, useOverlayStore, useLogStore, createNarrationClip } from '../stores';
import { useOfflineModeStore } from '../stores/offlineModeStore';

// コンポーネント
import Toast from './common/Toast';
import ErrorMessage from './common/ErrorMessage';
import MediaResourceLoader from './media/MediaResourceLoader';
import Header from './Header';
import ClipsSection from './sections/ClipsSection';
import BgmSection from './sections/BgmSection';
import NarrationSection from './sections/NarrationSection';
import CaptionSection from './sections/CaptionSection';
import OverlaySection from './sections/OverlaySection';
import ClipAudioSettingsPanel from './sections/ClipAudioSettingsPanel';
import ClipColorSettingsPanel from './sections/ClipColorSettingsPanel';
import { VideoTitleSettingsBlock } from './sections/VideoTitleSettingsPanel';
import PreviewSection from './sections/PreviewSection';
import AiModal from './modals/AiModal';
import AiExternalNoticeModal from './modals/AiExternalNoticeModal';
import SettingsModal, { getStoredApiKey } from './modals/SettingsModal';
import {
  hasAcknowledgedAiExternalNotice,
  saveAiExternalNoticeAcknowledged,
} from '../utils/aiNarrationNoticePreference';
import SaveLoadModal from './modals/SaveLoadModal';
import SectionHelpModal from './modals/SectionHelpModal';
import type {
  PreviewCacheEntry,
  PreviewCacheStatus,
} from './turtle-video/previewCacheContract';
import { releaseSharedMediaElementsForRemount } from './turtle-video/mediaRemount';

// --- 自動プロジェクトポスターのキャプチャ待ち設定 ---
// 動画のシークは非同期で、rAF 1 回（約16ms）では完了しない。完了前に撮ると
// preview engine の描画条件（readyState >= 2 && !seeking）を満たさず黒を掴む。
/** 内容変更を検知してからキャプチャ開始までの猶予（要素の差し替え・再読込を待つ） */
const AUTO_POSTER_CAPTURE_INITIAL_DELAY_MS = 150;
/** アクティブ要素が描画可能になるまでの最大待ち時間 */
const AUTO_POSTER_MEDIA_SETTLE_TIMEOUT_MS = 2500;
/** 描画可能判定のポーリング間隔 */
const AUTO_POSTER_MEDIA_SETTLE_POLL_MS = 50;
/** 黒フレームを掴んだときの撮り直し回数 */
const AUTO_POSTER_CAPTURE_MAX_ATTEMPTS = 3;
/** 撮り直し前の待ち時間 */
const AUTO_POSTER_CAPTURE_RETRY_DELAY_MS = 120;
/** キャプチャ対象の元動画時刻として許容するズレ（キーフレーム吸着を見込む） */
const AUTO_POSTER_CAPTURE_SOURCE_TIME_TOLERANCE_SEC = 0.2;

// API キー取得関数（localStorage優先、フォールバックで環境変数）
const getApiKey = (): string => {
  const storedKey = getStoredApiKey();
  if (storedKey) return storedKey;
  return import.meta.env.VITE_GEMINI_API_KEY || '';
};

const EXPORT_FINALIZING_EPSILON_SEC = 0.05;
const EXPORT_FINALIZING_TIMEOUT_WARNING = '保存ファイルの作成に時間がかかっています...';
const EXPORT_FINALIZING_TIMEOUT_ERROR = '保存ファイルの作成に時間がかかっています。ログを確認してください。';

interface TurtleVideoProps {
  appFlavor: AppFlavor;
  previewRuntime: PreviewRuntime;
  exportRuntime: ExportRuntime;
  saveRuntime: SaveRuntime;
}

const TurtleVideo: React.FC<TurtleVideoProps> = ({ appFlavor, previewRuntime, exportRuntime, saveRuntime }) => {
  // 離脱防止フックを使用
  usePreventUnload();
  // セクション外にファイルを落としてブラウザがファイルを開き、編集画面から離脱するのを防ぐ
  usePreventWindowFileDrop();
  const uiCapabilities = useMemo(() => getAppFlavorUiCapabilities(appFlavor), [appFlavor]);

  // === Zustand Stores ===
  // Canvas Store (動的キャンバスサイズ)
  const canvasWidth = useCanvasStore((s) => s.width);
  const canvasHeight = useCanvasStore((s) => s.height);
  const aspectRatio = useCanvasStore((s) => s.aspectRatio);
  const posterAspectKey = aspectRatio === 'auto' ? `auto:${canvasWidth}x${canvasHeight}` : aspectRatio;
  const setAspectRatio = useCanvasStore((s) => s.setAspectRatio);
  const resetCanvasSize = useCanvasStore((s) => s.resetCanvasSize);
  const applyCanvasFromSource = useCanvasStore((s) => s.applyFromSource);

  // Media Store
  const mediaItems = useMediaStore((s) => s.mediaItems);
  /**
   * クリップだけの長さ（エンドロールを含まない）。
   * クリップの配置・active 判定・キャプション・ナレーションはこちらを基準にする。
   * 出力全体の長さは後段で算出する `totalDuration`（= clipsDuration + エンドロール尺）。
   */
  const clipsDuration = useMediaStore((s) => s.totalDuration);
  const isClipsLocked = useMediaStore((s) => s.isClipsLocked);
  const clipListRestoreEpoch = useMediaStore((s) => s.clipListRestoreEpoch);
  const addMediaItems = useMediaStore((s) => s.addMediaItems);
  const removeMediaItem = useMediaStore((s) => s.removeMediaItem);
  const moveMediaItem = useMediaStore((s) => s.moveMediaItem);
  const setVideoDuration = useMediaStore((s) => s.setVideoDuration);
  const updateVideoTrim = useMediaStore((s) => s.updateVideoTrim);
  const setProjectPosterManual = useMediaStore((s) => s.setProjectPosterManual);
  const resetProjectPosterToAuto = useMediaStore((s) => s.resetProjectPosterToAuto);
  const projectPosterMode = useMediaStore((s) => s.projectPosterMode);
  const projectPosterTimelineTime = useMediaStore((s) => s.projectPosterTimelineTime);
  const projectPosterDataUrl = useMediaStore((s) => s.projectPosterDataUrl);
  const projectPosterAspectRatio = useMediaStore((s) => s.projectPosterAspectRatio);
  const setProjectPosterDataUrl = useMediaStore((s) => s.setProjectPosterDataUrl);
  const reconcileProjectPosterAspectRatio = useMediaStore(
    (s) => s.reconcileProjectPosterAspectRatio,
  );
  const updateImageDuration = useMediaStore((s) => s.updateImageDuration);
  const updateScale = useMediaStore((s) => s.updateScale);
  const updateStretch = useMediaStore((s) => s.updateStretch);
  const updateBgmKeepRatio = useMediaStore((s) => s.updateBgmKeepRatio);
  const updateVoiceKeepRatio = useMediaStore((s) => s.updateVoiceKeepRatio);
  const updateBgmKeepCurve = useMediaStore((s) => s.updateBgmKeepCurve);
  const updateMotionPoint = useMediaStore((s) => s.updateMotionPoint);
  const setMotionEnd = useMediaStore((s) => s.setMotionEnd);
  const inheritPreviousComposition = useMediaStore((s) => s.inheritPreviousComposition);
  const splitMediaItem = useMediaStore((s) => s.splitMediaItem);
  const updatePosition = useMediaStore((s) => s.updatePosition);
  const rotateClip = useMediaStore((s) => s.rotateClip);
  const updateBlur = useMediaStore((s) => s.updateBlur);
  const updateColorAdjust = useMediaStore((s) => s.updateColorAdjust);
  const applyColorMatch = useMediaStore((s) => s.applyColorMatch);
  const updateColorMatchStrength = useMediaStore((s) => s.updateColorMatchStrength);
  const clearColorMatch = useMediaStore((s) => s.clearColorMatch);
  const resetColor = useMediaStore((s) => s.resetColor);
  const resetTransform = useMediaStore((s) => s.resetTransform);
  const toggleTransformPanel = useMediaStore((s) => s.toggleTransformPanel);
  const updateVolume = useMediaStore((s) => s.updateVolume);
  const toggleMute = useMediaStore((s) => s.toggleMute);
  const updateVideoPlaybackSpeed = useMediaStore((s) => s.updateVideoPlaybackSpeed);
  const updateVideoSpeedRampIn = useMediaStore((s) => s.updateVideoSpeedRampIn);
  const updateVideoSpeedRampDuration = useMediaStore((s) => s.updateVideoSpeedRampDuration);
  const updateVideoShowSpeedBadge = useMediaStore((s) => s.updateVideoShowSpeedBadge);
  const updateVideoSpeedBadgeLabelStyle = useMediaStore((s) => s.updateVideoSpeedBadgeLabelStyle);
  const updateVideoSpeedBadgePosition = useMediaStore((s) => s.updateVideoSpeedBadgePosition);
  const applyVideoSpeedBadgePreset = useMediaStore((s) => s.applyVideoSpeedBadgePreset);
  const setAllVideosMuted = useMediaStore((s) => s.setAllVideosMuted);
  const bulkVideoMuted = useMediaStore((s) => s.bulkVideoMuted);
  const bulkVideoVolumeEnabled = useMediaStore((s) => s.bulkVideoVolumeEnabled);
  const bulkVideoVolume = useMediaStore((s) => s.bulkVideoVolume);
  const videoAudioNormalizeEnabled = useMediaStore((s) => s.videoAudioNormalizeEnabled);
  const videoAudioNormalizeMode = useMediaStore((s) => s.videoAudioNormalizeMode);
  const setBulkVideoVolumeEnabled = useMediaStore((s) => s.setBulkVideoVolumeEnabled);
  const setBulkVideoVolume = useMediaStore((s) => s.setBulkVideoVolume);
  const setVideoAudioNormalizeEnabled = useMediaStore((s) => s.setVideoAudioNormalizeEnabled);
  const setVideoAudioNormalizeMode = useMediaStore((s) => s.setVideoAudioNormalizeMode);
  const applyVideoNormalizeGains = useMediaStore((s) => s.applyVideoNormalizeGains);
  const toggleFadeIn = useMediaStore((s) => s.toggleFadeIn);
  const toggleFadeOut = useMediaStore((s) => s.toggleFadeOut);
  const updateFadeInDuration = useMediaStore((s) => s.updateFadeInDuration);
  const updateFadeOutDuration = useMediaStore((s) => s.updateFadeOutDuration);
  const toggleItemLock = useMediaStore((s) => s.toggleItemLock);
  const toggleClipsLock = useMediaStore((s) => s.toggleClipsLock);
  const clearAllMedia = useMediaStore((s) => s.clearAllMedia);
  const resetBulkVideoAudioSettings = useMediaStore((s) => s.resetBulkVideoAudioSettings);
  const bulkColorEnabled = useMediaStore((s) => s.bulkColorEnabled);
  const bulkColorAdjust = useMediaStore((s) => s.bulkColorAdjust);
  const bulkVideoAudioEffect = useMediaStore((s) => s.bulkVideoAudioEffect);
  const setBulkVideoAudioEffect = useMediaStore((s) => s.setBulkVideoAudioEffect);
  const updateAudioEffect = useMediaStore((s) => s.updateAudioEffect);
  const clearVideoAudioEffects = useMediaStore((s) => s.clearVideoAudioEffects);
  const bulkColorPresetId = useMediaStore((s) => s.bulkColorPresetId);
  const bulkColorPresetStrength = useMediaStore((s) => s.bulkColorPresetStrength);
  const setBulkColorEnabled = useMediaStore((s) => s.setBulkColorEnabled);
  const updateBulkColorAdjust = useMediaStore((s) => s.updateBulkColorAdjust);
  const applyBulkColorPreset = useMediaStore((s) => s.applyBulkColorPreset);
  const setBulkColorPresetStrength = useMediaStore((s) => s.setBulkColorPresetStrength);
  const resetBulkColor = useMediaStore((s) => s.resetBulkColor);
  const globalColorPreviewKey = buildGlobalMediaColorKey(bulkColorEnabled, bulkColorAdjust);
  const isGlobalColorActive = Boolean(resolveEffectiveGlobalColorAdjust(bulkColorEnabled, bulkColorAdjust));

  // Audio Store
  const bgm = useAudioStore((s) => s.bgm);
  const isBgmLocked = useAudioStore((s) => s.isBgmLocked);

  const setBgm = useAudioStore((s) => s.setBgm);
  const updateBgmStartPoint = useAudioStore((s) => s.updateBgmStartPoint);
  const updateBgmDelay = useAudioStore((s) => s.updateBgmDelay);
  const updateBgmVolume = useAudioStore((s) => s.updateBgmVolume);
  const toggleBgmFadeIn = useAudioStore((s) => s.toggleBgmFadeIn);
  const toggleBgmFadeOut = useAudioStore((s) => s.toggleBgmFadeOut);
  const updateBgmFadeInDuration = useAudioStore((s) => s.updateBgmFadeInDuration);
  const updateBgmFadeOutDuration = useAudioStore((s) => s.updateBgmFadeOutDuration);
  const toggleBgmLock = useAudioStore((s) => s.toggleBgmLock);
  const removeBgm = useAudioStore((s) => s.removeBgm);

  // 複数 BGM クリップ（standard フレーバー限定機能）
  const bgmClips = useAudioStore((s) => s.bgmClips);
  const addBgmClip = useAudioStore((s) => s.addBgmClip);
  const migrateLegacyBgmToClips = useAudioStore((s) => s.migrateLegacyBgmToClips);
  const bulkBgmMuted = useAudioStore((s) => s.bulkBgmMuted);
  const bulkBgmVolumeEnabled = useAudioStore((s) => s.bulkBgmVolumeEnabled);
  const bulkBgmVolume = useAudioStore((s) => s.bulkBgmVolume);
  const bgmAudioNormalizeEnabled = useAudioStore((s) => s.bgmAudioNormalizeEnabled);
  const bgmAudioNormalizeMode = useAudioStore((s) => s.bgmAudioNormalizeMode);
  const setBulkBgmVolumeEnabled = useAudioStore((s) => s.setBulkBgmVolumeEnabled);
  const setBulkBgmVolume = useAudioStore((s) => s.setBulkBgmVolume);
  const setBgmAudioNormalizeEnabled = useAudioStore((s) => s.setBgmAudioNormalizeEnabled);
  const setBgmAudioNormalizeMode = useAudioStore((s) => s.setBgmAudioNormalizeMode);
  const applyBgmNormalizeGains = useAudioStore((s) => s.applyBgmNormalizeGains);
  const setAllBgmClipsMuted = useAudioStore((s) => s.setAllBgmClipsMuted);
  const bulkBgmAudioEffect = useAudioStore((s) => s.bulkBgmAudioEffect);
  const setBulkBgmAudioEffect = useAudioStore((s) => s.setBulkBgmAudioEffect);
  const clearBgmAudioEffects = useAudioStore((s) => s.clearBgmAudioEffects);

  const narrations = useAudioStore((s) => s.narrations);
  const isNarrationLocked = useAudioStore((s) => s.isNarrationLocked);
  const bulkNarrationMuted = useAudioStore((s) => s.bulkNarrationMuted);
  const bulkNarrationVolumeEnabled = useAudioStore((s) => s.bulkNarrationVolumeEnabled);
  const bulkNarrationVolume = useAudioStore((s) => s.bulkNarrationVolume);
  const narrationAudioNormalizeEnabled = useAudioStore((s) => s.narrationAudioNormalizeEnabled);
  const narrationAudioNormalizeMode = useAudioStore((s) => s.narrationAudioNormalizeMode);
  const setBulkNarrationVolumeEnabled = useAudioStore((s) => s.setBulkNarrationVolumeEnabled);
  const setBulkNarrationVolume = useAudioStore((s) => s.setBulkNarrationVolume);
  const setNarrationAudioNormalizeEnabled = useAudioStore((s) => s.setNarrationAudioNormalizeEnabled);
  const setNarrationAudioNormalizeMode = useAudioStore((s) => s.setNarrationAudioNormalizeMode);
  const applyNarrationNormalizeGains = useAudioStore((s) => s.applyNarrationNormalizeGains);
  const setAllNarrationsMuted = useAudioStore((s) => s.setAllNarrationsMuted);
  const bulkNarrationAudioEffect = useAudioStore((s) => s.bulkNarrationAudioEffect);
  const setBulkNarrationAudioEffect = useAudioStore((s) => s.setBulkNarrationAudioEffect);
  const updateNarrationAudioEffect = useAudioStore((s) => s.updateNarrationAudioEffect);
  const clearNarrationAudioEffects = useAudioStore((s) => s.clearNarrationAudioEffects);
  const addNarration = useAudioStore((s) => s.addNarration);
  const splitNarration = useAudioStore((s) => s.splitNarration);
  const updateNarrationStartTime = useAudioStore((s) => s.updateNarrationStartTime);
  const updateNarrationVolume = useAudioStore((s) => s.updateNarrationVolume);
  const toggleNarrationMute = useAudioStore((s) => s.toggleNarrationMute);
  const updateNarrationTrim = useAudioStore((s) => s.updateNarrationTrim);
  const setNarrationEndTime = useAudioStore((s) => s.setNarrationEndTime);
  const updateNarrationMeta = useAudioStore((s) => s.updateNarrationMeta);
  const replaceNarrationAudio = useAudioStore((s) => s.replaceNarrationAudio);
  const moveNarration = useAudioStore((s) => s.moveNarration);
  const toggleNarrationLock = useAudioStore((s) => s.toggleNarrationLock);
  const removeNarration = useAudioStore((s) => s.removeNarration);
  const clearAllAudio = useAudioStore((s) => s.clearAllAudio);
  const resetBulkAudioSettings = useAudioStore((s) => s.resetBulkAudioSettings);

  // UI Store
  const toastMessage = useUIStore((s) => s.toastMessage);
  const errorMsg = useUIStore((s) => s.errorMsg);
  const errorCount = useUIStore((s) => s.errorCount);
  const isPlaying = useUIStore((s) => s.isPlaying);
  const currentTime = useUIStore((s) => s.currentTime);
  const isProcessing = useUIStore((s) => s.isProcessing);
  const exportUrl = useUIStore((s) => s.exportUrl);
  const exportExt = useUIStore((s) => s.exportExt);
  const showAiModal = useUIStore((s) => s.showAiModal);
  const aiPrompt = useUIStore((s) => s.aiPrompt);
  const aiPromptDetail = useUIStore((s) => s.aiPromptDetail);
  const aiScript = useUIStore((s) => s.aiScript);
  const aiVoice = useUIStore((s) => s.aiVoice);
  const aiSecondVoice = useUIStore((s) => s.aiSecondVoice);
  const aiSecondDelivery = useUIStore((s) => s.aiSecondDelivery);
  const aiVoiceStyle = useUIStore((s) => s.aiVoiceStyle);
  const aiNarrationScene = useUIStore((s) => s.aiNarrationScene);
  const aiTtsEngine = useUIStore((s) => s.aiTtsEngine);
  const aiTtsTone = useUIStore((s) => s.aiTtsTone);
  const aiTtsPace = useUIStore((s) => s.aiTtsPace);
  const aiTtsStyleDetail = useUIStore((s) => s.aiTtsStyleDetail);
  const setAiNarrationScene = useUIStore((s) => s.setAiNarrationScene);
  const setAiTtsEngine = useUIStore((s) => s.setAiTtsEngine);
  const setAiTtsTone = useUIStore((s) => s.setAiTtsTone);
  const setAiTtsPace = useUIStore((s) => s.setAiTtsPace);
  const setAiTtsStyleDetail = useUIStore((s) => s.setAiTtsStyleDetail);
  const isAiLoading = useUIStore((s) => s.isAiLoading);

  const clearToast = useUIStore((s) => s.clearToast);
  const showToast = useUIStore((s) => s.showToast);
  const setError = useUIStore((s) => s.setError);
  const clearError = useUIStore((s) => s.clearError);
  const offlineMode = useOfflineModeStore((s) => s.offlineMode);
  const play = useUIStore((s) => s.play);
  const pause = useUIStore((s) => s.pause);
  const setCurrentTime = useUIStore((s) => s.setCurrentTime);
  const setProcessing = useUIStore((s) => s.setProcessing);
  const setLoading = useUIStore((s) => s.setLoading);
  const setPreviewPlaying = useUIStore((s) => s.setPreviewPlaying);

  const isLoading = useUIStore((s) => s.isLoading);
  const setExportUrl = useUIStore((s) => s.setExportUrl);
  const setExportExt = useUIStore((s) => s.setExportExt);
  const clearExport = useUIStore((s) => s.clearExport);
  const openAiModal = useUIStore((s) => s.openAiModal);
  const closeAiModal = useUIStore((s) => s.closeAiModal);
  const setAiPrompt = useUIStore((s) => s.setAiPrompt);
  const setAiPromptDetail = useUIStore((s) => s.setAiPromptDetail);
  const setAiScript = useUIStore((s) => s.setAiScript);
  const setAiVoice = useUIStore((s) => s.setAiVoice);
  const setAiSecondVoice = useUIStore((s) => s.setAiSecondVoice);
  const setAiSecondDelivery = useUIStore((s) => s.setAiSecondDelivery);
  const setAiVoiceStyle = useUIStore((s) => s.setAiVoiceStyle);
  const setAiLoading = useUIStore((s) => s.setAiLoading);
  const resetUI = useUIStore((s) => s.resetUI);

  // Caption Store
  const captions = useCaptionStore((s) => s.captions);
  const captionSettings = useCaptionStore((s) => s.settings);
  const isCaptionLocked = useCaptionStore((s) => s.isLocked);
  const addCaption = useCaptionStore((s) => s.addCaption);
  const replaceCaptions = useCaptionStore((s) => s.replaceCaptions);
  const shiftCaptions = useCaptionStore((s) => s.shiftCaptions);
  const updateCaption = useCaptionStore((s) => s.updateCaption);
  const setCaptionFontSizeCustom = useCaptionStore((s) => s.setFontSizeCustom);
  const setCaptionPositionCustom = useCaptionStore((s) => s.setPositionCustom);
  const removeCaption = useCaptionStore((s) => s.removeCaption);
  const moveCaption = useCaptionStore((s) => s.moveCaption);
  const clearAllCaptions = useCaptionStore((s) => s.clearAllCaptions);
  const setCaptionEnabled = useCaptionStore((s) => s.setEnabled);
  const setCaptionFontSize = useCaptionStore((s) => s.setFontSize);
  const setCaptionFontStyle = useCaptionStore((s) => s.setFontStyle);
  const setCaptionTextAlign = useCaptionStore((s) => s.setTextAlign);
  const setCaptionFontColor = useCaptionStore((s) => s.setFontColor);
  const setCaptionStrokeColor = useCaptionStore((s) => s.setStrokeColor);
  const setCaptionStrokeWidth = useCaptionStore((s) => s.setStrokeWidth);
  const setCaptionPosition = useCaptionStore((s) => s.setPosition);
  const setCaptionBlur = useCaptionStore((s) => s.setBlur);
  const setCaptionBackgroundEnabled = useCaptionStore((s) => s.setBackgroundEnabled);
  const setCaptionBackgroundColor = useCaptionStore((s) => s.setBackgroundColor);
  const setCaptionBackgroundOpacity = useCaptionStore((s) => s.setBackgroundOpacity);
  const setCaptionBackgroundRadius = useCaptionStore((s) => s.setBackgroundRadius);
  const setBulkFadeIn = useCaptionStore((s) => s.setBulkFadeIn);
  const setBulkFadeOut = useCaptionStore((s) => s.setBulkFadeOut);
  const setBulkFadeInDuration = useCaptionStore((s) => s.setBulkFadeInDuration);
  const setBulkFadeOutDuration = useCaptionStore((s) => s.setBulkFadeOutDuration);
  const toggleCaptionLock = useCaptionStore((s) => s.toggleLock);
  const resetCaptions = useCaptionStore((s) => s.resetCaptions);
  // 動画タイトル（Issue #211・キャプションとは別管理）
  const videoTitle = useCaptionStore((s) => s.title);
  const updateVideoTitle = useCaptionStore((s) => s.updateTitle);
  const setVideoTitleRange = useCaptionStore((s) => s.setTitleRange);
  const resetVideoTitle = useCaptionStore((s) => s.resetTitle);

  // プロジェクト全体ウォーターマーク（Issue #210・カードとは独立）
  const watermarkOverlay = useOverlayStore((s) => s.watermark);
  const setWatermarkImage = useOverlayStore((s) => s.setWatermarkImage);
  const updateWatermark = useOverlayStore((s) => s.updateWatermark);
  const setWatermarkRange = useOverlayStore((s) => s.setWatermarkRange);
  const removeWatermarkImage = useOverlayStore((s) => s.removeWatermarkImage);
  const resetWatermark = useOverlayStore((s) => s.resetWatermark);

  // エンドロール（クリップの後に続く単色背景 + ロゴ）。ウォーターマークとは独立
  const endrollOverlay = useOverlayStore((s) => s.endroll);
  const setEndrollImage = useOverlayStore((s) => s.setEndrollImage);
  const updateEndroll = useOverlayStore((s) => s.updateEndroll);
  const removeEndrollImage = useOverlayStore((s) => s.removeEndrollImage);

  /**
   * タイムラインが伸びる秒数。無効・画像なしなら 0。
   * 0 のとき totalDuration === clipsDuration となり、既存の挙動と完全に一致する。
   */
  const endrollDuration = useMemo(
    () => getEndrollDuration(endrollOverlay),
    [endrollOverlay],
  );

  /**
   * 出力全体の長さ（クリップ + エンドロール）。
   * シークバー範囲・再生終了判定・エクスポート尺・BGM の末尾フェードはこちらを使う。
   */
  const totalDuration = clipsDuration + endrollDuration;

  /**
   * プレビューがエンドロール区間を表示中か。
   * 自動サムネイルのキャプチャ（先頭付近を本物の canvas へ描く）を見送る判定に使う。
   * boolean にしておくことで、区間を出入りした時だけ effect が再評価される
   * （currentTime そのものを依存にすると毎フレーム再実行されてしまう）。
   */
  const isPreviewInEndroll = endrollDuration > 0 && currentTime >= clipsDuration;

  // Log Store
  const logInfo = useLogStore((s) => s.info);
  const logWarn = useLogStore((s) => s.warn);
  const logError = useLogStore((s) => s.error);
  const logDebug = useLogStore((s) => s.debug);
  const updateMemoryStats = useLogStore((s) => s.updateMemoryStats);

  // === Local State ===
  const [reloadKey, setReloadKey] = useState(0);
  const [showSettings, setShowSettings] = useState(false);
  const [showProjectManager, setShowProjectManager] = useState(false);
  const [editingNarrationId, setEditingNarrationId] = useState<string | null>(null);
  const [aiScriptSeconds, setAiScriptSeconds] = useState(DEFAULT_SCRIPT_SECONDS);
  const [aiScriptStyle, setAiScriptStyle] = useState<NarrationScriptStyle>('standard');
  const [aiScriptModel, setAiScriptModel] = useState<NarrationScriptModel>(getSavedScriptModel);
  const [aiScriptStatus, setAiScriptStatus] = useState<AiScriptStatus | null>(null);
  const aiScriptAbortRef = useRef<AbortController | null>(null);
  const aiScriptSkipRef = useRef<(() => void) | null>(null);
  /** 音声作成の失敗。スタジオの中に表示する（背後のページの通知はスタジオに隠れて見えない） */
  const [aiSpeechError, setAiSpeechError] = useState<GeminiErrorInfo | null>(null);
  const [aiTakeCount, setAiTakeCount] = useState<AiNarrationTakeCount>(1);
  const [aiNarrationTakes, setAiNarrationTakes] = useState<AiNarrationTakeCandidate[]>([]);
  const [aiTakeGenerationProgress, setAiTakeGenerationProgress] = useState<AiNarrationTakeProgress | null>(null);
  const [aiTakePartialFailureNotice, setAiTakePartialFailureNotice] = useState('');
  const [pendingAiStudioLaunch, setPendingAiStudioLaunch] = useState<
    { kind: 'add' } | { kind: 'edit'; id: string } | null
  >(null);
  const [activeHelpSection, setActiveHelpSection] = useState<SectionHelpKey | null>(null);
  const [activeHelpInitialCategory, setActiveHelpInitialCategory] = useState<string | undefined>(undefined);
  const [exportPreparationStep, setExportPreparationStep] = useState<ExportPreparationStep | null>(null);
  const [previewCacheStatus, setPreviewCacheStatus] = useState<PreviewCacheStatus>('idle');
  const [previewLoadingLabel, setPreviewLoadingLabel] = useState<string | undefined>(undefined);
  // キャプションを付けられる flavor でだけ、ナレーションと一緒に付ける
  const [captionsWithNarration, setCaptionsWithNarration] = useState(
    () => uiCapabilities.supportsNarrationCaptionGeneration && getSavedCaptionsWithNarration(),
  );
  const handleCaptionsWithNarrationChange = useCallback((enabled: boolean) => {
    setCaptionsWithNarration(enabled);
    saveCaptionsWithNarration(enabled);
  }, []);
  const [captionGeneratingNarrationId, setCaptionGeneratingNarrationId] = useState<string | null>(
    null,
  );

  // Ref
  const mediaItemsRef = useRef<MediaItem[]>([]);
  const bgmRef = useRef<AudioTrack | null>(null);
  const narrationsRef = useRef<NarrationClip[]>([]);
  const aiSpeechRequestInFlightRef = useRef(false);
  const aiSpeechSessionIdRef = useRef(0);
  const aiNarrationTakesRef = useRef<AiNarrationTakeCandidate[]>([]);
  const totalDurationRef = useRef(0);
  /** クリップだけの尺（エンドロールを含まない）。クリップ配置・active 判定に使う */
  const clipsDurationRef = useRef(0);
  // キャプションを描く直前のプレビューフレーム（キャプション設定のミニプレビュー用）。
  // メインプレビューの canvas を直接使うと焼き込み済みキャプションと二重になる。
  const captionFreeSnapshotRef = useRef(createCaptionFreeSnapshot());
  /** タイトルミニビュー専用。再生位置のスナップショットとは別に、先頭付近の映像を保持する */
  const titleOpeningSnapshotRef = useRef(createCaptionFreeSnapshot());
  const titleOpeningCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const titleOpeningContentKeyRef = useRef<string | null>(null);
  const titleOpeningCaptureGenerationRef = useRef(0);
  const [titleOpeningFrameKey, setTitleOpeningFrameKey] = useState(0);
  /**
   * 先頭付近をシークして撮る処理の同時実行を避ける。
   * 自動ポスターとタイトル用静止画が同じ video を奪い合わないようにする。
   */
  const composedFrameCaptureBusyRef = useRef(0);
  const currentTimeRef = useRef(0);
  const projectPosterCaptureGenerationRef = useRef(0);
  /** 自動ポスターの再キャプチャ判定用。並び替え・尺変更などでキーが変わったら先頭付近を取り直す */
  const autoProjectPosterContentKeyRef = useRef<string | null>(null);
  /** 自動ポスターが代表しているフレーム指紋。先頭入れ替え・トリム・速度変更の判定に使う */
  const autoProjectPosterCaptureIdentityRef = useRef<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const displayCanvasBackupRef = useRef<HTMLCanvasElement | null>(null);
  const mediaElementsRef = useRef<Record<string, HTMLVideoElement | HTMLImageElement | HTMLAudioElement>>({});
  const audioCtxRef = useRef<AudioContext | null>(null);
  const previewCacheVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewCacheEntryRef = useRef<PreviewCacheEntry | null>(null);
  const previewCacheStatusRef = useRef<PreviewCacheStatus>('idle');
  const previewCacheKeyRef = useRef<string | null>(null);
  const previewCacheGenerationRef = useRef(0);
  const previewCachePlaybackActiveRef = useRef(false);
  const previewCacheHasBuiltOnceRef = useRef(false);
  const captionGeneratingNarrationIdRef = useRef<string | null>(null);
  const captionedNarrationIds = useMemo(
    () => new Set(captions.flatMap((caption) => caption.narrationId ?? [])),
    [captions],
  );

  // Audio Nodes
  const sourceNodesRef = useRef<Record<string, MediaElementAudioSourceNode>>({});
  const gainNodesRef = useRef<Record<string, GainNode>>({});
  const sourceElementsRef = useRef<Record<string, HTMLMediaElement>>({});
  const pendingAudioDetachTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const masterDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const audioRoutingModeRef = useRef<'preview' | 'export'>('preview');
  const reqIdRef = useRef<number | null>(null);
  const startTimeRef = useRef(0);
  const hiddenStartedAtRef = useRef<number | null>(null);
  const needsResyncAfterVisibilityRef = useRef(false);
  const audioResumeWaitFramesRef = useRef(0);
  const lastVisibilityRefreshAtRef = useRef(0);
  const loopIdRef = useRef(0); // ループの世代を追跡
  const isPlayingRef = useRef(false); // 再生状態を即座に反映するRef
  const isSeekingRef = useRef(false); // シーク中フラグ
  const activeVideoIdRef = useRef<string | null>(null); // 現在再生中のビデオID
  const lastToggleTimeRef = useRef(0); // デバウンス用
  const videoRecoveryAttemptsRef = useRef<Record<string, number>>({}); // ビデオリカバリー試行時刻を追跡
  const exportPlayFailedRef = useRef<Record<string, boolean>>({}); // エクスポート中にplay()が失敗した動画を追跡
  const exportFallbackSeekAtRef = useRef<Record<string, number>>({}); // フォールバックシーク実行時刻を追跡
  const seekingVideosRef = useRef<Set<string>>(new Set()); // シーク中のビデオIDを追跡
  const lastSeekTimeRef = useRef(0); // 最後のシーク時刻（スロットリング用）
  const pendingSeekRef = useRef<number | null>(null); // 保留中のシーク位置
  const wasPlayingBeforeSeekRef = useRef(false); // シーク前の再生状態を保持
  const wasExportProcessingRef = useRef(isProcessing);
  const exportCompletedRef = useRef(false);
  const exportFinalizingUiRef = useRef(false);
  const exportFinalizeWarningShownRef = useRef(false);
  const pendingSeekTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null); // 保留中のシーク処理用タイマー


  const playbackTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null); // 再生開始待機用タイマー
  const seekSettleGenerationRef = useRef(0);
  const previewPlaybackAttemptRef = useRef(0);
  const pendingPausedSeekWaitRef = useRef<{ cleanup: () => void } | null>(null);
  const previewAudioRouteRefreshInFlightRef = useRef<Promise<void> | null>(null);
  const lastIosSafariAudioLogRef = useRef<string>('');
  const requestPreviewAudioRouteRefreshRef = useRef<() => void>(() => { });
  const detachGlobalSeekEndListenersRef = useRef<(() => void) | null>(null);
  const handleSeekEndCallbackRef = useRef<(() => void) | null>(null);
  const renderPausedPreviewFrameAtTimeRef = useRef<(targetTime: number) => void>(() => { });
  const primePreviewAudioOnlyTracksAtTimeRef = useRef<(playbackTime: number) => void>(() => { });
  const cancelSeekPlaybackPrepareRef = useRef<(() => void) | null>(null);
  const isSeekPlaybackPreparingRef = useRef(false);
  const endFinalizedRef = useRef(false); // 終端ファイナライズ済みフラグ（遅延renderFrame競合防止）

  const captionsRef = useRef(captions);
  // Issue #237: タイミング打ちの表示対象はセッション中のプレビューだけに適用する。
  const [previewCaptionIds, setPreviewCaptionIds] = useState<ReadonlySet<string> | null>(null);
  const captionStampBarRef = useRef<HTMLDivElement>(null);
  const previewCaptionIdsRef = useRef<ReadonlySet<string> | null>(null);
  // Issue #247: 終了未確定の対象だけ、プレビュー上で保存済み endTime を超えて表示する。
  const [stampHoldOpenCaptionId, setStampHoldOpenCaptionId] = useState<string | null>(null);
  const stampHoldOpenCaptionIdRef = useRef<string | null>(null);
  const [zoomEndpointPreview, setZoomEndpointPreview] = useState<MediaZoomEndpointPreview | null>(null);
  const zoomEndpointPreviewRef = useRef<MediaZoomEndpointPreview | null>(null);
  const clearZoomEndpointPreview = useCallback(() => {
    zoomEndpointPreviewRef.current = null;
    setZoomEndpointPreview(null);
  }, []);
  // 同じプロジェクトを再読込した場合も、一時的な確認表示を引き継がない。
  useEffect(clearZoomEndpointPreview, [clipListRestoreEpoch, clearZoomEndpointPreview]);
  useEffect(() => {
    if (isPlaying || isProcessing || (zoomEndpointPreview && !mediaItems.some((item) => item.id === zoomEndpointPreview.id))) {
      clearZoomEndpointPreview();
    }
  }, [isPlaying, isProcessing, mediaItems, zoomEndpointPreview, clearZoomEndpointPreview]);
  const captionSettingsRef = useRef(captionSettings);
  const videoTitleRef = useRef(videoTitle);
  const watermarkOverlayRef = useRef<WatermarkOverlay>(watermarkOverlay);
  const watermarkImageRef = useRef<HTMLImageElement | null>(null);
  const endrollOverlayRef = useRef<EndrollOverlay>(endrollOverlay);
  const endrollImageRef = useRef<HTMLImageElement | null>(null);

  // --- 生成済み export クリアヘルパー ---
  // 停止・再生・編集操作時に呼び出し、古いダウンロードボタンを消す。
  // isProcessing 中は何もしない（エクスポート中断は別ルートに任せる）。
  const clearGeneratedExport = useCallback((reason: string) => {
    if (isProcessing) return;
    if (!exportUrl) return;

    clearExport();
    exportCompletedRef.current = false;
    exportFinalizingUiRef.current = false;
    exportFinalizeWarningShownRef.current = false;
    setExportPreparationStep(null);

    logInfo('RENDER', '[DIAG-UI] generated export cleared', {
      reason,
      hadExportUrl: true,
    });
  }, [
    clearExport,
    exportUrl,
    isProcessing,
    logInfo,
    setExportPreparationStep,
  ]);

  const pausePreviewBeforeEdit = useCallback((reason: string) => {
    clearGeneratedExport(`edit:${reason}`);

    if (isProcessing || !isPlayingRef.current) return;

    pause();
    isPlayingRef.current = false;
    setCurrentTime(currentTimeRef.current);

    if (reqIdRef.current !== null) {
      cancelAnimationFrame(reqIdRef.current);
      reqIdRef.current = null;
    }

    logInfo('SYSTEM', 'preview paused before edit', { reason });
  }, [clearGeneratedExport, isProcessing, pause, logInfo, setCurrentTime]);

  /**
   * ナレーションの声に合わせてキャプションを付ける（付け直しも同じ）。
   * auto はナレーションの作成に続けて呼ぶとき。ほかのキャプションがある所には、確かめずに重ねない。
   */
  const addCaptionsFromNarration = useCallback(async (id: string, auto: boolean) => {
    if (captionGeneratingNarrationIdRef.current !== null) return;
    const findClip = () => useAudioStore.getState().narrations.find((item) => item.id === id);
    const clip = findClip();
    if (!clip?.aiScript?.trim()) {
      if (!auto) showToast('このナレーションにはキャプションに使える原稿がありません。');
      return;
    }
    if (useCaptionStore.getState().isLocked) {
      showToast(auto
        ? 'キャプションがロックされているため、キャプションは付けませんでした。'
        : 'キャプションのロックを解除してから付けてください。');
      return;
    }

    captionGeneratingNarrationIdRef.current = id;
    setCaptionGeneratingNarrationId(id);
    try {
      const { buildSpokenChars } = await import('../utils/narrationDelivery');
      let runs: VoiceRun[] | null = null;
      try {
        runs = (await analyzeNarrationWaveform(clip)).voiceRuns;
      } catch (error) {
        logWarn('AUDIO', 'キャプション作成用のナレーション解析に失敗', {
          clipId: clip.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }

      // 解析中に削除・作り直し・トリムされたときは、いまの状態に合わせる
      const current = findClip();
      if (!current || current.url !== clip.url || current.aiScript !== clip.aiScript) return;
      const captionState = useCaptionStore.getState();
      if (captionState.isLocked) return;
      // 縦の動画や大きい文字では 1 行に入る文字が少ないので、画面に収まる長さで分ける
      const canvas = useCanvasStore.getState();
      const fontSize = resolveCaptionBaseFontSize({}, captionState.settings);
      const lineCapacity = resolveCaptionLineCapacity(canvas.width, canvas.height, fontSize);
      const items = planNarrationCaptions({
        spoken: buildSpokenChars(current.aiScript ?? ''),
        runs,
        startTime: current.startTime,
        duration: current.duration,
        trimStart: current.trimStart,
        trimEnd: current.trimEnd,
        limits: { comfortable: Math.min(DEFAULT_CAPTION_GRAPHEMES, lineCapacity), fit: lineCapacity },
      }).map((item) => {
        // 言葉の途中で切らないと収まらない 1 枚は、文字を小さくして収める
        const width = estimateCaptionWidth(item.text);
        if (width <= lineCapacity) return item;
        return { ...item, overrideFontSizeCustom: Math.max(CAPTION_FONT_SIZE_CUSTOM_MIN, Math.floor((fontSize * lineCapacity) / width)) };
      });
      if (items.length === 0) {
        if (!auto) showToast('キャプションを作れませんでした。');
        return;
      }

      const rangeStart = items[0].startTime;
      const rangeEnd = items[items.length - 1].endTime;
      const others = captionState.captions.filter((caption) => (
        caption.narrationId !== id && caption.startTime < rangeEnd && caption.endTime > rangeStart
      ));
      if (others.length > 0) {
        if (auto) {
          showToast('同じ所にほかのキャプションがあるため、付けませんでした。ナレーションのカードから付けられます。', 6000);
          return;
        }
        if (!window.confirm(`同じ所にあるキャプション${others.length}枚を消して、声に合わせたキャプションに置き換えます。よろしいですか？`)) return;
      }

      pausePreviewBeforeEdit('add-narration-captions');
      captionState.replaceNarrationCaptions(id, items, others.map((caption) => caption.id));
      const hiddenNote = captionState.settings.enabled ? '' : 'キャプションは今「非表示」になっています。';
      showToast(runs
        ? `声に合わせてキャプションを${items.length}枚付けました。${hiddenNote}`
        : `キャプションを${items.length}枚付けました。声を解析できなかったため、タイミングは目安です。${hiddenNote}`, 5000);
    } finally {
      captionGeneratingNarrationIdRef.current = null;
      setCaptionGeneratingNarrationId(null);
    }
  }, [logWarn, pausePreviewBeforeEdit, showToast]);

  const handleAddCaptionsFromNarration = useCallback(
    (id: string) => addCaptionsFromNarration(id, false),
    [addCaptionsFromNarration],
  );

  const withPreviewPause = useCallback(<T extends unknown[]>(reason: string, fn: (...args: T) => void) => {
    return (...args: T) => {
      pausePreviewBeforeEdit(reason);
      fn(...args);
    };
  }, [pausePreviewBeforeEdit]);

  /**
   * 再生を止めずに編集を反映する（音量など連続値スライダー用）。
   *
   * 音量スライダーは onChange をドラッグ中ずっと連続発火するため、withPreviewPause だと
   * 1 目盛ごとに pause() + cancelAnimationFrame() が走り、頻繁に動かすほど再生がカクつく。
   * 音量は「再生を聴きながら合わせたい」値なので、一時停止しない方が UX 上も正しい。
   * 生成済みエクスポートの破棄だけは従来どおり行い、出力と編集内容の乖離を防ぐ。
   */
  const withoutPreviewPause = useCallback(<T extends unknown[]>(reason: string, fn: (...args: T) => void) => {
    return (...args: T) => {
      clearGeneratedExport(`edit:${reason}`);
      fn(...args);
    };
  }, [clearGeneratedExport]);

  /**
   * 連続値スライダー版の `onBeforeEdit`。
   *
   * BgmClipList のように子側でストアを直接呼ぶ場合は、`withoutPreviewPause` のラップではなく
   * 「編集直前フック」だけを差し替える。pausePreviewBeforeEdit と同じ位置に置き換わり、
   * 一時停止せずエクスポート破棄だけを行う。
   */
  const clearGeneratedExportForContinuousEdit = useCallback((reason: string) => {
    clearGeneratedExport(`edit:${reason}`);
  }, [clearGeneratedExport]);

  const handleEndrollImageSelect = useCallback(async (file: File) => {
    if (!isSupportedLogoImageFile(file)) {
      setError('エンドロールには PNG・JPEG・WebP 画像を選択してください');
      return;
    }
    pausePreviewBeforeEdit('set-endroll-image');
    try {
      const snapshot = await snapshotLogoImageFile(file);
      setEndrollImage(snapshot.file, snapshot.fileData);
      showToast('エンドロール画像を設定しました');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'エンドロール画像の読み込みに失敗しました';
      setError(message);
    }
  }, [pausePreviewBeforeEdit, setEndrollImage, setError, showToast]);

  const handleWatermarkImageSelect = useCallback(async (file: File) => {
    if (!isSupportedLogoImageFile(file)) {
      setError('ウォーターマークには PNG・JPEG・WebP 画像を選択してください');
      return;
    }
    pausePreviewBeforeEdit('set-watermark-image');
    try {
      const snapshot = await snapshotLogoImageFile(file);
      setWatermarkImage(snapshot.file, clipsDuration, snapshot.fileData);
      showToast('ウォーターマーク画像を設定しました');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'ウォーターマーク画像の読み込みに失敗しました';
      setError(message);
    }
  }, [clipsDuration, pausePreviewBeforeEdit, setError, setWatermarkImage, showToast]);

  // 描画が遅延実行されても最新状態を参照できるようにする
  captionsRef.current = captions;
  captionSettingsRef.current = captionSettings;
  videoTitleRef.current = videoTitle;
  watermarkOverlayRef.current = watermarkOverlay;
  // レンダー中に同期する（再描画 effect より先に確実へ反映させるため。
  // useEffect で代入すると effect の実行順に依存し、1 フレーム古い値で描くことがある）
  endrollOverlayRef.current = endrollOverlay;

  const platformCapabilities = useMemo(() => previewRuntime.getPlatformCapabilities(), [previewRuntime]);
  const previewPlatformPolicy = useMemo(
    () => previewRuntime.getPreviewPlatformPolicy(platformCapabilities),
    [platformCapabilities, previewRuntime]
  );

  // BGM クリップ（複数BGM・standard 限定）はナレーションと同形のクリップとして
  // 同じ再生・書き出しパイプライン（loader / engine / export音声ソース）へマージして流す。
  // iOS Safari（apple-safari）ではマージしない（BGM クリップは無視される）。
  const pipelineNarrations = useMemo(() => {
    if (platformCapabilities.isIosSafari || bgmClips.length === 0) return narrations;
    return [...narrations, ...bgmClips];
  }, [bgmClips, narrations, platformCapabilities.isIosSafari]);

  // レガシー単一 BGM を standard フレーバーではクリップ形式へ自動移行する。
  // bgmClips が既にある場合も呼ぶ（保存/復元で併存する iOS 互換ミラー bgm を
  // ストア側で破棄し、1 曲目の二重再生を防ぐ）。
  useEffect(() => {
    if (platformCapabilities.isIosSafari) return;
    if (bgm) {
      migrateLegacyBgmToClips(totalDuration);
    }
  }, [bgm, migrateLegacyBgmToClips, platformCapabilities.isIosSafari, totalDuration]);
  const useAndroidPreviewCacheForPlayback = useMemo(
    // キャッシュ動画には全キャプションが焼き込まれているため、このモードでは使わない。
    () => previewCaptionIds === null && previewRuntime.shouldUsePreviewCache({
      isAndroid: platformCapabilities.isAndroid,
      isIosSafari: platformCapabilities.isIosSafari,
      isExportMode: false,
      mediaItems,
    }),
    [mediaItems, platformCapabilities.isAndroid, platformCapabilities.isIosSafari, previewRuntime, previewCaptionIds],
  );
  const previewCacheKey = useMemo(
    () => previewRuntime.createPreviewCacheKey({
      mediaItems,
      bgm,
      narrations: pipelineNarrations,
      captions,
      captionSettings,
      // タイトル（Issue #211）もキャッシュ動画へ焼き込まれるためキーに含める
      videoTitle,
      watermarkOverlay,
      canvasWidth,
      canvasHeight,
      fps: 30,
    }),
    [bgm, captionSettings, captions, videoTitle, watermarkOverlay, mediaItems, pipelineNarrations, canvasWidth, canvasHeight, previewRuntime],
  );
  const supportsShowSaveFilePicker = platformCapabilities.supportsShowSaveFilePicker;
  const supportsShowOpenFilePicker = platformCapabilities.supportsShowOpenFilePicker;
  const shouldUseMediaPicker = shouldUseMediaOpenFilePicker(platformCapabilities);
  const refreshSaveHealth = useProjectStore((s) => s.refreshSaveHealth);

  const mediaTimelineRanges = useMemo(() => {
    // ディゾルブ（重ねる）トランジションのオーバーラップを考慮（store の totalDuration と同一規約）
    const ranges: Record<string, { start: number; end: number }> = {};
    for (const range of computeTransitionTimelineRanges(mediaItems)) {
      ranges[range.id] = { start: range.start, end: range.end };
    }
    return ranges;
  }, [mediaItems]);

  // Hooks
  const {
    recorderRef,
    startExport: startWebCodecsExport,
    stopExport: stopWebCodecsExport,
    completeExport: completeWebCodecsExport,
  } = exportRuntime.useExport();
  const {
    startExport: startPreviewCacheExport,
    stopExport: stopPreviewCacheExport,
    completeExport: completePreviewCacheExport,
  } = exportRuntime.useExport();

  useEffect(() => {
    saveRuntime.configureProjectStore();
    void refreshSaveHealth(saveRuntime.getPersistenceHealth);
    const exportLaunchDiagnostics = exportRuntime.getLaunchDiagnostics?.();
    if (exportLaunchDiagnostics) {
      useLogStore.getState().info('SYSTEM', 'エクスポートランタイム診断を記録', exportLaunchDiagnostics);
    }
  }, [exportRuntime, refreshSaveHealth, saveRuntime]);

  const discardAiNarrationTakes = useCallback((keepTakeId?: string) => {
    const current = aiNarrationTakesRef.current;
    for (const take of current) {
      if (keepTakeId && take.id === keepTakeId) continue;
      if (take.blobUrl) {
        URL.revokeObjectURL(take.blobUrl);
      }
    }
    aiNarrationTakesRef.current = [];
    setAiNarrationTakes([]);
  }, []);

  useEffect(() => {
    return () => {
      aiSpeechSessionIdRef.current += 1;
      for (const take of aiNarrationTakesRef.current) {
        if (take.blobUrl) {
          URL.revokeObjectURL(take.blobUrl);
        }
      }
      aiNarrationTakesRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (!offlineMode) return;
    if (pendingAiStudioLaunch !== null) {
      setPendingAiStudioLaunch(null);
    }
    if (!showAiModal) return;
    aiSpeechSessionIdRef.current += 1;
    discardAiNarrationTakes();
    setAiTakeGenerationProgress(null);
    setAiTakePartialFailureNotice('');
    setEditingNarrationId(null);
    closeAiModal();
  }, [offlineMode, pendingAiStudioLaunch, showAiModal, closeAiModal, discardAiNarrationTakes]);

  // --- 動的キャンバスサイズ: 出力モード（横 / 縦 / 素材に合わせる）と素材寸法に応じて
  // プレビュー・エクスポート用キャンバスサイズを更新する。
  useEffect(() => {
    const reference = resolveCanvasReferenceDimensions(mediaItems, aspectRatio);
    if (!reference) {
      resetCanvasSize();
      return;
    }
    applyCanvasFromSource(reference.width, reference.height);
  }, [mediaItems, aspectRatio, resetCanvasSize, applyCanvasFromSource]);

  // --- メモリ監視（10秒ごと） ---
  useEffect(() => {
    // 初回実行
    updateMemoryStats();

    const intervalId = setInterval(() => {
      updateMemoryStats();
    }, 10000); // 10秒ごと

    return () => clearInterval(intervalId);
  }, [updateMemoryStats]);

  const cancelPendingPausedSeekWait = useCallback(() => {
    const pendingWait = pendingPausedSeekWaitRef.current;
    if (pendingWait) {
      pendingWait.cleanup();
      pendingPausedSeekWaitRef.current = null;
    }
    if (playbackTimeoutRef.current) {
      clearTimeout(playbackTimeoutRef.current);
      playbackTimeoutRef.current = null;
    }
  }, []);

  const cancelPendingSeekPlaybackPrepare = useCallback(() => {
    if (cancelSeekPlaybackPrepareRef.current) {
      cancelSeekPlaybackPrepareRef.current();
      cancelSeekPlaybackPrepareRef.current = null;
    }
    isSeekPlaybackPreparingRef.current = false;
  }, []);

  const detachGlobalSeekEndListeners = useCallback(() => {
    if (detachGlobalSeekEndListenersRef.current) {
      detachGlobalSeekEndListenersRef.current();
      detachGlobalSeekEndListenersRef.current = null;
    }
  }, []);

  const attachGlobalSeekEndListeners = useCallback(() => {
    if (detachGlobalSeekEndListenersRef.current || typeof window === 'undefined') {
      return;
    }

    const onSeekInteractionEnd = () => {
      if (!isSeekingRef.current) return;
      handleSeekEndCallbackRef.current?.();
    };

    window.addEventListener('pointerup', onSeekInteractionEnd);
    window.addEventListener('pointercancel', onSeekInteractionEnd);
    window.addEventListener('mouseup', onSeekInteractionEnd);
    window.addEventListener('touchend', onSeekInteractionEnd);
    window.addEventListener('touchcancel', onSeekInteractionEnd);
    window.addEventListener('blur', onSeekInteractionEnd);

    detachGlobalSeekEndListenersRef.current = () => {
      window.removeEventListener('pointerup', onSeekInteractionEnd);
      window.removeEventListener('pointercancel', onSeekInteractionEnd);
      window.removeEventListener('mouseup', onSeekInteractionEnd);
      window.removeEventListener('touchend', onSeekInteractionEnd);
      window.removeEventListener('touchcancel', onSeekInteractionEnd);
      window.removeEventListener('blur', onSeekInteractionEnd);
    };
  }, []);

  useEffect(() => {
    return () => {
      detachGlobalSeekEndListeners();
    };
  }, [detachGlobalSeekEndListeners]);

  useEffect(() => {
    return () => {
      cancelPendingSeekPlaybackPrepare();
    };
  }, [cancelPendingSeekPlaybackPrepare]);

  const clearExportUiState = useCallback(() => {
    setProcessing(false);
    setLoading(false);
    setExportPreparationStep(null);
  }, [setExportPreparationStep, setLoading, setProcessing]);

  const clearPreviewCacheEntry = useCallback((options?: { revokeUrl?: boolean }) => {
    const previousUrl = previewCacheEntryRef.current?.url ?? null;
    previewCacheEntryRef.current = null;
    previewCachePlaybackActiveRef.current = false;

    if (previewCacheVideoRef.current) {
      try {
        previewCacheVideoRef.current.pause();
        previewCacheVideoRef.current.removeAttribute('src');
        previewCacheVideoRef.current.load();
      } catch {
        /* ignore */
      }
    }

    if (!options?.revokeUrl || !previousUrl) {
      return;
    }

    try {
      URL.revokeObjectURL(previousUrl);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    previewCacheStatusRef.current = previewCacheStatus;
  }, [previewCacheStatus]);

  useEffect(() => {
    previewCacheKeyRef.current = previewCacheKey;
  }, [previewCacheKey]);

  useEffect(() => {
    const shouldKeepCache = useAndroidPreviewCacheForPlayback;
    const currentEntry = previewCacheEntryRef.current;
    const shouldInvalidate =
      !shouldKeepCache
      || (currentEntry !== null && currentEntry.cacheKey !== previewCacheKey);

    if (!shouldInvalidate) {
      return;
    }

    const wasPreparing = previewCacheStatusRef.current === 'preparing';
    const hadReadyCache = previewCacheStatusRef.current === 'ready' && currentEntry !== null;

    previewCacheGenerationRef.current += 1;
    previewCacheStatusRef.current = 'idle';
    setPreviewCacheStatus('idle');
    setPreviewLoadingLabel(undefined);
    clearPreviewCacheEntry({ revokeUrl: true });

    if (wasPreparing) {
      stopPreviewCacheExport({ silent: true, reason: 'superseded' });
    }

    if (hadReadyCache || wasPreparing) {
      logInfo('RENDER', 'preview.cache.invalidated', {
        reason: shouldKeepCache ? 'timeline-updated' : 'android-preview-cache-disabled',
        fallback: 'live-element-preview',
      });
    }
  }, [clearPreviewCacheEntry, logInfo, previewCacheKey, stopPreviewCacheExport, useAndroidPreviewCacheForPlayback]);

  useEffect(() => {
    return () => {
      clearPreviewCacheEntry({ revokeUrl: true });
    };
  }, [clearPreviewCacheEntry]);

  const handleExportCompleteUi = useCallback(() => {
    logInfo('RENDER', '[DIAG-UI] export complete callback received', {
      urlPresent: true,
      ext: exportExt,
    });
    exportCompletedRef.current = true;
    exportFinalizingUiRef.current = false;
    exportFinalizeWarningShownRef.current = false;
    logInfo('RENDER', '[DIAG-UI] export url committed to UI', {
      urlPresent: true,
      ext: exportExt,
    });
    clearExportUiState();
  }, [clearExportUiState, exportExt, logInfo]);

  useEffect(() => {
    const wasProcessing = wasExportProcessingRef.current;
    wasExportProcessingRef.current = isProcessing;

    if (exportUrl) {
      if (!exportCompletedRef.current) {
        handleExportCompleteUi();
      } else {
        exportFinalizingUiRef.current = false;
        exportFinalizeWarningShownRef.current = false;
        clearExportUiState();
      }
      return;
    }

    if (wasProcessing && !isProcessing) {
      exportFinalizingUiRef.current = false;
      exportFinalizeWarningShownRef.current = false;
      clearExportUiState();
    }
  }, [clearExportUiState, exportUrl, handleExportCompleteUi, isProcessing]);

  useEffect(() => {
    const isFinalizing =
      isProcessing
      && totalDuration > 0
      && currentTime >= totalDuration - EXPORT_FINALIZING_EPSILON_SEC
      && !exportUrl;
    exportFinalizingUiRef.current = isFinalizing;
    if (!isFinalizing) {
      exportFinalizeWarningShownRef.current = false;
    }
  }, [currentTime, exportUrl, isProcessing, totalDuration]);

  // --- Audio Context ---
  const getAudioContext = useCallback(() => {
    if (!audioCtxRef.current) {
      const AC = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      const ctx = new AC();
      audioCtxRef.current = ctx;
      masterDestRef.current = ctx.createMediaStreamDestination();
    }
    return audioCtxRef.current;
  }, []);

  const { resetInactiveVideos } = previewRuntime.useInactiveVideoManager({
    mediaItemsRef,
    mediaElementsRef,
    sourceNodesRef,
    activeVideoIdRef,
    previewPlatformPolicy,
  });

  const {
    detachAudioNode,
    ensureAudioNodeForElement,
    preparePreviewAudioNodesForTime,
    preparePreviewAudioNodesForUpcomingVideos,
    primePreviewAudioOnlyTracksAtTime,
    handleMediaRefAssign,
  } = previewRuntime.usePreviewAudioSession({
    mediaItemsRef,
    bgmRef,
    narrationsRef,
    totalDurationRef,
    currentTimeRef,
    mediaElementsRef,
    audioCtxRef,
    sourceNodesRef,
    gainNodesRef,
    sourceElementsRef,
    pendingAudioDetachTimersRef,
    masterDestRef,
    audioRoutingModeRef,
    previewAudioRouteRefreshInFlightRef,
    lastIosSafariAudioLogRef,
    requestPreviewAudioRouteRefreshRef,
    primePreviewAudioOnlyTracksAtTimeRef,
    previewPlaybackAttemptRef,
    isPlayingRef,
    isSeekingRef,
    previewPlatformPolicy,
    isIosSafari: platformCapabilities.isIosSafari,
    bgm,
    narrations: pipelineNarrations,
    isProcessing,
    getAudioContext,
    logInfo,
    logWarn,
  });

  // Issue #209: export 後は共有 <video> を DOM remount して decoder を作り直す。
  // 同一要素の hard src 再設定は previewlog2 で ready 直後に readyState1+seeking 再 wedge した。
  // flavors への import は ESLint 境界違反のため待ちロジックはここに閉じる（pure helper は engine 側テスト用）。
  const mediaRemountGenerationRef = useRef(0);
  const remountSharedPreviewMedia = useCallback(async (): Promise<'ready' | 'timeout' | 'cancelled'> => {
    const generation = ++mediaRemountGenerationRef.current;
    const timeoutMs = 5000;
    const pollMs = 40;
    const remountStartedAt = performance.now();
    const releasedMedia = releaseSharedMediaElementsForRemount(mediaElementsRef.current);

    // 待機処理から古い DOM 要素を不可視にしてから reloadKey を更新する。
    // これがないと React の commit 前に旧要素の readyState を見て ready を返してしまう。
    mediaElementsRef.current = releasedMedia.nextElements;

    // MediaElementSource は要素に 1 回だけ。古い要素のノードを破棄してから DOM を作り直す。
    Object.keys(sourceNodesRef.current).forEach((id) => {
      try {
        detachAudioNode(id);
      } catch {
        /* ignore */
      }
    });
    Object.keys(pendingAudioDetachTimersRef.current).forEach((id) => {
      clearTimeout(pendingAudioDetachTimersRef.current[id]);
      delete pendingAudioDetachTimersRef.current[id];
    });
    sourceElementsRef.current = {};

    setReloadKey((k) => k + 1);

    const waitUntil = Date.now() + timeoutMs;
    let result: 'ready' | 'timeout' | 'cancelled' = 'timeout';
    while (Date.now() < waitUntil) {
      if (mediaRemountGenerationRef.current !== generation) {
        result = 'cancelled';
        break;
      }
      const videos = mediaItemsRef.current.filter((item) => item.type === 'video');
      if (videos.length === 0) {
        result = 'ready';
        break;
      }
      let allReady = true;
      for (const item of videos) {
        const el = mediaElementsRef.current[item.id] as HTMLVideoElement | undefined;
        if (!el || el.readyState < 1 || el.error) {
          allReady = false;
          break;
        }
      }
      if (allReady) {
        for (const item of videos) {
          const el = mediaElementsRef.current[item.id] as HTMLVideoElement | undefined;
          if (!el) continue;
          const target = Number.isFinite(item.trimStart) ? Math.max(0, item.trimStart) : 0;
          try {
            if (Math.abs(el.currentTime - target) > 0.05) {
              el.currentTime = target;
            }
          } catch {
            /* ignore */
          }
        }
        result = 'ready';
        break;
      }
      await new Promise<void>((r) => setTimeout(r, pollMs));
    }

    logInfo('RENDER', 'preview.postExport.mediaRemount.wait', {
      result,
      generation,
      videoCount: mediaItemsRef.current.filter((item) => item.type === 'video').length,
      previousElementCount: releasedMedia.previousElementCount,
      pausedMediaCount: releasedMedia.pausedMediaCount,
      durationMs: Math.round(performance.now() - remountStartedAt),
    });
    return result;
  }, [detachAudioNode, logInfo]);

  const {
    handleMediaElementLoaded,
    handleSeeked,
    handleVideoLoadedData,
    renderFrame,
    stopAll,
    loop,
    startEngine,
  } = previewRuntime.usePreviewEngine({
    captions,
    captionSettings,
    videoTitle,
    watermarkOverlay,
    mediaItemsRef,
    bgmRef,
    narrationsRef,
    captionsRef,
    previewCaptionIdsRef,
    stampHoldOpenCaptionIdRef,
    zoomEndpointPreviewRef,
    captionSettingsRef,
    videoTitleRef,
    watermarkOverlayRef,
    watermarkImageRef,
    endrollOverlayRef,
    endrollImageRef,
    clipsDurationRef,
    captionFreeSnapshotRef,
    totalDurationRef,
    currentTimeRef,
    canvasRef,
    mediaElementsRef,
    audioCtxRef,
    sourceNodesRef,
    gainNodesRef,
    masterDestRef,
    audioRoutingModeRef,
    reqIdRef,
    startTimeRef,
    audioResumeWaitFramesRef,
    recorderRef,
    loopIdRef,
    isPlayingRef,
    isSeekingRef,
    isSeekPlaybackPreparingRef,
    activeVideoIdRef,
    videoRecoveryAttemptsRef,
    exportPlayFailedRef,
    exportFallbackSeekAtRef,
    seekingVideosRef,
    pendingSeekRef,
    wasPlayingBeforeSeekRef,
    pendingSeekTimeoutRef,
    previewPlaybackAttemptRef,
    requestPreviewAudioRouteRefreshRef,
    primePreviewAudioOnlyTracksAtTimeRef,
    endFinalizedRef,
    previewCacheEnabled: useAndroidPreviewCacheForPlayback,
    previewCacheKeyRef,
    previewCacheStatusRef,
    previewCacheEntryRef,
    previewCacheVideoRef,
    previewCacheGenerationRef,
    previewCachePlaybackActiveRef,
    previewCacheHasBuiltOnceRef,
    setPreviewCacheStatus,
    setPreviewLoadingLabel,
    previewPlatformPolicy,
    platformCapabilities,
    setVideoDuration,
    setCurrentTime,
    setProcessing,
    setPreviewPlaying,
    setLoading,
    setExportPreparationStep,
    setExportUrl,
    setExportExt,
    clearExport,
    setError,
    play,
    pause,
    getAudioContext,
    cancelPendingPausedSeekWait,
    cancelPendingSeekPlaybackPrepare,
    detachGlobalSeekEndListeners,
    ensureAudioNodeForElement,
    detachAudioNode,
    preparePreviewAudioNodesForTime,
    preparePreviewAudioNodesForUpcomingVideos,
    primePreviewAudioOnlyTracksAtTime,
    resetInactiveVideos,
    startWebCodecsExport,
    stopWebCodecsExport,
    completeWebCodecsExport,
    startPreviewCacheExport,
    stopPreviewCacheExport,
    completePreviewCacheExport,
    logInfo,
    logWarn,
    logDebug,
    remountSharedPreviewMedia,
  });

  const handleStampPreviewChange = useCallback((ids: ReadonlySet<string> | null) => {
    // 焼き込み済みキャッシュを無効化する前に、内部の再生モードも終了する。
    // 現在キャッシュは無効だが、再有効化時にも live preview で再開できるようにする。
    if (ids !== null && previewCachePlaybackActiveRef.current) {
      stopAll();
      pause();
    }
    previewCaptionIdsRef.current = ids;
    setPreviewCaptionIds(ids);
  }, [stopAll, pause]);

  const handleStampHoldOpenChange = useCallback((captionId: string | null) => {
    stampHoldOpenCaptionIdRef.current = captionId;
    setStampHoldOpenCaptionId(captionId);
  }, []);

  // --- 状態同期: Zustandの状態をRefに同期 ---
  // 目的: renderFrame等の非同期処理で最新の状態を参照できるようにする
  useEffect(() => {
    mediaItemsRef.current = mediaItems;
    totalDurationRef.current = totalDuration;
    // クリップ配置用（エンドロールを含まない）。エンドロール無効時は totalDuration と同値
    clipsDurationRef.current = clipsDuration;
  }, [mediaItems, totalDuration, clipsDuration]);

  // --- 再描画トリガー: メディア構成変更時のキャンバス更新 ---
  // 目的: メディアの追加・削除・リロード時にプレビューを更新
  // 補足: 削除で空になった場合も最後のフレームを残さないよう必ず再描画する
  useEffect(() => {
    if (isPlaying || isProcessing) return;

    const hasMedia = mediaItems.length > 0;
    const targetTime = hasMedia
      ? Math.max(0, Math.min(currentTimeRef.current, totalDuration))
      : 0;

    if (Math.abs(currentTimeRef.current - targetTime) > 0.001) {
      currentTimeRef.current = targetTime;
      setCurrentTime(targetTime);
    }

    // メディアがある場合のみ少し待って描画（要素準備待ち）
    const timeoutId = setTimeout(() => {
      renderFrame(targetTime, false);
    }, hasMedia ? 100 : 0);

    return () => clearTimeout(timeoutId);
  }, [mediaItems.length, totalDuration, reloadKey, isPlaying, isProcessing, renderFrame, setCurrentTime]);

  // --- 自動ポスター: 指定タイムライン時刻のアクティブメディア要素を引く ---
  // 並び替え直後は mediaItems の順序が変わるため、id ではなく時刻から解決する。
  const resolveActivePosterMediaElement = useCallback(
    (timelineTime: number): HTMLVideoElement | HTMLImageElement | null => {
      const items = mediaItemsRef.current;
      if (items.length === 0) return null;
      const activeItem =
        items.find((item) => {
          const range = mediaTimelineRanges[item.id];
          if (!range) return false;
          return timelineTime >= range.start && timelineTime < range.end;
        })
        // 範囲から外れた場合（総尺境界など）は先頭クリップを対象にする
        ?? items[0];
      const element = mediaElementsRef.current[activeItem.id];
      if (!element || element instanceof HTMLAudioElement) return null;
      return element;
    },
    [mediaTimelineRanges],
  );

  // --- 自動ポスター: 要素が canvas へ描画可能かを判定する ---
  // preview engine の描画条件（readyState >= 2 && !seeking）と揃える。
  const isPosterMediaElementDrawable = useCallback(
    (element: HTMLVideoElement | HTMLImageElement): boolean => {
      if (element instanceof HTMLImageElement) {
        return element.complete && element.naturalWidth > 0;
      }
      return (
        element.readyState >= 2
        && !element.seeking
        && element.videoWidth > 0
        && element.videoHeight > 0
      );
    },
    [],
  );

  // キャプチャ用に video だけ先にシークする。canvas はまだ描かない。
  // renderFrame(autoTime) の直後に表示位置へ戻すと、待ちの間にシークが打ち消される。
  const primePosterCaptureSeek = useCallback(
    (timelineTime: number, sourceTime: number | null) => {
      const element = resolveActivePosterMediaElement(timelineTime);
      if (!(element instanceof HTMLVideoElement) || sourceTime == null || !Number.isFinite(sourceTime)) {
        return;
      }
      if (Math.abs(element.currentTime - sourceTime) <= 0.04) return;
      try {
        element.currentTime = Math.max(0, sourceTime);
      } catch {
        // シーク失敗は待ち／再試行側で失敗クローズする
      }
    },
    [resolveActivePosterMediaElement],
  );

  // 背景撮影1回分の video 予約。撮影時刻へ動かす video に印を付け、戻すときに外す。
  // 印がある間は seeked やミニビューの描き直しで、表示位置に撮影時刻の絵を出さない。
  const beginBackgroundCaptureHold = useCallback(() => {
    const held = new Set<HTMLVideoElement>();
    return {
      prime: (timelineTime: number, sourceTime: number | null) => {
        const element = resolveActivePosterMediaElement(timelineTime);
        if (element instanceof HTMLVideoElement && sourceTime != null && !held.has(element)) {
          held.add(element);
          holdVideoForBackgroundCapture(element);
        }
        primePosterCaptureSeek(timelineTime, sourceTime);
      },
      release: () => {
        held.forEach(releaseVideoFromBackgroundCapture);
        held.clear();
      },
    };
  }, [primePosterCaptureSeek, resolveActivePosterMediaElement]);

  // 撮影用フレームを描く直前に呼び、読み取り後に返り値で表示中の絵へ戻す。
  // 表示位置の video を撮影が動かしているときは、描き直すと撮影時刻の絵になるため
  // 退避した画素をそのまま戻す。それ以外は従来どおり表示位置を描き直す。
  const preserveDisplayForCaptureFrame = useCallback(() => {
    const canvas = canvasRef.current;
    const displayTime = currentTimeRef.current;
    const redraw = () => { renderFrame(displayTime, false); };
    if (!canvas || !isVideoHeldByBackgroundCapture(resolveActivePosterMediaElement(displayTime))) return redraw;
    const backup = displayCanvasBackupRef.current ?? document.createElement('canvas');
    displayCanvasBackupRef.current = backup;
    backup.width = canvas.width;
    backup.height = canvas.height;
    const backupContext = backup.getContext('2d');
    if (!backupContext) return redraw;
    backupContext.drawImage(canvas, 0, 0);
    return () => {
      const context = canvas.getContext('2d');
      if (!context) {
        redraw();
        return;
      }
      context.save();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalAlpha = 1;
      context.globalCompositeOperation = 'copy';
      context.filter = 'none';
      context.drawImage(backup, 0, 0);
      context.restore();
    };
  }, [renderFrame, resolveActivePosterMediaElement]);

  // 表示位置の video を背景撮影が動かしている間の seeked / loadeddata では描き直さない。
  // 撮影が video を表示位置へ戻した後の seeked で、engine が最新の表示位置を描く。
  const isDisplayVideoHeldByCapture = useCallback(() => (
    !isPlayingRef.current
    && isVideoHeldByBackgroundCapture(resolveActivePosterMediaElement(currentTimeRef.current))
  ), [isPlayingRef, resolveActivePosterMediaElement]);
  const handlePreviewMediaSeeked = useCallback(() => {
    if (isDisplayVideoHeldByCapture()) return;
    handleSeeked();
  }, [handleSeeked, isDisplayVideoHeldByCapture]);
  const handlePreviewVideoLoadedData = useCallback(() => {
    if (isDisplayVideoHeldByCapture()) return;
    handleVideoLoadedData();
  }, [handleVideoLoadedData, isDisplayVideoHeldByCapture]);

  // 停止中に、表示位置の video が（背景撮影からの戻りなどで）まだシーク中か。
  // シーク中の video は描けないうえ、先頭 0.05 秒以内の停止中は engine が黒クリアするため、
  // この間に描き直すと一瞬黒い画面が挟まる。シーク完了の seeked で engine が描き直すので待てばよい。
  const isDisplayVideoSeekingWhileStopped = useCallback(() => {
    if (isPlayingRef.current) return false;
    const element = resolveActivePosterMediaElement(currentTimeRef.current);
    return element instanceof HTMLVideoElement && element.seeking;
  }, [isPlayingRef, resolveActivePosterMediaElement]);

  // 背景撮影の後片付け: 撮影で動かした共有 video を最新の表示位置の素材時刻へ戻して描く。
  // 停止中の renderFrame は video をシークしないため、戻さないと撮影時刻の絵が残る。
  // 撮影中にシークされていればその位置を使い、撮影開始時の時刻へは戻さない。
  // 再生中・ユーザーのシーク中は engine / seek controller に任せて video を触らない。
  const restorePreviewAfterCapture = useCallback(() => {
    const time = currentTimeRef.current;
    if (!isPlayingRef.current && !isSeekingRef.current) {
      const latest = useMediaStore.getState();
      const target = resolveTitleMiniPreviewCaptureTarget(latest.mediaItems, latest.totalDuration, time);
      primePosterCaptureSeek(time, target?.type === 'video' ? target.sourceTime : null);
    }
    // 戻しのシーク中は描かない（描けない video ＋先頭の黒クリアで黒が一瞬出る）。
    // 画面には撮影前の絵が残っており、シーク完了時に handleSeeked が最新の表示位置で描き直す。
    if (isDisplayVideoSeekingWhileStopped()) return;
    renderFrame(time, false);
  }, [isDisplayVideoSeekingWhileStopped, isPlayingRef, isSeekingRef, primePosterCaptureSeek, renderFrame]);

  // 対象クリップが描画可能で、かつキャプチャしたい元動画時刻に着いているか。
  // 未着のまま canvas を読むと、直前プレビューの holdFrame（古い動画）をサムネにしてしまう。
  const isPosterCaptureFrameReady = useCallback(
    (timelineTime: number, sourceTime: number | null) => {
      const element = resolveActivePosterMediaElement(timelineTime);
      if (!element || !isPosterMediaElementDrawable(element)) return false;
      if (!(element instanceof HTMLVideoElement) || sourceTime == null || !Number.isFinite(sourceTime)) {
        return true;
      }
      return Math.abs(element.currentTime - sourceTime) <= AUTO_POSTER_CAPTURE_SOURCE_TIME_TOLERANCE_SEC;
    },
    [isPosterMediaElementDrawable, resolveActivePosterMediaElement],
  );

  // --- 自動プロジェクトポスター: 先頭付近の内容が変わったら再キャプチャ ---
  // 目的: 並び替え・追加・削除・尺/トリム変更で先頭付近の映像が変わっても、
  //       自動モードなら書き出し用 dataUrl と UI を新しい先頭付近へ追従させる。
  // 注意: 手動モードは触らない。再生/書き出し中はキーを進めず、停止後に再試行する。
  //       キャプチャはシーク完了を待ち、黒を掴んだら撮り直す（黒サムネ対策）。
  //       対象フレームの指紋が変わった自動モードでは、失敗しても古い画像は残さない。
  useEffect(() => {
    if (!uiCapabilities.supportsProjectPoster) {
      autoProjectPosterContentKeyRef.current = null;
      autoProjectPosterCaptureIdentityRef.current = null;
      return;
    }
    if (projectPosterMode !== 'auto') {
      autoProjectPosterContentKeyRef.current = null;
      autoProjectPosterCaptureIdentityRef.current = null;
      return;
    }

    const contentKey = buildAutoProjectPosterContentKey(
      mediaItems,
      totalDuration,
      posterAspectKey,
      globalColorPreviewKey,
    );
    const captureIdentity = resolveAutoProjectPosterCaptureIdentity(mediaItems, totalDuration);
    const captureTarget = resolveAutoProjectPosterCaptureTarget(mediaItems, totalDuration);
    const identityChanged =
      autoProjectPosterCaptureIdentityRef.current != null
      && captureIdentity != null
      && autoProjectPosterCaptureIdentityRef.current !== captureIdentity;
    const posterImageMissing =
      mediaItems.length > 0
      && totalDuration > 0
      && !useMediaStore.getState().projectPosterDataUrl;
    const keyChanged = contentKey !== autoProjectPosterContentKeyRef.current;
    // 書き出し後の remount などで一度失敗しても、画像が空なら同じキーでも撮り直す
    if (!keyChanged && !posterImageMissing) return;
    // 端点確認中は共有 video をサムネイル撮影位置へ動かさない。
    if (isPlaying || isProcessing || zoomEndpointPreview) return;
    // プレビューがエンドロール区間にあるときは撮らない。
    // キャプチャは「先頭付近を本物の canvas へ描いて撮り、元の位置へ戻す」方式のため、
    // エンドロール表示中にサイズ等を変えると、その一瞬だけクリップの映像が見えてしまう。
    // ここで見送っても contentKey を進めないので、本編へ戻った時点で撮り直される。
    if (isPreviewInEndroll) return;

    if (keyChanged) {
      autoProjectPosterContentKeyRef.current = contentKey;
    }
    autoProjectPosterCaptureIdentityRef.current = captureIdentity;
    const captureGeneration = ++projectPosterCaptureGenerationRef.current;

    if (mediaItems.length === 0 || totalDuration <= 0) {
      resetProjectPosterToAuto(0, null, aspectRatio);
      return;
    }

    // 表示上の自動時刻は先頭付近だが、キャプチャは preview engine の
    // 先頭強制黒クリア帯（time <= 0.05）の外で撮る（黒画像対策）。
    const autoTime = resolveAutoProjectPosterCaptureTime(totalDuration);
    const captureSourceTime = captureTarget?.sourceTime ?? null;
    const existingDataUrl = useMediaStore.getState().projectPosterDataUrl;
    // 対象フレームが変わった自動設定は、キャプチャ完了まで旧画像を残さない。
    // 同じ先頭の拡大・位置などは、撮り直し中のチラつきを抑えるため既存画像を維持する。
    resetProjectPosterToAuto(
      totalDuration,
      identityChanged ? null : existingDataUrl,
      aspectRatio,
    );

    let disposed = false;
    const timeoutIds: number[] = [];
    const rafIds: number[] = [];

    const isStale = () =>
      disposed
      || projectPosterCaptureGenerationRef.current !== captureGeneration
      || zoomEndpointPreviewRef.current !== null
      || useMediaStore.getState().projectPosterMode !== 'auto';

    const delay = (ms: number) =>
      new Promise<void>((resolve) => {
        timeoutIds.push(window.setTimeout(resolve, ms));
      });

    const captureHold = beginBackgroundCaptureHold();
    const restorePreviewFrame = () => {
      captureHold.release();
      // 端点確認が始まった後に、撮影開始時の古い再生位置へ戻さない。
      if (zoomEndpointPreviewRef.current) return;
      if (Math.abs(currentTimeRef.current - autoTime) <= 0.001) return;
      restorePreviewAfterCapture();
    };

    /**
     * 対象クリップをキャプチャ時刻へシークし、描画可能になるまで待つ。
     * canvas は触らず video だけ進める。途中で表示位置へ戻すとシークが打ち消される。
     * export 直後の remount 中は要素が一時的に消えるので、出現まで待つ。
     */
    const waitForPosterCaptureReady = async (): Promise<void> => {
      captureHold.prime(autoTime, captureSourceTime);
      const deadline = Date.now() + AUTO_POSTER_MEDIA_SETTLE_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (isStale()) return;
        if (isPosterCaptureFrameReady(autoTime, captureSourceTime)) return;
        captureHold.prime(autoTime, captureSourceTime);
        await delay(AUTO_POSTER_MEDIA_SETTLE_POLL_MS);
      }
    };

    /**
     * サムネ用フレームを撮る。
     *
     * **同期ブロック内で「撮影用フレームを描く → 読み取る → 表示中フレームへ描き戻す」
     * まで完了させる**のが要点。間に await を挟むとブラウザがそこで描画してしまい、
     * 拡大・縮小などの調整中に「別の時刻のフレーム」が一瞬見えてチラつく。
     * rAF コールバック内で完結させれば、ユーザーには一度も表示されない。
     */
    const captureOnce = async (): Promise<string | null> => {
      if (isStale()) return null;
      // 描画・読み取り・復帰を 1 つの rAF 内で行い、途中経過を絶対に見せない
      const dataUrl = await new Promise<string | null>((resolve) => {
        rafIds.push(requestAnimationFrame(() => {
          if (isStale()) {
            resolve(null);
            return;
          }
          const canvas = canvasRef.current;
          if (!canvas) {
            resolve(null);
            return;
          }
          // 対象が未着なら holdFrame（直前のプレビュー）を新サムネにしない
          if (!isPosterCaptureFrameReady(autoTime, captureSourceTime)) {
            resolve(null);
            return;
          }
          const restoreDisplay = preserveDisplayForCaptureFrame();
          renderFrame(autoTime, false);
          // 黒（＝シーク未完了・描画スキップ）を掴んだら呼び出し元で撮り直す
          const captured = isCanvasEffectivelyBlank(canvas)
            ? null
            : createPosterDataUrlFromCanvas(canvas);
          // タイトルミニビュー用に、キャプションを描く前の先頭付近フレームを控える。
          // 表示位置の再描画（または seek 完了後の描き直し）でライブ用スナップショットは再生位置へ戻る。
          const openingSource = captionFreeSnapshotRef.current.canvas;
          if (
            openingSource
            && captionFreeSnapshotRef.current.hasFrame
            && !isCanvasEffectivelyBlank(openingSource)
            && copyCanvasIntoSnapshot(openingSource, titleOpeningSnapshotRef.current)
          ) {
            titleOpeningCanvasRef.current = titleOpeningSnapshotRef.current.canvas;
            titleOpeningContentKeyRef.current = contentKey;
            setTitleOpeningFrameKey((key) => key + 1);
          }
          // 同じフレーム内で表示中の絵へ戻す（ここまで画面には反映されない）
          restoreDisplay();
          resolve(captured);
        }));
      });
      return dataUrl;
    };

    composedFrameCaptureBusyRef.current += 1;
    let captureBusy = true;
    const releaseCaptureBusy = () => {
      if (!captureBusy) return;
      captureBusy = false;
      composedFrameCaptureBusyRef.current = Math.max(0, composedFrameCaptureBusyRef.current - 1);
    };
    const runCapture = async () => {
      try {
      await delay(AUTO_POSTER_CAPTURE_INITIAL_DELAY_MS);
      if (isStale()) return;

      await waitForPosterCaptureReady();
      if (isStale()) return;

      let dataUrl: string | null = null;
      for (let attempt = 0; attempt < AUTO_POSTER_CAPTURE_MAX_ATTEMPTS; attempt++) {
        dataUrl = await captureOnce();
        if (dataUrl || isStale()) break;
        // 黒／未着: 少し待って描画・シークの落ち着きを待ち再試行
        await delay(AUTO_POSTER_CAPTURE_RETRY_DELAY_MS);
        await waitForPosterCaptureReady();
      }

      if (isStale()) return;

      if (dataUrl) {
        setProjectPosterDataUrl(dataUrl, aspectRatio);
      } else if (identityChanged || !useMediaStore.getState().projectPosterDataUrl) {
        // 対象フレームが変わった自動設定は、失敗しても旧画像へ戻さない。
        setProjectPosterDataUrl(null, aspectRatio);
        logWarn('MEDIA', '自動サムネイルのキャプチャが黒フレームのため画像を未設定のままにする', {
          autoTime,
          totalDuration,
          attempts: AUTO_POSTER_CAPTURE_MAX_ATTEMPTS,
          identityChanged,
        });
      } else {
        // 同じ先頭の見た目調整では、黒で上書きせず既存画像を維持する。
        logWarn('MEDIA', '自動サムネイルのキャプチャが黒フレームのため既存画像を維持', {
          autoTime,
          totalDuration,
          attempts: AUTO_POSTER_CAPTURE_MAX_ATTEMPTS,
        });
      }

      // プレビュー位置を動かさない（自動更新は裏で先頭付近だけ撮る）。
      // canvas 自体は captureOnce 内で表示中フレームへ戻し済みだが、
      // 待ち中に video だけシークしているのでここで確実に戻す。
      captureHold.release();
      restorePreviewAfterCapture();
      } finally {
        releaseCaptureBusy();
      }
    };

    void runCapture();

    return () => {
      disposed = true;
      timeoutIds.forEach((id) => window.clearTimeout(id));
      rafIds.forEach((id) => cancelAnimationFrame(id));
      releaseCaptureBusy();
      // 撮影を見送った見た目は、確認解除後に必ず撮り直す。
      if (zoomEndpointPreviewRef.current) autoProjectPosterContentKeyRef.current = null;
      restorePreviewFrame();
    };
  }, [
    uiCapabilities.supportsProjectPoster,
    projectPosterMode,
    mediaItems,
    totalDuration,
    aspectRatio,
    posterAspectKey,
    globalColorPreviewKey,
    isPlaying,
    isProcessing,
    // エンドロール区間を抜けたら、見送ったキャプチャを撮り直す
    isPreviewInEndroll,
    zoomEndpointPreview,
    // export 後 remount で要素が揃ってから、空の自動ポスターを撮り直す
    reloadKey,
    renderFrame,
    resetProjectPosterToAuto,
    setProjectPosterDataUrl,
    resolveActivePosterMediaElement,
    isPosterMediaElementDrawable,
    beginBackgroundCaptureHold,
    preserveDisplayForCaptureFrame,
    isPosterCaptureFrameReady,
    restorePreviewAfterCapture,
    logWarn,
  ]);

  // --- タイトルミニビュー: 先頭付近で映像があるフレームを固定する ---
  // 再生・シークでは撮り直さない。並び・尺・見た目が変わったときだけ取り直す。
  // 自動ポスターが同じ video をシークしている間は待ってから撮る。
  useEffect(() => {
    if (!uiCapabilities.supportsVideoTitle) return;
    if (isPlaying || isProcessing || isPreviewInEndroll || zoomEndpointPreview) return;

    const contentKey = buildAutoProjectPosterContentKey(mediaItems, totalDuration, posterAspectKey, globalColorPreviewKey);
    if (
      contentKey === titleOpeningContentKeyRef.current
      && titleOpeningSnapshotRef.current.hasFrame
    ) {
      return;
    }

    if (mediaItems.length === 0 || totalDuration <= 0) {
      // 既に同じ内容で空にしてあれば何もしない。ここで毎回キーを進めると、
      // 依存が変わるたびに再描画→再実行が続き、描画ループになり得る。
      if (
        contentKey === titleOpeningContentKeyRef.current
        && !titleOpeningSnapshotRef.current.hasFrame
        && titleOpeningCanvasRef.current === null
      ) {
        return;
      }
      titleOpeningSnapshotRef.current.hasFrame = false;
      titleOpeningCanvasRef.current = null;
      titleOpeningContentKeyRef.current = contentKey;
      setTitleOpeningFrameKey((key) => key + 1);
      return;
    }

    const generation = ++titleOpeningCaptureGenerationRef.current;
    let disposed = false;
    let startedSeek = false;
    const timeoutIds: number[] = [];
    const times = resolveTitleMiniPreviewFrameTimes(totalDuration);

    const delay = (ms: number) => new Promise<void>((resolve) => {
      timeoutIds.push(window.setTimeout(resolve, ms));
    });
    const isStale = () => disposed
      || titleOpeningCaptureGenerationRef.current !== generation
      || zoomEndpointPreviewRef.current !== null;

    const captureHold = beginBackgroundCaptureHold();
    const restorePreview = () => {
      captureHold.release();
      if (!startedSeek || zoomEndpointPreviewRef.current) return;
      restorePreviewAfterCapture();
    };

    const captureAt = async (time: number, acceptBlank: boolean): Promise<boolean> => {
      startedSeek = true;
      const target = resolveTitleMiniPreviewCaptureTarget(mediaItems, totalDuration, time);
      const sourceTime = target?.sourceTime ?? null;
      captureHold.prime(time, sourceTime);
      const deadline = Date.now() + AUTO_POSTER_MEDIA_SETTLE_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (isStale()) return false;
        if (isPosterCaptureFrameReady(time, sourceTime)) break;
        captureHold.prime(time, sourceTime);
        await delay(AUTO_POSTER_MEDIA_SETTLE_POLL_MS);
      }
      if (isStale() || !isPosterCaptureFrameReady(time, sourceTime)) return false;

      return new Promise<boolean>((resolve) => {
        requestAnimationFrame(() => {
          if (isStale()) {
            resolve(false);
            return;
          }
          const restoreDisplay = preserveDisplayForCaptureFrame();
          renderFrame(time, false);
          const source = captionFreeSnapshotRef.current.canvas;
          const blank = !source || !captionFreeSnapshotRef.current.hasFrame || isCanvasEffectivelyBlank(source);
          const stored = Boolean(
            source
            && (acceptBlank || !blank)
            && copyCanvasIntoSnapshot(source, titleOpeningSnapshotRef.current),
          );
          if (stored) {
            titleOpeningCanvasRef.current = titleOpeningSnapshotRef.current.canvas;
          }
          restoreDisplay();
          resolve(stored && (acceptBlank || !blank));
        });
      });
    };

    const run = async () => {
      // サイズなどをスライダーで動かし続けている間は、共有 video を撮影時刻へ動かさない。
      await delay(AUTO_POSTER_CAPTURE_INITIAL_DELAY_MS);
      if (isStale()) return;
      const waitDeadline = Date.now() + 4000;
      while (composedFrameCaptureBusyRef.current > 0 && Date.now() < waitDeadline) {
        if (isStale()) return;
        await delay(50);
      }
      if (isStale()) return;
      if (
        contentKey === titleOpeningContentKeyRef.current
        && titleOpeningSnapshotRef.current.hasFrame
      ) {
        return;
      }

      let stored = false;
      for (const time of times) {
        if (isStale()) return;
        stored = await captureAt(time, false);
        if (stored) break;
      }
      if (!stored && times[0] != null && !isStale()) {
        stored = await captureAt(times[0], true);
      }
      if (isStale()) return;
      if (stored) {
        titleOpeningContentKeyRef.current = contentKey;
        setTitleOpeningFrameKey((key) => key + 1);
      }
      captureHold.release();
      restorePreviewAfterCapture();
    };

    void run();

    return () => {
      disposed = true;
      timeoutIds.forEach((id) => window.clearTimeout(id));
      restorePreview();
    };
  }, [
    uiCapabilities.supportsVideoTitle,
    mediaItems,
    totalDuration,
    aspectRatio,
    posterAspectKey,
    globalColorPreviewKey,
    isPlaying,
    isProcessing,
    isPreviewInEndroll,
    zoomEndpointPreview,
    renderFrame,
    beginBackgroundCaptureHold,
    preserveDisplayForCaptureFrame,
    isPosterCaptureFrameReady,
    restorePreviewAfterCapture,
  ]);

  // --- BGM状態の同期 ---
  // 目的: BGMトラックの最新状態をRefに保持
  useEffect(() => {
    bgmRef.current = bgm;
  }, [bgm]);

  // --- ナレーション状態の同期 ---
  // 目的: ナレーショントラックの最新状態をRefに保持
  useEffect(() => {
    narrationsRef.current = pipelineNarrations;
  }, [pipelineNarrations]);

  // --- コンポーネントアンマウント時のクリーンアップ ---
  // 目的: メモリリークを防止し、リソースを適切に解放
  useEffect(() => {
    return () => {
      // Cancel animation frame
      if (reqIdRef.current) {
        cancelAnimationFrame(reqIdRef.current);
        reqIdRef.current = null;
      }

      // Stop and close AudioContext
      if (audioCtxRef.current) {
        try {
          audioCtxRef.current.close();
        } catch (e) {
          console.error('Error closing AudioContext:', e);
        }
        audioCtxRef.current = null;
      }

      // Stop MediaRecorder
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch (e) {
          /* ignore */
        }
        recorderRef.current = null;
      }

      // Pause all media elements
      Object.values(mediaElementsRef.current).forEach((el) => {
        if (el && (el.tagName === 'VIDEO' || el.tagName === 'AUDIO')) {
          try {
            (el as HTMLMediaElement).pause();
          } catch (e) {
            /* ignore */
          }
        }
      });

      Object.values(pendingAudioDetachTimersRef.current).forEach((timer) => {
        clearTimeout(timer);
      });
      pendingAudioDetachTimersRef.current = {};
      sourceElementsRef.current = {};
    };
  }, []);

  previewRuntime.usePreviewVisibilityLifecycle({
    mediaElementsRef,
    mediaItemsRef,
    bgmRef,
    narrationsRef,
    activeVideoIdRef,
    currentTimeRef,
    totalDurationRef,
    hiddenStartedAtRef,
    needsResyncAfterVisibilityRef,
    startTimeRef,
    audioResumeWaitFramesRef,
    lastVisibilityRefreshAtRef,
    isPlayingRef,
    isSeekingRef,
    audioCtxRef,
    isProcessing,
    previewPlatformPolicy,
    cancelPendingSeekPlaybackPrepare,
    cancelPendingPausedSeekWait,
    renderFrame,
    renderPausedPreviewFrameAtTimeRef,
    pause,
    logInfo,
    logWarn,
  });

  // --- Gemini API Helpers ---
  const generateScript = useCallback(async () => {
    if (!aiPrompt.trim() && !aiPromptDetail.trim()) return;
    if (offlineMode) return;
    const apiKey = getApiKey();
    if (!apiKey) {
      setError('APIキーが設定されていません。画面上部の歯車アイコン（設定）から設定してください。');
      return;
    }
    aiScriptAbortRef.current?.abort();
    aiScriptSkipRef.current = null;
    const controller = new AbortController();
    aiScriptAbortRef.current = controller;
    setAiLoading(true);
    const result = await generateNarrationScript({
      apiKey,
      model: aiScriptModel,
      request: {
        theme: aiPrompt,
        detail: aiPromptDetail,
        seconds: aiScriptSeconds,
        style: aiScriptStyle,
        dialogue: Boolean(aiSecondVoice),
      },
      signal: controller.signal,
      onAttempt: (model, failures, meta) => setAiScriptStatus({
        phase: 'working',
        label: getScriptModelLabel(model),
        failures,
        retrying: meta?.retrying,
        retryReason: meta?.retryReason,
        nextLabel: meta?.nextLabel,
      }),
      onSkipHandlerChange: (handler) => {
        if (aiScriptAbortRef.current === controller) {
          aiScriptSkipRef.current = handler;
        }
      },
    });
    // 中止・画面を閉じた後の片付けは、中止した側（cancelAiScript）で済んでいる
    if (result.status === 'cancelled' || aiScriptAbortRef.current !== controller) return;
    aiScriptAbortRef.current = null;
    aiScriptSkipRef.current = null;
    setAiLoading(false);
    for (const { model, error } of result.failures) {
      if (error.kind !== 'skipped') {
        logWarn('AUDIO', 'AI原稿の作成に失敗', { model, kind: error.kind, detail: error.detail });
      }
    }
    if (result.status === 'failed') {
      setAiScriptStatus({ phase: 'failed', failures: result.failures });
      return;
    }
    setAiScript(result.script);
    setAiScriptStatus(result.failures.length > 0
      ? { phase: 'switched', label: getScriptModelLabel(result.model), failures: result.failures }
      : null);
  }, [aiPrompt, aiPromptDetail, aiScriptSeconds, aiScriptStyle, aiScriptModel, aiSecondVoice, logWarn, offlineMode, setAiLoading, setAiScript, setError]);

  /** 作成中の AI だけを打ち切り、「作るAI」の設定は変えずに次の AI へ切り替える */
  const switchAiScriptModel = useCallback(() => {
    const skip = aiScriptSkipRef.current;
    aiScriptSkipRef.current = null;
    skip?.();
  }, []);

  /** 作成中の原稿を中止し、状態の表示も消す */
  const cancelAiScript = useCallback(() => {
    aiScriptSkipRef.current = null;
    if (aiScriptAbortRef.current) {
      aiScriptAbortRef.current.abort();
      aiScriptAbortRef.current = null;
      setAiLoading(false);
    }
    setAiScriptStatus(null);
  }, [setAiLoading]);

  const handleAiScriptModelChange = useCallback((model: NarrationScriptModel) => {
    setAiScriptModel(model);
    saveScriptModel(model);
  }, []);

  /** 採用した音声をタイムラインへ入れ、そのナレーションの ID を返す */
  const commitAiNarrationTake = useCallback((take: AiNarrationTakeCandidate): string => {
    const narrationFile = new File([take.blob], take.baseFileName, { type: 'audio/wav' });
    if (editingNarrationId) {
      replaceNarrationAudio(editingNarrationId, {
        file: narrationFile,
        url: take.blobUrl,
        blobUrl: take.blobUrl,
        duration: take.duration,
        sourceType: 'ai',
        isAiEditable: true,
        aiScript: take.script,
        aiScriptPrompt: take.scriptPrompt,
        aiVoice: take.voice,
        aiSecondVoice: take.secondVoice || undefined,
        aiSecondDelivery: take.secondVoice ? take.secondDelivery : undefined,
        aiVoiceStyle: take.voiceStyle,
        aiNarrationScene: take.narrationScene,
        aiTtsEngine: take.ttsEngine,
        aiTtsTone: take.ttsTone,
        aiTtsPace: take.ttsPace,
        aiTtsStyleDetail: take.ttsStyleDetail,
      });
      updateNarrationMeta(editingNarrationId, {
        aiScript: take.script,
        aiScriptPrompt: take.scriptPrompt,
        aiVoice: take.voice,
        aiSecondVoice: take.secondVoice || undefined,
        aiSecondDelivery: take.secondVoice ? take.secondDelivery : undefined,
        aiVoiceStyle: take.voiceStyle,
        aiNarrationScene: take.narrationScene,
        aiTtsEngine: take.ttsEngine,
        aiTtsTone: take.ttsTone,
        aiTtsPace: take.ttsPace,
        aiTtsStyleDetail: take.ttsStyleDetail,
      });
      setEditingNarrationId(null);
      return editingNarrationId;
    }
    const clip = createNarrationClip({
      file: narrationFile,
      url: take.blobUrl,
      blobUrl: take.blobUrl,
      duration: take.duration,
      startTime: currentTimeRef.current,
      sourceType: 'ai',
      aiScript: take.script,
      aiScriptPrompt: take.scriptPrompt,
      aiVoice: take.voice,
      aiSecondVoice: take.secondVoice || undefined,
      aiSecondDelivery: take.secondVoice ? take.secondDelivery : undefined,
      aiVoiceStyle: take.voiceStyle,
      aiNarrationScene: take.narrationScene,
      aiTtsEngine: take.ttsEngine,
      aiTtsTone: take.ttsTone,
      aiTtsPace: take.ttsPace,
      aiTtsStyleDetail: take.ttsStyleDetail,
    });
    addNarration(clip);
    return clip.id;
  }, [editingNarrationId, replaceNarrationAudio, updateNarrationMeta, addNarration]);

  const generateSpeech = useCallback(async (requestedTakeCount?: AiNarrationTakeCount) => {
    if (!aiScript) return;
    if (offlineMode) return;
    if (aiSpeechRequestInFlightRef.current) return;
    const apiKey = getApiKey();
    if (!apiKey) {
      setError('APIキーが設定されていません。画面上部の歯車アイコン（設定）から設定してください。');
      return;
    }

    const effectiveTakeCount: AiNarrationTakeCount = requestedTakeCount ?? aiTakeCount;
    const sessionId = ++aiSpeechSessionIdRef.current;
    discardAiNarrationTakes();
    setAiTakePartialFailureNotice('');
    setAiSpeechError(null);
    aiSpeechRequestInFlightRef.current = true;
    setAiLoading(true);
    setAiTakeGenerationProgress(
      effectiveTakeCount > 1
        ? { completed: 0, total: effectiveTakeCount, currentTake: 1, phase: 'generating' }
        : null
    );

    const createdUrls: string[] = [];
    const retriedTakeNumbers = new Set<number>();
    let retryToastShown = false;

    try {
      const { normalizeSpeakerMarkers, stripDeliveryMarkers } = await import('../utils/narrationDelivery');
      // 掛け合いでは「A：」などの書き方もそろえて保存する（キャプションに話者の印を出さないため）
      const script = aiSecondVoice ? normalizeSpeakerMarkers(aiScript) : aiScript;
      const scriptPrompt = normalizeScriptPrompt({
        theme: aiPrompt, detail: aiPromptDetail, style: aiScriptStyle, seconds: aiScriptSeconds,
      });
      const plainText = stripDeliveryMarkers(script).trim();
      if (!plainText) {
        throw new Error('読み上げる原稿が空です。語り口調の記号だけの状態になっていないか確認してください。');
      }

      const effectiveEngine = normalizeNarrationTtsEngine(aiTtsEngine);
      const request = buildGemini38TtsRequest({
        engine: effectiveEngine,
        script,
        voice: aiVoice,
        secondVoice: aiSecondVoice,
        secondDelivery: aiSecondVoice ? aiSecondDelivery : undefined,
        tone: aiTtsTone,
        pace: aiTtsPace,
        styleDetail: aiTtsStyleDetail,
      });

      const voiceLabel = [aiVoice, aiSecondVoice]
        .filter(Boolean)
        .map((id) => VOICE_OPTIONS.find((v) => v.id === id)?.label || id)
        .join('と');
      const currentNarrationName = editingNarrationId
        ? narrations.find((item) => item.id === editingNarrationId)?.file.name
        : null;
      const baseFileName = resolveAiNarrationFileName({
        currentName: currentNarrationName,
        voiceLabel,
      });
      const sceneForSave = useUIStore.getState().aiNarrationScene || '';

      const synthesizeSingleTake = async (takeNumber: number): Promise<AiNarrationTakeCandidate> => {
        const response = await fetchGeminiWithRetry(
          () => fetch(GEMINI_38_INTERACTIONS_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            referrerPolicy: 'no-referrer',
            body: JSON.stringify(request),
          }),
          {
            ...(effectiveTakeCount > 1
              ? { maxRetries: 4, initialDelayMs: 2000, maxDelayMs: 15000 }
              : {}),
            onRetry: ({ retryNumber, delayMs, status, error }) => {
              retriedTakeNumbers.add(takeNumber);
              if (effectiveTakeCount > 1) {
                if (aiSpeechSessionIdRef.current === sessionId) {
                  setAiTakeGenerationProgress((prev) => ({
                    completed: prev?.completed ?? Math.max(0, takeNumber - 1),
                    total: effectiveTakeCount,
                    currentTake: takeNumber,
                    phase: 'retrying',
                    retryStatus: status,
                    retryNumber,
                  }));
                }
              } else if (retryNumber === 1 && !retryToastShown) {
                retryToastShown = true;
                showToast('音声生成APIが混雑しているため再試行しています。', 5000);
              }
              logWarn('AUDIO', 'AI音声合成を自動再試行', {
                retryNumber,
                delayMs,
                status,
                takeNumber,
                totalTakes: effectiveTakeCount,
                error: error instanceof Error ? error.message : undefined,
                editingNarration: Boolean(editingNarrationId),
              });
            },
          },
        );
        if (!response.ok) throw await readGeminiHttpError(response);
        const encodedAudio = readGemini38OutputAudio(await response.json());

        const binaryString = window.atob(encodedAudio);
        const len = binaryString.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }

        if (
          bytes.length < 12 || String.fromCharCode(...bytes.slice(0, 4)) !== 'RIFF' ||
          String.fromCharCode(...bytes.slice(8, 12)) !== 'WAVE'
        ) {
          throw new Error('Gemini 3.8 から有効な WAV 音声を取得できませんでした。');
        }
        const wavBlob = new Blob([bytes.buffer], { type: 'audio/wav' });
        const blobUrl = URL.createObjectURL(wavBlob);
        createdUrls.push(blobUrl);

        const audio = new Audio(blobUrl);
        audio.preload = 'metadata';
        const duration = await new Promise<number>((resolve, reject) => {
          const timeoutId = window.setTimeout(() => {
            audio.onloadedmetadata = null;
            audio.onerror = null;
            reject(new Error('生成された音声のメタデータ読み込みがタイムアウトしました'));
          }, 15000);

          audio.onloadedmetadata = () => {
            window.clearTimeout(timeoutId);
            audio.onerror = null;
            resolve(Number.isFinite(audio.duration) ? audio.duration : 0);
          };
          audio.onerror = () => {
            window.clearTimeout(timeoutId);
            audio.onloadedmetadata = null;
            reject(new Error('生成された音声の読み込みに失敗しました'));
          };
        });

        return {
          id: `ai-take-${Date.now()}-${takeNumber}-${Math.random().toString(36).slice(2, 7)}`,
          takeNumber,
          blob: wavBlob,
          blobUrl,
          duration,
          baseFileName,
          downloadFileName: buildAiNarrationTakeFileName(baseFileName, takeNumber),
          voice: aiVoice,
          secondVoice: aiSecondVoice,
          secondDelivery: aiSecondVoice ? aiSecondDelivery : undefined,
          voiceLabel,
          script,
          scriptPrompt,
          voiceStyle: aiVoiceStyle,
          narrationScene: sceneForSave,
          ttsEngine: aiTtsEngine,
          ttsTone: aiTtsTone,
          ttsPace: aiTtsPace,
          ttsStyleDetail: aiTtsStyleDetail,
        };
      };

      if (effectiveTakeCount === 1) {
        const singleTake = await synthesizeSingleTake(1);
        if (aiSpeechSessionIdRef.current !== sessionId) {
          URL.revokeObjectURL(singleTake.blobUrl);
          return;
        }
        createdUrls.length = 0;
        const narrationId = commitAiNarrationTake(singleTake);
        closeAiModal();
        clearError();
        if (captionsWithNarration) void addCaptionsFromNarration(narrationId, true);
        return;
      }

      const sequentialResult = await runSequentialNarrationTakes({
        total: effectiveTakeCount,
        intervalMs: AI_NARRATION_TAKE_INTERVAL_MS,
        retryCooldownMs: AI_NARRATION_TAKE_RETRY_COOLDOWN_MS,
        isCancelled: () => aiSpeechSessionIdRef.current !== sessionId,
        synthesizeTake: synthesizeSingleTake,
        didTakeRetry: (takeNumber) => retriedTakeNumbers.has(takeNumber),
        onProgress: (progress) => {
          if (aiSpeechSessionIdRef.current === sessionId) {
            setAiTakeGenerationProgress(progress);
          }
        },
      });

      if (sequentialResult.cancelled || aiSpeechSessionIdRef.current !== sessionId) {
        for (const url of createdUrls) {
          URL.revokeObjectURL(url);
        }
        return;
      }

      const succeededTakes = sequentialResult.succeeded;
      if (succeededTakes.length === 0) {
        throw sequentialResult.firstError ?? new Error('音声生成に失敗しました');
      }

      succeededTakes.sort((a, b) => a.takeNumber - b.takeNumber);
      const retainedUrls = new Set(succeededTakes.map((take) => take.blobUrl));
      for (const url of createdUrls) {
        if (!retainedUrls.has(url)) {
          URL.revokeObjectURL(url);
        }
      }
      createdUrls.length = 0;

      aiNarrationTakesRef.current = succeededTakes;
      setAiNarrationTakes(succeededTakes);
      if (sequentialResult.failedCount > 0) {
        setAiTakePartialFailureNotice(
          `${effectiveTakeCount}パターン中 ${succeededTakes.length}パターンの生成に成功しました（${sequentialResult.failedCount}パターンは取得できませんでした）。`
        );
      } else {
        setAiTakePartialFailureNotice('');
      }
      clearError();
    } catch (e) {
      for (const url of createdUrls) {
        URL.revokeObjectURL(url);
      }
      console.error('Speech generation error:', e);
      const info = toSpeechErrorInfo(describeGeminiException(e));
      logWarn('AUDIO', 'AI音声の作成に失敗', { kind: info.kind, detail: info.detail ?? info.advice });
      if (aiSpeechSessionIdRef.current === sessionId) setAiSpeechError(info);
    } finally {
      aiSpeechRequestInFlightRef.current = false;
      setAiLoading(false);
      setAiTakeGenerationProgress(null);
    }
  }, [
    aiScript,
    aiPrompt,
    aiPromptDetail,
    aiScriptStyle,
    aiScriptSeconds,
    aiVoice,
    aiSecondVoice,
    aiSecondDelivery,
    aiVoiceStyle,
    aiTtsEngine,
    aiTtsTone,
    aiTtsPace,
    aiTtsStyleDetail,
    aiTakeCount,
    captionsWithNarration,
    addCaptionsFromNarration,
    editingNarrationId,
    commitAiNarrationTake,
    discardAiNarrationTakes,
    closeAiModal,
    clearError,
    showToast,
    logWarn,
    setError,
    setAiLoading,
    narrations,
    offlineMode,
  ]);

  const handleAdoptAiTake = useCallback((takeId: string) => {
    const currentTakes = aiNarrationTakesRef.current;
    const target = currentTakes.find((item) => item.id === takeId);
    if (!target) return;
    const discardedCount = Math.max(0, currentTakes.length - 1);
    const narrationId = commitAiNarrationTake(target);
    discardAiNarrationTakes(target.id);
    setAiTakePartialFailureNotice('');
    closeAiModal();
    clearError();
    if (discardedCount > 0) {
      showToast(`案${target.takeNumber}を採用しました（他の候補${discardedCount}件は破棄しました）`);
    } else {
      showToast(`案${target.takeNumber}を採用しました`);
    }
    if (captionsWithNarration) void addCaptionsFromNarration(narrationId, true);
  }, [commitAiNarrationTake, discardAiNarrationTakes, closeAiModal, clearError, showToast, captionsWithNarration, addCaptionsFromNarration]);

  const handleDiscardAiTakes = useCallback(() => {
    discardAiNarrationTakes();
    setAiTakePartialFailureNotice('');
  }, [discardAiNarrationTakes]);

  // --- アップロード処理 ---
  const processUploadedMediaFiles = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    pausePreviewBeforeEdit('add-media');
    const ctx = getAudioContext();
    if ((ctx.state as AudioContextState | 'interrupted') !== 'running') {
      ctx.resume().catch(console.error);
    }
    clearExport();
    await addMediaItems(files);
    files.forEach(file => {
      logInfo('MEDIA', `メディア追加: ${file.name}`, {
        type: file.type.startsWith('video/') ? 'video' : 'image',
        fileName: file.name,
        fileSize: file.size,
      });
    });
  }, [pausePreviewBeforeEdit, getAudioContext, clearExport, addMediaItems, logInfo]);

  const handleMediaUpload = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      try {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        await processUploadedMediaFiles(files);
      } catch (err) {
        setError('メディアの読み込みエラー');
        logError('MEDIA', 'メディア読み込みエラー', { error: String(err) });
      }
    },
    [processUploadedMediaFiles, setError, logError]
  );

  // --- 動画・画像セクションへのドロップ ---
  const handleDropMediaFiles = useCallback((files: File[]) => {
    void (async () => {
      try {
        await processUploadedMediaFiles(files);
      } catch (err) {
        setError('メディアの読み込みエラー');
        logError('MEDIA', 'メディアドロップ読み込みエラー', { error: String(err) });
      }
    })();
  }, [processUploadedMediaFiles, setError, logError]);

  const handleOpenMediaPicker = useCallback(async () => {
    if (!supportsShowOpenFilePicker) return;

    try {
      const files = await openFilesWithPicker({
        multiple: true,
        types: [
          {
            description: '動画・画像',
            accept: {
              'video/*': ['.mp4', '.mov', '.m4v', '.webm'],
              'image/*': ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.heic', '.heif'],
            },
          },
        ],
      });
      await processUploadedMediaFiles(files);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setError('メディアの読み込みエラー');
      logError('MEDIA', 'メディアピッカー起動エラー', { error: String(err) });
    }
  }, [supportsShowOpenFilePicker, processUploadedMediaFiles, setError, logError]);

  // --- 動画トリミング更新ハンドラ ---
  // 目的: トリミングスライダー操作時に動画のカット位置を変更
  // 注意: 対象動画のみシークし、他の動画には影響しない
  const handleUpdateVideoTrim = useCallback(
    (id: string, type: 'start' | 'end', value: string) => {
      let val = parseFloat(value);
      if (isNaN(val)) val = 0;

      const before = mediaItems.find((v) => v.id === id);
      const wasManual = before?.type === 'video' && before.thumbnailMode === 'manual';

      pausePreviewBeforeEdit('update-video-trim');

      // ストアを更新（手動サムネイルが範囲外なら auto へフォールバック）
      updateVideoTrim(id, type, val);

      if (wasManual) {
        const after = useMediaStore.getState().mediaItems.find((v) => v.id === id);
        if (after?.thumbnailMode !== 'manual') {
          showToast(
            '手動設定した位置がトリミング範囲外になったため、サムネイルを自動設定に戻しました。',
            5000
          );
        }
      }

      // 対象動画の再生位置をトリミング位置に合わせる
      const item = mediaItems.find((v) => v.id === id);
      if (item) {
        const el = mediaElementsRef.current[id] as HTMLVideoElement;
        if (el && el.tagName === 'VIDEO' && !el.seeking) {
          const newStart = type === 'start' ? Math.max(0, Math.min(val, item.trimEnd - 0.1)) : item.trimStart;
          const newEnd = type === 'end' ? Math.min(item.originalDuration, Math.max(val, item.trimStart + 0.1)) : item.trimEnd;
          const seekTime = type === 'start' ? newStart : Math.max(newStart, newEnd - 0.1);
          if (Number.isFinite(seekTime)) {
            el.currentTime = Math.max(0, Math.min(item.originalDuration, seekTime));
          }
        }
      }
    },
    [pausePreviewBeforeEdit, updateVideoTrim, mediaItems, showToast]
  );

  // --- プレビュー現在位置 → 動画トリム開始/終了 ---
  // 目的: プレビューで確認したフレームを、元動画上の trimStart/trimEnd へ反映する
  // 計算: sourcePosition = sourceTrimStart + previewPosition（再トリムでも有効区間基準）
  const handleSetVideoTrimFromCurrent = useCallback(
    (id: string, type: 'start' | 'end') => {
      const item = mediaItems.find((v) => v.id === id);
      if (!item || item.type !== 'video') return;

      const range = mediaTimelineRanges[id] ?? { start: 0, end: item.duration };
      const previewPosition = currentTimeRef.current - range.start;
      const nextTrim = computeVideoTrimFromPreviewPosition({
        sourceTrimStart: item.trimStart,
        sourceTrimEnd: item.trimEnd,
        originalDuration: item.originalDuration,
        previewPosition,
        type,
        playbackSpeed: item.playbackSpeed,
        speedRamp: resolveVideoSpeedRampForItem(item),
      });
      if (!nextTrim) return;

      const wasManual = item.thumbnailMode === 'manual';
      pausePreviewBeforeEdit(`set-video-trim-from-current-${type}`);
      const nextValue = type === 'start'
        ? nextTrim.start
        : snapTimeToLimitEnd(nextTrim.end, item.originalDuration);
      updateVideoTrim(id, type, nextValue);

      if (wasManual) {
        const after = useMediaStore.getState().mediaItems.find((v) => v.id === id);
        if (after?.thumbnailMode !== 'manual') {
          showToast(
            '手動設定した位置がトリミング範囲外になったため、サムネイルを自動設定に戻しました。',
            5000
          );
        }
      }

      // タイムライン位置を新しい有効範囲内へ補正
      // - 開始点変更: そのフレームが新クリップ先頭になるのでクリップ先頭へ
      // - 終了点変更: ちょうど終端だと次クリップ扱いになるため、終端直前へ
      // nextTrim.duration はソース尺。タイムライン尺は倍速で割る。
      // なめらか接続つきは store が並びから取り直した尺を使う（先頭の段の分だけ単純な割り算とずれる）
      const updatedItem = useMediaStore.getState().mediaItems.find((v) => v.id === id);
      const timelineClipDuration = updatedItem?.speedRampIn && Number.isFinite(updatedItem.duration)
        ? updatedItem.duration
        : computeTimelineDurationFromSource(
          nextTrim.duration,
          item.playbackSpeed,
        );
      const newTimelineStart = range.start;
      const newTimelineEnd = range.start + timelineClipDuration;
      let nextTimelineTime: number;
      if (type === 'start') {
        nextTimelineTime = newTimelineStart;
      } else {
        nextTimelineTime = Math.max(newTimelineStart, Math.min(currentTimeRef.current, newTimelineEnd - 0.001));
      }
      // プロジェクト全体が短くなった場合も totalDuration を超えない
      const clampedTimelineTime = Math.max(0, Math.min(nextTimelineTime, newTimelineEnd));
      currentTimeRef.current = clampedTimelineTime;
      setCurrentTime(clampedTimelineTime);

      const el = mediaElementsRef.current[id] as HTMLVideoElement | undefined;
      if (el && el.tagName === 'VIDEO' && !el.seeking) {
        const seekTime = type === 'start'
          ? nextTrim.start
          : Math.max(nextTrim.start, nextTrim.end - 0.1);
        if (Number.isFinite(seekTime)) {
          el.currentTime = Math.max(0, Math.min(item.originalDuration, seekTime));
        }
      }

      // 尺変更後のプレビューを即時反映
      requestAnimationFrame(() => {
        renderFrame(currentTimeRef.current, false);
      });
    },
    [
      mediaItems,
      mediaTimelineRanges,
      pausePreviewBeforeEdit,
      updateVideoTrim,
      setCurrentTime,
      renderFrame,
      showToast,
    ]
  );

  // --- プロジェクトポスター（アプリ内サムネ）をプレビュー現在フレームで手動設定 ---
  // タイムライン全体の現在位置を対象にする（複数クリップ合成後の1本の動画として扱う）。
  // ※エクスプローラーのファイルアイコンには埋め込まれない（OS が動画から別途生成する）。
  const handleSetProjectPosterFromCurrent = useCallback(() => {
    if (mediaItems.length === 0 || totalDuration <= 0) return;
    pausePreviewBeforeEdit('set-project-poster-from-current');
    const captureGeneration = ++projectPosterCaptureGenerationRef.current;
    // 停止描画を確定してからキャプチャ（再生中のブレ防止）
    requestAnimationFrame(() => {
      if (projectPosterCaptureGenerationRef.current !== captureGeneration) return;
      renderFrame(currentTimeRef.current, false);
      requestAnimationFrame(() => {
        if (projectPosterCaptureGenerationRef.current !== captureGeneration) return;
        const canvas = canvasRef.current;
        const dataUrl = canvas ? createPosterDataUrlFromCanvas(canvas) : null;
        if (!dataUrl) {
          showToast('サムネイル画像の取得に失敗しました。もう一度お試しください。', 4000);
          return;
        }
        setProjectPosterManual(currentTimeRef.current, dataUrl, aspectRatio);
        showToast('現在のフレームをプロジェクトのサムネイルに設定しました。', 3000);
      });
    });
  }, [
    mediaItems.length,
    totalDuration,
    pausePreviewBeforeEdit,
    renderFrame,
    setProjectPosterManual,
    aspectRatio,
    showToast,
  ]);

  // --- プロジェクトポスターを自動（タイムライン先頭+0.2s 付近）へ戻す ---
  const handleResetProjectPosterToAuto = useCallback(() => {
    if (mediaItems.length === 0) {
      autoProjectPosterContentKeyRef.current = buildAutoProjectPosterContentKey(
        [],
        0,
        posterAspectKey,
        globalColorPreviewKey,
      );
      autoProjectPosterCaptureIdentityRef.current = null;
      resetProjectPosterToAuto(0, null, aspectRatio);
      return;
    }
    pausePreviewBeforeEdit('reset-project-poster-to-auto');
    const captureGeneration = ++projectPosterCaptureGenerationRef.current;
    // 手動画像は操作直後に破棄する。自動位置の画像は書き出し用として非同期で再取得する。
    resetProjectPosterToAuto(totalDuration, null, aspectRatio);
    // 自動追従 effect と同じキーにして、直後の二重キャプチャを避ける
    autoProjectPosterContentKeyRef.current = buildAutoProjectPosterContentKey(
      mediaItems,
      totalDuration,
      posterAspectKey,
      globalColorPreviewKey,
    );
    autoProjectPosterCaptureIdentityRef.current = resolveAutoProjectPosterCaptureIdentity(
      mediaItems,
      totalDuration,
    );
    showToast('サムネイルを自動設定（先頭付近）に戻しました。', 3000);
    // 表示位置は先頭付近のままだが、キャプチャは先頭強制黒クリア帯の外で撮る
    const autoTime = resolveAutoProjectPosterCaptureTime(totalDuration);
    currentTimeRef.current = autoTime;
    setCurrentTime(autoTime);

    // 自動位置へシークし、描画可能になってからキャプチャする。
    // rAF 2 回だけではシークが完了せず黒を掴むため、明示的に待つ。
    void (async () => {
      const isStale = () =>
        projectPosterCaptureGenerationRef.current !== captureGeneration;

      const delay = (ms: number) => new Promise<void>((r) => { window.setTimeout(r, ms); });
      const nextFrame = () => new Promise<void>((r) => { requestAnimationFrame(() => r()); });

      const captureSourceTime = resolveAutoProjectPosterCaptureTarget(
        mediaItems,
        totalDuration,
      )?.sourceTime ?? null;
      primePosterCaptureSeek(autoTime, captureSourceTime);
      renderFrame(autoTime, false);

      const deadline = Date.now() + AUTO_POSTER_MEDIA_SETTLE_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (isStale()) return;
        if (isPosterCaptureFrameReady(autoTime, captureSourceTime)) break;
        primePosterCaptureSeek(autoTime, captureSourceTime);
        await delay(AUTO_POSTER_MEDIA_SETTLE_POLL_MS);
      }

      for (let attempt = 0; attempt < AUTO_POSTER_CAPTURE_MAX_ATTEMPTS; attempt++) {
        if (isStale()) return;
        if (!isPosterCaptureFrameReady(autoTime, captureSourceTime)) {
          primePosterCaptureSeek(autoTime, captureSourceTime);
          await delay(AUTO_POSTER_CAPTURE_RETRY_DELAY_MS);
          continue;
        }
        renderFrame(autoTime, false);
        await nextFrame();
        await nextFrame();
        if (isStale()) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        if (
          isPosterCaptureFrameReady(autoTime, captureSourceTime)
          && !isCanvasEffectivelyBlank(canvas)
        ) {
          setProjectPosterDataUrl(createPosterDataUrlFromCanvas(canvas), aspectRatio);
          return;
        }
        await delay(AUTO_POSTER_CAPTURE_RETRY_DELAY_MS);
      }

      if (isStale()) return;
      logWarn('MEDIA', '自動設定へ戻す際のキャプチャが黒フレームのため画像を設定しない', {
        autoTime,
        totalDuration,
      });
    })();
  }, [
    mediaItems,
    totalDuration,
    pausePreviewBeforeEdit,
    setCurrentTime,
    renderFrame,
    resetProjectPosterToAuto,
    setProjectPosterDataUrl,
    aspectRatio,
    posterAspectKey,
    globalColorPreviewKey,
    showToast,
    resolveActivePosterMediaElement,
    isPosterMediaElementDrawable,
    primePosterCaptureSeek,
    isPosterCaptureFrameReady,
    logWarn,
  ]);

  // --- 動画形式（横/縦/素材に合わせる）変更時のプロジェクトポスター整合 ---
  const handleAspectRatioChange = useCallback((nextAspectRatio: AspectRatio) => {
    if (nextAspectRatio === aspectRatio) return;

    pausePreviewBeforeEdit('change-aspect-ratio');
    const captureGeneration = ++projectPosterCaptureGenerationRef.current;
    setAspectRatio(nextAspectRatio);
    const reference = resolveCanvasReferenceDimensions(mediaItems, nextAspectRatio);
    if (reference) {
      applyCanvasFromSource(reference.width, reference.height);
    } else {
      resetCanvasSize();
    }
    const resetManual = reconcileProjectPosterAspectRatio(nextAspectRatio, totalDuration);
    const posterState = useMediaStore.getState();

    if (resetManual) {
      showToast(
        '動画形式を変更したため、比率の合わない手動サムネイルを自動設定に戻しました。',
        4000,
      );
    }

    // 自動モードは新しい比率の先頭付近フレームを再取得する。
    if (posterState.projectPosterMode !== 'auto' || mediaItems.length === 0) return;
    const autoTime = posterState.projectPosterTimelineTime;
    currentTimeRef.current = autoTime;
    setCurrentTime(autoTime);

    requestAnimationFrame(() => {
      if (projectPosterCaptureGenerationRef.current !== captureGeneration) return;
      // PreviewSection の再描画を待つだけでなく、同フレーム内でも確実に新寸法へ揃える。
      const canvas = canvasRef.current;
      const canvasState = useCanvasStore.getState();
      if (canvas) {
        if (canvas.width !== canvasState.width) canvas.width = canvasState.width;
        if (canvas.height !== canvasState.height) canvas.height = canvasState.height;
      }
      renderFrame(autoTime, false);
      requestAnimationFrame(() => {
        if (projectPosterCaptureGenerationRef.current !== captureGeneration) return;
        const updatedCanvas = canvasRef.current;
        const dataUrl = updatedCanvas ? createPosterDataUrlFromCanvas(updatedCanvas) : null;
        setProjectPosterDataUrl(dataUrl, nextAspectRatio);
      });
    });
  }, [
    applyCanvasFromSource,
    aspectRatio,
    mediaItems,
    pausePreviewBeforeEdit,
    reconcileProjectPosterAspectRatio,
    renderFrame,
    resetCanvasSize,
    setAspectRatio,
    setCurrentTime,
    setProjectPosterDataUrl,
    showToast,
    totalDuration,
  ]);

  // --- 画像表示時間更新ハンドラ ---
  // 目的: 画像クリップの表示時間を変更
  const handleUpdateImageDuration = useCallback((id: string, newDuration: string) => {
    pausePreviewBeforeEdit('update-image-duration');
    updateImageDuration(id, normalizeImageDuration(newDuration));
  }, [pausePreviewBeforeEdit, updateImageDuration]);

  // --- プレビュー現在位置 → 画像の表示終了 ---
  // 現在位置が画像内なら短縮、現在の末尾より後ろなら延長する。
  const handleSetImageEndFromCurrent = useCallback((id: string) => {
    const item = mediaItems.find((candidate) => candidate.id === id);
    if (!item || item.type !== 'image') return;

    const range = mediaTimelineRanges[id] ?? { start: 0, end: item.duration };
    const nextDuration = resolveImageDurationFromPreviewPosition({
      timelineStart: range.start,
      previewTime: currentTimeRef.current,
    });
    if (nextDuration == null || Math.abs(nextDuration - item.duration) < IMAGE_DURATION_STEP / 2) {
      return;
    }

    pausePreviewBeforeEdit('set-image-end-from-current');
    updateImageDuration(id, nextDuration);

    // 新しい終了位置ちょうどでは次のクリップ扱いになるため、1ms手前を表示する。
    const nextTimelineTime = Math.max(range.start, range.start + nextDuration - 0.001);
    currentTimeRef.current = nextTimelineTime;
    setCurrentTime(nextTimelineTime);
    requestAnimationFrame(() => {
      renderFrame(currentTimeRef.current, false);
    });
  }, [
    mediaItems,
    mediaTimelineRanges,
    pausePreviewBeforeEdit,
    renderFrame,
    setCurrentTime,
    updateImageDuration,
  ]);

  // --- スケール更新ハンドラ ---
  // 目的: メディアの拡大率を変更
  const handleUpdateMediaScale = useCallback((id: string, value: string | number) => {
    let val = typeof value === 'number' ? value : parseFloat(value);
    if (isNaN(val)) val = 1.0;
    pausePreviewBeforeEdit('update-media-scale');
    updateScale(id, val);
  }, [pausePreviewBeforeEdit, updateScale]);

  // --- 背景音・人の声の除去（standard の動画カード。値は残す割合）---
  // 除去の強さごとに混ぜ直した音へ切り替えるので、再生中なら止めてから変える（音の差し替えで途切れないように）
  const handleUpdateMediaBgmKeepRatio = useCallback((id: string, ratio: number) => {
    pausePreviewBeforeEdit('update-media-bgm-keep-ratio');
    updateBgmKeepRatio(id, ratio);
  }, [pausePreviewBeforeEdit, updateBgmKeepRatio]);

  const handleUpdateMediaVoiceKeepRatio = useCallback((id: string, ratio: number) => {
    pausePreviewBeforeEdit('update-media-voice-keep-ratio');
    updateVoiceKeepRatio(id, ratio);
  }, [pausePreviewBeforeEdit, updateVoiceKeepRatio]);

  // 時間で変える点（undefined で「一定」へ）。一定の値と同じく、混ぜ直した音が変わるので編集前停止を通す
  const handleUpdateMediaBgmKeepCurve = useCallback((id: string, curve: BgmKeepPoint[] | undefined) => {
    pausePreviewBeforeEdit('update-media-bgm-keep-curve');
    updateBgmKeepCurve(id, curve);
  }, [pausePreviewBeforeEdit, updateBgmKeepCurve]);

  // 除去の欄を開いたとき（強さ 0% でもグラフを出す）と、失敗したあとのやり直し。書き出し中は重くしないよう始めない
  const handleRequestMediaBgmAnalysis = useCallback((id: string) => {
    if (useUIStore.getState().isProcessing) return;
    const item = useMediaStore.getState().mediaItems.find((candidate) => candidate.id === id);
    if (item?.file instanceof File) requestVoiceIsolation(item.file);
  }, []);

  // 背景音・人の声の除去を使うカード（読み込み直後も含む）の分離・混ぜ直しを先に始め、使わなくなった音を解放する。
  // スライダーのドラッグ中は混ぜ直しを作らない（手を止めてから作る）。
  useEffect(() => {
    if (appFlavor !== 'standard') return undefined;
    const timer = window.setTimeout(() => {
      const activeMixKeys = new Set<string>();
      const activeFileKeys = new Set<string>();
      const voiceRemovalFileKeys = new Set<string>();
      for (const item of mediaItems) {
        if (item.type !== 'video' || !(item.file instanceof File)) continue;
        const fileKey = getVoiceIsolationFileKey(item.file);
        activeFileKeys.add(fileKey);
        if (isVoiceRemovalActive(item)) voiceRemovalFileKeys.add(fileKey);
        if (!isBgmRemovalActive(item)) continue;
        activeMixKeys.add(getMixedAudioKey(item.file, item));
        void getMixedVoiceAudio(item.file, item);
      }
      releaseUnusedMixedAudio(activeMixKeys);
      releaseUnusedVoiceTracks(activeFileKeys, voiceRemovalFileKeys);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [appFlavor, mediaItems]);

  // --- 縦横個別のサイズ（縦横比の変更）---
  // 動かさないときの横・縦。サイズと同じ編集前停止経路を通す
  const handleUpdateMediaStretch = useCallback((id: string, patch: Partial<MediaStretch>) => {
    pausePreviewBeforeEdit('update-media-stretch');
    updateStretch(id, patch);
  }, [pausePreviewBeforeEdit, updateStretch]);

  // --- サイズ・位置・動き（開始・終了の構図）---
  // ズームの端点編集と同じく編集前停止経路を通す（端点の確認表示は ClipCompositionPanel 側が要求する）
  const handleUpdateMediaMotionPoint = useCallback(
    (id: string, point: MediaMotionPoint, patch: Partial<MediaComposition>) => {
      pausePreviewBeforeEdit('update-media-motion-point');
      updateMotionPoint(id, point, patch);
    },
    [pausePreviewBeforeEdit, updateMotionPoint],
  );

  const handleSetMediaMotionEnd = useCallback((id: string, end: MediaComposition | null) => {
    pausePreviewBeforeEdit('set-media-motion-end');
    setMotionEnd(id, end);
  }, [pausePreviewBeforeEdit, setMotionEnd]);

  const handleInheritMediaComposition = useCallback((id: string) => {
    pausePreviewBeforeEdit('inherit-media-composition');
    inheritPreviousComposition(id);
  }, [pausePreviewBeforeEdit, inheritPreviousComposition]);

  const handleSplitMedia = useCallback((id: string) => {
    const range = mediaTimelineRanges[id];
    if (!range) return;
    const localTime = currentTimeRef.current - range.start;
    pausePreviewBeforeEdit('split-media');
    splitMediaItem(id, localTime);
  }, [mediaTimelineRanges, pausePreviewBeforeEdit, splitMediaItem]);

  // --- 位置更新ハンドラ ---
  // 目的: メディアの表示位置（X/Y座標）を変更
  const handleUpdateMediaPosition = useCallback((id: string, axis: 'x' | 'y', value: string) => {
    let val = parseFloat(value);
    if (isNaN(val)) val = 0;
    pausePreviewBeforeEdit('update-media-position');
    updatePosition(id, axis, val);
  }, [pausePreviewBeforeEdit, updatePosition]);

  // --- 回転更新ハンドラ ---
  // 目的: メディアを 90 度単位で時計回りに回転（0→90→180→270→0）
  const handleRotateMedia = useCallback((id: string) => {
    pausePreviewBeforeEdit('rotate-media');
    rotateClip(id);
  }, [pausePreviewBeforeEdit, rotateClip]);

  // --- ぼかし更新ハンドラ ---
  // 目的: 動画・画像カードごとのぼかし強度を変更
  const handleUpdateMediaBlur = useCallback((id: string, value: number) => {
    pausePreviewBeforeEdit('update-media-blur');
    updateBlur(id, value);
  }, [pausePreviewBeforeEdit, updateBlur]);

  // --- 色合いハンドラ ---
  // 目的: 動画・画像カードごとの色合い（手動調整・前の素材に合わせる自動補正）。ぼかしと同じく編集前に一時停止する
  const handleUpdateMediaColorAdjust = useCallback((id: string, patch: Partial<MediaColorAdjust>) => {
    pausePreviewBeforeEdit('update-media-color');
    updateColorAdjust(id, patch);
  }, [pausePreviewBeforeEdit, updateColorAdjust]);

  const handleUpdateMediaColorMatchStrength = useCallback((id: string, strength: number) => {
    pausePreviewBeforeEdit('update-media-color-match-strength');
    updateColorMatchStrength(id, strength);
  }, [pausePreviewBeforeEdit, updateColorMatchStrength]);

  const handleClearMediaColorMatch = useCallback((id: string) => {
    pausePreviewBeforeEdit('clear-media-color-match');
    clearColorMatch(id);
  }, [pausePreviewBeforeEdit, clearColorMatch]);

  const handleResetMediaColor = useCallback((id: string) => {
    pausePreviewBeforeEdit('reset-media-color');
    resetColor(id);
  }, [pausePreviewBeforeEdit, resetColor]);

  const handleMatchMediaColor = useCallback(async (id: string, direction: ColorMatchDirection): Promise<boolean> => {
    pausePreviewBeforeEdit('match-media-color');
    const neighborOffset = direction === 'previous' ? -1 : 1;
    const neighborLabel = direction === 'previous' ? '前' : '次';
    const items = useMediaStore.getState().mediaItems;
    const index = items.findIndex((item) => item.id === id);
    const target = index >= 0 ? items[index] : null;
    const neighbor = index >= 0 ? items[index + neighborOffset] ?? null : null;
    if (!neighbor || !target) {
      showToast(`${neighborLabel}の素材がないため、色を合わせられません`);
      return false;
    }
    try {
      const result = await computeClipColorMatchToNeighbor(neighbor, target, direction);
      // 計算中に並び替え・削除されていたら、別の相手に合わせた結果を入れない
      const latest = useMediaStore.getState().mediaItems;
      const latestIndex = latest.findIndex((item) => item.id === id);
      if (latestIndex < 0 || latest[latestIndex + neighborOffset]?.id !== neighbor.id) {
        showToast('色合わせ中に並びが変わったため、取り消しました');
        return false;
      }
      if (typeof result === 'string') {
        logWarn('MEDIA', '色合わせのコマを読み取れませんでした', { id, neighborId: neighbor.id, direction, reason: result });
        showToast('素材のコマを読み取れず、色を合わせられませんでした');
        return false;
      }
      applyColorMatch(id, result.match, result.adjust);
      logInfo('MEDIA', '隣の素材に色を合わせました', {
        id,
        neighborId: neighbor.id,
        direction,
        distanceBefore: Number(result.distanceBefore.toFixed(4)),
        adjust: result.adjust ?? null,
        residualMatrix: result.match?.matrix ?? null,
        residualOffset: result.match?.offset ?? null,
      });
      showToast(`${neighborLabel}の素材の色合いに合わせました`);
      return true;
    } catch (error) {
      logError('MEDIA', '色合わせに失敗しました', {
        id,
        direction,
        error: error instanceof Error ? error.message : String(error),
      });
      showToast('色を合わせられませんでした');
      return false;
    }
  }, [applyColorMatch, logError, logInfo, logWarn, pausePreviewBeforeEdit, showToast]);

  const handleRestoreMediaColor = useCallback((id: string, snapshot: ColorSnapshot) => {
    pausePreviewBeforeEdit('restore-media-color');
    applyColorMatch(id, snapshot.match, snapshot.adjust);
  }, [applyColorMatch, pausePreviewBeforeEdit]);

  // --- 全体の色合い一括設定ハンドラ（standard 限定） ---
  const handleToggleBulkColorEnabled = useCallback((enabled: boolean) => {
    pausePreviewBeforeEdit('toggle-bulk-color');
    setBulkColorEnabled(enabled);
  }, [pausePreviewBeforeEdit, setBulkColorEnabled]);

  const handleUpdateBulkColorAdjust = useCallback((patch: Partial<MediaColorAdjust>) => {
    pausePreviewBeforeEdit('update-bulk-color');
    updateBulkColorAdjust(patch);
  }, [pausePreviewBeforeEdit, updateBulkColorAdjust]);

  const handleApplyBulkColorPreset = useCallback((presetId: MediaColorPresetId) => {
    pausePreviewBeforeEdit('apply-bulk-color-preset');
    applyBulkColorPreset(presetId);
  }, [applyBulkColorPreset, pausePreviewBeforeEdit]);

  const handleChangeBulkColorPresetStrength = useCallback((strength: number) => {
    pausePreviewBeforeEdit('change-bulk-color-preset-strength');
    setBulkColorPresetStrength(strength);
  }, [pausePreviewBeforeEdit, setBulkColorPresetStrength]);

  const handleResetBulkColor = useCallback(() => {
    pausePreviewBeforeEdit('reset-bulk-color');
    resetBulkColor();
  }, [pausePreviewBeforeEdit, resetBulkColor]);

  // --- 設定リセットハンドラ ---
  // 目的: スケール・位置・回転・ぼかしを初期値にリセット
  const handleResetMediaSetting = useCallback((id: string, type: MediaTransformResetKind) => {
    pausePreviewBeforeEdit('reset-media-transform');
    resetTransform(id, type);
  }, [pausePreviewBeforeEdit, resetTransform]);

  // --- メディア順序変更ハンドラ ---
  // 目的: クリップの再生順序を上下に移動
  const handleMoveMedia = useCallback(
    (idx: number, dir: 'up' | 'down') => {
      pausePreviewBeforeEdit('move-media');
      moveMediaItem(idx, dir);
    },
    [pausePreviewBeforeEdit, moveMediaItem]
  );

  // --- メディア削除ハンドラ ---
  // 目的: クリップを削除し、関連するオーディオノードを解放
  const handleRemoveMedia = useCallback((id: string) => {
    pausePreviewBeforeEdit('remove-media');
    const pendingTimer = pendingAudioDetachTimersRef.current[id];
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      delete pendingAudioDetachTimersRef.current[id];
    }

    // オーディオノードを解放
    if (sourceNodesRef.current[id]) {
      releaseLiveAudioEffect(sourceNodesRef.current[id]);
      try {
        sourceNodesRef.current[id].disconnect();
      } catch (e) {
        /* ignore */
      }
      delete sourceNodesRef.current[id];
    }
    if (gainNodesRef.current[id]) {
      try {
        gainNodesRef.current[id].disconnect();
      } catch (e) {
        /* ignore */
      }
      delete gainNodesRef.current[id];
    }
    delete sourceElementsRef.current[id];

    removeMediaItem(id);
    delete mediaElementsRef.current[id];
  }, [pausePreviewBeforeEdit, removeMediaItem]);

  // --- トランスフォームパネル開閉ハンドラ ---
  // 目的: スケール・位置設定UIの表示/非表示を切り替え
  const handleToggleTransformPanel = useCallback((id: string) => {
    toggleTransformPanel(id);
  }, [toggleTransformPanel]);

  // ==========================================================
  // オーディオトラック（BGM・ナレーション）ハンドラ
  // ==========================================================

  // --- BGMアップロードハンドラ ---
  // 目的: BGMファイルを読み込みストアに設定
  // 「追加」ボタン（input）とセクションへのドロップの共通処理
  const addLegacyBgmFile = useCallback((file: File | undefined) => {
    if (!file) return;
    pausePreviewBeforeEdit('add-bgm');
    clearExport();
    const url = URL.createObjectURL(file);
    const audio = new Audio(url);
    let settled = false;
    // メタデータ読み込みがハングしたときに blob URL を残さないためのタイムアウト保険
    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      audio.onloadedmetadata = null;
      audio.onerror = null;
      URL.revokeObjectURL(url);
      showToast('BGM の読み込みに失敗しました');
    }, 15000);
    audio.onloadedmetadata = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      setBgm({
        file,
        url,
        startPoint: 0,
        delay: 0,
        volume: 1.0,
        fadeIn: false,
        fadeOut: false,
        fadeInDuration: 2.0,
        fadeOutDuration: 2.0,
        duration,
        isAi: false,
      });
    };
    audio.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      URL.revokeObjectURL(url);
      showToast('BGM の読み込みに失敗しました');
    };
  }, [pausePreviewBeforeEdit, setBgm, clearExport, showToast]);

  const handleBgmUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    addLegacyBgmFile(file);
  }, [addLegacyBgmFile]);

  // --- BGM クリップ追加ハンドラ（複数BGM・standard フレーバー限定） ---
  // 目的: 複数の BGM ファイルを読み込み、動画の長さへ自動フィットさせてクリップとして追加
  // 「追加」ボタン（input）とセクションへのドロップの共通処理
  const addBgmClipFiles = useCallback((files: File[]) => {
    if (files.length === 0) return;

    pausePreviewBeforeEdit('add-bgm-clip');
    clearExport();

    const loadBgmMeta = (file: File): Promise<{ file: File; url: string; duration: number }> =>
      new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const audio = new Audio(url);
        let settled = false;
        // メタデータ読み込みハング時に blob URL を残さないためのタイムアウト保険
        const timeoutId = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          audio.onloadedmetadata = null;
          audio.onerror = null;
          URL.revokeObjectURL(url);
          reject(new Error(`音声メタデータ読み込みタイムアウト: ${file.name}`));
        }, 15000);

        audio.onloadedmetadata = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
          resolve({ file, url, duration });
        };

        audio.onerror = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          URL.revokeObjectURL(url);
          reject(new Error(`音声メタデータ読み込み失敗: ${file.name}`));
        };
      });

    void (async () => {
      let failedCount = 0;

      for (const file of files) {
        try {
          const { url, duration } = await loadBgmMeta(file);
          addBgmClip({ file, url, duration }, totalDurationRef.current);
        } catch {
          failedCount += 1;
        }
      }

      if (failedCount > 0) {
        showToast(`BGM ${failedCount}件の読み込みに失敗しました`);
      }
    })();
  }, [pausePreviewBeforeEdit, clearExport, addBgmClip, showToast]);

  const handleAddBgmClips = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    e.target.value = '';
    addBgmClipFiles(files);
  }, [addBgmClipFiles]);

  // --- BGM セクションへのドロップ ---
  // 複数 BGM（standard）はクリップとして全件追加、iOS Safari の単一 BGM は先頭 1 件で置き換える
  // （「追加」ボタンの onAddBgmClips / onBgmUpload の振り分けと同じ）
  const handleDropBgmFiles = useCallback((files: File[]) => {
    if (platformCapabilities.isIosSafari) {
      addLegacyBgmFile(files[0]);
      return;
    }
    addBgmClipFiles(files);
  }, [platformCapabilities.isIosSafari, addLegacyBgmFile, addBgmClipFiles]);

  // --- ナレーションアップロードハンドラ ---
  // 目的: ナレーションファイルを読み込みストアに設定
  // 「追加」ボタン（input）とセクションへのドロップの共通処理
  const addNarrationFiles = useCallback((files: File[]) => {
    if (files.length === 0) return;

    pausePreviewBeforeEdit('add-narration');
    clearExport();

    const startTimeAtUpload = currentTimeRef.current;
    const loadNarrationMeta = (file: File): Promise<{ file: File; url: string; duration: number }> =>
      new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const audio = new Audio(url);
        let settled = false;
        // メタデータ読み込みハング時に blob URL を残さないためのタイムアウト保険
        const timeoutId = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          audio.onloadedmetadata = null;
          audio.onerror = null;
          URL.revokeObjectURL(url);
          reject(new Error(`音声メタデータ読み込みタイムアウト: ${file.name}`));
        }, 15000);

        audio.onloadedmetadata = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
          resolve({ file, url, duration });
        };

        audio.onerror = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          URL.revokeObjectURL(url);
          reject(new Error(`音声メタデータ読み込み失敗: ${file.name}`));
        };
      });

    void (async () => {
      let failedCount = 0;

      for (const file of files) {
        try {
          const { url, duration } = await loadNarrationMeta(file);
          addNarration(
            createNarrationClip({
              file,
              url,
              duration,
              startTime: startTimeAtUpload,
              sourceType: 'file',
            })
          );
        } catch {
          failedCount += 1;
        }
      }

      if (failedCount > 0) {
        showToast(`ナレーション${failedCount}件の読み込みに失敗しました`);
      }
    })();
  }, [pausePreviewBeforeEdit, addNarration, clearExport, showToast]);

  const handleNarrationUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    e.target.value = '';
    addNarrationFiles(files);
  }, [addNarrationFiles]);

  // --- BGM/ナレーション開始位置更新ハンドラ ---
  // 目的: オーディオトラックの再生開始位置（ファイル内の位置）を変更
  // ドラッグ中に連続発火するスライダーなので一時停止しない（withoutPreviewPause の説明を参照）。
  // 再生位置の追従は renderFrame 側が毎フレーム trackTime を再計算して吸収する。
  const handleUpdateBgmStart = useCallback((val: string) => {
    const numVal = parseFloat(val);
    if (isNaN(numVal)) return;
    clearGeneratedExport('edit:update-bgm-start-point');
    updateBgmStartPoint(numVal);
  }, [clearGeneratedExport, updateBgmStartPoint]);

  // --- BGM/ナレーション遅延更新ハンドラ ---
  // 目的: オーディオトラックの開始遅延（動画開始からの秒数）を変更
  // 同上。再生を止めずに「どのタイミングで鳴り始めるか」を聴きながら合わせられる。
  const handleUpdateBgmDelay = useCallback((val: string) => {
    const numVal = parseFloat(val);
    if (isNaN(numVal)) return;
    clearGeneratedExport('edit:update-bgm-delay');
    updateBgmDelay(numVal);
  }, [clearGeneratedExport, updateBgmDelay]);

  // --- BGM/ナレーション音量更新ハンドラ ---
  // 目的: オーディオトラックの音量を変更
  // 音量はドラッグ中に連続発火するため一時停止しない（withoutPreviewPause の説明を参照）
  const handleUpdateBgmVolume = useCallback((val: string) => {
    const numVal = parseFloat(val);
    if (isNaN(numVal)) return;
    clearGeneratedExport('edit:update-bgm-volume');
    updateBgmVolume(numVal);
  }, [clearGeneratedExport, updateBgmVolume]);

  /** ナレーションの開始位置を変え、声に合わせて付けたキャプションも一緒に動かす */
  const moveNarrationWithCaptions = useCallback((id: string, startTime: number) => {
    const before = useAudioStore.getState().narrations.find((clip) => clip.id === id)?.startTime;
    updateNarrationStartTime(id, startTime);
    const after = useAudioStore.getState().narrations.find((clip) => clip.id === id)?.startTime;
    const captionState = useCaptionStore.getState();
    if (before === undefined || after === undefined || captionState.isLocked) return;
    captionState.shiftNarrationCaptions(id, after - before);
  }, [updateNarrationStartTime]);

  // 開始位置はドラッグ中に連続発火するため一時停止しない（withoutPreviewPause の説明を参照）
  const handleUpdateNarrationStart = useCallback((id: string, val: string) => {
    const numVal = parseFloat(val);
    if (isNaN(numVal)) return;
    clearGeneratedExport('edit:update-narration-start-time');
    moveNarrationWithCaptions(id, numVal);
  }, [clearGeneratedExport, moveNarrationWithCaptions]);

  const handleSetNarrationStartToCurrent = useCallback((id: string) => {
    pausePreviewBeforeEdit('set-narration-start-to-current');
    moveNarrationWithCaptions(id, currentTimeRef.current);
  }, [pausePreviewBeforeEdit, moveNarrationWithCaptions]);

  const handleSetNarrationEndToCurrent = useCallback((id: string) => {
    pausePreviewBeforeEdit('set-narration-end-to-current');
    setNarrationEndTime(id, currentTimeRef.current);
  }, [pausePreviewBeforeEdit, setNarrationEndTime]);

  const handleSplitNarration = useCallback((id: string) => {
    pausePreviewBeforeEdit('split-narration');
    const knownIds = new Set(useAudioStore.getState().narrations.map((clip) => clip.id));
    splitNarration(id, currentTimeRef.current);
    const second = useAudioStore.getState().narrations.find((clip) => !knownIds.has(clip.id));
    if (second) useCaptionStore.getState().relinkNarrationCaptions(id, second.id, second.startTime);
  }, [pausePreviewBeforeEdit, splitNarration]);

  const handleRemoveNarration = useCallback((id: string) => {
    const captionState = useCaptionStore.getState();
    const linkedCount = captionState.captions.filter((caption) => caption.narrationId === id).length;
    const removesCaptions = linkedCount > 0 && !captionState.isLocked;
    if (removesCaptions && !window.confirm(
      `ナレーションと、声に合わせて付けたキャプション${linkedCount}枚を削除します。よろしいですか？\n\nキャプションだけ残したいときは、ナレーションをミュートしてください。`,
    )) return;
    pausePreviewBeforeEdit('remove-narration');
    removeNarration(id);
    if (removesCaptions) captionState.removeNarrationCaptions(id);
  }, [pausePreviewBeforeEdit, removeNarration]);

  // 音量はドラッグ中に連続発火するため一時停止しない（withoutPreviewPause の説明を参照）
  const handleUpdateNarrationVolume = useCallback((id: string, val: string) => {
    const numVal = parseFloat(val);
    if (isNaN(numVal)) return;
    clearGeneratedExport('edit:update-narration-volume');
    updateNarrationVolume(id, numVal);
  }, [clearGeneratedExport, updateNarrationVolume]);

  const handleToggleNarrationMute = useCallback((id: string) => {
    pausePreviewBeforeEdit('toggle-narration-mute');
    toggleNarrationMute(id);
  }, [pausePreviewBeforeEdit, toggleNarrationMute]);

  // トリムはドラッグ中に連続発火するため一時停止しない（withoutPreviewPause の説明を参照）
  const handleUpdateNarrationTrimStart = useCallback((id: string, val: string) => {
    const numVal = parseFloat(val);
    if (isNaN(numVal)) return;
    clearGeneratedExport('edit:update-narration-trim-start');
    updateNarrationTrim(id, 'start', numVal);
  }, [clearGeneratedExport, updateNarrationTrim]);

  const handleUpdateNarrationTrimEnd = useCallback((id: string, val: string) => {
    const numVal = parseFloat(val);
    if (isNaN(numVal)) return;
    clearGeneratedExport('edit:update-narration-trim-end');
    updateNarrationTrim(id, 'end', numVal);
  }, [clearGeneratedExport, updateNarrationTrim]);

  const saveNarrationAudioBlob = useCallback(async (params: {
    blob: Blob;
    filename: string;
    mimeType: string;
    suppressAlert?: boolean;
  }) => {
    const preparedBlob = await ensureWavTrailingSilence(params.blob, {
      filename: params.filename,
      mimeType: params.mimeType,
    });
    const effectiveMimeType = preparedBlob.type || params.mimeType || 'audio/wav';
    const result = await saveBlobWithClientFileStrategy({
      blob: preparedBlob,
      descriptor: {
        filename: params.filename,
        mimeType: effectiveMimeType,
        description: '音声ファイル',
      },
      supportsShowSaveFilePicker,
    });

    if (result.strategy === 'file-picker') {
      if (!params.suppressAlert) {
        window.alert('音声の保存が完了しました。');
      }
      showToast('音声の保存が完了しました');
      return;
    }

    if (!params.suppressAlert) {
      window.alert('音声の保存を開始しました。完了はブラウザの通知をご確認ください。');
    }
    showToast('音声の保存を開始しました。完了はブラウザの通知をご確認ください。', 5000);
  }, [showToast, supportsShowSaveFilePicker]);

  const handleSaveNarration = useCallback(async (id: string) => {
    const clip = narrations.find((item) => item.id === id);
    if (!clip) return;

    const sourceUrl = clip.blobUrl || clip.url;
    if (!(clip.file instanceof File) && !sourceUrl) {
      showToast('保存できる音声が見つかりませんでした');
      return;
    }

    const rawName = clip.file instanceof File ? clip.file.name : clip.file.name;
    const filename = preserveOriginalFileName(rawName, 'narration.wav');

    const inferredMimeType = clip.file instanceof File && clip.file.type
      ? clip.file.type
      : 'audio/wav';
    try {
      let sourceBlob: Blob;
      if (clip.file instanceof File) {
        sourceBlob = clip.file;
      } else {
        const response = await fetch(sourceUrl);
        if (!response.ok) {
          throw new Error(`download source unavailable: ${response.status}`);
        }
        sourceBlob = await response.blob();
      }
      await saveNarrationAudioBlob({
        blob: sourceBlob,
        filename,
        mimeType: inferredMimeType,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        showToast('音声の保存をキャンセルしました');
        return;
      }
      setError('音声の保存に失敗しました');
    }
  }, [narrations, saveNarrationAudioBlob, setError, showToast]);

  const handleSaveAiTake = useCallback(async (takeId: string) => {
    const target = aiNarrationTakesRef.current.find((item) => item.id === takeId);
    if (!target) return;
    try {
      await saveNarrationAudioBlob({
        blob: target.blob,
        filename: target.downloadFileName,
        mimeType: 'audio/wav',
        suppressAlert: true,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        showToast('音声の保存をキャンセルしました');
        return;
      }
      setError('音声の保存に失敗しました');
    }
  }, [saveNarrationAudioBlob, setError, showToast]);

  const handleCloseAiModal = useCallback(() => {
    aiSpeechSessionIdRef.current += 1;
    cancelAiScript();
    setAiSpeechError(null);
    discardAiNarrationTakes();
    setAiTakeGenerationProgress(null);
    setAiTakePartialFailureNotice('');
    setEditingNarrationId(null);
    closeAiModal();
  }, [cancelAiScript, closeAiModal, discardAiNarrationTakes]);

  const pausePreviewBeforeHeaderModal = useCallback(() => {
    pausePreviewBeforeEdit('open-header-modal');
  }, [pausePreviewBeforeEdit]);

  const launchAddAiNarration = useCallback(() => {
    if (offlineMode) return;
    pausePreviewBeforeEdit('add-ai-narration');
    discardAiNarrationTakes();
    setAiTakePartialFailureNotice('');
    cancelAiScript();
    setAiSpeechError(null);
    setEditingNarrationId(null);
    setAiScript('');
    setAiPrompt('');
    setAiPromptDetail('');
    setAiScriptSeconds(DEFAULT_SCRIPT_SECONDS);
    setAiSecondVoice('');
    setAiSecondDelivery(DEFAULT_NARRATION_DELIVERY);
    setAiVoiceStyle('');
    setAiNarrationScene('');
    setAiTtsEngine(DEFAULT_NARRATION_TTS_ENGINE);
    openAiModal();
  }, [offlineMode, openAiModal, pausePreviewBeforeEdit, cancelAiScript, discardAiNarrationTakes, setAiNarrationScene, setAiPrompt, setAiPromptDetail, setAiScript, setAiSecondVoice, setAiSecondDelivery, setAiTtsEngine, setAiVoiceStyle]);

  const launchEditAiNarration = useCallback((id: string) => {
    if (offlineMode) return;
    const target = narrations.find((clip) => clip.id === id);
    if (!target || !target.isAiEditable) return;
    const currentScript = target.aiScript ?? '';
    // 原稿を作ったときの入力を戻し、少し直して作り直せるようにする
    const scriptPrompt = target.aiScriptPrompt;
    pausePreviewBeforeEdit('edit-ai-narration');
    discardAiNarrationTakes();
    setAiTakePartialFailureNotice('');
    cancelAiScript();
    setAiSpeechError(null);
    setEditingNarrationId(id);
    setAiPrompt(scriptPrompt?.theme ?? '');
    setAiPromptDetail(scriptPrompt?.detail ?? '');
    setAiScript(currentScript);
    setAiScriptStyle(scriptPrompt?.style ?? 'standard');
    setAiScriptSeconds(scriptPrompt?.seconds ?? snapScriptSeconds(estimateNarrationSeconds(currentScript)));
    setAiVoice(target.aiVoice ?? 'Aoede');
    setAiSecondVoice(target.aiSecondVoice ?? '');
    setAiVoiceStyle(target.aiVoiceStyle ?? '');
    setAiNarrationScene(target.aiNarrationScene ?? '');
    setAiTtsEngine(normalizeNarrationTtsEngine(target.aiTtsEngine));
    setAiTtsTone(target.aiTtsTone ?? 'natural');
    setAiTtsPace(target.aiTtsPace ?? 'normal');
    setAiTtsStyleDetail(target.aiTtsStyleDetail ?? '');
    // 話し方が 2 人共通だった頃の掛け合いは、同じ話し方を A と B の両方に入れて開く
    setAiSecondDelivery(target.aiSecondDelivery ?? (target.aiSecondVoice
      ? { tone: target.aiTtsTone ?? 'natural', pace: target.aiTtsPace ?? 'normal', styleDetail: target.aiTtsStyleDetail ?? '' }
      : DEFAULT_NARRATION_DELIVERY));
    openAiModal();
  }, [narrations, offlineMode, openAiModal, pausePreviewBeforeEdit, cancelAiScript, discardAiNarrationTakes, setAiNarrationScene, setAiPrompt, setAiPromptDetail, setAiScript, setAiVoice, setAiSecondVoice, setAiSecondDelivery, setAiVoiceStyle, setAiTtsEngine, setAiTtsTone, setAiTtsPace, setAiTtsStyleDetail]);

  const handleAddAiNarration = useCallback(() => {
    if (offlineMode) return;
    if (!hasAcknowledgedAiExternalNotice()) {
      pausePreviewBeforeEdit('add-ai-narration');
      setPendingAiStudioLaunch({ kind: 'add' });
      return;
    }
    launchAddAiNarration();
  }, [offlineMode, pausePreviewBeforeEdit, launchAddAiNarration]);

  const handleEditAiNarration = useCallback((id: string) => {
    if (offlineMode) return;
    const target = narrations.find((clip) => clip.id === id);
    if (!target || !target.isAiEditable) return;
    if (!hasAcknowledgedAiExternalNotice()) {
      pausePreviewBeforeEdit('edit-ai-narration');
      setPendingAiStudioLaunch({ kind: 'edit', id });
      return;
    }
    launchEditAiNarration(id);
  }, [narrations, offlineMode, pausePreviewBeforeEdit, launchEditAiNarration]);

  const handleConfirmAiExternalNotice = useCallback(() => {
    const pending = pendingAiStudioLaunch;
    saveAiExternalNoticeAcknowledged();
    setPendingAiStudioLaunch(null);
    if (!pending || offlineMode) return;
    if (pending.kind === 'add') {
      launchAddAiNarration();
    } else {
      launchEditAiNarration(pending.id);
    }
  }, [pendingAiStudioLaunch, offlineMode, launchAddAiNarration, launchEditAiNarration]);

  const handleCancelAiExternalNotice = useCallback(() => {
    setPendingAiStudioLaunch(null);
  }, []);

  const handleOpenSettingsModal = useCallback(() => {
    pausePreviewBeforeHeaderModal();
    setShowSettings(true);
  }, [pausePreviewBeforeHeaderModal]);

  const handleOpenProjectManagerModal = useCallback(() => {
    pausePreviewBeforeHeaderModal();
    setShowProjectManager(true);
  }, [pausePreviewBeforeHeaderModal]);

  const handleOpenAppHelpModal = useCallback(() => {
    pausePreviewBeforeHeaderModal();
    setActiveHelpSection('app');
  }, [pausePreviewBeforeHeaderModal]);

  const hasClearableProjectContent = useMemo(
    () => (
      mediaItems.length > 0
      || Boolean(bgm)
      || bgmClips.length > 0
      || narrations.length > 0
      || captions.length > 0
      || Boolean(watermarkOverlay.file)
      || Boolean(endrollOverlay.file)
      || Boolean(videoTitle.text.trim())
      || bulkVideoMuted
      || bulkVideoVolumeEnabled
      || videoAudioNormalizeEnabled
      || bulkVideoVolume !== 1
      || videoAudioNormalizeMode !== 'mean'
      || bulkColorEnabled
      || Boolean(bulkColorAdjust)
      || bulkBgmMuted
      || bulkBgmVolumeEnabled
      || bgmAudioNormalizeEnabled
      || bulkBgmVolume !== 1
      || bgmAudioNormalizeMode !== 'mean'
      || bulkNarrationMuted
      || bulkNarrationVolumeEnabled
      || narrationAudioNormalizeEnabled
      || bulkNarrationVolume !== 1
      || narrationAudioNormalizeMode !== 'mean'
      || !isDefaultBulkAudioEffect(bulkVideoAudioEffect)
      || !isDefaultBulkAudioEffect(bulkBgmAudioEffect)
      || !isDefaultBulkAudioEffect(bulkNarrationAudioEffect)
    ),
    [
      mediaItems.length,
      bgm,
      bgmClips.length,
      narrations.length,
      captions.length,
      watermarkOverlay.file,
      endrollOverlay.file,
      videoTitle.text,
      bulkVideoMuted,
      bulkVideoVolumeEnabled,
      videoAudioNormalizeEnabled,
      bulkVideoVolume,
      videoAudioNormalizeMode,
      bulkColorEnabled,
      bulkColorAdjust,
      bulkBgmMuted,
      bulkBgmVolumeEnabled,
      bgmAudioNormalizeEnabled,
      bulkBgmVolume,
      bgmAudioNormalizeMode,
      bulkNarrationMuted,
      bulkNarrationVolumeEnabled,
      narrationAudioNormalizeEnabled,
      bulkNarrationVolume,
      narrationAudioNormalizeMode,
      bulkVideoAudioEffect,
      bulkBgmAudioEffect,
      bulkNarrationAudioEffect,
    ],
  );

  // --- 全クリア処理 ---
  // 目的: 全てのメディア・オーディオ・キャプション・ウォーターマークと
  //       動画/BGM/ナレーションの一括音設定を削除し初期状態に戻す
  const handleClearAll = useCallback(() => {
    const mediaState = useMediaStore.getState();
    const audioState = useAudioStore.getState();
    const hasBulkVideoAudio = mediaState.bulkVideoMuted
      || mediaState.bulkVideoVolumeEnabled
      || mediaState.videoAudioNormalizeEnabled
      || mediaState.bulkVideoVolume !== 1
      || mediaState.videoAudioNormalizeMode !== 'mean'
      || !isDefaultBulkAudioEffect(mediaState.bulkVideoAudioEffect);
    const hasBulkColor = mediaState.bulkColorEnabled || Boolean(mediaState.bulkColorAdjust);
    const hasBulkBgmAudio = audioState.bulkBgmMuted
      || audioState.bulkBgmVolumeEnabled
      || audioState.bgmAudioNormalizeEnabled
      || audioState.bulkBgmVolume !== 1
      || audioState.bgmAudioNormalizeMode !== 'mean'
      || !isDefaultBulkAudioEffect(audioState.bulkBgmAudioEffect);
    const hasBulkNarrationAudio = audioState.bulkNarrationMuted
      || audioState.bulkNarrationVolumeEnabled
      || audioState.narrationAudioNormalizeEnabled
      || audioState.bulkNarrationVolume !== 1
      || audioState.narrationAudioNormalizeMode !== 'mean'
      || !isDefaultBulkAudioEffect(audioState.bulkNarrationAudioEffect);

    if (
      mediaItems.length === 0
      && !bgm
      && bgmClips.length === 0
      && narrations.length === 0
      && captions.length === 0
      && !watermarkOverlay.file
      && !endrollOverlay.file
      && !videoTitle.text.trim()
      && !hasBulkVideoAudio
      && !hasBulkColor
      && !hasBulkBgmAudio
      && !hasBulkNarrationAudio
    ) return;

    // 確認ダイアログを表示
    const confirmed = window.confirm(
      '現在編集中の内容（動画・画像、BGM、ナレーション、キャプション、タイトル・ロゴ、各種一括設定）をすべてクリアして初期状態に戻します。\n\n※保存済みのプロジェクトデータは削除されません。\n\nよろしいですか？',
    );
    if (!confirmed) return;

    projectPosterCaptureGenerationRef.current += 1;
    stopAll();
    pause();
    setProcessing(false);
    Object.values(sourceNodesRef.current).forEach((n) => {
      releaseLiveAudioEffect(n);
      try {
        n.disconnect();
      } catch (e) {
        /* ignore */
      }
    });
    Object.values(gainNodesRef.current).forEach((n) => {
      try {
        n.disconnect();
      } catch (e) {
        /* ignore */
      }
    });
    sourceNodesRef.current = {};
    gainNodesRef.current = {};
    sourceElementsRef.current = {};
    Object.values(pendingAudioDetachTimersRef.current).forEach((timer) => clearTimeout(timer));
    pendingAudioDetachTimersRef.current = {};

    mediaItemsRef.current = [];
    mediaElementsRef.current = {};
    bgmRef.current = null;
    narrationsRef.current = [];

    // Zustand stores clear
    clearAllMedia();
    resetBulkVideoAudioSettings();
    resetBulkColor();
    reconcileProjectPosterAspectRatio(aspectRatio, 0);
    clearAllAudio();
    resetBulkAudioSettings();
    resetCaptions();
    resetWatermark();
    resetUI();
    // 書き出しフレームレートは作品ごとの設定。初期状態（30fps）へ戻す
    useCanvasStore.getState().setExportFrameRate(DEFAULT_EXPORT_FRAME_RATE);
    useCanvasStore.getState().setExportFrameInterpolation(DEFAULT_EXPORT_FRAME_INTERPOLATION);
    setReloadKey(0);

    if (canvasRef.current) {
      const ctx = canvasRef.current.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      }
    }
  }, [
    mediaItems,
    bgm,
    bgmClips,
    narrations,
    captions,
    watermarkOverlay.file,
    endrollOverlay.file,
    videoTitle.text,
    stopAll,
    clearAllMedia,
    resetBulkVideoAudioSettings,
    resetBulkColor,
    reconcileProjectPosterAspectRatio,
    aspectRatio,
    clearAllAudio,
    resetBulkAudioSettings,
    resetCaptions,
    resetWatermark,
    resetUI,
  ]);

  const {
    handleSeekStart: handleLiveSeekStart,
    handleSeekChange: handleLiveSeekChange,
    handleSeekEnd: handleLiveSeekEnd,
  } = previewRuntime.usePreviewSeekController({
    mediaItemsRef,
    zoomEndpointPreviewRef,
    mediaElementsRef,
    sourceNodesRef,
    gainNodesRef,
    audioCtxRef,
    totalDurationRef,
    currentTimeRef,
    activeVideoIdRef,
    isPlayingRef,
    isSeekingRef,
    wasPlayingBeforeSeekRef,
    seekingVideosRef,
    startTimeRef,
    reqIdRef,
    loopIdRef,
    playbackTimeoutRef,
    lastSeekTimeRef,
    pendingSeekRef,
    pendingSeekTimeoutRef,
    seekSettleGenerationRef,
    previewPlaybackAttemptRef,
    pendingPausedSeekWaitRef,
    handleSeekEndCallbackRef,
    renderPausedPreviewFrameAtTimeRef,
    cancelSeekPlaybackPrepareRef,
    isSeekPlaybackPreparingRef,
    endFinalizedRef,
    previewPlatformPolicy,
    setCurrentTime,
    attachGlobalSeekEndListeners,
    detachGlobalSeekEndListeners,
    cancelPendingSeekPlaybackPrepare,
    cancelPendingPausedSeekWait,
    renderFrame,
    loop,
    resetInactiveVideos,
    preparePreviewAudioNodesForTime,
    primePreviewAudioOnlyTracksAtTime,
  });

  const shouldHandleSeekWithPreviewCache = useCallback(() => {
    return previewCacheStatusRef.current === 'ready'
      && useAndroidPreviewCacheForPlayback
      && !!previewCacheEntryRef.current
      && !!previewCacheVideoRef.current;
  }, [useAndroidPreviewCacheForPlayback]);

  const handleSeekStart = useCallback(() => {
    clearZoomEndpointPreview();
    if (!shouldHandleSeekWithPreviewCache()) {
      handleLiveSeekStart();
      // iOS Safari: シーク操作で再生を止め、自動再開せず手動で再開する仕様にする。
      // handleLiveSeekStart() は再生中だった場合に wasPlayingBeforeSeekRef を立てつつ
      // メディアを pause する。
      if (platformCapabilities.isIosSafari) {
        if (wasPlayingBeforeSeekRef.current) {
          // UI の再生状態も一時停止へ揃える（再生/一時停止ボタンを「再生(▶)」表示にする）。
          pause();
        }
        // controller の自動再開分岐 (handleSeekEnd 内 wasPlaying 判定) を無効化する。
        // これにより slider 由来の seek end も、window グローバル seek end リスナー
        // (handleSeekEndCallbackRef 経由で controller の handleSeekEnd を直接呼ぶ) も、
        // どちらの経路でも再開せず一時停止フレーム描画へ落ちる。
        wasPlayingBeforeSeekRef.current = false;
      }
      return;
    }

    const previewCacheVideo = previewCacheVideoRef.current;
    if (!previewCacheVideo) {
      handleLiveSeekStart();
      return;
    }

    wasPlayingBeforeSeekRef.current = isPlayingRef.current;
    isSeekingRef.current = true;
    previewCachePlaybackActiveRef.current = false;

    if (reqIdRef.current !== null) {
      cancelAnimationFrame(reqIdRef.current);
      reqIdRef.current = null;
    }

    try {
      previewCacheVideo.pause();
    } catch {
      /* ignore */
    }
  }, [clearZoomEndpointPreview, handleLiveSeekStart, isPlayingRef, pause, platformCapabilities.isIosSafari, shouldHandleSeekWithPreviewCache, wasPlayingBeforeSeekRef]);

  const handleSeekChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    if (!shouldHandleSeekWithPreviewCache()) {
      handleLiveSeekChange(event);
      return;
    }

    const previewCacheVideo = previewCacheVideoRef.current;
    if (!previewCacheVideo) {
      handleLiveSeekChange(event);
      return;
    }

    const time = Math.max(0, Math.min(parseFloat(event.target.value), totalDurationRef.current));
    currentTimeRef.current = time;
    setCurrentTime(time);

    try {
      if (Math.abs(previewCacheVideo.currentTime - time) > 0.01) {
        previewCacheVideo.currentTime = time;
      }
    } catch {
      /* ignore */
    }

    renderFrame(time, false);
  }, [handleLiveSeekChange, renderFrame, setCurrentTime, shouldHandleSeekWithPreviewCache, totalDurationRef]);

  const handleSeekEnd = useCallback(() => {
    if (!shouldHandleSeekWithPreviewCache()) {
      handleLiveSeekEnd();
      return;
    }

    const previewCacheVideo = previewCacheVideoRef.current;
    if (!previewCacheVideo) {
      handleLiveSeekEnd();
      return;
    }

    const targetTime = Math.max(0, Math.min(currentTimeRef.current, totalDurationRef.current));
    isSeekingRef.current = false;

    try {
      if (Math.abs(previewCacheVideo.currentTime - targetTime) > 0.01) {
        previewCacheVideo.currentTime = targetTime;
      }
    } catch {
      /* ignore */
    }

    if (wasPlayingBeforeSeekRef.current) {
      wasPlayingBeforeSeekRef.current = false;
      previewCachePlaybackActiveRef.current = true;
      startTimeRef.current = performance.now() - targetTime * 1000;
      isPlayingRef.current = true;
      void previewCacheVideo.play().then(() => {
        loop(false, loopIdRef.current);
      }).catch(() => {
        previewCachePlaybackActiveRef.current = false;
        renderFrame(targetTime, false);
      });
      return;
    }

    wasPlayingBeforeSeekRef.current = false;
    previewCachePlaybackActiveRef.current = false;
    renderFrame(targetTime, false);
  }, [handleLiveSeekEnd, isPlayingRef, loop, renderFrame, shouldHandleSeekWithPreviewCache, totalDurationRef]);

  // --- 再生/一時停止トグル ---
  // 目的: 再生中なら停止、停止中なら再生を開始
  // 注意: 200msのデバウンスで連続クリックを防止
  const togglePlay = useCallback(() => {
    // デバウンス: 200ms以内の連続クリックを無視
    const now = Date.now();
    if (now - lastToggleTimeRef.current < 200) {
      return;
    }
    lastToggleTimeRef.current = now;
    clearZoomEndpointPreview();

    // 再生/一時停止どちら側でも、生成済み export は古い成果物として破棄する
    clearGeneratedExport('play-toggle');

    if (isPlaying) {
      stopAll();
      pause();
      // 再生中の映像はタイムライン時計からわずかに遅れていることがある。停止した絵を
      // 時計（シークバー・キャプション判定・カードの位置反映）と同じ時刻へ合わせ直し、
      // 「停止して見た絵」と「同じ時刻へシークした絵」を一致させる。
      if (!platformCapabilities.isIosSafari) {
        renderPausedPreviewFrameAtTimeRef.current(currentTimeRef.current);
      }
    } else {
      let startT = currentTime;
      if (startT >= totalDuration - 0.1 || startT < 0) startT = 0;
      startEngine(startT, false);
    }
  }, [clearZoomEndpointPreview, clearGeneratedExport, isPlaying, currentTime, totalDuration, stopAll, pause, startEngine, platformCapabilities.isIosSafari]);

  // --- 絶対時刻シーク ---
  // 目的: 波形タップや無音区間ジャンプ（Issue #217）から、シークバーと同じ経路で
  //       プレビュー位置を動かす。シークバー・波形・時刻表示がすべて同じ位置になる。
  const handleSeekToTime = useCallback((time: number, zoomPreview?: MediaZoomEndpointPreview) => {
    const target = Math.max(0, Math.min(totalDurationRef.current, time));
    handleSeekStart();
    if (zoomPreview) {
      zoomEndpointPreviewRef.current = zoomPreview;
      setZoomEndpointPreview(zoomPreview);
      // 倍率の確認操作では、シーク前の再生状態にかかわらず停止を保つ。
      wasPlayingBeforeSeekRef.current = false;
    }
    handleSeekChange({ target: { value: String(target) } } as React.ChangeEvent<HTMLInputElement>);
    handleSeekEnd();
  }, [handleSeekChange, handleSeekEnd, handleSeekStart]);

  // 背景音の除去のグラフのタップで、プレビューをその位置へ動かす（波形タップと同じ絶対時刻シーク）。書き出し中は動かさない
  const handleSeekFromClipCard = useCallback((time: number) => {
    if (isProcessing) return;
    handleSeekToTime(time);
  }, [isProcessing, handleSeekToTime]);

  const handlePreviewMediaZoomEndpoint = useCallback((id: string, endpoint: 'start' | 'end') => {
    const latest = useMediaStore.getState();
    const selection = { id, endpoint };
    const preview = resolveMediaZoomEndpointPreview(latest.mediaItems, selection);
    if (!preview) return;
    const item = latest.mediaItems[preview.index];
    const range = mediaTimelineRanges[id];
    if (isProcessing || latest.isClipsLocked || !item || item.isLocked || !range) return;
    pausePreviewBeforeEdit('preview-zoom-endpoint');
    mediaItemsRef.current = latest.mediaItems;
    const target = range.start + preview.localTime;
    const previous = zoomEndpointPreviewRef.current;
    if (previous?.id === id && previous.endpoint === endpoint && Math.abs(currentTimeRef.current - target) < 0.0005) {
      renderFrame(target, false);
      return;
    }
    handleSeekToTime(target, selection);
  }, [isProcessing, mediaTimelineRanges, pausePreviewBeforeEdit, handleSeekToTime, renderFrame]);

  // 位置・サイズの拡大率は、プレビュー中のカードなら現在位置のまま描き直す（停止中再描画キー）。
  // 別カード・エンドロールを表示中、または別カードの端点確認中だけ、対象カードの先頭を確認する。
  const handlePreviewMediaScale = useCallback((id: string) => {
    const endpointPreview = zoomEndpointPreviewRef.current;
    if (endpointPreview) {
      if (endpointPreview.id === id) return;
    } else {
      const time = currentTimeRef.current;
      const range = mediaTimelineRanges[id];
      const isInEndroll = endrollDuration > 0 && time >= clipsDuration;
      const isShowingClip = !!range && !isInEndroll && (
        (time >= range.start && time < range.end)
        || resolveFocusedClipId(useMediaStore.getState().mediaItems, time) === id
      );
      if (isShowingClip) return;
    }
    handlePreviewMediaZoomEndpoint(id, 'start');
  }, [clipsDuration, endrollDuration, mediaTimelineRanges, handlePreviewMediaZoomEndpoint]);

  // --- タイミング打ち／ミニプレビュー共通の相対シーク ---
  // UI に間引いて公開する時刻ではなく、再生時計の最新値を基準にする。
  const handleStampSeekBy = useCallback((deltaSec: number) => {
    handleSeekToTime(currentTimeRef.current + deltaSec);
  }, [handleSeekToTime]);

  // タイミング打ち・キャプションカードの位置反映は間引き前の再生時計を使う（UI の currentTime は最大 50ms 古い）。
  const getLivePlaybackTime = useCallback(() => currentTimeRef.current, []);

  const handleDismissFloatingPreview = useCallback(() => {
    if (isProcessing) return;
    if (isPlayingRef.current || isSeekingRef.current || isSeekPlaybackPreparingRef.current) {
      stopAll();
      pause();
    }
  }, [isProcessing, isPlayingRef, stopAll, pause]);

  // --- 無音区間ナビゲーション（Issue #217） ---
  // プレビューの波形とキャプションのタイミング打ちバーが同じ検出結果を使うよう、
  // 波形フックはここで 1 度だけ呼び、結果を両方へ配る。
  const supportsTimelineWaveform = !platformCapabilities.isIosSafari;
  const timelineWaveform = useTimelineWaveform(
    pipelineNarrations,
    mediaItems,
    totalDuration,
    supportsTimelineWaveform && mediaItems.length > 0,
  );

  // 音割れの自動調整（ボタンを押したときだけ）。音割れしている区間で鳴っている素材を、
  // 音割れしないぎりぎりの音量まで下げる（重なる素材は同じ割合でバランスを保つ）。
  // ロック中の素材は変えない。AI は使わない。
  const handleFixClipping = useCallback(() => {
    const resolve = timelineWaveform.resolveClippingFix;
    if (!resolve) return;
    const media = useMediaStore.getState();
    const audio = useAudioStore.getState();
    const fixedIds = new Set<string>();
    for (const item of media.mediaItems) {
      if (media.isClipsLocked || item.isLocked) fixedIds.add(item.id);
    }
    if (audio.isBgmLocked) audio.bgmClips.forEach((clip) => fixedIds.add(clip.id));
    if (audio.isNarrationLocked) audio.narrations.forEach((clip) => fixedIds.add(clip.id));

    const scales = resolve(fixedIds);
    if (scales.length === 0) {
      showToast(fixedIds.size > 0
        ? '自動で下げられる素材がありません（ロック中の素材は調整しません）'
        : '音割れは見つかりませんでした');
      return;
    }
    const plan = planClippingFixUpdates({
      scales,
      videos: media.mediaItems,
      bgms: audio.bgmClips,
      narrations: audio.narrations,
      bulk: {
        video: {
          enabled: media.bulkVideoVolumeEnabled,
          volume: media.bulkVideoVolume,
          hasLockedVideo: media.mediaItems.some((item) => item.type === 'video' && item.isLocked),
        },
        bgm: {
          enabled: audio.bulkBgmVolumeEnabled,
          volume: audio.bulkBgmVolume,
        },
        narration: {
          enabled: audio.bulkNarrationVolumeEnabled,
          volume: audio.bulkNarrationVolume,
        },
      },
    });
    for (const update of plan.bulkUpdates) {
      if (update.kind === 'video') {
        media.setBulkVideoVolume(update.to);
      } else if (update.kind === 'bgm') {
        audio.setBulkBgmVolume(update.to);
      } else {
        audio.setBulkNarrationVolume(update.to);
      }
    }
    for (const update of plan.itemUpdates) {
      if (update.kind === 'video') {
        media.updateVolume(update.id, update.to);
      } else if (update.kind === 'bgm') {
        audio.updateBgmClipVolume(update.id, update.to);
      } else {
        audio.updateNarrationVolume(update.id, update.to);
      }
    }
    useLogStore.getState().info('AUDIO', '音割れの自動調整', { changes: plan.changes });
    showToast(`音割れしないよう音量を下げました（${plan.changes.join('、')}）`, 6000);
  }, [timelineWaveform, showToast]);

  // 「音割れしない最大まで上げる」（種類ごと）。他の音はそのままに、その種類だけを同じ割合で
  // 音割れしないぎりぎり（自動調整と同じ基準）まで上げる。ロック中の素材は変えない。AI は使わない。
  const maximizeVolumeAvailable = supportsTimelineWaveform
    && timelineWaveform.status === 'ready'
    && !!timelineWaveform.resolveVolumeMaximize;
  const handleMaximizeVolume = useCallback((kind: 'video' | 'bgm' | 'narration') => {
    const resolve = timelineWaveform.resolveVolumeMaximize;
    if (!resolve || timelineWaveform.status !== 'ready') return;
    const media = useMediaStore.getState();
    const audio = useAudioStore.getState();
    const label = kind === 'video' ? '動画' : kind === 'bgm' ? 'BGM' : 'ナレーション';

    const fixedIds = new Set<string>();
    if (kind === 'video') {
      for (const item of media.mediaItems) {
        if (media.isClipsLocked || item.isLocked) fixedIds.add(item.id);
      }
    } else if (kind === 'bgm' && audio.isBgmLocked) {
      audio.bgmClips.forEach((clip) => fixedIds.add(clip.id));
    } else if (kind === 'narration' && audio.isNarrationLocked) {
      audio.narrations.forEach((clip) => fixedIds.add(clip.id));
    }

    const scale = resolve(kind, fixedIds);
    if (scale === null) {
      showToast(fixedIds.size > 0
        ? `${label}はロック中のため調整できません`
        : `音の出る${label}がありません（ミュート中・音声なしは対象外）`);
      return;
    }

    const items = kind === 'video'
      ? media.mediaItems
        .filter((item) => item.type === 'video')
        .map((item) => ({ id: item.id, volume: item.isMuted ? 0 : item.volume }))
      : (kind === 'bgm' ? audio.bgmClips : audio.narrations)
        .map((clip) => ({ id: clip.id, volume: clip.isMuted ? 0 : clip.volume }));
    const bulk = kind === 'video'
      ? {
        // ロック中の動画があると一括音量はロック中にも掛かるため、個別に変える（自動調整と同じ規則）
        enabled: media.bulkVideoVolumeEnabled
          && !media.mediaItems.some((item) => item.type === 'video' && item.isLocked),
        volume: media.bulkVideoVolume,
      }
      : kind === 'bgm'
        ? { enabled: audio.bulkBgmVolumeEnabled, volume: audio.bulkBgmVolume }
        : { enabled: audio.bulkNarrationVolumeEnabled, volume: audio.bulkNarrationVolume };

    const plan = planVolumeMaximizeUpdates({ label, scale, items, fixedIds, bulk });
    if (plan.changes.length === 0) {
      showToast(`${label}はすでに音割れしないぎりぎりの音量です`);
      return;
    }
    if (plan.bulkUpdate) {
      if (kind === 'video') media.setBulkVideoVolume(plan.bulkUpdate.to);
      else if (kind === 'bgm') audio.setBulkBgmVolume(plan.bulkUpdate.to);
      else audio.setBulkNarrationVolume(plan.bulkUpdate.to);
    }
    for (const update of plan.itemUpdates) {
      if (kind === 'video') media.updateVolume(update.id, update.to);
      else if (kind === 'bgm') audio.updateBgmClipVolume(update.id, update.to);
      else audio.updateNarrationVolume(update.id, update.to);
    }
    useLogStore.getState().info('AUDIO', '音割れしない最大まで音量を上げる', { kind, scale, changes: plan.changes });
    const verb = scale >= 1 ? '上げました' : '下げました（今の音量では音割れするため）';
    showToast(`音割れしないぎりぎりまで${verb}（${plan.changes.join('、')}）`, 6000);
  }, [timelineWaveform, showToast]);

  // 移動先には無音区間の開始・終了に加えて動画の先頭（0秒）・末尾も含まれる。
  // タイミング打ちの「読みやすい位置へ調整」ON 時は comfortable モードで余白付き位置へ飛ぶ。
  const handleSeekToSilenceBoundary = useCallback((
    direction: 'next' | 'prev',
    options?: { comfortAdjust?: boolean },
  ) => {
    const adjustMode = options?.comfortAdjust ? 'comfortable' : 'exact';
    const target = findAdjacentSilenceBoundary(
      timelineWaveform.silences,
      currentTimeRef.current,
      direction,
      totalDurationRef.current,
      0.05,
      adjustMode,
    );
    if (target === null) return;
    handleSeekToTime(target);
  }, [handleSeekToTime, timelineWaveform.silences]);

  // ボタンの活性判定（exact 基準）。タイミング打ち側は comfort 時に CaptionSection 内でも再評価する。
  const hasPrevSilenceBoundary =
    findAdjacentSilenceBoundary(timelineWaveform.silences, currentTime, 'prev', totalDuration) !== null;
  const hasNextSilenceBoundary =
    findAdjacentSilenceBoundary(timelineWaveform.silences, currentTime, 'next', totalDuration) !== null;

  // --- 停止ハンドラ ---
  // 目的: 再生を停止し、時刻を0にリセット（リソースのリロードは行わない）
  // 改善: 以前はhandleReloadResourcesを呼んでいたが、DOM破棄により動画切り替え時にクラッシュするため
  //       安全な停止・巻き戻し処理に変更
  const handleStop = useCallback(() => {
    // export 中の停止は「プレビューを 0 秒へ戻す」ではなく、中断要求と UI 復旧を優先する。
    // ただし共有 video を再生したまま残すと decoder が wedge し、次プレビューが壊れる（Issue #209）。
    // abort に加えて stopAll で media を止め、preview 側の post-export リセット対象フラグ経路へ乗せる。
    if (isProcessing) {
      // 停止ボタン押下は user cancel 扱いだが、download 導線を消したいだけなので追加エラーは出さず状態だけ静かに復旧する。
      stopWebCodecsExport({ silent: true, reason: 'user' });
      clearExportUiState();
      stopAll();
      pause();
      // export 中断後も共有 video の decoder wedge を避けるため remount（Issue #209）。
      // startEngine 側でも needsRemount なら待つが、スクラブ前に DOM を先に直す。
      void remountSharedPreviewMedia();
      return;
    }

    // 生成済み export がある場合だけ、停止後に共有 decoder も初回相当へ戻す。
    // 通常プレビューの停止では再利用キャッシュを維持し、停止→再生を重くしない。
    const shouldReleaseGeneratedExportMedia = Boolean(exportUrl);

    // 停止ボタン押下で生成済み export を古い成果物として破棄し、ダウンロードボタンを消す。
    clearGeneratedExport('stop-button');

    stopAll();
    pause();
    seekSettleGenerationRef.current += 1;
    cancelPendingSeekPlaybackPrepare();
    cancelPendingPausedSeekWait();
    detachGlobalSeekEndListeners();
    isSeekingRef.current = false;
    wasPlayingBeforeSeekRef.current = false;
    setExportPreparationStep(null);
    setCurrentTime(0);
    currentTimeRef.current = 0;
    endFinalizedRef.current = false;

    if (previewCacheStatusRef.current === 'ready' && previewCacheVideoRef.current) {
      try {
        previewCacheVideoRef.current.pause();
        previewCacheVideoRef.current.currentTime = 0;
      } catch {
        /* ignore */
      }
    }

    // [TV] 全メディアを安全に巻き戻し (DOM要素を維持したままリセット)
    // 各ビデオをtrimStart位置にリセット（0ではなく実際の開始位置へ）
    for (const item of mediaItemsRef.current) {
      const el = mediaElementsRef.current[item.id];
      if (el && el.tagName === 'VIDEO') {
        try {
          const videoEl = el as HTMLVideoElement;
          videoEl.pause();
          videoEl.currentTime = item.trimStart || 0;
        } catch (e) {
          /* ignore */
        }
      }
    }
    // BGM/ナレーションは0に戻す
    const audioTrackIds = [
      'bgm',
      ...narrationsRef.current.map((clip) => `narration:${clip.id}`),
    ];
    audioTrackIds.forEach((trackId) => {
      const el = mediaElementsRef.current[trackId];
      if (el && (el.tagName === 'AUDIO')) {
        try {
          const audioEl = el as HTMLAudioElement;
          audioEl.pause();
          audioEl.currentTime = 0;
        } catch (e) {
          /* ignore */
        }
      }
    });

    // 0秒時点を描画
    // 少し遅延させて確実にシーク反映させる
    renderPausedPreviewFrameAtTimeRef.current(0);

    if (shouldReleaseGeneratedExportMedia) {
      void remountSharedPreviewMedia().then((result) => {
        logInfo('RENDER', 'preview.postExport.mediaRemount', {
          result,
          phase: 'generated-export-stop',
        });
        if (result === 'ready') {
          renderPausedPreviewFrameAtTimeRef.current(0);
        }
      });
    }
  }, [
    clearGeneratedExport,
    clearExportUiState,
    exportUrl,
    isProcessing,
    logInfo,
    stopAll,
    stopWebCodecsExport,
    pause,
    remountSharedPreviewMedia,
    setProcessing,
    setPreviewPlaying,
    setLoading,
    setExportPreparationStep,
    setCurrentTime,
    cancelPendingPausedSeekWait,
    cancelPendingSeekPlaybackPrepare,
    detachGlobalSeekEndListeners,
    previewCacheVideoRef,
  ]);

  // 端点確認中は背景撮影が待機するため、位置などの調整もここで明示的に描き直す。
  // 確認中のカード・時刻・倍率は保持し、背景撮影の再開や再シークに頼らない。
  const mediaTransformPreviewKey = `${mediaItems
    .map((item) => `${item.id}:${item.scale}:${item.positionX}:${item.positionY}:${item.rotation ?? ''}:${item.blur ?? ''}:${item.zoomDirection ?? ''}:${item.zoomAmount ?? ''}:${item.zoomStartScale ?? ''}:${item.zoomEndScale ?? ''}:${item.panEndPositionX ?? ''}:${item.panEndPositionY ?? ''}:${buildMediaStretchKey(item)}:${buildMediaColorKey(item)}`)
    .join('|')}|gcolor:${globalColorPreviewKey}|canvas:${canvasWidth}x${canvasHeight}:${aspectRatio}`;

  // --- キャプション・ロゴ変更時のプレビュー再描画 ---
  // キャプション／ウォーターマーク／エンドロールはプレビュー canvas へ焼き込まれるため、
  // 削除・編集しても再描画が走らないと「消したはずの文字が残る」「調整が反映されない」。
  // 停止中は自動で描き直す契機が無いので、ここで明示的に現在位置を描き直す。
  // （同時に、ミニプレビューが使う「キャプション抜きスナップショット」も更新される）
  //
  // ウォーターマーク・エンドロールの各パラメータ（位置・倍率・透過度・回転・マスク・
  // フェード・背景色など）もこの依存に含めること。含めないとスライダーを動かしても
  // 画が変わらず、シークバーを触るまで反映されない。
  useEffect(() => {
    if (isPlayingRef.current || isProcessing) return;
    const id = requestAnimationFrame(() => {
      // 表示位置の video が背景撮影からの戻りでシーク中なら、ここでは描かない
      // （黒が一瞬挟まる）。シーク完了時の handleSeeked が最新の設定で描き直す。
      if (isDisplayVideoSeekingWhileStopped()) return;
      renderFrame(currentTimeRef.current, false);
    });
    return () => cancelAnimationFrame(id);
  }, [
    isDisplayVideoSeekingWhileStopped,
    captions,
    captionSettings,
    previewCaptionIds,
    stampHoldOpenCaptionId,
    videoTitle,
    watermarkOverlay,
    endrollOverlay,
    mediaTransformPreviewKey,
    zoomEndpointPreview,
    isProcessing,
    renderFrame,
  ]);

  // 動画がすべて 60fps 相当なら書き出しも 60fps にする。30fps などと混ざるときは変えず、オプション内で案内する
  const sourceFrameRateKind = useAutoExportFrameRate({
    mediaItems,
    enabled: uiCapabilities.supportsExportFrameRateSelection,
    restoreEpoch: clipListRestoreEpoch,
    onAutoEnabled: () => showToast(
      '60fps の動画に合わせて、書き出しを 60fps にしました（時間は約2倍）。動画出力オプションで変えられます。',
      6000,
    ),
  });

  // Issue #114: 書き出しオプション（セッション中のみ。プロジェクト保存対象外）
  const [exportOutputOptions, setExportOutputOptions] = useState<ExportOutputOptions>(
    () => ({ ...DEFAULT_EXPORT_OUTPUT_OPTIONS }),
  );
  const supportsCaptionLayerExport = appFlavor === 'standard';

  useEffect(() => {
    if (captions.length > 0 || exportUrl || isProcessing) return;
    setExportOutputOptions((current) => (
      current.contentMode === 'caption-layer'
        ? { ...current, contentMode: 'composite' }
        : current
    ));
  }, [captions.length, exportUrl, isProcessing]);

  const downloadSubtitleFiles = useCallback(async () => {
    if (captions.length === 0) {
      showToast('書き出すキャプションがありません');
      return;
    }
    const timestampMs = Date.now();
    const formats = exportOutputOptions.subtitleFormats.length > 0
      ? exportOutputOptions.subtitleFormats
      : (['srt', 'vtt'] as const);
    try {
      for (const format of formats) {
        const content = buildSubtitleFileContent(captions, format);
        const blob = new Blob([content], { type: `${subtitleMimeType(format)};charset=utf-8` });
        await saveBlobWithClientFileStrategy({
          blob,
          descriptor: {
            filename: buildCaptionSubtitleFileName(format, timestampMs),
            mimeType: subtitleMimeType(format),
            description: format === 'srt' ? 'SubRip 字幕' : 'WebVTT 字幕',
          },
          supportsShowSaveFilePicker,
        });
      }
      showToast('字幕ファイルを保存しました');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        showToast('字幕の保存をキャンセルしました');
        return;
      }
      setError('字幕ファイルの保存に失敗しました');
    }
  }, [
    captions,
    exportOutputOptions.subtitleFormats,
    setError,
    showToast,
    supportsShowSaveFilePicker,
  ]);

  // --- エクスポート開始ハンドラ ---
  // 目的: 動画ファイルとして書き出しを開始
  // Issue #114: キャプションのみは startEngine を使わずオフライン encode 経路へ
  const handleExport = useCallback(() => {
    exportCompletedRef.current = false;
    exportFinalizingUiRef.current = false;
    exportFinalizeWarningShownRef.current = false;

    const options = normalizeExportOutputOptions(exportOutputOptions);
    if (
      supportsCaptionLayerExport
      && options.contentMode === 'caption-layer'
    ) {
      if (mediaItems.length === 0) {
        showToast('書き出すタイムラインがありません');
        return;
      }
      if (captions.length === 0) {
        showToast('キャプションを1件以上追加してください');
        return;
      }
      const hasCaptionContent =
        (captionSettings.enabled && captions.length > 0)
        || (videoTitle.enabled && videoTitle.text.trim().length > 0);
      if (!hasCaptionContent) {
        showToast('表示できるキャプションまたは動画タイトルがありません');
        return;
      }

      // 再生中なら止めてからオフライン書き出しへ
      if (isPlayingRef.current) {
        stopAll();
        pause();
      }

      setProcessing(true);
      setExportPreparationStep(1);
      clearExport();

      const { exportWidth, exportHeight } = useCanvasStore.getState();
      startWebCodecsExport(
        canvasRef,
        masterDestRef,
        (url, ext) => {
          setExportUrl(url);
          setExportExt(ext as 'mp4' | 'webm');
          setProcessing(false);
          setLoading(false);
          setExportPreparationStep(null);
          exportCompletedRef.current = true;
          showToast(
            options.includeSubtitles && captions.length > 0
              ? 'キャプション動画を作成しました。ダウンロード後に字幕ファイルも保存できます'
              : 'キャプション動画を作成しました',
          );
        },
        (message) => {
          setProcessing(false);
          setLoading(false);
          setExportPreparationStep(null);
          setError(message || 'キャプションのみ書き出しに失敗しました');
        },
        undefined,
        {
          output: options,
          captionLayer: {
            totalDurationSec: totalDurationRef.current,
            captions,
            captionSettings,
            videoTitle,
            exportWidth,
            exportHeight,
            onPreparationStepChange: (step) => {
              setExportPreparationStep(step);
            },
            // UI の「書き出し中 %」とフェーズ表示は currentTime 進行に依存するため、
            // オフライン encode の進捗をタイムライン相当へ反映する。
            onProgress: (ratio) => {
              const duration = totalDurationRef.current;
              if (!(duration > 0) || !Number.isFinite(ratio)) return;
              const t = Math.max(0, Math.min(duration, duration * ratio));
              currentTimeRef.current = t;
              setCurrentTime(t);
            },
          },
        },
      );
      return;
    }

    startEngine(0, true);
  }, [
    captionSettings,
    captions,
    clearExport,
    exportOutputOptions,
    mediaItems.length,
    pause,
    setCurrentTime,
    setError,
    setExportExt,
    setExportPreparationStep,
    setExportUrl,
    setLoading,
    setProcessing,
    showToast,
    startEngine,
    startWebCodecsExport,
    stopAll,
    supportsCaptionLayerExport,
    videoTitle,
  ]);

  const handleExportFinalizeTimeout = useCallback(() => {
    if (!isProcessing || exportUrl || exportCompletedRef.current) return;
    if (exportFinalizeWarningShownRef.current) return;
    exportFinalizeWarningShownRef.current = true;
    logWarn('RENDER', 'export finalize is taking longer than expected', {
      exportFinalizing: exportFinalizingUiRef.current,
      warning: EXPORT_FINALIZING_TIMEOUT_WARNING,
    });
    setError(EXPORT_FINALIZING_TIMEOUT_ERROR);
  }, [
    exportUrl,
    isProcessing,
    logWarn,
    setError,
  ]);

  // --- ダウンロードハンドラ ---
  // 目的: ダウンロード完了時にユーザーへ通知する
  const handleDownload = useCallback(async () => {
    if (!exportUrl) return;

    const ext = exportExt || 'mp4';
    const isCaptionLayer = exportOutputOptions.contentMode === 'caption-layer';
    const layerFormat = exportOutputOptions.captionLayerFormat;
    const filename = isCaptionLayer
      ? buildCaptionLayerVideoFileName(layerFormat)
      : `turtle_video_${Date.now()}.${ext}`;
    const mimeType = isCaptionLayer
      ? resolveCaptionLayerFormatDescriptor(layerFormat).mimeType
      : (ext === 'webm' ? 'video/webm' : 'video/mp4');
    const fileDescription = isCaptionLayer
      ? resolveCaptionLayerFormatDescriptor(layerFormat).label
      : (ext === 'webm' ? 'WebM 動画' : 'MP4 動画');
    try {
      const result = await saveObjectUrlWithClientFileStrategy({
        sourceUrl: exportUrl,
        descriptor: {
          filename,
          mimeType,
          description: fileDescription,
        },
        supportsShowSaveFilePicker,
      });

      if (
        isCaptionLayer
        && exportOutputOptions.includeSubtitles
        && captions.length > 0
      ) {
        try {
          await downloadSubtitleFiles();
        } catch {
          // 動画は成功しているので字幕失敗は downloadSubtitleFiles 内で通知
        }
      }

      if (result.strategy === 'file-picker') {
        window.alert('ダウンロードが完了しました。');
        showToast('ダウンロードが完了しました');
        return;
      }

      showToast('ダウンロードを開始しました。完了はブラウザの通知をご確認ください。', 5000);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        showToast('ダウンロードをキャンセルしました');
        return;
      }
      setError('ダウンロードに失敗しました');
    }
  }, [
    captions.length,
    downloadSubtitleFiles,
    exportExt,
    exportOutputOptions.captionLayerFormat,
    exportOutputOptions.contentMode,
    exportOutputOptions.includeSubtitles,
    exportUrl,
    setError,
    showToast,
    supportsShowSaveFilePicker,
  ]);

  // --- 時刻フォーマットヘルパー ---
  // 目的: 秒数を「分:秒」形式の文字列に変換
  const formatTime = useCallback((s: number): string => {
    if (!s || isNaN(s)) return '0:00';
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, '0')}`;
  }, []);

  // --- キャプチャハンドラ ---
  // 目的: プレビューの現在のフレームを、書き出す動画と同じ寸法のPNG画像として保存
  // 再生中の場合は一時停止してからキャプチャする
  const handleCapture = useCallback(async () => {
    // メディアがない場合は何もしない
    if (mediaItems.length === 0) return;
    // エクスポート中はキャプチャ不可
    if (isProcessing) return;

    // 再生中の場合は一時停止
    const wasPlaying = isPlayingRef.current;
    if (wasPlaying) {
      stopAll();
      pause();
    }

    // Canvasからキャプチャ
    const canvas = canvasRef.current;
    if (!canvas) {
      showToast('キャプチャに失敗しました');
      return;
    }

    // 【重要】キャプチャは「シークバーの現在位置のフレーム」を確実に保存する。
    //
    // プレビュー再生中は video 要素を native 再生させたまま drawImage しているだけなので、
    // canvas に載るのは「その瞬間デコーダが持っていたフレーム」で、シークバーの位置とは
    // 数十 ms ずれ得る。特に終端まで再生し切った直後は
    //   - finalizePreviewAtTimelineEnd が currentTime を総尺へスナップする
    //   - 一方で終端判定は総尺 -30ms で先に発火し、video は最終フレーム手前で止まる
    // が重なり、「画面は終端なのに保存画像は 1 フレーム前」になっていた。
    //
    // 対策: 読み取り前に必ず
    //   1. 対象クリップと、その時刻に対応する元動画のソース時刻を解決する
    //   2. video を明示的にそのソース時刻へシークし、デコード完了（seeked）まで待つ
    //   3. 確定した時刻で再描画してから canvas を読む
    // という順序を踏む。終端でも途中停止でも同じ経路で一致する。
    const captureTarget = resolveCaptureFrameTarget(
      mediaItems,
      currentTimeRef.current,
      totalDurationRef.current,
    );

    if (captureTarget.videoId !== null && captureTarget.videoSourceTime !== null) {
      const targetVideo = mediaElementsRef.current[captureTarget.videoId];
      if (targetVideo instanceof HTMLVideoElement) {
        try {
          // 再生直後は paused でもデコーダが先へ進んでいることがあるため、
          // 目標時刻へ十分近い場合を除いて必ず明示シークする。
          if (Math.abs(targetVideo.currentTime - captureTarget.videoSourceTime) > 1 / 240) {
            targetVideo.currentTime = captureTarget.videoSourceTime;
          }
        } catch {
          /* シーク不能なら下の待ちとタイムアウトで従来動作へ落ちる */
        }
        await waitForVideoFrameAtTime(targetVideo, captureTarget.videoSourceTime);
      }
    }

    // 確定したソースフレームで canvas を描き直す（キャプション等の合成も同時刻で揃う）。
    renderPausedPreviewFrameAtTimeRef.current(captureTarget.renderTime);

    // 再描画（および内部で発生し得る追いシーク）が canvas へ反映されるのを待つ。
    await waitForPreviewFrameSettled(mediaElementsRef.current);

    const timestamp = formatTime(currentTimeRef.current).replace(':', 'm') + 's';
    const filename = `turtle_capture_${timestamp}_${Date.now()}`;

    // 保存画像は「書き出す動画」と同じ寸法で描き直す。プレビュー canvas は上限 1280×720 のため、
    // そのまま保存すると書き出し（上限 1920×1080）と解像度・縦横比がずれる。
    // 待ちの間に再生・書き出しが始まっていたら、停止描画で動画を止めないよう描き直さず表示中の絵を使う。
    const { exportWidth, exportHeight } = useCanvasStore.getState();
    const canRenderStoppedFrame = !isPlayingRef.current && !useUIStore.getState().isProcessing;
    const output = renderFrameToSizedCanvas(
      canvasRef,
      { width: exportWidth, height: exportHeight },
      canRenderStoppedFrame ? () => { renderFrame(captureTarget.renderTime, false); } : null,
    );
    // エンジンが控えるキャプション抜きフレーム等を、表示用の寸法へ戻しておく
    if (canRenderStoppedFrame) renderFrame(captureTarget.renderTime, false);

    const success = output ? await captureCanvasAsImage(output, filename) : false;
    if (output) {
      // 大きな canvas のメモリをすぐ手放す（iOS Safari は canvas の総量に上限がある）
      output.width = 0;
      output.height = 0;
    }

    if (success) {
      showToast('キャプチャを保存しました');
    } else {
      showToast('キャプチャに失敗しました');
    }
  }, [mediaItems, isProcessing, stopAll, pause, renderFrame, showToast, formatTime]);

  const openSectionHelp = useCallback((section: SectionHelpKey, initialCategory?: string) => {
    setActiveHelpInitialCategory(initialCategory);
    setActiveHelpSection(section);
  }, []);

  const closeSectionHelp = useCallback(() => {
    setActiveHelpSection(null);
    setActiveHelpInitialCategory(undefined);
  }, []);

  const hiddenPreviewCacheStyle = useMemo<React.CSSProperties>(() => ({
    position: 'fixed',
    top: 0,
    left: 0,
    width: `${canvasWidth}px`,
    height: `${canvasHeight}px`,
    opacity: 0.001,
    pointerEvents: 'none',
    zIndex: -100,
    visibility: 'visible',
  }), [canvasWidth, canvasHeight]);

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100 font-sans pb-24 select-none relative">
      <Toast message={toastMessage} onClose={clearToast} />

      {/* 隠しリソースローダー */}
      <MediaResourceLoader
        key={reloadKey}
        mediaItems={mediaItems}
        bgm={bgm}
        narrations={pipelineNarrations}
        onElementLoaded={handleMediaElementLoaded}
        onRefAssign={handleMediaRefAssign}
        onSeeked={handlePreviewMediaSeeked}
        onVideoLoadedData={handlePreviewVideoLoadedData}
      />
      <video
        ref={previewCacheVideoRef}
        playsInline
        preload="auto"
        crossOrigin="anonymous"
        style={hiddenPreviewCacheStyle}
      />
      {watermarkOverlay.url && (
        <img
          ref={watermarkImageRef}
          src={watermarkOverlay.url}
          alt=""
          aria-hidden="true"
          style={hiddenPreviewCacheStyle}
          onLoad={() => {
            if (!isPlayingRef.current) {
              requestAnimationFrame(() => {
                renderFrame(currentTimeRef.current, false);
              });
            }
          }}
        />
      )}
      {endrollOverlay.url && (
        <img
          ref={endrollImageRef}
          src={endrollOverlay.url}
          alt=""
          aria-hidden="true"
          style={hiddenPreviewCacheStyle}
          onLoad={() => {
            if (!isPlayingRef.current) {
              requestAnimationFrame(() => {
                renderFrame(currentTimeRef.current, false);
              });
            }
          }}
        />
      )}

      {/* AI External Transmission First-Use Notice Modal */}
      <AiExternalNoticeModal
        isOpen={pendingAiStudioLaunch !== null}
        onConfirm={handleConfirmAiExternalNotice}
        onCancel={handleCancelAiExternalNotice}
      />

      {/* AI Modal */}
      <AiModal
        isOpen={showAiModal}
        offlineMode={offlineMode}
        onClose={handleCloseAiModal}
        aiPrompt={aiPrompt}
        aiPromptDetail={aiPromptDetail}
        aiScript={aiScript}
        aiScriptSeconds={aiScriptSeconds}
        aiScriptStyle={aiScriptStyle}
        aiScriptModel={aiScriptModel}
        aiScriptStatus={aiScriptStatus}
        aiSpeechError={aiSpeechError}
        aiVoice={aiVoice}
        aiSecondVoice={aiSecondVoice}
        aiSecondDelivery={aiSecondDelivery}
        aiVoiceStyle={aiVoiceStyle}
        aiNarrationScene={aiNarrationScene}
        aiTtsEngine={aiTtsEngine}
        aiTtsTone={aiTtsTone}
        aiTtsPace={aiTtsPace}
        aiTtsStyleDetail={aiTtsStyleDetail}
        aiTakeCount={aiTakeCount}
        captionsWithNarration={uiCapabilities.supportsNarrationCaptionGeneration ? captionsWithNarration : undefined}
        onCaptionsWithNarrationChange={handleCaptionsWithNarrationChange}
        isEditingNarration={editingNarrationId !== null}
        aiNarrationTakes={aiNarrationTakes}
        aiTakeGenerationProgress={aiTakeGenerationProgress}
        aiTakePartialFailureNotice={aiTakePartialFailureNotice}
        isAiLoading={isAiLoading}
        voiceOptions={VOICE_OPTIONS}
        onPromptChange={setAiPrompt}
        onPromptDetailChange={setAiPromptDetail}
        onScriptChange={setAiScript}
        onScriptSecondsChange={setAiScriptSeconds}
        onScriptStyleChange={setAiScriptStyle}
        onScriptModelChange={handleAiScriptModelChange}
        onSwitchScriptModel={switchAiScriptModel}
        onCancelScript={cancelAiScript}
        onDismissSpeechError={() => setAiSpeechError(null)}
        onVoiceChange={setAiVoice}
        onSecondVoiceChange={setAiSecondVoice}
        onSecondDeliveryChange={setAiSecondDelivery}
        onVoiceStyleChange={setAiVoiceStyle}
        onNarrationSceneChange={setAiNarrationScene}
        onTtsEngineChange={setAiTtsEngine}
        onTtsToneChange={setAiTtsTone}
        onTtsPaceChange={setAiTtsPace}
        onTtsStyleDetailChange={setAiTtsStyleDetail}
        onTakeCountChange={setAiTakeCount}
        onGenerateScript={generateScript}
        onGenerateSpeech={generateSpeech}
        onAdoptTake={handleAdoptAiTake}
        onSaveTake={handleSaveAiTake}
        onDiscardTakes={handleDiscardAiTakes}
        onOpenHelp={() => openSectionHelp('narration', 'AIナレーションスタジオ（AI原稿・声・話し方）')}
      />

      {/* Settings Modal */}
      <SettingsModal
        appFlavor={appFlavor}
        isOpen={showSettings}
        onClose={() => setShowSettings(false)}
      />

      {/* SaveLoad Modal */}
      <SaveLoadModal
        isOpen={showProjectManager}
        onClose={() => setShowProjectManager(false)}
        captureSaveThumbnail={() => {
          const canvas = canvasRef.current;
          return canvas && !isCanvasEffectivelyBlank(canvas)
            ? createPosterDataUrlFromCanvas(canvas, 320, 0.75)
            : null;
        }}
        onBeforeLoadProject={() => {
          projectPosterCaptureGenerationRef.current += 1;
          pausePreviewBeforeEdit('load-project');
        }}
        appFlavor={appFlavor}
        onToast={(msg, type) => {
          if (type === 'error') {
            setError(msg);
          } else {
            showToast(msg);
          }
        }}
        saveRuntime={saveRuntime}
      />

      {/* Section Help Modal */}
      <SectionHelpModal
        appFlavor={appFlavor}
        supportsShowSaveFilePicker={supportsShowSaveFilePicker}
        isOpen={activeHelpSection !== null}
        section={activeHelpSection}
        initialCategory={activeHelpInitialCategory}
        onClose={closeSectionHelp}
      />

      {/* Header */}
      <Header
        onOpenSettings={handleOpenSettingsModal}
        onOpenProjectManager={handleOpenProjectManagerModal}
        onOpenAppHelp={handleOpenAppHelpModal}
        onClearAll={handleClearAll}
        clearAllDisabled={isProcessing || !hasClearableProjectContent}
      />

      <div className="max-w-md md:max-w-3xl lg:max-w-6xl mx-auto p-4 lg:p-6">
        <ErrorMessage message={errorMsg} count={errorCount} onClose={clearError} />

        <div className="mt-4 lg:grid lg:grid-cols-[minmax(0,1fr)_585px] lg:gap-8">
          {/* 左カラム: 編集コントロール（モバイルでは通常の縦並び） */}
          <div className="min-w-0 space-y-6">
            {/* 1. CLIPS */}
            <ClipsSection
              titleSettingsPanel={uiCapabilities.supportsVideoTitle ? (
                <VideoTitleSettingsBlock
                  title={videoTitle}
                  isLocked={isClipsLocked}
                  totalDuration={totalDuration}
                  currentTime={currentTime}
                  previewCanvasRef={canvasRef}
                  captionFreeSnapshotRef={captionFreeSnapshotRef}
                  openingFrameRef={titleOpeningCanvasRef}
                  openingFrameKey={titleOpeningFrameKey}
                  captionSettings={captionSettings}
                  onUpdate={withPreviewPause('update-video-title', updateVideoTitle)}
                  onSetRange={withPreviewPause('set-video-title-range', setVideoTitleRange)}
                  onReset={withPreviewPause('reset-video-title', resetVideoTitle)}
                />
              ) : undefined}
              watermarkPanel={uiCapabilities.supportsWatermark ? (
                <OverlaySection
                  watermark={watermarkOverlay}
                  endroll={endrollOverlay}
                  totalDuration={totalDuration}
                  clipsDuration={clipsDuration}
                  currentTime={currentTime}
                  canvasWidth={canvasWidth}
                  canvasHeight={canvasHeight}
                  previewCanvasRef={canvasRef}
                  captionFreeSnapshotRef={captionFreeSnapshotRef}
                  hasNoBgm={!bgm && bgmClips.length === 0}
                  onImageSelect={handleWatermarkImageSelect}
                  onUpdate={withPreviewPause('update-watermark', updateWatermark)}
                  onSetRange={withPreviewPause('set-watermark-range', setWatermarkRange)}
                  onRemoveImage={withPreviewPause('remove-watermark-image', removeWatermarkImage)}
                  onEndrollImageSelect={handleEndrollImageSelect}
                  onEndrollUpdate={withPreviewPause('update-endroll', updateEndroll)}
                  onEndrollRemoveImage={withPreviewPause('remove-endroll-image', removeEndrollImage)}
                />
              ) : undefined}
              audioSettingsPanel={uiCapabilities.supportsClipAudioSettings ? (
                <ClipAudioSettingsPanel
                  kind="video"
                  items={mediaItems.filter((item) => item.type === 'video')}
                  isLocked={isClipsLocked}
                  bulkMuted={bulkVideoMuted
                    || (mediaItems.filter((item) => item.type === 'video').length > 0
                      && mediaItems.filter((item) => item.type === 'video').every((item) => item.isMuted))}
                  bulkEnabled={bulkVideoVolumeEnabled}
                  bulkVolume={bulkVideoVolume}
                  normalizeEnabled={videoAudioNormalizeEnabled}
                  normalizeMode={videoAudioNormalizeMode}
                  onToggleBulkMuted={withPreviewPause('set-all-videos-muted', setAllVideosMuted)}
                  onToggleBulkEnabled={withoutPreviewPause('toggle-bulk-video-volume', setBulkVideoVolumeEnabled)}
                  onBulkVolumeChange={withoutPreviewPause('update-bulk-video-volume', setBulkVideoVolume)}
                  onToggleNormalizeEnabled={withPreviewPause('toggle-video-audio-normalize', setVideoAudioNormalizeEnabled)}
                  onChangeNormalizeMode={withoutPreviewPause('change-video-audio-normalize-mode', setVideoAudioNormalizeMode)}
                  onApplyNormalizeGains={applyVideoNormalizeGains}
                  onMaximizeVolume={supportsTimelineWaveform ? () => handleMaximizeVolume('video') : undefined}
                  maximizeAvailable={maximizeVolumeAvailable}
                  bulkAudioEffect={bulkVideoAudioEffect}
                  onChangeBulkAudioEffect={uiCapabilities.supportsAudioEffects
                    ? withoutPreviewPause('update-bulk-video-audio-effect', setBulkVideoAudioEffect)
                    : undefined}
                  onClearAudioEffects={withoutPreviewPause('clear-video-audio-effects', clearVideoAudioEffects)}
                />
              ) : undefined}
              colorSettingsPanel={uiCapabilities.supportsMediaColor ? (
                <ClipColorSettingsPanel
                  isLocked={isClipsLocked}
                  enabled={bulkColorEnabled}
                  adjust={bulkColorAdjust}
                  activePresetId={bulkColorPresetId}
                  presetStrength={bulkColorPresetStrength}
                  onToggleEnabled={handleToggleBulkColorEnabled}
                  onUpdateAdjust={handleUpdateBulkColorAdjust}
                  onApplyPreset={handleApplyBulkColorPreset}
                  onChangePresetStrength={handleChangeBulkColorPresetStrength}
                  onReset={handleResetBulkColor}
                />
              ) : undefined}
              isGlobalColorActive={uiCapabilities.supportsMediaColor && isGlobalColorActive}
              mediaItems={mediaItems}
              mediaTimelineRanges={mediaTimelineRanges}
              currentTime={currentTime}
              isPlaying={isPlaying}
              isExporting={isProcessing}
              isClipsLocked={isClipsLocked}
              mediaElements={mediaElementsRef.current as Record<string, HTMLVideoElement | HTMLImageElement>}
              onToggleClipsLock={withPreviewPause('toggle-clips-lock', toggleClipsLock)}
              onMediaUpload={handleMediaUpload}
              onDropMediaFiles={handleDropMediaFiles}
              onOpenMediaPicker={handleOpenMediaPicker}
              supportsShowOpenFilePicker={shouldUseMediaPicker}
              onAspectRatioChange={handleAspectRatioChange}
              onMoveMedia={handleMoveMedia}
              onRemoveMedia={handleRemoveMedia}
              onToggleMediaLock={withPreviewPause('toggle-media-lock', toggleItemLock)}
              onToggleTransformPanel={withPreviewPause('toggle-transform-panel', handleToggleTransformPanel)}
              onUpdateVideoTrim={handleUpdateVideoTrim}
              onSetVideoTrimFromCurrent={handleSetVideoTrimFromCurrent}
              onUpdateImageDuration={handleUpdateImageDuration}
              onSetImageEndFromCurrent={handleSetImageEndFromCurrent}
              onUpdateMediaScale={handleUpdateMediaScale}
              onUpdateMediaStretch={handleUpdateMediaStretch}
              onUpdateMediaBgmKeepRatio={handleUpdateMediaBgmKeepRatio}
              onUpdateMediaVoiceKeepRatio={handleUpdateMediaVoiceKeepRatio}
              onUpdateMediaBgmKeepCurve={handleUpdateMediaBgmKeepCurve}
              onSeekToTime={handleSeekFromClipCard}
              onRequestMediaBgmAnalysis={handleRequestMediaBgmAnalysis}
              onPreviewMediaZoomEndpoint={handlePreviewMediaZoomEndpoint}
              onPreviewMediaScale={handlePreviewMediaScale}
              zoomEndpointPreview={zoomEndpointPreview}
              onUpdateMediaMotionPoint={handleUpdateMediaMotionPoint}
              onSetMediaMotionEnd={handleSetMediaMotionEnd}
              onInheritMediaComposition={handleInheritMediaComposition}
              onSplitMedia={handleSplitMedia}
              onUpdateMediaPosition={handleUpdateMediaPosition}
              onRotateMedia={handleRotateMedia}
              onUpdateMediaBlur={handleUpdateMediaBlur}
              onUpdateMediaColorAdjust={handleUpdateMediaColorAdjust}
              onMatchMediaColor={handleMatchMediaColor}
              onRestoreMediaColor={handleRestoreMediaColor}
              onUpdateMediaColorMatchStrength={handleUpdateMediaColorMatchStrength}
              onClearMediaColorMatch={handleClearMediaColorMatch}
              onResetMediaColor={handleResetMediaColor}
              onResetMediaSetting={handleResetMediaSetting}
              onUpdateMediaVolume={withoutPreviewPause('update-media-volume', updateVolume)}
              onUpdateMediaAudioEffect={withoutPreviewPause('update-media-audio-effect', updateAudioEffect)}
              bulkAudioEffect={resolveBulkAudioEffect(bulkVideoAudioEffect)}
              onToggleMediaMute={withPreviewPause('toggle-media-mute', toggleMute)}
              bulkVolumeEnabled={bulkVideoVolumeEnabled}
              onBeforeTransitionEdit={() => pausePreviewBeforeEdit('edit-clip-transition')}
              onUpdateVideoPlaybackSpeed={withoutPreviewPause('update-video-playback-speed', updateVideoPlaybackSpeed)}
              onUpdateVideoSpeedRampIn={withPreviewPause('update-video-speed-ramp-in', updateVideoSpeedRampIn)}
              onUpdateVideoSpeedRampDuration={withPreviewPause('update-video-speed-ramp-duration', updateVideoSpeedRampDuration)}
              onUpdateVideoShowSpeedBadge={withPreviewPause('update-video-show-speed-badge', updateVideoShowSpeedBadge)}
              onUpdateVideoSpeedBadgeLabelStyle={withPreviewPause('update-video-speed-badge-label-style', updateVideoSpeedBadgeLabelStyle)}
              onUpdateVideoSpeedBadgePosition={withPreviewPause('update-video-speed-badge-position', updateVideoSpeedBadgePosition)}
              onApplyVideoSpeedBadgePreset={withPreviewPause('apply-video-speed-badge-preset', applyVideoSpeedBadgePreset)}
              onToggleMediaFadeIn={withPreviewPause('toggle-media-fade-in', toggleFadeIn)}
              onToggleMediaFadeOut={withPreviewPause('toggle-media-fade-out', toggleFadeOut)}
              onUpdateFadeInDuration={withPreviewPause('update-media-fade-in-duration', updateFadeInDuration)}
              onUpdateFadeOutDuration={withPreviewPause('update-media-fade-out-duration', updateFadeOutDuration)}
              onOpenHelp={() => openSectionHelp('clips')}
            />

            {/* 2. BGM SETTINGS */}
            <BgmSection
              audioSettingsPanel={uiCapabilities.supportsClipAudioSettings ? (
                <ClipAudioSettingsPanel
                  kind="bgm"
                  items={bgmClips}
                  isLocked={isBgmLocked}
                  bulkMuted={bulkBgmMuted
                    || (bgmClips.length > 0 && bgmClips.every((clip) => clip.isMuted))}
                  bulkEnabled={bulkBgmVolumeEnabled}
                  bulkVolume={bulkBgmVolume}
                  normalizeEnabled={bgmAudioNormalizeEnabled}
                  normalizeMode={bgmAudioNormalizeMode}
                  onToggleBulkMuted={withPreviewPause('set-all-bgm-muted', setAllBgmClipsMuted)}
                  onToggleBulkEnabled={withoutPreviewPause('toggle-bulk-bgm-volume', setBulkBgmVolumeEnabled)}
                  onBulkVolumeChange={withoutPreviewPause('update-bulk-bgm-volume', setBulkBgmVolume)}
                  onToggleNormalizeEnabled={withPreviewPause('toggle-bgm-audio-normalize', setBgmAudioNormalizeEnabled)}
                  onChangeNormalizeMode={withoutPreviewPause('change-bgm-audio-normalize-mode', setBgmAudioNormalizeMode)}
                  onApplyNormalizeGains={applyBgmNormalizeGains}
                  onMaximizeVolume={supportsTimelineWaveform ? () => handleMaximizeVolume('bgm') : undefined}
                  maximizeAvailable={maximizeVolumeAvailable}
                  bulkAudioEffect={bulkBgmAudioEffect}
                  onChangeBulkAudioEffect={uiCapabilities.supportsAudioEffects
                    ? withoutPreviewPause('update-bulk-bgm-audio-effect', setBulkBgmAudioEffect)
                    : undefined}
                  onClearAudioEffects={withoutPreviewPause('clear-bgm-audio-effects', clearBgmAudioEffects)}
                />
              ) : undefined}
              bulkVolumeEnabled={bulkBgmVolumeEnabled}
              bgm={bgm}
              isBgmLocked={isBgmLocked}
              totalDuration={totalDuration}
              onToggleBgmLock={withPreviewPause('toggle-bgm-lock', toggleBgmLock)}
              onBgmUpload={handleBgmUpload}
              onRemoveBgm={withPreviewPause('remove-bgm', removeBgm)}
              onUpdateStartPoint={handleUpdateBgmStart}
              onUpdateDelay={handleUpdateBgmDelay}
              onUpdateVolume={handleUpdateBgmVolume}
              onToggleFadeIn={withPreviewPause('toggle-bgm-fade-in', toggleBgmFadeIn)}
              onToggleFadeOut={withPreviewPause('toggle-bgm-fade-out', toggleBgmFadeOut)}
              onUpdateFadeInDuration={withoutPreviewPause('update-bgm-fade-in-duration', updateBgmFadeInDuration)}
              onUpdateFadeOutDuration={withoutPreviewPause('update-bgm-fade-out-duration', updateBgmFadeOutDuration)}
              formatTime={formatTime}
              onOpenHelp={() => openSectionHelp('bgm')}
              bgmClips={bgmClips}
              currentTime={currentTime}
              onAddBgmClips={handleAddBgmClips}
              onDropBgmFiles={handleDropBgmFiles}
              onBeforeBgmClipEdit={pausePreviewBeforeEdit}
              onBeforeBgmClipContinuousEdit={clearGeneratedExportForContinuousEdit}
            />

            {/* 3. NARRATION SETTINGS */}
            <NarrationSection
              audioSettingsPanel={uiCapabilities.supportsClipAudioSettings ? (
                <ClipAudioSettingsPanel
                  kind="narration"
                  items={narrations}
                  isLocked={isNarrationLocked}
                  bulkMuted={bulkNarrationMuted
                    || (narrations.length > 0 && narrations.every((clip) => clip.isMuted))}
                  bulkEnabled={bulkNarrationVolumeEnabled}
                  bulkVolume={bulkNarrationVolume}
                  normalizeEnabled={narrationAudioNormalizeEnabled}
                  normalizeMode={narrationAudioNormalizeMode}
                  onToggleBulkMuted={withPreviewPause('set-all-narrations-muted', setAllNarrationsMuted)}
                  onToggleBulkEnabled={withoutPreviewPause('toggle-bulk-narration-volume', setBulkNarrationVolumeEnabled)}
                  onBulkVolumeChange={withoutPreviewPause('update-bulk-narration-volume', setBulkNarrationVolume)}
                  onToggleNormalizeEnabled={withPreviewPause('toggle-narration-audio-normalize', setNarrationAudioNormalizeEnabled)}
                  onChangeNormalizeMode={withoutPreviewPause('change-narration-audio-normalize-mode', setNarrationAudioNormalizeMode)}
                  onApplyNormalizeGains={applyNarrationNormalizeGains}
                  onMaximizeVolume={supportsTimelineWaveform ? () => handleMaximizeVolume('narration') : undefined}
                  maximizeAvailable={maximizeVolumeAvailable}
                  bulkAudioEffect={bulkNarrationAudioEffect}
                  onChangeBulkAudioEffect={uiCapabilities.supportsAudioEffects
                    ? withoutPreviewPause('update-bulk-narration-audio-effect', setBulkNarrationAudioEffect)
                    : undefined}
                  onClearAudioEffects={withoutPreviewPause('clear-narration-audio-effects', clearNarrationAudioEffects)}
                />
              ) : undefined}
              bulkVolumeEnabled={bulkNarrationVolumeEnabled}
              narrations={narrations}
              offlineMode={offlineMode}
              isNarrationLocked={isNarrationLocked}
              isCaptionLocked={isCaptionLocked}
              totalDuration={totalDuration}
              currentTime={currentTime}
              onToggleNarrationLock={withPreviewPause('toggle-narration-lock', toggleNarrationLock)}
              onAddAiNarration={handleAddAiNarration}
              onEditAiNarration={handleEditAiNarration}
              onNarrationUpload={handleNarrationUpload}
              onDropNarrationFiles={addNarrationFiles}
              onRemoveNarration={handleRemoveNarration}
              onMoveNarration={withPreviewPause('move-narration', moveNarration)}
              onSaveNarration={handleSaveNarration}
              onAddCaptionsFromNarration={handleAddCaptionsFromNarration}
              captionGeneratingNarrationId={captionGeneratingNarrationId}
              captionedNarrationIds={captionedNarrationIds}
              onUpdateStartTime={handleUpdateNarrationStart}
              onSetStartTimeToCurrent={handleSetNarrationStartToCurrent}
              onSetEndTimeToCurrent={handleSetNarrationEndToCurrent}
              onSplitNarration={handleSplitNarration}
              onUpdateVolume={handleUpdateNarrationVolume}
              onToggleMute={handleToggleNarrationMute}
              onUpdateAudioEffect={withoutPreviewPause('update-narration-audio-effect', updateNarrationAudioEffect)}
              onUpdateTrimStart={handleUpdateNarrationTrimStart}
              onUpdateTrimEnd={handleUpdateNarrationTrimEnd}
              formatTime={formatTime}
              onOpenHelp={() => openSectionHelp('narration')}
            />

            {/* 4. CAPTIONS */}
            <CaptionSection
              captions={captions}
              settings={captionSettings}
              isLocked={isCaptionLocked}
              totalDuration={totalDuration}
              currentTime={currentTime}
              // ミニプレビュー（一括設定・個別設定モーダル）の背景フレームの転写元。
              // プレビュー欄まで往復せずにサイズ・位置を確認できるようにする。
              previewCanvasRef={canvasRef}
              captionFreeSnapshotRef={captionFreeSnapshotRef}
              // 【Issue #216】エクスポート中は「現在位置に先頭を合わせる」の時刻表示を凍結する
              isExporting={isProcessing}
              onToggleLock={withPreviewPause('toggle-caption-lock', toggleCaptionLock)}
              onAddCaption={withPreviewPause('add-caption', addCaption)}
              onUpdateCaption={withPreviewPause('update-caption', updateCaption)}
              onRemoveCaption={withPreviewPause('remove-caption', removeCaption)}
              onMoveCaption={withPreviewPause('move-caption', moveCaption)}
              onClearAllCaptions={withPreviewPause('clear-all-captions', clearAllCaptions)}
              onSetEnabled={withPreviewPause('set-caption-enabled', setCaptionEnabled)}
              onSetFontSize={withPreviewPause('set-caption-font-size', setCaptionFontSize)}
              onSetFontStyle={withPreviewPause('set-caption-font-style', setCaptionFontStyle)}
              onSetTextAlign={withPreviewPause('set-caption-text-align', setCaptionTextAlign)}
              onSetFontColor={withPreviewPause('set-caption-font-color', setCaptionFontColor)}
              onSetStrokeColor={withPreviewPause('set-caption-stroke-color', setCaptionStrokeColor)}
              onSetStrokeWidth={withPreviewPause('set-caption-stroke-width', setCaptionStrokeWidth)}
              onSetPosition={withPreviewPause('set-caption-position', setCaptionPosition)}
              onSetBlur={withPreviewPause('set-caption-blur', setCaptionBlur)}
              onSetBackgroundEnabled={withPreviewPause(
                'set-caption-background-enabled',
                setCaptionBackgroundEnabled,
              )}
              onSetBackgroundColor={withPreviewPause(
                'set-caption-background-color',
                setCaptionBackgroundColor,
              )}
              onSetBackgroundOpacity={withPreviewPause(
                'set-caption-background-opacity',
                setCaptionBackgroundOpacity,
              )}
              onSetBackgroundRadius={withPreviewPause(
                'set-caption-background-radius',
                setCaptionBackgroundRadius,
              )}
              onSetBulkFadeIn={withPreviewPause('set-caption-bulk-fade-in', setBulkFadeIn)}
              onSetBulkFadeOut={withPreviewPause('set-caption-bulk-fade-out', setBulkFadeOut)}
              onSetBulkFadeInDuration={withPreviewPause('set-caption-bulk-fade-in-duration', setBulkFadeInDuration)}
              onSetBulkFadeOutDuration={withPreviewPause('set-caption-bulk-fade-out-duration', setBulkFadeOutDuration)}
              onOpenHelp={() => openSectionHelp('caption')}
              formatTime={formatTime}
              onApplyCaptions={withPreviewPause('bulk-apply-captions', replaceCaptions)}
              onShiftCaptions={withPreviewPause('shift-captions', shiftCaptions)}
              isPlaying={isPlaying}
              onTogglePlay={togglePlay}
              onSeekBy={handleStampSeekBy}
              getLivePlaybackTime={getLivePlaybackTime}
              onSeekToSilenceBoundary={handleSeekToSilenceBoundary}
              hasPrevSilenceBoundary={hasPrevSilenceBoundary}
              hasNextSilenceBoundary={hasNextSilenceBoundary}
              silenceRegions={timelineWaveform.silences}
              onUpdateCaptionLive={updateCaption}
              onStampPreviewChange={handleStampPreviewChange}
              onStampHoldOpenChange={handleStampHoldOpenChange}
              stampBarRef={captionStampBarRef}
              onSetFontSizeCustom={withPreviewPause('set-caption-font-size-custom', setCaptionFontSizeCustom)}
              onSetPositionCustom={withPreviewPause('set-caption-position-custom', setCaptionPositionCustom)}
              videoTitle={videoTitle}
              onUpdateVideoTitle={withPreviewPause('update-video-title', updateVideoTitle)}
              onSetVideoTitleRange={withPreviewPause('set-video-title-range', setVideoTitleRange)}
              onResetVideoTitle={withPreviewPause('reset-video-title', resetVideoTitle)}
            />

          </div>

          {/* 右カラム: プレビュー（モバイルでは下部に表示、PCではスティッキーサイドバー） */}
          <div className="mt-6 lg:mt-0">
            <div className="lg:sticky lg:top-20">
              {/* 5. PREVIEW */}
              <PreviewSection
                appFlavor={appFlavor}
                supportsShowSaveFilePicker={supportsShowSaveFilePicker}
                mediaItems={mediaItems}
                bgm={bgm}
                narrations={pipelineNarrations}
                canvasRef={canvasRef}
                currentTime={currentTime}
                totalDuration={totalDuration}
                clipsDuration={clipsDuration}
                isPlaying={isPlaying}
                isProcessing={isProcessing}
                isLoading={isLoading}
                loadingLabel={previewLoadingLabel}
                exportPreparationStep={exportPreparationStep}
                exportUrl={exportUrl}
                exportExt={exportExt}
                onSeekChange={handleSeekChange}
                onSeekStart={handleSeekStart}
                onSeekEnd={handleSeekEnd}
                onSeekToTime={handleSeekToTime}
                supportsTimelineWaveform={supportsTimelineWaveform}
                timelineWaveform={timelineWaveform}
                onFixClipping={handleFixClipping}
                onTogglePlay={togglePlay}
                onSeekBy={handleStampSeekBy}
                onDismissFloatingPreview={handleDismissFloatingPreview}
                floatingPreviewBlocked={showAiModal || pendingAiStudioLaunch !== null || showSettings || showProjectManager || editingNarrationId !== null || activeHelpSection !== null}
                floatingPreviewBottomObstructionRef={captionStampBarRef}
                floatingPreviewBottomObstructionActive={previewCaptionIds !== null}
                onStop={handleStop}
                onExport={handleExport}
                onDownload={handleDownload}
                onClearAll={handleClearAll}
                onCapture={handleCapture}
                onExportFinalizeTimeout={handleExportFinalizeTimeout}
                onOpenHelp={() => openSectionHelp('preview')}
                formatTime={formatTime}
                projectPosterMode={projectPosterMode}
                projectPosterTimelineTime={projectPosterTimelineTime}
                projectPosterDataUrl={projectPosterDataUrl}
                projectPosterAspectRatio={projectPosterAspectRatio}
                onSetProjectPosterFromCurrent={handleSetProjectPosterFromCurrent}
                onResetProjectPosterToAuto={handleResetProjectPosterToAuto}
                exportOutputOptions={exportOutputOptions}
                onExportOutputOptionsChange={setExportOutputOptions}
                supportsCaptionLayerExport={supportsCaptionLayerExport}
                onDownloadSubtitles={downloadSubtitleFiles}
                hasCaptionsForSubtitleExport={captions.length > 0}
                sourceFrameRateKind={sourceFrameRateKind}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default TurtleVideo;
