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

/** 1 つの AI の返事を待つ上限。過ぎたら次の AI へ切り替える。Helium 等は 45 秒前後で返ることもあるため 60 秒を維持する */
export const SCRIPT_TIMEOUT_MS = 60_000;
/** 選んだ AI が一時的な混雑（503 等）ですぐ失敗したとき、同じ AI で別サーバーへ当たり直すまでの待ち時間（ms） */
export const SCRIPT_SAME_MODEL_RETRY_DELAY_MS = 1_500;
export const SCRIPT_MODEL_STORAGE_KEY = 'turtle-video-ai-script-model';

export interface ScriptModelFailure {
  model: NarrationScriptModel;
  label: string;
  error: GeminiErrorInfo;
}

/** 画面に出す、原稿作成の状態 */
export type AiScriptStatus =
  | {
      phase: 'working';
      label: string;
      failures: ScriptModelFailure[];
      retrying?: boolean;
      retryReason?: string;
      nextLabel?: string;
    }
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
  skipSignal?: AbortSignal,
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
  skipSignal?.addEventListener('abort', abort);
  if (signal.aborted || skipSignal?.aborted) {
    controller.abort();
  }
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
    if (signal.aborted) throw error;
    if (skipSignal?.aborted) {
      throw new GeminiRequestError(createGeminiErrorInfo('skipped'));
    }
    // iPhone / iPad の Safari は、返事が無いと約 60 秒で自分から通信を切る（TypeError）。通信エラーではなく「返事なし」とみなす
    const isCutByBrowser = error instanceof TypeError && Date.now() - startedAt >= timeoutMs * 0.9;
    if (isTimedOut || isCutByBrowser) {
      throw new GeminiRequestError(createGeminiErrorInfo('timeout', { detail: `${timeoutMs / 1000}秒以内に応答なし` }));
    }
    throw error;
  } finally {
    clearTimeout(timerId);
    signal.removeEventListener('abort', abort);
    skipSignal?.removeEventListener('abort', abort);
  }
}

export type NarrationScriptResult =
  | { status: 'done'; script: string; model: NarrationScriptModel; failures: ScriptModelFailure[] }
  | { status: 'failed'; failures: ScriptModelFailure[] }
  | { status: 'cancelled' };

/** 選んだ AI 自身で 1 回だけ再試行する価値がある一時エラー（即返る混雑・サーバー一時障害・空応答） */
const SAME_MODEL_RETRYABLE_KINDS: ReadonlySet<GeminiErrorInfo['kind']> = new Set(['busy', 'server', 'empty']);

type WaitOutcome = 'done' | 'cancelled' | 'skipped';

function waitWithAbort(ms: number, signal: AbortSignal, skipSignal?: AbortSignal): Promise<WaitOutcome> {
  if (signal.aborted) return Promise.resolve('cancelled');
  if (skipSignal?.aborted) return Promise.resolve('skipped');
  if (ms <= 0) return Promise.resolve('done');
  return new Promise((resolve) => {
    const cleanup = () => {
      clearTimeout(timerId);
      signal.removeEventListener('abort', onCancel);
      skipSignal?.removeEventListener('abort', onSkip);
    };
    const onCancel = () => {
      cleanup();
      resolve('cancelled');
    };
    const onSkip = () => {
      cleanup();
      resolve('skipped');
    };
    const timerId = setTimeout(() => {
      cleanup();
      resolve('done');
    }, ms);
    signal.addEventListener('abort', onCancel, { once: true });
    skipSignal?.addEventListener('abort', onSkip, { once: true });
  });
}

export interface ScriptAttemptMeta {
  retrying?: boolean;
  retryReason?: string;
  /** 実行中に手動で切り替えられる次の AI 名（最後の候補では undefined） */
  nextLabel?: string;
}

/**
 * 選んだ AI で原稿を作る。
 * - 選んだ AI が一時的な混雑（503）・サーバー障害（5xx）・空応答ですぐ失敗したときは、
 *   すぐ別 AI へ落とさず同じ AI でもう一度だけ再試行する（60 秒タイムアウトや 429 上限は再試行しない）。
 * - 実行中に `onSkipHandlerChange` で渡された関数が呼ばれると、現在の AI だけを中断して即座に次の AI へ進める（設定のモデルは変えない）。
 * - それでも使えないときは残りの AI を上から順に試す。
 * - APIキーや通信の問題は、切り替えても直らないのですぐ返す。
 */
export async function generateNarrationScript(input: {
  apiKey: string;
  model: NarrationScriptModel;
  request: ScriptRequestInput;
  signal: AbortSignal;
  timeoutMs?: number;
  retryDelayMs?: number;
  onAttempt?: (model: NarrationScriptModel, failures: ScriptModelFailure[], meta?: ScriptAttemptMeta) => void;
  onSkipHandlerChange?: (skipCurrentModel: (() => void) | null) => void;
}): Promise<NarrationScriptResult> {
  const models = [
    input.model,
    ...NARRATION_SCRIPT_MODEL_OPTIONS.map((option) => option.value).filter((value) => value !== input.model),
  ];
  const failures: ScriptModelFailure[] = [];
  const timeoutMs = input.timeoutMs ?? SCRIPT_TIMEOUT_MS;
  const retryDelayMs = input.retryDelayMs ?? SCRIPT_SAME_MODEL_RETRY_DELAY_MS;

  try {
    for (let index = 0; index < models.length; index += 1) {
      const model = models[index];
      const nextModel = models[index + 1] ?? null;
      const nextLabel = nextModel ? getScriptModelLabel(nextModel) : undefined;
      if (input.signal.aborted) return { status: 'cancelled' };

      const skipController = new AbortController();
      input.onSkipHandlerChange?.(nextModel ? () => skipController.abort() : null);

      const maxAttempts = model === input.model ? 2 : 1;
      let lastError: GeminiErrorInfo | null = null;

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (input.signal.aborted) return { status: 'cancelled' };
        const isRetry = attempt > 0;
        input.onAttempt?.(model, [...failures], {
          ...(isRetry ? { retrying: true, retryReason: lastError?.title } : {}),
          ...(nextLabel ? { nextLabel } : {}),
        });
        if (isRetry) {
          const waited = await waitWithAbort(retryDelayMs, input.signal, skipController.signal);
          if (waited === 'cancelled' || input.signal.aborted) return { status: 'cancelled' };
          if (waited === 'skipped' || skipController.signal.aborted) {
            failures.push({ model, label: getScriptModelLabel(model), error: createGeminiErrorInfo('skipped') });
            break;
          }
        }
        try {
          const script = await requestScript(
            model,
            input.apiKey,
            input.request,
            timeoutMs,
            input.signal,
            skipController.signal,
          );
          if (input.signal.aborted) return { status: 'cancelled' };
          return { status: 'done', script, model, failures };
        } catch (error) {
          if (input.signal.aborted) return { status: 'cancelled' };
          if (skipController.signal.aborted) {
            failures.push({ model, label: getScriptModelLabel(model), error: createGeminiErrorInfo('skipped') });
            break;
          }
          const info = describeGeminiException(error);
          lastError = info;
          const shouldRetrySameModel = attempt + 1 < maxAttempts && SAME_MODEL_RETRYABLE_KINDS.has(info.kind);
          if (shouldRetrySameModel) continue;
          failures.push({ model, label: getScriptModelLabel(model), error: info });
          if (!canTryAnotherModel(info.kind)) {
            return { status: 'failed', failures };
          }
          break;
        }
      }
    }
    return { status: 'failed', failures };
  } finally {
    input.onSkipHandlerChange?.(null);
  }
}
