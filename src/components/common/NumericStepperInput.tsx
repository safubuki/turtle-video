/**
 * @file NumericStepperInput.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 数値入力と −/+ を 1 行にまとめた共通コントロール。
 *
 * スマホでの数値調整が難しい問題（Issue: スライダー入力の操作性）への対応の中核。
 * `NumericSliderField` からも、スライダーを別レイアウトで持つ箇所
 * （ナレーションの開始位置など）からも使えるよう切り出している。
 *
 * 並びは **数値（＋単位）→ 任意の中間スロット → −/+**。
 * −/+ を数値の左右に置くと、特に ＋ を押した親指が数値欄を隠す。
 * 値を左、微調整を右へ離すと読み取りと操作が同時にできる。
 *
 * ここが解決している 3 点:
 * 1. **ステッパー**: スライダーのつまみをタッチで目的の値へ合わせるのは難しいため、
 *    1 ステップずつ確実に詰められるようにする。長押しすると徐々に加速する。
 * 2. **ドラフト入力**: 入力中の文字列を保持し、確定（blur / Enter）まで onChange を
 *    呼ばない。従来は 1 文字ごとに parseFloat + クランプが走り、全消し→「10」と打つ
 *    途中の「1」が最小値へ丸められて意図した値を入力できなかった。
 * 3. **タップで全選択**: フォーカス時に既存値を選択し、「全選択して上書き」の手間を省く。
 */
import React, { useCallback, useId, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useHoldToRepeat } from '../../hooks/useHoldToRepeat';

export interface NumericStepperInputProps {
  value: number;
  min: number;
  max: number;
  /** 数値欄の刻み。ステッパーの増減量は stepperStep があればそちらを優先 */
  step?: number;
  /** −/+ ボタン 1 回あたりの増減量。省略時は step と同じ */
  stepperStep?: number;
  onChange: (value: number) => void;
  onInputFocus?: () => void;
  disabled?: boolean;
  /** 数値欄の右に置く単位（「秒」「px」など） */
  unit?: string;
  /**
   * 数値欄の幅クラス。フォーカス色を変える場合は `focus:border-indigo-500` のように
   * **完全なクラス名**を含める（Tailwind は動的生成したクラス名を検出できない）。
   */
  inputClassName?: string;
  /** 表示時の小数桁数。省略時は step から推定する */
  decimals?: number;
  /** true のとき number input のまま小数末尾の 0 を固定表示する（例: 2 → "2.00"） */
  fixedDecimals?: boolean;
  /**
   * 数値欄の幅（数字の文字数）。省略時は min/max から自動で決める。
   * 並べて置く欄の幅を揃えたいときに指定する（例: サイズ 50〜600% を横・縦 −100〜100% と同じ 4 桁幅に）。
   */
  inputWidthChars?: number;
  /** 指定時は数値欄の表示文字列を差し替える（14 → "14.0"、0 → "0" など） */
  formatDisplayValue?: (value: number) => string;
  /** −/+ の次値。省略時は from ± stepperStep を clamp する */
  resolveStep?: (from: number, direction: 1 | -1) => number;
  ariaLabel?: string;
  /** 数値欄の id。外部の label と紐付けたい場合に指定する（省略時は自動採番） */
  inputId?: string;
  /**
   * 数値と −/+ のあいだに差し込むスロット（スライダーなど）。
   * 指定時は行全体が残り幅を使い、スロット側に `flex-1 min-w-0` を付ける想定。
   */
  afterValue?: React.ReactNode;
  /** ラッパーに付与する追加クラス */
  className?: string;
}

/** step の小数桁数を推定する（0.1 → 1, 2 → 0） */
export const inferDecimals = (step: number): number => {
  if (!Number.isFinite(step)) return 0;
  const text = String(step);
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
};

/** 値を [min, max] に収め、指定桁数へ丸める（浮動小数の誤差対策を兼ねる） */
export const clampValue = (value: number, min: number, max: number, decimals: number): number => {
  if (!Number.isFinite(value)) return min;
  const clamped = Math.min(max, Math.max(min, value));
  // 上限・下限そのものは step の格子外でも有効（尺 7.04 秒のスライダー右端など）
  if (clamped >= max - Number.EPSILON) return max;
  if (clamped <= min + Number.EPSILON) return min;
  const factor = 10 ** Math.max(0, decimals);
  return Math.round(clamped * factor) / factor;
};

/**
 * −/+ ボタンの共通スタイル。スマホで親指が外れにくいよう数値欄と同じ 36px（h-9 w-9）、
 * PC では 28px（md:h-7 md:w-7）を確保し、touch-none で長押し中の微ズレによる
 * ブラウザ側スクロール／pointercancel の割り込みを防ぐ。
 */
export const STEPPER_BUTTON_CLASS =
  'shrink-0 flex items-center justify-center rounded border border-gray-600 bg-gray-700 text-gray-200 ' +
  'transition-[background-color,border-color,transform] select-none touch-none h-9 w-9 md:h-7 md:w-7 ' +
  '[-webkit-touch-callout:none] [-webkit-user-select:none] ' +
  'active:scale-95 data-[holding=true]:scale-95 data-[holding=true]:bg-gray-600 data-[holding=true]:border-blue-400 data-[holding=true]:text-white ' +
  'motion-reduce:transition-none motion-reduce:active:scale-100 motion-reduce:data-[holding=true]:scale-100 ' +
  'hover:bg-gray-600 hover:border-gray-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ' +
  'disabled:opacity-30 disabled:hover:bg-gray-700 disabled:hover:border-gray-600 disabled:active:scale-100';

interface StepperHoldButtonProps {
  disabled: boolean;
  currentValue: number;
  applyStep: (current: number) => number;
  ariaLabel: string;
  ariaControls?: string;
  children: React.ReactNode;
}

/** −/+ を長押しすると徐々に加速して増減する。単発 tap / click は従来どおり 1 ステップ */
export const StepperHoldButton = React.memo<StepperHoldButtonProps>(({
  disabled,
  currentValue,
  applyStep,
  ariaLabel,
  ariaControls,
  children,
}) => {
  const hold = useHoldToRepeat(applyStep, currentValue, disabled);
  return (
    <button
      type="button"
      disabled={disabled}
      draggable={false}
      className={STEPPER_BUTTON_CLASS}
      aria-label={ariaLabel}
      aria-controls={ariaControls}
      tabIndex={-1}
      title="長押しすると徐々に速くなります"
      {...hold}
    >
      {children}
    </button>
  );
});

StepperHoldButton.displayName = 'StepperHoldButton';

const NumericStepperInput = React.memo<NumericStepperInputProps>(({
  value,
  min,
  max,
  step = 1,
  stepperStep,
  onChange,
  onInputFocus,
  disabled = false,
  unit,
  inputClassName = 'w-16 focus:border-blue-500',
  decimals,
  fixedDecimals = false,
  inputWidthChars,
  formatDisplayValue,
  resolveStep,
  ariaLabel,
  inputId: inputIdProp,
  afterValue,
  className = '',
}) => {
  const resolvedDecimals = decimals ?? inferDecimals(step);
  const stepAmount = stepperStep ?? step;
  const displayValue = clampValue(value, min, max, resolvedDecimals);
  const generatedId = useId();
  const inputId = inputIdProp ?? generatedId;
  // 現在値から幅を決めると 0 → 1.8 のような入力中に欄とスライダーが揺れる。
  // 時刻フォーマッターは開始と終了で step が違っても同じ 1/100 秒幅にする。
  // 生の min/max に残る浮動小数の計算誤差は表示桁数に数えない。
  const displayDecimals = Math.max(resolvedDecimals, formatDisplayValue ? 2 : 0);
  const boundaryPrecision = Math.max(2, resolvedDecimals);
  const displayNumber = (number: number) => Number(number.toFixed(boundaryPrecision));
  const integerDigits = Math.max(String(Math.trunc(min)).length, String(Math.trunc(max)).length);
  const rangeLength = integerDigits + (displayDecimals > 0 ? displayDecimals + 1 : 0);
  const boundaryLength = Math.max(
    rangeLength,
    String(displayNumber(min)).length,
    String(displayNumber(max)).length,
    formatDisplayValue?.(min).length ?? 0,
    formatDisplayValue?.(max).length ?? 0,
  );
  // 数字の左右余白だけを足す。number input はデスクトップの共通 CSS で余白が広がる。
  const widthChars = inputWidthChars ?? boundaryLength;
  const inputWidth = `calc(${widthChars}ch + ${formatDisplayValue ? '0.75rem' : '1.25rem'})`;

  // 入力中の生文字列。null = 非編集中（value をそのまま表示する）
  const [draft, setDraft] = useState<string | null>(null);

  const commitDraft = useCallback(
    (raw: string) => {
      setDraft(null);
      const parsed = parseFloat(raw);
      // 空欄・不正値は変更なしとして元の値へ戻す
      if (Number.isNaN(parsed)) return;
      const next = clampValue(parsed, min, max, resolvedDecimals);
      if (next !== displayValue) onChange(next);
    },
    [min, max, resolvedDecimals, displayValue, onChange]
  );

  const applyStepBy = useCallback(
    (direction: 1 | -1) => (from: number) => {
      // ステッパー操作は編集中のドラフトより現在の確定値を優先する
      setDraft(null);
      const raw = resolveStep
        ? resolveStep(from, direction)
        : from + direction * stepAmount;
      const next = clampValue(raw, min, max, resolvedDecimals);
      if (next !== from) onChange(next);
      return next;
    },
    [stepAmount, min, max, resolvedDecimals, onChange, resolveStep]
  );

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setDraft(null);
    }
  }, []);

  const label = ariaLabel ?? '値';

  return (
    <div
      data-numeric-stepper=""
      className={`flex items-center gap-1.5 min-w-0 ${afterValue ? 'flex-1' : ''} ${className}`}
    >
      <div className="flex items-center gap-1.5 shrink-0">
        <input
          id={inputId}
          type={formatDisplayValue ? 'text' : 'number'}
          inputMode="decimal"
          min={formatDisplayValue ? undefined : min}
          max={formatDisplayValue ? undefined : max}
          step={formatDisplayValue ? undefined : step}
          value={
            draft
            ?? (formatDisplayValue
              ? formatDisplayValue(displayValue)
              : fixedDecimals
                ? displayValue.toFixed(resolvedDecimals)
                : displayNumber(displayValue))
          }
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => { e.currentTarget.select(); onInputFocus?.(); }}
          onBlur={(e) => { if (draft !== null) commitDraft(e.target.value); }}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          aria-label={ariaLabel ? `${ariaLabel}（数値）` : undefined}
          style={{ width: inputWidth }}
          className={`${inputClassName} h-9 md:h-8 shrink-0 bg-gray-700 border border-gray-600 rounded px-1 text-[10px] md:text-xs text-right focus:outline-none disabled:opacity-50`}
        />
        {unit && <span className="text-[10px] md:text-xs text-gray-500 shrink-0 whitespace-nowrap">{unit}</span>}
      </div>
      {afterValue}
      <div className="flex items-center gap-1.5 shrink-0">
        <StepperHoldButton
          disabled={disabled || displayValue <= min}
          currentValue={displayValue}
          applyStep={applyStepBy(-1)}
          ariaLabel={`${label}を${stepAmount}減らす`}
          ariaControls={inputId}
        >
          <Minus className="w-3.5 h-3.5 md:w-3 md:h-3" aria-hidden="true" />
        </StepperHoldButton>
        <StepperHoldButton
          disabled={disabled || displayValue >= max}
          currentValue={displayValue}
          applyStep={applyStepBy(1)}
          ariaLabel={`${label}を${stepAmount}増やす`}
          ariaControls={inputId}
        >
          <Plus className="w-3.5 h-3.5 md:w-3 md:h-3" aria-hidden="true" />
        </StepperHoldButton>
      </div>
    </div>
  );
});

NumericStepperInput.displayName = 'NumericStepperInput';

export default NumericStepperInput;
