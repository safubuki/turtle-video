/**
 * @file AudioEffectField.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 音声エフェクトの選択欄。動画・BGM・ナレーションの各カードと「音声 一括設定」で共通に使う。
 *
 * 音を変える場面は限られるので、カードではアコーディオンにして普段は閉じておく（使っているエフェクトの名前だけ見出しに出す）。
 * 開くと、分類（4 つ）とタイル（1 分類に最大 6 つ）で選ぶ。
 * 「試聴」中はカード自身の音をくり返し鳴らし、タイルを押すたびに同じ所から鳴らし直す。
 *
 * カードでの選び方（キャプションの個別設定と同じ考え方）:
 * - 一括設定が効いているとき: 「一括に合わせる」（未設定）／「なし」（このカードだけ外す）／個別のエフェクト
 * - 一括設定が効いていないとき: 「なし」（未設定）／個別のエフェクト
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AudioLines, Baby, Balloon, Bath, Bot, BrickWall, Check, ChevronsDown, ChevronsUp, Coffee, Disc3,
  Megaphone, Mountain, Phone, Play, Radio, RadioTower, Speaker, Square, Theater, Trophy, VenetianMask, VolumeOff, Waves,
  type LucideIcon,
} from 'lucide-react';
import { useUIStore } from '../../stores/uiStore';
import type { AudioEffectPresetId, AudioEffectSettings } from '../../types';
import {
  startAudioEffectAudition,
  type AudioEffectAudition,
  type AudioEffectAuditionSource,
} from '../../utils/audioEffectAudition';
import {
  AUDIO_EFFECT_GROUPS,
  AUDIO_EFFECT_PRESETS,
  createAudioEffectSettings,
  findAudioEffectPreset,
  type ActiveAudioEffectPresetId,
  type AudioEffectGroupId,
} from '../../utils/audioEffects';
import { CompactFieldHeader } from './CompactField';
import NumericSliderField from './NumericSliderField';
import SettingsAccordionHeader from './SettingsAccordionHeader';
import StableLabel from './StableLabel';

const SLIDER_LABEL_CLASS = 'text-[10px] text-gray-400 md:text-xs';
const TILES_PER_GROUP = 6;
const NONE_LABEL = 'なし（元の音）';
/** 種類を替えても下のスライダーが動かないよう、一番長い説明の行数を先に取っておく */
const LONGEST_DESCRIPTION = AUDIO_EFFECT_PRESETS.reduce(
  (longest, preset) => (preset.description.length > longest.length ? preset.description : longest),
  '',
);

const PRESET_ICONS: Record<ActiveAudioEffectPresetId, LucideIcon> = {
  voiceLow: ChevronsDown,
  voiceHigh: ChevronsUp,
  voiceChild: Baby,
  voiceHelium: Balloon,
  voiceHidden: VenetianMask,
  robot: Bot,
  radio: Radio,
  phone: Phone,
  transceiver: RadioTower,
  megaphone: Megaphone,
  record: Disc3,
  stadium: Trophy,
  hall: Theater,
  bath: Bath,
  cave: Mountain,
  underwater: Waves,
  nextRoom: BrickWall,
  clear: AudioLines,
  warm: Coffee,
  bass: Speaker,
};

/** スライダーの色。Tailwind が見つけられるよう、クラス名はここに完全な形で書く */
const ACCENT_CLASS = {
  blue: 'accent-blue-500',
  purple: 'accent-purple-500',
  indigo: 'accent-indigo-500',
} as const;

const FOCUS_CLASS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';
const SELECTED_CLASS = 'border-sky-400 bg-sky-600/30 text-white ring-1 ring-sky-400/70';
const IDLE_CLASS = 'border-gray-700 bg-gray-900/80 text-gray-200 hover:border-sky-400/60 hover:bg-gray-800';

export interface AudioEffectFieldProps {
  /** 読み上げ名の先頭に付ける対象（「動画」「BGM」「ナレーション」など） */
  target: string;
  effect: AudioEffectSettings | undefined;
  /** 一括設定で今掛かっているエフェクト（無ければ null）。一括設定の欄そのものでは渡さない */
  bulkEffect?: AudioEffectSettings | null;
  accent?: keyof typeof ACCENT_CLASS;
  disabled?: boolean;
  /** false なら開いたまま出す（一括設定のように、使うときだけ現れる場所） */
  isCollapsible?: boolean;
  /** 試聴に使う音。押したときに呼ぶ（null なら鳴らす音が無い）。渡さなければ試聴ボタンを出さない */
  getAuditionSource?: () => AudioEffectAuditionSource | null;
  /** undefined は未設定（カードなら一括設定に従う） */
  onChange: (effect: AudioEffectSettings | undefined) => void;
}

const AudioEffectField: React.FC<AudioEffectFieldProps> = ({
  target,
  effect,
  bulkEffect = null,
  accent = 'blue',
  disabled = false,
  isCollapsible = true,
  getAuditionSource,
  onChange,
}) => {
  const panelId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [pickedGroup, setPickedGroup] = useState<AudioEffectGroupId | null>(null);
  const [isAuditioning, setIsAuditioning] = useState(false);
  const auditionRef = useRef<AudioEffectAudition | null>(null);
  // プレビューの再生中は、選んだエフェクトがそのまま聞こえる。音が重なるので試聴は使わない
  const isPreviewBusy = useUIStore((s) => s.isPlaying || s.isProcessing);

  const bulkPreset = findAudioEffectPreset(bulkEffect?.preset);
  const ownPreset = findAudioEffectPreset(effect?.preset);
  const isFollowingBulk = Boolean(bulkPreset) && !effect;
  const shownPreset = ownPreset ?? (isFollowingBulk ? bulkPreset : null);
  const shownGroup = pickedGroup ?? shownPreset?.group ?? 'voice';
  const audibleEffect = effect ?? bulkEffect;
  const ShownIcon = shownPreset ? PRESET_ICONS[shownPreset.id] : VolumeOff;

  useEffect(() => {
    auditionRef.current?.update(audibleEffect);
  }, [audibleEffect]);
  useEffect(() => {
    if (isPreviewBusy || disabled) auditionRef.current?.stop();
  }, [disabled, isPreviewBusy]);
  useEffect(() => () => auditionRef.current?.stop(), []);

  const handleSelect = useCallback((value: AudioEffectPresetId) => {
    if (value === 'none' && !bulkPreset) {
      onChange(undefined);
      return;
    }
    // 種類を替えて聞き比べるとき、合わせた強さと環境音の量は引き継ぐ
    const base = createAudioEffectSettings(value);
    onChange(ownPreset && effect ? { ...effect, preset: base.preset } : base);
  }, [bulkPreset, effect, onChange, ownPreset]);

  const toggleAudition = () => {
    if (auditionRef.current) {
      auditionRef.current.stop();
      return;
    }
    const source = getAuditionSource?.();
    if (!source) return;
    setIsAuditioning(true);
    auditionRef.current = startAudioEffectAudition({
      source,
      settings: audibleEffect,
      onStop: (reason) => {
        auditionRef.current = null;
        setIsAuditioning(false);
        if (reason === 'failed') useUIStore.getState().showToast('この素材は試聴できませんでした。プレビューで確かめてください');
      },
    });
  };

  const sliderClassName = `flex-1 min-w-0 ${ACCENT_CLASS[accent]} h-1 bg-gray-600 rounded appearance-none disabled:opacity-50 ${disabled ? '' : 'cursor-pointer'}`;
  const groupPresets = AUDIO_EFFECT_PRESETS.filter((preset) => preset.group === shownGroup);

  const shownLabel = shownPreset?.label ?? NONE_LABEL;
  const content = (
    <>
      <CompactFieldHeader
        icon={<ShownIcon className="h-4 w-4 shrink-0" aria-hidden="true" />}
        title={(
          <span className={`text-xs md:text-sm ${ownPreset ? 'font-semibold text-sky-100' : 'text-gray-200'}`}>
            {shownLabel}{isFollowingBulk ? '（一括設定）' : ''}
          </span>
        )}
        info={getAuditionSource && (
          <button
            type="button"
            onClick={toggleAudition}
            disabled={disabled || isPreviewBusy}
            aria-label={isAuditioning ? `${target}の試聴を停止` : `${target}を試聴`}
            title={isPreviewBusy ? '再生中は、プレビューの音で確かめられます' : 'この音をくり返し鳴らして、エフェクトを聞き比べます'}
            className={`relative inline-flex min-h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-semibold transition after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] disabled:opacity-40 md:text-xs ${FOCUS_CLASS} ${
              isAuditioning
                ? 'border-emerald-400 bg-emerald-700 text-white'
                : 'border-gray-600 bg-gray-800 text-gray-100 hover:border-sky-400'
            }`}
          >
            {isAuditioning
              ? <Square className="h-3 w-3 shrink-0 fill-current" aria-hidden="true" />
              : <Play className="h-3 w-3 shrink-0 fill-current" aria-hidden="true" />}
            {isAuditioning ? '停止' : '試聴'}
          </button>
        )}
        onReset={() => onChange(undefined)}
        resetDisabled={disabled || !effect}
        resetLabel={`${target}の音声エフェクトをリセット`}
        resetTitle={bulkPreset ? '一括設定に合わせる' : '元の音へ戻す'}
      />
      <div role="group" aria-label={`${target}の音声エフェクトを使うか`} className={`grid gap-1.5 ${bulkPreset ? 'grid-cols-2' : 'grid-cols-1'}`}>
        <button
          type="button"
          aria-pressed={!ownPreset && !isFollowingBulk}
          onClick={() => handleSelect('none')}
          disabled={disabled}
          className={`min-h-9 min-w-0 rounded-lg border px-2 text-xs font-semibold transition disabled:opacity-50 ${FOCUS_CLASS} ${!ownPreset && !isFollowingBulk ? SELECTED_CLASS : IDLE_CLASS}`}
        >
          {NONE_LABEL}
        </button>
        {bulkPreset && (
          <button
            type="button"
            aria-pressed={isFollowingBulk}
            onClick={() => onChange(undefined)}
            disabled={disabled}
            className={`min-h-9 min-w-0 truncate rounded-lg border px-2 text-xs font-semibold transition disabled:opacity-50 ${FOCUS_CLASS} ${isFollowingBulk ? SELECTED_CLASS : IDLE_CLASS}`}
          >
            一括に合わせる（{bulkPreset.shortLabel}）
          </button>
        )}
      </div>
      <div role="group" aria-label="音声エフェクトの分類" className="grid grid-cols-4 gap-0.5 rounded-lg border border-gray-700 bg-gray-900/90 p-0.5">
        {AUDIO_EFFECT_GROUPS.map((group) => {
          const isShown = group.id === shownGroup;
          return (
            <button
              key={group.id}
              type="button"
              aria-pressed={isShown}
              onClick={() => setPickedGroup(group.id)}
              className={`relative min-h-9 min-w-0 whitespace-nowrap rounded-md text-[11px] font-semibold transition md:text-xs ${FOCUS_CLASS} ${
                isShown ? 'bg-gray-600 text-white' : 'text-gray-300 hover:text-white'
              }`}
            >
              {group.label}
              {ownPreset?.group === group.id && (
                <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-sky-400" aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>
      <div role="group" aria-label={AUDIO_EFFECT_GROUPS.find((group) => group.id === shownGroup)?.label} className="grid grid-cols-3 gap-1.5">
        {groupPresets.map((preset) => {
          const Icon = PRESET_ICONS[preset.id];
          const isSelected = ownPreset?.id === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={isSelected}
              aria-label={preset.label}
              title={preset.description}
              onClick={() => handleSelect(preset.id)}
              disabled={disabled}
              className={`relative flex h-13 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg border px-0.5 text-[11px] font-semibold leading-tight transition disabled:opacity-50 md:text-xs ${FOCUS_CLASS} ${isSelected ? SELECTED_CLASS : IDLE_CLASS}`}
            >
              <Icon className={`h-4 w-4 shrink-0 ${isSelected ? 'text-sky-200' : 'text-gray-400'}`} aria-hidden="true" />
              <span className="max-w-full truncate">{preset.shortLabel}</span>
              {isSelected && <Check className="absolute right-1 top-1 h-3 w-3 text-sky-200" aria-hidden="true" />}
            </button>
          );
        })}
        {/* 分類を替えても下の欄が動かないよう、空きの場所も取っておく */}
        {Array.from({ length: TILES_PER_GROUP - groupPresets.length }, (_, index) => (
          <span key={index} className="h-13" aria-hidden="true" />
        ))}
      </div>
      <p className="px-0.5 text-[10px] leading-relaxed text-gray-400 md:text-xs">
        <StableLabel wrap reserve={[LONGEST_DESCRIPTION]}>
          {shownPreset?.description ?? '音はそのままです。種類を選ぶと、ここに説明が出ます。'}
        </StableLabel>
      </p>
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
    </>
  );

  if (!isCollapsible) {
    return <div className="flex min-w-0 flex-col gap-1.5" data-testid="audio-effect-field">{content}</div>;
  }

  const badge = shownPreset
    ? `${isFollowingBulk ? '一括: ' : ''}${shownPreset.shortLabel}`
    // 一括設定を外しているカードは、閉じていても分かるようにする
    : bulkPreset ? 'なし' : null;
  return (
    <div className="min-w-0 rounded-lg border border-gray-700/70 bg-gray-900/30" data-testid="audio-effect-field">
      <SettingsAccordionHeader
        title="音声エフェクト"
        icon={<Radio className="h-3 w-3 shrink-0" aria-hidden="true" />}
        isOpen={isOpen}
        disabled={disabled}
        controlsId={panelId}
        onToggle={() => {
          // 閉じると停止ボタンが見えなくなるので、試聴も止める
          if (isOpen) auditionRef.current?.stop();
          setPickedGroup(null);
          setIsOpen(!isOpen);
        }}
        trailing={badge && (
          <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
            ownPreset ? 'border-sky-500/50 bg-sky-500/15 text-sky-200' : 'border-gray-600 bg-gray-800 text-gray-300'
          }`}>
            {badge}
          </span>
        )}
        showHint={!badge}
      />
      {isOpen && (
        <div id={panelId} className="flex min-w-0 flex-col gap-1.5 border-t border-gray-700/60 px-2 pb-2 pt-1.5">
          {content}
        </div>
      )}
    </div>
  );
};

export default React.memo(AudioEffectField);
