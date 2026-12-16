/**
 * @file ClipBgmRemovalField.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 動画カードの「音量・再生速度」欄に置く「背景音の除去」（standard 限定）。
 *
 * スライダーは「除去の強さ」0〜100%（0%＝既定＝元の音のまま、100%＝背景音を消す）。上げると端末内の AI で
 * 声を分け、BGM・雑音などの声以外の音だけを小さくする。保存値は「残す割合」bgmKeepRatio（= 1 − 強さ）のまま
 * （当初の項目名「BGM の残し具合」から、声が主役と分かる名前と向きに改めた。保存形式は変えていない）。
 * 分離は素材ごとに 1 回で、進み具合と失敗をこの欄に出す。失敗しても元の音のまま使える。
 */
import React from 'react';
import { AudioLines, RotateCcw } from 'lucide-react';
import NumericSliderField from '../common/NumericSliderField';
import { CompactFieldHeader } from '../common/CompactField';
import type { VoiceIsolationStatus } from '../../utils/voiceIsolationService';
import { normalizeBgmKeepRatio, type VoiceIsolationLevels } from '../../utils/voiceIsolationMix';
import ClipBgmLevelChart from './ClipBgmLevelChart';

export interface ClipBgmRemovalFieldProps {
  itemId: string;
  bgmKeepRatio: number | undefined;
  status: VoiceIsolationStatus | undefined;
  disabled: boolean;
  onChange: (ratio: number) => void;
  onRetry?: () => void;
  /** 数値欄の幅（音量の欄とそろえる） */
  inputWidthChars?: number;
  /** 分離し終えた素材の音の大きさ（あればグラフで見せる） */
  levels?: VoiceIsolationLevels | null;
  /** カードが使う範囲（素材の秒） */
  rangeStartSec?: number;
  rangeEndSec?: number;
  /** プレビューの現在位置（素材の秒）。このカードの範囲外なら null */
  currentSourceSec?: number | null;
}

const STATUS_CLASS = 'px-1 text-[10px] leading-relaxed md:text-xs';

function renderStatus(
  itemId: string,
  status: VoiceIsolationStatus | undefined,
  onRetry: (() => void) | undefined,
  disabled: boolean,
): React.ReactNode {
  const testId = `clip-bgm-removal-status-${itemId}`;
  switch (status?.state) {
    case 'queued':
      return <p className={`${STATUS_CLASS} text-blue-200/80`} data-testid={testId} aria-live="polite">順番待ち…（それまでは元の音）</p>;
    case 'processing':
      return (
        <p className={`${STATUS_CLASS} text-blue-200`} data-testid={testId} aria-live="polite">
          声と背景音を分けています… {Math.round(status.progress * 100)}%（それまでは元の音）
        </p>
      );
    case 'ready':
      return <p className={`${STATUS_CLASS} text-emerald-200/90`} data-testid={testId} aria-live="polite">背景音を減らしています</p>;
    case 'error':
      return (
        <div className={`${STATUS_CLASS} flex flex-wrap items-center gap-2 text-amber-200`} data-testid={testId} aria-live="polite">
          <span>失敗しました（元の音のまま）: {status.message}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              disabled={disabled}
              className="inline-flex min-h-7 items-center gap-1 rounded border border-amber-400/50 px-2 text-amber-100 hover:bg-amber-500/15 disabled:opacity-40"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              もう一度試す
            </button>
          )}
        </div>
      );
    default:
      return null;
  }
}

const ClipBgmRemovalField: React.FC<ClipBgmRemovalFieldProps> = ({
  itemId,
  bgmKeepRatio,
  status,
  disabled,
  onChange,
  onRetry,
  inputWidthChars,
  levels,
  rangeStartSec = 0,
  rangeEndSec = Number.POSITIVE_INFINITY,
  currentSourceSec = null,
}) => {
  // 表示は「除去の強さ」（= 1 − 残す割合）
  const strength = Math.round((1 - normalizeBgmKeepRatio(bgmKeepRatio)) * 100);
  const isActive = strength > 0;
  return (
    <div className="flex flex-col gap-0.5" data-testid={`clip-bgm-removal-${itemId}`}>
      <CompactFieldHeader
        icon={<AudioLines className="w-3 h-3" aria-hidden="true" />}
        title="背景音の除去"
        onReset={() => onChange(1)}
        resetDisabled={disabled || !isActive}
        resetLabel="背景音の除去をリセット"
        resetTitle="0%（除去しない・元の音）へ戻す"
      />
      <NumericSliderField
        ariaLabel="背景音の除去"
        min={0}
        max={100}
        step={1}
        value={strength}
        disabled={disabled}
        onChange={(value) => onChange((100 - value) / 100)}
        unit="%"
        inputWidthChars={inputWidthChars}
        sliderClassName="flex-1 min-w-0 accent-emerald-500 h-1 bg-gray-600 rounded appearance-none disabled:opacity-50"
        inputClassName="focus:border-emerald-500"
      />
      {/* 分け終わってグラフを出すときは「減らしています」の文は省く（グラフで分かるため） */}
      {isActive && !(status?.state === 'ready' && levels) && renderStatus(itemId, status, onRetry, disabled)}
      {isActive && status?.state === 'ready' && levels && (
        <ClipBgmLevelChart
          itemId={itemId}
          levels={levels}
          keepRatio={normalizeBgmKeepRatio(bgmKeepRatio)}
          rangeStartSec={rangeStartSec}
          rangeEndSec={rangeEndSec}
          currentSourceSec={currentSourceSec}
        />
      )}
      {!isActive && (
        <p className="px-1 text-[10px] leading-relaxed text-gray-500 md:text-xs">
          上げると声を残して BGM・雑音を消します（端末内 AI。初回のみ約 24MB を読み込み）
        </p>
      )}
    </div>
  );
};

export default React.memo(ClipBgmRemovalField);
