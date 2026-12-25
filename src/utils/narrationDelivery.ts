/**
 * @file narrationDelivery.ts
 * @description AIナレーションの「場面（全体）」と「原稿内の語り口調」を扱う純ロジック。
 *
 * 方針:
 * - 原稿は単一テキストのまま編集する（入力欄を分割しない）
 * - UI 上の語り口調は可視マーカー《語り口》…《/》で指定する
 * - TTS プロンプトは公式例に合わせる:
 *     Scene / Sample Context / [short-tag] 本文 [short-tag] 本文 ...
 *     タグは 1 語中心の英語（informative / bright / comical 等）。長文はタグに入れない
 * - キャプション生成など「読む本文」はマーカー除去後の平文を使う
 *
 * @see https://ai.google.dev/gemini-api/docs/speech-generation
 * @see https://aistudio.google.com/generate-speech
 */
import { CAPTION_HARD_BREAK } from './narrationCaptionPlan';
import { estimateMoraPerChar, type SpokenChar } from './narrationCaptionAlign';

/**
 * ナレーション全体の場面プリセット。
 * UI 用の日本語説明と、TTS 向け英語の Scene / Director's Notes を持つ。
 */
export const NARRATION_SCENE_PRESETS = [
  {
    id: 'none',
    label: '指定なし',
    scene: '',
    sampleContext: '',
    sceneEn: '',
    styleEn: '',
    pacingEn: '',
  },
  {
    id: 'studio',
    label: 'スタジオ解説',
    scene: '静かなスタジオ。',
    sampleContext:
      '操作方法を説明するe-learning調。落ち着いたペースで、分かりやすい間を取りながら話す。口調ははっきりしていて親しみやすい。',
    sceneEn:
      'A quiet corporate recording studio. Soft room tone, clear mic presence, instructional e-learning vibe.',
    styleEn:
      'Clear, friendly instructor. Articulate consonants, warm but professional. Easy to follow for learners.',
    pacingEn:
      'Measured pacing with short, natural pauses after key steps. Never rushed.',
  },
  {
    id: 'product',
    label: '商品紹介',
    scene: '商品紹介の撮影現場。',
    sampleContext:
      '親しみやすく商品やサービスを紹介する。明るく聞き取りやすいペース。口調はフレンドリーで分かりやすい。',
    sceneEn:
      'A bright product showcase set. Friendly commercial voiceover for a short product video.',
    styleEn:
      'Warm, inviting, and persuasive product host. Vocal smile; make features sound appealing without hard-sell shouting.',
    pacingEn:
      'Lively but clear mid-tempo. Slight lift on benefit phrases.',
  },
  {
    id: 'story',
    label: '物語調',
    scene: '物語を語る静かな空間。',
    sampleContext:
      '物語を語るように情景が伝わる話し方。緩急をつけ、聞き手が映像を思い浮かべられるトーン。',
    sceneEn:
      'A quiet storytelling space. Intimate narration as if painting a scene for the listener.',
    styleEn:
      'Storyteller energy. Evocative, cinematic, with gentle dynamic variation so imagery comes through.',
    pacingEn:
      'Flexible pacing: slower on imagery, a touch faster on action beats. Natural breath pauses.',
  },
  {
    id: 'news',
    label: 'ニュース調',
    scene: 'ニューススタジオ。',
    sampleContext:
      'ニュース番組のように落ち着いて正確に伝える。測定されたペースと明瞭な発音。権威がありつつアクセスしやすい口調。',
    sceneEn:
      'A TV news studio. Authoritative broadcast desk, clean and professional delivery.',
    styleEn:
      'Broadcast news anchor: composed, precise, credible, still accessible—not stiff.',
    pacingEn:
      'Steady measured news pacing. Even rhythm, crisp articulation, minimal filler.',
  },
] as const;

export type NarrationScenePresetId = (typeof NARRATION_SCENE_PRESETS)[number]['id'];

/** 保存用: Scene + Sample Context */
export interface NarrationSceneSetting {
  scene: string;
  sampleContext: string;
}

/**
 * 区間ごとの語り口調プリセット（少数）。
 * - label: UI / 原稿マーカー用（日本語）
 * - tag: TTS 用の短い英語 audio tag（公式例どおり 1 語中心）
 *
 * 公式例:
 *   [informative] Welcome... [instruction] In this section... [reminder] Before we begin...
 * 長文の演技指示はタグに書かず、Scene / Sample Context 側へ載せる。
 */
export const NARRATION_TONE_PRESETS = [
  { id: 'emphasize', label: '強調して', tag: 'emphasize' },
  { id: 'emotional', label: '感情込めて', tag: 'passionate' },
  { id: 'whisper', label: 'ささやき', tag: 'whispers' },
  { id: 'fast', label: '早口で', tag: 'fast' },
  { id: 'slow', label: 'ゆっくり', tag: 'slow' },
] as const;

export type NarrationTonePresetId = (typeof NARRATION_TONE_PRESETS)[number]['id'];

/**
 * Gemini 3.8 TTS 公式インライン瞬間タグ（カーソル位置へワンタップ挿入）。
 * 範囲マーカー《…》《/》と明確に区別するため、原稿上では【…】表記を使い、
 * TTS 送信時に公式の英語 <...> タグへ変換、キャプション生成時は自動除去する。
 */
export const NARRATION_INLINE_EVENT_PRESETS = [
  { id: 'short-pause', label: '少し間', marker: '【少し間】', tag: '<short pause>' },
  { id: 'long-pause', label: '長めの間', marker: '【長めの間】', tag: '<long pause>' },
  { id: 'sigh', label: 'ため息', marker: '【ため息】', tag: '<sigh>' },
  { id: 'laugh', label: '笑い', marker: '【笑い】', tag: '<laugh>' },
] as const;

export type NarrationInlineEventGroup = '息づかい・驚き' | '笑い・しぐさ' | '感情';

export interface NarrationExtraInlineEventPreset {
  id: string;
  label: string;
  marker: string;
  tag: string;
  group: NarrationInlineEventGroup;
}

/** 「その他」メニューからワンタップ挿入できる追加の公式インラインタグ */
export const NARRATION_EXTRA_INLINE_EVENT_PRESETS: ReadonlyArray<NarrationExtraInlineEventPreset> = [
  // 息づかい・驚き
  { id: 'breath', label: 'ひと呼吸', marker: '【ひと呼吸】', tag: '<breath>', group: '息づかい・驚き' },
  { id: 'heavy-breath', label: '深呼吸', marker: '【深呼吸】', tag: '<heavy breath>', group: '息づかい・驚き' },
  { id: 'gasp', label: 'ハッと驚く', marker: '【ハッと驚く】', tag: '<gasp>', group: '息づかい・驚き' },
  { id: 'phew', label: 'ホッと一息', marker: '【ホッと一息】', tag: '<phew>', group: '息づかい・驚き' },
  { id: 'yawn', label: 'あくび', marker: '【あくび】', tag: '<yawn>', group: '息づかい・驚き' },
  { id: 'pant', label: '息切れ', marker: '【息切れ】', tag: '<pant>', group: '息づかい・驚き' },
  // 笑い・しぐさ
  { id: 'chuckle', label: 'くすっと笑い', marker: '【くすっと笑い】', tag: '<chuckle>', group: '笑い・しぐさ' },
  { id: 'giggle', label: 'くすくす笑い', marker: '【くすくす笑い】', tag: '<giggle>', group: '笑い・しぐさ' },
  { id: 'cough', label: '咳払い', marker: '【咳払い】', tag: '<cough>', group: '笑い・しぐさ' },
  { id: 'throat-clearing', label: 'えへん', marker: '【えへん】', tag: '<throat-clearing>', group: '笑い・しぐさ' },
  { id: 'sneeze', label: 'くしゃみ', marker: '【くしゃみ】', tag: '<sneeze>', group: '笑い・しぐさ' },
  { id: 'tsk', label: '舌打ち', marker: '【舌打ち】', tag: '<tsk>', group: '笑い・しぐさ' },
  // 感情
  { id: 'cheer', label: '歓声', marker: '【歓声】', tag: '<cheer>', group: '感情' },
  { id: 'sob', label: 'すすり泣き', marker: '【すすり泣き】', tag: '<sob>', group: '感情' },
  { id: 'groan', label: 'うめき', marker: '【うめき】', tag: '<groan>', group: '感情' },
];

export const ALL_NARRATION_INLINE_EVENT_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  marker: string;
  tag: string;
}> = [
  ...NARRATION_INLINE_EVENT_PRESETS,
  ...NARRATION_EXTRA_INLINE_EVENT_PRESETS,
];

export type NarrationInlineEventPresetId = (typeof NARRATION_INLINE_EVENT_PRESETS)[number]['id'];

const INLINE_EVENT_JA_LABELS_PATTERN = ALL_NARRATION_INLINE_EVENT_PRESETS
  .map((preset) => preset.marker.replace(/^【|】$/g, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');

/** 原稿内の【少し間】等の瞬間タグ（および公式英語 <...> 瞬間タグ全般）を検出する正規表現 */
const INLINE_EVENT_JA_RE = new RegExp(`【(${INLINE_EVENT_JA_LABELS_PATTERN})】`, 'g');
const INLINE_EVENT_EN_RE = /<(?:short pause|long pause|argh|breath|heavy breath|exhales|cackle|cheer|chuckle|chuckles|cough|cry|gasp|giggle|groan|growl|laugh|laughter|moan|pant|pff|phew|shout|shriek|sigh|sighs|sneeze|snicker|snort|sob|throat-clearing|tsk|whimper|whispers|whispering|yawn)>/gi;

/** 過去のプリセット互換テーブル */
const LEGACY_TONE_PRESETS: ReadonlyArray<{ id: string; label: string; tag: string }> = [
  { id: 'bright', label: '明るく', tag: 'bright' },
  { id: 'calm', label: '落ち着いて', tag: 'calm' },
  { id: 'clear', label: 'はっきり', tag: 'clear' },
  { id: 'soft', label: 'やわらかく', tag: 'soft' },
  { id: 'emphasize', label: '強調して', tag: 'emphasize' },
];

/** ボタンで付けた語り口調（旧プリセットを含む）か。false なら利用者の自由入力 */
export function isNarrationTonePresetLabel(label: string): boolean {
  return [...NARRATION_TONE_PRESETS, ...LEGACY_TONE_PRESETS].some((preset) => preset.label === label);
}

/** 閉じマーカー */
export const DELIVERY_CLOSE_MARKER = '《/》';

/** 開きマーカーの正規表現。《明るく》または旧《:自由入力》 */
const OPEN_MARKER_RE = /《([^》]+)》/g;

/**
 * 日本語の自由入力語り口 → 短い英語 audio tag。
 * 公式: 非英語原稿でも英語タグ推奨。タグは 1 語中心（informative / instruction 等）。
 */
const JA_TONE_TO_ENGLISH: ReadonlyArray<{ pattern: RegExp; tag: string }> = [
  { pattern: /コミカル|滑稽|おどけ|ふざけ|冗談|ユーモア|ギャグ|お笑い/, tag: 'comical' },
  { pattern: /ささや|囁|ウィスパー|ひそひそ|内緒|秘密|こっそり/, tag: 'whispers' },
  { pattern: /叫|シャウト|怒鳴|大声/, tag: 'shouting' },
  { pattern: /強調|力を込め|力強く|アピール/, tag: 'emphasize' },
  { pattern: /興奮|わくわく|ワクワク|テンション高|ハイテンション|胸躍/, tag: 'excited' },
  { pattern: /楽しく|楽しげ|陽気|にこやか|笑顔|ハッピー|cheer/, tag: 'cheerful' },
  { pattern: /明るく|明るい|元気|弾む|弾んだ/, tag: 'bright' },
  { pattern: /落ち着|穏やか|ゆったり|のんびり|リラックス|静か[くに]/, tag: 'calm' },
  { pattern: /やわらか|柔らか|優しく|やさしく|温かく|あたたかく|柔らかめ/, tag: 'soft' },
  { pattern: /はっきり|明瞭|クリア|くっきり|聞き取りやすく/, tag: 'clear' },
  { pattern: /真剣|シリアス|真面目|厳粛|重々しく/, tag: 'serious' },
  { pattern: /悲し|しんみり|切な|憂い/, tag: 'sad' },
  { pattern: /泣き|すすり泣/, tag: 'crying' },
  { pattern: /怒[っり]|イライラ|憤|むかつ/, tag: 'angry' },
  { pattern: /怖[いく]|ホラー|不気味|ゾッ|恐ろし/, tag: 'spooky' },
  { pattern: /早[くめ]|スピーディ|テンポよく|早口|急いで/, tag: 'fast' },
  { pattern: /遅[くめ]|ゆっくり|スロー/, tag: 'slow' },
  { pattern: /皮肉|サカスティック|からか|冷やか/, tag: 'sarcastic' },
  { pattern: /疲[れれ]|ダル|退屈|つまん|つまら/, tag: 'tired' },
  { pattern: /驚[きき]|びっくり|仰天|amazed/, tag: 'amazed' },
  { pattern: /笑[いい]|くすくす|クスクス/, tag: 'giggles' },
  { pattern: /ためらい|しぶしぶ|嫌々|気が進ま/, tag: 'reluctant' },
  { pattern: /パニック|慌て|あわて|焦[っり]/, tag: 'panicked' },
  { pattern: /悪戯|いたずら|ニヤリ/, tag: 'mischievous' },
  { pattern: /説明|解説|インストラクション/, tag: 'instruction' },
  { pattern: /注意|リマインド|お知らせ/, tag: 'reminder' },
  { pattern: /情報|インフォ|お伝え/, tag: 'informative' },
  { pattern: /緊迫|緊張|ピンチ|サスペンス/, tag: 'tense' },
  { pattern: /情熱|熱く|熱意|情熱的/, tag: 'passionate' },
  { pattern: /冷静|クール|淡々/, tag: 'cool' },
];

export interface DeliverySegment {
  /** 読み上げる本文（マーカーなし） */
  text: string;
  /**
   * TTS 用の英語 audio tag（例: excitedly / whispers）。
   * null ならタグなし。
   */
  toneTag: string | null;
  /** UI 表示用ラベル（プリセット名 or 自由入力） */
  toneLabel: string | null;
  /** 原稿上の開始オフセット（マーカー含む区間の先頭） */
  rangeStart: number;
  /** 原稿上の終了オフセット（排他） */
  rangeEnd: number;
  /** 本文だけの開始オフセット（マーカー直後） */
  contentStart: number;
  /** 本文だけの終了オフセット（閉じマーカー直前、未閉じなら末尾） */
  contentEnd: number;
}

export interface WrapToneResult {
  text: string;
  /** 操作後にキャレットを置く位置 */
  caret: number;
}

const clampRange = (start: number, end: number, length: number) => {
  const a = Math.max(0, Math.min(length, Math.min(start, end)));
  const b = Math.max(0, Math.min(length, Math.max(start, end)));
  return { start: a, end: b };
};

/** マーカー本文から先頭の旧互換コロンを除去 */
export function stripLegacyCustomPrefix(body: string): string {
  const raw = body.trim();
  if (raw.startsWith(':')) {
    return raw.slice(1).trim() || raw;
  }
  return raw;
}

/** プリセットラベル or 自由入力から開きマーカー文字列を作る（コロンは付けない） */
export function buildOpenMarker(toneLabel: string): string {
  const label = toneLabel.trim();
  if (!label) return '';
  // 中に》や改行が来ないよう除去。カスタムもプリセットも同じ《…》形式
  const safe = label.replace(/[》\n\r]/g, '').trim();
  if (!safe) return '';
  return `《${safe}》`;
}

/**
 * 自由入力・日本語ラベルを短い英語 audio tag へ変換する。
 * 公式: non-English transcript でも English tags。タグは短く（informative 等）。
 */
export function toEnglishAudioTag(label: string): string {
  const raw = stripLegacyCustomPrefix(label).trim();
  if (!raw) return 'style';

  // 既に英語中心なら短いトークンへ
  if (isMostlyAscii(raw)) {
    return sanitizeTtsTag(raw);
  }

  // キーワード対応（先勝ち・1 語のみ）
  for (const entry of JA_TONE_TO_ENGLISH) {
    if (entry.pattern.test(raw)) {
      return entry.tag;
    }
  }

  // 未知の日本語は汎用タグ（長文をタグに埋め込まない）
  return 'expressive';
}

function isMostlyAscii(value: string): boolean {
  const ascii = value.replace(/[^A-Za-z0-9]/g, '');
  const letters = value.replace(/[^A-Za-z0-9\u3040-\u30ff\u3400-\u9fff]/g, '');
  if (!letters) return true;
  return ascii.length / Math.max(1, letters.length) >= 0.6;
}

/**
 * マーカー内の表記から TTS タグを解決。
 * プリセット・自由入力とも短い英語 tag。旧《:カスタム》も読み取り互換。
 */
export function resolveToneTagFromMarkerBody(body: string): {
  label: string;
  tag: string;
} {
  const raw = stripLegacyCustomPrefix(body);
  if (!raw) {
    return { label: body.trim() || 'style', tag: 'style' };
  }

  const preset = NARRATION_TONE_PRESETS.find(
    (p) => p.label === raw || p.tag === raw || p.id === raw,
  ) || LEGACY_TONE_PRESETS.find(
    (p) => p.label === raw || p.tag === raw || p.id === raw,
  );
  if (preset) {
    return { label: preset.label, tag: preset.tag };
  }

  return { label: raw, tag: toEnglishAudioTag(raw) };
}

/**
 * TTS 角括弧タグ用に短いトークンへ寄せる。
 * 公式例: [informative] / [instruction] / [whispers] / [excited]
 * 長文の演技指示はタグに入れない（Sample Context 側へ）。
 */
export function sanitizeTtsTag(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return 'style';

  let cleaned = trimmed
    .replace(/[\[\]《》]/g, '')
    .replace(/[\n\r\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.startsWith(':')) {
    cleaned = cleaned.slice(1).trim();
  }
  if (!cleaned) return 'style';

  // 英単語中心なら先頭 1〜2 語（公式の短いタグ）
  const asciiWords = cleaned
    .toLowerCase()
    .replace(/[^a-z0-9\s\-_]/g, ' ')
    .trim()
    .split(/[\s_\-]+/)
    .filter(Boolean);
  if (asciiWords.length > 0) {
    return asciiWords.slice(0, 2).join('-').slice(0, 32);
  }

  return cleaned.slice(0, 24);
}

/**
 * 原稿内の語り口調マーカーを解析する。
 * ネストはサポートしない（後勝ちで閉じる）。
 */
export function parseDeliveryMarkup(script: string): DeliverySegment[] {
  const source = script ?? '';
  const segments: DeliverySegment[] = [];
  let lastIndex = 0;
  let pending: {
    label: string;
    tag: string;
    openStart: number;
    contentStart: number;
  } | null = null;

  OPEN_MARKER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = OPEN_MARKER_RE.exec(source)) !== null) {
    const full = match[0];
    const body = match[1] ?? '';
    const matchStart = match.index;
    const matchEnd = matchStart + full.length;

    // 閉じマーカー
    if (full === DELIVERY_CLOSE_MARKER || body === '/') {
      if (pending) {
        const inner = source.slice(pending.contentStart, matchStart);
        if (inner.length > 0) {
          segments.push({
            text: inner,
            toneTag: pending.tag,
            toneLabel: pending.label,
            rangeStart: pending.openStart,
            rangeEnd: matchEnd,
            contentStart: pending.contentStart,
            contentEnd: matchStart,
          });
        }
        pending = null;
      }
      lastIndex = matchEnd;
      continue;
    }

    // 開きマーカーの前の平文
    if (matchStart > lastIndex) {
      const plain = source.slice(lastIndex, matchStart);
      if (plain.length > 0) {
        if (pending) {
          // 未閉じのまま次の開きに当たった場合は、ここまでを pending トーンとして確定
          segments.push({
            text: plain,
            toneTag: pending.tag,
            toneLabel: pending.label,
            rangeStart: pending.openStart,
            rangeEnd: matchStart,
            contentStart: pending.contentStart,
            contentEnd: matchStart,
          });
          pending = null;
        } else {
          segments.push({
            text: plain,
            toneTag: null,
            toneLabel: null,
            rangeStart: lastIndex,
            rangeEnd: matchStart,
            contentStart: lastIndex,
            contentEnd: matchStart,
          });
        }
      }
    }

    const resolved = resolveToneTagFromMarkerBody(body);
    pending = {
      label: resolved.label,
      tag: resolved.tag,
      openStart: matchStart,
      contentStart: matchEnd,
    };
    lastIndex = matchEnd;
  }

  if (lastIndex < source.length) {
    const rest = source.slice(lastIndex);
    if (rest.length > 0) {
      if (pending) {
        segments.push({
          text: rest,
          toneTag: pending.tag,
          toneLabel: pending.label,
          rangeStart: pending.openStart,
          rangeEnd: source.length,
          contentStart: pending.contentStart,
          contentEnd: source.length,
        });
      } else {
        segments.push({
          text: rest,
          toneTag: null,
          toneLabel: null,
          rangeStart: lastIndex,
          rangeEnd: source.length,
          contentStart: lastIndex,
          contentEnd: source.length,
        });
      }
    }
  }

  return segments.filter((s) => s.text.length > 0);
}

/** 瞬間タグ（【少し間】等および英語 <short pause> 等）を除去した平文を返す */
export function stripInlineEventMarkers(text: string): string {
  return (text ?? '')
    .replace(INLINE_EVENT_JA_RE, '')
    .replace(INLINE_EVENT_EN_RE, '');
}

/** 原稿内の日本語瞬間タグ【少し間】等を Gemini 3.8 TTS 公式英語インラインタグ <short pause> 等へ変換する */
export function convertInlineEventMarkersToTtsTags(text: string): string {
  const source = text ?? '';
  if (!source) return '';
  let converted = source;
  for (const preset of ALL_NARRATION_INLINE_EVENT_PRESETS) {
    if (converted.includes(preset.marker)) {
      converted = converted.split(preset.marker).join(` ${preset.tag} `);
    }
  }
  return converted.replace(/[ \t]{2,}/g, ' ');
}

/** カーソル位置（範囲選択中なら選択末尾）へ瞬間タグを挿入する */
export function insertInlineEventMarker(
  script: string,
  selectionStart: number,
  selectionEnd: number,
  marker: string,
): WrapToneResult {
  const source = script ?? '';
  const { end } = clampRange(selectionStart, selectionEnd, source.length);
  if (!marker) return { text: source, caret: end };
  const next = source.slice(0, end) + marker + source.slice(end);
  return { text: next, caret: end + marker.length };
}

/** 原稿内で使用されている瞬間タグのラベル一覧（重複除去・出現順） */
export function listAppliedInlineEventLabels(script: string): string[] {
  const source = script ?? '';
  const seen = new Set<string>();
  const labels: string[] = [];
  INLINE_EVENT_JA_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_EVENT_JA_RE.exec(source)) !== null) {
    const label = match[1];
    if (label && !seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  return labels;
}

/** 語り口調マーカー《…》《/》だけを外す（間・読み方・話者の印は残す） */
function stripToneMarkers(script: string): string {
  return parseDeliveryMarkup(script)
    .map((s) => s.text)
    .join('');
}

/** 語り口調・瞬間タグ・読み方・話者の印をすべて除いた平文（キャプション生成・表示用） */
export function stripDeliveryMarkers(script: string): string {
  return stripReadingMarkers(stripSpeakerMarkers(stripInlineEventMarkers(stripToneMarkers(script))));
}

/** 聞き比べ画面で読む原稿。演出の印は外し、話す人は「A：」、指定した読みは（ ）で見せる */
export function buildScriptReviewText(script: string, isDialogue: boolean): string {
  const withoutEvents = stripInlineEventMarkers(stripToneMarkers(script));
  const withSpeakers = isDialogue
    ? withoutEvents.replace(SPEAKER_MARKER_RE, (_match, speaker: string, offset: number, whole: string) => (
      `${offset > 0 && whole[offset - 1] !== '\n' ? '\n' : ''}${speaker}：`
    ))
    : stripSpeakerMarkers(withoutEvents);
  return withSpeakers.replace(READING_MARKER_RE, '$1（$2）').trim();
}

/** 笑い・ため息などの音が、読む長さの何拍ぶんに当たるか（間だけの印は 0） */
const SOUND_EVENT_MORA = 3;

/**
 * キャプション作成用に、原稿を読み上げる順の文字と拍数へ直す。
 * 話す人が変わる所と【少し間】などの印の所では、必ずカードを分ける。
 * 読み方を指定した言葉は、文字は元のまま、長さは指定した読みで数える。
 */
export function buildSpokenChars(script: string): SpokenChar[] {
  const source = stripToneMarkers(script ?? '').replace(SPEAKER_MARKER_RE, CAPTION_HARD_BREAK);
  const markers = new RegExp(`${INLINE_EVENT_JA_RE.source}|${INLINE_EVENT_EN_RE.source}|${READING_MARKER_RE.source}`, 'gi');
  const spoken: SpokenChar[] = [];
  const pushText = (text: string) => {
    const mora = estimateMoraPerChar(text);
    Array.from(text).forEach((char, index) => spoken.push({ char, mora: mora[index] }));
  };
  let cursor = 0;
  for (const match of source.matchAll(markers)) {
    pushText(source.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    const [, , word, reading] = match;
    if (!word) {
      spoken.push({ char: CAPTION_HARD_BREAK, mora: /間】|pause/i.test(match[0]) ? 0 : SOUND_EVENT_MORA });
      continue;
    }
    const letters = Array.from(word);
    const mora = estimateMoraPerChar(reading).reduce((sum, value) => sum + value, 0) / letters.length;
    letters.forEach((char) => spoken.push({ char, mora }));
  }
  pushText(source.slice(cursor));
  return spoken;
}

// ---- 読み方の指定 ［清水寺｜きよみずでら］ ----
// 原稿の中に「元の言葉」と「読み」を並べて書く。音声生成には読みだけ、キャプションには元の言葉だけを使う。
// 保存項目を増やさず、分割・複製・再編集でも原稿と一緒に残る。

export interface NarrationReading {
  word: string;
  reading: string;
}

const READING_MARKER_RE = /［([^［］｜]+)｜([^［］｜]+)］/g;
/** 読み方を付ける対象から外す、既存の印（語り口調・瞬間タグ・話者・読み方） */
const ANY_MARKER_SPLIT_RE = /(《[^》]*》|【[^】]*】|［[^［］｜]+｜[^［］｜]+］)/;

/** 言葉・読みに使えない記号（印と区別できなくなるもの）を除く */
export function sanitizeReadingText(value: string): string {
  return value.replace(/[［］｜《》【】\r\n]/g, '').trim();
}

/** 読み方の印を元の言葉へ戻す */
export function stripReadingMarkers(text: string): string {
  return (text ?? '').replace(READING_MARKER_RE, '$1');
}

/** 読み方の印を読みへ置き換える（音声生成用） */
export function convertReadingMarkersToSpeech(text: string): string {
  return (text ?? '').replace(READING_MARKER_RE, '$2');
}

/** 原稿で指定済みの読み方（重複除去・出現順） */
export function listNarrationReadings(script: string): NarrationReading[] {
  const seen = new Set<string>();
  const readings: NarrationReading[] = [];
  for (const match of (script ?? '').matchAll(READING_MARKER_RE)) {
    if (seen.has(match[0])) continue;
    seen.add(match[0]);
    readings.push({ word: match[1], reading: match[2] });
  }
  return readings;
}

/** 原稿の中の同じ言葉すべてに読み方を付ける。すでに付いている同じ言葉は新しい読みへ直す */
export function applyNarrationReading(
  script: string,
  word: string,
  reading: string,
): { text: string; count: number } {
  const source = script ?? '';
  const safeWord = sanitizeReadingText(word);
  const safeReading = sanitizeReadingText(reading);
  if (!safeWord || !safeReading) return { text: source, count: 0 };
  const marker = `［${safeWord}｜${safeReading}］`;
  let count = 0;
  const text = source
    .split(ANY_MARKER_SPLIT_RE)
    .map((part) => {
      if (part.startsWith(`［${safeWord}｜`)) {
        count += 1;
        return marker;
      }
      if (ANY_MARKER_SPLIT_RE.test(part)) return part;
      const pieces = part.split(safeWord);
      count += pieces.length - 1;
      return pieces.join(marker);
    })
    .join('');
  return { text, count };
}

/** 指定した読み方を外して元の言葉へ戻す */
export function removeNarrationReading(script: string, target: NarrationReading): string {
  return (script ?? '').split(`［${target.word}｜${target.reading}］`).join(target.word);
}

/** まだ読み方が付いていない所に、その言葉があるか */
export function hasUnmarkedWord(script: string, word: string): boolean {
  if (!word) return false;
  return (script ?? '')
    .split(ANY_MARKER_SPLIT_RE)
    .some((part) => !ANY_MARKER_SPLIT_RE.test(part) && part.includes(word));
}

// ---- 2人の掛け合い 【A】【B】 ----
// 1 行 = 1 人のセリフ。行頭の【A】【B】で話す人を決める。印のない行は前の人が続けて話す（最初は A）。

export type NarrationSpeaker = 'A' | 'B';

const SPEAKER_MARKER_RE = /【([AB])】[ \t\u3000]*/g;
/** 手入力・貼り付け・AI の出力で使われやすい書き方（「A：」「[A]」「Ａ：」等。行頭だけ） */
const LOOSE_SPEAKER_RE =
  /^[ \t\u3000]*(?:【[ \t\u3000]*([ABabＡＢ])[ \t\u3000]*】|\[[ \t\u3000]*([ABabＡＢ])[ \t\u3000]*\]|([ABabＡＢ])[ \t\u3000]*(?=[：:]))[ \t\u3000]*[：:]?[ \t\u3000]*/gm;

/** 話者の印を外す。行の途中で話す人が変わるときは改行で分ける */
export function stripSpeakerMarkers(text: string): string {
  return (text ?? '').replace(SPEAKER_MARKER_RE, (_match, _speaker, offset: number, whole: string) => (
    offset > 0 && whole[offset - 1] !== '\n' ? '\n' : ''
  ));
}

/** 「A：」「[B]」などの書き方を【A】【B】へそろえる */
export function normalizeSpeakerMarkers(script: string): string {
  return (script ?? '').replace(LOOSE_SPEAKER_RE, (_match, a?: string, b?: string, c?: string) => {
    const speaker = (a ?? b ?? c ?? 'A').normalize('NFKC').toUpperCase();
    return `【${speaker}】`;
  });
}

/** 話者の印で文を分ける。印より前は current の人のセリフ */
export function splitTextBySpeaker(
  text: string,
  current: NarrationSpeaker,
): Array<{ speaker: NarrationSpeaker; text: string }> {
  const pieces: Array<{ speaker: NarrationSpeaker; text: string }> = [];
  let speaker = current;
  let lastIndex = 0;
  for (const match of text.matchAll(SPEAKER_MARKER_RE)) {
    if (match.index > lastIndex) pieces.push({ speaker, text: text.slice(lastIndex, match.index) });
    speaker = match[1] as NarrationSpeaker;
    lastIndex = match.index + match[0].length;
  }
  // 最後の印の後ろは、空でも「ここから話す人」を次の区間へ伝えるために返す
  pieces.push({ speaker, text: text.slice(lastIndex) });
  return pieces;
}

/** A と B の両方に、読む言葉のあるセリフがあるか（「A：」などの書き方も数える） */
export function hasBothSpeakers(script: string): boolean {
  const text = stripInlineEventMarkers(stripToneMarkers(normalizeSpeakerMarkers(script)));
  const used = new Set(
    splitTextBySpeaker(text, 'A').filter((piece) => piece.text.trim()).map((piece) => piece.speaker),
  );
  return used.size === 2;
}

function setSpeakerOfLine(line: string, speaker: NarrationSpeaker): string {
  // 語り口調の開きマーカーの後ろに付いた話者の印も外してから、行頭へ付け直す
  return `【${speaker}】${line.replace(/^[ \t\u3000]*((?:《[^》]*》)*)【[AB]】[ \t\u3000]*/, '$1')}`;
}

/** カーソルのある行（選択中はそのすべての行）を、指定した人のセリフにする */
export function setLineSpeaker(
  script: string,
  selectionStart: number,
  selectionEnd: number,
  speaker: NarrationSpeaker,
): WrapToneResult {
  // 「A：」などで書いた行もそろえてから付け直す（カーソル位置は、そろえた後の位置へ読み替える）
  const raw = script ?? '';
  const source = normalizeSpeakerMarkers(raw);
  const rawRange = clampRange(selectionStart, selectionEnd, raw.length);
  const { start, end } = clampRange(
    normalizeSpeakerMarkers(raw.slice(0, rawRange.start)).length,
    normalizeSpeakerMarkers(raw.slice(0, rawRange.end)).length,
    source.length,
  );
  // 行末の改行まで選んだときに、次の行を巻き込まない
  const lastChar = end > start && source[end - 1] === '\n' ? end - 1 : end;
  const blockStart = source.lastIndexOf('\n', start - 1) + 1;
  const nextBreak = source.indexOf('\n', lastChar);
  const blockEnd = nextBreak < 0 ? source.length : nextBreak;
  const lines = source.slice(blockStart, blockEnd).split('\n');
  const block = lines
    .map((line) => (line.trim() || lines.length === 1 ? setSpeakerOfLine(line, speaker) : line))
    .join('\n');
  return {
    text: source.slice(0, blockStart) + block + source.slice(blockEnd),
    caret: blockStart + Math.max(3, block.length - (blockEnd - lastChar)),
  };
}

/** 1 行ずつ（1 行だけなら 1 文ずつ）、A と B を交互に割り当てる */
export function alternateLineSpeakers(script: string): string {
  const lines = stripSpeakerMarkers(normalizeSpeakerMarkers(script)).split('\n').map((line) => line.trim()).filter(Boolean);
  const turns = lines.length === 1
    ? (lines[0].match(/[^。！？!?]+(?:[。！？!?]+[」』）)]*)?|[。！？!?]+/gu) ?? lines)
    : lines;
  return turns
    .map((line, index) => setSpeakerOfLine(line.trim(), index % 2 === 0 ? 'A' : 'B'))
    .join('\n');
}

/** 適用中の語り口調ラベル一覧（重複除去・出現順） */
export function listAppliedToneLabels(script: string): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const seg of parseDeliveryMarkup(script)) {
    if (!seg.toneLabel) continue;
    if (seen.has(seg.toneLabel)) continue;
    seen.add(seg.toneLabel);
    labels.push(seg.toneLabel);
  }
  return labels;
}

/**
 * 選択（またはキャレット）が触れている語り口調つき区間の [rangeStart, rangeEnd) を求める。
 * なければ null。
 */
export function findTouchedMarkedRange(
  script: string,
  selectionStart: number,
  selectionEnd: number,
): { start: number; end: number } | null {
  const source = script ?? '';
  const { start, end } = clampRange(selectionStart, selectionEnd, source.length);
  const marked = parseDeliveryMarkup(source).filter((s) => s.toneTag != null);
  if (marked.length === 0) return null;

  // 触れている（重なる）区間をすべて包含する範囲
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const seg of marked) {
    const overlaps =
      start === end
        ? start > seg.rangeStart && start < seg.rangeEnd // キャレットは区間内
        : start < seg.rangeEnd && end > seg.rangeStart;
    if (overlaps) {
      min = Math.min(min, seg.rangeStart);
      max = Math.max(max, seg.rangeEnd);
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) return null;
  return { start: min, end: max };
}

/** 選択の端が ［言葉｜読み］ の途中にあるとき、印を壊さないよう印の外側まで広げる */
function expandOverReadingMarkers(source: string, start: number, end: number): { start: number; end: number } {
  let nextStart = start;
  let nextEnd = end;
  for (const match of source.matchAll(READING_MARKER_RE)) {
    const markerEnd = match.index + match[0].length;
    if (nextStart > match.index && nextStart < markerEnd) nextStart = match.index;
    if (nextEnd > match.index && nextEnd < markerEnd) nextEnd = markerEnd;
  }
  return { start: nextStart, end: nextEnd };
}

/**
 * 選択範囲へ語り口調マーカーを付ける。
 * 範囲が空なら変更なし。既存の《…》《/》を含む範囲は一度平文化してから包む。
 */
export function wrapRangeWithTone(
  script: string,
  selectionStart: number,
  selectionEnd: number,
  toneLabel: string,
): WrapToneResult {
  const source = script ?? '';
  const range = clampRange(selectionStart, selectionEnd, source.length);
  if (range.start === range.end) {
    return { text: source, caret: range.end };
  }
  const { start, end } = expandOverReadingMarkers(source, range.start, range.end);

  const open = buildOpenMarker(toneLabel);
  if (!open) {
    return { text: source, caret: end };
  }

  const selected = source.slice(start, end);
  // 選択内の語り口調は外してから包む（二重マーカー防止）。間・読み方・話者の印は残す
  const plainSelected = stripToneMarkers(selected);
  if (!stripDeliveryMarkers(plainSelected).trim()) {
    return { text: source, caret: end };
  }

  const next =
    source.slice(0, start) + open + plainSelected + DELIVERY_CLOSE_MARKER + source.slice(end);
  const caret = start + open.length + plainSelected.length + DELIVERY_CLOSE_MARKER.length;
  return { text: next, caret };
}

/**
 * 選択範囲（またはキャレット位置の語り口調区間）からマーカーを外す。
 * - 範囲選択: 選択と重なる語り口調区間をまとめて外す。重なりがなければ選択内のマーカーのみ除去
 * - キャレットのみ: その位置を含む語り口調区間を外す。無ければ変更なし
 */
export function unwrapRangeTone(
  script: string,
  selectionStart: number,
  selectionEnd: number,
): WrapToneResult {
  const source = script ?? '';
  const { start, end } = clampRange(selectionStart, selectionEnd, source.length);
  const touched = findTouchedMarkedRange(source, start, end);

  if (touched) {
    const plain = clearAllDeliveryMarkers(source.slice(touched.start, touched.end));
    const next = source.slice(0, touched.start) + plain + source.slice(touched.end);
    return { text: next, caret: touched.start + plain.length };
  }

  if (start === end) {
    return { text: source, caret: start };
  }

  const selected = source.slice(start, end);
  const plainSelected = clearAllDeliveryMarkers(selected);
  if (plainSelected === selected) {
    return { text: source, caret: end };
  }
  const next = source.slice(0, start) + plainSelected + source.slice(end);
  return { text: next, caret: start + plainSelected.length };
}

/** 語り口調マーカーと瞬間タグをすべて外す（読み方と話者の印は演出ではないので残す） */
export function clearAllDeliveryMarkers(script: string): string {
  return stripInlineEventMarkers(stripToneMarkers(script));
}

/**
 * 公式例どおりの短い [tag] 本文をインラインで組み立てる。
 *
 * 例（公式）:
 *   [informative] Welcome to Module Three... [instruction] In this section...
 */
export function buildTaggedNarrationBody(script: string): string {
  const segments = parseDeliveryMarkup(script);
  let body = '';
  for (const seg of segments) {
    const text = seg.text;
    if (!text) continue;
    if (seg.toneTag) {
      if (body.length > 0 && !/\s$/.test(body)) {
        body += ' ';
      }
      body += `[${seg.toneTag}] ${text.replace(/^\s+/, '')}`;
    } else {
      body += text;
    }
  }
  return body.trim();
}

/** 場面設定を保存用文字列へ（JSON。旧プレーン文は decode 側で互換） */
export function encodeSceneSetting(setting: NarrationSceneSetting): string {
  const scene = (setting.scene ?? '').trim();
  const sampleContext = (setting.sampleContext ?? '').trim();
  if (!scene && !sampleContext) return '';
  return JSON.stringify({ scene, sampleContext });
}

/**
 * 保存文字列を Scene / Sample Context に戻す。
 * - JSON: { scene, sampleContext }
 * - 旧プレーン文: 全体を Sample Context として扱う
 */
export function decodeSceneSetting(raw: string | null | undefined): NarrationSceneSetting {
  const text = (raw ?? '').trim();
  if (!text) return { scene: '', sampleContext: '' };
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as { scene?: unknown; sampleContext?: unknown; value?: unknown };
      if (parsed && typeof parsed === 'object') {
        const scene = typeof parsed.scene === 'string' ? parsed.scene.trim() : '';
        const sampleContext =
          typeof parsed.sampleContext === 'string'
            ? parsed.sampleContext.trim()
            : typeof parsed.value === 'string'
              ? parsed.value.trim()
              : '';
        if (scene || sampleContext) {
          return { scene, sampleContext };
        }
      }
    } catch {
      // fall through to plain text
    }
  }
  return { scene: '', sampleContext: text };
}

/** プリセット or カスタム入力から保存用文字列を作る */
export function resolveSceneSetting(
  presetId: NarrationScenePresetId | 'custom' | string,
  customScene: string,
  customSampleContext: string,
): string {
  if (presetId === 'custom') {
    return encodeSceneSetting({
      scene: customScene.trim(),
      sampleContext: customSampleContext.trim(),
    });
  }
  const preset = NARRATION_SCENE_PRESETS.find((p) => p.id === presetId);
  if (!preset || preset.id === 'none') {
    return '';
  }
  return encodeSceneSetting({
    scene: preset.scene,
    sampleContext: preset.sampleContext,
  });
}

/** 保存値からプリセット id を推定 */
export function matchScenePresetId(raw: string): NarrationScenePresetId | 'custom' {
  const setting = decodeSceneSetting(raw);
  if (!setting.scene && !setting.sampleContext) return 'none';
  const preset = NARRATION_SCENE_PRESETS.find(
    (p) =>
      p.id !== 'none' &&
      p.scene === setting.scene &&
      p.sampleContext === setting.sampleContext,
  );
  if (preset) return preset.id;
  // 旧 value 文字列との一致も見る
  const legacy = NARRATION_SCENE_PRESETS.find(
    (p) => p.id !== 'none' && p.sampleContext === setting.sampleContext && !setting.scene,
  );
  if (legacy) return legacy.id;
  return 'custom';
}

/**
 * 既知プリセットは短い英語の Scene / Sample Context を使う（公式 corporate studio 例に近い粒度）。
 * カスタムはユーザー入力をそのまま載せる。
 */
function resolveSceneAndSampleContext(setting: NarrationSceneSetting): {
  sceneLine: string;
  sampleContextLine: string;
} {
  const preset = NARRATION_SCENE_PRESETS.find(
    (p) =>
      p.id !== 'none' &&
      p.scene === setting.scene &&
      p.sampleContext === setting.sampleContext,
  );

  if (preset && preset.id !== 'none') {
    const styleBits = [preset.styleEn, preset.pacingEn].filter(Boolean).join(' ');
    return {
      sceneLine: preset.sceneEn || setting.scene,
      sampleContextLine: styleBits || setting.sampleContext,
    };
  }

  return {
    sceneLine: setting.scene,
    sampleContextLine: setting.sampleContext,
  };
}

/**
 * TTS 用プロンプトを公式の Scene / Sample Context / [tag] 本文 形式で組み立てる。
 *
 * 公式例:
 *   Scene
 *   The Corporate Studio.
 *   Sample Context
 *   Instructional E-learning. Measured pacing...
 *   [informative] Welcome... [instruction] In this section...
 *
 * @see https://ai.google.dev/gemini-api/docs/speech-generation
 */
export function buildNarrationTtsPrompt(input: {
  /** encodeSceneSetting の結果、または旧プレーン文、または { scene, sampleContext } */
  scene?: string | NarrationSceneSetting | null;
  script: string;
}): {
  prompt: string;
  plainText: string;
  taggedBody: string;
  hasDeliveryControl: boolean;
  scene: string;
  sampleContext: string;
} {
  const setting =
    typeof input.scene === 'object' && input.scene !== null
      ? {
          scene: (input.scene.scene ?? '').trim(),
          sampleContext: (input.scene.sampleContext ?? '').trim(),
        }
      : decodeSceneSetting(input.scene ?? '');

  const scene = setting.scene;
  const sampleContext = setting.sampleContext;
  const segments = parseDeliveryMarkup(input.script ?? '');
  const plainText = segments.map((s) => s.text).join('').trim();
  const hasSegmentTone = segments.some((s) => !!s.toneTag);
  const hasSceneControl = scene.length > 0 || sampleContext.length > 0;
  const hasDeliveryControl = hasSceneControl || hasSegmentTone;
  const taggedBody = buildTaggedNarrationBody(input.script ?? '');

  if (!plainText) {
    return {
      prompt: '',
      plainText: '',
      taggedBody: '',
      hasDeliveryControl: false,
      scene,
      sampleContext,
    };
  }

  if (!hasDeliveryControl) {
    return {
      prompt: `Say the following Japanese text:\n${plainText}`,
      plainText,
      taggedBody: plainText,
      hasDeliveryControl: false,
      scene,
      sampleContext,
    };
  }

  const layers = resolveSceneAndSampleContext(setting);
  const body = hasSegmentTone ? taggedBody : plainText;

  // 公式と同じ見出し構造（Scene / Sample Context / タグ付き本文）
  const lines: string[] = [];
  if (layers.sceneLine) {
    lines.push('Scene');
    lines.push(layers.sceneLine);
  }
  if (layers.sampleContextLine) {
    if (lines.length > 0) lines.push('');
    lines.push('Sample Context');
    lines.push(layers.sampleContextLine);
  }
  if (lines.length > 0) lines.push('');
  if (hasSegmentTone) {
    lines.push(
      'Delivery tags in [square brackets] are directions only and must never be spoken.',
    );
  }
  lines.push(body);

  return {
    prompt: lines.join('\n'),
    plainText,
    taggedBody: hasSegmentTone ? taggedBody : plainText,
    hasDeliveryControl: true,
    scene,
    sampleContext,
  };
}

/** @deprecated resolveSceneSetting を使う。互換のため Sample Context のみ返す */
export function resolveSceneText(
  presetId: NarrationScenePresetId | string,
  customText: string,
): string {
  return resolveSceneSetting(presetId, '', customText);
}
