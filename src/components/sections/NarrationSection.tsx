/**
 * @file NarrationSection.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description Narration section (multiple clips)
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  Upload,
  Lock,
  Unlock,
  CircleHelp,
  Mic,
  Sparkles,
  ChevronDown,
  ChevronRight,
  ArrowUp,
  ArrowDown,
  Copy,
  Scissors,
  Trash2,
  MapPin,
  FileAudio,
  Edit2,
  Save,
  Captions,
} from 'lucide-react';
import type { NarrationClip } from '../../types';
import { formatNormalizeAdjustment } from '../../utils';
import { getAudioUploadAccept } from '../../utils/platform';
import FileDropOverlay from '../common/FileDropOverlay';
import { useFileDropZone } from '../../hooks/useFileDropZone';
import { useUIStore } from '../../stores/uiStore';
import { SwipeProtectedSlider } from '../SwipeProtectedSlider';
import NumericSliderField from '../common/NumericSliderField';
import { CompactFieldHeader, CompactMuteToggle } from '../common/CompactField';
import AudioEffectField from '../common/AudioEffectField';
import { resolveAuditionRange } from '../../utils/audioEffectAudition';
import { resolveBulkAudioEffect } from '../../utils/audioEffects';
import {
  TIME_SLIDER_STEP_SEC,
  TIME_STEPPER_STEP_SEC,
  formatTimeStepperInput,
  resolveEndTimeInput,
  resolveTimeSliderMax,
  stepEndTime,
} from '../../utils/timeStepperInput';
import NumericStepperInput from '../common/NumericStepperInput';
import { usePlatformCapabilities } from '../../app/PlatformCapabilitiesContext';
import { getAppFlavorUiCapabilities } from '../../app/appFlavorUi';
import { resolveNarrationSplitSourceTime, useAudioStore } from '../../stores/audioStore';
import NarrationWaveform from '../media/NarrationWaveform';
import SettingsAccordionHeader from '../common/SettingsAccordionHeader';
import StableLabel from '../common/StableLabel';

import { MEDIA_VOLUME_MAX } from '../../utils/mediaVolume';
/** キャプションの欄の説明（まだ付いていないとき / 付いているとき） */
const NARRATION_CAPTION_NOTES = [
  '原稿と声を照らし合わせ、話すタイミングで表示します。',
  '開始位置を動かすと、一緒に動きます。トリムしたときは付け直してください。',
] as const;

interface NarrationSectionProps {
  audioSettingsPanel?: React.ReactNode;
  bulkVolumeEnabled?: boolean;
  narrations: NarrationClip[];
  offlineMode: boolean;
  isNarrationLocked: boolean;
  isCaptionLocked: boolean;
  totalDuration: number;
  currentTime: number;
  onToggleNarrationLock: () => void;
  onAddAiNarration: () => void;
  onEditAiNarration: (id: string) => void;
  onNarrationUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  /** セクションへドロップされた音声ファイル（受け付ける形式だけに絞り済み） */
  onDropNarrationFiles?: (files: File[]) => void;
  onRemoveNarration: (id: string) => void;
  onMoveNarration: (id: string, direction: 'up' | 'down') => void;
  onSaveNarration: (id: string) => void;
  onAddCaptionsFromNarration: (id: string) => Promise<void>;
  captionGeneratingNarrationId?: string | null;
  /** 声に合わせたキャプションが付いているナレーション */
  captionedNarrationIds?: ReadonlySet<string>;
  onUpdateStartTime: (id: string, value: string) => void;
  onSetStartTimeToCurrent: (id: string) => void;
  onSetEndTimeToCurrent: (id: string) => void;
  /** プレビュー現在位置で前半・後半へ分割する（Android/PC standard 限定） */
  onSplitNarration?: (id: string) => void;
  onUpdateVolume: (id: string, value: string) => void;
  onToggleMute: (id: string) => void;
  /** 音声エフェクト（undefined で一括設定に従う。standard のみ） */
  onUpdateAudioEffect?: (id: string, effect: NarrationClip['audioEffect']) => void;
  onUpdateTrimStart: (id: string, value: string) => void;
  onUpdateTrimEnd: (id: string, value: string) => void;
  formatTime: (seconds: number) => string;
  onOpenHelp: () => void;
}

const NarrationSection: React.FC<NarrationSectionProps> = ({
  audioSettingsPanel,
  bulkVolumeEnabled = false,
  narrations,
  offlineMode,
  isNarrationLocked,
  isCaptionLocked,
  totalDuration,
  currentTime,
  onToggleNarrationLock,
  onAddAiNarration,
  onEditAiNarration,
  onNarrationUpload,
  onDropNarrationFiles,
  onRemoveNarration,
  onMoveNarration,
  onSaveNarration,
  onAddCaptionsFromNarration,
  captionGeneratingNarrationId = null,
  captionedNarrationIds,
  onUpdateStartTime,
  onSetStartTimeToCurrent,
  onSetEndTimeToCurrent,
  onSplitNarration,
  onUpdateVolume,
  onToggleMute,
  onUpdateAudioEffect,
  onUpdateTrimStart,
  onUpdateTrimEnd,
  formatTime,
  onOpenHelp,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [openTrimMap, setOpenTrimMap] = useState<Record<string, boolean>>({});
  const prevNarrationCountRef = useRef(narrations.length);
  const audioFileAccept = getAudioUploadAccept();
  // 簡単コピーは standard フレーバー（Android/PC）限定機能
  const { isIosSafari } = usePlatformCapabilities();
  const uiCapabilities = getAppFlavorUiCapabilities(isIosSafari ? 'apple-safari' : 'standard');
  const duplicateNarration = useAudioStore((s) => s.duplicateNarration);
  const bulkAudioEffect = useAudioStore((s) => resolveBulkAudioEffect(s.bulkNarrationAudioEffect));
  const canDuplicate = !isIosSafari;
  const isAnyCaptionGenerationRunning = captionGeneratingNarrationId !== null;

  const handleStartTimeChange = useCallback(
    (id: string, val: number) => onUpdateStartTime(id, String(val)),
    [onUpdateStartTime]
  );

  const handleVolumeChange = useCallback(
    (id: string, val: number) => onUpdateVolume(id, String(val)),
    [onUpdateVolume]
  );

  const handleTrimStartChange = useCallback(
    (id: string, val: number) => onUpdateTrimStart(id, String(val)),
    [onUpdateTrimStart]
  );

  const handleTrimEndChange = useCallback(
    (id: string, val: number) => onUpdateTrimEnd(id, String(val)),
    [onUpdateTrimEnd]
  );

  useEffect(() => {
    if (narrations.length > prevNarrationCountRef.current) {
      setIsOpen(true);
    }
    prevNarrationCountRef.current = narrations.length;
  }, [narrations.length]);

  const isAiAddDisabled = isNarrationLocked || offlineMode;

  const showToast = useUIStore((s) => s.showToast);
  const handleDropFiles = useCallback((files: File[]) => {
    onDropNarrationFiles?.(files);
  }, [onDropNarrationFiles]);
  const handleDropRejected = useCallback((rejectedCount: number) => {
    showToast(`音声ではないファイル${rejectedCount}件はナレーションに追加しませんでした`);
  }, [showToast]);
  const { isDragActive, dropZoneProps } = useFileDropZone({
    accept: audioFileAccept,
    disabled: isNarrationLocked,
    onFiles: handleDropFiles,
    onRejected: handleDropRejected,
  });
  const dropProps = onDropNarrationFiles ? dropZoneProps : undefined;

  return (
    <section
      className="relative bg-gray-900 rounded-2xl border border-gray-800 overflow-hidden shadow-xl min-w-0"
      data-testid="narration-section"
      {...dropProps}
    >
      <FileDropOverlay
        active={Boolean(onDropNarrationFiles) && isDragActive}
        disabled={isNarrationLocked}
        label="ナレーションを追加"
        hint="音声ファイル"
        tone="indigo"
        testId="narration-section-drop-overlay"
      />
      <div
        className="p-4 bg-gray-850 border-b border-gray-800 flex justify-between items-center gap-2 cursor-pointer hover:bg-gray-800/50 transition"
        onClick={() => setIsOpen(!isOpen)}
      >
        <h2 className="font-bold flex items-center gap-1.5 md:gap-2 text-indigo-400 md:text-base lg:text-lg min-w-0 flex-1">
          {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
          <span className="w-6 h-6 lg:w-7 lg:h-7 rounded-full bg-indigo-500/10 flex items-center justify-center text-xs lg:text-sm">
            3
          </span>
          <span className="truncate">ナレーション</span>
          {narrations.length > 0 && (
            <span className="shrink-0 text-[10px] font-normal text-indigo-300 md:text-xs">
              ({narrations.length}件)
            </span>
          )}
          <button
            onClick={(e) => {
              e.stopPropagation();
              onOpenHelp();
            }}
            className="p-1 rounded-lg transition border border-blue-500/45 bg-blue-500/10 text-blue-300 hover:bg-blue-500/20 hover:text-blue-200 shrink-0"
            title="このセクションの説明"
            aria-label="ナレーションセクションの説明"
          >
            <CircleHelp className="w-4 h-4" />
          </button>
        </h2>
        <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
          <button
            onClick={onToggleNarrationLock}
            className={`p-1 rounded-lg transition ${isNarrationLocked ? 'bg-red-500/20 text-red-400' : 'bg-gray-700 text-gray-300 hover:text-white hover:bg-gray-600'}`}
            title={isNarrationLocked ? 'ロック解除' : 'ロック'}
            aria-label={
              isNarrationLocked
                ? 'ナレーションセクションのロックを解除'
                : 'ナレーションセクションをロック'
            }
          >
            {isNarrationLocked ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
          </button>
          <button
            onClick={onAddAiNarration}
            disabled={isAiAddDisabled}
            className={`px-2.5 py-1 rounded-lg text-xs md:text-sm font-semibold whitespace-nowrap transition flex items-center gap-1 border ${
              isAiAddDisabled
                ? 'bg-gray-700 border-gray-600 text-gray-400 cursor-not-allowed'
                : 'bg-linear-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 border-indigo-400/40 text-white'
            }`}
            title={
              offlineMode
                ? 'オフラインモードではAIナレーションを追加できません'
                : isNarrationLocked
                  ? 'ロック中はAIナレーションを追加できません'
                  : 'AIナレーションを追加'
            }
          >
            <Sparkles className="w-3 h-3" /> AI
          </button>
          <label
            className={`cursor-pointer bg-emerald-700 hover:bg-emerald-600 border border-emerald-500/45 text-white px-2.5 py-1 rounded-lg text-xs md:text-sm font-semibold whitespace-nowrap transition flex items-center gap-1 ${isNarrationLocked ? 'opacity-50 pointer-events-none' : ''}`}
          >
            <Upload className="w-3 h-3" /> 追加
            <input
              type="file"
              accept={audioFileAccept}
              multiple
              className="hidden"
              onChange={onNarrationUpload}
              disabled={isNarrationLocked}
            />
          </label>
        </div>
      </div>

      {isOpen && (
        <div
          className={`p-3 lg:p-4 space-y-3 ${
            narrations.length > 0
              ? 'max-h-75 max-lg:portrait:max-h-[min(32rem,72svh)]'
              : 'max-h-75'
          } lg:max-h-128 overflow-y-auto custom-scrollbar min-w-0`}
        >
          {audioSettingsPanel}
          {narrations.length === 0 && (
            <div className="text-center py-8 text-gray-600 text-xs md:text-sm border-2 border-dashed border-gray-800 rounded">
              {offlineMode
                ? 'ナレーションはまだありません。追加で作成できます。'
                : 'ナレーションはまだありません。AIまたは追加で作成できます。'}
            </div>
          )}

          {narrations.map((clip, index) => {
            const isAi = clip.sourceType === 'ai';
            const isAiEditDisabled = isNarrationLocked || !isAi || offlineMode;
            const isTrimOpen = openTrimMap[clip.id] ?? false;
            const trimStart = Number.isFinite(clip.trimStart) ? Math.max(0, clip.trimStart) : 0;
            const trimEnd = Number.isFinite(clip.trimEnd)
              ? Math.max(trimStart, Math.min(clip.duration, clip.trimEnd))
              : clip.duration;
            const playableDuration = Math.max(0.05, trimEnd - trimStart);
            const rawEndTime = clip.startTime + playableDuration;
            const canSetCurrentAsEnd = currentTime >= clip.startTime + 0.05;
            const canSplitAtCurrent =
              !isNarrationLocked && resolveNarrationSplitSourceTime(clip, currentTime) !== null;
            const hasEndMarker = totalDuration > 0;
            const clampedEndTime = hasEndMarker
              ? Math.max(0, Math.min(totalDuration, rawEndTime))
              : 0;
            const endMarkerPercent = hasEndMarker ? (clampedEndTime / totalDuration) * 100 : 0;
            const isEndOverflow = rawEndTime > totalDuration;
            const isGeneratingCaptions = captionGeneratingNarrationId === clip.id;
            const hasCaptions = captionedNarrationIds?.has(clip.id) ?? false;

            return (
              <div
                key={clip.id}
                className="p-3 bg-indigo-900/10 border border-indigo-500/20 rounded-xl space-y-3 min-w-0"
              >
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                    <span className="text-xs text-gray-500 font-mono shrink-0">[{index + 1}]</span>
                    {isAi ? (
                      <Mic className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                    ) : (
                      <FileAudio className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    )}
                    <span
                      className="text-xs md:text-sm text-indigo-100 truncate min-w-0 flex-1"
                      title={clip.file.name}
                    >
                      {clip.file.name}
                    </span>
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${isAi ? 'bg-indigo-500/20 text-indigo-200' : 'bg-cyan-500/20 text-cyan-200'}`}
                    >
                      {isAi ? 'AI' : 'FILE'}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => onMoveNarration(clip.id, 'up')}
                      disabled={index === 0 || isNarrationLocked}
                      className="px-2 py-1 bg-gray-700 hover:bg-gray-600 rounded border border-gray-600 text-gray-300 flex items-center gap-0.5 disabled:opacity-30 disabled:transition-none text-[10px] transition"
                      title="上へ移動"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => onMoveNarration(clip.id, 'down')}
                      disabled={index === narrations.length - 1 || isNarrationLocked}
                      className="px-2 py-1 bg-gray-700 hover:bg-gray-600 rounded border border-gray-600 text-gray-300 flex items-center gap-0.5 disabled:opacity-30 disabled:transition-none text-[10px] transition"
                      title="下へ移動"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => onEditAiNarration(clip.id)}
                      disabled={isAiEditDisabled}
                      className="px-2 py-1 bg-gray-700 hover:bg-gray-600 rounded border border-gray-600 text-gray-300 flex items-center gap-0.5 disabled:opacity-30 disabled:transition-none text-[10px] transition"
                      title={
                        !isAi
                          ? '追加したナレーションはAI編集できません'
                          : offlineMode
                            ? 'オフラインモードではAI編集できません'
                            : 'AIで編集'
                      }
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    {canDuplicate && (
                      <button
                        onClick={() => duplicateNarration(clip.id)}
                        disabled={isNarrationLocked || !(clip.file instanceof File)}
                        className="px-2 py-1 bg-blue-900/30 hover:bg-blue-900/50 text-blue-300 rounded border border-blue-800/50 disabled:opacity-30 text-[10px] transition"
                        title="このナレーションをコピー（トリム後の末尾に続けて配置）"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      onClick={() => onRemoveNarration(clip.id)}
                      disabled={isNarrationLocked}
                      className="px-2 py-1 bg-red-900/30 hover:bg-red-900/50 text-red-400 rounded border border-red-800/50 disabled:opacity-30 text-[10px] transition"
                      title="削除"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                    {clip.blobUrl && (
                      <button
                        onClick={() => onSaveNarration(clip.id)}
                        disabled={isNarrationLocked}
                        className="px-2 py-1 bg-gray-700 hover:bg-gray-600 rounded border border-gray-600 text-gray-300 flex items-center gap-0.5 text-[10px] transition disabled:opacity-30"
                        title="音声を保存"
                      >
                        <Save className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {uiCapabilities.supportsNarrationCaptionGeneration && isAi && clip.aiScript?.trim() && (
                  <div className="rounded-lg border border-yellow-500/25 bg-yellow-500/5 p-2.5">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="text-[10px] font-semibold text-yellow-200 md:text-xs">
                          {hasCaptions ? '声に合わせたキャプションが付いています' : '声に合わせてキャプションを表示'}
                        </div>
                        <p className="mt-0.5 text-[10px] leading-relaxed text-gray-400 md:text-xs">
                          <StableLabel wrap reserve={NARRATION_CAPTION_NOTES}>
                            {NARRATION_CAPTION_NOTES[hasCaptions ? 1 : 0]}
                          </StableLabel>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void onAddCaptionsFromNarration(clip.id)}
                        disabled={
                          isNarrationLocked ||
                          isCaptionLocked ||
                          isAnyCaptionGenerationRunning
                        }
                        className="min-h-9 shrink-0 rounded-lg border border-yellow-500/45 bg-yellow-700/70 px-3 py-1.5 text-[10px] font-semibold text-yellow-50 transition hover:bg-yellow-600 disabled:cursor-not-allowed disabled:opacity-40 md:text-xs"
                        title={
                          isNarrationLocked
                            ? 'ナレーションがロックされています'
                            : isCaptionLocked
                            ? 'キャプションがロックされています'
                            : isGeneratingCaptions
                              ? 'ナレーションの声を解析しています'
                            : isAnyCaptionGenerationRunning
                              ? '別のナレーションのキャプションを生成しています'
                            : '声に合わせてキャプションを付ける（通信は使いません）'
                        }
                      >
                        <span className="flex items-center justify-center gap-1.5">
                          <Captions className="h-3.5 w-3.5 shrink-0" />
                          <StableLabel reserve={['キャプションを付け直す']} className="text-center">
                            {isGeneratingCaptions ? '声に合わせています…' : hasCaptions ? 'キャプションを付け直す' : 'キャプションを付ける'}
                          </StableLabel>
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-0.5 px-2">
                  <CompactFieldHeader
                    title=<>開始位置: {formatTime(clip.startTime)}</>
                    info={<span>長さ: {formatTime(playableDuration)}</span>}
                    onReset={() => handleStartTimeChange(clip.id, 0)}
                    resetDisabled={isNarrationLocked || clip.startTime === 0}
                    resetTitle="開始位置を0秒にリセット"
                    resetLabel="ナレーションの開始位置を0秒にリセット"
                  />
                  <div className="flex items-center gap-2">
                    <NumericStepperInput
                      ariaLabel="ナレーションの開始位置"
                      min={0}
                      max={Math.max(0, totalDuration)}
                      step={0.1}
                      value={clip.startTime}
                      onChange={(val) => handleStartTimeChange(clip.id, val)}
                      disabled={isNarrationLocked}
                      unit="秒"
                      inputClassName="w-16 md:w-20 focus:border-indigo-500"
                      afterValue={
                        <div className="relative min-w-0 flex-1 pt-3">
                          {hasEndMarker && (
                            <div
                              className="pointer-events-none absolute top-0 -translate-x-1/2 z-10"
                              style={{ left: `${endMarkerPercent}%` }}
                              aria-hidden="true"
                            >
                              <div
                                className={`w-0 h-0 border-l-[7px] border-r-[7px] border-l-transparent border-r-transparent border-t-[9px] ${isEndOverflow ? 'border-t-amber-400/90' : 'border-t-indigo-300/90'}`}
                              />
                            </div>
                          )}
                          <SwipeProtectedSlider
                            min={0}
                            max={Math.max(0, totalDuration)}
                            step={0.1}
                            value={clip.startTime}
                            onChange={(val) => handleStartTimeChange(clip.id, val)}
                            disabled={isNarrationLocked}
                            className="w-full accent-indigo-500 h-1 bg-gray-700 rounded appearance-none disabled:opacity-50"
                          />
                        </div>
                      }
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pl-3 text-[10px] md:text-xs">
                  <span className="text-gray-500 mr-0.5">プレビュー位置を反映:</span>
                  <button
                    type="button"
                    onClick={() => onSetStartTimeToCurrent(clip.id)}
                    disabled={isNarrationLocked}
                    className="min-h-9 px-2.5 rounded-lg bg-gray-800 border border-gray-700 text-gray-200 hover:border-indigo-500/60 hover:text-indigo-200 disabled:opacity-30 flex items-center gap-1 transition"
                    title={`現在位置(${formatTime(currentTime)})を再生開始に設定`}
                  >
                    <MapPin className="w-3.5 h-3.5" /> 開始
                  </button>
                  <button
                    type="button"
                    onClick={() => onSetEndTimeToCurrent(clip.id)}
                    disabled={isNarrationLocked || !canSetCurrentAsEnd}
                    className="min-h-9 px-2.5 rounded-lg bg-gray-800 border border-gray-700 text-gray-200 hover:border-indigo-500/60 hover:text-indigo-200 disabled:opacity-30 flex items-center gap-1 transition"
                    title={
                      canSetCurrentAsEnd
                        ? `現在位置(${formatTime(currentTime)})を再生終了に設定`
                        : '開始位置より後ろへプレビューを移動してください'
                    }
                  >
                    <MapPin className="w-3.5 h-3.5" /> 終了
                  </button>
                </div>
                {canDuplicate && onSplitNarration && (
                  <div className="px-2">
                    <button
                      type="button"
                      onClick={() => onSplitNarration(clip.id)}
                      disabled={!canSplitAtCurrent}
                      className="min-h-11 w-full rounded-lg border border-indigo-600/80 bg-indigo-900/35 px-2.5 text-xs text-indigo-100 hover:bg-indigo-900/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:opacity-40 flex items-center justify-center gap-1.5 transition"
                      title={
                        isNarrationLocked
                          ? 'ロック中は分割できません'
                          : !(clip.file instanceof File)
                            ? 'このナレーションは分割できません'
                            : canSplitAtCurrent
                              ? `現在位置(${formatTime(currentTime)})で前半・後半へ分割して配置`
                              : 'このナレーションの再生区間内（開始・終了から0.05秒以上内側）へプレビューを移動してください'
                      }
                    >
                      <Scissors className="w-3.5 h-3.5" />
                      現在位置で分割
                    </button>
                  </div>
                )}

                <div className="flex flex-col gap-0.5 rounded-lg bg-gray-800/50 px-2 py-1.5">
                  <CompactFieldHeader
                    title="音量"
                    onReset={() => onUpdateVolume(clip.id, '1')}
                    resetDisabled={isNarrationLocked || bulkVolumeEnabled}
                    resetLabel="音量をリセット"
                    resetTitle="100%へ戻す"
                  />
                    <div className="flex items-center gap-1.5">
                      <CompactMuteToggle muted={clip.isMuted} disabled={isNarrationLocked} onToggle={() => onToggleMute(clip.id)} />
                      <NumericSliderField
                        ariaLabel="ナレーションの音量"
                        min={0}
                        max={MEDIA_VOLUME_MAX * 100}
                        step={5}
                        value={Math.round(clip.volume * 100)}
                        onChange={(val) => handleVolumeChange(clip.id, val / 100)}
                        disabled={isNarrationLocked || clip.isMuted || bulkVolumeEnabled}
                        unit="%"
                        className="flex-1 min-w-0"
                        sliderClassName={`flex-1 min-w-0 accent-indigo-500 h-1 bg-gray-600 rounded appearance-none disabled:opacity-50 ${isNarrationLocked || clip.isMuted || bulkVolumeEnabled ? '' : 'cursor-pointer'}`}
                      />
                    </div>
                </div>
                {bulkVolumeEnabled && (
                  <p className="px-1 text-[10px] leading-relaxed text-blue-300/80 md:text-xs">一括音量設定中のため、ここでは変更できません。</p>
                )}
                {Math.abs((clip.audioNormalizeGain ?? 1) - 1) >= 0.02 && (
                  <div
                    className={`flex items-center gap-1.5 rounded-md px-2 py-1 text-[10px] ${
                      (clip.audioNormalizeGain ?? 1) > 1
                        ? 'bg-emerald-500/15 text-emerald-200'
                        : 'bg-amber-500/15 text-amber-200'
                    }`}
                  >
                    <span className="font-medium">音量揃え</span>
                    <span>{formatNormalizeAdjustment(clip.audioNormalizeGain ?? 1)}</span>
                  </div>
                )}

                {uiCapabilities.supportsAudioEffects && onUpdateAudioEffect && (
                  <AudioEffectField
                    target="ナレーション"
                    accent="indigo"
                    effect={clip.audioEffect}
                    bulkEffect={bulkAudioEffect}
                    disabled={isNarrationLocked}
                    getAuditionSource={() => ({
                      url: clip.url,
                      ...resolveAuditionRange(resolveNarrationSplitSourceTime(clip, currentTime), clip.trimStart, clip.trimEnd),
                      volume: clip.volume * (clip.audioNormalizeGain ?? 1),
                    })}
                    onChange={(effect) => onUpdateAudioEffect(clip.id, effect)}
                  />
                )}

                <div className="rounded-lg border border-gray-700/70 bg-gray-900/30">
                  <SettingsAccordionHeader
                    title="トリミング設定"
                    isOpen={isTrimOpen}
                    disabled={isNarrationLocked}
                    controlsId={`narration-trim-settings-${clip.id}`}
                    onToggle={() => {
                      setOpenTrimMap((prev) => ({
                        ...prev,
                        [clip.id]: !(prev[clip.id] ?? false),
                      }));
                    }}
                  />

                  {isTrimOpen && (
                  <div
                    id={`narration-trim-settings-${clip.id}`}
                    className="px-2 pb-2 space-y-2 border-t border-gray-700/60 pt-2"
                  >
                    {/* 音量波形 + 無音区切り検出（standard フレーバー限定。iOS はデコード失敗しうるため非表示） */}
                    {!isIosSafari && (
                      <NarrationWaveform
                        clip={clip}
                        enabled={isTrimOpen}
                        disabled={isNarrationLocked}
                        trimStart={trimStart}
                        trimEnd={trimEnd}
                        onSetTrimStart={(value) => onUpdateTrimStart(clip.id, String(value))}
                        onSetTrimEnd={(value) => onUpdateTrimEnd(clip.id, String(value))}
                        formatTime={formatTime}
                      />
                    )}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[10px] md:text-xs text-gray-400">
                        <span>トリミング開始: {formatTime(trimStart)}</span>
                        <span>元音声: {formatTime(clip.duration)}</span>
                      </div>
                      <NumericSliderField
                        ariaLabel="ナレーションのトリミング開始"
                        min={0}
                        max={resolveTimeSliderMax(clip.duration, clip.duration)}
                        step={TIME_STEPPER_STEP_SEC}
                        value={trimStart}
                        onChange={(val) => handleTrimStartChange(clip.id, val)}
                        formatDisplayValue={formatTimeStepperInput}
                        disabled={isNarrationLocked}
                        unit="秒"
                        sliderClassName="flex-1 min-w-0 accent-indigo-500 h-1 bg-gray-700 rounded appearance-none disabled:opacity-50"
                        inputClassName="w-16 md:w-20 focus:border-indigo-500"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[10px] md:text-xs text-gray-400">
                        <span>トリミング終了: {formatTime(trimEnd)}</span>
                        <span>範囲: {formatTime(playableDuration)}</span>
                      </div>
                      <NumericSliderField
                        ariaLabel="ナレーションのトリミング終了"
                        min={0}
                        max={resolveTimeSliderMax(clip.duration, clip.duration)}
                        step={TIME_SLIDER_STEP_SEC}
                        stepperStep={TIME_STEPPER_STEP_SEC}
                        value={trimEnd}
                        onChange={(val) => {
                          const next = resolveEndTimeInput(val, {
                            startTime: trimStart,
                            limitSec: clip.duration,
                          });
                          if (next != null) handleTrimEndChange(clip.id, next);
                        }}
                        formatDisplayValue={formatTimeStepperInput}
                        resolveStep={(from, direction) => (
                          stepEndTime(from, direction, {
                            startTime: trimStart,
                            limitSec: clip.duration,
                          }) ?? from
                        )}
                        disabled={isNarrationLocked}
                        unit="秒"
                        sliderClassName="flex-1 min-w-0 accent-indigo-500 h-1 bg-gray-700 rounded appearance-none disabled:opacity-50"
                        inputClassName="w-16 md:w-20 focus:border-indigo-500"
                      />
                    </div>
                  </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};

export default React.memo(NarrationSection);
