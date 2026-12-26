/**
 * Gemini 3.8 TTS の Interactions API 用リクエストと REST 応答契約。
 * @see https://ai.google.dev/gemini-api/docs/speech-generation
 * @see https://ai.google.dev/api/interactions-api
 */
import type { NarrationDeliverySettings, NarrationTtsEngine, NarrationTtsPace, NarrationTtsTone } from '../types';
import {
  convertInlineEventMarkersToTtsTags,
  convertReadingMarkersToSpeech,
  isNarrationTonePresetLabel,
  normalizeSpeakerMarkers,
  parseDeliveryMarkup,
  splitTextBySpeaker,
  stripInlineEventMarkers,
  stripSpeakerMarkers,
  type NarrationSpeaker,
} from './narrationDelivery';

export const GEMINI_38_INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

/** 保存データ等の音声エンジン指定を現行の Gemini 3.8 TTS へ正規化する（旧 'legacy' 等は既定へ移行） */
export function normalizeNarrationTtsEngine(engine: unknown): NarrationTtsEngine {
  return engine === 'gemini-3.8-flash-lite-tts' ? 'gemini-3.8-flash-lite-tts' : 'gemini-3.8-flash-tts';
}

const TONE_STYLES: Record<NarrationTtsTone, string> = {
  natural: '',
  warm: 'warm and friendly',
  calm: 'calm and relaxed',
  energetic: 'cheerful and energetic',
  clear: 'clear and articulate',
};

const PACE_STYLES: Record<NarrationTtsPace, string> = {
  normal: '',
  slow: 'speaking slowly',
  fast: 'speaking rapidly',
};

/**
 * UI で重ねて選べる「全体の雰囲気」統合プリセット（9種）。
 * 既存保存スキーマ（aiTtsTone + aiTtsStyleDetail）との完全互換を保ちつつ、
 * トーンと演出の重複設定を防ぎ、送信時は公式推奨の簡潔な英語 style へ変換する。
 */
export interface Gemini38AtmospherePreset {
  id: string;
  label: string;
  tone: NarrationTtsTone;
  /** 既定演出テキスト（tone のみで表す基本 5 種は空） */
  styleDetail: string;
  /**
   * 声の調子を 2 つ以上選んだとき、tone に入りきらない分を styleDetail へ残すための定型句。
   * 保存データの読み戻しに使うので、変える場合は旧文言も読めるようにすること。
   */
  extraToneDetail?: string;
  /** Gemini 3.8 TTS の speech_metadata.style へ送る英語表現 */
  styleEn: string;
}

/** 既存保存データ（旧プリセットの calm 等）を表示へフォールバックするための日本語名 */
export const TONE_FALLBACK_LABELS: Record<NarrationTtsTone, string> = {
  natural: '自然（標準）',
  warm: '温かく親しみ',
  calm: '落ち着き',
  energetic: '明るく元気',
  clear: 'ニュース・解説',
};

export const GEMINI_38_ATMOSPHERE_PRESETS: ReadonlyArray<Gemini38AtmospherePreset> = [
  // 1行目: 日常・実用ベース
  { id: 'natural', label: '自然（標準）', tone: 'natural', styleDetail: '', styleEn: '' },
  {
    id: 'energetic',
    label: '明るく元気',
    tone: 'energetic',
    styleDetail: '',
    extraToneDetail: '明るく元気な声の調子で',
    styleEn: 'cheerful and energetic',
  },
  {
    id: 'warm',
    label: '温かく親しみ',
    tone: 'warm',
    styleDetail: '',
    extraToneDetail: '温かく親しみのある声の調子で',
    styleEn: 'warm and friendly',
  },
  // 2行目: プロ・迫力・メリハリ系
  {
    id: 'clear',
    label: 'ニュース・解説',
    tone: 'clear',
    styleDetail: '',
    extraToneDetail: 'ニュース・解説のような声の調子で',
    styleEn: 'clear and articulate',
  },
  {
    id: 'excited',
    label: '熱血・盛り上げ',
    tone: 'natural',
    styleDetail: '熱血・ハイテンションに',
    styleEn: 'enthusiastic, high-energy, excited delivery',
  },
  {
    id: 'documentary',
    label: '重厚・シリアス',
    tone: 'natural',
    styleDetail: 'ドキュメンタリー風の重厚な語りで',
    styleEn: 'deep, authoritative documentary narration',
  },
  // 3行目: エンタメ・感情・静寂表現系
  {
    id: 'comical',
    label: '楽しくコミカル',
    tone: 'natural',
    styleDetail: 'アニメ調でコミカルに',
    styleEn: 'playful, animated, comical delivery',
  },
  {
    id: 'poignant',
    label: '切なく・しんみり',
    tone: 'natural',
    styleDetail: '切なくしんみりとした語りで',
    styleEn: 'gentle, melancholic, and poignant tone',
  },
  {
    id: 'whisper',
    label: '静か・ささやき',
    tone: 'natural',
    styleDetail: '囁くように静かに（ASMR風）',
    styleEn: 'soft, intimate, whispered delivery',
  },
] as const;

/** 現在の tone + styleDetail が一致する統合雰囲気プリセット ID を返す（自由補足時は null） */
export function resolveActiveAtmospherePresetId(
  tone: NarrationTtsTone,
  styleDetail: string,
): string | null {
  const trimmed = styleDetail.trim();
  const matched = GEMINI_38_ATMOSPHERE_PRESETS.find(
    (preset) => preset.tone === tone && preset.styleDetail === trimmed,
  );
  return matched ? matched.id : null;
}

// ---- 雰囲気の組み合わせ（保存形式は従来どおり aiTtsTone + aiTtsStyleDetail の 2 項目） ----
// - 「自然（標準）」以外の 8 種は、どれも重ねて選べる。
// - 「声の調子」（明るく元気・温かく・ニュース解説）は、定義順で最初の 1 つを tone に、
//   2 つ目以降を定型句（extraToneDetail）として styleDetail に保存する。
// - 「演出」（熱血・重厚・コミカル・切なく・ささやき）は定型句を styleDetail に保存する。
// - 利用者が書いた補足は、定型句の後ろへ「、」でつないで同じ styleDetail に保存する。
//   旧データ（tone だけ／定型句だけ／自由記述だけ）もそのまま読める。

/** 声の調子プリセット（標準の「自然」を除く） */
const TONE_PRESETS = GEMINI_38_ATMOSPHERE_PRESETS.filter((preset) => preset.tone !== 'natural');

/** styleDetail に入る定型句（演出、または 2 つ目以降の声の調子）。「自然」は空 */
function getPresetPhrase(preset: Gemini38AtmospherePreset): string {
  return preset.styleDetail || preset.extraToneDetail || '';
}

/** styleDetail に定型句を持つプリセット（定義順 = 声の調子 → 演出） */
const PHRASE_PRESETS = GEMINI_38_ATMOSPHERE_PRESETS.filter((preset) => getPresetPhrase(preset));

const STYLE_JOINER = '、';

// ---- 声のアレンジ（高さ・抑揚） ----
// Voices API の声の作り変え（voice remixing）は有料プラン専用なので使わず、無料枠でも使える style の指示で行う。
// 保存は styleDetail の中の定型句（「声の高さ：低め」）。古い版で開いても、補足の文としてそのまま読める。

export type VoiceAdjustmentId = 'pitch' | 'inflection';
export type VoiceAdjustmentValue = 'less' | 'normal' | 'more';
export type VoiceAdjustments = Record<VoiceAdjustmentId, VoiceAdjustmentValue>;

const PITCH_STYLES = { less: 'low pitch', normal: '', more: 'high pitch' } as const;
const INFLECTION_STYLES = {
  less: 'subtle, restrained inflection',
  normal: '',
  more: 'expressive, varied inflection',
} as const;
const FLAT_READING_STYLE = 'monotone and flat';

export const GEMINI_38_VOICE_ADJUSTMENTS: ReadonlyArray<{
  id: VoiceAdjustmentId;
  label: string;
  /** 選択中の設定を 1 行で見せるときの短い名前 */
  shortLabel: string;
  options: ReadonlyArray<{ value: VoiceAdjustmentValue; label: string; styleEn: string }>;
}> = [
  {
    id: 'pitch',
    label: '声の高さ',
    shortLabel: '高さ',
    options: [
      { value: 'less', label: '低め', styleEn: PITCH_STYLES.less },
      { value: 'normal', label: '標準', styleEn: PITCH_STYLES.normal },
      { value: 'more', label: '高め', styleEn: PITCH_STYLES.more },
    ],
  },
  {
    id: 'inflection',
    label: '抑揚',
    shortLabel: '抑揚',
    options: [
      { value: 'less', label: '控えめ', styleEn: INFLECTION_STYLES.less },
      { value: 'normal', label: '標準', styleEn: INFLECTION_STYLES.normal },
      { value: 'more', label: '豊か', styleEn: INFLECTION_STYLES.more },
    ],
  },
];

const DEFAULT_VOICE_ADJUSTMENTS: VoiceAdjustments = { pitch: 'normal', inflection: 'normal' };

/** 声のアレンジを styleDetail に残すための定型句（例「声の高さ：低め」）。標準は何も残さない */
function getAdjustmentPhrases(adjustments: VoiceAdjustments): string[] {
  return GEMINI_38_VOICE_ADJUSTMENTS.flatMap((entry) => {
    const option = entry.options.find((candidate) => candidate.value === adjustments[entry.id]);
    return option && option.value !== 'normal' ? [`${entry.label}：${option.label}`] : [];
  });
}

const STYLE_EDGE_SEPARATORS = /^[、，,。\s]+|[、，,。\s]+$/gu;

export interface ParsedAtmosphereStyle {
  /** 定型句で入っているプリセットの ID（定義順。演出と、tone に入りきらない 2 つ目以降の声の調子） */
  stylePresetIds: string[];
  /** 声のアレンジ（高さ・抑揚） */
  adjustments: VoiceAdjustments;
  /** 利用者が書いた補足（定型句を除いた残り） */
  freeText: string;
}

/** styleDetail を「プリセットの定型句」と「自由な補足」に分ける */
export function parseAtmosphereStyleDetail(styleDetail: string): ParsedAtmosphereStyle {
  let rest = styleDetail.trim();
  const found = new Set<string>();
  // 長い定型句から順に取り除く（部分一致の取り違えを防ぐ）
  const byLength = [...PHRASE_PRESETS].sort((a, b) => getPresetPhrase(b).length - getPresetPhrase(a).length);
  for (const preset of byLength) {
    const phrase = getPresetPhrase(preset);
    const index = rest.indexOf(phrase);
    if (index < 0) continue;
    found.add(preset.id);
    rest = `${rest.slice(0, index)}${STYLE_JOINER}${rest.slice(index + phrase.length)}`;
  }
  // 声のアレンジは、読点で区切った 1 句がちょうど一致するときだけ取り出す（書きかけの補足を巻き込まない）
  const adjustments: VoiceAdjustments = { ...DEFAULT_VOICE_ADJUSTMENTS };
  for (const entry of GEMINI_38_VOICE_ADJUSTMENTS) {
    for (const option of entry.options) {
      const phrase = `${entry.label}：${option.label}`;
      const clauses = rest.split(STYLE_JOINER);
      if (option.value === 'normal' || !clauses.includes(phrase)) continue;
      adjustments[entry.id] = option.value;
      rest = clauses.filter((clause) => clause !== phrase).join(STYLE_JOINER);
    }
  }
  const freeText = rest
    .replace(/[、，,]{2,}/gu, STYLE_JOINER)
    .replace(STYLE_EDGE_SEPARATORS, '')
    .trim();
  return {
    stylePresetIds: PHRASE_PRESETS.filter((preset) => found.has(preset.id)).map((preset) => preset.id),
    adjustments,
    freeText,
  };
}

/** プリセットの定型句・声のアレンジ・自由な補足から styleDetail を組み立てる */
export function composeAtmosphereStyleDetail(
  stylePresetIds: readonly string[],
  freeText: string,
  adjustments: VoiceAdjustments = DEFAULT_VOICE_ADJUSTMENTS,
): string {
  const selected = new Set(stylePresetIds);
  const phrases = PHRASE_PRESETS
    .filter((preset) => selected.has(preset.id))
    .map(getPresetPhrase);
  const free = freeText.trim();
  return [...phrases, ...getAdjustmentPhrases(adjustments), free].filter(Boolean).join(STYLE_JOINER);
}

/** 声のアレンジのボタンを押したときの次の styleDetail（雰囲気と補足はそのまま） */
export function setVoiceAdjustment(
  styleDetail: string,
  id: VoiceAdjustmentId,
  value: VoiceAdjustmentValue,
): string {
  const { stylePresetIds, adjustments, freeText } = parseAtmosphereStyleDetail(styleDetail);
  return composeAtmosphereStyleDetail(stylePresetIds, freeText, { ...adjustments, [id]: value });
}

/** 画面で「選択中」に見せるプリセット ID（定義順。何も選んでいなければ「自然（標準）」） */
export function resolveActiveAtmospherePresetIds(tone: NarrationTtsTone, styleDetail: string): string[] {
  const { stylePresetIds } = parseAtmosphereStyleDetail(styleDetail);
  const ids = PHRASE_PRESETS
    .filter((preset) => stylePresetIds.includes(preset.id) || (tone !== 'natural' && preset.tone === tone))
    .map((preset) => preset.id);
  return ids.length === 0 && tone === 'natural' ? ['natural'] : ids;
}

/**
 * 雰囲気ボタンを押したときの次の tone / styleDetail。
 * - 「自然（標準）」: 声の調子と演出を標準へ戻す（声のアレンジと自由な補足は残す）
 * - それ以外: 付け外し（他の選択はそのまま）
 */
export function toggleAtmospherePreset(
  current: { tone: NarrationTtsTone; styleDetail: string },
  presetId: string,
): { tone: NarrationTtsTone; styleDetail: string } {
  const preset = GEMINI_38_ATMOSPHERE_PRESETS.find((entry) => entry.id === presetId);
  if (!preset) return current;
  const { freeText, adjustments } = parseAtmosphereStyleDetail(current.styleDetail);
  if (preset.id === 'natural') {
    return { tone: 'natural', styleDetail: composeAtmosphereStyleDetail([], freeText, adjustments) };
  }
  const activeIds = resolveActiveAtmospherePresetIds(current.tone, current.styleDetail);
  const nextIds = activeIds.includes(preset.id)
    ? activeIds.filter((id) => id !== preset.id)
    : [...activeIds, preset.id];
  const primaryTone = TONE_PRESETS.find((entry) => nextIds.includes(entry.id));
  // 旧データの calm はボタンに無い調子。演出の付け外しでは残し、声の調子を選んだら置き換える
  const fallbackTone = current.tone === 'calm' ? 'calm' : 'natural';
  return {
    tone: primaryTone?.tone ?? fallbackTone,
    styleDetail: composeAtmosphereStyleDetail(nextIds.filter((id) => id !== primaryTone?.id), freeText, adjustments),
  };
}

/**
 * 日本語の演出・話し方テキスト → Gemini 3.8 TTS の style に書く簡潔な英語表現。
 * ここに当てはまっても書いた内容は捨てない（訳しきれない部分は原文も一緒に送る）。
 */
const JA_STYLE_PHRASES: ReadonlyArray<{ pattern: RegExp; en: string }> = [
  { pattern: /ニュースキャスター|ニュース調|ニュース風|報道|端正/, en: 'composed broadcast news anchor, crisp articulation' },
  { pattern: /読み聞かせ|物語|朗読|昔話/, en: 'evocative storytelling, warm cinematic phrasing' },
  { pattern: /切なく|切なげ|しんみり|悲し|哀愁|憂い/, en: 'gentle, melancholic, and poignant tone' },
  { pattern: /囁く|囁き|ささや[くい]|ささやき|ASMR|ひそひそ|ウィスパー/, en: 'soft, intimate, whispered delivery' },
  { pattern: /ドラマチック|感情豊か|感情を?込めて|劇的/, en: 'expressive, dramatic, emotionally rich delivery' },
  { pattern: /アニメ調|コミカル|ユーモア|おどけ|面白く/, en: 'playful, animated, comical delivery' },
  { pattern: /ドキュメンタリー|重厚|荘厳/, en: 'deep, authoritative documentary narration' },
  { pattern: /熱血|ハイテンション|テンション(?:を|が)?高|興奮|実況|盛り上げ/, en: 'enthusiastic, high-energy, excited delivery' },
  { pattern: /相棒風|親身に|語りかける|フレンドリー|友人/, en: 'warm, conversational, friendly companion tone' },
  { pattern: /ホラー|不気味|怖い|怖く|怪談|サスペンス/, en: 'eerie, hushed, suspenseful tone' },
  { pattern: /丁寧|フォーマル|礼儀正/, en: 'polite, formal, articulate delivery' },
  { pattern: /クール|冷静|淡々|無機質/, en: 'cool, deadpan, composed delivery' },
  { pattern: /棒読み|抑揚(?:を|は|が)?(?:なし|無し)/, en: FLAT_READING_STYLE },
  { pattern: /抑揚(?:を|は|が)?(?:豊か|大き|つけ|付け)/, en: INFLECTION_STYLES.more },
  { pattern: /明る[くい]|元気|笑顔|楽し[くげそ]|にこやか/, en: 'bright, cheerful delivery' },
  { pattern: /優し[くいげ]|やさし[くいげ]|柔らか|やわらか/, en: 'soft, gentle delivery' },
  { pattern: /落ち着[いき]|穏やか|おだやか|ゆったり/, en: 'calm, relaxed delivery' },
  { pattern: /静か|小声/, en: 'quiet, hushed delivery' },
  { pattern: /はきはき|ハキハキ|はっきり|聞き取りやす[くい]/, en: 'crisp, clearly articulated delivery' },
  { pattern: /力強[くい]|迫力/, en: 'powerful, forceful delivery' },
  { pattern: /真剣|真面目|シリアス/, en: 'serious, earnest tone' },
  { pattern: /問いかけ|疑問/, en: 'curious, questioning, rising intonation' },
  { pattern: /笑いながら|笑って/, en: 'laughing while speaking' },
  { pattern: /驚[いき]|びっくり/, en: 'surprised and amazed' },
  { pattern: /低[めい](?:の)?(?:声|トーン)|(?:声|トーン)(?:を|は|が)?(?:低め|低く)|低音/, en: PITCH_STYLES.less },
  { pattern: /高[めい](?:の)?(?:声|トーン)|(?:声|トーン)(?:を|は|が)?(?:高め|高く)|高音/, en: PITCH_STYLES.more },
  { pattern: /早口|早め|スピーディ|テンポよく/, en: PACE_STYLES.fast },
  { pattern: /ゆっくり|スロー|丁寧な間/, en: PACE_STYLES.slow },
];

/** 「早口にならないように」「興奮しすぎず」など。英語の決まり文句にすると逆の意味になるので訳さない */
const STYLE_NEGATION_RE =
  /[かがさたなばまらわくしせ]な[いく]|(?:じゃ|では)な[いく]|ないで|ないよう|[かがさたなばまらわせぎめけれべ]ず(?:に|、|$)|すぎ|過ぎ|控えめ|抑え|避け|禁止|やめ/;

/** 「最後は元気に」など一部分だけの指示。全体の指示として訳すと効きすぎるので、以降は原文のまま送る */
const STYLE_PARTIAL_SCOPE_RE = /最後|最初|冒頭|途中|前半|後半|終盤|序盤|終わり|始め|だけ|ところ|部分|ときは|時は/;

/** 訳語だけで意味が足りるかを見るときに無視する、つなぎの言葉 */
const STYLE_FILLER_RE =
  /っぽい|っぽく|っぽさ|みたい|よう|感じ|雰囲気|口調|話し方|しゃべり方|語り|読み|話して|話す|しゃべって|声|トーン|調子|とした|として|して|した|する|そう/g;
/** 訳した言葉の前後に残る助詞・語尾（「〜風に」「〜めで」等）。これより長い残りは意味のある言葉とみなす */
const STYLE_PARTICLE_RE = /^[風調的感げさなにでのとてくいりめきをがはもた]{1,2}$/;

/** 辞書の言葉を除いたあとに、訳しきれていない言葉が残るか */
function hasUntranslatedWords(clause: string, matched: ReadonlyArray<{ pattern: RegExp }>): boolean {
  return matched
    .reduce((current, entry) => current.replace(new RegExp(entry.pattern.source, 'g'), ' '), clause)
    .replace(STYLE_FILLER_RE, ' ')
    .split(/[\s・]+/u)
    .some((word) => word.length > 0 && !STYLE_PARTICLE_RE.test(word));
}

function isMostlyAsciiText(value: string): boolean {
  const ascii = value.replace(/[^A-Za-z0-9]/g, '');
  const letters = value.replace(/[^A-Za-z0-9\u3040-\u30ff\u3400-\u9fff]/g, '');
  if (!letters) return true;
  return ascii.length / Math.max(1, letters.length) >= 0.6;
}

interface StyleDetailParts {
  preset: string[];
  adjustments: VoiceAdjustments;
  free: string[];
}

/**
 * 話し方補足（styleDetail）を、雰囲気ボタン・声のアレンジ・利用者が書いた分に分ける。
 * - 英語中心の指定はそのまま尊重する
 * - 日本語の既知表現は簡潔な英語にする。訳しきれない部分は原文も残す（書いた内容を捨てない）
 */
function resolveStyleDetailParts(detail: string): StyleDetailParts {
  const trimmed = detail.trim();

  // プリセットの定型句（重ねがけ可）と自由な補足を分け、それぞれを英語 style にしてつなぐ。
  // 以前は全体を 1 つの文として辞書照合していたため、プリセットと補足を併記すると補足が捨てられていた。
  // 英語の補足が長くても定型句を日本語のまま送らないよう、英語中心の判定は自由な補足だけで行う
  const { stylePresetIds, adjustments, freeText } = parseAtmosphereStyleDetail(trimmed);
  const preset = stylePresetIds
    .map((id) => PHRASE_PRESETS.find((entry) => entry.id === id)?.styleEn ?? '')
    .filter(Boolean);
  return { preset, adjustments, free: resolveFreeStyleParts(freeText) };
}

/** 話し方補足（styleDetail）を speech_metadata.style に入れる 1 つの文字列にする */
export function normalizeGemini38StyleDetail(detail: string): string {
  const { preset, adjustments, free } = resolveStyleDetailParts(detail);
  return joinStyleParts([
    ...preset,
    PITCH_STYLES[adjustments.pitch],
    INFLECTION_STYLES[adjustments.inflection],
    ...free,
  ]);
}

function joinStyleParts(parts: readonly string[]): string {
  return parts.filter((part, index) => part && parts.indexOf(part) === index).join(', ');
}

/**
 * 利用者が書いた話し方を style の句に分ける。句読点ごとに見て、
 * - 辞書の言葉だけでできている句は英語にする
 * - 辞書の言葉以外も含む句は、英語と原文の両方を送る
 * - 打ち消し・加減（〜しないで、〜すぎず）と、一部分だけの指示（最後は〜）は原文だけを送る
 */
function resolveFreeStyleParts(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (isMostlyAsciiText(trimmed)) return [trimmed];

  const parts: string[] = [];
  let rawRun: string[] = [];
  const flushRaw = () => {
    if (rawRun.length > 0) parts.push(rawRun.join(STYLE_JOINER));
    rawRun = [];
  };
  let isPartialScope = false;
  for (const clause of trimmed.split(/[、，,。．\n]+/u).map((entry) => entry.trim()).filter(Boolean)) {
    isPartialScope = isPartialScope || STYLE_PARTIAL_SCOPE_RE.test(clause);
    const matched = isPartialScope || STYLE_NEGATION_RE.test(clause)
      ? []
      : JA_STYLE_PHRASES.filter((entry) => entry.pattern.test(clause));
    if (matched.length === 0) {
      rawRun.push(clause);
      continue;
    }
    flushRaw();
    parts.push(...matched.map((entry) => entry.en));
    if (hasUntranslatedWords(clause, matched)) rawRun.push(clause);
  }
  flushRaw();
  return parts.filter((part, index) => parts.indexOf(part) === index);
}

/** 部分アクセントのタグ → style に書く英語。載っていないタグ（bright / serious 等）はそのまま形容詞として使う */
const PARTIAL_TAG_STYLES: Readonly<Record<string, string>> = {
  emphasize: 'strongly emphasized delivery',
  passionate: 'passionate, emotionally rich delivery',
  whispers: 'whispering softly',
  shouting: 'shouting loudly',
  fast: PACE_STYLES.fast,
  slow: PACE_STYLES.slow,
  giggles: 'giggling while speaking',
  crying: 'tearful, on the verge of crying',
  instruction: 'clear, instructional tone',
  reminder: 'friendly reminder tone',
};

/** 全体の「明るく元気」等と正反対になりやすい感情。この区間では雰囲気ボタンの分を外す */
const CONTRASTING_EMOTION_TAGS: ReadonlySet<string> = new Set([
  'sad', 'crying', 'angry', 'spooky', 'tired', 'panicked',
]);

interface PartialAccentStyle {
  parts: string[];
  /** 判定に使うタグ。打ち消し・加減の指示では null（全体設定を外さない） */
  tag: string | null;
}

/** 部分アクセント《…》の style。自由入力は書いた内容を落とさずに送る */
function resolvePartialAccentStyle(toneTag: string | null, toneLabel: string | null): PartialAccentStyle {
  if (!toneTag) return { parts: [], tag: null };
  const tagStyle = PARTIAL_TAG_STYLES[toneTag] ?? toneTag;
  const label = toneLabel?.trim() ?? '';
  if (!label || isNarrationTonePresetLabel(label)) return { parts: [tagStyle], tag: toneTag };
  if (isMostlyAsciiText(label)) return { parts: [label], tag: toneTag };
  if (STYLE_NEGATION_RE.test(label) || STYLE_PARTIAL_SCOPE_RE.test(label)) return { parts: [label], tag: null };
  const parts = resolveFreeStyleParts(label);
  // 補足の辞書に無くても、部分アクセント用のタグが分かるときは英語も添える（expressive は「不明」の意味）
  const isRawOnly = parts.length === 1 && parts[0] === label;
  return { parts: isRawOnly && toneTag !== 'expressive' ? [tagStyle, label] : parts, tag: toneTag };
}

function isPaceStyle(part: string): boolean {
  return part === PACE_STYLES.fast || part === PACE_STYLES.slow;
}

function isPitchStyle(part: string): boolean {
  return part === PITCH_STYLES.less || part === PITCH_STYLES.more;
}

function isInflectionStyle(part: string): boolean {
  return part === INFLECTION_STYLES.more || part === FLAT_READING_STYLE;
}

/** 部分アクセントタグが全体の速度指示と競合するかどうか */
function isPaceOverrideTag(tag: string | null): boolean {
  return tag === 'fast' || tag === 'slow';
}

/** 部分アクセントタグが発声強度を大きく変えるため、全体の強めトーンを抑えるべきか */
function isDeliveryOverrideTag(tag: string | null): boolean {
  return tag === 'whispers' || tag === 'shouting';
}

/** 全体の話し方を何も選んでいない状態 */
export const DEFAULT_NARRATION_DELIVERY: NarrationDeliverySettings = { tone: 'natural', pace: 'normal', styleDetail: '' };

export function isSameNarrationDelivery(a: NarrationDeliverySettings, b: NarrationDeliverySettings): boolean {
  return a.tone === b.tone && a.pace === b.pace && a.styleDetail.trim() === b.styleDetail.trim();
}

/** 1 人分の「全体の話し方」を、部分アクセントと組み合わせられるように style の句へ分ける */
function resolveBaseDelivery(settings: NarrationDeliverySettings) {
  const detail = resolveStyleDetailParts(settings.styleDetail);
  // 補足に「ゆっくり」等と書いてあれば、速さボタンより補足を優先する（正反対の指示を同時に送らない）
  const detailPace = detail.free.filter(isPaceStyle);
  return {
    tone: TONE_STYLES[settings.tone],
    preset: detail.preset,
    pace: detailPace.length > 0 ? detailPace : [PACE_STYLES[settings.pace]],
    free: detail.free.filter((part) => !isPaceStyle(part)),
    // 声のアレンジも同じく、補足に高さ・抑揚が書いてあれば補足を優先する
    pitch: detail.free.some(isPitchStyle) ? '' : PITCH_STYLES[detail.adjustments.pitch],
    inflection: detail.free.some(isInflectionStyle) ? '' : INFLECTION_STYLES[detail.adjustments.inflection],
  };
}

/**
 * 1 区間の style。全体設定と部分アクセントの矛盾を防ぐ：
 * - 部分アクセントが早口/ゆっくりのときは全体速度を外す
 * - 部分アクセントがささやき/叫びのときは全体トーンと補足を外す
 * - 部分アクセントが悲しい/怒り等のときは雰囲気ボタンの分だけを外す（補足の「関西弁で」等は残す）
 * - 声の高さは全区間でそろえる（部分アクセントで高さを指定した区間だけ外す）
 * - 抑揚は、速さ以外の部分アクセントがある区間では外して部分アクセントに任せる
 */
function composeSegmentStyle(base: ReturnType<typeof resolveBaseDelivery>, accent: PartialAccentStyle): string {
  const isDeliveryOverride = isDeliveryOverrideTag(accent.tag);
  const accentSetsPitch = accent.parts.some(isPitchStyle);
  const accentSetsInflection = accent.parts.length > 0 && !isPaceOverrideTag(accent.tag);
  const dropsAtmosphere = isDeliveryOverride || CONTRASTING_EMOTION_TAGS.has(accent.tag ?? '');
  return joinStyleParts([
    ...(dropsAtmosphere ? [] : [base.tone]),
    ...(isPaceOverrideTag(accent.tag) ? [] : base.pace),
    ...(dropsAtmosphere ? [] : base.preset),
    accentSetsPitch ? '' : base.pitch,
    accentSetsInflection ? '' : base.inflection,
    ...(isDeliveryOverride ? [] : base.free.filter((part) => !accentSetsPitch || !isPitchStyle(part))),
    ...accent.parts,
  ]);
}

export function buildGemini38TtsRequest(input: {
  engine: NarrationTtsEngine;
  script: string;
  voice: string;
  /** 掛け合いの 2 人目（B）の声。空なら 1 人で読む */
  secondVoice?: string;
  /** 掛け合いの 2 人目（B）の話し方。省略すると A と同じ */
  secondDelivery?: NarrationDeliverySettings;
  tone: NarrationTtsTone;
  pace: NarrationTtsPace;
  styleDetail: string;
}) {
  if (input.engine !== 'gemini-3.8-flash-tts' && input.engine !== 'gemini-3.8-flash-lite-tts') {
    throw new Error('Gemini 3.8 TTS のモデル指定が正しくありません。');
  }
  if (typeof input.voice !== 'string' || !input.voice.trim()) {
    throw new Error('Gemini 3.8 TTS の声を選択してください。');
  }

  const primaryDelivery = resolveBaseDelivery(input);
  const deliveries: Record<NarrationSpeaker, ReturnType<typeof resolveBaseDelivery>> = {
    A: primaryDelivery,
    B: input.secondDelivery ? resolveBaseDelivery(input.secondDelivery) : primaryDelivery,
  };

  const secondVoice = input.secondVoice?.trim() ?? '';
  const script = secondVoice ? normalizeSpeakerMarkers(input.script) : stripSpeakerMarkers(input.script);
  const turns: Array<{ text: string; style: string; speaker: NarrationSpeaker }> = [];
  let leadingText = '';
  let speaker: NarrationSpeaker = 'A';

  for (const segment of parseDeliveryMarkup(script)) {
    const accent = resolvePartialAccentStyle(segment.toneTag, segment.toneLabel);
    for (const piece of splitTextBySpeaker(segment.text, speaker)) {
      speaker = piece.speaker;
      const style = composeSegmentStyle(deliveries[speaker], accent);
      const text = convertInlineEventMarkersToTtsTags(convertReadingMarkersToSpeech(piece.text));
      const previous = turns[turns.length - 1];
      // 空白や【少し間】だけの区間は、読む言葉のある前後の区間へつなげる（間だけを 1 区間として送らない）
      if (!stripInlineEventMarkers(text).trim()) {
        if (previous) previous.text += text;
        else leadingText += text;
        continue;
      }
      // 掛け合いで同じ人が同じ話し方で続くときは、1 つのセリフにまとめる
      if (secondVoice && previous?.speaker === speaker && previous.style === style) {
        previous.text += text;
        continue;
      }
      turns.push({ text: leadingText + text, style, speaker });
      leadingText = '';
    }
  }

  if (turns.length === 0) {
    throw new Error('読み上げる原稿が空です。');
  }

  // 2 人分の声を指定できるのは、2 人とも話すときだけ（公式の条件）。片方だけならその人の声で 1 人読みにする
  const isDialogue = new Set(turns.map((turn) => turn.speaker)).size === 2 && Boolean(secondVoice);
  const content = turns.map((turn) => ({
    type: 'text' as const,
    text: isDialogue ? turn.text.trim() : turn.text,
    ...(isDialogue || turn.style
      ? {
          annotations: [{
            type: 'speech_metadata' as const,
            ...(isDialogue ? { speaker: turn.speaker } : {}),
            ...(turn.style ? { style: turn.style } : {}),
          }],
        }
      : {}),
  }));
  const speechConfig = isDialogue
    ? { speakers: [{ speaker: 'A', voice: input.voice }, { speaker: 'B', voice: secondVoice }] }
    : [{ voice: turns[0].speaker === 'B' ? secondVoice : input.voice }];

  return {
    model: input.engine,
    store: false,
    input: [{ type: 'user_input' as const, content }],
    response_format: { type: 'audio' as const, mime_type: 'audio/wav' as const },
    generation_config: { speech_config: speechConfig },
  };
}

export function readGemini38OutputAudio(response: unknown): string {
  const data = response as {
    output_audio?: { data?: unknown };
    outputAudio?: { data?: unknown };
    steps?: Array<{ type?: string; content?: Array<{ type?: string; data?: unknown }> }>;
    error?: { message?: string };
  } | null;
  const audioContent = data?.steps
    ?.filter((step) => step.type === 'model_output')
    .flatMap((step) => step.content ?? [])
    .filter((content) => content.type === 'audio' && typeof content.data === 'string')
    .pop();
  const encoded = [data?.output_audio?.data, data?.outputAudio?.data, audioContent?.data]
    .find((value): value is string => typeof value === 'string' && value.length > 0);
  if (typeof encoded !== 'string' || !encoded) {
    throw new Error(data?.error?.message || '音声データを取得できませんでした。');
  }
  return encoded;
}
