/**
 * @file narrationScript.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AIナレーション原稿の作成（Gemini generateContent）へ送る内容の組み立て。
 */
import type { NarrationScriptLength } from '../types';
import { normalizeSpeakerMarkers } from './narrationDelivery';

const LENGTH_TARGETS: Record<NarrationScriptLength, string> = {
  short: '約5秒（20〜35文字）',
  medium: '約10秒（35〜60文字）',
  long: '約20秒（100〜140文字）',
  xlong: '約45秒（220〜280文字）',
};

/** 原稿作成の generateContent へ送る本文を組み立てる。theme / detail はどちらか片方だけでもよい */
export function buildNarrationScriptRequest(input: {
  model: string;
  theme: string;
  detail: string;
  length: NarrationScriptLength;
  /** 2 人の掛け合いの原稿にする */
  dialogue?: boolean;
}) {
  const theme = input.theme.trim();
  const detail = input.detail.trim();
  const lengthTarget = LENGTH_TARGETS[input.length];

  const systemInstruction = [
    'あなたは日本語の動画ナレーション原稿を作るプロです。',
    ...(input.dialogue
      ? [
          'AとBの2人が話す掛け合いの原稿にしてください。Aは話を進める人、Bは感想や質問を返す人です。',
          '出力はセリフのみ、1つのセリフを1行にし、すべての行の先頭に【A】か【B】を付けてください。',
          '最初は【A】で始め、2人とも必ず話させてください。名前・ト書きは書かないでください。',
        ]
      : ['出力は読み上げる本文のみ、1段落、1つだけ返してください。']),
    '挨拶・見出し・箇条書き・注釈・引用符・絵文字は禁止です。',
    `${theme ? 'テーマ' : '「書いてほしいこと」'}に沿って、短尺動画で使える自然な口語文にしてください。`,
    ...(detail
      ? ['「書いてほしいこと」の内容や要望を原稿に反映してください。文字数に収まらないときは、大事な内容を優先してまとめてください。']
      : []),
    '選択された長さ（短め=約5秒 / 中くらい=約10秒 / 長め=約20秒 / さらに長め=約45秒）を優先してください。',
    `文字数は${lengthTarget}を目安にし、聞き取りやすい短文中心にしてください。`,
  ].join('\n');

  const userPrompt = [
    ...(theme ? [`テーマ: ${theme}`] : []),
    ...(detail ? [`書いてほしいこと:\n${detail}`] : []),
    '用途: 短い動画のナレーション',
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
