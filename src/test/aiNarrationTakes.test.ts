import { describe, expect, it, vi } from 'vitest';
import {
  AI_NARRATION_TAKE_INTERVAL_MS,
  AI_NARRATION_TAKE_RETRY_COOLDOWN_MS,
  runSequentialNarrationTakes,
  type AiNarrationTakeProgress,
} from '../utils/aiNarrationTakes';

describe('runSequentialNarrationTakes（複数パターン順次生成＋時間差待機）', () => {
  it('1件ずつ順番に応答を受け取り、各案の間に時間差を置いて全件揃ってから返す', async () => {
    const events: string[] = [];
    const progressLog: AiNarrationTakeProgress[] = [];
    let activeCount = 0;
    let maxActiveCount = 0;

    const sleep = vi.fn(async (ms: number) => {
      events.push(`sleep:${ms}`);
    });

    const result = await runSequentialNarrationTakes({
      total: 3,
      intervalMs: AI_NARRATION_TAKE_INTERVAL_MS,
      isCancelled: () => false,
      sleep,
      onProgress: (p) => progressLog.push(p),
      synthesizeTake: async (takeNumber) => {
        activeCount += 1;
        maxActiveCount = Math.max(maxActiveCount, activeCount);
        events.push(`start:${takeNumber}`);
        await Promise.resolve();
        events.push(`end:${takeNumber}`);
        activeCount -= 1;
        return `take-${takeNumber}`;
      },
    });

    // 同時実行数が常に 1（バースト送信しない）こと
    expect(maxActiveCount).toBe(1);
    // 1件目完了 → 待機 → 2件目完了 → 待機 → 3件目完了（最終後は待機なし）
    expect(events).toEqual([
      'start:1',
      'end:1',
      `sleep:${AI_NARRATION_TAKE_INTERVAL_MS}`,
      'start:2',
      'end:2',
      `sleep:${AI_NARRATION_TAKE_INTERVAL_MS}`,
      'start:3',
      'end:3',
    ]);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      cancelled: false,
      succeeded: ['take-1', 'take-2', 'take-3'],
      failedCount: 0,
      firstError: null,
    });
    expect(progressLog).toEqual([
      { completed: 0, total: 3, currentTake: 1, phase: 'generating' },
      { completed: 1, total: 3, currentTake: 2, phase: 'waiting' },
      { completed: 1, total: 3, currentTake: 2, phase: 'generating' },
      { completed: 2, total: 3, currentTake: 3, phase: 'waiting' },
      { completed: 2, total: 3, currentTake: 3, phase: 'generating' },
    ]);
  });

  it('途中の1件が失敗しても残りを順番に生成し、成功分をまとめて返す', async () => {
    const err = new Error('HTTP 429');
    const result = await runSequentialNarrationTakes({
      total: 3,
      intervalMs: 500,
      isCancelled: () => false,
      sleep: async () => undefined,
      synthesizeTake: async (takeNumber) => {
        if (takeNumber === 2) throw err;
        return `ok-${takeNumber}`;
      },
    });

    expect(result).toEqual({
      cancelled: false,
      succeeded: ['ok-1', 'ok-3'],
      failedCount: 1,
      firstError: err,
    });
  });

  it('待機中にキャンセルされた場合は後続リクエストを送らず即座に中断する', async () => {
    let cancelled = false;
    const synthesizeTake = vi.fn(async (takeNumber: number) => `ok-${takeNumber}`);

    const result = await runSequentialNarrationTakes({
      total: 3,
      intervalMs: 1200,
      isCancelled: () => cancelled,
      sleep: async () => {
        cancelled = true;
      },
      synthesizeTake,
    });

    expect(result.cancelled).toBe(true);
    expect(result.succeeded).toEqual(['ok-1']);
    expect(synthesizeTake).toHaveBeenCalledTimes(1);
  });

  it('直前の案で再試行が発生していた場合は適応クールダウン（長めの待機）を挟む', async () => {
    const sleepCalls: number[] = [];
    const result = await runSequentialNarrationTakes({
      total: 3,
      intervalMs: AI_NARRATION_TAKE_INTERVAL_MS,
      retryCooldownMs: AI_NARRATION_TAKE_RETRY_COOLDOWN_MS,
      isCancelled: () => false,
      didTakeRetry: (takeNumber) => takeNumber === 1,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      synthesizeTake: async (takeNumber) => `ok-${takeNumber}`,
    });

    expect(result.succeeded).toEqual(['ok-1', 'ok-2', 'ok-3']);
    expect(sleepCalls).toEqual([AI_NARRATION_TAKE_RETRY_COOLDOWN_MS, AI_NARRATION_TAKE_INTERVAL_MS]);
  });
});
