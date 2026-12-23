/**
 * @file dfnWorkerEngine.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 声の分離エンジン（DeepFilterNet3）の画面側。Worker へ音を渡し、進み具合と結果を受け取る。
 * standard（Android/PC）の起動時に voiceIsolationService へ登録する（使うときに初めて読み込まれる）。
 */
import type { VoiceSeparationEngine } from '../../../utils/voiceIsolationService';

interface PendingRequest {
  /** 結果（separate は声、removeVoice は声を消した各チャンネル） */
  resolve: (message: Extract<WorkerMessage, { type: 'done' | 'voiceFree' }>) => void;
  reject: (error: Error) => void;
  onProgress?: (ratio: number) => void;
}

type WorkerMessage =
  | { type: 'progress'; id: number; ratio: number }
  | { type: 'done'; id: number; voice: Float32Array }
  | { type: 'voiceFree'; id: number; channels: Float32Array[] }
  | { type: 'error'; id: number; message: string };

/** モデルの置き場所（public/models/deepfilternet3/） */
export function getDfnModelBaseUrl(): string {
  return `${import.meta.env.BASE_URL}models/deepfilternet3/`;
}

export function createDfnWorkerEngine(): VoiceSeparationEngine {
  const worker = new Worker(new URL('./voiceIsolation.worker.ts', import.meta.url), { type: 'module' });
  const pending = new Map<number, PendingRequest>();
  let sequence = 0;

  worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
    const message = event.data;
    const request = pending.get(message.id);
    if (!request) return;
    if (message.type === 'progress') {
      request.onProgress?.(message.ratio);
      return;
    }
    pending.delete(message.id);
    if (message.type === 'error') request.reject(new Error(message.message));
    else request.resolve(message);
  };
  worker.onerror = (event) => {
    const error = new Error(event.message || '声の分離の処理を始められませんでした');
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };

  return {
    separate(mono48k, onProgress) {
      const id = ++sequence;
      return new Promise<Float32Array>((resolve, reject) => {
        pending.set(id, {
          resolve: (message) => {
            if (message.type === 'done') resolve(message.voice);
          },
          reject,
          onProgress,
        });
        // 音のデータは Worker へ渡す（コピーしない）。呼び出し側はこの配列をもう使わない
        worker.postMessage(
          { type: 'separate', id, input: mono48k, modelBaseUrl: getDfnModelBaseUrl() },
          [mono48k.buffer],
        );
      });
    },
    removeVoice(channels, voice) {
      const id = ++sequence;
      return new Promise<Float32Array[]>((resolve, reject) => {
        pending.set(id, {
          resolve: (message) => {
            if (message.type === 'voiceFree') resolve(message.channels);
          },
          reject,
        });
        // 元の音と声は混ぜ直しにも使うので、移さずにコピーで渡す
        worker.postMessage({ type: 'removeVoice', id, channels: [...channels], voice });
      });
    },
  };
}
