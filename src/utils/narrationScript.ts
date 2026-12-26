/**
 * @file narrationScript.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AIナレーション原稿の作成（Gemini generateContent）へ送る内容の組み立て。
 */
import type { NarrationScriptPrompt, NarrationScriptStyle } from '../types';
import { normalizeSpeakerMarkers, stripDeliveryMarkers } from './narrationDelivery';

export const SCRIPT_SECONDS_MIN = 5;
export const SCRIPT_SECONDS_MAX = 60;
export const SCRIPT_SECONDS_STEP = 5;
export const DEFAULT_SCRIPT_SECONDS = 10;
/** 長さのスライダーの目盛り。等間隔に置くため、スライダーの左端は 0 秒にする（選べる最短は 5 秒） */
export const SCRIPT_SECONDS_TICKS = [0, 15, 30, 45, 60].map((value) => ({ value, label: `${value}秒` }));

/** 読み上げの速さの目安（1 秒あたりの文字数）。原稿の長さの指定と、できた原稿の秒数の表示で同じ値を使う */
const CHARS_PER_SECOND = 5.5;

/** 原稿を読み上げる秒数の目安。演出・読み方・話者の印は数えない。空なら 0 */
export function estimateNarrationSeconds(script: string): number {
  const length = stripDeliveryMarkers(script).trim().length;
  return length > 0 ? Math.max(1, Math.round(length / CHARS_PER_SECOND)) : 0;
}

/** スライダーで選べる秒数（5〜60 秒・5 秒刻み）にそろえる */
export function snapScriptSeconds(seconds: number): number {
  const snapped = Math.round(seconds / SCRIPT_SECONDS_STEP) * SCRIPT_SECONDS_STEP;
  return Math.min(SCRIPT_SECONDS_MAX, Math.max(SCRIPT_SECONDS_MIN, snapped));
}

/** 秒数に合う文字数の範囲（例: 20 秒 → 95〜115） */
export function getScriptCharBounds(seconds: number): { min: number; max: number } {
  const roundTo5 = (value: number) => Math.round(value / 5) * 5;
  const target = seconds * CHARS_PER_SECOND;
  return { min: roundTo5(target * 0.88), max: roundTo5(target * 1.06) };
}

/** AI への指示に使う文字数の範囲（例: 20 秒 → 「95〜115文字」） */
export function getScriptCharRange(seconds: number): string {
  const { min, max } = getScriptCharBounds(seconds);
  return `${min}〜${max}文字`;
}

/** 文章のスタイル。hint は画面の説明、direction は AI への指示（標準は追加の指示なし） */
export const SCRIPT_STYLE_OPTIONS: ReadonlyArray<{
  value: NarrationScriptStyle;
  label: string;
  hint: string;
  direction?: string;
}> = [
  { value: 'standard', label: '標準', hint: '自然で聞き取りやすい文章' },
  {
    value: 'narration',
    label: 'ナレーション',
    hint: '番組のような落ち着いた語り',
    direction: 'テレビ番組のナレーションのように、落ち着いた「です・ます」調で語ってください。情景が目に浮かぶ描写と、ところどころの体言止めで余韻を出してください。視聴者への呼びかけと「！」は使わないでください。',
  },
  {
    value: 'emotional',
    label: '感情を込めて',
    hint: '気持ちや情景が伝わる文章',
    direction: '話し手の気持ちが伝わるように語ってください。心の動きを、音・光・香りなどの具体的な描写に重ね、短い文で余韻を残してください。「感動」「最高」などの決まり文句だけで済ませないでください。',
  },
  {
    value: 'friendly',
    label: '語りかけ',
    hint: '友だちに話すような文章',
    direction: '友だちに話すように、視聴者へ語りかけてください。「〜なんです」「〜ですよね」のようなやわらかい話し言葉を使い、共感や軽い問いかけを入れてください。',
  },
  {
    value: 'explain',
    label: '解説・紹介',
    hint: '要点がわかりやすい文章',
    direction: '要点を先に伝え、順を追ってわかりやすく説明してください。難しい言葉は言い換えてください。渡された内容に無い事実や数字は作らないでください。',
  },
  {
    value: 'comical',
    label: 'コミカル',
    hint: 'くすっと笑える楽しい文章',
    direction: 'テンポよく、くすっと笑える文章にしてください。軽いツッコミや意外なたとえを入れてください。人を傷つける笑いは使わないでください。',
  },
];

/** 保存する入力の形にそろえる。テーマも書いてほしいことも無ければ undefined。壊れた値や知らないスタイルは既定に戻す */
export function normalizeScriptPrompt(value: unknown): NarrationScriptPrompt | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { theme, detail, style, seconds } = value as Partial<Record<keyof NarrationScriptPrompt, unknown>>;
  const prompt: NarrationScriptPrompt = {
    theme: typeof theme === 'string' ? theme : '',
    detail: typeof detail === 'string' ? detail : '',
    style: SCRIPT_STYLE_OPTIONS.find((option) => option.value === style)?.value ?? 'standard',
    seconds: typeof seconds === 'number' && Number.isFinite(seconds) ? snapScriptSeconds(seconds) : DEFAULT_SCRIPT_SECONDS,
  };
  return prompt.theme.trim() || prompt.detail.trim() ? prompt : undefined;
}

/** この秒数以下の掛け合いは、続けて話す所まで入れるとセリフが細切れになるので、やりとりを絞る */
const SHORT_DIALOGUE_SECONDS = 10;

/**
 * 掛け合いの会話の流れの指示。
 * つじつまが合うこと（話のつながり・立場・口調）を先に置き、話し手の替わり方はその範囲で変化を付けさせる。
 */
function getDialogueFlowDirections(seconds: number, hasDetail: boolean): string[] {
  const isShort = seconds <= SHORT_DIALOGUE_SECONDS;
  return [
    '最も大切なのは、2人の会話として話がつながっていることです。どのセリフも直前までの話を受けた内容にし、質問にはきちんと答え、関係のない話題へ急に飛ばないでください。',
    'AとBそれぞれの立場（体験した人か、話を聞く人かなど）と口調は、最初から最後まで変えないでください。前のセリフと食い違うことや、同じ内容の繰り返しは書かないでください。',
    ...(isShort
      ? ['短い原稿なので、話題は1つ、セリフは2〜4個に絞ってください。']
      : [
          '話は「きっかけ、中身、締め」の順に進め、最後のセリフで会話をまとめてください。',
          'AとBが1文ずつ順番に返すだけの、単調なやりとりにはしないでください。体験や説明を語る所は同じ人が2〜3文続けて話し、聞く人は大事な所で短い相づちや驚きを返すなど、話の中身に合わせて話し手を替えてください。意味のない相づちや、理由のない話し手の交代は入れないでください。',
          '同じ人が続けて話すときは、文ごとに改行し、どの行の先頭にも同じ人の印を付けてください。自分の質問に自分で答えたり、自分の話に自分で相づちを打ったりしないでください。',
        ]),
    `Bを聞くだけの役にせず、話題に沿った気づきや感想も話させ、話す量が片方に偏りすぎないようにしてください。${
      hasDetail ? '「書いてほしいこと」に2人の役割や話し方の指定があるときは、そちらを優先してください。' : ''
    }`,
  ];
}

/** 原稿作成の generateContent へ送る本文を組み立てる。theme / detail はどちらか片方だけでもよい */
export function buildNarrationScriptRequest(input: {
  model: string;
  theme: string;
  detail: string;
  /** 読み上げの長さの目安（秒） */
  seconds: number;
  style?: NarrationScriptStyle;
  /** 2 人の掛け合いの原稿にする */
  dialogue?: boolean;
}) {
  const theme = input.theme.trim();
  const detail = input.detail.trim();
  const lengthTarget = `約${input.seconds}秒（${getScriptCharRange(input.seconds)}）`;
  const style = SCRIPT_STYLE_OPTIONS.find((option) => option.value === input.style);

  const systemInstruction = [
    'あなたは日本語の動画ナレーション原稿を作るプロです。',
    ...(input.dialogue
      ? [
          'AとBの2人が話す掛け合いの原稿にしてください。',
          '出力はセリフのみ、1つのセリフを1行にし、すべての行の先頭に【A】か【B】を付けてください。',
          '最初は【A】で始め、2人とも必ず話させてください。名前・ト書きは書かないでください。',
          ...getDialogueFlowDirections(input.seconds, Boolean(detail)),
        ]
      : ['出力は読み上げる本文のみ、1段落、1つだけ返してください。']),
    '挨拶・見出し・箇条書き・注釈・引用符・絵文字は禁止です。',
    `${theme ? 'テーマ' : '「書いてほしいこと」'}に沿って、動画で使える${style?.direction ? '、声に出して読みやすい文章' : '自然な口語文'}にしてください。`,
    ...(style?.direction
      ? [`文章のスタイルは「${style.label}」です。${style.direction}${input.dialogue ? 'このスタイルを、視聴者にではなく、お互いに話しかける2人の会話で表現してください。' : ''}`]
      : []),
    ...(detail
      ? ['「書いてほしいこと」の内容や要望を原稿に反映してください。文字数に収まらないときは、大事な内容を優先してまとめてください。']
      : []),
    `長さは${lengthTarget}を目安にし、長くなりすぎないようにしてください。${input.dialogue ? '【A】【B】は文字数に含めません。' : ''}聞き取りやすい短文中心にしてください。`,
  ].join('\n');

  const userPrompt = [
    ...(theme ? [`テーマ: ${theme}`] : []),
    ...(detail ? [`書いてほしいこと:\n${detail}`] : []),
    '用途: 動画のナレーション',
    ...(style?.direction ? [`文章のスタイル: ${style.label}`] : []),
    `希望する長さ: ${lengthTarget}`,
    input.dialogue ? '出力: 【A】【B】を行頭に付けたセリフのみ' : '出力: ナレーション本文のみ',
  ].join('\n');

  return {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ parts: [{ text: userPrompt }] }],
    // 既定で深く考える AI（Helium は HIGH、3.8 Flash は MEDIUM）は、短い原稿では待ち時間と使用量を抑える
    ...(input.model === 'gemini-helium' || input.model === 'gemini-3.8-flash'
      ? { generationConfig: { thinkingConfig: { thinkingLevel: 'LOW' } } }
      : {}),
  };
}

/** AI が返した原稿から、囲み・見出し・余分な改行を取り除く。掛け合いは 1 行 1 セリフのまま残す */
export function normalizeGeneratedScript(rawText: string, dialogue = false): string {
  const withoutFence = rawText
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, ''));
  if (dialogue) {
    return normalizeSpeakerMarkers(withoutFence.replace(/([^\n])(?=【[AB]】)/g, '$1\n'))
      .split(/\r?\n/)
      .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
      .filter((line) => line && !/^(?:原稿案|ナレーション|台本)\s*[:：]?$/.test(line))
      .join('\n');
  }
  const flattened = withoutFence
    .replace(/\r?\n+/g, ' ')
    .replace(/^(原稿案|ナレーション|台本)\s*[:：]\s*/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return flattened.replace(/^[「『"']+|[」』"']+$/g, '').trim();
}
