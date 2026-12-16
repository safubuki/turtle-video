// @vitest-environment node
/**
 * @file dfnStreaming.test.ts
 * @description DeepFilterNet3 を区切って実行しても、通しで実行したのと同じ結果になるか（実際のモデルで確認）。
 * 以前は区切り（15 秒）以降で GRU の記憶が途切れ、長い素材の後半だけ音の性質が変わっていた。
 */
import { describe, expect, it } from 'vitest';
import * as ort from 'onnxruntime-web';
import { decodeProto, makeDfnStreamingGraph } from '../flavors/standard/voiceIsolation/dfnStreamingGraph';
import { createDfnStatefulRunner, DFN_MODEL_NAMES } from '../flavors/standard/voiceIsolation/dfnStatefulRunner';
import { processDfnOffline, type DfnModelRunner } from '../flavors/standard/voiceIsolation/dfnDsp';

// アプリの型設定は Node の型を含めない（setTimeout などの型が変わるため）。ファイルの読み込みだけ動的に使う
const fsModuleName = 'node:fs';
const fs = (await import(/* @vite-ignore */ fsModuleName)) as { readFileSync(path: URL): Uint8Array };
const MODEL_DIR = new URL('../../public/models/deepfilternet3/', import.meta.url);
const modelBytes = Object.fromEntries(
  DFN_MODEL_NAMES.map((name) => [name, new Uint8Array(fs.readFileSync(new URL(`${name}.onnx`, MODEL_DIR)))]),
) as Record<(typeof DFN_MODEL_NAMES)[number], Uint8Array>;

ort.env.wasm.numThreads = 1;
const createSession = (bytes: Uint8Array) => ort.InferenceSession.create(bytes, { logSeverityLevel: 3 });

/** 声らしい音（倍音の強弱）と雑音を混ぜた 3 秒の音 */
function testSignal(seconds = 3): Float32Array {
  const out = new Float32Array(48000 * seconds);
  let seed = 3;
  for (let i = 0; i < out.length; i++) {
    const t = i / 48000;
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const envelope = 0.5 + 0.5 * Math.sin(2 * Math.PI * 1.7 * t);
    let voice = 0;
    for (let h = 1; h <= 8; h++) voice += Math.sin(2 * Math.PI * 180 * h * t) / h;
    out[i] = 0.15 * envelope * voice + 0.05 * (seed / 2147483648 - 0.5);
  }
  return out;
}

/** 元のモデルで、時系列を通しで計算する（区切らない） */
async function createWholeRunner(): Promise<DfnModelRunner> {
  const [enc, erbDec, dfDec] = await Promise.all(DFN_MODEL_NAMES.map((name) => createSession(modelBytes[name])));
  return async (featErb, featSpec, frames) => {
    const e = await enc.run({
      feat_erb: new ort.Tensor('float32', featErb, [1, 1, frames, 32]),
      feat_spec: new ort.Tensor('float32', featSpec, [1, 2, frames, 96]),
    });
    const m = await erbDec.run({ emb: e.emb, e3: e.e3, e2: e.e2, e1: e.e1, e0: e.e0 });
    const d = await dfDec.run({ emb: e.emb, c0: e.c0 }, ['coefs']);
    return {
      mask: Float32Array.from(m[erbDec.outputNames[0]].data as Float32Array),
      coefs: Float32Array.from(d.coefs.data as Float32Array),
      lsnr: Float32Array.from(e.lsnr.data as Float32Array),
    };
  };
}

describe('区切っても状態をつなげるモデル（dfnStreamingGraph）', () => {
  it('GRU の状態を入出力に出し、時間方向の Pad だけを Identity にする', () => {
    const enc = makeDfnStreamingGraph(modelBytes.enc, 'enc');
    const erbDec = makeDfnStreamingGraph(modelBytes.erb_dec, 'erb_dec');
    const dfDec = makeDfnStreamingGraph(modelBytes.df_dec, 'df_dec');
    expect([enc.states.length, erbDec.states.length, dfDec.states.length]).toEqual([1, 2, 2]);
    expect([enc.removedTimePads, erbDec.removedTimePads, dfDec.removedTimePads]).toEqual([2, 0, 1]);
    expect(enc.states[0]).toMatchObject({ input: 'enc_h_in_0', hiddenSize: 256 });
    // 書き換えたモデルも ONNX として読める（グラフの入力に状態が増えている）
    const graph = decodeProto(decodeProto(enc.bytes).find((f) => f.no === 7)!.bytes!);
    const inputNames = graph
      .filter((f) => f.no === 11)
      .map((f) => new TextDecoder().decode(decodeProto(f.bytes!).find((x) => x.no === 1)!.bytes!));
    expect(inputNames).toEqual(expect.arrayContaining(['feat_erb', 'feat_spec', 'enc_h_in_0']));
  });

  it('区切って実行した結果が、通しで実行した結果と一致する（区切りの長さによらない）', async () => {
    const input = testSignal();
    const whole = await processDfnOffline(input, await createWholeRunner(), { chunkFrames: 1e9 });
    const stateful = await createDfnStatefulRunner(modelBytes, createSession, ort.Tensor);
    for (const chunkFrames of [37, 120]) {
      const chunked = await processDfnOffline(input, stateful, { chunkFrames });
      let maxDiff = 0;
      for (let i = 0; i < whole.length; i++) maxDiff = Math.max(maxDiff, Math.abs(whole[i] - chunked[i]));
      expect(maxDiff).toBeLessThan(1e-5);
    }
    // 同じ runner で続けて別の音を処理しても、前の音の状態を持ち越さない
    const again = await processDfnOffline(input, stateful, { chunkFrames: 37 });
    expect(Array.from(again.subarray(0, 4800))).toEqual(Array.from((await processDfnOffline(input, stateful, { chunkFrames: 120 })).subarray(0, 4800)));
  }, 60_000);
});
