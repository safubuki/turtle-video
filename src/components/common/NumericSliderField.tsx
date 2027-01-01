/**
 * @file NumericSliderField.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description スライダー＋数値入力＋(−/+)ステッパーを 1 行にまとめた共通コントロール。
 *
 * スマホでの数値調整が難しい問題（Issue: スライダー入力の操作性）への対応。
 * スライダーのつまみをタッチで目的の値へピンポイントに合わせるのは至難なため、
 * −/+ で 1 ステップずつ確実に詰められるようにする。
 * −/+ は単発タップに加え、長押しで徐々に加速して増減する（離すと停止）。
 *
 * 並びは **数値 → スライダー → −/+**（PC/スマホ共通）。
 * −/+ を数値の左右に置くと、特に ＋ 操作中に数値が指で隠れる。
 * 値の読み取りを左、粗い調整を中央、細かい増減を右へ分けると、
 * 操作中も現在値が常に見える。
 *
 * 数値欄まわりの挙動（確定時のみ反映・タップで全選択）は
 * [NumericStepperInput](./NumericStepperInput.tsx) 側に実装している。
 */
import React from 'react';
import { SwipeProtectedSlider } from '../SwipeProtectedSlider';
import NumericStepperInput, {
  StepperHoldButton,
  clampValue,
  inferDecimals,
} from './NumericStepperInput';
import { Minus, Plus } from 'lucide-react';

export interface NumericSliderFieldProps {
  value: number;
  min: number;
  max: number;
  /** スライダーの刻み。ステッパーの増減量は stepperStep があればそちらを優先 */
  step?: number;
  /** −/+ ボタン 1 回あたりの増減量。省略時は step と同じ */
  stepperStep?: number;
  onChange: (value: number) => void;
  /** 数値入力を始めた時点で対象のプレビューを確認する。 */
  onInputFocus?: () => void;
  disabled?: boolean;
  /** 行頭のラベル（「開始」「音量」など）。省略時はラベル列を描画しない */
  label?: string;
  /** ラベル列の幅クラス。行ごとの既存レイアウトに合わせて上書きする */
  labelClassName?: string;
  /** 数値欄の右に置く単位（「秒」「px」など） */
  unit?: string;
  /**
   * コントロールの配置。stacked はラベル＋スライダーの下へ数値と −/+ を置き、
   * 幅の狭いモーダルでも数値・単位・ステッパーが重ならないようにする。
   * 2 段目は数値を左、−/+ を右へ離し、＋操作で数値が隠れないようにする。
   */
  layout?: 'inline' | 'stacked';
  /** スライダーの見た目。呼び出し元の accent 色をそのまま活かす */
  sliderClassName?: string;
  /**
   * 数値欄の幅クラス。フォーカス色を変える場合は `focus:border-green-500` のように
   * **完全なクラス名**を含める（Tailwind は動的生成したクラス名を検出できない）。
   */
  inputClassName?: string;
  /** 表示時の小数桁数。省略時は step から推定する */
  decimals?: number;
  /** true のとき number input のまま小数末尾の 0 を固定表示する（例: 2 → "2.00"） */
  fixedDecimals?: boolean;
  /** 数値欄の幅（数字の文字数）。並べた欄の幅を揃えるときに指定する */
  inputWidthChars?: number;
  /** 指定時は数値欄の表示文字列を差し替える */
  formatDisplayValue?: (value: number) => string;
  /** −/+ の次値。省略時は from ± stepperStep を clamp する */
  resolveStep?: (from: number, direction: 1 | -1) => number;
  /**
   * 数値入力欄を出さず −/+ だけを添える。
   * 値を見出し側に表示しているフル幅スライダー（位置・拡大・音量など）向け。
   * タップでの微調整という課題は同じなので、ステッパーだけを提供する。
   */
  hideInput?: boolean;
  ariaLabel?: string;
  /** 数値欄の id。外部の label と紐付けたい場合に指定する（省略時は自動採番） */
  inputId?: string;
  /** 行全体に付与する追加クラス */
  className?: string;
  /**
   * 選べる値が決まっているとき（例: 0.5 / 1 / 2 秒）の値の一覧（昇順）。
   * 指定するとスライダーはこの値を**等間隔**に並べ、つまみは一覧の何番目かで動く。
   * 値に比例した位置だと 0.5〜2 の 1 が左寄り（1/3）に見えるため、中間の値を中央に置く。
   * 数値欄と −/+ は従来どおり実際の値で動く。
   */
  sliderStops?: readonly number[];
  /**
   * スライダーの左端の値。目盛りをきりのよい位置に置くために min より小さくするときに指定する
   * （例: 選べるのは 5〜60 でも、左端を 0 にして 30 を中央に置く）。min 未満へ動かしても min になる。
   */
  sliderMin?: number;
  /** スライダーの下に出す目盛り（hideInput のときだけ） */
  sliderTicks?: ReadonlyArray<{ value: number; label: string }>;
}

/** つまみの直径（px。index.css の ::-webkit-slider-thumb と同じ）。つまみの中心は両端より半径ぶん内側を動く */
const SLIDER_THUMB_PX = 14;

/** 値に最も近い stop の番号 */
function nearestStopIndex(stops: readonly number[], value: number): number {
  let best = 0;
  for (let i = 1; i < stops.length; i++) {
    if (Math.abs(stops[i] - value) < Math.abs(stops[best] - value)) best = i;
  }
  return best;
}

const NumericSliderField = React.memo<NumericSliderFieldProps>(({
  value,
  min,
  max,
  step = 1,
  stepperStep,
  onChange,
  onInputFocus,
  disabled = false,
  label,
  // 2 文字ラベル（開始・終了）が w-6 だと文字幅いっぱいで数値欄にくっつくため w-7
  labelClassName = 'text-gray-500 w-7 shrink-0',
  unit,
  layout = 'inline',
  sliderClassName = 'flex-1 min-w-0 accent-blue-500 h-1 bg-gray-600 rounded appearance-none disabled:opacity-50',
  inputClassName = 'w-12 focus:border-blue-500',
  decimals,
  fixedDecimals = false,
  inputWidthChars,
  formatDisplayValue,
  resolveStep,
  hideInput = false,
  ariaLabel,
  inputId,
  className = '',
  sliderStops,
  sliderMin = min,
  sliderTicks,
}) => {
  const resolvedDecimals = decimals ?? inferDecimals(step);
  const stepAmount = stepperStep ?? step;
  const displayValue = clampValue(value, min, max, resolvedDecimals);
  const effectiveLabel = ariaLabel ?? label;
  const isStacked = layout === 'stacked' && !hideInput;

  const applyStepBy = (direction: 1 | -1) => (from: number) => {
    const raw = resolveStep
      ? resolveStep(from, direction)
      : from + direction * stepAmount;
    const next = clampValue(raw, min, max, resolvedDecimals);
    if (next !== from) onChange(next);
    return next;
  };

  const hasStops = !!sliderStops && sliderStops.length >= 2;
  const slider = hasStops ? (
    <SwipeProtectedSlider
      min={0}
      max={sliderStops.length - 1}
      step={1}
      value={nearestStopIndex(sliderStops, displayValue)}
      onChange={(index) => {
        const next = sliderStops[Math.max(0, Math.min(sliderStops.length - 1, Math.round(index)))];
        if (next !== undefined && next !== displayValue) onChange(next);
      }}
      disabled={disabled}
      ariaLabel={effectiveLabel}
      ariaValueText={`${formatDisplayValue ? formatDisplayValue(displayValue) : displayValue}${unit ?? ''}`}
      className={sliderClassName}
    />
  ) : (
    <SwipeProtectedSlider
      min={sliderMin}
      max={max}
      step={step}
      value={displayValue}
      onChange={sliderMin < min ? (next) => onChange(Math.max(min, next)) : onChange}
      disabled={disabled}
      ariaLabel={effectiveLabel}
      className={sliderClassName}
    />
  );

  return (
    <div
      className={`${
        isStacked
          ? 'grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5'
          : 'flex items-center gap-1.5'
      } text-[10px] md:text-xs ${hideInput && sliderTicks ? 'pb-3.5' : ''} ${className}`}
    >
      {label && <span className={labelClassName}>{label}</span>}
      {hideInput ? (
        <>
          {sliderTicks ? (
            <div className="relative flex h-7 min-w-0 flex-1 items-center">
              {slider}
              {sliderTicks.map((tick) => (
                <span
                  key={tick.value}
                  aria-hidden="true"
                  className="pointer-events-none absolute top-[22px] flex -translate-x-1/2 flex-col items-center gap-0.5 leading-none text-gray-400 whitespace-nowrap"
                  style={{ left: `calc(${SLIDER_THUMB_PX / 2}px + (100% - ${SLIDER_THUMB_PX}px) * ${(tick.value - sliderMin) / (max - sliderMin)})` }}
                >
                  <span className="h-1.5 w-px bg-gray-400" />
                  {tick.label}
                </span>
              ))}
            </div>
          ) : slider}
          {/* 値は呼び出し元の見出しに表示されているため、増減だけを提供する */}
          <StepperHoldButton
            disabled={disabled || displayValue <= min}
            currentValue={displayValue}
            applyStep={applyStepBy(-1)}
            ariaLabel={`${effectiveLabel ?? '値'}を${stepAmount}減らす`}
          >
            <Minus className="w-3.5 h-3.5 md:w-3 md:h-3" aria-hidden="true" />
          </StepperHoldButton>
          <StepperHoldButton
            disabled={disabled || displayValue >= max}
            currentValue={displayValue}
            applyStep={applyStepBy(1)}
            ariaLabel={`${effectiveLabel ?? '値'}を${stepAmount}増やす`}
          >
            <Plus className="w-3.5 h-3.5 md:w-3 md:h-3" aria-hidden="true" />
          </StepperHoldButton>
        </>
      ) : isStacked ? (
        <>
          {slider}
          <NumericStepperInput
            value={value}
            min={min}
            max={max}
            step={step}
            stepperStep={stepperStep}
            onChange={onChange}
            onInputFocus={onInputFocus}
            disabled={disabled}
            unit={unit}
            inputClassName={inputClassName}
            decimals={decimals}
            fixedDecimals={fixedDecimals}
            inputWidthChars={inputWidthChars}
            formatDisplayValue={formatDisplayValue}
            resolveStep={resolveStep}
            ariaLabel={effectiveLabel}
            inputId={inputId}
            className="col-start-2 w-full justify-between"
          />
        </>
      ) : (
        <NumericStepperInput
          value={value}
          min={min}
          max={max}
          step={step}
          stepperStep={stepperStep}
          onChange={onChange}
          onInputFocus={onInputFocus}
          disabled={disabled}
          unit={unit}
          inputClassName={inputClassName}
          decimals={decimals}
          fixedDecimals={fixedDecimals}
          inputWidthChars={inputWidthChars}
          formatDisplayValue={formatDisplayValue}
          resolveStep={resolveStep}
          ariaLabel={effectiveLabel}
          inputId={inputId}
          afterValue={slider}
        />
      )}
      {hideInput && unit && (
        <span className="text-gray-500 shrink-0 whitespace-nowrap">{unit}</span>
      )}
    </div>
  );
});

NumericSliderField.displayName = 'NumericSliderField';

export default NumericSliderField;
