/**
 * @file geminiErrors.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description Gemini API の失敗を種類ごとに分け、「何が起きたか」と「どうすればよいか」の日本語にする。
 * @see https://ai.google.dev/gemini-api/docs/api-errors
 * @see https://ai.google.dev/gemini-api/docs/troubleshooting
 */

export type GeminiErrorKind =
  | 'offline'
  | 'network'
  | 'timeout'
  | 'busy'
  | 'server'
  | 'quota-daily'
  | 'quota-short'
  | 'quota-unavailable'
  | 'quota'
  | 'model'
  | 'invalid-key'
  | 'key-disabled'
  | 'permission'
  | 'region'
  | 'billing'
  | 'blocked'
  | 'empty'
  | 'skipped'
  | 'request'
  | 'unknown';

export interface GeminiErrorInfo {
  kind: GeminiErrorKind;
  /** 何が起きたか */
  title: string;
  /** どうすればよいか */
  advice: string;
  /** Google から返ってきた原文（問い合わせ・調査用） */
  detail?: string;
}

/** 分類済みの失敗。message は日本語の見出しなので、そのまま表示しても意味が通る */
export class GeminiRequestError extends Error {
  readonly info: GeminiErrorInfo;

  constructor(info: GeminiErrorInfo) {
    super(info.title);
    this.name = 'GeminiRequestError';
    this.info = info;
  }
}

const OPEN_SETTINGS = 'この画面を閉じて、画面上部の歯車アイコン（設定）からAPIキーを確認してください。';
const TRY_ANOTHER = '少し待ってからもう一度押すか、別のAIを選んでください。';

const ERROR_TEXTS: Record<GeminiErrorKind, { title: string; advice: string }> = {
  offline: {
    title: 'インターネットにつながっていません',
    advice: '通信がつながっているか確認してから、もう一度押してください。',
  },
  network: {
    title: 'Googleに接続できませんでした',
    advice: '通信の状態を確認してください。広告ブロックやVPNを使っているときは、いったん切ると直ることがあります。',
  },
  timeout: {
    title: '返事が来ないため、待つのをやめました',
    advice: `Google側が混み合っている可能性があります。${TRY_ANOTHER}`,
  },
  busy: {
    title: 'Googleのサーバーが混み合っています',
    advice: `使いすぎやAPIキーの問題ではありません。${TRY_ANOTHER}`,
  },
  server: {
    title: 'Google側で一時的な問題が起きています',
    advice: TRY_ANOTHER,
  },
  'quota-daily': {
    title: '今日使える回数を使い切りました',
    advice: '別のAIを選ぶと使えることがあります。回数は日本時間の17時ごろ（夏は16時ごろ）に戻ります。',
  },
  'quota-short': {
    title: '短い間に使いすぎました',
    advice: '1分ほど待ってから、もう一度押してください。',
  },
  'quota-unavailable': {
    title: 'このAIは、今のAPIキーの無料枠では使えません',
    advice: '別のAIを選んでください。',
  },
  quota: {
    title: '使える回数の上限に達しました',
    advice: `${TRY_ANOTHER}続くときは、今日の分を使い切った可能性があります。`,
  },
  model: {
    title: 'このAIは今使えません',
    advice: '提供が終わったか、お使いのAPIキーでは公開されていません。別のAIを選んでください。',
  },
  'invalid-key': {
    title: 'APIキーが正しくありません',
    advice: OPEN_SETTINGS,
  },
  'key-disabled': {
    title: 'このAPIキーは止められています',
    advice: 'Google AI Studioで新しいAPIキーを作り、画面上部の歯車アイコン（設定）から入れ直してください。',
  },
  permission: {
    title: 'このAPIキーでは使う許可がありません',
    advice: 'APIキーに「使えるサイト」や「使えるAPI」の制限がないか、Google AI Studioで確認してください。',
  },
  region: {
    title: '今の場所からは使えません',
    advice: 'Googleが対応していない国・地域と判定されました。VPNを使っているときは切ってください。',
  },
  billing: {
    title: 'Googleの前払い残高がなくなっています',
    advice: 'Google AI Studioの支払い設定を確認してください。',
  },
  blocked: {
    title: '内容がGoogleの基準に触れたため、作られませんでした',
    advice: '言い回しや、入れた内容を少し変えてから、もう一度押してください。',
  },
  empty: {
    title: '中身のない返事が返ってきました',
    advice: TRY_ANOTHER,
  },
  skipped: {
    title: '手動で次のAIへ切り替えました',
    advice: TRY_ANOTHER,
  },
  request: {
    title: '送った内容をGoogleが受け付けませんでした',
    advice: '別のAIを選ぶか、内容を短くして試してください。',
  },
  unknown: {
    title: '作成できませんでした',
    advice: TRY_ANOTHER,
  },
};

/** 別の AI なら成功する見込みがある失敗（回数の上限は AI ごとに数えられる） */
const SWITCHABLE_KINDS: ReadonlySet<GeminiErrorKind> = new Set([
  'timeout', 'busy', 'server', 'quota-daily', 'quota-short', 'quota-unavailable', 'quota', 'model', 'empty', 'skipped',
]);

export function canTryAnotherModel(kind: GeminiErrorKind): boolean {
  return SWITCHABLE_KINDS.has(kind);
}

function cleanDetail(detail: string): string {
  return detail
    .replace(/AIza[\w-]+/g, '（APIキー）')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

export function createGeminiErrorInfo(
  kind: GeminiErrorKind,
  options: { advice?: string; detail?: string } = {},
): GeminiErrorInfo {
  const text = ERROR_TEXTS[kind];
  const detail = cleanDetail(options.detail ?? '');
  return { kind, title: text.title, advice: options.advice ?? text.advice, ...(detail ? { detail } : {}) };
}

interface GeminiErrorDetail {
  reason?: unknown;
  retryDelay?: unknown;
  violations?: Array<{ quotaId?: unknown; quotaValue?: unknown }>;
}

interface GeminiErrorBody {
  error?: { status?: unknown; code?: unknown; message?: unknown; details?: GeminiErrorDetail[] };
}

function readRetrySeconds(details: GeminiErrorDetail[], message: string): number | null {
  const delay = details.map((detail) => detail?.retryDelay).find((value) => typeof value === 'string');
  const seconds = Number.parseFloat(
    typeof delay === 'string' ? delay : (/retry in ([\d.]+)\s*s/i.exec(message)?.[1] ?? ''),
  );
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
}

function classifyHttpError(status: number, code: string, message: string, details: GeminiErrorDetail[]): GeminiErrorKind {
  const reasons = details.map((detail) => String(detail?.reason ?? '')).join(' ');
  const text = `${code} ${reasons} ${message}`;

  if (/location is not supported|country.*not supported|region.*not supported/i.test(text)) return 'region';
  if (/reported as leaked|key (?:has been |was )?(?:disabled|suspended|blocked)|CONSUMER_SUSPENDED/i.test(text)) return 'key-disabled';
  if (status === 401 || /API_KEY_INVALID|api key (?:not valid|expired|not found)|invalid api key/i.test(text)) return 'invalid-key';
  if (status === 402 || /payment_required|credits? (?:balance )?(?:is |are )?depleted/i.test(text)) return 'billing';
  if (status === 429) {
    const violations = details.flatMap((detail) => (Array.isArray(detail?.violations) ? detail.violations : []));
    const quotaIds = violations.map((violation) => String(violation?.quotaId ?? '')).join(' ');
    // 上限が 0 = その AI に無料枠が無い（使いすぎではないので、待っても使えない）
    if (violations.some((violation) => String(violation?.quotaValue ?? '') === '0') || /limit: 0(?![\d.])/i.test(message)) {
      return 'quota-unavailable';
    }
    if (/quota_exceeded/.test(code) || /PerDay/i.test(quotaIds) || /per day|daily/i.test(message)) return 'quota-daily';
    if (/rate_limit_exceeded/.test(code) || /PerMinute/i.test(quotaIds) || /per minute/i.test(message)) return 'quota-short';
    return 'quota';
  }
  if (status === 403) return 'permission';
  if (status === 404) return 'model';
  if (status === 503 || /overloaded/i.test(message)) return 'busy';
  if (status === 408 || status === 504) return 'timeout';
  if (status >= 500) return 'server';
  if (status === 400) return 'request';
  return 'unknown';
}

/** HTTP エラーの応答を分類する */
export function describeGeminiHttpError(status: number, body: unknown): GeminiErrorInfo {
  const error = (body as GeminiErrorBody | null)?.error;
  const code = [error?.status, error?.code].filter((value) => typeof value === 'string').join(' ');
  const message = typeof error?.message === 'string' ? error.message : '';
  const details = Array.isArray(error?.details) ? error.details : [];
  const kind = classifyHttpError(status, code, message, details);
  const retrySeconds = kind === 'quota-short' || kind === 'quota' ? readRetrySeconds(details, message) : null;
  return createGeminiErrorInfo(kind, {
    detail: `HTTP ${status} ${code} ${message}`,
    // 1 時間を超える待ち時間は「◯秒」と出しても役に立たないので、通常の案内にする
    ...(retrySeconds && retrySeconds <= 3600
      ? { advice: `約${retrySeconds}秒待ってから、もう一度押すか、別のAIを選んでください。` }
      : {}),
  });
}

/** 失敗した応答を読み、分類済みのエラーにする */
export async function readGeminiHttpError(response: Response): Promise<GeminiRequestError> {
  const body: unknown = await response.json().catch(() => null);
  return new GeminiRequestError(describeGeminiHttpError(response.status, body));
}

/** 例外を分類する（分類済みならそのまま使う） */
export function describeGeminiException(error: unknown): GeminiErrorInfo {
  if (error instanceof GeminiRequestError) return error.info;
  // fetch の失敗は、どのブラウザでも TypeError になる（文言はブラウザごとに違う）
  if (error instanceof TypeError && /fetch|load failed|network/i.test(error.message)) {
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return createGeminiErrorInfo(isOffline ? 'offline' : 'network', { detail: error.message });
  }
  const message = error instanceof Error ? error.message : String(error ?? '');
  // アプリ側で付けた日本語の理由は、そのまま案内に使う
  return /[ぁ-んァ-ヶ一-龠]/.test(message)
    ? createGeminiErrorInfo('unknown', { advice: message })
    : createGeminiErrorInfo('unknown', { detail: message });
}

/** 音声作成の失敗として見せるための言い換え（選び直すのは AI ではなく音声エンジンや声） */
export function toSpeechErrorInfo(info: GeminiErrorInfo): GeminiErrorInfo {
  return {
    ...info,
    title: info.title.replace('このAI', 'この音声エンジン'),
    advice: info.kind === 'request'
      ? '声や音声エンジンを変えるか、原稿を短くして試してください。'
      : info.advice.replace(/別のAI/g, '別の音声エンジン'),
  };
}
