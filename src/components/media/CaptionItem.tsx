import React, { useState, useCallback } from 'react';
import { Trash2, Edit2, Check, X, MapPin, Settings, ArrowUp, ArrowDown, ListVideo } from 'lucide-react';
import type { Caption, CaptionSettings } from '../../types';
import NumericSliderField from '../common/NumericSliderField';
import CaptionSettingsModal from '../modals/CaptionSettingsModal';
import {
  CAPTION_TIME_SLIDER_STEP_SEC,
  CAPTION_TIME_STEP_SEC,
  formatCaptionTimeInput,
  isCaptionActiveAtTime,
  isSequentialCaption,
  resolveCaptionEndTimeInput,
  resolveCaptionTimeSliderMax,
  resolveSequentialCaptionSegments,
  stepCaptionEndTime,
} from '../../utils/captionTimeline';
import { hasCaptionIndividualSettings } from '../../utils/captionIndividualSettings';
import type { CaptionFreeSnapshot } from '../../utils/canvas';

interface CaptionItemProps {
  caption: Caption;
  settings: CaptionSettings;
  index: number;
  totalCaptions: number;
  totalDuration: number;
  currentTime: number;
  /**
   * 「プレビュー位置を反映」で確定する再生位置を返す（未指定時は currentTime）。
   * currentTime は再生中に間引いた UI 表示用の値で最大 50ms 古い。
   */
  getLivePlaybackTime?: () => number;
  isLocked: boolean;
  /**
   * メインプレビューの canvas。個別設定モーダルのミニプレビュー用に渡す
   * （モーダルがプレビューを覆って見た目を確認できない問題への対策）。
   */
  previewCanvasRef?: React.RefObject<HTMLCanvasElement | null>;
  /**
   * キャプション抜きのプレビューフレーム（ミニプレビューの転写元）。
   * メインプレビューの canvas はキャプションが焼き込まれているため、
   * そのまま使うと設定中のキャプションと二重に表示される。
   */
  captionFreeSnapshotRef?: React.MutableRefObject<CaptionFreeSnapshot>;
  onUpdate: (id: string, updates: Partial<Omit<Caption, 'id'>>) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, direction: 'up' | 'down') => void;
}

/**
 * キャプションアイテムコンポーネント
 */
const CaptionItem: React.FC<CaptionItemProps> = ({
  caption,
  settings,
  index,
  totalCaptions,
  totalDuration,
  currentTime,
  getLivePlaybackTime,
  isLocked,
  previewCanvasRef,
  captionFreeSnapshotRef,
  onUpdate,
  onRemove,
  onMove,
}) => {
  const readLivePlaybackTime = () => {
    const live = getLivePlaybackTime?.();
    return typeof live === 'number' && Number.isFinite(live) ? live : currentTime;
  };
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState(caption.text);
  const [showSettingsModal, setShowSettingsModal] = useState(false);

  const handleSave = () => {
    // 複数行は時分割表示（1 行ずつ順次表示）として保存する。空行は除去
    const normalized = editText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join('\n');
    if (normalized) {
      onUpdate(caption.id, { text: normalized });
    }
    setIsEditing(false);
  };

  const handleCancel = () => {
    setEditText(caption.text);
    setIsEditing(false);
  };

  const isActive = isCaptionActiveAtTime(caption, currentTime, totalDuration);
  const timeSliderMax = resolveCaptionTimeSliderMax(totalDuration);

  // 複数行テキスト = 時分割表示（1 行ずつ文字数比で順次表示）
  const isSequential = isSequentialCaption(caption);
  const sequentialSegments = isSequential ? resolveSequentialCaptionSegments(caption) : [];

  // バッジとクリア対象は共通ユーティリティを単一ソースにする。
  const hasOverride = hasCaptionIndividualSettings(caption);

  // スワイプ保護用ハンドラ
  const handleStartTimeChange = useCallback(
    (val: number) => {
      if (!isNaN(val) && val >= 0 && val < caption.endTime) {
        onUpdate(caption.id, { startTime: val });
      }
    },
    [caption.id, caption.endTime, onUpdate]
  );

  const handleEndTimeChange = useCallback(
    (val: number) => {
      const next = resolveCaptionEndTimeInput(val, {
        startTime: caption.startTime,
        timelineEndSec: totalDuration,
      });
      if (next != null) onUpdate(caption.id, { endTime: next });
    },
    [caption.id, caption.startTime, totalDuration, onUpdate]
  );

  const resolveEndStep = useCallback(
    (from: number, direction: 1 | -1) => (
      stepCaptionEndTime(from, direction, {
        startTime: caption.startTime,
        timelineEndSec: totalDuration,
      }) ?? from
    ),
    [caption.startTime, totalDuration]
  );

  return (
    <div
      className={`p-3 lg:p-4 rounded-lg border transition ${
        isActive
          ? 'bg-yellow-900/30 border-yellow-500/50'
          : 'bg-gray-800/50 border-gray-700/50'
      }`}
    >
      {/* ヘッダー: 番号とアクション */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <span className="text-xs md:text-sm text-gray-500 font-mono">[{index + 1}]</span>
          {/* 時分割表示（複数行を順次表示）のバッジ */}
          {isSequential && (
            <span
              className="text-[9px] bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded flex items-center gap-0.5"
              title="複数行を表示時間内で 1 行ずつ順番に表示します（文字数で自動配分）"
            >
              <ListVideo className="w-2.5 h-2.5" /> 時分割 {sequentialSegments.length}行
            </span>
          )}
          {/* 個別設定が有効な場合にバッジ表示 */}
          {hasOverride && (
            <span className="text-[9px] bg-yellow-500/20 text-yellow-400 px-1.5 py-0.5 rounded">
              個別設定
            </span>
          )}
        </div>
        <div className="flex gap-1">
          {/* 上へ移動 */}
          <button
            onClick={() => onMove(caption.id, 'up')}
            disabled={index === 0 || isLocked}
            className="px-2 py-1 bg-gray-700 hover:bg-gray-600 rounded border border-gray-600 text-gray-300 flex items-center gap-0.5 disabled:opacity-30 disabled:transition-none text-[10px] transition"
            title="上へ移動"
          >
            <ArrowUp className="w-3 h-3" />
          </button>
          {/* 下へ移動 */}
          <button
            onClick={() => onMove(caption.id, 'down')}
            disabled={index === totalCaptions - 1 || isLocked}
            className="px-2 py-1 bg-gray-700 hover:bg-gray-600 rounded border border-gray-600 text-gray-300 flex items-center gap-0.5 disabled:opacity-30 disabled:transition-none text-[10px] transition"
            title="下へ移動"
          >
            <ArrowDown className="w-3 h-3" />
          </button>
          {/* 設定ボタン */}
          <button
            onClick={() => setShowSettingsModal(true)}
            disabled={isLocked}
            className={`px-2 py-1 rounded border text-[10px] transition disabled:opacity-50 ${
              hasOverride
                ? 'bg-yellow-500/20 border-yellow-500/50 text-yellow-300 hover:bg-yellow-500/30'
                : 'bg-gray-700 hover:bg-gray-600 border-gray-600 text-gray-300'
            }`}
            title="個別設定"
          >
            <Settings className="w-3 h-3" />
          </button>
          {/* 編集ボタン */}
          {!isEditing ? (
            <button
              onClick={() => setIsEditing(true)}
              disabled={isLocked}
              className="px-2 py-1 bg-gray-700 hover:bg-gray-600 rounded border border-gray-600 text-gray-300 flex items-center gap-0.5 text-[10px] transition disabled:opacity-30 disabled:transition-none"
              title="編集"
            >
              <Edit2 className="w-3 h-3" />
            </button>
          ) : (
            // 編集ボタンと同じ場所・同じ大きさで入れ替える（隣のボタンを動かさない）。やめるボタンは入力欄の下に置く
            <button
              onClick={handleSave}
              className="px-2 py-1 bg-green-900/30 hover:bg-green-900/50 text-green-300 rounded border border-green-700/50 flex items-center gap-0.5 text-[10px] transition"
              title="保存"
            >
              <Check className="w-3 h-3" />
            </button>
          )}
          {/* 削除ボタン */}
          <button
            onClick={() => onRemove(caption.id)}
            disabled={isLocked}
            className="px-2 py-1 bg-red-900/30 hover:bg-red-900/50 text-red-400 rounded border border-red-800/50 disabled:opacity-30 text-[10px] transition"
            title="削除"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* テキスト（改行で複数行にすると 1 行ずつ順番に表示される時分割カードになる） */}
      {isEditing ? (
        <div className="mb-2">
          <textarea
            value={editText}
            onChange={(e) => setEditText(e.target.value)}
            onKeyDown={(e) => {
              // Enter は改行（複数行=時分割）。確定は Ctrl/Cmd+Enter か ✓ ボタン
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) handleSave();
              if (e.key === 'Escape') handleCancel();
            }}
            rows={Math.min(5, Math.max(2, editText.split('\n').length + 1))}
            className="w-full bg-gray-700 border border-yellow-500 rounded px-2 py-1 text-sm text-white focus:outline-none resize-y"
            autoFocus
          />
          <div className="mt-0.5 flex items-start justify-between gap-2">
            <p className="text-[9px] text-gray-500">
              改行して複数行にすると、表示時間内で 1 行ずつ順番に表示されます（文字数で自動配分）。Ctrl+Enter で確定
            </p>
            <button
              onClick={handleCancel}
              className="min-h-8 shrink-0 px-2 bg-gray-700 hover:bg-gray-600 rounded border border-gray-600 text-gray-300 flex items-center gap-1 text-[10px] md:text-xs transition"
              title="編集をやめて元に戻す"
            >
              <X className="w-3 h-3" /> キャンセル
            </button>
          </div>
        </div>
      ) : isSequential ? (
        <div className="mb-2 space-y-0.5">
          {sequentialSegments.map((segment, i) => (
            <div key={i} className="flex items-center gap-2 text-sm md:text-base text-white min-w-0">
              <span className="text-[9px] text-yellow-400/80 font-mono shrink-0 w-20 text-right">
                {segment.startTime.toFixed(1)}-{segment.endTime.toFixed(1)}秒
              </span>
              <span className="truncate" title={segment.text}>{segment.text}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm md:text-base text-white mb-2 truncate" title={caption.text}>
          "{caption.text}"
        </p>
      )}

      {/* 時間設定 */}
      <div className="space-y-2">
        {/* 開始時間 */}
        <NumericSliderField
          label="開始:"
          labelClassName="text-gray-400 w-9 shrink-0"
          ariaLabel="キャプションの開始時間"
          min={0}
          max={timeSliderMax}
          step={CAPTION_TIME_STEP_SEC}
          value={caption.startTime}
          onChange={handleStartTimeChange}
          formatDisplayValue={formatCaptionTimeInput}
          disabled={isLocked}
          unit="秒"
          sliderClassName="flex-1 min-w-0 accent-yellow-500 h-1 bg-gray-600 rounded appearance-none disabled:opacity-50"
          inputClassName="w-14 text-white focus:border-yellow-500"
        />

        {/* 終了時間 */}
        <NumericSliderField
          label="終了:"
          labelClassName="text-gray-400 w-9 shrink-0"
          ariaLabel="キャプションの終了時間"
          min={0}
          max={timeSliderMax}
          step={CAPTION_TIME_SLIDER_STEP_SEC}
          stepperStep={CAPTION_TIME_STEP_SEC}
          value={caption.endTime}
          onChange={handleEndTimeChange}
          formatDisplayValue={formatCaptionTimeInput}
          resolveStep={resolveEndStep}
          disabled={isLocked}
          unit="秒"
          sliderClassName="flex-1 min-w-0 accent-yellow-500 h-1 bg-gray-600 rounded appearance-none disabled:opacity-50"
          inputClassName="w-14 text-white focus:border-yellow-500"
        />

        {/* プレビュー位置を反映（BGM/ナレーションと同じ形式で分かりやすく） */}
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] md:text-xs">
          <span className="text-gray-500 mr-0.5">プレビュー位置を反映:</span>
          <button
            type="button"
            onClick={() => {
              const val = Math.round(readLivePlaybackTime() * 10) / 10;
              if (val >= 0 && val < caption.endTime) {
                onUpdate(caption.id, { startTime: val });
              }
            }}
            disabled={isLocked || !(Math.round(currentTime * 10) / 10 < caption.endTime)}
            className="min-h-9 px-2.5 rounded-lg bg-gray-800 border border-gray-700 text-gray-200 hover:border-yellow-500/60 hover:text-yellow-200 disabled:opacity-30 flex items-center gap-1 transition"
            title="現在位置を開始時間に設定"
          >
            <MapPin className="w-3.5 h-3.5" /> 開始
          </button>
          <button
            type="button"
            onClick={() => {
              const val = resolveCaptionEndTimeInput(readLivePlaybackTime(), {
                startTime: caption.startTime,
                timelineEndSec: totalDuration,
              });
              if (val != null) onUpdate(caption.id, { endTime: val });
            }}
            disabled={
              isLocked
              || resolveCaptionEndTimeInput(currentTime, {
                startTime: caption.startTime,
                timelineEndSec: totalDuration,
              }) == null
            }
            className="min-h-9 px-2.5 rounded-lg bg-gray-800 border border-gray-700 text-gray-200 hover:border-yellow-500/60 hover:text-yellow-200 disabled:opacity-30 flex items-center gap-1 transition"
            title="現在位置を終了時間に設定"
          >
            <MapPin className="w-3.5 h-3.5" /> 終了
          </button>
        </div>
      </div>

      {/* 個別設定モーダル */}
      {showSettingsModal && (
        <CaptionSettingsModal
          caption={caption}
          settings={settings}
          previewCanvasRef={previewCanvasRef}
          captionFreeSnapshotRef={captionFreeSnapshotRef}
          currentTime={currentTime}
          onClose={() => setShowSettingsModal(false)}
          onUpdate={onUpdate}
        />
      )}
    </div>
  );
};

export default React.memo(CaptionItem);
