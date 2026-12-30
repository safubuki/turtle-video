/**
 * @file AudioEffectField.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 音声エフェクトの選択欄。動画・BGM・ナレーションの各カードと「音声 一括設定」で共通に使う。
 *
 * カードでの選び方（キャプションの個別設定と同じ考え方）:
 * - 一括設定が効いているとき: 「一括設定に合わせる」（未設定）／「なし」（このカードだけ外す）／個別のエフェクト
 * - 一括設定が効いていないとき: 「なし」（未設定）／個別のエフェクト
 */
import React, { useCallback, useId } from 'react';
import { Radio } from 'lucide-react';
import type { AudioEffectPresetId, AudioEffectSettings } from '../../types';
import {
  AUDIO_EFFECT_GROUPS,
  AUDIO_EFFECT_PRESETS,
  createAudioEffectSettings,
  findAudioEffectPreset,
} from '../../utils/audioEffects';
import { CompactFieldHeader } from './CompactField';
import NumericSliderField from './NumericSliderField';
import StableLabel from './StableLabel';

const FOLLOW_BULK = 'follow-bulk';
const SLIDER_LABEL_CLASS = 'text-[10px] text-gray-400 md:text-xs';
/** 種類を替えても下のスライダーが動かないよう、一番長い説明の行数を先に取っておく */
const LONGEST_DESCRIPTION = AUDIO_EFFECT_PRESETS.reduce(
  (longest, preset) => (preset.description.length > longest.length ? preset.description : longest),
  '',
);

/** スライダーの色。Tailwind が見つけられるよう、クラス名はここに完全な形で書く */
const ACCENT_CLASS = {
  blue: 'accent-blue-500',
  purple: 'accent-purple-500',
  indigo: 'accent-indigo-500',
} as const;

export interface AudioEffectFieldProps {
  /** 読み上げ名の先頭に付ける対象（「動画」「BGM」「ナレーション」など） */
  target: string;
  effect: AudioEffectSettings | undefined;
  /** 一括設定で今掛かっているエフェクト（無ければ null）。一括設定の欄そのものでは渡さない */
  bulkEffect?: AudioEffectSettings | null;
  accent?: keyof typeof ACCENT_CLASS;
  disabled?: boolean;
  /** undefined は未設定（カードなら一括設定に従う） */
  onChange: (effect: AudioEffectSettings | undefined) => void;
}

const AudioEffectField: React.FC<AudioEffectFieldProps> = ({
  target,
  effect,
  bulkEffect = null,
  accent = 'blue',
  disabled = false,
  onChange,
}) => {
  const descriptionId = useId();
  const bulkPreset = findAudioEffectPreset(bulkEffect?.preset);
  const ownPreset = findAudioEffectPreset(effect?.preset);
  const shownPreset = ownPreset ?? (effect ? null : bulkPreset);
  const selectValue = ownPreset?.id ?? (bulkPreset && !effect ? FOLLOW_BULK : 'none');

  const handleSelect = useCallback((value: string) => {
    if (value === FOLLOW_BULK || (value === 'none' && !bulkPreset)) {
      onChange(undefined);
      return;
    }
    // 種類を替えて聞き比べるとき、合わせた強さと環境音の量は引き継ぐ
    const base = createAudioEffectSettings(value as AudioEffectPresetId);
    onChange(ownPreset && effect ? { ...effect, preset: base.preset } : base);
  }, [bulkPreset, effect, onChange, ownPreset]);

  const sliderClassName = `flex-1 min-w-0 ${ACCENT_CLASS[accent]} h-1 bg-gray-600 rounded appearance-none disabled:opacity-50 ${disabled ? '' : 'cursor-pointer'}`;

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="audio-effect-field">
      <CompactFieldHeader
        icon={<Radio className="w-3 h-3 shrink-0" aria-hidden="true" />}
        title="音声エフェクト"
        onReset={() => onChange(undefined)}
        resetDisabled={disabled || !effect}
        resetLabel={`${target}の音声エフェクトをリセット`}
        resetTitle={bulkPreset ? '一括設定に合わせる' : '元の音へ戻す'}
      />
      <select
        value={selectValue}
        onChange={(event) => handleSelect(event.target.value)}
        disabled={disabled}
        aria-label={`${target}の音声エフェクト`}
        aria-describedby={shownPreset ? descriptionId : undefined}
        className={`min-h-9 w-full min-w-0 rounded-lg border bg-gray-800 px-2 text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-50 ${
          ownPreset ? 'border-sky-500/60 font-semibold text-sky-100' : 'border-gray-700 text-gray-200'
        }`}
      >
        {bulkPreset && (
          <option value={FOLLOW_BULK} className="bg-gray-800 text-gray-200">
            一括設定に合わせる（{bulkPreset.label}）
          </option>
        )}
        <option value="none" className="bg-gray-800 text-gray-200">
          なし（元の音）
        </option>
        {AUDIO_EFFECT_GROUPS.map((group) => (
          <optgroup key={group.id} label={group.label} className="bg-gray-800 text-gray-400">
            {AUDIO_EFFECT_PRESETS.filter((preset) => preset.group === group.id).map((preset) => (
              <option key={preset.id} value={preset.id} className="bg-gray-800 text-gray-200">
                {preset.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {shownPreset && (
        <p id={descriptionId} className="px-0.5 text-[10px] leading-relaxed text-gray-400 md:text-xs">
          <StableLabel wrap reserve={[LONGEST_DESCRIPTION]}>{shownPreset.description}</StableLabel>
        </p>
      )}
      {ownPreset && effect && (
        <>
          <div className="flex flex-col gap-0.5">
            <span className={SLIDER_LABEL_CLASS}>効果の強さ</span>
            <NumericSliderField
              ariaLabel={`${target}の音声エフェクトの強さ`}
              min={0}
              max={100}
              step={5}
              value={Math.round(effect.strength * 100)}
              disabled={disabled}
              onChange={(value) => onChange({ ...effect, strength: value / 100 })}
              unit="%"
              sliderClassName={sliderClassName}
            />
          </div>
          {ownPreset.noiseLabel && (
            <div className="flex flex-col gap-0.5">
              <span className={SLIDER_LABEL_CLASS}>{ownPreset.noiseLabel}の大きさ</span>
              <NumericSliderField
                ariaLabel={`${target}の${ownPreset.noiseLabel}の大きさ`}
                min={0}
                max={100}
                step={5}
                value={Math.round(effect.noise * 100)}
                disabled={disabled}
                onChange={(value) => onChange({ ...effect, noise: value / 100 })}
                unit="%"
                sliderClassName={sliderClassName}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default React.memo(AudioEffectField);
