/**
 * @file AudioEffectField.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 音声エフェクトの選択欄。動画・BGM・ナレーションの各カードと「音声 一括設定」で共通に使う。
 *
 * 音を変える場面は限られるので、カードではアコーディオンにして普段は閉じておく（使っているエフェクトの名前だけ見出しに出す）。
 * 開くと、4 つの分類（声・機器・場所・音質）から 1 つずつ選んで重ねられる。分類のタブには、その分類で今選んでいるものを出し、
 * 下のタイル・説明・スライダーは、開いている分類のものだけを出す。
 * 「試聴」中はカード自身の音をくり返し鳴らし、種類を替えるたびに同じ所から鳴らし直す。
 *
 * 一括設定が効いているカード（キャプションの個別設定と同じ考え方）:
 * - 未設定なら一括設定に従う。タイルやスライダーを動かすと、見えている組み合わせを引き継いで、このカードだけの設定になる。
 * - 「このカードはなし」は、一括設定が効いていても何も掛けない。
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import {
  AudioLines, Baby, Balloon, Bath, Bot, BrickWall, Check, ChevronsDown, ChevronsUp, Coffee, Disc3, Megaphone, MicVocal,
  Mountain, Phone, Play, Radio, RadioTower, Smile, Sparkles, Speaker, Square, Theater, Trophy, VolumeOff, Waves,
  type LucideIcon,
} from 'lucide-react';
import { useUIStore } from '../../stores/uiStore';
import type { AudioEffectLayer, AudioEffectPresetId, AudioEffectSettings } from '../../types';
import {
  startAudioEffectAudition,
  type AudioEffectAudition,
  type AudioEffectAuditionSource,
} from '../../utils/audioEffectAudition';
import {
  AUDIO_EFFECT_GROUPS,
  AUDIO_EFFECT_NOISE_DEFAULT,
  AUDIO_EFFECT_PRESETS,
  AUDIO_EFFECT_STRENGTH_DEFAULT,
  createAudioEffectLayer,
  createAudioEffectSettings,
  describeAudioEffect,
  findAudioEffectLayer,
  findAudioEffectPreset,
  replaceAudioEffectLayer,
  type AudioEffectGroupId,
} from '../../utils/audioEffects';
import { CompactFieldHeader } from './CompactField';
import NumericSliderField from './NumericSliderField';
import SettingsAccordionHeader from './SettingsAccordionHeader';
import StableLabel from './StableLabel';

const SLIDER_LABEL_CLASS = 'text-[10px] text-gray-400 md:text-xs';
/** 「なし」と 8 種類まで（3 列 × 3 段） */
const TILES_PER_GROUP = 9;
/** 見出しの右に出す名前の長さ。これを超える組み合わせは「高い声＋ほか2」のように縮める */
const BADGE_MAX_LENGTH = 14;

/** その分類で何も選んでいないときの説明 */
const GROUP_HINTS: Record<AudioEffectGroupId, string> = {
  voice: '声の高さや太さ、抑揚を変えます。1人の声だけが入った音に向いています。',
  device: '機器を通した音にします。声を変えたうえで、機器ごしにすることもできます。',
  space: 'その場所で鳴っている響きを付けます。機器の音も、選んだ場所で響きます。',
  tone: '最後に全体の音質を整えます。ほかの分類と一緒に使えます。',
};
/** 分類や種類を替えても下のスライダーが動かないよう、一番長い説明の行数を先に取っておく */
const LONGEST_DESCRIPTION = [...AUDIO_EFFECT_PRESETS.map((preset) => preset.description), ...Object.values(GROUP_HINTS)]
  .reduce((longest, text) => (text.length > longest.length ? text : longest), '');

const PRESET_ICONS: Record<AudioEffectPresetId, LucideIcon> = {
  voiceLow: ChevronsDown,
  voiceHigh: ChevronsUp,
  voiceChild: Baby,
  voiceAnimeGirl: Sparkles,
  voiceAnimeBoy: Smile,
  voiceHelium: Balloon,
  voiceHidden: MicVocal,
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
const WIDE_BUTTON_CLASS = `min-h-9 min-w-0 truncate rounded-lg border px-2 text-xs font-semibold transition disabled:opacity-50 ${FOCUS_CLASS}`;
const TILE_CLASS = `relative flex h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg border px-0.5 text-[11px] font-semibold leading-tight transition disabled:opacity-50 md:text-xs ${FOCUS_CLASS}`;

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

  const hasBulk = Boolean(bulkEffect);
  const isFollowingBulk = hasBulk && !effect;
  const shownEffect = effect ?? bulkEffect;
  const summary = describeAudioEffect(shownEffect);
  // 開いたときは、使っている最初の分類から見せる
  const shownGroup = pickedGroup ?? findAudioEffectPreset(shownEffect?.layers[0]?.preset)?.group ?? 'voice';
  const layer = findAudioEffectLayer(shownEffect, shownGroup);
  const preset = findAudioEffectPreset(layer?.preset);

  useEffect(() => {
    auditionRef.current?.update(shownEffect);
  }, [shownEffect]);
  useEffect(() => {
    if (isPreviewBusy || disabled) auditionRef.current?.stop();
  }, [disabled, isPreviewBusy]);
  useEffect(() => () => auditionRef.current?.stop(), []);

  /** 開いている分類だけを入れ替える。ほかの分類は、見えている組み合わせ（一括設定に従っていればその内容）のまま */
  const changeLayer = (next: AudioEffectLayer | null) => {
    const replaced = replaceAudioEffectLayer(shownEffect, shownGroup, next);
    // 一括設定が無いカードで全部外したら、未設定に戻す（あとから一括設定を入れたときに従えるように）
    onChange(replaced.layers.length === 0 && !hasBulk ? undefined : replaced);
  };
  const selectPreset = (id: AudioEffectPresetId) => {
    // 種類を替えて聞き比べるとき、合わせた強さと環境音の量は引き継ぐ
    changeLayer(layer ? { ...layer, preset: id } : createAudioEffectLayer(id));
  };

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
      settings: shownEffect,
      onStop: (reason) => {
        auditionRef.current = null;
        setIsAuditioning(false);
        if (reason === 'failed') useUIStore.getState().showToast('この素材は試聴できませんでした。プレビューで確かめてください');
      },
    });
  };

  const sliderClassName = `flex-1 min-w-0 ${ACCENT_CLASS[accent]} h-1 bg-gray-600 rounded appearance-none disabled:opacity-50 ${disabled || !layer ? '' : 'cursor-pointer'}`;
  const groupPresets = AUDIO_EFFECT_PRESETS.filter((item) => item.group === shownGroup);
  const groupLabel = AUDIO_EFFECT_GROUPS.find((group) => group.id === shownGroup)?.label;

  const content = (
    <>
      <CompactFieldHeader
        title={(
          <span className={`text-xs md:text-sm ${summary ? 'font-semibold text-sky-100' : 'text-gray-200'}`} title={summary ?? undefined}>
            {summary ?? '元の音'}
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
        resetTitle={hasBulk ? '一括設定に合わせる' : 'すべて外して元の音へ戻す'}
      />
      {hasBulk && (
        <>
          <div role="group" aria-label={`${target}で一括設定を使うか`} className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              aria-pressed={isFollowingBulk}
              onClick={() => onChange(undefined)}
              disabled={disabled}
              className={`${WIDE_BUTTON_CLASS} ${isFollowingBulk ? SELECTED_CLASS : IDLE_CLASS}`}
            >
              一括に合わせる
            </button>
            <button
              type="button"
              aria-pressed={effect?.layers.length === 0}
              onClick={() => onChange(createAudioEffectSettings())}
              disabled={disabled}
              className={`${WIDE_BUTTON_CLASS} ${effect?.layers.length === 0 ? SELECTED_CLASS : IDLE_CLASS}`}
            >
              このカードはなし
            </button>
          </div>
          <p className="px-0.5 text-[10px] leading-relaxed text-gray-400 md:text-xs">
            <StableLabel wrap reserve={['下で選び直すと、このカードだけの設定になります。']}>
              {isFollowingBulk ? '下で選び直すと、このカードだけの設定になります。' : 'このカードだけの設定を使っています。'}
            </StableLabel>
          </p>
        </>
      )}
      <div role="group" aria-label="音声エフェクトの分類" className="grid grid-cols-4 gap-0.5 rounded-lg border border-gray-700 bg-gray-900/90 p-0.5">
        {AUDIO_EFFECT_GROUPS.map((group) => {
          const isShown = group.id === shownGroup;
          const name = findAudioEffectPreset(findAudioEffectLayer(shownEffect, group.id)?.preset)?.shortLabel;
          return (
            <button
              key={group.id}
              type="button"
              aria-pressed={isShown}
              aria-label={`${group.label}: ${name ?? 'なし'}`}
              onClick={() => setPickedGroup(group.id)}
              className={`flex h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md leading-tight transition ${FOCUS_CLASS} ${
                isShown ? 'bg-gray-600 text-white' : 'text-gray-300 hover:text-white'
              }`}
            >
              <span className="whitespace-nowrap text-[11px] font-semibold md:text-xs">{group.label}</span>
              <span className={`max-w-full truncate px-0.5 text-[10px] md:text-[11px] ${name ? 'font-semibold text-sky-300' : isShown ? 'text-gray-300' : 'text-gray-500'}`}>
                {name ?? 'なし'}
              </span>
            </button>
          );
        })}
      </div>
      <div role="group" aria-label={groupLabel} className="grid grid-cols-3 gap-1.5">
        <button
          type="button"
          aria-pressed={!layer}
          aria-label={`${groupLabel}: なし`}
          onClick={() => changeLayer(null)}
          disabled={disabled}
          className={`${TILE_CLASS} ${layer ? IDLE_CLASS : SELECTED_CLASS}`}
        >
          <VolumeOff className={`h-4 w-4 shrink-0 ${layer ? 'text-gray-400' : 'text-sky-200'}`} aria-hidden="true" />
          <span>なし</span>
          {!layer && <Check className="absolute right-1 top-1 h-3 w-3 text-sky-200" aria-hidden="true" />}
        </button>
        {groupPresets.map((item) => {
          const Icon = PRESET_ICONS[item.id];
          const isSelected = item.id === layer?.preset;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={isSelected}
              aria-label={item.label}
              title={item.description}
              onClick={() => selectPreset(item.id)}
              disabled={disabled}
              className={`${TILE_CLASS} ${isSelected ? SELECTED_CLASS : IDLE_CLASS}`}
            >
              <Icon className={`h-4 w-4 shrink-0 ${isSelected ? 'text-sky-200' : 'text-gray-400'}`} aria-hidden="true" />
              <span className="max-w-full truncate">{item.shortLabel}</span>
              {isSelected && <Check className="absolute right-1 top-1 h-3 w-3 text-sky-200" aria-hidden="true" />}
            </button>
          );
        })}
        {/* 分類を替えても下の欄が動かないよう、空きの場所も取っておく */}
        {Array.from({ length: TILES_PER_GROUP - 1 - groupPresets.length }, (_, index) => (
          <span key={index} className="h-12" aria-hidden="true" />
        ))}
      </div>
      <p className="px-0.5 text-[10px] leading-relaxed text-gray-400 md:text-xs">
        <StableLabel wrap reserve={[LONGEST_DESCRIPTION]}>
          {preset?.description ?? GROUP_HINTS[shownGroup]}
        </StableLabel>
      </p>
      {/* 使えないときも薄く出しておき、選び替えても下の欄を動かさない */}
      <div className={`flex flex-col gap-0.5 ${layer ? '' : 'opacity-50'}`}>
        <span className={SLIDER_LABEL_CLASS}>{preset ? `「${preset.shortLabel}」の強さ` : '効果の強さ'}</span>
        <NumericSliderField
          ariaLabel={`${target}の音声エフェクトの強さ`}
          min={0}
          max={100}
          step={5}
          value={Math.round((layer?.strength ?? AUDIO_EFFECT_STRENGTH_DEFAULT) * 100)}
          disabled={disabled || !layer}
          onChange={(value) => layer && changeLayer({ ...layer, strength: value / 100 })}
          unit="%"
          sliderClassName={sliderClassName}
        />
      </div>
      <div className={`flex flex-col gap-0.5 ${preset?.noiseLabel ? '' : 'opacity-50'}`}>
        <span className={SLIDER_LABEL_CLASS}>
          {preset?.noiseLabel ? `${preset.noiseLabel}の大きさ` : `環境音の大きさ${preset ? '（この種類にはありません）' : ''}`}
        </span>
        <NumericSliderField
          ariaLabel={`${target}の${preset?.noiseLabel ?? '環境音'}の大きさ`}
          min={0}
          max={100}
          step={5}
          value={preset?.noiseLabel && layer ? Math.round(layer.noise * 100) : Math.round(AUDIO_EFFECT_NOISE_DEFAULT * 100)}
          disabled={disabled || !preset?.noiseLabel}
          onChange={(value) => layer && changeLayer({ ...layer, noise: value / 100 })}
          unit="%"
          sliderClassName={sliderClassName}
        />
      </div>
    </>
  );

  if (!isCollapsible) {
    return <div className="flex min-w-0 flex-col gap-1.5" data-testid="audio-effect-field">{content}</div>;
  }

  const shortSummary = describeAudioEffect(shownEffect, BADGE_MAX_LENGTH);
  const badge = shortSummary
    ? `${isFollowingBulk ? '一括: ' : ''}${shortSummary}`
    // 一括設定を外しているカードは、閉じていても分かるようにする
    : hasBulk ? 'なし' : null;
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
          <span className={`-my-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
            effect && shortSummary ? 'border-sky-500/50 bg-sky-500/15 text-sky-200' : 'border-gray-600 bg-gray-800 text-gray-300'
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
