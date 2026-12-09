/**
 * @file aiNarrationTakes.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AI ナレーションの複数パターン生成を、API の同時リクエスト・レート制限を避けるため
 * 1 件ずつ順番に時間差を置いて実行し、全件の応答を受け取ってから返すユーティリティ。
 */

/** 複数パターン生成時に、前の応答を受け取ってから次のリクエストを送るまでの基本待機時間（ms） */
export const AI_NARRATION_TAKE_INTERVAL_MS = 2500;
/** 直前の案で一時混雑・レート制限（429/503 等）が起きた場合に、次の案まで追加で空ける待機時間（ms） */
export const AI_NARRATION_TAKE_RETRY_COOLDOWN_MS = 5000;

export interface AiNarrationTakeProgress {
  /** 応答を受け取り終えた件数（成功＋失敗） */
  completed: number;
  /** 合計パターン数 */
  total: number;
  /** 現在処理中の案番号（1 始まり） */
  currentTake: number;
  /** 現在の状態（生成中 / 次の案までの間隔待機中 / 一時混雑・制限による自動再試行中） */
  phase: 'generating' | 'waiting' | 'retrying';
  /** phase === 'retrying' のときに返ってきた HTTP ステータス（例: 429, 503。通信エラー時は null） */
  retryStatus?: number | null;
  /** phase === 'retrying' のときの再試行回数（1 始まり） */
  retryNumber?: number;
}

export interface RunSequentialNarrationTakesOptions<T> {
  total: number;
  intervalMs?: number;
  retryCooldownMs?: number;
  isCancelled: () => boolean;
  synthesizeTake: (takeNumber: number) => Promise<T>;
  /** 直前の案で再試行が発生したかどうか（true のときは retryCooldownMs だけ多めに待機する） */
  didTakeRetry?: (takeNumber: number) => boolean;
  onProgress?: (progress: AiNarrationTakeProgress) => void;
  sleep?: (delayMs: number) => Promise<void>;
}

export interface RunSequentialNarrationTakesResult<T> {
  cancelled: boolean;
  succeeded: T[];
  failedCount: number;
  firstError: unknown;
}

function defaultSleep(delayMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, delayMs);
  });
}

/**
 * 指定件数のナレーションを 1 件ずつ完全に直列で生成する。
 * 各リクエストの応答を確実に受け取ったあと、次のリクエスト前に間隔を空け
 * （直前の案で 429/503 等の再試行があった場合は長めのクールダウン）、
 * すべての応答を受け取り終えてから結果をまとめて返す。
 */
export async function runSequentialNarrationTakes<T>(
  options: RunSequentialNarrationTakesOptions<T>,
): Promise<RunSequentialNarrationTakesResult<T>> {
  const {
    total,
    intervalMs = AI_NARRATION_TAKE_INTERVAL_MS,
    retryCooldownMs = AI_NARRATION_TAKE_RETRY_COOLDOWN_MS,
    isCancelled,
    synthesizeTake,
    didTakeRetry,
    onProgress,
    sleep = defaultSleep,
  } = options;

  const succeeded: T[] = [];
  let failedCount = 0;
  let firstError: unknown = null;
  let completed = 0;

  for (let takeNumber = 1; takeNumber <= total; takeNumber++) {
    if (isCancelled()) {
      return { cancelled: true, succeeded, failedCount, firstError };
    }

    onProgress?.({
      completed,
      total,
      currentTake: takeNumber,
      phase: 'generating',
    });

    try {
      const result = await synthesizeTake(takeNumber);
      if (isCancelled()) {
        return { cancelled: true, succeeded: [...succeeded, result], failedCount, firstError };
      }
      succeeded.push(result);
    } catch (error) {
      if (isCancelled()) {
        return { cancelled: true, succeeded, failedCount: failedCount + 1, firstError: firstError ?? error };
      }
      failedCount += 1;
      if (firstError === null) {
        firstError = error;
      }
    }

    completed += 1;

    if (takeNumber < total) {
      if (isCancelled()) {
        return { cancelled: true, succeeded, failedCount, firstError };
      }
      onProgress?.({
        completed,
        total,
        currentTake: takeNumber + 1,
        phase: 'waiting',
      });
      const waitMs = didTakeRetry?.(takeNumber)
        ? Math.max(intervalMs, retryCooldownMs)
        : intervalMs;
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      if (isCancelled()) {
        return { cancelled: true, succeeded, failedCount, firstError };
      }
    }
  }

  return {
    cancelled: false,
    succeeded,
    failedCount,
    firstError,
  };
}
