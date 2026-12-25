/**
 * @file narrationScript.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AIナレーション原稿の作成（Gemini generateContent）へ送る内容と、使うモデルの選び方。
 */
import {
  GEMINI_SCRIPT_FALLBACK_MODELS,
  GEMINI_SCRIPT_MODEL,
  NARRATION_SCRIPT_MODEL_OPTIONS,
} from '../constants';
import type { NarrationScriptLength, NarrationScriptModel } from '../types';

export const NARRATION_SCRIPT_MODEL_STORAGE_KEY = 'turtle-video-ai-script-model';

/** 保存値などを選択肢にあるモデルへそろえる（選択肢から外れたモデルは既定へ戻す） */
export function normalizeNarrationScriptModel(model: unknown): NarrationScriptModel {
  return NARRATION_SCRIPT_MODEL_OPTIONS.find((option) => option.value === model)?.value ?? GEMINI_SCRIPT_MODEL;
}

/** 前回選んだ原稿作成モデルを読む */
export function loadNarrationScriptModel(): NarrationScriptModel {
  try {
    return normalizeNarrationScriptModel(localStorage.getItem(NARRATION_SCRIPT_MODEL_STORAGE_KEY));
  } catch {
    return GEMINI_SCRIPT_MODEL;
  }
}

/** 選んだ原稿作成モデルを端末に残す */
export function saveNarrationScriptModel(model: NarrationScriptModel): void {
  try {
    localStorage.setItem(NARRATION_SCRIPT_MODEL_STORAGE_KEY, model);
  } catch {
    // localStorage が使えない環境では、この画面の間だけ選択を保つ
  }
}

/** 選んだモデルを先頭に、提供終了などで使えないときの予備を並べる */
export function resolveNarrationScriptModels(selected: NarrationScriptModel): string[] {
  return [...new Set<string>([selected, GEMINI_SCRIPT_MODEL, ...GEMINI_SCRIPT_FALLBACK_MODELS])];
}

const LENGTH_TARGETS: Record<NarrationScriptLength, string> = {
  short: '約5秒（20〜35文字）',
  medium: '約10秒（35〜60文字）',
  long: '約20秒（100〜140文字）',
};

/** 原稿作成の generateContent へ送る本文を組み立てる。theme / detail はどちらか片方だけでもよい */
export function buildNarrationScriptRequest(input: {
  model: string;
  theme: string;
  detail: string;
  length: NarrationScriptLength;
}) {
  const theme = input.theme.trim();
  const detail = input.detail.trim();
  const lengthTarget = LENGTH_TARGETS[input.length];

  const systemInstruction = [
    'あなたは日本語の動画ナレーション原稿を作るプロです。',
    '出力は読み上げる本文のみ、1段落、1つだけ返してください。',
    '挨拶・見出し・箇条書き・注釈・引用符・絵文字は禁止です。',
    `${theme ? 'テーマ' : '「書いてほしいこと」'}に沿って、短尺動画で使える自然な口語文にしてください。`,
    ...(detail
      ? ['「書いてほしいこと」の内容や要望を原稿に反映してください。文字数に収まらないときは、大事な内容を優先してまとめてください。']
      : []),
    '選択された長さ（短め=約5秒 / 中くらい=約10秒 / 長め=約20秒）を優先してください。',
    `文字数は${lengthTarget}を目安にし、聞き取りやすい短文中心にしてください。`,
  ].join('\n');

  const userPrompt = [
    ...(theme ? [`テーマ: ${theme}`] : []),
    ...(detail ? [`書いてほしいこと:\n${detail}`] : []),
    '用途: 短い動画のナレーション',
    `希望する長さ: ${lengthTarget}`,
    '出力: ナレーション本文のみ',
  ].join('\n');

  return {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ parts: [{ text: userPrompt }] }],
    // Helium は既定で深く考える（HIGH）ため、短い原稿では待ち時間と使用量を抑える
    ...(input.model === 'gemini-helium'
      ? { generationConfig: { thinkingConfig: { thinkingLevel: 'LOW' } } }
      : {}),
  };
}
