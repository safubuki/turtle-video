/**
 * @file AiModal.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AIナレーションを生成するためのモーダルダイアログ。
 * PCでは番号付き枠で区切った左右2カラム（①原稿 → ②声・話し方）、
 * スマホでは2タブ構成＋下部固定作成バーで縦長・重複を解消し、
 * 代表ボイス＆よく使う声のワンタップ選択、瞬間タグ挿入、整理されたボイス探索を提供する。
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Sparkles,
  X,
  Loader,
  FileText,
  Mic,
  CircleHelp,
  Check,
  RotateCcw,
  Volume2,
  AlertTriangle,
  ExternalLink,
  Settings,
  ChevronDown,
  ChevronRight,
  ArrowLeft,
  Star,
  Play,
  Square,
  Download,
  Trash2,
  Shuffle,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import type {
  VoiceOption,
  NarrationScriptStyle,
  NarrationScriptModel,
  VoiceGenderFilter,
  NarrationTtsEngine,
  NarrationTtsTone,
  NarrationTtsPace,
  NarrationDeliverySettings,
  AiNarrationTakeCount,
  AiNarrationTakeCandidate,
} from '../../types';
import {
  formatVoiceOptionLabel,
  getVoiceOption,
  GEMINI_SCRIPT_MODEL,
  isVoiceId,
  NARRATION_SCRIPT_MODEL_OPTIONS,
  resolveVoiceSelectOptions,
} from '../../constants';
import NumericSliderField from '../common/NumericSliderField';
import StableLabel from '../common/StableLabel';
import { keepPressedPosition } from '../../utils/keepPressedPosition';
import { AiErrorNotice, AiScriptStatusPanel } from './AiRequestStatus';
import NarrationReadingPanel from './NarrationReadingPanel';
import TakeScriptPanel from './TakeScriptPanel';
import { getStoredApiKey } from './SettingsModal';
import { listGemini38Voices, type Gemini38Voice } from '../../utils/gemini38Voices';
import type { GeminiErrorInfo } from '../../utils/geminiErrors';
import type { AiScriptStatus } from '../../utils/narrationScriptGeneration';
import {
  BASIC_VOICE_MOOD_GROUPS,
  EXTRA_VOICE_AGE_GROUPS,
  formatCompactExtraVoiceCard,
  formatPersonaLabel,
  formatContextLabel,
  formatVoiceDescription,
  wrapVoiceTooltip,
  getPersonaSelectOptions,
  getContextSelectOptions,
  voiceMatchesAgeGroup,
  voiceMatchesBasicMood,
  voiceMatchesPurposeGroup,
  type BasicVoiceMoodGroup,
  type ExtraVoiceAgeGroup,
  type VoicePurposeGroup,
} from '../../utils/gemini38VoiceCategories';
import {
  NARRATION_EXTRA_INLINE_EVENT_PRESETS,
  NARRATION_INLINE_EVENT_PRESETS,
  NARRATION_TONE_PRESETS,
  alternateLineSpeakers,
  clearAllDeliveryMarkers,
  hasBothSpeakers,
  insertInlineEventMarker,
  listAppliedInlineEventLabels,
  listAppliedToneLabels,
  normalizeSpeakerMarkers,
  setLineSpeaker,
  stripDeliveryMarkers,
  stripSpeakerMarkers,
  unwrapRangeTone,
  wrapRangeWithTone,
  type NarrationSpeaker,
} from '../../utils/narrationDelivery';
import {
  estimateNarrationSeconds,
  getScriptCharBounds,
  SCRIPT_SECONDS_MAX,
  SCRIPT_SECONDS_MIN,
  SCRIPT_SECONDS_STEP,
  SCRIPT_SECONDS_TICKS,
  SCRIPT_STYLE_OPTIONS,
} from '../../utils/narrationScript';
import {
  GEMINI_38_ATMOSPHERE_PRESETS,
  TONE_FALLBACK_LABELS,
  GEMINI_38_VOICE_ADJUSTMENTS,
  DEFAULT_NARRATION_DELIVERY,
  composeAtmosphereStyleDetail,
  isSameNarrationDelivery,
  parseAtmosphereStyleDetail,
  resolveActiveAtmospherePresetIds,
  setVoiceAdjustment,
  toggleAtmospherePreset,
  type Gemini38AtmospherePreset,
} from '../../utils/gemini38Tts';
import {
  QUICK_FEMALE_VOICES,
  QUICK_MALE_VOICES,
  ensureAiVoiceInHistory,
  getFrequentAiVoices,
  recordAiVoiceUsage,
  type AiVoiceUsageEntry,
} from '../../utils/aiVoiceRecents';
import { useDisableBodyScroll } from '../../hooks/useDisableBodyScroll';
import { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport';
import { buildScriptCaretPreview } from '../../utils/scriptCaretPreview';
import type { AiNarrationTakeProgress } from '../../utils/aiNarrationTakes';

interface AiModalProps {
  isOpen: boolean;
  offlineMode?: boolean;
  onClose: () => void;
  aiPrompt: string;
  aiPromptDetail: string;
  aiScript: string;
  /** AI原稿の長さの目安（秒） */
  aiScriptSeconds: number;
  /** AI原稿の文章のスタイル */
  aiScriptStyle?: NarrationScriptStyle;
  /** 原稿を作る AI */
  aiScriptModel?: NarrationScriptModel;
  /** 原稿作成の経過・失敗の理由 */
  aiScriptStatus?: AiScriptStatus | null;
  /** 音声作成の失敗の理由 */
  aiSpeechError?: GeminiErrorInfo | null;
  aiVoice: string;
  /** 掛け合いの 2 人目（B）の声。空なら 1 人読み */
  aiSecondVoice?: string;
  /** 掛け合いの 2 人目（B）の話し方 */
  aiSecondDelivery?: NarrationDeliverySettings;
  aiVoiceStyle: string;
  aiNarrationScene: string;
  aiTtsEngine: NarrationTtsEngine;
  aiTtsTone: NarrationTtsTone;
  aiTtsPace: NarrationTtsPace;
  aiTtsStyleDetail: string;
  aiTakeCount?: AiNarrationTakeCount;
  /** キャプションも一緒に付けるか。undefined なら選択肢を出さない */
  captionsWithNarration?: boolean;
  onCaptionsWithNarrationChange?: (enabled: boolean) => void;
  isEditingNarration?: boolean;
  aiNarrationTakes?: AiNarrationTakeCandidate[];
  aiTakeGenerationProgress?: AiNarrationTakeProgress | null;
  aiTakePartialFailureNotice?: string;
  isAiLoading: boolean;
  voiceOptions: VoiceOption[];
  onPromptChange: (value: string) => void;
  onPromptDetailChange: (value: string) => void;
  onScriptChange: (value: string) => void;
  onScriptSecondsChange: (value: number) => void;
  onScriptStyleChange?: (value: NarrationScriptStyle) => void;
  onScriptModelChange?: (value: NarrationScriptModel) => void;
  onSwitchScriptModel?: () => void;
  onCancelScript?: () => void;
  onDismissSpeechError?: () => void;
  onVoiceChange: (value: string) => void;
  onSecondVoiceChange?: (value: string) => void;
  onSecondDeliveryChange?: (value: NarrationDeliverySettings) => void;
  onVoiceStyleChange: (value: string) => void;
  onNarrationSceneChange: (scene: string) => void;
  onTtsEngineChange: (engine: NarrationTtsEngine) => void;
  onTtsToneChange: (tone: NarrationTtsTone) => void;
  onTtsPaceChange: (pace: NarrationTtsPace) => void;
  onTtsStyleDetailChange: (style: string) => void;
  onTakeCountChange?: (count: AiNarrationTakeCount) => void;
  onGenerateScript: () => void;
  onGenerateSpeech: (takeCount?: AiNarrationTakeCount) => void;
  onAdoptTake?: (takeId: string) => void;
  onSaveTake?: (takeId: string) => void | Promise<void>;
  onDiscardTakes?: () => void;
  onOpenHelp?: () => void;
}

/** 見出し付きの 1 行の切り替え（「話す速さ」「声の高さ」「抑揚」「読み手」） */
function SegmentedRow<T extends string>({ label, options, value, onChange, fitContent = false }: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  /** 文字の長さに合わせて幅を決める（長い選択肢が狭い画面で重ならないようにする） */
  fitContent?: boolean;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <span className={`text-xs md:text-sm font-semibold text-gray-200 shrink-0 ${fitContent ? '' : 'w-18'}`}>{label}</span>
      <div
        role="group"
        aria-label={label}
        className={`grid grid-flow-col ${fitContent ? 'auto-cols-auto' : 'auto-cols-fr'} gap-1 flex-1 p-0.5 rounded-lg bg-gray-900/90 border border-gray-700`}
      >
        {options.map((opt) => {
          const active = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(opt.value)}
              className={`min-h-8 rounded-md text-xs md:text-sm font-semibold transition whitespace-nowrap ${
                active
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-gray-300 hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const PACE_OPTIONS: ReadonlyArray<{ value: NarrationTtsPace; label: string }> = [
  { value: 'slow', label: 'ゆっくり' },
  { value: 'normal', label: '標準' },
  { value: 'fast', label: '速め' },
];

const ENGINE_OPTIONS: ReadonlyArray<{ value: NarrationTtsEngine; label: string }> = [
  { value: 'gemini-3.8-flash-tts', label: '高音質 Flash' },
  { value: 'gemini-3.8-flash-lite-tts', label: '高速 Flash-Lite' },
];

const TAKE_COUNT_OPTIONS: ReadonlyArray<{
  value: AiNarrationTakeCount;
  label: string;
  hint: string;
}> = [
  { value: 1, label: '1つ', hint: '1パターン作成してそのまま追加' },
  { value: 2, label: '2つ', hint: '2パターン作成して聞き比べ' },
  { value: 3, label: '3つ', hint: '3パターン作成して聞き比べ' },
];

function formatTakeSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0.0秒';
  return `${seconds.toFixed(1)}秒`;
}

function formatTakeGenerationProgress(
  progress: AiNarrationTakeProgress,
  isRetry: boolean,
): string {
  const action = isRetry ? '再生成中' : '順番に生成中';
  if (progress.phase === 'retrying') {
    const reason = progress.retryStatus === 429
      ? '利用制限(429)のため待機して再試行中'
      : progress.retryStatus
        ? `混雑(${progress.retryStatus})のため再試行中`
        : '一時エラーのため再試行中';
    return `案${progress.currentTake}/${progress.total}: ${reason}…`;
  }
  if (progress.phase === 'waiting') {
    return `${progress.completed}/${progress.total} 完了 · 案${progress.currentTake}を準備中…`;
  }
  return `案${progress.currentTake}/${progress.total}を${action}…`;
}

const READER_OPTIONS: ReadonlyArray<{ value: 'single' | 'dialogue'; label: string }> = [
  { value: 'single', label: '1人' },
  { value: 'dialogue', label: '2人の掛け合い' },
];

/**
 * 話し方の設定を 1 行で表す（例「明るく元気＋楽しくコミカル · 高さ:低め」）。
 * 速さは、alwaysShowPace のときだけ標準でも出す。
 */
function describeDelivery(delivery: NarrationDeliverySettings, alwaysShowPace = false): string {
  const { adjustments, freeText } = parseAtmosphereStyleDetail(delivery.styleDetail);
  const activeIds = resolveActiveAtmospherePresetIds(delivery.tone, delivery.styleDetail);
  const labels = GEMINI_38_ATMOSPHERE_PRESETS
    .filter((preset) => activeIds.includes(preset.id))
    .map((preset) => preset.label);
  // 旧データの calm など、ボタンに無い声の調子
  if (labels.length === 0 && delivery.tone !== 'natural') labels.push(TONE_FALLBACK_LABELS[delivery.tone]);
  const base = labels.join('＋') || '自然（標準）';
  const parts = [freeText ? `${base}（${freeText}）` : base];
  if (alwaysShowPace || delivery.pace !== 'normal') {
    parts.push(`速さ:${PACE_OPTIONS.find((opt) => opt.value === delivery.pace)?.label ?? '標準'}`);
  }
  for (const entry of GEMINI_38_VOICE_ADJUSTMENTS) {
    const value = adjustments[entry.id];
    const option = entry.options.find((candidate) => candidate.value === value);
    if (option && value !== 'normal') parts.push(`${entry.shortLabel}:${option.label}`);
  }
  return parts.join(' · ');
}

/** 掛け合いの A / B を見分ける色（原稿欄のボタンと声の切り替えで共通） */
const SPEAKER_STYLES: Record<NarrationSpeaker, { badge: string; active: string; idle: string; text: string }> = {
  A: {
    badge: 'bg-sky-500 text-white',
    active: 'bg-sky-600/30 border-sky-400 text-white ring-1 ring-sky-400/70',
    idle: 'bg-sky-950/40 border-sky-500/40 text-sky-100 hover:border-sky-400',
    text: 'text-sky-300',
  },
  B: {
    badge: 'bg-amber-500 text-gray-950',
    active: 'bg-amber-500/25 border-amber-400 text-white ring-1 ring-amber-400/70',
    idle: 'bg-amber-950/30 border-amber-500/40 text-amber-100 hover:border-amber-400',
    text: 'text-amber-300',
  },
};

/** 掛け合いの声の切り替えの下に出す案内。1 つだけ出す */
const DIALOGUE_VOICE_NOTES = {
  guide: 'A・Bを押してから、声と話し方を選びます。2人で別々に決められます。',
  sameVoice: 'AとBが同じ声です。どちらかを変えると聞き分けやすくなります。',
  extraVoice: '追加の声は掛け合いで使えないことがあります。うまく作れないときは基本の声を選んでください。',
} as const;

/** 「最近使用した声」に並べる ID（最大 4 件）。今選んでいる声が入りきらないときは、後ろの声と入れ替える */
function listVoiceChipIds(recent: readonly AiVoiceUsageEntry[], current: readonly string[]): string[] {
  const selected = [...new Set(current.filter(Boolean))];
  const ids = [...new Set(recent.map((entry) => entry.id))].slice(0, 4);
  const missing = selected.filter((id) => !ids.includes(id));
  for (let i = ids.length - 1; i >= 0 && ids.length + missing.length > 4; i -= 1) {
    if (!selected.includes(ids[i])) ids.splice(i, 1);
  }
  return [...ids, ...missing];
}

function SpeakerBadge({ speaker }: { speaker: NarrationSpeaker }) {
  return (
    <span className={`w-5 h-5 rounded-full text-xs font-bold inline-flex items-center justify-center shrink-0 ${SPEAKER_STYLES[speaker].badge}`}>
      {speaker}
    </span>
  );
}

/** 掛け合いで、どちらの人（A / B）の設定を変えるかの切り替え。今の設定も見せる */
function SpeakerSwitch({ label, value, onChange, items }: {
  label: string;
  value: NarrationSpeaker;
  onChange: (speaker: NarrationSpeaker) => void;
  items: ReadonlyArray<{ speaker: NarrationSpeaker; title: string; summary: string }>;
}) {
  return (
    <div className="grid grid-cols-2 gap-1.5" role="group" aria-label={label}>
      {items.map(({ speaker, title, summary }) => {
        const active = value === speaker;
        return (
          <button
            key={speaker}
            type="button"
            aria-pressed={active}
            title={summary}
            onClick={() => onChange(speaker)}
            className={`min-h-11 px-2.5 py-1 rounded-lg border text-left transition flex items-center gap-2 min-w-0 ${
              active ? SPEAKER_STYLES[speaker].active : 'bg-gray-900/80 border-gray-700 text-gray-300 hover:border-gray-500'
            }`}
          >
            <SpeakerBadge speaker={speaker} />
            <span className="min-w-0 flex flex-col">
              <span className="text-xs md:text-sm font-bold leading-tight truncate">{title}</span>
              <span className="text-[11px] md:text-xs text-gray-300 leading-tight truncate">{summary}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** 追加音声向けの簡潔な日本語用途チップ（ごちゃつきを抑えた6択） */
const EXTRA_VOICE_PURPOSE_CHIPS: ReadonlyArray<{ id: VoicePurposeGroup; label: string }> = [
  { id: 'all', label: 'すべて' },
  { id: 'narration', label: '解説・動画' },
  { id: 'storytelling', label: '物語・朗読' },
  { id: 'character', label: '会話・親しみ' },
  { id: 'commercial', label: 'CM・PR' },
  { id: 'announcement', label: 'ニュース・案内' },
];

/** 基本ボイスの説明文から二重の英語括弧表記を避けて整形する */
function formatBasicVoiceDesc(voice: VoiceOption): string {
  const desc = voice.desc.trim();
  if (!voice.traitEn) return desc;
  if (desc.toLowerCase().includes(voice.traitEn.toLowerCase())) {
    return desc;
  }
  return `${desc}（${voice.traitEn}）`;
}

/** 基本ボイスの日本語のみの短い特徴名を取り出す */
function extractShortJapaneseTrait(desc: string): string {
  return desc.replace(/[（(][^）)]*[）)]/g, '').trim() || desc;
}

/**
 * AIナレーション生成モーダル
 */
const AiModal: React.FC<AiModalProps> = ({
  isOpen,
  offlineMode = false,
  onClose,
  onOpenHelp,
  aiPrompt,
  aiPromptDetail,
  aiScript,
  aiScriptSeconds,
  aiScriptStyle = 'standard',
  aiScriptModel = GEMINI_SCRIPT_MODEL,
  aiScriptStatus = null,
  aiSpeechError = null,
  aiVoice: primaryVoice,
  aiSecondVoice = '',
  aiSecondDelivery = DEFAULT_NARRATION_DELIVERY,
  aiVoiceStyle: _aiVoiceStyle,
  aiNarrationScene: _aiNarrationScene,
  aiTtsEngine,
  aiTtsTone: primaryTone,
  aiTtsPace: primaryPace,
  aiTtsStyleDetail: primaryStyleDetail,
  aiTakeCount,
  captionsWithNarration,
  onCaptionsWithNarrationChange,
  isEditingNarration = false,
  aiNarrationTakes = [],
  aiTakeGenerationProgress = null,
  aiTakePartialFailureNotice = '',
  isAiLoading,
  voiceOptions,
  onPromptChange,
  onPromptDetailChange,
  onScriptChange,
  onScriptSecondsChange,
  onScriptStyleChange,
  onScriptModelChange,
  onSwitchScriptModel,
  onCancelScript,
  onDismissSpeechError,
  onVoiceChange: onPrimaryVoiceChange,
  onSecondVoiceChange,
  onSecondDeliveryChange,
  onVoiceStyleChange: _onVoiceStyleChange,
  onNarrationSceneChange: _onNarrationSceneChange,
  onTtsEngineChange,
  onTtsToneChange,
  onTtsPaceChange,
  onTtsStyleDetailChange,
  onTakeCountChange,
  onGenerateScript,
  onGenerateSpeech,
  onAdoptTake,
  onSaveTake,
  onDiscardTakes,
}) => {
  useDisableBodyScroll(isOpen);

  /** 2 人の掛け合い。声と話し方の欄は、選んでいる人（A / B）の分だけを読み書きする */
  const isDialogue = Boolean(aiSecondVoice);
  const [voiceSlot, setVoiceSlot] = useState<NarrationSpeaker>('A');
  const isEditingSecondVoice = isDialogue && voiceSlot === 'B';
  const aiVoice = isEditingSecondVoice ? aiSecondVoice : primaryVoice;
  const onVoiceChange = (value: string) => {
    if (isEditingSecondVoice) onSecondVoiceChange?.(value);
    else onPrimaryVoiceChange(value);
  };
  const primaryDelivery: NarrationDeliverySettings = {
    tone: primaryTone, pace: primaryPace, styleDetail: primaryStyleDetail,
  };
  const { tone: aiTtsTone, pace: aiTtsPace, styleDetail: aiTtsStyleDetail } = isEditingSecondVoice
    ? aiSecondDelivery
    : primaryDelivery;
  const writeDelivery = (speaker: NarrationSpeaker, next: NarrationDeliverySettings) => {
    if (speaker === 'B') {
      onSecondDeliveryChange?.(next);
      return;
    }
    if (next.tone !== primaryTone) onTtsToneChange(next.tone);
    if (next.pace !== primaryPace) onTtsPaceChange(next.pace);
    if (next.styleDetail !== primaryStyleDetail) onTtsStyleDetailChange(next.styleDetail);
  };
  /** 「この設定をBにも使う」で上書きする前の設定。押し間違えたときに戻せるようにする */
  const [copiedDelivery, setCopiedDelivery] = useState<{
    speaker: NarrationSpeaker;
    previous: NarrationDeliverySettings;
  } | null>(null);
  const changeDelivery = (patch: Partial<NarrationDeliverySettings>) => {
    setCopiedDelivery(null);
    writeDelivery(isEditingSecondVoice ? 'B' : 'A', {
      tone: aiTtsTone, pace: aiTtsPace, styleDetail: aiTtsStyleDetail, ...patch,
    });
  };
  /** 1 人に戻したときの控え。すぐ 2 人へ戻せば、割り当てと B の声をそのまま復元する */
  const lastDialogueRef = useRef<{ marked: string; plain: string; secondVoice: string } | null>(null);
  /** 原稿欄で選択中の短い言葉（読み方の指定へ渡す） */
  const [selectedWord, setSelectedWord] = useState('');

  const [apiKey, setApiKey] = useState(() => getStoredApiKey() || import.meta.env.VITE_GEMINI_API_KEY || '');
  const [activeMobileTab, setActiveMobileTab] = useState<'script' | 'voice'>('script');
  const [isPromptPanelOpen, setIsPromptPanelOpen] = useState(true);
  const [isVoiceExplorerOpen, setIsVoiceExplorerOpen] = useState(false);
  const [isTakeCompareOpen, setIsTakeCompareOpen] = useState(false);
  const [localTakeCount, setLocalTakeCount] = useState<AiNarrationTakeCount>(1);
  const [playingTakeId, setPlayingTakeId] = useState<string | null>(null);
  const [takePlayheadSec, setTakePlayheadSec] = useState<Record<string, number>>({});
  const [savingTakeId, setSavingTakeId] = useState<string | null>(null);
  const [savedTakeIds, setSavedTakeIds] = useState<Record<string, boolean>>({});
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const prevTakeIdsKeyRef = useRef('');
  const [frequentVoices, setFrequentVoices] = useState<AiVoiceUsageEntry[]>(() => getFrequentAiVoices(4));
  /**
   * 「最近使用した声」に並べる声。開いたときと、声探しから戻ったときだけ作り直す。
   * 声を押すたびに並べ替えると、押したボタンやその下のボタンが動いて押し間違える。
   */
  const [voiceChipIds, setVoiceChipIds] = useState<string[]>([]);

  const effectiveTakeCount: AiNarrationTakeCount = aiTakeCount ?? localTakeCount;
  const handleSelectTakeCount = (count: AiNarrationTakeCount) => {
    setLocalTakeCount(count);
    onTakeCountChange?.(count);
  };

  /** 声探しサブビューの状態 */
  const [voiceGenderFilter, setVoiceGenderFilter] = useState<VoiceGenderFilter>('all');
  const [basicVoiceMood, setBasicVoiceMood] = useState<BasicVoiceMoodGroup>('all');
  const [extraPurposeGroup, setExtraPurposeGroup] = useState<VoicePurposeGroup>('all');
  const [extraAgeGroup, setExtraAgeGroup] = useState<ExtraVoiceAgeGroup>('all');
  const [showDetailedExtraFilters, setShowDetailedExtraFilters] = useState(false);
  const [voiceSource, setVoiceSource] = useState<'basic' | 'library'>('basic');
  const [voiceSearch, setVoiceSearch] = useState('');
  const [voiceLanguage, setVoiceLanguage] = useState<'ja' | 'en'>('ja');
  const [voicePersona, setVoicePersona] = useState('');
  const [voiceContext, setVoiceContext] = useState('');
  const [libraryVoices, setLibraryVoices] = useState<Gemini38Voice[]>([]);
  const [libraryLoaded, setLibraryLoaded] = useState(false);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryError, setLibraryError] = useState('');
  const libraryRequestRef = useRef<AbortController | null>(null);

  /** 区間語り口調の自由入力 */
  const [customToneText, setCustomToneText] = useState('');
  const [selectionHint, setSelectionHint] = useState('');
  const [isExtraInlineEventsOpen, setIsExtraInlineEventsOpen] = useState(false);
  const [isScriptExpandedMobile, setIsScriptExpandedMobile] = useState(false);
  const [scriptSelection, setScriptSelection] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const scriptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scriptSelectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const skippedDomSelectionSyncRef = useRef(false);
  const pendingTextareaRestoreRef = useRef<{ caret: number; scrollTop: number; shouldFocus: boolean } | null>(null);
  const modalBackdropRef = useRef<HTMLDivElement | null>(null);
  const modalHistoryIdRef = useRef<string | null>(null);
  const closedByPopstateRef = useRef(false);
  const sheetScrollRef = useRef<HTMLDivElement>(null);
  const touchStartXRef = useRef<number | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const touchStartScrollTopRef = useRef(0);
  const touchDeltaYRef = useRef(0);
  const swipeCloseEligibleRef = useRef(false);

  const { isMobileKeyboardOpen, isUltraShortViewport } = useMobileVisualViewport(isOpen, modalBackdropRef);
  const hasApiKey = Boolean(apiKey.trim());

  const stopPreviewPlayback = (resetPlayhead = false) => {
    const audio = previewAudioRef.current;
    if (audio) {
      audio.pause();
      audio.onended = null;
      audio.ontimeupdate = null;
      audio.onerror = null;
      previewAudioRef.current = null;
    }
    setPlayingTakeId(null);
    if (resetPlayhead) {
      setTakePlayheadSec({});
    }
  };

  useEffect(() => {
    if (isOpen) {
      setApiKey(getStoredApiKey() || import.meta.env.VITE_GEMINI_API_KEY || '');
      const recentVoices = getFrequentAiVoices(4);
      setFrequentVoices(recentVoices);
      setVoiceChipIds(listVoiceChipIds(recentVoices, [primaryVoice, aiSecondVoice]));
      setIsVoiceExplorerOpen(false);
      setIsTakeCompareOpen(aiNarrationTakes.length > 0);
      setActiveMobileTab('script');
      setVoiceSlot('A');
      setCopiedDelivery(null);
      setSelectedWord('');
      lastDialogueRef.current = null;
      setShowDetailedExtraFilters(false);
      setIsExtraInlineEventsOpen(false);
      setIsScriptExpandedMobile(false);
      skippedDomSelectionSyncRef.current = false;
      // 既存原稿の再編集（テーマ空・原稿あり）は原稿欄を広く見せるため初期折りたたみ
      setIsPromptPanelOpen(!aiScript.trim() || Boolean(aiPrompt.trim() || aiPromptDetail.trim()));
      setVoiceSource(!isVoiceId(aiVoice) ? 'library' : 'basic');
    } else {
      stopPreviewPlayback(true);
      setIsTakeCompareOpen(false);
      setSavedTakeIds({});
      setSavingTakeId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  /** 原稿欄のカーソル位置・選択範囲・短い言葉（読み方指定用）を同期する */
  const updateSelectedWord = () => {
    const el = scriptTextareaRef.current;
    if (!el) return;
    skippedDomSelectionSyncRef.current = false;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    scriptSelectionRef.current = { start, end };
    setScriptSelection((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    const selected = stripDeliveryMarkers(el.value.slice(start, end)).trim();
    setSelectedWord(selected.length <= 20 && !/[\n。、！？]/.test(selected) ? selected : '');
  };

  // モーダルを開いた直後に、原稿欄の初期カーソル位置を挿入位置プレビューへ反映する
  useLayoutEffect(() => {
    if (!isOpen) return;
    const el = scriptTextareaRef.current;
    const start = el?.selectionStart ?? aiScript.length;
    const end = el?.selectionEnd ?? start;
    scriptSelectionRef.current = { start, end };
    setScriptSelection({ start, end });
  }, [isOpen]);

  // スマホで選択の端をつまんで動かしたときは onSelect が呼ばれないことがあるため、選択の変化を直接受け取る
  useEffect(() => {
    if (!isOpen) return;
    const handleSelectionChange = () => {
      if (scriptTextareaRef.current && document.activeElement === scriptTextareaRef.current) updateSelectedWord();
    };
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => document.removeEventListener('selectionchange', handleSelectionChange);
  }, [isOpen]);

  const takeIdsKey = aiNarrationTakes.map((take) => take.id).join('|');
  useEffect(() => {
    if (takeIdsKey === prevTakeIdsKeyRef.current) return;
    prevTakeIdsKeyRef.current = takeIdsKey;
    stopPreviewPlayback(true);
    setSavedTakeIds({});
    setSavingTakeId(null);
    if (aiNarrationTakes.length > 0) {
      setIsVoiceExplorerOpen(false);
      setIsTakeCompareOpen(true);
    } else {
      setIsTakeCompareOpen(false);
    }
  }, [takeIdsKey, aiNarrationTakes.length]);

  const isTakeCompareVisible = isTakeCompareOpen && aiNarrationTakes.length > 0 && !isVoiceExplorerOpen;
  // 前の画面のスクロール位置を引き継ぐと、小さい画面では原稿が最初から隠れてしまう
  useLayoutEffect(() => {
    if (isTakeCompareVisible && sheetScrollRef.current) sheetScrollRef.current.scrollTop = 0;
  }, [isTakeCompareVisible, takeIdsKey]);

  useEffect(() => {
    return () => {
      stopPreviewPlayback(false);
    };
  }, []);

  useEffect(() => {
    setLibraryLoading(false);
    return () => {
      libraryRequestRef.current?.abort();
      libraryRequestRef.current = null;
    };
  }, [isOpen, aiTtsEngine, offlineMode]);

  useEffect(() => {
    if (isOpen && isVoiceExplorerOpen && voiceSource === 'library' && !libraryLoaded && !libraryLoading && libraryVoices.length === 0) {
      void loadVoiceLibrary();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, isVoiceExplorerOpen, voiceSource, libraryLoaded, libraryLoading, libraryVoices.length]);

  const isEditableTouchTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false;
    return target.closest('textarea, input:not([type="radio"]):not([type="checkbox"]):not([type="range"]), select, [contenteditable="true"]') !== null;
  };

  const isMobileViewport = () => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(max-width: 767px)').matches;
  };

  const voiceGenderFilterOptions: { id: VoiceGenderFilter; label: string }[] = [
    { id: 'all', label: 'すべて' },
    { id: 'female', label: '女性' },
    { id: 'male', label: '男性' },
  ];

  const loadVoiceLibrary = async () => {
    libraryRequestRef.current?.abort();
    libraryRequestRef.current = null;
    setLibraryLoading(false);
    setLibraryVoices([]);
    setLibraryLoaded(false);
    if (offlineMode) {
      setLibraryError('オフラインモードを解除すると追加の声を読み込めます。');
      return;
    }
    const storedKey = getStoredApiKey() || import.meta.env.VITE_GEMINI_API_KEY || '';
    if (!storedKey) {
      setLibraryError('APIキーを設定すると追加の声を読み込めます。');
      return;
    }
    const controller = new AbortController();
    libraryRequestRef.current = controller;
    setLibraryLoading(true);
    setLibraryError('');
    try {
      const voices = await listGemini38Voices(storedKey, controller.signal);
      if (!controller.signal.aborted) {
        setLibraryVoices(voices);
        setLibraryLoaded(true);
        const savedVoice = !isVoiceId(aiVoice) && voices.find((voice) => voice.id === aiVoice);
        if (savedVoice) {
          setVoiceLanguage(savedVoice.languageCode.slice(0, 2).toLowerCase() as 'ja' | 'en');
          setVoicePersona('');
          setVoiceContext('');
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setLibraryError(error instanceof Error ? error.message : '音声一覧の取得に失敗しました。');
      }
    } finally {
      if (!controller.signal.aborted) setLibraryLoading(false);
      if (libraryRequestRef.current === controller) libraryRequestRef.current = null;
    }
  };

  const extraVoices = useMemo(
    () => libraryVoices.filter((voice) => !voiceOptions.some((option) => option.id === voice.id)),
    [libraryVoices, voiceOptions],
  );
  const languageVoices = useMemo(
    () => extraVoices.filter((voice) => voice.languageCode.toLowerCase().startsWith(voiceLanguage)),
    [extraVoices, voiceLanguage],
  );

  const jaVoiceCount = useMemo(
    () => extraVoices.filter((v) => v.languageCode.toLowerCase().startsWith('ja')).length,
    [extraVoices],
  );
  const enVoiceCount = useMemo(
    () => extraVoices.filter((v) => v.languageCode.toLowerCase().startsWith('en')).length,
    [extraVoices],
  );

  const contextOptions = useMemo(
    () => getContextSelectOptions(languageVoices, voiceLanguage, voiceGenderFilter),
    [languageVoices, voiceLanguage, voiceGenderFilter],
  );
  const personaOptions = useMemo(
    () => getPersonaSelectOptions(languageVoices, voiceLanguage, voiceGenderFilter, voiceContext),
    [languageVoices, voiceLanguage, voiceGenderFilter, voiceContext],
  );

  const normalizedSearch = voiceSearch.trim().toLocaleLowerCase();
  const matchesSearch = (id: string, label: string, description: string, language = '') =>
    !normalizedSearch || `${id} ${label} ${description} ${language}`.toLocaleLowerCase().includes(normalizedSearch);

  const filteredBaseVoices = useMemo(
    () => resolveVoiceSelectOptions(voiceOptions, voiceGenderFilter, aiVoice)
      .filter((voice) =>
        voice.id === aiVoice
        || (voiceMatchesBasicMood(voice, basicVoiceMood) && matchesSearch(voice.id, voice.label, voice.desc)),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [voiceOptions, voiceGenderFilter, basicVoiceMood, aiVoice, normalizedSearch],
  );
  const baseVoiceChoices = filteredBaseVoices.filter((voice) => voice.id !== aiVoice);

  const filteredExtraVoices = useMemo(
    () => languageVoices.filter((voice) => {
      const compact = formatCompactExtraVoiceCard(voice);
      return (
        voiceMatchesPurposeGroup(voice, extraPurposeGroup)
        && voiceMatchesAgeGroup(voice, extraAgeGroup)
        && (!voicePersona || voice.persona.trim() === voicePersona.trim())
        && (!voiceContext || voice.context.trim() === voiceContext.trim())
        && (voiceGenderFilter === 'all' || voice.gender === voiceGenderFilter)
        && matchesSearch(
          voice.id,
          `${voice.label} ${compact.primaryTitle} ${compact.ageLabel}`,
          `${compact.summaryLine} ${voice.description} ${voice.persona} ${voice.context}`,
          voice.languageCode,
        )
      );
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [languageVoices, extraPurposeGroup, extraAgeGroup, voicePersona, voiceContext, voiceGenderFilter, normalizedSearch],
  );
  const extraVoiceChoices = filteredExtraVoices.filter((voice) => voice.id !== aiVoice);

  const selectedVoice = getVoiceOption(aiVoice) ?? voiceOptions.find((voice) => voice.id === aiVoice);
  const selectedExtraVoice = extraVoices.find((voice) => voice.id === aiVoice);
  const selectedExtraCompact = useMemo(
    () => (selectedExtraVoice ? formatCompactExtraVoiceCard(selectedExtraVoice) : null),
    [selectedExtraVoice],
  );
  const selectedFrequentEntry = frequentVoices.find((entry) => entry.id === aiVoice);
  const filteredCount = voiceSource === 'library'
    ? extraVoiceChoices.length
    : baseVoiceChoices.length;
  const voiceVisibleInSelect = voiceSource === 'library'
    ? filteredExtraVoices.some((voice) => voice.id === aiVoice)
    : filteredBaseVoices.some((voice) => voice.id === aiVoice);

  const hasActiveVoiceFilters =
    voiceGenderFilter !== 'all'
    || basicVoiceMood !== 'all'
    || extraPurposeGroup !== 'all'
    || extraAgeGroup !== 'all'
    || Boolean(voicePersona)
    || Boolean(voiceContext)
    || Boolean(voiceSearch);

  const resetVoiceFilters = () => {
    setVoiceGenderFilter('all');
    setBasicVoiceMood('all');
    setExtraPurposeGroup('all');
    setExtraAgeGroup('all');
    setVoicePersona('');
    setVoiceContext('');
    setVoiceSearch('');
  };

  /** 声IDから「よく使う声」チップ用の表示メタを解決する */
  const resolveVoiceChipMeta = (id: string, entry?: AiVoiceUsageEntry) => {
    const quick = [...QUICK_FEMALE_VOICES, ...QUICK_MALE_VOICES].find((v) => v.id === id);
    const basic = getVoiceOption(id) ?? voiceOptions.find((v) => v.id === id);
    if (basic) {
      return {
        id: basic.id,
        label: basic.label,
        shortLabel: quick?.shortLabel || extractShortJapaneseTrait(basic.desc),
        gender: basic.gender as 'female' | 'male',
        count: entry?.count,
      };
    }
    const extra = extraVoices.find((v) => v.id === id);
    if (extra) {
      const compact = formatCompactExtraVoiceCard(extra);
      return {
        id: extra.id,
        label: extra.label,
        shortLabel: compact.primaryTitle,
        gender: extra.gender,
        count: entry?.count,
      };
    }
    return {
      id,
      label: entry?.label || id,
      shortLabel: entry?.shortLabel || 'カスタム声',
      gender: entry?.gender ?? ('neutral' as const),
      count: entry?.count,
    };
  };

  /** 「最近使用した声」のチップ。並びと数は voiceChipIds のまま変えない */
  const quickFrequentChips = voiceChipIds.map((id) => (
    resolveVoiceChipMeta(id, frequentVoices.find((entry) => entry.id === id))
  ));

  const appliedToneLabels = useMemo(() => listAppliedToneLabels(aiScript), [aiScript]);
  const appliedInlineLabels = useMemo(() => listAppliedInlineEventLabels(aiScript), [aiScript]);
  const plainScriptLength = useMemo(() => stripDeliveryMarkers(aiScript).trim().length, [aiScript]);
  const estimatedSpeechSec = estimateNarrationSeconds(aiScript);
  const scriptCharBounds = getScriptCharBounds(aiScriptSeconds);
  const caretPreview = useMemo(
    () => buildScriptCaretPreview(aiScript, scriptSelection.start, scriptSelection.end, 8),
    [aiScript, scriptSelection.start, scriptSelection.end],
  );
  // 雰囲気は「自然（標準）」以外をすべて重ねて選べる。補足欄には利用者が書いた文だけを出す（13-332）。
  const activeAtmosphereIds = useMemo(
    () => resolveActiveAtmospherePresetIds(aiTtsTone, aiTtsStyleDetail),
    [aiTtsTone, aiTtsStyleDetail],
  );
  const parsedAtmosphereStyle = useMemo(
    () => parseAtmosphereStyleDetail(aiTtsStyleDetail),
    [aiTtsStyleDetail],
  );
  // 入力中の末尾の空白・読点が組み立て直しで消えないよう、補足欄は下書きを持つ
  const [styleFreeTextDraft, setStyleFreeTextDraft] = useState(parsedAtmosphereStyle.freeText);
  useEffect(() => {
    setStyleFreeTextDraft((draft) => (
      draft.trim() === parsedAtmosphereStyle.freeText ? draft : parsedAtmosphereStyle.freeText
    ));
  }, [parsedAtmosphereStyle.freeText]);

  const selectedVoiceDisplayName = selectedVoice
    ? selectedVoice.label
    : selectedExtraCompact
      ? selectedExtraCompact.primaryTitle
      : selectedFrequentEntry?.shortLabel || selectedFrequentEntry?.label || aiVoice;
  const selectedVoiceGender = selectedVoice
    ? selectedVoice.gender
    : selectedExtraVoice
      ? selectedExtraVoice.gender
      : selectedFrequentEntry?.gender;
  const selectedVoiceDesc = selectedVoice
    ? formatBasicVoiceDesc(selectedVoice)
    : selectedExtraCompact
      ? [selectedExtraCompact.ageLabel, selectedExtraCompact.summaryLine, selectedExtraCompact.rawName].filter(Boolean).join(' · ')
      : selectedFrequentEntry?.label && selectedFrequentEntry.label !== selectedVoiceDisplayName
        ? selectedFrequentEntry.label
        : '';

  /** 掛け合いなのに、A か B のどちらかのセリフがまだ無い */
  const needsSpeakerAssignment = isDialogue && Boolean(aiScript.trim()) && !hasBothSpeakers(aiScript);
  const describeVoice = (id: string) => resolveVoiceChipMeta(id, frequentVoices.find((entry) => entry.id === id));
  /** 掛け合いの 2 人分の声と話し方。1 人読みでは空 */
  const speakerSettings = isDialogue
    ? [
        { speaker: 'A' as const, voice: describeVoice(primaryVoice), delivery: primaryDelivery },
        { speaker: 'B' as const, voice: describeVoice(aiSecondVoice), delivery: aiSecondDelivery },
      ]
    : [];
  const dialogueVoiceNote = primaryVoice === aiSecondVoice
    ? DIALOGUE_VOICE_NOTES.sameVoice
    : !isVoiceId(primaryVoice) || !isVoiceId(aiSecondVoice)
      ? DIALOGUE_VOICE_NOTES.extraVoice
      : DIALOGUE_VOICE_NOTES.guide;
  const otherSpeaker: NarrationSpeaker = voiceSlot === 'A' ? 'B' : 'A';
  const hasSameDelivery = isSameNarrationDelivery(primaryDelivery, aiSecondDelivery);
  const copyDeliveryToOther = () => {
    setCopiedDelivery({
      speaker: otherSpeaker,
      previous: otherSpeaker === 'B' ? aiSecondDelivery : primaryDelivery,
    });
    writeDelivery(otherSpeaker, { tone: aiTtsTone, pace: aiTtsPace, styleDetail: aiTtsStyleDetail });
  };
  const undoCopyDelivery = () => {
    if (!copiedDelivery) return;
    writeDelivery(copiedDelivery.speaker, copiedDelivery.previous);
    setCopiedDelivery(null);
  };
  const activeEngineLabel = aiTtsEngine === 'gemini-3.8-flash-lite-tts' ? '高速 Lite' : '高音質 Flash';

  const selectVoiceWithTracking = (
    voiceId: string,
    meta?: { label?: string; gender?: 'female' | 'male' | 'neutral' | 'unknown'; shortLabel?: string; closeExplorer?: boolean },
  ) => {
    // 誤って別の声を押しても直前の声へすぐ戻せるよう、切り替え前の声も未登録なら履歴へ保護する
    if (aiVoice && aiVoice !== voiceId) {
      const prevMeta = resolveVoiceChipMeta(aiVoice, selectedFrequentEntry);
      ensureAiVoiceInHistory({
        id: prevMeta.id,
        label: prevMeta.label,
        gender: prevMeta.gender,
        shortLabel: prevMeta.shortLabel,
      });
    }
    onVoiceChange(voiceId);
    if (voiceId !== aiVoice || meta?.closeExplorer) {
      const nextMeta = resolveVoiceChipMeta(voiceId);
      const updated = recordAiVoiceUsage({
        id: voiceId,
        label: meta?.label || nextMeta.label,
        gender: meta?.gender || nextMeta.gender,
        shortLabel: meta?.shortLabel || nextMeta.shortLabel,
      });
      setFrequentVoices(updated);
      if (meta?.closeExplorer) {
        setVoiceChipIds(listVoiceChipIds(updated, [voiceId, isEditingSecondVoice ? primaryVoice : aiSecondVoice]));
      }
    }
    if (meta?.closeExplorer) {
      setIsVoiceExplorerOpen(false);
    }
  };

  const handleAtmospherePresetClick = (preset: Gemini38AtmospherePreset) => {
    const next = toggleAtmospherePreset({ tone: aiTtsTone, styleDetail: aiTtsStyleDetail }, preset.id);
    changeDelivery(next);
  };

  const handleStyleFreeTextChange = (value: string) => {
    setStyleFreeTextDraft(value);
    changeDelivery({
      styleDetail: composeAtmosphereStyleDetail(
        parsedAtmosphereStyle.stylePresetIds,
        value,
        parsedAtmosphereStyle.adjustments,
      ),
    });
  };

  const handleGenerateSpeechClick = (overrideTakeCount?: AiNarrationTakeCount) => {
    stopPreviewPlayback(false);
    const updated = recordAiVoiceUsage({
      id: aiVoice,
      label: selectedExtraVoice?.label || selectedVoice?.label || selectedFrequentEntry?.label || aiVoice,
      gender: selectedVoiceGender,
      shortLabel: selectedVoice
        ? extractShortJapaneseTrait(selectedVoice.desc)
        : selectedExtraCompact
          ? selectedExtraCompact.primaryTitle
          : selectedFrequentEntry?.shortLabel,
    });
    if (isDialogue) {
      const other = describeVoice(isEditingSecondVoice ? primaryVoice : aiSecondVoice);
      setFrequentVoices(recordAiVoiceUsage(other));
    } else {
      setFrequentVoices(updated);
    }
    const countToUse = overrideTakeCount ?? effectiveTakeCount;
    if (countToUse > 1) {
      onGenerateSpeech(countToUse);
    } else {
      onGenerateSpeech();
    }
  };

  const handleTogglePlayTake = (take: AiNarrationTakeCandidate) => {
    if (playingTakeId === take.id) {
      stopPreviewPlayback(false);
      setTakePlayheadSec((prev) => ({ ...prev, [take.id]: 0 }));
      return;
    }

    stopPreviewPlayback(false);
    const audio = new Audio(take.blobUrl);
    const startSec = takePlayheadSec[take.id] ?? 0;
    if (startSec > 0 && Number.isFinite(take.duration) && startSec < Math.max(0, take.duration - 0.05)) {
      try {
        audio.currentTime = startSec;
      } catch {
        // メタデータ未読込で設定不可な場合は先頭から再生
      }
    }
    audio.ontimeupdate = () => {
      setTakePlayheadSec((prev) => ({ ...prev, [take.id]: audio.currentTime }));
    };
    audio.onended = () => {
      if (previewAudioRef.current === audio) {
        previewAudioRef.current = null;
      }
      setPlayingTakeId(null);
      setTakePlayheadSec((prev) => ({ ...prev, [take.id]: 0 }));
    };
    audio.onerror = () => {
      if (previewAudioRef.current === audio) {
        previewAudioRef.current = null;
      }
      setPlayingTakeId(null);
    };
    previewAudioRef.current = audio;
    setPlayingTakeId(take.id);
    audio.play().catch(() => {
      if (previewAudioRef.current === audio) {
        previewAudioRef.current = null;
      }
      setPlayingTakeId(null);
    });
  };

  const handleSeekTake = (take: AiNarrationTakeCandidate, nextTime: number) => {
    const clamped = Math.max(0, Math.min(take.duration || 0, nextTime));
    setTakePlayheadSec((prev) => ({ ...prev, [take.id]: clamped }));
    if (playingTakeId === take.id && previewAudioRef.current) {
      try {
        previewAudioRef.current.currentTime = clamped;
      } catch {
        // ignore seek errors before metadata is loaded
      }
    }
  };

  const handleSaveTakeClick = async (take: AiNarrationTakeCandidate) => {
    if (!onSaveTake || savingTakeId) return;
    setSavingTakeId(take.id);
    try {
      await onSaveTake(take.id);
      setSavedTakeIds((prev) => ({ ...prev, [take.id]: true }));
    } finally {
      setSavingTakeId((current) => (current === take.id ? null : current));
    }
  };

  const handleAdoptTakeClick = (takeId: string) => {
    stopPreviewPlayback(true);
    onAdoptTake?.(takeId);
  };

  const preserveTextareaFocusOnMouseDown = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  };

  const readCurrentScriptRange = (): {
    start: number;
    end: number;
    wasFocused: boolean;
    scrollTop: number;
  } => {
    const el = scriptTextareaRef.current;
    const wasFocused = Boolean(el && document.activeElement === el);
    const scrollTop = el?.scrollTop ?? 0;
    if (!el || (!wasFocused && skippedDomSelectionSyncRef.current)) {
      return {
        start: Math.max(0, Math.min(scriptSelectionRef.current.start, aiScript.length)),
        end: Math.max(0, Math.min(scriptSelectionRef.current.end, aiScript.length)),
        wasFocused,
        scrollTop,
      };
    }
    return {
      start: el.selectionStart ?? aiScript.length,
      end: el.selectionEnd ?? aiScript.length,
      wasFocused,
      scrollTop,
    };
  };

  const applyTextareaRestore = (
    ta: HTMLTextAreaElement,
    caret: number,
    scrollTop: number,
    shouldFocus: boolean,
  ) => {
    const safeCaret = Math.max(0, Math.min(caret, ta.value.length));
    scriptSelectionRef.current = { start: safeCaret, end: safeCaret };
    setScriptSelection((prev) => (
      prev.start === safeCaret && prev.end === safeCaret ? prev : { start: safeCaret, end: safeCaret }
    ));
    if (shouldFocus) {
      skippedDomSelectionSyncRef.current = false;
      ta.setSelectionRange(safeCaret, safeCaret);
      ta.focus({ preventScroll: true });
    } else {
      // モバイルでキーボードを閉じたまま連続挿入するときは、WebKit の setSelectionRange による意図しないキーボード再表示を防ぐ
      skippedDomSelectionSyncRef.current = true;
    }
    ta.scrollTop = scrollTop;
  };

  useLayoutEffect(() => {
    const pending = pendingTextareaRestoreRef.current;
    const ta = scriptTextareaRef.current;
    if (!pending || !ta) return;
    applyTextareaRestore(ta, pending.caret, pending.scrollTop, pending.shouldFocus);
    const { scrollTop } = pending;
    pendingTextareaRestoreRef.current = null;
    requestAnimationFrame(() => {
      const currentTa = scriptTextareaRef.current;
      if (currentTa) {
        currentTa.scrollTop = scrollTop;
      }
    });
  }, [aiScript]);

  const restoreCaret = (caret: number, savedScrollTop: number, shouldFocus = true) => {
    scriptSelectionRef.current = { start: caret, end: caret };
    setScriptSelection({ start: caret, end: caret });
    if (!shouldFocus) {
      skippedDomSelectionSyncRef.current = true;
    }
    pendingTextareaRestoreRef.current = { caret, scrollTop: savedScrollTop, shouldFocus };
    requestAnimationFrame(() => {
      const pending = pendingTextareaRestoreRef.current;
      const ta = scriptTextareaRef.current;
      if (!pending || !ta) return;
      applyTextareaRestore(ta, pending.caret, pending.scrollTop, pending.shouldFocus);
      pendingTextareaRestoreRef.current = null;
    });
  };

  const applyToneToSelection = (toneLabel: string) => {
    const el = scriptTextareaRef.current;
    if (!el) return;
    const { start, end, wasFocused, scrollTop: savedScrollTop } = readCurrentScriptRange();
    if (start === end) {
      setSelectionHint('原稿の中で範囲を選んでから、話し方ボタンを押してください。');
      return;
    }
    const { text, caret } = wrapRangeWithTone(aiScript, start, end, toneLabel);
    onScriptChange(text);
    setSelectionHint('');
    restoreCaret(caret, savedScrollTop, !isMobileViewport() || wasFocused);
  };

  /** 「1人」「2人の掛け合い」の切り替え */
  const handleReaderChange = (value: 'single' | 'dialogue') => {
    if ((value === 'dialogue') === isDialogue) return;
    setSelectionHint('');
    skippedDomSelectionSyncRef.current = false;
    if (value === 'single') {
      const plain = stripSpeakerMarkers(normalizeSpeakerMarkers(aiScript));
      lastDialogueRef.current = { marked: aiScript, plain, secondVoice: aiSecondVoice };
      setVoiceSlot('A');
      onSecondVoiceChange?.('');
      if (plain !== aiScript) onScriptChange(plain);
      return;
    }
    const last = lastDialogueRef.current;
    // 聞き分けやすいよう、最初は A と性別の違う声にする
    const fallback = describeVoice(primaryVoice).gender === 'male' ? 'Kore' : 'Puck';
    onSecondVoiceChange?.(last?.secondVoice || fallback);
    const next = last && last.plain === aiScript ? last.marked : normalizeSpeakerMarkers(aiScript);
    if (next !== aiScript) onScriptChange(next);
  };

  const assignSpeakerToLines = (speaker: NarrationSpeaker) => {
    const { start, end, wasFocused, scrollTop: savedScrollTop } = readCurrentScriptRange();
    const { text, caret } = setLineSpeaker(aiScript, start, end, speaker);
    onScriptChange(text);
    setSelectionHint('');
    restoreCaret(caret, savedScrollTop, !isMobileViewport() || wasFocused);
  };

  const insertInlineEventAtCaret = (marker: string) => {
    const { start, end, wasFocused, scrollTop: savedScrollTop } = readCurrentScriptRange();
    const { text, caret } = insertInlineEventMarker(aiScript, start, end, marker);
    onScriptChange(text);
    setSelectionHint('');
    restoreCaret(caret, savedScrollTop, !isMobileViewport() || wasFocused);
  };

  const removeToneFromSelection = () => {
    const el = scriptTextareaRef.current;
    if (!el) return;
    const { start, end, wasFocused, scrollTop: savedScrollTop } = readCurrentScriptRange();
    const { text, caret } = unwrapRangeTone(aiScript, start, end);
    if (text === aiScript) {
      setSelectionHint(
        start === end
          ? 'カーソルを《話し方》…《/》の内側に置くか、その範囲を選んでから解除してください。'
          : '選択範囲に外せる演出マーカーがありません。',
      );
      return;
    }
    onScriptChange(text);
    setSelectionHint('');
    restoreCaret(caret, savedScrollTop, !isMobileViewport() || wasFocused);
  };

  const handleMobileTabChange = (tab: 'script' | 'voice') => {
    if (tab !== activeMobileTab && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setActiveMobileTab(tab);
  };

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    const stateId = `ai-modal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    modalHistoryIdRef.current = stateId;
    closedByPopstateRef.current = false;

    const currentState = (window.history.state && typeof window.history.state === 'object')
      ? window.history.state as Record<string, unknown>
      : {};
    window.history.pushState({ ...currentState, __aiModal: stateId }, '');

    const handlePopState = (event: PopStateEvent) => {
      const state =
        event.state && typeof event.state === 'object'
          ? (event.state as Record<string, unknown>)
          : window.history.state && typeof window.history.state === 'object'
            ? (window.history.state as Record<string, unknown>)
            : null;

      if (state && modalHistoryIdRef.current && state.__aiModal === modalHistoryIdRef.current) {
        return;
      }

      closedByPopstateRef.current = true;
      onClose();
    };

    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      const current = (window.history.state && typeof window.history.state === 'object')
        ? window.history.state as Record<string, unknown>
        : null;
      const ownStateOnTop = Boolean(
        modalHistoryIdRef.current &&
        current &&
        current.__aiModal === modalHistoryIdRef.current
      );
      if (!closedByPopstateRef.current && ownStateOnTop) {
        window.history.back();
      }
      modalHistoryIdRef.current = null;
      closedByPopstateRef.current = false;
    };
  }, [isOpen, onClose]);

  const resetTouchTracking = () => {
    touchStartXRef.current = null;
    touchStartYRef.current = null;
    touchStartScrollTopRef.current = 0;
    touchDeltaYRef.current = 0;
    swipeCloseEligibleRef.current = false;
  };

  const handleSheetTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (!isMobileViewport() || event.touches.length !== 1) {
      resetTouchTracking();
      return;
    }
    if (isEditableTouchTarget(event.target)) {
      resetTouchTracking();
      return;
    }
    const touch = event.touches[0];
    touchStartXRef.current = touch.clientX;
    touchStartYRef.current = touch.clientY;
    touchDeltaYRef.current = 0;
    touchStartScrollTopRef.current = sheetScrollRef.current?.scrollTop ?? 0;
    swipeCloseEligibleRef.current = touchStartScrollTopRef.current <= 0;
  };

  const handleSheetTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    if (!swipeCloseEligibleRef.current || touchStartXRef.current === null || touchStartYRef.current === null || event.touches.length !== 1) {
      return;
    }

    const touch = event.touches[0];
    const deltaX = touch.clientX - touchStartXRef.current;
    const deltaY = touch.clientY - touchStartYRef.current;
    touchDeltaYRef.current = deltaY;

    const atTop = (sheetScrollRef.current?.scrollTop ?? 0) <= 0;
    const isVerticalDownSwipe = deltaY > 0 && Math.abs(deltaY) > Math.abs(deltaX);
    if (!atTop || touchStartScrollTopRef.current > 0 || !isVerticalDownSwipe) {
      swipeCloseEligibleRef.current = false;
      return;
    }

    event.preventDefault();
  };

  const handleSheetTouchEnd = () => {
    if (swipeCloseEligibleRef.current && touchDeltaYRef.current > 72) {
      onClose();
    }
    resetTouchTracking();
  };

  if (!isOpen) return null;

  const isScriptStickyMobile = !isScriptExpandedMobile && !isUltraShortViewport;
  const hideFooterOnUltraShortKeyboard =
    isMobileKeyboardOpen
    && isUltraShortViewport
    && !isVoiceExplorerOpen
    && !isTakeCompareVisible
    && !aiSpeechError
    && !needsSpeakerAssignment;

  return (
    <div
      ref={modalBackdropRef}
      data-testid="ai-modal-backdrop"
      data-mobile-keyboard-open={isMobileKeyboardOpen ? 'true' : 'false'}
      className="fixed inset-0 z-100 bg-black/80 backdrop-blur-sm overscroll-none flex items-end md:items-start md:justify-center md:px-4 md:pt-8 md:pb-6 font-sans antialiased"
    >
      <div
        data-testid="ai-modal-sheet"
        className={`bg-gray-800 border border-gray-700 w-full md:max-w-5xl ${
          isMobileKeyboardOpen
            ? 'h-full rounded-t-none border-x-0 border-t-0'
            : 'h-[92%] rounded-t-2xl'
        } md:h-auto md:max-h-[calc(100vh-3.5rem)] md:rounded-2xl md:border shadow-2xl overflow-hidden flex flex-col animate-ai-modal-sheet ${
          isVoiceExplorerOpen ? 'md:h-[min(calc(100vh-3.5rem),1100px)]' : ''
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {!isMobileKeyboardOpen && (
          <div className="md:hidden pt-2 px-4 shrink-0 touch-none">
            <div className="mx-auto h-1 w-12 rounded-full bg-gray-600/80" />
          </div>
        )}

        {/* ヘッダー（固定） */}
        <div
          className={`px-4 ${
            isMobileKeyboardOpen ? 'py-1.5' : 'py-2.5'
          } md:px-5 md:py-2.5 border-b border-gray-700 flex justify-between items-center gap-2 shrink-0 touch-none bg-linear-to-r from-purple-900/50 to-blue-900/50`}
        >
          {isVoiceExplorerOpen ? (
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setIsVoiceExplorerOpen(false)}
                className="min-h-9 px-3 rounded-lg border border-blue-400/45 bg-blue-950/60 text-blue-200 hover:bg-blue-900/60 text-xs md:text-sm font-bold flex items-center gap-1.5 transition shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>戻る</span>
              </button>
              <h3 className="font-bold text-sm md:text-lg text-white truncate">
                もっと別の声を探す{isDialogue ? `（${voiceSlot}の声）` : ''}
              </h3>
            </div>
          ) : isTakeCompareVisible ? (
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => {
                  stopPreviewPlayback(false);
                  setIsTakeCompareOpen(false);
                }}
                className="min-h-9 px-3 rounded-lg border border-indigo-400/45 bg-indigo-950/60 text-indigo-200 hover:bg-indigo-900/60 text-xs md:text-sm font-bold flex items-center gap-1.5 transition shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>設定に戻る</span>
              </button>
              <h3 className="font-bold text-sm md:text-lg text-white truncate flex items-center gap-2">
                <span>聞き比べて採用する</span>
                <span className="text-xs px-2 py-0.5 rounded-full bg-indigo-500/30 border border-indigo-400/50 text-indigo-100 shrink-0">
                  {aiNarrationTakes.length}パターン
                </span>
              </h3>
            </div>
          ) : (
            <h3 className="font-bold flex items-center gap-2 text-white text-sm md:text-lg">
              <Sparkles className="w-5 h-5 text-yellow-400 shrink-0" />
              <span>AIナレーションスタジオ</span>
              {onOpenHelp && (
                <button
                  type="button"
                  onClick={onOpenHelp}
                  className="p-1 rounded-lg transition border border-blue-500/45 bg-blue-500/10 text-blue-300 hover:bg-blue-500/20 hover:text-blue-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                  title="AIナレーションスタジオのヘルプを開く"
                  aria-label="AIナレーションスタジオの説明"
                >
                  <CircleHelp className="w-4 h-4" />
                </button>
              )}
            </h3>
          )}
          <button
            type="button"
            onClick={() => {
              stopPreviewPlayback(true);
              onClose();
            }}
            aria-label="AIナレーションスタジオを閉じる"
            className="p-1.5 text-gray-300 hover:text-white rounded-lg hover:bg-white/10 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* モバイル専用 2 タブ切替バー（PCでは番号付き2枠で左右表示） */}
        {!isVoiceExplorerOpen && !isTakeCompareVisible && (
          <div
            data-testid="ai-modal-mobile-tabs"
            className={`md:hidden px-3.5 ${
              isMobileKeyboardOpen ? 'py-1' : 'pt-2.5 pb-1.5'
            } shrink-0 touch-none bg-gray-800/95 border-b border-gray-700/70`}
          >
            <div
              role="tablist"
              aria-label="AIナレーション設定タブ"
              className="grid grid-cols-2 gap-1.5 p-1 bg-gray-900/90 border border-gray-700 rounded-xl"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeMobileTab === 'script'}
                onClick={() => handleMobileTabChange('script')}
                className={`${isMobileKeyboardOpen ? 'min-h-8' : 'min-h-9'} rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 ${
                  activeMobileTab === 'script'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-gray-300 hover:text-white'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>① 原稿・部分演出</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeMobileTab === 'voice'}
                onClick={() => handleMobileTabChange('voice')}
                className={`${isMobileKeyboardOpen ? 'min-h-8' : 'min-h-9'} rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 ${
                  activeMobileTab === 'voice'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-gray-300 hover:text-white'
                }`}
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>② 声・話し方</span>
              </button>
            </div>
          </div>
        )}

        {/* メインコンテンツ（単一スクロールコンテナ。モバイル上端パディングは 0 にして sticky top-0 上部の隙間を完全に無くす） */}
        <div
          ref={sheetScrollRef}
          data-testid="ai-modal-scroll-container"
          onClickCapture={keepPressedPosition}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar px-3 pt-0 pb-3 md:px-4 md:py-3"
          onTouchStart={handleSheetTouchStart}
          onTouchMove={handleSheetTouchMove}
          onTouchEnd={handleSheetTouchEnd}
          onTouchCancel={resetTouchTracking}
        >
          <div className="pt-3 md:pt-0 space-y-3">
          {!hasApiKey && (
            <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-3.5 md:p-4 space-y-2 text-amber-200 shadow-md">
              <div className="flex items-center gap-2 font-bold text-xs md:text-sm text-amber-300">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>Gemini APIキーの登録が必要です</span>
              </div>
              <p className="text-xs md:text-sm text-amber-100/90 leading-relaxed">
                AI原稿作成や音声合成機能を利用するには、Gemini APIキーの登録が必要です。トップ画面のタートルビデオ アプリ名の横の
                <span className="inline-flex items-center gap-1 rounded bg-gray-800/90 border border-gray-700/80 px-1.5 py-0.5 text-xs text-gray-200 mx-1 align-middle font-medium shadow-xs">
                  <Settings className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                  <span>歯車アイコン</span>
                </span>
                からAPIキーを登録してください。
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <p className="text-xs text-amber-300/90 font-medium">
                  ※ブラウザ内（ローカル）にのみ安全に保存されます。
                </p>
                <a
                  href="https://aistudio.google.com/app/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-400/50 bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 text-xs md:text-sm font-semibold transition shadow-xs"
                >
                  <span>Google AI Studio でAPIキーを取得（無料）</span>
                  <ExternalLink className="w-3.5 h-3.5 text-amber-300" />
                </a>
              </div>
            </div>
          )}

          {!isVoiceExplorerOpen && !isTakeCompareVisible && aiNarrationTakes.length > 0 && (
            <div className="rounded-xl border border-indigo-500/45 bg-indigo-950/35 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs md:text-sm text-indigo-100 font-medium">
                生成済みの聞き比べ候補が {aiNarrationTakes.length} パターンあります。
              </p>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsTakeCompareOpen(true)}
                  className="min-h-8 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition"
                >
                  聞き比べ画面へ戻る
                </button>
                {onDiscardTakes && (
                  <button
                    type="button"
                    onClick={() => {
                      stopPreviewPlayback(true);
                      onDiscardTakes();
                    }}
                    className="min-h-8 px-2.5 rounded-lg border border-gray-600 bg-gray-800 hover:bg-gray-700 text-gray-300 text-xs font-semibold transition"
                  >
                    破棄
                  </button>
                )}
              </div>
            </div>
          )}

          {isTakeCompareVisible ? (
            /* ===== 複数テイク聞き比べ・採用・個別保存サブビュー ===== */
            <div className="space-y-3" data-testid="ai-take-compare-view">
              <div className="rounded-xl border border-indigo-500/35 bg-linear-to-r from-indigo-950/40 via-purple-950/30 to-gray-900/70 p-3 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs md:text-sm font-bold text-indigo-100">
                    再生して聞き比べ、気に入った 1 つを採用してください
                  </p>
                  {!isDialogue && (
                    <span className="text-xs text-blue-200 font-semibold">
                      {selectedVoiceDisplayName} · {describeDelivery(primaryDelivery, true)}
                    </span>
                  )}
                </div>
                {speakerSettings.map(({ speaker, voice, delivery }) => (
                  <p key={speaker} className="flex items-start gap-1.5 text-xs text-blue-200 font-semibold">
                    <SpeakerBadge speaker={speaker} />
                    <span className="min-w-0 pt-0.5">{voice.label} · {describeDelivery(delivery)}</span>
                  </p>
                ))}
                <p className="text-xs text-gray-300 leading-relaxed">
                  採用しない案は消えます。残したい案は「保存」を。
                </p>
              </div>

              <TakeScriptPanel
                script={aiNarrationTakes[0].script}
                isDialogue={Boolean(aiNarrationTakes[0].secondVoice)}
              />

              {aiTakePartialFailureNotice && (
                <div
                  role="status"
                  className="rounded-xl border border-amber-500/45 bg-amber-500/10 px-3 py-2 text-xs md:text-sm text-amber-200 flex items-center gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>{aiTakePartialFailureNotice}</span>
                </div>
              )}

              <div className="space-y-2.5" role="list" aria-label="生成されたナレーション候補一覧">
                {aiNarrationTakes.map((take) => {
                  const isPlaying = playingTakeId === take.id;
                  const currentSec = takePlayheadSec[take.id] ?? 0;
                  const safeDuration = Number.isFinite(take.duration) && take.duration > 0 ? take.duration : 0;
                  const isSaving = savingTakeId === take.id;
                  const isSaved = Boolean(savedTakeIds[take.id]);

                  return (
                    <div
                      key={take.id}
                      role="listitem"
                      data-testid={`ai-take-card-${take.takeNumber}`}
                      className={`rounded-xl border-2 p-3 space-y-2.5 transition ${
                        isPlaying
                          ? 'border-indigo-400 bg-indigo-950/35 shadow-lg shadow-indigo-950/40'
                          : 'border-gray-700 bg-gray-900/75 hover:border-gray-600'
                      }`}
                    >
                      {/* 再生中・保存済みで文字や札を増減させない（ボタンが動くと押し間違える）。状態は色とボタンの表示で見せる */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-col md:flex-row items-start md:items-center gap-0.5 md:gap-2 shrink-0">
                          <span className="px-2.5 py-0.5 rounded-full text-xs md:text-sm font-bold bg-indigo-500/25 border border-indigo-400/50 text-indigo-100 shrink-0">
                            案 {take.takeNumber}
                          </span>
                          <span className="text-[11px] md:text-sm text-gray-300 whitespace-nowrap">
                            長さ {formatTakeSeconds(safeDuration)}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 grow md:grow-0">
                          {onSaveTake && (
                            <button
                              type="button"
                              onClick={() => void handleSaveTakeClick(take)}
                              disabled={Boolean(savingTakeId) || isAiLoading}
                              aria-label={isSaved ? `案${take.takeNumber}をもう一度保存（保存済み）` : `案${take.takeNumber}を保存`}
                              title={`${take.downloadFileName} として手元に保存`}
                              className={`min-h-9 px-2.5 rounded-lg border hover:bg-gray-700 hover:border-blue-400/70 text-xs md:text-sm font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 transition disabled:opacity-40 ${
                                isSaved ? 'border-blue-400/60 bg-blue-950/50 text-blue-200' : 'border-gray-600 bg-gray-800 text-gray-100'
                              }`}
                            >
                              {/* 先頭の全角空白はアイコンのぶんの場所取り */}
                              <StableLabel reserve={['　　保存済み']}>
                                <span className="flex items-center justify-center gap-1.5">
                                  {isSaving ? (
                                    <Loader className="w-3.5 h-3.5 shrink-0 animate-spin" />
                                  ) : isSaved ? (
                                    <Check className="w-3.5 h-3.5 shrink-0 text-blue-300" />
                                  ) : (
                                    <Download className="w-3.5 h-3.5 shrink-0 text-blue-300" />
                                  )}
                                  {isSaved ? '保存済み' : '保存'}
                                </span>
                              </StableLabel>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleAdoptTakeClick(take.id)}
                            disabled={isAiLoading}
                            aria-label={`案${take.takeNumber}を採用`}
                            className="min-h-9 px-2.5 md:px-3.5 rounded-lg bg-linear-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white text-xs md:text-sm font-bold inline-flex grow md:grow-0 items-center justify-center gap-1.5 shadow-md transition disabled:opacity-40"
                          >
                            <Check className="w-4 h-4 shrink-0" />
                            <span className="whitespace-nowrap">{isEditingNarration ? 'これに差し替え' : 'これを採用'}</span>
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => handleTogglePlayTake(take)}
                          aria-label={isPlaying ? `案${take.takeNumber}を停止` : `案${take.takeNumber}を再生`}
                          className={`min-h-10 min-w-22 px-3 rounded-lg border text-xs md:text-sm font-bold inline-flex items-center justify-center gap-1.5 shrink-0 transition ${
                            isPlaying
                              ? 'bg-emerald-600 border-emerald-400 text-white hover:bg-emerald-500'
                              : 'bg-gray-800 border-gray-600 text-gray-100 hover:border-indigo-400 hover:bg-indigo-950/50'
                          }`}
                        >
                          {isPlaying ? (
                            <>
                              <Square className="w-3.5 h-3.5 fill-current" />
                              <span>停止</span>
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5 fill-current" />
                              <span>試聴</span>
                            </>
                          )}
                        </button>

                        <input
                          type="range"
                          aria-label={`案${take.takeNumber}の再生位置`}
                          min={0}
                          max={Math.max(0.1, safeDuration)}
                          step={0.05}
                          value={Math.min(currentSec, Math.max(0.1, safeDuration))}
                          onChange={(e) => handleSeekTake(take, parseFloat(e.target.value))}
                          className="flex-1 min-w-0 accent-indigo-400 h-1.5 bg-gray-700 rounded cursor-pointer"
                        />

                        {/* 桁が増えても折り返したりスライダーの幅が変わったりしないよう、数字の幅を先に確保する */}
                        <span className="text-xs font-mono tabular-nums text-gray-300 shrink-0 whitespace-nowrap">
                          <span
                            className="inline-block text-right"
                            style={{ width: `${Math.max(4, safeDuration.toFixed(1).length)}ch` }}
                          >
                            {Math.max(0, Math.min(currentSec, safeDuration)).toFixed(1)}
                          </span>
                          {' / '}{formatTakeSeconds(safeDuration)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : !isVoiceExplorerOpen ? (
            /* ===== 通常ビュー（PC: 番号付き左右2枠 / スマホ: 2タブ切替） ===== */
            <div className="grid grid-cols-1 md:grid-cols-12 md:gap-3.5 items-stretch">
              {/* ===== 左枠: Step 1 原稿・部分演出 ===== */}
              <div
                className={`md:col-span-6 md:rounded-2xl md:border md:border-purple-500/35 md:bg-gray-900/55 md:p-3 space-y-2.5 ${
                  activeMobileTab === 'script' ? 'block' : 'hidden md:block'
                }`}
              >
                {/* PC用 ステップ見出し（視線の起点を明確化） */}
                <div className="hidden md:flex items-center justify-between gap-2 pb-1.5 border-b border-gray-700/80">
                  <div className="flex items-center gap-2">
                    <span className="w-6 h-6 rounded-full bg-purple-500/20 border border-purple-400/45 text-purple-200 flex items-center justify-center text-xs font-bold shrink-0">
                      1
                    </span>
                    <span className="text-[15px] font-bold text-purple-200">原稿・部分演出</span>
                  </div>
                  <span className="text-xs text-gray-400">まず文章を決めます</span>
                </div>

                {/* 読み手（1人 / 2人の掛け合い）。原稿の作り方と声の選び方の両方が変わるので最初に置く */}
                <div className="rounded-xl border border-gray-700/80 bg-gray-900/65 px-2.5 py-2">
                  <SegmentedRow
                    label="読み手"
                    options={READER_OPTIONS}
                    value={isDialogue ? 'dialogue' : 'single'}
                    onChange={handleReaderChange}
                  />
                </div>

                {/* AI 原稿作成（コンパクト折りたたみパネル） */}
                <div className="rounded-xl border border-purple-500/35 bg-purple-950/20 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setIsPromptPanelOpen((open) => !open)}
                    aria-expanded={isPromptPanelOpen}
                    className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-purple-900/20 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400"
                  >
                    <span className="text-xs md:text-sm font-bold text-purple-200 flex items-center gap-1.5">
                      <Sparkles className="w-4 h-4 text-purple-300 shrink-0" />
                      <span>AIで原稿を作成（任意）</span>
                    </span>
                    <span className="text-xs text-purple-300/90 flex items-center gap-1">
                      <span>{isPromptPanelOpen ? '閉じる' : 'テーマから作る'}</span>
                      {isPromptPanelOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    </span>
                  </button>

                  {isPromptPanelOpen && (
                    <div className="px-3 pb-2.5 pt-1 space-y-2 border-t border-purple-500/20">
                      <div className="space-y-1">
                        <label htmlFor="ai-script-theme" className="block text-xs md:text-sm font-semibold text-gray-200">
                          テーマ
                        </label>
                        <input
                          id="ai-script-theme"
                          type="text"
                          value={aiPrompt}
                          onChange={(e) => onPromptChange(e.target.value)}
                          placeholder="例: 京都旅行の動画"
                          className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-1.5 text-sm text-gray-100 placeholder-gray-500 focus:outline-none focus:border-purple-400"
                        />
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="ai-script-detail" className="block text-xs md:text-sm font-semibold text-gray-200">
                          書いてほしいこと（任意・改行OK）
                        </label>
                        {/* 書いた量に合わせて伸び、上限からは欄の中でスクロールする（未対応ブラウザでは rows の高さ） */}
                        <textarea
                          id="ai-script-detail"
                          rows={4}
                          value={aiPromptDetail}
                          onChange={(e) => onPromptDetailChange(e.target.value)}
                          placeholder={'例:\n・朝の清水寺は人が少なくて静かだった\n・抹茶パフェがおいしかった\n・最後は「また行きたい」で締める'}
                          className="block w-full field-sizing-content min-h-24 max-h-60 bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm text-gray-100 placeholder-gray-500 focus:outline-none focus:border-purple-400 resize-none leading-relaxed"
                        />
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-xs md:text-sm font-semibold text-gray-200 shrink-0">文章のスタイル</span>
                          <span className="text-[11px] md:text-xs text-gray-400 text-right">
                            {SCRIPT_STYLE_OPTIONS.find((opt) => opt.value === aiScriptStyle)?.hint}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="文章のスタイル">
                          {SCRIPT_STYLE_OPTIONS.map((opt) => {
                            const active = aiScriptStyle === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                aria-pressed={active}
                                title={opt.hint}
                                onClick={() => onScriptStyleChange?.(opt.value)}
                                className={`min-h-9 px-1 rounded-lg border text-xs md:text-sm font-semibold whitespace-nowrap transition ${
                                  active
                                    ? 'bg-purple-600 border-purple-400 text-white'
                                    : 'bg-gray-900/80 border-gray-700 text-gray-300 hover:border-purple-500/60'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-xs md:text-sm font-semibold text-gray-200 shrink-0">文章の長さ</span>
                          {/* 桁数が変わっても前後の文字が左右に動かないよう、数字の幅を固定する */}
                          <span className="text-xs text-gray-400 whitespace-nowrap tabular-nums">
                            <span className="text-sm font-bold text-purple-200">
                              約<span className="inline-block w-[2ch] text-right">{aiScriptSeconds}</span>秒
                            </span>
                            {' '}·{' '}
                            <span className="inline-block w-[3ch] text-right">{scriptCharBounds.min}</span>
                            〜
                            <span className="inline-block w-[3ch] text-right">{scriptCharBounds.max}</span>
                            文字
                          </span>
                        </div>
                        <NumericSliderField
                          hideInput
                          ariaLabel="文章の長さ（秒）"
                          value={aiScriptSeconds}
                          min={SCRIPT_SECONDS_MIN}
                          max={SCRIPT_SECONDS_MAX}
                          step={SCRIPT_SECONDS_STEP}
                          sliderMin={0}
                          sliderTicks={SCRIPT_SECONDS_TICKS}
                          onChange={onScriptSecondsChange}
                          sliderClassName="flex-1 min-w-0 accent-purple-500 h-1.5 bg-gray-600 rounded appearance-none"
                        />
                      </div>
                      <SegmentedRow
                        label="作るAI"
                        fitContent
                        options={NARRATION_SCRIPT_MODEL_OPTIONS}
                        value={aiScriptModel}
                        onChange={(value) => onScriptModelChange?.(value)}
                      />
                      <button
                        type="button"
                        onClick={onGenerateScript}
                        disabled={!hasApiKey || isAiLoading || (!aiPrompt.trim() && !aiPromptDetail.trim())}
                        className="w-full min-h-9 bg-purple-600 hover:bg-purple-500 text-white px-3.5 py-1 rounded-lg text-xs md:text-sm font-bold flex items-center justify-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed transition"
                        title={!hasApiKey ? 'Gemini APIキーの登録が必要です' : undefined}
                      >
                        <FileText className="w-4 h-4" />
                        <span>{isDialogue ? 'AIで掛け合い原稿を作成' : 'AI原稿を作成'}</span>
                      </button>
                      <AiScriptStatusPanel
                        status={aiScriptStatus}
                        onSwitchNext={onSwitchScriptModel}
                        onCancel={onCancelScript}
                      />
                    </div>
                  )}
                </div>

                {/* 原稿テキストエリア（モバイルではスクロールしても上端 0px へ不透明で固定し、裏側が透けたり隙間からのぞいたりしないようにする） */}
                <div
                  data-testid="ai-script-editor-sticky-wrap"
                  data-sticky-mobile={isScriptStickyMobile ? 'true' : 'false'}
                  className={
                    isScriptStickyMobile
                      ? 'sticky top-0 z-20 -mx-3 px-3 pt-2.5 pb-2 bg-gray-800 border-b border-gray-700 shadow-lg shadow-black/50 md:static md:z-auto md:mx-0 md:p-0 md:bg-transparent md:border-b-0 md:shadow-none'
                      : ''
                  }
                >
                  <div
                    className={`rounded-xl border border-gray-700/80 bg-gray-900 md:bg-gray-900/65 p-2.5 space-y-1.5 ${
                      isScriptStickyMobile
                        ? `${isMobileKeyboardOpen ? 'max-h-64' : 'max-h-[55dvh]'} overflow-y-auto overscroll-contain md:max-h-none md:overflow-visible`
                        : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="ai-narration-script"
                        className="text-xs md:text-sm font-bold text-gray-100 shrink-0"
                      >
                        原稿（直接入力・編集）
                      </label>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[11px] md:text-xs text-gray-400 truncate">
                          {plainScriptLength > 0 ? `目安 約${estimatedSpeechSec}秒 · ${plainScriptLength}文字` : '文字を入力してください'}
                        </span>
                        {!isUltraShortViewport && (
                          <button
                            type="button"
                            onClick={() => setIsScriptExpandedMobile((expanded) => !expanded)}
                            aria-pressed={isScriptExpandedMobile}
                            className="md:hidden shrink-0 min-h-6 px-2 rounded-md border border-gray-600/80 bg-gray-800/90 text-[11px] font-semibold text-gray-200 hover:border-indigo-400 hover:text-white inline-flex items-center gap-1 transition"
                          >
                            {isScriptExpandedMobile ? (
                              <>
                                <Minimize2 className="w-3 h-3" />
                                <span>固定に戻す</span>
                              </>
                            ) : (
                              <>
                                <Maximize2 className="w-3 h-3" />
                                <span>広げる</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                    {isDialogue && (
                      <div className="space-y-1.5">
                        <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="カーソルのある行を話す人">
                          {(['A', 'B'] as const).map((speaker) => (
                            <button
                              key={speaker}
                              type="button"
                              onMouseDown={preserveTextareaFocusOnMouseDown}
                              onClick={() => assignSpeakerToLines(speaker)}
                              className={`${
                                isMobileKeyboardOpen ? 'min-h-8' : 'min-h-9'
                              } px-2 rounded-lg border text-xs md:text-sm font-bold inline-flex items-center justify-center gap-1.5 active:scale-[0.98] transition ${SPEAKER_STYLES[speaker].idle}`}
                            >
                              <SpeakerBadge speaker={speaker} />
                              <span>{speaker}のセリフにする</span>
                            </button>
                          ))}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                          <p className={`text-[11px] md:text-xs text-gray-400 ${isMobileKeyboardOpen ? 'hidden md:block' : ''}`}>
                            1行に1人ずつ書き、行にカーソルを置いて押します。「A：」「B：」と書いてもOKです。
                          </p>
                          {needsSpeakerAssignment && (
                            <button
                              type="button"
                              onClick={() => {
                                skippedDomSelectionSyncRef.current = false;
                                onScriptChange(alternateLineSpeakers(aiScript));
                                setSelectionHint('');
                              }}
                              className="min-h-8 px-2.5 rounded-lg border border-emerald-500/50 bg-emerald-600/20 text-emerald-100 hover:bg-emerald-600/35 text-xs font-bold inline-flex items-center gap-1 transition"
                            >
                              <Shuffle className="w-3.5 h-3.5" />
                              <span>AとBを交互に割り当てる</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                    {/* モバイルの固定表示時は間・息づかいと同時表示できるよう適度な高さに抑え、「広げる」で従来どおり大きく編集できる */}
                    <textarea
                      id="ai-narration-script"
                      ref={scriptTextareaRef}
                      rows={isScriptExpandedMobile ? 7 : isMobileKeyboardOpen ? 3 : 4}
                      value={aiScript}
                      onChange={(e) => {
                        onScriptChange(e.target.value);
                        if (selectionHint) setSelectionHint('');
                        updateSelectedWord();
                      }}
                      onSelect={updateSelectedWord}
                      onClick={updateSelectedWord}
                      onKeyUp={updateSelectedWord}
                      onFocus={() => {
                        skippedDomSelectionSyncRef.current = false;
                      }}
                      placeholder={isDialogue
                        ? '【A】京都に行ってきました！\n【B】いいですね。どこがよかったですか？'
                        : 'ここにナレーション原稿を入力・貼り付けできます'}
                      className={`block w-full field-sizing-content ${
                        isScriptExpandedMobile
                          ? 'min-h-44 max-h-[min(22rem,55dvh)]'
                          : isMobileKeyboardOpen
                            ? 'min-h-20 max-h-28'
                            : 'min-h-24 max-h-[min(10.5rem,26dvh)]'
                      } md:min-h-48 md:max-h-[55vh] bg-gray-950/70 border border-gray-700 rounded-lg p-2.5 text-sm md:text-[15px] text-gray-100 placeholder-gray-500 focus:outline-none focus:border-blue-500 resize-none md:resize-y leading-relaxed`}
                    />
                    {/* 現在のカーソル挿入位置・選択範囲の 1 行プレビュー（キーボード非表示中でも挿入位置が一目で分かる） */}
                    {aiScript.length > 0 && (
                      <div
                        data-testid="ai-script-caret-preview"
                        className="flex items-center gap-1.5 rounded-md bg-gray-950/90 border border-indigo-500/30 px-2 py-1 text-[11px] md:text-xs leading-tight overflow-hidden"
                      >
                        {caretPreview.mode === 'selection' ? (
                          <>
                            <span className="shrink-0 rounded bg-purple-500/25 border border-purple-400/40 px-1.5 py-0.5 text-[10px] md:text-[11px] font-bold text-purple-200">
                              選択中
                            </span>
                            <span className="min-w-0 flex-1 truncate text-purple-100 font-medium">
                              「{caretPreview.selected}」
                            </span>
                            <span className="shrink-0 text-[10px] md:text-[11px] text-gray-400">
                              {caretPreview.selectedLength}文字
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="shrink-0 rounded bg-indigo-500/25 border border-indigo-400/40 px-1.5 py-0.5 text-[10px] md:text-[11px] font-bold text-indigo-200">
                              挿入位置
                            </span>
                            <span className="min-w-0 flex-1 flex items-center overflow-hidden whitespace-nowrap font-mono text-[11px] md:text-xs">
                              {caretPreview.atStart ? (
                                <span className="text-gray-500 shrink-0 mr-1">先頭</span>
                              ) : (
                                <span className="text-gray-300 truncate">{caretPreview.before}</span>
                              )}
                              <span
                                className="inline-block w-0.5 h-3.5 bg-indigo-400 rounded-full shrink-0 mx-0.5 shadow-[0_0_6px_rgba(129,140,248,0.9)]"
                                aria-hidden="true"
                              />
                              {caretPreview.atEnd ? (
                                <span className="text-gray-500 shrink-0 ml-1">末尾</span>
                              ) : (
                                <span className="text-indigo-100 truncate">{caretPreview.after}</span>
                              )}
                            </span>
                          </>
                        )}
                      </div>
                    )}
                    <NarrationReadingPanel
                      script={aiScript}
                      selectedWord={selectedWord}
                      onScriptChange={(next) => {
                        skippedDomSelectionSyncRef.current = false;
                        setSelectedWord('');
                        onScriptChange(next);
                      }}
                    />
                  </div>
                </div>

                {/* 部分アクセント（範囲・優先）＋ 瞬間タグ（カーソル挿入） */}
                <div className="rounded-xl border border-gray-700/80 bg-gray-900/65 p-2.5 space-y-2">
                  {/* 選択範囲の話し方 */}
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <p className="text-xs md:text-sm font-semibold text-gray-100">
                        部分アクセント（選択範囲に付与）
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onMouseDown={preserveTextareaFocusOnMouseDown}
                          onClick={removeToneFromSelection}
                          className="min-h-7 px-2.5 rounded-md text-xs font-semibold border border-gray-600 bg-gray-800 text-gray-200 hover:border-amber-400/70 hover:text-amber-100 transition"
                        >
                          選択解除
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            skippedDomSelectionSyncRef.current = false;
                            onScriptChange(clearAllDeliveryMarkers(aiScript));
                            setSelectionHint('');
                          }}
                          disabled={appliedToneLabels.length === 0 && appliedInlineLabels.length === 0}
                          className="text-xs text-gray-400 underline underline-offset-2 hover:text-gray-200 disabled:opacity-40 disabled:no-underline"
                        >
                          すべて外す
                        </button>
                      </div>
                    </div>
                    <div
                      className="grid grid-cols-3 sm:grid-cols-[1fr_1.2fr_1fr_1fr_1fr] gap-1.5"
                      role="group"
                      aria-label="語り口調プリセット"
                    >
                      {NARRATION_TONE_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onMouseDown={preserveTextareaFocusOnMouseDown}
                          onClick={() => applyToneToSelection(preset.label)}
                          className="min-h-8 px-1.5 rounded-lg text-xs lg:text-sm font-semibold border border-gray-600 bg-gray-800 text-gray-100 hover:border-purple-400 hover:bg-purple-500/15 active:scale-[0.98] transition text-center whitespace-nowrap"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        aria-label="自由な部分アクセント"
                        value={customToneText}
                        onChange={(e) => setCustomToneText(e.target.value)}
                        placeholder="自由な部分アクセント（例: 疑問を投げかけるように、笑いながら）"
                        className="min-w-0 flex-1 bg-gray-900 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs md:text-sm text-gray-100 placeholder-gray-500 focus:outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (!customToneText.trim()) {
                            setSelectionHint('自由入力の話し方を書いてから適用してください。');
                            return;
                          }
                          applyToneToSelection(customToneText.trim());
                        }}
                        className="shrink-0 min-h-8 px-3.5 rounded-lg text-xs md:text-sm font-bold bg-purple-600 hover:bg-purple-500 text-white transition"
                      >
                        適用
                      </button>
                    </div>
                  </div>

                  {/* 瞬間タグ（カーソル位置へワンタップ挿入 ＋ その他インライン展開） */}
                  <div className="pt-2 border-t border-gray-700/70 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="text-xs md:text-sm font-semibold text-indigo-200">
                        間・息づかいを挿入（カーソル位置）
                      </span>
                      <span className="text-[11px] md:text-xs text-gray-400">
                        選択不要・ワンタップ挿入
                      </span>
                    </div>
                    <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5" role="group" aria-label="瞬間効果の挿入">
                      {NARRATION_INLINE_EVENT_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onMouseDown={preserveTextareaFocusOnMouseDown}
                          onClick={() => insertInlineEventAtCaret(preset.marker)}
                          className="min-h-8 px-1.5 rounded-lg text-xs lg:text-sm font-semibold border border-indigo-500/40 bg-indigo-950/40 text-indigo-100 hover:border-indigo-400 hover:bg-indigo-900/50 active:scale-[0.98] transition text-center whitespace-nowrap"
                          title={`カーソル位置に${preset.marker}を挿入`}
                        >
                          {preset.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onMouseDown={preserveTextareaFocusOnMouseDown}
                        onClick={() => setIsExtraInlineEventsOpen((open) => !open)}
                        aria-expanded={isExtraInlineEventsOpen}
                        className={`min-h-8 px-1.5 rounded-lg text-xs lg:text-sm font-semibold border transition inline-flex items-center justify-center gap-1 whitespace-nowrap ${
                          isExtraInlineEventsOpen
                            ? 'border-indigo-400 bg-indigo-600 text-white'
                            : 'border-gray-600 bg-gray-800 text-gray-200 hover:border-indigo-400 hover:text-white'
                        }`}
                      >
                        <span>その他</span>
                        <ChevronDown
                          className={`w-3.5 h-3.5 transition-transform motion-reduce:transition-none ${
                            isExtraInlineEventsOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>
                    </div>

                    {isExtraInlineEventsOpen && (
                      <div
                        role="region"
                        aria-label="その他の間・息づかいメニュー"
                        className="pt-2 mt-1 border-t border-gray-800/80 grid grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-1.5"
                      >
                        {NARRATION_EXTRA_INLINE_EVENT_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            onMouseDown={preserveTextareaFocusOnMouseDown}
                            onClick={() => insertInlineEventAtCaret(preset.marker)}
                            title={`カーソル位置に${preset.marker}（${preset.tag}）を挿入`}
                            className="min-h-8 px-1 rounded-lg text-xs font-semibold border border-indigo-500/35 bg-indigo-950/35 text-indigo-100 hover:border-indigo-400 hover:bg-indigo-900/50 active:scale-[0.98] transition text-center whitespace-nowrap"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 案内の有無で上のボタンが動かないよう、2 行ぶんの場所を取っておく */}
                  <div className="min-h-8 text-xs">
                    {selectionHint && (
                      <p className="text-amber-300" role="status">
                        {selectionHint}
                      </p>
                    )}
                    {(appliedToneLabels.length > 0 || appliedInlineLabels.length > 0) && (
                      <p className="text-gray-400">
                        適用中: {[...appliedToneLabels, ...appliedInlineLabels].join(' / ')}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {/* ===== 右枠: Step 2 声・話し方 ===== */}
              <div
                className={`md:col-span-6 md:rounded-2xl md:border md:border-blue-500/35 md:bg-gray-900/55 md:p-3 space-y-2.5 ${
                  activeMobileTab === 'voice' ? 'block' : 'hidden md:block'
                }`}
              >
                {/* PC用 ステップ見出し */}
                <div className="hidden md:flex items-center justify-between gap-2 pb-1.5 border-b border-gray-700/80">
                  <div className="flex items-center gap-2">
                    <span className="w-6 h-6 rounded-full bg-blue-500/20 border border-blue-400/45 text-blue-200 flex items-center justify-center text-xs font-bold shrink-0">
                      2
                    </span>
                    <span className="text-[15px] font-bold text-blue-200">声・話し方</span>
                  </div>
                  <span className="text-xs text-gray-400">次に声とトーンを決めます</span>
                </div>

                {/* 声のクイック選択（男女の代表声 ＋ よく使う声 ＋ 別の声を探す） */}
                <div className="rounded-xl border border-blue-500/35 bg-linear-to-br from-blue-950/35 via-gray-900/75 to-gray-900/85 p-2.5 space-y-2">
                  {isDialogue && (
                    <div className="space-y-1">
                      <SpeakerSwitch
                        label="声を選ぶ人"
                        value={voiceSlot}
                        onChange={setVoiceSlot}
                        items={speakerSettings.map(({ speaker, voice }) => ({
                          speaker, title: `${speaker}の声`, summary: `${voice.shortLabel} · ${voice.label}`,
                        }))}
                      />
                      {/* 注意が出入りしても下の声のボタンが動かないよう、同じ場所で入れ替える */}
                      <div
                        role="status"
                        className={`text-[11px] md:text-xs ${dialogueVoiceNote === DIALOGUE_VOICE_NOTES.guide ? 'text-gray-400' : 'text-amber-300'}`}
                      >
                        <StableLabel wrap reserve={Object.values(DIALOGUE_VOICE_NOTES)}>{dialogueVoiceNote}</StableLabel>
                      </div>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Volume2 className="w-4 h-4 text-blue-400 shrink-0" />
                      <span className="text-xs md:text-sm font-bold text-gray-100 whitespace-nowrap">
                        {isDialogue ? `${voiceSlot}の声` : '声'}
                      </span>
                      <span className="text-xs text-blue-100 bg-blue-500/20 border border-blue-400/40 px-2.5 py-0.5 rounded-full truncate max-w-[180px] font-medium">
                        {selectedVoiceDisplayName}
                        {selectedVoiceGender === 'female' ? ' · 女性' : selectedVoiceGender === 'male' ? ' · 男性' : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsVoiceExplorerOpen(true)}
                      className="min-h-8 px-2.5 rounded-lg border border-blue-400/50 bg-blue-600/20 hover:bg-blue-600/35 text-blue-100 hover:text-white text-xs md:text-sm font-bold flex items-center gap-1 transition shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    >
                      <span>もっと別の声を探す</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>

                  {/* 最近使用した声（最大4件・PC/スマホとも2列×最大2行・PCでは代表声2ボタン分の横幅＆スリム縦幅） */}
                  {quickFrequentChips.length > 0 && (
                    <div className="space-y-1">
                      <div className="flex items-center gap-1 text-[11px] md:text-xs font-semibold text-amber-300/95">
                        <Star className="w-3 h-3" />
                        <span>最近使用した声</span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="よく使う声">
                        {quickFrequentChips.map((chip) => {
                          const active = aiVoice === chip.id;
                          return (
                            <button
                              key={chip.id}
                              type="button"
                              aria-pressed={active}
                              title={`${chip.shortLabel} (${chip.label})`}
                              onClick={() => selectVoiceWithTracking(chip.id)}
                              className={`min-h-7 px-2.5 py-0.5 rounded-md border text-left transition flex items-center justify-between gap-1.5 min-w-0 ${
                                active
                                  ? 'bg-blue-600/35 border-blue-400 text-white ring-1 ring-blue-400/70'
                                  : 'bg-gray-900/80 border-gray-700 text-gray-200 hover:border-blue-400/60'
                              }`}
                            >
                              <span className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`w-1.5 h-1.5 rounded-xs shrink-0 ${
                                    chip.gender === 'female'
                                      ? 'bg-pink-400'
                                      : chip.gender === 'male'
                                        ? 'bg-blue-400'
                                        : 'bg-gray-400'
                                  }`}
                                />
                                <span className="text-[11px] md:text-xs font-bold truncate">{chip.shortLabel}</span>
                              </span>
                              <span className="text-[10px] md:text-[11px] text-gray-400 truncate shrink-0 max-w-[48%]">{chip.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* 女性 代表4パターン */}
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 text-[11px] md:text-xs font-semibold text-pink-300">
                      <span className="w-2 h-2 rounded-xs bg-pink-400" />
                      <span>女性の代表的な声</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5" role="group" aria-label="女性の代表的な声">
                      {QUICK_FEMALE_VOICES.map((voice) => {
                        const active = aiVoice === voice.id;
                        return (
                          <button
                            key={voice.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => selectVoiceWithTracking(voice.id)}
                            className={`min-h-11 px-2.5 py-1 rounded-lg border text-left transition flex flex-col justify-center ${
                              active
                                ? 'bg-pink-500/20 border-pink-400 text-white ring-1 ring-pink-400/70'
                                : 'bg-gray-900/80 border-gray-700/80 text-gray-200 hover:border-pink-400/60 hover:bg-gray-800/80'
                            }`}
                          >
                            <span className="text-xs md:text-sm font-bold leading-tight truncate">{voice.shortLabel}</span>
                            <span className="text-[11px] md:text-xs text-gray-400 leading-tight truncate">{voice.id}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 男性 代表4パターン */}
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 text-[11px] md:text-xs font-semibold text-blue-300">
                      <span className="w-2 h-2 rounded-xs bg-blue-400" />
                      <span>男性の代表的な声</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5" role="group" aria-label="男性の代表的な声">
                      {QUICK_MALE_VOICES.map((voice) => {
                        const active = aiVoice === voice.id;
                        return (
                          <button
                            key={voice.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => selectVoiceWithTracking(voice.id)}
                            className={`min-h-11 px-2.5 py-1 rounded-lg border text-left transition flex flex-col justify-center ${
                              active
                                ? 'bg-blue-600/30 border-blue-400 text-white ring-1 ring-blue-400/70'
                                : 'bg-gray-900/80 border-gray-700/80 text-gray-200 hover:border-blue-400/60 hover:bg-gray-800/80'
                            }`}
                          >
                            <span className="text-xs md:text-sm font-bold leading-tight truncate">{voice.shortLabel}</span>
                            <span className="text-[11px] md:text-xs text-gray-400 leading-tight truncate">{voice.id}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* 全体の話し方（雰囲気9種統合 ＋ 声のアレンジ ＋ 補足1行） */}
                <div className="rounded-xl border border-indigo-500/30 bg-linear-to-br from-indigo-950/30 via-purple-950/20 to-gray-900/65 p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs md:text-sm font-bold text-indigo-200 flex items-center gap-1.5">
                      <Sparkles className="w-4 h-4 text-indigo-300" />
                      <span>{isDialogue ? `${voiceSlot}の話し方` : '全体の話し方'}</span>
                    </p>
                    <span className="text-[11px] md:text-xs text-indigo-300/80">
                      {isDialogue ? `${voiceSlot}のセリフ全体に使います` : '動画全体のベース'}
                    </span>
                  </div>

                  {isDialogue && (
                    <div className="space-y-1">
                      <SpeakerSwitch
                        label="話し方を決める人"
                        value={voiceSlot}
                        onChange={setVoiceSlot}
                        items={speakerSettings.map(({ speaker, delivery }) => ({
                          speaker, title: `${speaker}の話し方`, summary: describeDelivery(delivery),
                        }))}
                      />
                      {/* 押せる・押せないで下の欄が動かないよう、高さをそろえる */}
                      <div className="min-h-8 flex items-center justify-end gap-3 text-xs">
                        {hasSameDelivery ? (
                          <>
                            <span className="text-gray-400">AとBは同じ話し方です</span>
                            {copiedDelivery && (
                              <button
                                type="button"
                                onClick={undoCopyDelivery}
                                className="min-h-8 px-1 font-semibold text-indigo-200 hover:text-white underline underline-offset-2"
                              >
                                元に戻す
                              </button>
                            )}
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={copyDeliveryToOther}
                            className="min-h-8 px-2.5 rounded-lg border border-indigo-400/40 bg-gray-900/70 font-semibold text-indigo-100 hover:border-indigo-300 hover:text-white transition"
                          >
                            この話し方を{otherSpeaker}にも使う
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* 雰囲気9種（3列×3段）。「自然（標準）」は全解除、ほかの8種は重ねて選べる */}
                  <div className="space-y-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold text-gray-300">雰囲気</span>
                      <span className="text-[10px] md:text-[11px] text-gray-400">複数選択OK</span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5" role="group" aria-label={isDialogue ? `${voiceSlot}の雰囲気` : '全体の雰囲気'}>
                      {GEMINI_38_ATMOSPHERE_PRESETS.map((preset) => {
                        const active = activeAtmosphereIds.includes(preset.id);
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => handleAtmospherePresetClick(preset)}
                            className={`min-h-9 px-2 py-1 rounded-lg border text-xs md:text-sm font-semibold transition text-center leading-tight ${
                              active
                                ? 'bg-indigo-600 border-indigo-400 text-white shadow-xs'
                                : 'bg-gray-900/80 border-gray-700 text-gray-200 hover:border-indigo-400/60 hover:bg-indigo-950/40'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 声のアレンジ（速さ・高さ・抑揚。各 1 行 3 択） */}
                  <div className="space-y-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold text-gray-300">声のアレンジ</span>
                      <span className="text-[10px] md:text-[11px] text-gray-400">選んだ声をもとに調整</span>
                    </div>
                    <SegmentedRow
                      label="話す速さ"
                      options={PACE_OPTIONS}
                      value={aiTtsPace}
                      onChange={(pace) => changeDelivery({ pace })}
                    />
                    {GEMINI_38_VOICE_ADJUSTMENTS.map((entry) => (
                      <SegmentedRow
                        key={entry.id}
                        label={entry.label}
                        options={entry.options}
                        value={parsedAtmosphereStyle.adjustments[entry.id]}
                        onChange={(value) => changeDelivery({ styleDetail: setVoiceAdjustment(aiTtsStyleDetail, entry.id, value) })}
                      />
                    ))}
                  </div>

                  {/* 細かい補足（任意1行） */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="ai-tts-style-detail" className="text-xs md:text-sm font-semibold text-gray-200">
                        細かい話し方の補足（任意）
                      </label>
                      {styleFreeTextDraft.trim() && (
                        <button
                          type="button"
                          onClick={() => handleStyleFreeTextChange('')}
                          className="text-xs text-gray-400 hover:text-gray-200 underline"
                        >
                          クリア
                        </button>
                      )}
                    </div>
                    {/* 雰囲気ボタンの選択とは別に、自分で書いた補足だけを入れる（書いても選択は外れない） */}
                    <input
                      id="ai-tts-style-detail"
                      type="text"
                      value={styleFreeTextDraft}
                      onChange={(event) => handleStyleFreeTextChange(event.target.value)}
                      maxLength={200}
                      placeholder="例: 物語の読み聞かせ風に、怪談っぽく不気味に"
                      className="w-full rounded-lg border border-gray-700 bg-gray-900/90 px-2.5 py-1.5 text-xs md:text-sm text-gray-100 placeholder-gray-500 focus:outline-none focus:border-indigo-400"
                    />
                  </div>
                </div>

                {/* 音声エンジン（省スペース2択トグル） */}
                <div className="rounded-xl border border-gray-700/80 bg-gray-900/70 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs md:text-sm font-semibold text-gray-200">
                    音声エンジン (Gemini 3.8)
                  </span>
                  <div
                    role="group"
                    aria-label="音声エンジン"
                    className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-gray-950/80 border border-gray-700"
                  >
                    {ENGINE_OPTIONS.map((opt) => {
                      const active = aiTtsEngine === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          onClick={() => onTtsEngineChange(opt.value)}
                          className={`min-h-8 px-3 rounded-md text-xs md:text-sm font-semibold transition whitespace-nowrap ${
                            active
                              ? 'bg-blue-600 text-white shadow-xs'
                              : 'text-gray-300 hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 生成するパターン数（聞き比べオプション: 1〜3つ） */}
                <div className="rounded-xl border border-gray-700/80 bg-gray-900/70 px-3 py-2 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs md:text-sm font-semibold text-gray-200">
                      作成パターン数（聞き比べ）
                    </span>
                    <div
                      role="group"
                      aria-label="生成するパターン数"
                      className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-gray-950/80 border border-gray-700"
                    >
                      {TAKE_COUNT_OPTIONS.map((opt) => {
                        const active = effectiveTakeCount === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            aria-pressed={active}
                            title={opt.hint}
                            onClick={() => handleSelectTakeCount(opt.value)}
                            className={`min-h-8 px-3 rounded-md text-xs md:text-sm font-semibold transition whitespace-nowrap ${
                              active
                                ? 'bg-indigo-600 text-white shadow-xs'
                                : 'text-gray-300 hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <p className="text-[11px] md:text-xs text-gray-400 leading-relaxed">
                    {effectiveTakeCount === 1
                      ? '1パターンを作成してそのままタイムラインに追加します。'
                      : `同じ条件で${effectiveTakeCount}パターンを時間差で順番に作成し、すべて揃ってから聞き比べて1つを採用できます（不採用分は自動破棄・個別保存も可）。`}
                    {isDialogue ? '掛け合いでは、まれに2人の声が入れ替わることがあります。気になるときは作り直すか、2〜3パターンで聞き比べてください。' : ''}
                  </p>
                </div>
              </div>
            </div>
          ) : (
            /* ===== 「もっと別の声を探す」サブビュー（雰囲気/用途タグ＋清潔な2行カード） ===== */
            <div className="space-y-3.5">
              {/* 選択中の声カード */}
              <div className="rounded-xl border border-blue-500/40 bg-linear-to-r from-blue-950/40 via-indigo-950/30 to-gray-900/60 p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs px-2.5 py-0.5 rounded-full font-bold bg-blue-500/25 text-blue-200 border border-blue-400/40 flex items-center gap-1">
                      <Check className="w-3.5 h-3.5 text-blue-300" />
                      選択中
                    </span>
                    <span className="font-bold text-sm md:text-base text-white truncate">
                      {selectedVoiceDisplayName}
                    </span>
                    {selectedVoiceGender && (
                      <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded font-medium border shrink-0 bg-gray-900/60 border-gray-700">
                        <span
                          className={`w-2 h-2 rounded-xs shrink-0 ${
                            selectedVoiceGender === 'female'
                              ? 'bg-pink-400'
                              : selectedVoiceGender === 'male'
                                ? 'bg-blue-400'
                                : 'bg-gray-400'
                          }`}
                        />
                        <span
                          className={
                            selectedVoiceGender === 'female'
                              ? 'text-pink-300'
                              : selectedVoiceGender === 'male'
                                ? 'text-blue-300'
                                : 'text-gray-400'
                          }
                        >
                          {selectedVoiceGender === 'female' ? '女性' : selectedVoiceGender === 'male' ? '男性' : '指定なし'}
                        </span>
                      </span>
                    )}
                  </div>
                  {selectedVoiceDesc && (
                    <p
                      className="text-xs md:text-sm text-gray-300 mt-1 truncate"
                      title={selectedExtraVoice ? wrapVoiceTooltip([
                        selectedExtraVoice.label,
                        formatPersonaLabel(selectedExtraVoice.persona),
                        formatContextLabel(selectedExtraVoice.context),
                        formatVoiceDescription(selectedExtraVoice),
                      ].filter(Boolean).join(' · ')) : undefined}
                    >
                      {selectedVoiceDesc}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  {/* 絞り込むたびに出入りすると下のボタンが動くので、使えないときも場所を残す */}
                  <button
                    type="button"
                    onClick={resetVoiceFilters}
                    disabled={!hasActiveVoiceFilters}
                    className="disabled:opacity-40 text-xs md:text-sm text-amber-300 hover:text-amber-200 flex items-center gap-1 underline underline-offset-2"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    条件をリセット
                  </button>
                  <span className="text-xs md:text-sm text-gray-300 font-medium">
                    候補: {filteredCount} 件
                  </span>
                </div>
              </div>

              {/* 基本の30声 / 追加音声 切り替えタブ */}
              <div role="group" aria-label="声の種類" className="grid grid-cols-2 gap-1.5 p-1 bg-gray-900/80 border border-gray-700/80 rounded-xl">
                {([
                  ['basic', '基本の30声'],
                  ['library', '追加音声'],
                ] as const).map(([source, label]) => {
                  const active = voiceSource === source;
                  return (
                    <button
                      key={source}
                      type="button"
                      onClick={() => {
                        setVoiceSource(source);
                        if (source === 'library' && !libraryLoaded && !libraryLoading) {
                          void loadVoiceLibrary();
                        }
                      }}
                      aria-pressed={active}
                      aria-label={label}
                      className={`min-h-10 py-1.5 px-3 rounded-lg text-xs md:text-sm font-bold transition flex items-center justify-center gap-1.5 ${
                        active
                          ? 'bg-blue-600 text-white shadow-md'
                          : 'text-gray-300 hover:text-white hover:bg-gray-800/60'
                      }`}
                    >
                      <span>{label}</span>
                      {source === 'basic' && <span className="text-xs opacity-80">({voiceOptions.length})</span>}
                      {source === 'library' && extraVoices.length > 0 && <span className="text-xs opacity-80">({extraVoices.length})</span>}
                    </button>
                  );
                })}
              </div>

              {/* 基本の30声：性別 ＋ 雰囲気タグ ＋ 検索 */}
              {voiceSource === 'basic' && (
                <div className="space-y-2.5 bg-gray-900/65 border border-gray-700/70 p-3 rounded-xl">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-1.5" role="group" aria-label="声の性別で絞り込み">
                      <span className="text-xs md:text-sm text-gray-300 font-semibold mr-1">性別:</span>
                      {voiceGenderFilterOptions.map((opt) => {
                        const active = voiceGenderFilter === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setVoiceGenderFilter(opt.id)}
                            className={`min-h-9 min-w-[3.75rem] px-2.5 whitespace-nowrap rounded-lg text-xs md:text-sm font-semibold border transition ${
                              active
                                ? 'bg-blue-500 text-white border-blue-400'
                                : 'bg-gray-800 text-gray-200 border-gray-700 hover:border-blue-500/50 hover:text-blue-100'
                            }`}
                            aria-pressed={active}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                    <input
                      type="search"
                      aria-label="声を検索"
                      value={voiceSearch}
                      onChange={(event) => setVoiceSearch(event.target.value)}
                      placeholder="声名・特徴で検索..."
                      className="flex-1 min-w-[160px] rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-xs md:text-sm text-gray-100 placeholder-gray-500 focus:border-blue-400 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-start gap-2 pt-1.5 border-t border-gray-800" role="group" aria-label="基本の声の雰囲気タグ">
                    <span className="text-xs md:text-sm text-gray-300 font-semibold w-12 shrink-0 pt-1.5">雰囲気:</span>
                    <div className="flex flex-wrap gap-1.5 flex-1 min-w-0">
                      {BASIC_VOICE_MOOD_GROUPS.map((mood) => {
                        const active = basicVoiceMood === mood.id;
                        return (
                          <button
                            key={mood.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setBasicVoiceMood(mood.id)}
                            className={`min-h-8 px-3 rounded-full text-xs md:text-sm font-semibold border transition ${
                              active
                                ? 'bg-indigo-600 text-white border-indigo-400'
                                : 'bg-gray-800 text-gray-200 border-gray-700 hover:border-indigo-400/60'
                            }`}
                          >
                            {mood.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* 追加音声：直感的な用途タグ（6チップ）＋ 性別・言語・検索（詳細プルダウンは折りたたみ） */}
              {voiceSource === 'library' && (
                <div className="space-y-2.5">
                  {!libraryLoaded ? (
                    <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/20 p-5 text-center space-y-3">
                      <p className="text-xs md:text-sm text-indigo-200 leading-relaxed">
                        {libraryLoading
                          ? 'Google AI Studio から追加の音声を読み込んでいます…'
                          : 'Google AI Studio から、日本語・英語の追加音声を読み込みます。'}
                      </p>
                      <button
                        type="button"
                        onClick={loadVoiceLibrary}
                        disabled={libraryLoading}
                        aria-label="追加の声を読み込む"
                        className="w-full sm:w-auto min-h-10 px-5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs md:text-sm font-bold shadow-md transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
                      >
                        {libraryLoading ? (
                          <>
                            <Loader className="w-4 h-4 animate-spin" />
                            <span>追加の声を読み込み中…</span>
                          </>
                        ) : (
                          <span>追加の声を読み込む</span>
                        )}
                      </button>
                      {libraryError && <p role="alert" className="text-xs md:text-sm text-amber-300">{libraryError}</p>}
                    </div>
                  ) : (
                    <div className="space-y-2.5 rounded-xl border border-gray-700/80 bg-gray-900/70 p-3">
                      {/* 1行目: 言語 ＋ 性別 ＋ 検索 */}
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex items-center gap-1.5" role="group" aria-label="言語切り替え">
                          <select
                            id="ai-voice-language-select"
                            aria-label="言語"
                            value={voiceLanguage}
                            onChange={(event) => {
                              setVoiceLanguage(event.target.value as 'ja' | 'en');
                              setVoicePersona('');
                              setVoiceContext('');
                            }}
                            className="min-h-9 bg-gray-800 border border-gray-600 rounded-lg px-2.5 py-1 text-xs md:text-sm text-gray-100 font-semibold focus:outline-none focus:border-blue-400"
                          >
                            <option value="ja">🇯🇵 日本語 ({jaVoiceCount}件)</option>
                            <option value="en">🇺🇸 英語 ({enVoiceCount}件)</option>
                          </select>
                        </div>

                        <div className="flex items-center gap-1" role="group" aria-label="声の性別で絞り込み">
                          {voiceGenderFilterOptions.map((opt) => {
                            const active = voiceGenderFilter === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setVoiceGenderFilter(opt.id)}
                                className={`min-h-9 px-2.5 whitespace-nowrap rounded-lg text-xs md:text-sm font-semibold border transition ${
                                  active
                                    ? 'bg-blue-500 text-white border-blue-400'
                                    : 'bg-gray-800 text-gray-200 border-gray-700 hover:border-blue-500/50 hover:text-blue-100'
                                }`}
                                aria-pressed={active}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>

                        <input
                          type="search"
                          aria-label="声を検索"
                          value={voiceSearch}
                          onChange={(event) => setVoiceSearch(event.target.value)}
                          placeholder="キーワード検索（例: 医師、親友、明瞭）"
                          className="flex-1 min-w-[160px] rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-xs md:text-sm text-gray-100 placeholder-gray-500 focus:border-blue-400 focus:outline-none"
                        />
                      </div>

                      {/* 2行目: わかりやすい日本語用途チップ 6 択（スマホは3列×2段で綺麗に整列・PCは横1列） */}
                      <div className="flex items-start gap-2 pt-1.5 border-t border-gray-800" role="group" aria-label="追加音声の用途タグ">
                        <span className="text-xs md:text-sm text-gray-300 font-semibold w-10 shrink-0 pt-1.5">用途:</span>
                        <div className="grid grid-cols-3 sm:flex sm:flex-wrap gap-1.5 flex-1 min-w-0">
                          {EXTRA_VOICE_PURPOSE_CHIPS.map((chip) => {
                            const active = extraPurposeGroup === chip.id;
                            return (
                              <button
                                key={chip.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => {
                                  setExtraPurposeGroup(chip.id);
                                  setVoiceContext('');
                                  setVoicePersona('');
                                }}
                                className={`min-h-8 px-2 sm:px-3 rounded-full text-xs md:text-sm font-semibold border transition text-center whitespace-nowrap ${
                                  active
                                    ? 'bg-indigo-600 text-white border-indigo-400'
                                    : 'bg-gray-800 text-gray-200 border-gray-700 hover:border-indigo-400/60'
                                }`}
                              >
                                {chip.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* 3行目: 年代チップ 5 択（用途と同じ左ラインで整列・1行収まり優先） */}
                      <div className="flex items-start gap-2 pt-1.5 border-t border-gray-800/70" role="group" aria-label="追加音声の年代タグ">
                        <span className="text-xs md:text-sm text-gray-300 font-semibold w-10 shrink-0 pt-1.5">年代:</span>
                        <div className="flex flex-wrap gap-1.5 flex-1 min-w-0">
                          {EXTRA_VOICE_AGE_GROUPS.map((ageOpt) => {
                            const active = extraAgeGroup === ageOpt.id;
                            return (
                              <button
                                key={ageOpt.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setExtraAgeGroup(ageOpt.id)}
                                className={`min-h-8 px-2.5 sm:px-3 rounded-full text-xs md:text-sm font-semibold border transition text-center whitespace-nowrap ${
                                  active
                                    ? 'bg-teal-700 text-white border-teal-400'
                                    : 'bg-gray-800 text-gray-200 border-gray-700 hover:border-teal-400/60'
                                }`}
                              >
                                {ageOpt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* 細かい分類で絞る（普段は閉じて画面をスッキリ保つ） */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-gray-800/80">
                        <button
                          type="button"
                          onClick={() => setShowDetailedExtraFilters((open) => !open)}
                          aria-expanded={showDetailedExtraFilters}
                          className="text-xs text-gray-300 hover:text-white flex items-center gap-1 font-medium"
                        >
                          {showDetailedExtraFilters ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          <span>細かい職業・分類で絞る</span>
                        </button>
                        <button
                          type="button"
                          onClick={loadVoiceLibrary}
                          disabled={libraryLoading}
                          className="text-xs text-gray-400 hover:text-gray-200 underline disabled:opacity-50"
                        >
                          {libraryLoading ? '読み込み中…' : '一覧を再読み込み'}
                        </button>
                      </div>

                      {showDetailedExtraFilters && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                          <div className="flex flex-col gap-1">
                            <label htmlFor="ai-voice-context-filter" className="text-xs font-semibold text-gray-300">
                              シーン・用途
                            </label>
                            <select
                              id="ai-voice-context-filter"
                              aria-label="シーン・用途"
                              value={voiceContext}
                              onChange={(event) => {
                                setVoiceContext(event.target.value);
                                setVoicePersona('');
                              }}
                              className="w-full h-9 rounded-lg border border-gray-700 bg-gray-800 px-2.5 text-xs md:text-sm text-gray-100 focus:outline-none focus:border-blue-400 truncate"
                            >
                              <option value="">すべてのシーン</option>
                              {contextOptions.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="flex flex-col gap-1">
                            <label htmlFor="ai-voice-persona-filter" className="text-xs font-semibold text-gray-300">
                              職業・人物像
                            </label>
                            <select
                              id="ai-voice-persona-filter"
                              aria-label="職業・人物像"
                              value={voicePersona}
                              onChange={(event) => setVoicePersona(event.target.value)}
                              className="w-full h-9 rounded-lg border border-gray-700 bg-gray-800 px-2.5 text-xs md:text-sm text-gray-100 focus:outline-none focus:border-blue-400 truncate"
                            >
                              <option value="">すべての人物像</option>
                              {personaOptions.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* アクセシビリティ ＆ 互換用セレクト */}
              <div className="sr-only">
                <select
                  id="ai-voice-select"
                  aria-label="声の選択"
                  value={voiceVisibleInSelect ? aiVoice : ''}
                  onChange={(e) => onVoiceChange(e.target.value)}
                >
                  {!voiceVisibleInSelect && (
                    <option value="" disabled>
                      {voiceSource === 'library'
                        ? extraVoices.length ? '声を選択してください（一覧から選べます）' : '追加の声を読み込んでください'
                        : '基本の声を選択してください'}
                    </option>
                  )}
                  {voiceSource === 'basic' && (
                    <optgroup label="基本の30声">
                      {filteredBaseVoices.map((voice) => (
                        <option key={voice.id} value={voice.id}>{formatVoiceOptionLabel(voice)}</option>
                      ))}
                    </optgroup>
                  )}
                  {voiceSource === 'library' && filteredExtraVoices.length > 0 && (
                    <optgroup label={`Gemini 3.8 追加の声 (${filteredExtraVoices.length}件)`}>
                      {filteredExtraVoices.map((voice) => {
                        const compact = formatCompactExtraVoiceCard(voice);
                        return (
                          <option key={voice.id} value={voice.id}>
                            {compact.primaryTitle} ({voice.label}) · {voice.gender === 'female' ? '女性' : voice.gender === 'male' ? '男性' : '指定なし'} {compact.ageLabel} {compact.summaryLine}
                          </option>
                        );
                      })}
                    </optgroup>
                  )}
                </select>
              </div>

              {/* 広々した声一覧（PCは2列・清潔な2行カード） */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs md:text-sm text-gray-300">
                  <span className="font-semibold">タップして選択（選択後自動で戻ります）</span>
                  <span className="text-gray-400">{filteredCount} 件中 {Math.min(filteredCount, 40)} 件表示</span>
                </div>
                <div
                  className="grid grid-cols-1 md:grid-cols-2 gap-2"
                  role="listbox"
                  aria-label="声の一覧リスト"
                >
                  {voiceSource === 'basic' && (
                    baseVoiceChoices.length === 0 ? (
                      <p className="md:col-span-2 text-xs md:text-sm text-gray-400 text-center py-6">ほかに一致する声がありません。</p>
                    ) : (
                      baseVoiceChoices.map((voice) => (
                        <button
                          key={voice.id}
                          type="button"
                          onClick={() => selectVoiceWithTracking(voice.id, {
                            label: voice.label,
                            gender: voice.gender,
                            shortLabel: extractShortJapaneseTrait(voice.desc),
                            closeExplorer: true,
                          })}
                          className="w-full text-left p-3 rounded-xl border bg-gray-900/80 border-gray-700/80 hover:border-blue-400 hover:bg-blue-950/30 text-gray-100 transition flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-bold text-sm text-white truncate">
                                  {extractShortJapaneseTrait(voice.desc)}
                                </span>
                                <span className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded font-medium border shrink-0 bg-gray-900 border-gray-700">
                                  <span
                                    className={`w-2 h-2 rounded-xs shrink-0 ${
                                      voice.gender === 'female' ? 'bg-pink-400' : 'bg-blue-400'
                                    }`}
                                  />
                                  <span className={voice.gender === 'female' ? 'text-pink-300' : 'text-blue-300'}>
                                    {voice.gender === 'female' ? '女性' : '男性'}
                                  </span>
                                </span>
                              </div>
                              <span className="text-xs text-gray-400 font-medium shrink-0">{voice.label}</span>
                            </div>
                            <p className="text-xs text-blue-200/85 mt-1 truncate">
                              {formatBasicVoiceDesc(voice)}
                            </p>
                          </div>
                        </button>
                      ))
                    )
                  )}

                  {voiceSource === 'library' && (
                    !libraryLoaded ? (
                      <div className="md:col-span-2 text-center py-6 space-y-1.5">
                        <Loader className="w-5 h-5 animate-spin mx-auto text-indigo-400" />
                        <p className="text-xs md:text-sm text-gray-400">追加音声を読み込んでいます…</p>
                      </div>
                    ) : extraVoiceChoices.length === 0 ? (
                      <div className="md:col-span-2 text-center py-6 space-y-2">
                        <p className="text-xs md:text-sm text-amber-300">条件に一致する声が見つかりませんでした。</p>
                        <button
                          type="button"
                          onClick={resetVoiceFilters}
                          className="text-xs md:text-sm text-blue-400 underline"
                        >
                          絞り込み条件をリセットする
                        </button>
                      </div>
                    ) : (
                      extraVoiceChoices.slice(0, 40).map((voice) => {
                        const compact = formatCompactExtraVoiceCard(voice);
                        const fullTooltip = wrapVoiceTooltip([
                          voice.label,
                          formatPersonaLabel(voice.persona),
                          formatContextLabel(voice.context),
                          formatVoiceDescription(voice),
                        ].filter(Boolean).join(' · '));
                        return (
                          <button
                            key={voice.id}
                            type="button"
                            onClick={() => selectVoiceWithTracking(voice.id, {
                              label: voice.label,
                              gender: voice.gender,
                              shortLabel: compact.primaryTitle,
                              closeExplorer: true,
                            })}
                            title={fullTooltip}
                            className="w-full text-left p-3 rounded-xl border bg-gray-900/80 border-gray-700/80 hover:border-blue-400 hover:bg-blue-950/30 text-gray-100 transition space-y-1"
                          >
                            {/* 1行目: 日本語のわかりやすい役割名 ＋ 性別 ＋ 年齢 */}
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="font-bold text-sm text-white truncate">
                                  {compact.primaryTitle}
                                </span>
                                <span className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded font-medium border shrink-0 bg-gray-900 border-gray-700">
                                  <span
                                    className={`w-2 h-2 rounded-xs shrink-0 ${
                                      voice.gender === 'female'
                                        ? 'bg-pink-400'
                                        : voice.gender === 'male'
                                          ? 'bg-blue-400'
                                          : 'bg-gray-400'
                                    }`}
                                  />
                                  <span
                                    className={
                                      voice.gender === 'female'
                                        ? 'text-pink-300'
                                        : voice.gender === 'male'
                                          ? 'text-blue-300'
                                          : 'text-gray-400'
                                    }
                                  >
                                    {voice.gender === 'female' ? '女性' : voice.gender === 'male' ? '男性' : '指定なし'}
                                  </span>
                                </span>
                                {compact.ageLabel && (
                                  <span className="text-xs px-1.5 py-0.5 rounded bg-gray-800 text-gray-200 border border-gray-700 shrink-0">
                                    {compact.ageLabel}
                                  </span>
                                )}
                              </div>
                            </div>
                            {/* 2行目: 短い日本語特徴サマリー ＋ 右に控えめな英語名 */}
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="text-blue-200/85 truncate">
                                {compact.summaryLine || '追加音声'}
                              </span>
                              <span className="text-gray-400 truncate max-w-[140px] shrink-0">
                                {compact.rawName}
                              </span>
                            </div>
                          </button>
                        );
                      })
                    )
                  )}
                </div>
              </div>

              {!isVoiceId(aiVoice) && !selectedExtraVoice && (
                <p className="text-xs text-amber-300">
                  保存済みの声: {aiVoice}。日本語・英語の一覧にない場合も、選択は保持しています。
                </p>
              )}
            </div>
          )}
          </div>
        </div>

        {/* 下部固定フッター */}
        <div
          data-testid="ai-modal-footer"
          className={`shrink-0 border-t border-gray-700 bg-gray-900/95 px-4 ${
            isMobileKeyboardOpen ? 'py-1.5' : 'py-2'
          } md:px-5 md:py-2.5 space-y-2 ${hideFooterOnUltraShortKeyboard ? 'hidden md:block' : ''}`}
        >
          {aiSpeechError && !isVoiceExplorerOpen && (
            <AiErrorNotice heading="音声を作れませんでした" error={aiSpeechError} onClose={onDismissSpeechError} />
          )}
          {isVoiceExplorerOpen ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs md:text-sm text-gray-300 truncate">
                選択中: <strong className="text-white">{selectedVoiceDisplayName}</strong>
              </span>
              <button
                type="button"
                onClick={() => setIsVoiceExplorerOpen(false)}
                className="min-h-9 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs md:text-sm font-bold transition shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                この声で戻る
              </button>
            </div>
          ) : isTakeCompareVisible ? (
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  stopPreviewPlayback(true);
                  onDiscardTakes?.();
                  setIsTakeCompareOpen(false);
                }}
                disabled={isAiLoading}
                className="min-h-9 px-3.5 rounded-lg border border-gray-600 bg-gray-800 hover:bg-gray-700 text-gray-200 text-xs md:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition disabled:opacity-40"
              >
                <Trash2 className="w-3.5 h-3.5 text-red-400" />
                <span>候補を破棄して設定へ戻る</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const retryCount: AiNarrationTakeCount = effectiveTakeCount > 1
                    ? effectiveTakeCount
                    : (aiNarrationTakes.length >= 3 ? 3 : 2);
                  handleGenerateSpeechClick(retryCount);
                }}
                disabled={!hasApiKey || isAiLoading || !aiScript.trim() || needsSpeakerAssignment}
                className="min-h-9 px-4 rounded-lg border border-indigo-400/50 bg-indigo-600 hover:bg-indigo-500 text-white text-xs md:text-sm font-bold inline-flex items-center justify-center gap-1.5 transition disabled:opacity-40"
              >
                {isAiLoading ? (
                  <Loader className="w-4 h-4 animate-spin" />
                ) : (
                  <RotateCcw className="w-3.5 h-3.5" />
                )}
                <span>
                  {isAiLoading && aiTakeGenerationProgress
                    ? formatTakeGenerationProgress(aiTakeGenerationProgress, true)
                    : `同じ条件でもう一度作る（${effectiveTakeCount > 1 ? effectiveTakeCount : (aiNarrationTakes.length >= 3 ? 3 : 2)}パターン）`}
                </span>
              </button>
            </div>
          ) : (
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
              {needsSpeakerAssignment ? (
                <p className="text-xs md:text-sm text-amber-300 font-semibold" role="status">
                  「① 原稿」で、AとBの両方にセリフを付けると作成できます。
                </p>
              ) : (
                <div
                  className={`${
                    isMobileKeyboardOpen ? 'hidden md:flex' : 'flex'
                  } flex-1 items-center justify-between gap-3 min-w-0`}
                >
                  {isDialogue ? (
                    <div className="min-w-0 text-xs md:text-sm text-gray-300">
                      {speakerSettings.map(({ speaker, voice, delivery }) => (
                        <p key={speaker} className="truncate">
                          <span className={`font-bold ${SPEAKER_STYLES[speaker].text}`}>{speaker}: {voice.label}</span>
                          <span> · {describeDelivery(delivery)}</span>
                        </p>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs md:text-sm text-gray-300 truncate">
                      <span className="text-blue-300 font-bold">{selectedVoiceDisplayName}</span>
                      <span>
                        {' '}· {describeDelivery(primaryDelivery, true)} · {activeEngineLabel}
                        {effectiveTakeCount > 1 ? ` · ${effectiveTakeCount}パターン比較` : ''}
                      </span>
                    </p>
                  )}
                  {captionsWithNarration !== undefined && (
                    <label
                      className="min-h-8 shrink-0 inline-flex items-center gap-1.5 text-xs md:text-sm font-semibold text-yellow-100 cursor-pointer"
                      title="作ったナレーションの声に合わせて、キャプションも自動で付けます"
                    >
                      <input
                        type="checkbox"
                        checked={captionsWithNarration}
                        onChange={(event) => onCaptionsWithNarrationChange?.(event.target.checked)}
                        className="w-4 h-4 accent-yellow-500 cursor-pointer"
                      />
                      キャプションも付ける
                    </label>
                  )}
                </div>
              )}
              <button
                type="button"
                onClick={() => handleGenerateSpeechClick()}
                disabled={!hasApiKey || isAiLoading || !aiScript.trim() || needsSpeakerAssignment}
                className={`w-full md:w-auto md:min-w-[270px] bg-linear-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white ${
                  isMobileKeyboardOpen ? 'py-1.5 text-xs' : 'py-2 text-sm'
                } md:py-2 px-5 rounded-xl font-bold md:text-base flex items-center justify-center gap-2 shadow-lg disabled:opacity-40 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400`}
                title={!hasApiKey ? 'Gemini APIキーの登録が必要です' : undefined}
              >
                {isAiLoading && aiScriptStatus?.phase !== 'working' ? (
                  <Loader className="w-4 h-4 animate-spin" />
                ) : (
                  <Mic className="w-4 h-4" />
                )}
                <span>
                  {isAiLoading && aiTakeGenerationProgress
                    ? formatTakeGenerationProgress(aiTakeGenerationProgress, false)
                    : effectiveTakeCount === 1
                      ? 'AIナレーションを作成して追加'
                      : `${effectiveTakeCount}パターンを作成して聞き比べる`}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AiModal;
