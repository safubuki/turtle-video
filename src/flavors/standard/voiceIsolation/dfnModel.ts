/**
 * @file dfnModel.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description DeepFilterNet3 の 3 つの ONNX（enc / erb_dec / df_dec）を onnxruntime-web（WASM）で動かす。
 *
 * Worker の中で使う。WASM の実行環境（約 15MB）とモデル（約 8.6MB）は、初めて使うときにだけ読み込む。
 * GitHub Pages では SharedArrayBuffer（スレッド）が使えないので 1 スレッドで動かす。
 * 区切っても状態をつなげる実行は dfnStatefulRunner.ts。
 */
import * as ort from 'onnxruntime-web/wasm';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import type { DfnModelRunner } from './dfnDsp';
import { createDfnStatefulRunner, DFN_MODEL_NAMES } from './dfnStatefulRunner';

async function fetchModel(baseUrl: string, name: string): Promise<Uint8Array> {
  const response = await fetch(`${baseUrl}${name}.onnx`);
  if (!response.ok) throw new Error(`AI モデルを読み込めませんでした（${name}: ${response.status}）`);
  return new Uint8Array(await response.arrayBuffer());
}

/** モデルを読み込み、区切っても状態をつなげる DfnModelRunner を返す */
export async function createDfnModelRunner(modelBaseUrl: string): Promise<DfnModelRunner> {
  ort.env.wasm.wasmPaths = { wasm: ortWasmUrl };
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  const options: ort.InferenceSession.SessionOptions = {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
    // Pad を外したあとに残る使われない定数の警告（無害）をコンソールへ出さない
    logSeverityLevel: 3,
  };
  const [enc, erbDec, dfDec] = await Promise.all(DFN_MODEL_NAMES.map((name) => fetchModel(modelBaseUrl, name)));
  return createDfnStatefulRunner(
    { enc, erb_dec: erbDec, df_dec: dfDec },
    (bytes) => ort.InferenceSession.create(bytes, options),
    ort.Tensor,
  );
}
