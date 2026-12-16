/**
 * @file voiceIsolation.worker.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 声の分離（DeepFilterNet3）を画面とは別のスレッドで行う Worker。
 *
 * 受信: { type: 'separate', id, input: Float32Array(48kHz モノラル), modelBaseUrl }
 * 送信: { type: 'progress', id, ratio } / { type: 'done', id, voice } / { type: 'error', id, message }
 */
import { processDfnOffline, type DfnModelRunner } from './dfnDsp';
import { createDfnModelRunner } from './dfnModel';

interface SeparateRequest {
  type: 'separate';
  id: number;
  input: Float32Array;
  modelBaseUrl: string;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SeparateRequest>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

let runnerPromise: Promise<DfnModelRunner> | null = null;

scope.onmessage = (event) => {
  const request = event.data;
  if (request?.type !== 'separate') return;
  void (async () => {
    try {
      if (!runnerPromise) {
        runnerPromise = createDfnModelRunner(request.modelBaseUrl).catch((error) => {
          runnerPromise = null;
          throw error;
        });
      }
      const runner = await runnerPromise;
      const voice = await processDfnOffline(request.input, runner, {
        onProgress: (ratio) => scope.postMessage({ type: 'progress', id: request.id, ratio }),
      });
      scope.postMessage({ type: 'done', id: request.id, voice }, [voice.buffer]);
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : '声と BGM を分けられませんでした';
      scope.postMessage({ type: 'error', id: request.id, message });
    }
  })();
};
