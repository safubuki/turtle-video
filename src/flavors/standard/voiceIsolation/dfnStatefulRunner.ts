/**
 * @file dfnStatefulRunner.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description DeepFilterNet3 を「区切っても状態をつなげる」形で動かす実行部（onnxruntime の読み込みとは分ける）。
 *
 * モデルを dfnStreamingGraph.ts で書き換え、区切りごとに GRU の状態と直前のフレーム
 * （enc の入力 2 フレーム・df_dec の c0 の 4 フレーム）を次の区切りへ渡す。区切りの長さによらず、
 * 時系列を通しで計算したのと同じ結果になる（メモリは区切りの長さで決まる）。
 * onnxruntime は呼び出し側から渡す（ブラウザは WASM 版、Node の検証・テストは Node 版）。
 */
import type { InferenceSession, Tensor } from 'onnxruntime-common';
import { DFN_CONFIG, type DfnModelRunner } from './dfnDsp';
import { makeDfnStreamingGraph, type DfnStreamingGraph } from './dfnStreamingGraph';

export const DFN_MODEL_NAMES = ['enc', 'erb_dec', 'df_dec'] as const;

/** enc の最初の畳み込み（時間 3）に要る過去フレーム */
const ENC_CONTEXT_FRAMES = 2;
/** df_dec の df_convp（時間 5）に要る過去フレーム */
const DF_CONTEXT_FRAMES = 4;
/** c0 のチャンネル数（config.ini の conv_ch） */
const CONV_CHANNELS = 64;

/** float32 のテンソルを作る（onnxruntime の Tensor） */
export type TensorConstructor = new (type: 'float32', data: Float32Array, dims: readonly number[]) => Tensor;

interface StatefulSession {
  session: InferenceSession;
  graph: DfnStreamingGraph;
  states: Map<string, Float32Array>;
}

/** ONNX のバイト列から、区切っても状態をつなげるセッションを作る（Node での検証にも使う） */
export async function createDfnStatefulRunner(
  modelBytes: Record<(typeof DFN_MODEL_NAMES)[number], Uint8Array>,
  createSession: (bytes: Uint8Array) => Promise<InferenceSession>,
  tensor: TensorConstructor,
): Promise<DfnModelRunner> {
  const [enc, erbDec, dfDec] = await Promise.all(DFN_MODEL_NAMES.map(async (name): Promise<StatefulSession> => {
    const graph = makeDfnStreamingGraph(modelBytes[name], name);
    return { session: await createSession(graph.bytes), graph, states: new Map() };
  }));
  const { nbErb, nbDf } = DFN_CONFIG;
  let ctxErb = new Float32Array(ENC_CONTEXT_FRAMES * nbErb);
  let ctxRe = new Float32Array(ENC_CONTEXT_FRAMES * nbDf);
  let ctxIm = new Float32Array(ENC_CONTEXT_FRAMES * nbDf);
  let ctxC0 = new Float32Array(CONV_CHANNELS * DF_CONTEXT_FRAMES * nbDf);

  const reset = () => {
    for (const model of [enc, erbDec, dfDec]) {
      model.states.clear();
      for (const state of model.graph.states) model.states.set(state.input, new Float32Array(state.hiddenSize));
    }
    ctxErb = new Float32Array(ENC_CONTEXT_FRAMES * nbErb);
    ctxRe = new Float32Array(ENC_CONTEXT_FRAMES * nbDf);
    ctxIm = new Float32Array(ENC_CONTEXT_FRAMES * nbDf);
    ctxC0 = new Float32Array(CONV_CHANNELS * DF_CONTEXT_FRAMES * nbDf);
  };
  reset();

  const stateFeeds = (model: StatefulSession): Record<string, Tensor> => {
    const feeds: Record<string, Tensor> = {};
    for (const state of model.graph.states) {
      feeds[state.input] = new tensor('float32', model.states.get(state.input)!, [1, 1, state.hiddenSize]);
    }
    return feeds;
  };
  const keepStates = (model: StatefulSession, outputs: InferenceSession.OnnxValueMapType) => {
    for (const state of model.graph.states) {
      model.states.set(state.input, Float32Array.from(outputs[state.output].data as Float32Array));
    }
  };
  const stateOutputs = (model: StatefulSession) => model.graph.states.map((state) => state.output);

  const run = async (featErb: Float32Array, featSpec: Float32Array, frames: number) => {
    const encFrames = frames + ENC_CONTEXT_FRAMES;
    // 直前の区切りの最後の 2 フレームを先頭に付ける（最初の区切りは 0＝元の Pad と同じ）
    const erbIn = new Float32Array(encFrames * nbErb);
    erbIn.set(ctxErb, 0);
    erbIn.set(featErb, ENC_CONTEXT_FRAMES * nbErb);
    const specIn = new Float32Array(2 * encFrames * nbDf);
    specIn.set(ctxRe, 0);
    specIn.set(featSpec.subarray(0, frames * nbDf), ENC_CONTEXT_FRAMES * nbDf);
    specIn.set(ctxIm, encFrames * nbDf);
    specIn.set(featSpec.subarray(frames * nbDf), encFrames * nbDf + ENC_CONTEXT_FRAMES * nbDf);
    ctxErb = erbIn.slice(frames * nbErb);
    ctxRe = specIn.slice(frames * nbDf, encFrames * nbDf);
    ctxIm = specIn.slice(encFrames * nbDf + frames * nbDf);

    const encOut = await enc.session.run({
      feat_erb: new tensor('float32', erbIn, [1, 1, encFrames, nbErb]),
      feat_spec: new tensor('float32', specIn, [1, 2, encFrames, nbDf]),
      ...stateFeeds(enc),
    });
    keepStates(enc, encOut);
    const { e0, e1, e2, e3, emb, c0, lsnr } = encOut;

    // c0 の各チャンネルの先頭に、直前の区切りの最後の 4 フレームを付ける
    const dfFrames = frames + DF_CONTEXT_FRAMES;
    const c0Data = c0.data as Float32Array;
    const c0In = new Float32Array(CONV_CHANNELS * dfFrames * nbDf);
    const nextCtxC0 = new Float32Array(CONV_CHANNELS * DF_CONTEXT_FRAMES * nbDf);
    for (let ch = 0; ch < CONV_CHANNELS; ch++) {
      const base = ch * dfFrames * nbDf;
      c0In.set(ctxC0.subarray(ch * DF_CONTEXT_FRAMES * nbDf, (ch + 1) * DF_CONTEXT_FRAMES * nbDf), base);
      c0In.set(c0Data.subarray(ch * frames * nbDf, (ch + 1) * frames * nbDf), base + DF_CONTEXT_FRAMES * nbDf);
      nextCtxC0.set(c0In.subarray(base + frames * nbDf, base + dfFrames * nbDf), ch * DF_CONTEXT_FRAMES * nbDf);
    }
    ctxC0 = nextCtxC0;

    // WASM の実行は 1 本ずつ（同時に run すると失敗することがある）
    const erbOut = await erbDec.session.run({ emb, e3, e2, e1, e0, ...stateFeeds(erbDec) });
    keepStates(erbDec, erbOut);
    const dfOut = await dfDec.session.run(
      { emb, c0: new tensor('float32', c0In, [1, CONV_CHANNELS, dfFrames, nbDf]), ...stateFeeds(dfDec) },
      ['coefs', ...stateOutputs(dfDec)],
    );
    keepStates(dfDec, dfOut);

    const maskName = erbDec.session.outputNames.find((name) => !stateOutputs(erbDec).includes(name))!;
    const mask = Float32Array.from(erbOut[maskName].data as Float32Array);
    const coefs = Float32Array.from(dfOut.coefs.data as Float32Array);
    const lsnrData = Float32Array.from(lsnr.data as Float32Array);
    for (const tensorValue of [...Object.values(encOut), ...Object.values(erbOut), ...Object.values(dfOut)]) {
      tensorValue.dispose();
    }
    return { mask, coefs, lsnr: lsnrData };
  };

  return Object.assign(run, { stateful: true as const, reset });
}
