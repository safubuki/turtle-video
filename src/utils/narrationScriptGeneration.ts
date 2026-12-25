/**
 * @file narrationScriptGeneration.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AIナレーション原稿の作成。待ち時間に上限を付け、混雑や回数の上限のときは別の AI へ切り替える。
 */
import {
  GEMINI_API_BASE_URL,
  GEMINI_SCRIPT_MODEL,
  NARRATION_SCRIPT_MODEL_OPTIONS,
} from '../constants';
import type { NarrationScriptModel } from '../types';
import {
  canTryAnotherModel,
  createGeminiErrorInfo,
  describeGeminiException,
  GeminiRequestError,
  readGeminiHttpError,
  type GeminiErrorInfo,
} from './geminiErrors';
import { buildNarrationScriptRequest, normalizeGeneratedScript } from './narrationScript';

/** 1 つの AI の返事を待つ上限。過ぎたら次の AI へ切り替える。長い原稿や混雑時は時間がかかるので、余裕を持たせる */
export const SCRIPT_TIMEOUT_MS = 60_000;
export const SCRIPT_MODEL_STORAGE_KEY = 'turtle-video-ai-script-model';

export interface ScriptModelFailure {
  model: NarrationScriptModel;
  label: string;
  error: GeminiErrorInfo;
}

/** 画面に出す、原稿作成の状態 */
export type AiScriptStatus =
  | { phase: 'working'; label: string; failures: ScriptModelFailure[] }
  | { phase: 'switched'; label: string; failures: ScriptModelFailure[] }
  | { phase: 'failed'; failures: ScriptModelFailure[] };

export function getScriptModelLabel(model: NarrationScriptModel): string {
  return NARRATION_SCRIPT_MODEL_OPTIONS.find((option) => option.value === model)?.label ?? model;
}

export function getSavedScriptModel(): NarrationScriptModel {
  try {
    const saved = localStorage.getItem(SCRIPT_MODEL_STORAGE_KEY);
    return NARRATION_SCRIPT_MODEL_OPTIONS.find((option) => option.value === saved)?.value ?? GEMINI_SCRIPT_MODEL;
  } catch {
    return GEMINI_SCRIPT_MODEL;
  }
}

export function saveScriptModel(model: NarrationScriptModel): void {
  try {
    localStorage.setItem(SCRIPT_MODEL_STORAGE_KEY, model);
  } catch {
    // localStorage が使えない環境では、開いている間だけ有効
  }
}

type ScriptPart = { text?: string; thought?: boolean };
type ScriptResponse = {
  candidates?: Array<{ content?: { parts?: ScriptPart[] }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
};

const BLOCKED_FINISH_REASONS = /SAFETY|RECITATION|BLOCKLIST|PROHIBITED_CONTENT|SPII/;

function readScript(data: ScriptResponse, dialogue: boolean): string {
  const rawText = (data.candidates ?? [])
    .flatMap((candidate) => candidate.content?.parts ?? [])
    .filter((part) => !part.thought)
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('\n')
    .trim();
  const script = normalizeGeneratedScript(rawText, dialogue);
  if (script) return script;

  const reason = data.promptFeedback?.blockReason ?? data.candidates?.[0]?.finishReason ?? '';
  const isBlocked = Boolean(data.promptFeedback?.blockReason) || BLOCKED_FINISH_REASONS.test(reason);
  throw new GeminiRequestError(createGeminiErrorInfo(isBlocked ? 'blocked' : 'empty', { detail: reason }));
}

type ScriptRequestInput = Omit<Parameters<typeof buildNarrationScriptRequest>[0], 'model'>;

/** 1 つの AI へ頼む。返事の本文を読み終わるまでを、待ち時間の上限に含める */
async function requestScript(
  model: NarrationScriptModel,
  apiKey: string,
  request: ScriptRequestInput,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string> {
  const controller = new AbortController();
  const startedAt = Date.now();
  let isTimedOut = false;
  const abort = () => controller.abort();
  const timerId = setTimeout(() => {
    isTimedOut = true;
    controller.abort();
  }, timeoutMs);
  signal.addEventListener('abort', abort);
  try {
    const response = await fetch(`${GEMINI_API_BASE_URL}/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
      body: JSON.stringify(buildNarrationScriptRequest({ ...request, model })),
    });
    if (!response.ok) throw await readGeminiHttpError(response);
    return readScript((await response.json()) as ScriptResponse, Boolean(request.dialogue));
  } catch (error) {
    // iPhone / iPad の Safari は、返事が無いと約 60 秒で自分から通信を切る（TypeError）。通信エラーではなく「返事なし」とみなす
    const isCutByBrowser = error instanceof TypeError && Date.now() - startedAt >= timeoutMs * 0.9;
    if (isTimedOut || isCutByBrowser) {
      throw new GeminiRequestError(createGeminiErrorInfo('timeout', { detail: `${timeoutMs / 1000}秒以内に応答なし` }));
    }
    throw error;
  } finally {
    clearTimeout(timerId);
    signal.removeEventListener('abort', abort);
  }
}

export type NarrationScriptResult =
  | { status: 'done'; script: string; model: NarrationScriptModel; failures: ScriptModelFailure[] }
  | { status: 'failed'; failures: ScriptModelFailure[] }
  | { status: 'cancelled' };

/**
 * 選んだ AI で原稿を作る。混雑・返事なし・回数の上限など、別の AI なら作れそうな失敗のときだけ次へ進む。
 * APIキーや通信の問題は、切り替えても直らないのですぐ返す。
 */
export async function generateNarrationScript(input: {
  apiKey: string;
  model: NarrationScriptModel;
  request: ScriptRequestInput;
  signal: AbortSignal;
  timeoutMs?: number;
  onAttempt?: (model: NarrationScriptModel, failures: ScriptModelFailure[]) => void;
}): Promise<NarrationScriptResult> {
  const models = [
    input.model,
    ...NARRATION_SCRIPT_MODEL_OPTIONS.map((option) => option.value).filter((value) => value !== input.model),
  ];
  const failures: ScriptModelFailure[] = [];

  for (const model of models) {
    if (input.signal.aborted) return { status: 'cancelled' };
    input.onAttempt?.(model, [...failures]);
    try {
      const script = await requestScript(
        model, input.apiKey, input.request, input.timeoutMs ?? SCRIPT_TIMEOUT_MS, input.signal,
      );
      if (input.signal.aborted) return { status: 'cancelled' };
      return { status: 'done', script, model, failures };
    } catch (error) {
      if (input.signal.aborted) return { status: 'cancelled' };
      const info = describeGeminiException(error);
      failures.push({ model, label: getScriptModelLabel(model), error: info });
      if (!canTryAnotherModel(info.kind)) break;
    }
  }
  return { status: 'failed', failures };
}
