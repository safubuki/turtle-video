/**
 * @file PreviewSection.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 編集中の動画をリアルタイムでプレビュー再生、シーク、およびファイルへの書き出しを行うセクションコンポーネント。
 */
import React, {
  RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { PREVIEW_SKIP_SECONDS } from '../../constants';
import {
  Play,
  Pause,
  Square,
  Loader,
  RotateCcw,
  RotateCw,
  MonitorPlay,
  Camera,
  CircleHelp,
  Clapperboard,
  Image as ImageIcon,
  RefreshCw,
} from 'lucide-react';
import type {
  MediaItem,
  AudioTrack,
  NarrationClip,
  ClipTransitionType,
  ExportContentMode,
  CaptionLayerVideoFormat,
  ExportOutputOptions,
} from '../../types';
import type { ExportPreparationStep } from '../../hooks/export-strategies/types';
import type { AppFlavor } from '../../app/resolveAppFlavor';
import { getAppFlavorUiCapabilities, getPreviewRuntimeNotice } from '../../app/appFlavorUi';
import { formatTimeCentiseconds } from '../../utils/format';
import { computeTransitionTimelineRanges } from '../../utils/transitionTimeline';
import { resolveSplitCompareRoles } from '../../utils/splitCompare';
import { resolveTimelinePlayheadPercent } from '../../utils/timelineWaveform';
import { useLogStore } from '../../stores/logStore';
import { formatCanvasSizeBadge, useCanvasStore } from '../../stores/canvasStore';
import type { AspectRatio } from '../../stores/canvasStore';
import {
  DEFAULT_EXPORT_FRAME_RATE,
  HIGH_EXPORT_FRAME_RATE,
  type ExportFrameRate,
  type SourceFrameRateKind,
} from '../../utils/exportFrameRate';
import SettingsAccordionHeader from '../common/SettingsAccordionHeader';
import ThumbnailZoomPreview, {
  resolveCompactPosterBoxSize,
  resolveHoverPreviewBoxSize,
  resolveThumbnailAspectRatio,
} from '../common/ThumbnailZoomPreview';
import FloatingPreview from '../common/FloatingPreview';
import ExportStatusModal from '../modals/ExportStatusModal';
import PreviewSeekSlider from '../common/PreviewSeekSlider';
import TimelineWaveform from '../media/TimelineWaveform';
import type { TimelineWaveformData } from '../../hooks/useTimelineWaveform';
import { useFloatingPreview } from '../../hooks/useFloatingPreview';
import {
  canAttemptAlphaWebmExport,
  resolveCaptionLayerFormatDescriptor,
} from '../../utils/captionLayerExport';

const PREVIEW_ICON_BUTTON_BASE =
  'relative overflow-hidden p-3 lg:p-4 rounded-full border transition-[transform,background-color,color,box-shadow,filter] duration-200 shadow-lg active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed';

/** Tailwind の lg (1024px) 2 カラム表示と一致するかを監視する */
function useIsDesktopTwoColumn(): boolean {
  const [isDesktop, setIsDesktop] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(min-width: 1024px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', update);
      return () => mq.removeEventListener('change', update);
    }
    mq.addListener(update);
    return () => mq.removeListener(update);
  }, []);

  return isDesktop;
}
const PREVIEW_STOP_BUTTON =
  'border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-white disabled:border-gray-700 disabled:bg-gray-800 disabled:text-gray-500';
const PREVIEW_CAPTURE_BUTTON =
  'border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-white disabled:border-gray-700 disabled:bg-gray-800 disabled:text-gray-500';
/** カスタムつまみは w-5 (20px)。中心を百分率位置へ合わせる半幅 */
const PREVIEW_SEEK_THUMB_HALF_PX = 10;
const EXPORT_RENDERING_READY_TIME_SEC = 0.25;
const EXPORT_FINALIZING_EPSILON_SEC = 0.05;
const EXPORT_FINALIZING_TIMEOUT_MS = 30000;

type PreviewTransitionSegment = {
  key: string;
  type: ClipTransitionType;
  start: number;
  end: number;
  /** フェードの最大効果点（クリップ境界）。通常は50%、短いクリップでは左右へ寄る */
  peakPercent?: number;
};

const getPreviewTransitionGradient = (
  type: ClipTransitionType,
  peakPercent = 50,
): string => {
  if (type === 'dissolve') {
    return 'linear-gradient(to right, rgba(192, 132, 252, 0.3) 0%, rgba(147, 51, 234, 0.95) 50%, rgba(192, 132, 252, 0.3) 100%)';
  }

  const peak = Math.max(0, Math.min(100, peakPercent));
  const leftShoulder = peak * 0.72;
  const rightShoulder = peak + (100 - peak) * 0.28;
  const centerColor = type === 'fade-white' ? '#ffffff' : '#000000';
  const purple = type === 'fade-white'
    ? 'rgba(168, 85, 247, 0.92)'
    : 'rgba(126, 34, 206, 0.92)';
  return `linear-gradient(to right, rgba(192, 132, 252, 0.3) 0%, ${purple} ${leftShoulder}%, ${centerColor} ${peak}%, ${purple} ${rightShoulder}%, rgba(192, 132, 252, 0.3) 100%)`;
};

const PREVIEW_TRANSITION_LABELS: Record<ClipTransitionType, string> = {
  dissolve: 'ディゾルブの影響範囲',
  'fade-black': '黒フェードの影響範囲',
  'fade-white': '白フェードの影響範囲',
};

type ExportPhase = 'preparing' | 'rendering' | 'finalizing';

type PreparationStage = 'initializing' | 'audioAnalysis' | 'audioMix' | 'encoding';

const PREPARATION_STAGE_COPY: Record<
  PreparationStage,
  { description: string }
> = {
  initializing: {
    description: '書き出しに必要な準備を進めています。',
  },
  audioAnalysis: {
    description: '同じ動画が複数ある場合は解析結果を再利用します。',
  },
  audioMix: {
    description: 'BGM とナレーションをタイムラインへ配置しています。',
  },
  encoding: {
    description: '映像生成を始める前の確認を行っています。',
  },
};

const PREPARATION_STAGE_BOUNDARIES = {
  initializingEnd: 2,
  audioAnalysisEnd: 5,
  audioMixEnd: 7,
} as const;

const resolvePreparationStage = (step: ExportPreparationStep | null): PreparationStage => {
  if (step === null || step <= PREPARATION_STAGE_BOUNDARIES.initializingEnd) return 'initializing';
  if (step <= PREPARATION_STAGE_BOUNDARIES.audioAnalysisEnd) return 'audioAnalysis';
  if (step <= PREPARATION_STAGE_BOUNDARIES.audioMixEnd) return 'audioMix';
  return 'encoding';
};

interface PreviewSectionProps {
  appFlavor: AppFlavor;
  supportsShowSaveFilePicker: boolean;
  mediaItems: MediaItem[];
  bgm: AudioTrack | null;
  narrations: NarrationClip[];
  canvasRef: RefObject<HTMLCanvasElement | null>;
  currentTime: number;
  /** 出力全体の長さ（クリップ + エンドロール） */
  totalDuration: number;
  /** クリップだけの長さ。エンドロール区間の境界に使う */
  clipsDuration?: number;
  isPlaying: boolean;
  isProcessing: boolean;
  exportPreparationStep: ExportPreparationStep | null;
  isLoading: boolean;
  loadingLabel?: string;
  exportUrl: string | null;
  exportExt: string | null;
  onSeekChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onSeekStart: () => void;
  onSeekEnd: () => void;
  /** 波形タップ・無音区間ジャンプからの絶対時刻シーク（Issue #217） */
  onSeekToTime: (time: number) => void;
  /** 音割れの自動調整（音割れの注意に「音量を自動調整」ボタンを出す） */
  onFixClipping?: () => void;
  /**
   * シークバー直下の音量波形を出せる環境か。
   * iOS Safari は decodeAudioData が不安定なため false（波形なしで従来どおり動く）。
   */
  supportsTimelineWaveform: boolean;
  /** 波形データ（TurtleVideo が生成し、キャプションのタイミング打ちバーとも共有する） */
  timelineWaveform: TimelineWaveformData;
  onTogglePlay: () => void;
  /** 再生時計の最新値を基準にした相対シーク（Issue #236）。 */
  onSeekBy?: (seconds: number) => void;
  onDismissFloatingPreview?: () => void;
  floatingPreviewBlocked?: boolean;
  floatingPreviewBottomObstructionRef?: RefObject<HTMLDivElement | null>;
  floatingPreviewBottomObstructionActive?: boolean;
  onStop: () => void;
  onExport: () => void;
  onDownload: () => void;
  /** 後方互換用（現在は上部グローバルヘッダーに配置） */
  onClearAll?: () => void;
  onCapture: () => void;
  onExportFinalizeTimeout?: () => void;
  onOpenHelp: () => void;
  formatTime: (seconds: number) => string;
  /** プロジェクト全体ポスター（アプリ内表示用。OS アイコンとは別） */
  projectPosterMode: 'auto' | 'manual';
  projectPosterTimelineTime: number;
  projectPosterDataUrl: string | null;
  projectPosterAspectRatio: AspectRatio;
  onSetProjectPosterFromCurrent: () => void;
  onResetProjectPosterToAuto: () => void;
  /** Issue #114: 書き出し内容（完成動画 / キャプションのみ） */
  exportOutputOptions: ExportOutputOptions;
  onExportOutputOptionsChange: (next: ExportOutputOptions) => void;
  /** キャプションのみが使えるフレーバーか（standard のみ true） */
  supportsCaptionLayerExport: boolean;
  /** 字幕ファイルのみダウンロード（キャプションがあるとき） */
  onDownloadSubtitles?: () => void;
  hasCaptionsForSubtitleExport?: boolean;
  /** 動画素材の fps の内訳（フレームレートの案内用。60fps 相当は 50fps 以上） */
  sourceFrameRateKind?: SourceFrameRateKind;
}

/**
 * プレビューセクションコンポーネント
 */
const PreviewSection: React.FC<PreviewSectionProps> = ({
  appFlavor,
  supportsShowSaveFilePicker,
  mediaItems,
  canvasRef,
  currentTime,
  totalDuration,
  clipsDuration,
  isPlaying,
  isProcessing,
  exportPreparationStep,
  isLoading,
  loadingLabel,
  exportUrl,
  exportExt,
  onSeekChange,
  onSeekStart,
  onSeekEnd,
  onSeekToTime,
  onFixClipping,
  supportsTimelineWaveform,
  timelineWaveform,
  onTogglePlay,
  onSeekBy,
  onDismissFloatingPreview,
  floatingPreviewBlocked = false,
  floatingPreviewBottomObstructionRef,
  floatingPreviewBottomObstructionActive = false,
  onStop,
  onExport,
  onDownload,
  onCapture,
  onExportFinalizeTimeout,
  onOpenHelp,
  formatTime,
  projectPosterMode,
  projectPosterTimelineTime,
  projectPosterDataUrl,
  projectPosterAspectRatio,
  onSetProjectPosterFromCurrent,
  onResetProjectPosterToAuto,
  exportOutputOptions,
  onExportOutputOptionsChange,
  supportsCaptionLayerExport,
  onDownloadSubtitles,
  hasCaptionsForSubtitleExport = false,
  sourceFrameRateKind = 'none',
}) => {
  const isDesktopTwoColumn = useIsDesktopTwoColumn();
  const log = useLogStore.getState();
  const canvasWidth = useCanvasStore((s) => s.width);
  const canvasHeight = useCanvasStore((s) => s.height);
  const exportWidth = useCanvasStore((s) => s.exportWidth);
  const exportHeight = useCanvasStore((s) => s.exportHeight);
  const exportLivePreviewEnabled = useCanvasStore((s) => s.exportLivePreviewEnabled);
  const aspectRatio = useCanvasStore((s) => s.aspectRatio);
  const exportFrameRate = useCanvasStore((s) => s.exportFrameRate);
  const setExportFrameRate = useCanvasStore((s) => s.setExportFrameRate);
  const exportFrameInterpolation = useCanvasStore((s) => s.exportFrameInterpolation);
  const setExportFrameInterpolation = useCanvasStore((s) => s.setExportFrameInterpolation);
  const outputSizeBadge = useMemo(
    () => formatCanvasSizeBadge(exportWidth, exportHeight),
    [exportWidth, exportHeight],
  );
  const previewAspectCss = canvasWidth > 0 && canvasHeight > 0 ? `${canvasWidth} / ${canvasHeight}` : '16 / 9';
  const isTallOrSquarePreview = canvasHeight > canvasWidth || (canvasWidth > 0 && canvasHeight / canvasWidth >= 0.72);
  const posterAspect = projectPosterAspectRatio === 'portrait'
    ? 9 / 16
    : projectPosterAspectRatio === 'landscape'
      ? 16 / 9
      : resolveThumbnailAspectRatio(canvasWidth, canvasHeight);
  const posterCompactSize = resolveCompactPosterBoxSize(posterAspect);
  const posterHoverSize = resolveHoverPreviewBoxSize(posterAspect);
  const normalPreviewRef = useRef<HTMLDivElement>(null);
  const floatingCanvasHostRef = useRef<HTMLDivElement>(null);
  const floatingButtonRef = useRef<HTMLButtonElement>(null);
  const restoreFloatingFocusRef = useRef(false);
  const retreatingForExportRef = useRef(false);
  // Portal の対象自体を変えると Canvas が再生成される。対象は固定し、その親だけ移す。
  const [canvasContainer] = useState(() => {
    const element = document.createElement('div');
    Object.assign(element.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
    return element;
  });
  const floating = useFloatingPreview(
    normalPreviewRef,
    mediaItems.length > 0 && totalDuration > 0 && !isProcessing && !exportUrl && !floatingPreviewBlocked,
    floatingPreviewBottomObstructionRef,
    floatingPreviewBottomObstructionActive,
  );
  const isProcessingRef = useRef(isProcessing);
  isProcessingRef.current = isProcessing;
  const closeFloatingPreview = useCallback(() => {
    // 手動で閉じる場合だけ一時停止する。画面内復帰や export による自動退避とは分ける。
    onDismissFloatingPreview?.();
    restoreFloatingFocusRef.current = true;
    floating.close();
  }, [onDismissFloatingPreview, floating.close]);
  const finishFloatingSeek = useCallback(() => {
    // export の開始で slider が外れる際、seek の復帰処理から再生を開始させない。
    if (!isProcessingRef.current && !retreatingForExportRef.current) onSeekEnd();
  }, [onSeekEnd]);
  const exportFromPreview = useCallback(() => {
    if (floating.isOpen) {
      retreatingForExportRef.current = true;
      try {
        // 高速な export でも処理開始前に UI を外し、同じ Canvas を通常枠へ戻す。
        flushSync(() => floating.close());
      } finally {
        retreatingForExportRef.current = false;
      }
    } else {
      // 通常枠で一時非表示の間も、書き出し後にミニが自動復元しないよう意図を解除。
      floating.close();
    }
    onExport();
  }, [floating.isOpen, floating.close, onExport]);
  const seekFloatingBy = (seconds: number) => {
    if (onSeekBy) onSeekBy(seconds);
    else onSeekToTime(Math.max(0, Math.min(totalDuration, currentTime + seconds)));
  };
  useLayoutEffect(() => {
    const host = floating.isOpen ? floatingCanvasHostRef.current : normalPreviewRef.current;
    if (host && canvasContainer.parentElement !== host) host.prepend(canvasContainer);
    if (!floating.isOpen && restoreFloatingFocusRef.current) {
      restoreFloatingFocusRef.current = false;
      floatingButtonRef.current?.focus({ preventScroll: true });
    }
  }, [canvasContainer, floating.isOpen]);
  useLayoutEffect(() => () => { canvasContainer.remove(); }, [canvasContainer]);
  const [isVideoOutputOptionsOpen, setIsVideoOutputOptionsOpen] = useState(false);
  const canAlphaWebm = useMemo(() => canAttemptAlphaWebmExport(), []);
  /**
   * シークバーの色帯。
   *
   * ディゾルブはクリップを重ねるためタイムラインが縮む（5秒+5秒＋1秒ディゾルブ＝9秒）。
   * 単純に duration を並べると 10 秒ぶんの帯になり、実際の尺と表示がずれるため、
   * **transitionTimeline の実レンジ（start/end）から絶対配置で描く**。
   * トランジション区間は、影響の強さが分かる紫系グラデーションで示す。
   */
  const previewTimelineSegments = useMemo(() => {
    const ranges = computeTransitionTimelineRanges(mediaItems);
    let imageSegmentIndex = 0;

    return mediaItems.map((item, index) => {
      const range = ranges[index];
      const segment = {
        item,
        index,
        start: range?.start ?? 0,
        end: range?.end ?? 0,
        imageSegmentIndex: item.type === 'image' ? imageSegmentIndex : null,
      };

      if (item.type === 'image') {
        imageSegmentIndex += 1;
      }

      return segment;
    });
  }, [mediaItems]);

  /**
   * シークバー上へ重ねるトランジションの影響範囲。
   * ディゾルブは実際のオーバーラップ区間、フェードは境界前後 duration/2 秒を使う。
   */
  const previewTransitionSegments = useMemo(() => {
    const ranges = computeTransitionTimelineRanges(mediaItems);
    const compareRoles = resolveSplitCompareRoles(mediaItems);
    const segments: PreviewTransitionSegment[] = [];
    for (let i = 0; i < ranges.length - 1; i++) {
      const current = ranges[i];
      const next = ranges[i + 1];
      if (!current || !next) continue;
      // 並べて比較の境界（ペア内）は切り替え効果を使わない
      if (compareRoles[i] === 'head') continue;

      const transition = mediaItems[i]?.transitionToNext;
      if (!transition) continue;

      if (transition.type === 'dissolve') {
        // 次クリップが前クリップの終端より早く始まっていれば、その差が重なり。
        if (next.start < current.end) {
          segments.push({
            key: `${current.id}-${next.id}`,
            type: transition.type,
            start: next.start,
            end: current.end,
          });
        }
        continue;
      }

      // 描画エンジンと同じく、フェード時間は境界の前後へ半分ずつ配分する。
      // 並べて比較の後ろの境界は、ペアの長いほうの終わり（= 次のカードの開始）。
      const halfDuration = Math.max(0.05, transition.duration / 2);
      const boundary = compareRoles[i] === 'partner' ? next.start : current.end;
      const start = Math.max(current.start, boundary - halfDuration);
      const end = Math.min(next.end, boundary + halfDuration);
      if (!(end > start)) continue;
      segments.push({
        key: `${current.id}-${next.id}`,
        type: transition.type,
        start,
        end,
        peakPercent: ((boundary - start) / (end - start)) * 100,
      });
    }
    return segments;
  }, [mediaItems]);

  /** 並べて比較（同時再生）の区間。シークバーへ斜線で重ねる */
  const previewSplitCompareSegments = useMemo(() => {
    const ranges = computeTransitionTimelineRanges(mediaItems);
    const roles = resolveSplitCompareRoles(mediaItems);
    const segments: Array<{ key: string; start: number; end: number }> = [];
    roles.forEach((role, index) => {
      if (role !== 'head') return;
      const head = ranges[index];
      const partner = ranges[index + 1];
      if (!head || !partner) return;
      const end = Math.max(head.end, partner.end);
      if (!(end > head.start)) return;
      segments.push({ key: `${head.id}-${partner.id}`, start: head.start, end });
    });
    return segments;
  }, [mediaItems]);

  /** エンドロール区間（クリップ終端〜総尺）。無効なら null */
  const previewEndrollSegment = useMemo(() => {
    if (!Number.isFinite(clipsDuration)) return null;
    const start = clipsDuration as number;
    if (!(totalDuration > start)) return null;
    return { start, end: totalDuration };
  }, [clipsDuration, totalDuration]);
  const areVideoOutputOptionsLocked = isProcessing || Boolean(exportUrl);

  const setContentMode = useCallback((contentMode: ExportContentMode) => {
    if (areVideoOutputOptionsLocked) return;
    if (contentMode === 'caption-layer' && !hasCaptionsForSubtitleExport) return;
    onExportOutputOptionsChange({ ...exportOutputOptions, contentMode });
  }, [
    areVideoOutputOptionsLocked,
    exportOutputOptions,
    hasCaptionsForSubtitleExport,
    onExportOutputOptionsChange,
  ]);

  const setCaptionLayerFormat = useCallback((captionLayerFormat: CaptionLayerVideoFormat) => {
    if (areVideoOutputOptionsLocked) return;
    onExportOutputOptionsChange({ ...exportOutputOptions, captionLayerFormat });
  }, [areVideoOutputOptionsLocked, exportOutputOptions, onExportOutputOptionsChange]);

  const setIncludeSubtitles = useCallback((includeSubtitles: boolean) => {
    if (areVideoOutputOptionsLocked) return;
    onExportOutputOptionsChange({ ...exportOutputOptions, includeSubtitles });
  }, [areVideoOutputOptionsLocked, exportOutputOptions, onExportOutputOptionsChange]);

  const handleExportFrameRateChange = useCallback((frameRate: ExportFrameRate) => {
    if (areVideoOutputOptionsLocked) return;
    setExportFrameRate(frameRate);
  }, [areVideoOutputOptionsLocked, setExportFrameRate]);

  const handleExportFrameInterpolationChange = useCallback((enabled: boolean) => {
    if (areVideoOutputOptionsLocked) return;
    setExportFrameInterpolation(enabled);
  }, [areVideoOutputOptionsLocked, setExportFrameInterpolation]);

  const applyProtectedSeekValue = useCallback(
    (seekTime: number) => {
      onSeekChange({
        target: { value: String(seekTime) },
      } as React.ChangeEvent<HTMLInputElement>);
    },
    [onSeekChange],
  );

  // canvas.width / canvas.height をセットすると内容がクリアされるので、
  // 実際にサイズが変わるときだけ書き換える（毎レンダリングでの再代入を避ける）。
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== canvasWidth) {
      canvas.width = canvasWidth;
    }
    if (canvas.height !== canvasHeight) {
      canvas.height = canvasHeight;
    }
  }, [canvasWidth, canvasHeight, canvasRef]);
  const [exportPhase, setExportPhase] = useState<ExportPhase>('preparing');
  const [isCapturePressed, setIsCapturePressed] = useState(false);
  const lastObservedTimeRef = useRef<number>(currentTime);
  const hasExportProgressRef = useRef<boolean>(false);
  const flashTimeoutRef = useRef<number | null>(null);
  const exportStartedAtRef = useRef<number | null>(null);
  const exportButtonStateRef = useRef<'download' | 'processing' | 'create' | null>(null);
  const exportFinalizingStartedAtRef = useRef<number | null>(null);
  const hasTriggeredFinalizingTimeoutRef = useRef(false);
  const [processingNowMs, setProcessingNowMs] = useState(() => Date.now());
  const isFinalizingExport =
    isProcessing
    && totalDuration > 0
    && currentTime >= totalDuration - EXPORT_FINALIZING_EPSILON_SEC
    && !exportUrl;

  useEffect(() => {
    if (!isProcessing) {
      setExportPhase('preparing');
      lastObservedTimeRef.current = currentTime;
      hasExportProgressRef.current = false;
      return;
    }

    const delta = currentTime - lastObservedTimeRef.current;
    const renderingReadyTime = totalDuration > 0
      ? Math.min(EXPORT_RENDERING_READY_TIME_SEC, Math.max(0.05, totalDuration * 0.1))
      : EXPORT_RENDERING_READY_TIME_SEC;

    // Export 開始時に前回の停止位置から 0 秒へ戻る巻き戻しは、進捗ではなく準備フェーズとして扱う。
    if (delta <= -0.05) {
      lastObservedTimeRef.current = currentTime;
      hasExportProgressRef.current = false;
      return;
    }

    if (delta >= 0.05) {
      lastObservedTimeRef.current = currentTime;
      if (currentTime >= renderingReadyTime) {
        hasExportProgressRef.current = true;
      }
    }
  }, [currentTime, isProcessing, totalDuration]);

  useEffect(() => {
    if (!isProcessing) return;

    const updatePhase = () => {
      if (isFinalizingExport) {
        setExportPhase('finalizing');
        return;
      }
      if (!hasExportProgressRef.current) {
        setExportPhase('preparing');
        return;
      }
      setExportPhase('rendering');
    };

    updatePhase();
    const timer = setInterval(updatePhase, 250);
    return () => clearInterval(timer);
  }, [isFinalizingExport, isProcessing]);

  const hasExportUrl = Boolean(exportUrl);
  const exportButtonState: 'download' | 'processing' | 'create' = hasExportUrl
    ? 'download'
    : isProcessing
      ? 'processing'
      : 'create';

  useEffect(() => {
    if (exportButtonStateRef.current === exportButtonState) return;
    exportButtonStateRef.current = exportButtonState;
    log.info('RENDER', '[DIAG-UI] export button state', {
      state: exportButtonState,
      hasExportUrl,
      isProcessing,
    });
  }, [exportButtonState, hasExportUrl, isProcessing, log]);

  useEffect(() => {
    if (isProcessing && !hasExportUrl) {
      if (exportStartedAtRef.current === null) {
        const startedAt = Date.now();
        exportStartedAtRef.current = startedAt;
        setProcessingNowMs(startedAt);
      }
      return;
    }

    exportStartedAtRef.current = null;
    setProcessingNowMs(Date.now());
  }, [exportUrl, hasExportUrl, isProcessing]);

  useEffect(() => {
    if (!isProcessing || hasExportUrl) return undefined;

    const timer = window.setInterval(() => {
      setProcessingNowMs(Date.now());
    }, 1000);

    return () => window.clearInterval(timer);
  }, [exportUrl, hasExportUrl, isProcessing]);

  useEffect(() => {
    if (!isFinalizingExport || hasExportUrl || !isProcessing) {
      exportFinalizingStartedAtRef.current = null;
      hasTriggeredFinalizingTimeoutRef.current = false;
      return;
    }

    if (exportFinalizingStartedAtRef.current === null) {
      exportFinalizingStartedAtRef.current = Date.now();
    }

    if (
      exportFinalizingStartedAtRef.current !== null
      && processingNowMs - exportFinalizingStartedAtRef.current >= EXPORT_FINALIZING_TIMEOUT_MS
      && !hasTriggeredFinalizingTimeoutRef.current
    ) {
      hasTriggeredFinalizingTimeoutRef.current = true;
      onExportFinalizeTimeout?.();
    }
  }, [exportUrl, hasExportUrl, isFinalizingExport, isProcessing, onExportFinalizeTimeout, processingNowMs]);

  useEffect(() => {
    return () => {
      if (flashTimeoutRef.current !== null) {
        window.clearTimeout(flashTimeoutRef.current);
      }
    };
  }, []);

  const exportProgressPct = useMemo(() => {
    if (!isProcessing || totalDuration <= 0) return 0;
    return resolveTimelinePlayheadPercent(currentTime, totalDuration);
  }, [currentTime, isProcessing, totalDuration]);
  const seekPlayheadPercent = resolveTimelinePlayheadPercent(currentTime, totalDuration);

  const preparationStage = resolvePreparationStage(exportPreparationStep);
  const preparationStageCopy = PREPARATION_STAGE_COPY[preparationStage];
  const exportProcessingElapsedSec =
    isProcessing && exportStartedAtRef.current !== null
      ? Math.max(0, Math.floor((processingNowMs - exportStartedAtRef.current) / 1000))
      : 0;
  const exportProcessingElapsedText =
    exportProcessingElapsedSec >= 3 ? `（${exportProcessingElapsedSec}秒経過）` : '';

  const isExportModalOpen = isProcessing || hasExportUrl;
  const exportTriggerLabel = exportOutputOptions.contentMode === 'caption-layer'
    ? 'キャプションのみ書き出し'
    : '動画ファイルを作成';

  const exportModalStageHeadline = useMemo(() => {
    const isCaptionLayer = exportOutputOptions.contentMode === 'caption-layer';
    if (exportPhase === 'preparing') {
      return '書き出し準備中...';
    }
    if (exportPhase === 'finalizing') {
      return '保存ファイルを作成中...';
    }
    return isCaptionLayer ? 'キャプション書き出し中...' : '映像を書き出し中...';
  }, [exportOutputOptions.contentMode, exportPhase]);

  const exportStatusText = useMemo(() => {
    if (!isProcessing) return null;
    if (exportPhase === 'preparing') {
      return `${preparationStageCopy.description}${exportProcessingElapsedText}`;
    }
    if (exportPhase === 'finalizing') {
      return '保存ファイルを作成中...';
    }
    return exportOutputOptions.contentMode === 'caption-layer'
      ? 'キャプション動画を書き出し中です。'
      : '映像を書き出し中です。';
  }, [
    exportOutputOptions.contentMode,
    exportPhase,
    exportProcessingElapsedText,
    isProcessing,
    preparationStageCopy.description,
  ]);

  const renderExportTriggerButton = (placement: 'header' | 'footer') => {
    const isHeader = placement === 'header';
    return (
      <div
        data-testid={`preview-export-actions-${placement}`}
        className={isHeader ? 'flex shrink-0 items-center' : 'flex w-full items-center justify-center'}
      >
        <button
          type="button"
          onClick={exportFromPreview}
          disabled={mediaItems.length === 0 || isExportModalOpen}
          className={`inline-flex ${isHeader ? 'h-9 px-4 text-sm lg:text-[15px]' : 'h-11 w-full max-w-xs px-6 text-[15px]'} items-center justify-center gap-2 rounded-xl bg-blue-600 font-bold tracking-wide text-white shadow-lg shadow-blue-500/25 transition hover:bg-blue-500 hover:shadow-blue-500/35 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none disabled:hover:bg-blue-600 whitespace-nowrap leading-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300/90`}
        >
          <Clapperboard aria-hidden="true" className="h-4 w-4 shrink-0" />
          {exportTriggerLabel}
        </button>
      </div>
    );
  };

  const previewRuntimeNotice = useMemo(
    () => getPreviewRuntimeNotice({ appFlavor, supportsShowSaveFilePicker }),
    [appFlavor, supportsShowSaveFilePicker],
  );
  const uiCapabilities = useMemo(() => getAppFlavorUiCapabilities(appFlavor), [appFlavor]);
  const outputSizeBadgeElement = uiCapabilities.supportsAspectRatioSelection && outputSizeBadge ? (
    <span
      data-testid="preview-output-size-badge"
      title={aspectRatio === 'auto' ? '素材に合わせるモードで決まった出力サイズ' : '現在の出力サイズ'}
      className="rounded-md border border-green-500/35 bg-green-500/10 px-2 py-0.5 font-mono text-[10px] text-green-400 md:text-xs"
    >
      {aspectRatio === 'auto' ? `自動 ${outputSizeBadge}` : outputSizeBadge}
    </span>
  ) : null;
  // フレームレートは完成動画の書き出しだけに効く（キャプションのみは 30fps のまま）
  const showsExportFrameRateOption = uiCapabilities.supportsExportFrameRateSelection
    && exportOutputOptions.contentMode !== 'caption-layer';
  const isHighFrameRateExportSelected = showsExportFrameRateOption
    && exportFrameRate === HIGH_EXPORT_FRAME_RATE;
  // 60fps は普段と違う設定なので、アコーディオンを閉じていても見出しで気づけるようにする
  const outputFrameRateBadgeElement = isHighFrameRateExportSelected ? (
    <span
      data-testid="preview-output-fps-badge"
      title="60fps で書き出します（書き出し時間は約2倍）"
      className="rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300 md:text-xs"
    >
      60fps
    </span>
  ) : null;
  const videoOutputOptionsTrailing = outputSizeBadgeElement || outputFrameRateBadgeElement ? (
    <span className="flex items-center gap-1.5">
      {outputSizeBadgeElement}
      {outputFrameRateBadgeElement}
    </span>
  ) : null;
  const hasLowerFooterContent = mediaItems.length > 0 || !isDesktopTwoColumn;

  const triggerCaptureFeedback = (callback: () => void) => {
    if (flashTimeoutRef.current !== null) {
      window.clearTimeout(flashTimeoutRef.current);
    }
    setIsCapturePressed(true);
    callback();
    flashTimeoutRef.current = window.setTimeout(() => {
      setIsCapturePressed(false);
      flashTimeoutRef.current = null;
    }, 420);
  };

  return (
    <section className="bg-gray-900 rounded-2xl border border-gray-800 overflow-hidden shadow-xl">
      <div
        data-testid="preview-section-header"
        className="px-3 py-2.5 lg:px-4 lg:py-3 border-b border-gray-800 bg-gray-850 flex items-center justify-between gap-2"
      >
        <h2 className="font-bold flex items-center gap-2 text-green-400 md:text-base lg:text-lg shrink-0">
          <span className="w-6 h-6 lg:w-7 lg:h-7 rounded-full bg-green-500/10 flex items-center justify-center text-xs lg:text-sm">
            5
          </span>{' '}
          プレビュー
          <button
            onClick={onOpenHelp}
            className="p-1 rounded-lg transition border border-blue-500/45 bg-blue-500/10 text-blue-300 hover:bg-blue-500/20 hover:text-blue-200"
            title="このセクションの説明"
            aria-label="プレビューセクションの説明"
          >
            <CircleHelp className="w-4 h-4" />
          </button>
        </h2>
        {isDesktopTwoColumn && (
          <div className="flex items-center gap-2 min-w-0">
            {renderExportTriggerButton('header')}
          </div>
        )}
      </div>
      <div
        ref={normalPreviewRef}
        data-testid="normal-preview-canvas"
        style={{ aspectRatio: previewAspectCss }}
        className={
          canvasHeight > canvasWidth
            // 縦長（9:16 / 3:4 等）: 高さ上限つきで中央に収める。
            ? 'relative bg-black group mx-auto max-h-[70vh] h-[70vh] max-w-full'
            : isTallOrSquarePreview
              // 正方形（1:1）・4:3 等: 幅いっぱいだと縦に伸びすぎるため高さ上限付きで中央に収める。
              ? 'relative bg-black group mx-auto max-h-[70vh] w-full max-w-full'
              // 横長（16:9 / 21:9 等）: 従来どおり。
              : 'relative bg-black w-full group'
        }
      >
        {createPortal(<canvas ref={canvasRef} className="w-full h-full object-contain" />, canvasContainer)}
        {mediaItems.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <MonitorPlay className="w-12 h-12 lg:w-16 lg:h-16 text-gray-800" />
          </div>
        )}
        {isLoading && mediaItems.length > 0 && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/50 pointer-events-none">
            <div className="flex flex-col items-center gap-2">
              <Loader className="w-8 h-8 lg:w-10 lg:h-10 text-blue-400 animate-spin" />
              <span className="text-xs lg:text-sm text-gray-300">{loadingLabel ?? '読み込み中...'}</span>
            </div>
          </div>
        )}
        {!isPlaying && !isProcessing && !isLoading && mediaItems.length > 0 && (
          <button
            onClick={onTogglePlay}
            className="absolute inset-0 m-auto w-14 h-14 lg:w-16 lg:h-16 bg-white/20 hover:bg-white/30 backdrop-blur rounded-full flex items-center justify-center text-white transition-transform active:scale-95"
          >
            <Play className="w-6 h-6 lg:w-8 lg:h-8 fill-current ml-1" />
          </button>
        )}
      </div>
      {/* 音割れの注意は、出たときに再生ボタンを押し下げないよう order で再生ボタンの下へ置く */}
      <div className="flex flex-col p-4 lg:p-5 bg-gray-900 border-t border-gray-800">
        {/* 現在位置・総尺とも 1/100 秒まで表示する。
            ・「分:秒」だけだと 3.00〜3.99 秒がすべて 0:03 に潰れ、スライダーを動かしても
              数字が変わらないように見える。
            ・総尺も同じ桁で出す必要がある。10.5 秒の動画を floor して「0:10」と出すと、
              終端まで再生したとき現在位置が「0:10.50」となり、**現在位置のほうが総尺より
              大きく見える**という矛盾が起きるため（左右で必ず桁を揃える）。
            再生時計（currentTimeRef）と Canvas は毎 rAF 進む。UI の currentTime は
            約 50ms 間隔で間引いて公開する（13-226）。表示桁を増やしても描画回数は変わらない。 */}
        <div className="flex justify-between text-[10px] md:text-xs lg:text-sm font-mono text-gray-400 mb-2">
          <span aria-label={`現在位置 ${formatTimeCentiseconds(currentTime)}`}>
            {formatTimeCentiseconds(currentTime)}
          </span>
          <span aria-label={`全体の長さ ${formatTimeCentiseconds(totalDuration)}`}>
            {formatTimeCentiseconds(totalDuration)}
          </span>
        </div>

        {previewRuntimeNotice && !isProcessing && (
          <div className="mb-3 rounded-xl border border-sky-400/35 bg-linear-to-r from-sky-500/10 via-cyan-500/10 to-emerald-500/10 px-3 py-2.5 lg:px-4 lg:py-3 shadow-[0_6px_20px_rgba(34,211,238,0.12)]">
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 w-6 h-6 rounded-lg border border-sky-300/35 bg-sky-300/10 flex items-center justify-center shrink-0">
                <CircleHelp className="w-3.5 h-3.5 text-sky-200" />
              </div>
              <div>
                <p className="text-[11px] md:text-[12px] lg:text-sm leading-snug font-semibold text-sky-100">
                  {previewRuntimeNotice.title}
                </p>
                <p className="text-[10px] md:text-[11px] lg:text-xs leading-snug text-sky-100/90 mt-0.5">
                  {previewRuntimeNotice.description}
                </p>
              </div>
            </div>
          </div>
        )}
        <div className="relative h-8 w-full select-none">
          <div className="absolute top-3 w-full h-2 bg-gray-800 rounded-full overflow-hidden">
            {/* 実タイムライン（ディゾルブの重なりを反映）に沿って絶対配置で描く */}
            <div className="relative w-full h-full" data-testid="preview-timeline-bar">
              {previewTimelineSegments.map(({ item: v, index: i, start, end, imageSegmentIndex }) => {
                const span = totalDuration > 0 ? ((end - start) / totalDuration) * 100 : 0;
                if (!(span > 0)) return null;
                return (
                  <div
                    key={v.id}
                    style={{
                      position: 'absolute',
                      left: `${(start / totalDuration) * 100}%`,
                      width: `${span}%`,
                      top: 0,
                      bottom: 0,
                    }}
                    className={
                      v.type === 'image'
                        ? `${imageSegmentIndex !== null && imageSegmentIndex % 2 === 0 ? 'bg-yellow-600' : 'bg-orange-500'} border-r border-gray-950/35 opacity-60`
                        : i % 2 === 0
                          ? 'bg-blue-600 opacity-60'
                          : 'bg-blue-500 opacity-60'
                    }
                  />
                );
              })}
              {/* エンドロール区間はクリップとは別の色（スレート）で示す */}
              {previewEndrollSegment && totalDuration > 0 && (
                <div
                  style={{
                    position: 'absolute',
                    left: `${(previewEndrollSegment.start / totalDuration) * 100}%`,
                    width: `${((previewEndrollSegment.end - previewEndrollSegment.start) / totalDuration) * 100}%`,
                    top: 0,
                    bottom: 0,
                  }}
                  className="bg-slate-500 border-l border-gray-950/35 opacity-60"
                />
              )}
              {/* 並べて比較（同時再生）の区間は水色の斜線で示す */}
              {totalDuration > 0 && previewSplitCompareSegments.map((segment) => (
                <div
                  key={segment.key}
                  data-testid="preview-split-compare-segment"
                  role="img"
                  aria-label="2画面表示（同時再生）の区間"
                  title="2画面表示（同時再生）の区間"
                  style={{
                    position: 'absolute',
                    left: `${(segment.start / totalDuration) * 100}%`,
                    width: `${((segment.end - segment.start) / totalDuration) * 100}%`,
                    top: 0,
                    bottom: 0,
                    backgroundImage:
                      'repeating-linear-gradient(135deg, rgba(34, 211, 238, 0.75) 0 3px, rgba(34, 211, 238, 0.15) 3px 7px)',
                  }}
                />
              ))}
              {/* トランジションの影響範囲と強さをグラデーションで最前面へ */}
              {totalDuration > 0 && previewTransitionSegments.map((transition) => (
                <div
                  key={transition.key}
                  data-testid="preview-transition-segment"
                  data-transition-type={transition.type}
                  role="img"
                  aria-label={PREVIEW_TRANSITION_LABELS[transition.type]}
                  title={PREVIEW_TRANSITION_LABELS[transition.type]}
                  style={{
                    position: 'absolute',
                    left: `${(transition.start / totalDuration) * 100}%`,
                    width: `${((transition.end - transition.start) / totalDuration) * 100}%`,
                    top: 0,
                    bottom: 0,
                    backgroundImage: getPreviewTransitionGradient(
                      transition.type,
                      transition.peakPercent,
                    ),
                  }}
                />
              ))}
            </div>
          </div>
          <PreviewSeekSlider
            currentTime={currentTime}
            totalDuration={totalDuration}
            onSeekChange={onSeekChange}
            onSeekStart={onSeekStart}
            onSeekEnd={onSeekEnd}
            className="absolute top-0 w-full h-full cursor-pointer z-10"
            // グローバルな input[type=range]:disabled { opacity: 0.5 } より
            // inline を優先し、書き出し中にネイティブつまみが見えないようにする。
            style={{ opacity: 0, touchAction: 'pan-y pinch-zoom' }}
            disabled={mediaItems.length === 0 || isProcessing}
            ariaLabel="プレビュー位置"
          />
          {mediaItems.length > 0 && (
            <div
              data-testid="preview-seek-thumb"
              className="absolute top-1.5 w-5 h-5 bg-white shadow-lg rounded-full pointer-events-none z-0 border-2 border-gray-200"
              style={{ left: `calc(${seekPlayheadPercent}% - ${PREVIEW_SEEK_THUMB_HALF_PX}px)` }}
            />
          )}
        </div>

        {/*
          音量波形と無音区間ナビゲーション（Issue #217）。
          シークバーと同じ親（この padding 付きコンテナ）の直下に幅 100% で置くので、
          左右の余白・左端・右端・同一時刻の横位置がシークバーと完全に一致する。
        */}
        <TimelineWaveform
          waveform={timelineWaveform}
          totalDuration={totalDuration}
          currentTime={currentTime}
          enabled={supportsTimelineWaveform && mediaItems.length > 0}
          disabled={isProcessing}
          onSeek={onSeekToTime}
          onFixClipping={onFixClipping}
          onSeekStart={onSeekStart}
          onSeekChange={applyProtectedSeekValue}
          onSeekEnd={onSeekEnd}
        />

        {/* 並び: [3秒戻る][停止][再生][3秒進む] | [キャプチャ]。秒送りは再生操作の両隣、
            キャプチャは役割が違うので少し離して右端に置く。 */}
        <div
          className={`mt-4 flex items-center justify-center gap-2.5 sm:gap-4 ${
            hasLowerFooterContent ? 'border-b border-gray-800 pb-5' : ''
          }`}
        >
          <button
            type="button"
            onClick={() => seekFloatingBy(-PREVIEW_SKIP_SECONDS)}
            disabled={mediaItems.length === 0 || isLoading || isProcessing}
            title={`${PREVIEW_SKIP_SECONDS}秒戻る`}
            aria-label={`${PREVIEW_SKIP_SECONDS}秒戻る`}
            className={`${PREVIEW_ICON_BUTTON_BASE} ${PREVIEW_STOP_BUTTON}`}
          >
            <RotateCcw className="w-5 h-5 lg:w-6 lg:h-6" strokeWidth={1.75} />
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 flex items-center justify-center pt-px text-[8px] lg:text-[9px] font-bold"
            >
              {PREVIEW_SKIP_SECONDS}
            </span>
          </button>
          <button
            type="button"
            onClick={onStop}
            disabled={mediaItems.length === 0 || isLoading}
            title="プレビューを停止"
            aria-label="プレビューを停止"
            className={`${PREVIEW_ICON_BUTTON_BASE} ${PREVIEW_STOP_BUTTON}`}
          >
            <Square className="w-5 h-5 lg:w-6 lg:h-6 fill-current" />
          </button>
          <button
            onClick={onTogglePlay}
            disabled={mediaItems.length === 0 || isLoading}
            aria-label={isPlaying ? 'プレビューを一時停止' : 'プレビューを再生'}
            className={`flex h-11 w-11 lg:h-14 lg:w-14 shrink-0 items-center justify-center rounded-full transition shadow-lg ${isLoading ? 'bg-gray-700 text-gray-400 cursor-wait' : isPlaying ? 'bg-gray-700 text-white hover:bg-gray-600' : 'bg-blue-600 text-white hover:bg-blue-500'}`}
          >
            {isLoading ? <Loader className="w-5 h-5 lg:w-6 lg:h-6 animate-spin" /> : isPlaying ? <Pause className="w-5 h-5 lg:w-6 lg:h-6" /> : <Play className="w-5 h-5 lg:w-6 lg:h-6 translate-x-px" />}
          </button>
          <button
            type="button"
            onClick={() => seekFloatingBy(PREVIEW_SKIP_SECONDS)}
            disabled={mediaItems.length === 0 || isLoading || isProcessing}
            title={`${PREVIEW_SKIP_SECONDS}秒進む`}
            aria-label={`${PREVIEW_SKIP_SECONDS}秒進む`}
            className={`${PREVIEW_ICON_BUTTON_BASE} ${PREVIEW_STOP_BUTTON}`}
          >
            <RotateCw className="w-5 h-5 lg:w-6 lg:h-6" strokeWidth={1.75} />
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 flex items-center justify-center pt-px text-[8px] lg:text-[9px] font-bold"
            >
              {PREVIEW_SKIP_SECONDS}
            </span>
          </button>
          {/* キャプチャは再生操作から少し離す */}
          <span aria-hidden className="mx-0.5 sm:mx-1 h-8 w-px bg-gray-700/80" />
          <button
            type="button"
            onClick={() => triggerCaptureFeedback(onCapture)}
            disabled={mediaItems.length === 0 || isProcessing || isLoading}
            title="プレビューをキャプチャ"
            aria-label="プレビューをキャプチャ"
            className={`${PREVIEW_ICON_BUTTON_BASE} ${PREVIEW_CAPTURE_BUTTON} ${
              isCapturePressed
                ? 'animate-preview-capture-press bg-emerald-700 text-white border-emerald-400/90 shadow-[0_0_0_4px_rgba(167,243,208,0.42),0_0_26px_rgba(16,185,129,0.52)]'
                : ''
            }`}
          >
            <Camera className="w-5 h-5 lg:w-6 lg:h-6" />
          </button>
        </div>
        {hasLowerFooterContent && (
        <div className="order-2 mt-5 flex flex-col gap-4">
          {/* サムネイルと動画書き出し設定を一か所にまとめる */}
          {mediaItems.length > 0 && (
            <div className="overflow-hidden rounded-lg border border-gray-700/70 bg-gray-850/80">
              <SettingsAccordionHeader
                title="動画出力オプション"
                isOpen={isVideoOutputOptionsOpen}
                controlsId="video-output-options"
                trailing={videoOutputOptionsTrailing}
                onToggle={() => setIsVideoOutputOptionsOpen((open) => !open)}
              />
              {isVideoOutputOptionsOpen && (
                <div
                  id="video-output-options"
                  className="space-y-4 border-t border-gray-700/60 px-3 py-3"
                >
                  {exportUrl && (
                    <div className="rounded-lg border border-emerald-600/40 bg-emerald-950/30 px-3 py-2">
                      <p className="text-[10px] font-semibold text-emerald-200 md:text-xs">
                        この設定で動画を作成済みです
                      </p>
                      <p className="mt-0.5 text-[10px] leading-snug text-emerald-200/70 md:text-[11px]">
                        設定変更には「編集に戻る」ボタンで生成済み動画を解除してください。
                      </p>
                    </div>
                  )}

                  {uiCapabilities.supportsProjectPoster && (
                    <section aria-labelledby="project-poster-heading">
                    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-1">
                      <p
                        id="project-poster-heading"
                        className="text-[10px] font-medium text-gray-300 md:text-xs"
                      >
                        サムネイル設定
                      </p>
                      <span className="text-[9px] text-gray-500 md:text-[10px]">
                        {projectPosterMode === 'manual' ? '手動' : '自動'}・{formatTime(projectPosterTimelineTime)}
                      </span>
                    </div>
                    <div className="flex items-start gap-3">
                      <ThumbnailZoomPreview
                        src={projectPosterDataUrl}
                        alt="プロジェクトのサムネイル"
                        title={
                          projectPosterMode === 'manual'
                            ? `手動設定（${formatTime(projectPosterTimelineTime)}）`
                            : `自動設定（${formatTime(projectPosterTimelineTime)}）`
                        }
                        compactClassName="flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-gray-600/70 bg-black"
                        compactStyle={{
                          width: posterCompactSize.width,
                          height: posterCompactSize.height,
                        }}
                        hoverWidth={posterHoverSize.width}
                        hoverHeight={posterHoverSize.height}
                        lightboxTitle="プロジェクトのサムネイル"
                        testIdPrefix="project-poster"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={onSetProjectPosterFromCurrent}
                            disabled={areVideoOutputOptionsLocked || isLoading}
                            className="flex min-h-9 items-center gap-1 rounded-lg border border-gray-700 bg-gray-800 px-2.5 text-[10px] text-gray-200 transition hover:border-amber-500/60 hover:text-amber-100 disabled:cursor-not-allowed disabled:opacity-30 md:text-xs"
                            title="プレビューに表示中のフレームをプロジェクトのサムネイルに設定"
                          >
                            <ImageIcon className="h-3.5 w-3.5" />
                            {projectPosterMode === 'manual'
                              ? '現在のフレームで再設定'
                              : '現在のフレームをサムネイルに設定'}
                          </button>
                          {projectPosterMode === 'manual' && (
                            <button
                              type="button"
                              onClick={onResetProjectPosterToAuto}
                              disabled={areVideoOutputOptionsLocked || isLoading}
                              className="flex min-h-9 items-center gap-1 rounded-lg border border-gray-700 bg-gray-800 px-2.5 text-[10px] text-gray-200 transition hover:border-blue-500/60 hover:text-blue-100 disabled:cursor-not-allowed disabled:opacity-30 md:text-xs"
                              title="タイムライン先頭フレームを自動取得。先頭が黒いときは直後のフレーム"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              自動設定に戻す
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                    </section>
                  )}

                  {supportsCaptionLayerExport && (
                    <section
                      aria-labelledby="export-content-heading"
                      className="space-y-3 border-t border-gray-700/60 pt-3"
                    >
                      <div>
                        <p
                          id="export-content-heading"
                          className="mb-1.5 text-[10px] font-medium text-gray-300 md:text-xs"
                        >
                          出力内容
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {(
                            [
                              { value: 'composite' as const, label: '完成動画' },
                              { value: 'caption-layer' as const, label: 'キャプションのみ' },
                            ] as const
                          ).map((option) => {
                            const selected = exportOutputOptions.contentMode === option.value;
                            const unavailableWithoutCaptions =
                              option.value === 'caption-layer'
                              && !hasCaptionsForSubtitleExport;
                            return (
                              <button
                                key={option.value}
                                type="button"
                                disabled={
                                  areVideoOutputOptionsLocked
                                  || unavailableWithoutCaptions
                                }
                                title={
                                  unavailableWithoutCaptions
                                    ? 'キャプションを1件以上追加すると選択できます'
                                    : undefined
                                }
                                onClick={() => setContentMode(option.value)}
                                className={`min-h-9 rounded-lg border px-2.5 text-[10px] transition disabled:cursor-not-allowed disabled:opacity-50 md:text-xs ${
                                  selected
                                    ? 'border-blue-500/70 bg-blue-600/25 text-blue-100'
                                    : 'border-gray-700 bg-gray-800 text-gray-300 hover:border-gray-500 hover:text-white'
                                }`}
                              >
                                {option.label}
                              </button>
                            );
                          })}
                        </div>
                        <p className="mt-1.5 text-[10px] leading-snug text-gray-500 md:text-[11px]">
                          {exportOutputOptions.contentMode === 'caption-layer'
                            ? 'ベース映像を含めず、キャプションと動画タイトルだけを書き出します。'
                            : '映像・音声・キャプションをまとめて1本の動画ファイルとして書き出します。'}
                        </p>
                        {!hasCaptionsForSubtitleExport && (
                          <p className="mt-1.5 text-[10px] leading-snug text-amber-300/80 md:text-[11px]">
                            キャプションを追加すると選択できます。
                          </p>
                        )}
                      </div>

                      {exportOutputOptions.contentMode === 'caption-layer' && (
                        <>
                          <div>
                            <p className="mb-1.5 text-[10px] font-medium text-gray-400 md:text-xs">
                              キャプション動画の形式
                            </p>
                            <div className="flex flex-col gap-1.5">
                              {(
                                [
                                  'alpha-webm',
                                  'black-matte-mp4',
                                  'luminance-key-mp4',
                                ] as const
                              ).map((format) => {
                                const desc = resolveCaptionLayerFormatDescriptor(format);
                                const unsupported = format === 'alpha-webm' && !canAlphaWebm;
                                const disabled = areVideoOutputOptionsLocked || unsupported;
                                const selected = exportOutputOptions.captionLayerFormat === format;
                                return (
                                  <button
                                    key={format}
                                    type="button"
                                    disabled={disabled}
                                    onClick={() => setCaptionLayerFormat(format)}
                                    className={`rounded-lg border px-2.5 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-40 ${
                                      selected
                                        ? 'border-emerald-500/60 bg-emerald-600/15 text-emerald-50'
                                        : 'border-gray-700 bg-gray-800/80 text-gray-300 hover:border-gray-500'
                                    }`}
                                  >
                                    <span className="block text-[11px] font-semibold md:text-xs">
                                      {desc.label}
                                      {unsupported ? '（この環境では非対応）' : ''}
                                    </span>
                                    <span className="mt-0.5 block text-[10px] leading-snug text-gray-500 md:text-[11px]">
                                      {desc.description}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                            <p className="mt-1.5 text-[10px] leading-snug text-gray-500 md:text-[11px]">
                              背景透過は WebM のみ。MP4 は黒背景または白文字キー用です。
                            </p>
                          </div>
                          <div className="rounded-lg border border-gray-700/80 bg-gray-800/50 px-2.5 py-2">
                            <label
                              className={`flex items-start gap-2 ${
                                areVideoOutputOptionsLocked
                                  ? 'cursor-not-allowed opacity-50'
                                  : 'cursor-pointer'
                              }`}
                            >
                              <input
                                type="checkbox"
                                className="mt-0.5"
                                disabled={areVideoOutputOptionsLocked}
                                checked={exportOutputOptions.includeSubtitles}
                                onChange={(e) => setIncludeSubtitles(e.target.checked)}
                              />
                              <span>
                                <span className="block text-[11px] font-medium text-gray-200 md:text-xs">
                                  字幕ファイル（SRT / VTT）も保存
                                </span>
                                <span className="mt-0.5 block text-[10px] leading-snug text-gray-400 md:text-xs">
                                  SRT / VTT を動画と一緒に保存し、他の編集ソフトで使えます。
                                </span>
                              </span>
                            </label>
                            {hasCaptionsForSubtitleExport &&
                              onDownloadSubtitles &&
                              !isProcessing && (
                              <button
                                type="button"
                                onClick={onDownloadSubtitles}
                                className="mt-2 w-full rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-[10px] text-gray-300 transition hover:border-indigo-500/50 hover:text-indigo-100 md:text-xs"
                              >
                                字幕ファイルだけダウンロード
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </section>
                  )}

                  {showsExportFrameRateOption && (
                    <section
                      aria-labelledby="export-frame-rate-heading"
                      className="border-t border-gray-700/60 pt-3"
                    >
                      <p
                        id="export-frame-rate-heading"
                        className="mb-1.5 text-[10px] font-medium text-gray-300 md:text-xs"
                      >
                        フレームレート
                      </p>
                      <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="export-frame-rate-heading">
                        {(
                          [
                            { value: DEFAULT_EXPORT_FRAME_RATE, label: '30fps（標準）' },
                            { value: HIGH_EXPORT_FRAME_RATE, label: '60fps（なめらか）' },
                          ] as const
                        ).map((option) => {
                          const selected = exportFrameRate === option.value;
                          return (
                            <button
                              key={option.value}
                              type="button"
                              aria-pressed={selected}
                              disabled={areVideoOutputOptionsLocked}
                              onClick={() => handleExportFrameRateChange(option.value)}
                              className={`min-h-9 rounded-lg border px-2.5 text-[10px] transition disabled:cursor-not-allowed disabled:opacity-50 md:text-xs ${
                                selected
                                  ? 'border-blue-500/70 bg-blue-600/25 text-blue-100'
                                  : 'border-gray-700 bg-gray-800 text-gray-300 hover:border-gray-500 hover:text-white'
                              }`}
                            >
                              {option.label}
                            </button>
                          );
                        })}
                      </div>
                      <p className="mt-1.5 text-[10px] leading-snug text-gray-500 md:text-[11px]">
                        60fps は動きがなめらかになりますが、書き出しに動画の長さの約2倍の時間がかかります。
                      </p>
                      {isHighFrameRateExportSelected && (
                        <div className="mt-2 rounded-lg border border-gray-700/80 bg-gray-800/50 px-2.5 py-2">
                          <label
                            className={`flex items-start gap-2 ${
                              areVideoOutputOptionsLocked
                                ? 'cursor-not-allowed opacity-50'
                                : 'cursor-pointer'
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="mt-0.5"
                              data-testid="export-frame-interpolation-toggle"
                              disabled={areVideoOutputOptionsLocked}
                              checked={exportFrameInterpolation}
                              onChange={(e) => handleExportFrameInterpolationChange(e.target.checked)}
                            />
                            <span>
                              <span className="block text-[11px] font-medium text-gray-200 md:text-xs">
                                コマの間を補ってなめらかにする
                              </span>
                              <span className="mt-0.5 block text-[10px] leading-snug text-gray-400 md:text-xs">
                                30fps の動画も、前後のコマから間のコマを作って 60fps らしい動きにします。うまく作れない場面は元のコマを使います。
                              </span>
                            </span>
                          </label>
                          {sourceFrameRateKind === 'mixed' && !exportFrameInterpolation && (
                            <p
                              data-testid="export-frame-interpolation-suggestion"
                              className="mt-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-1.5 text-[10px] leading-snug text-sky-200 md:text-[11px]"
                            >
                              60fps でない動画も含まれています。オンにすると、その動画の動きもなめらかになります。
                            </p>
                          )}
                        </div>
                      )}
                      {(sourceFrameRateKind === 'high' || sourceFrameRateKind === 'mixed') && !isHighFrameRateExportSelected && (
                        <p
                          data-testid="export-frame-rate-suggestion"
                          className="mt-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-1.5 text-[10px] leading-snug text-sky-200 md:text-[11px]"
                        >
                          60fps の動画が含まれています。60fps で書き出すと元のなめらかさを保てます。
                        </p>
                      )}
                    </section>
                  )}
                </div>
              )}
            </div>
          )}

          {!isDesktopTwoColumn && renderExportTriggerButton('footer')}
        </div>
        )}
      </div>
      {floating.available && !floating.isOpen && createPortal(
        <button
          ref={floatingButtonRef}
          type="button"
          onClick={floating.open}
          className="fixed z-[240] h-12 w-12 rounded-full border-2 border-blue-300 bg-blue-600 text-white shadow-lg flex items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-300"
          style={{
            right: 'max(0.75rem, env(safe-area-inset-right))',
            bottom: `calc(0.75rem + env(safe-area-inset-bottom) + ${floating.bottomOffset}px)`,
          }}
          aria-label="ミニプレビューを開く"
          title="ここでプレビュー"
        ><MonitorPlay className="h-6 w-6" /></button>,
        document.body,
      )}
      {floating.isOpen && <FloatingPreview
        canvasHostRef={floatingCanvasHostRef}
        currentTime={currentTime}
        totalDuration={totalDuration}
        isPlaying={isPlaying}
        isLoading={isLoading}
        bottomOffset={floating.bottomOffset}
        focusOnMount={floating.focusOnOpen}
        onTogglePlay={onTogglePlay}
        onStop={onStop}
        onSeekBy={seekFloatingBy}
        onSeekChange={onSeekChange}
        onSeekStart={onSeekStart}
        onSeekEnd={finishFloatingSeek}
        onClose={closeFloatingPreview}
      />}
      <ExportStatusModal
        isOpen={isExportModalOpen}
        mode={hasExportUrl ? 'complete' : 'processing'}
        contentMode={exportOutputOptions.contentMode}
        exportPhase={exportPhase}
        progressPct={exportProgressPct}
        elapsedSec={exportProcessingElapsedSec}
        stageHeadline={exportModalStageHeadline}
        statusDescription={exportStatusText}
        exportExt={exportExt}
        outputSizeLabel={outputSizeBadge}
        durationLabel={totalDuration > 0 ? formatTimeCentiseconds(totalDuration) : null}
        previewCanvasRef={canvasRef}
        canvasWidth={canvasWidth}
        canvasHeight={canvasHeight}
        showLivePreview={exportLivePreviewEnabled}
        onDownload={onDownload}
        onExitToEdit={onStop}
      />
    </section>
  );
};

export default React.memo(PreviewSection);
