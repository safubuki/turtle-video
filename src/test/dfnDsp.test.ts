/**
 * @file dfnDsp.test.ts
 * @description DeepFilterNet3 の信号処理（libDF の移植）: FFT・ERB 帯・分析と合成・オフライン一括処理の並べ方
 */
import { describe, expect, it } from 'vitest';
import {
  computeErbBandWidths,
  createDfnStft,
  createFftPlan,
  DFN_CONFIG,
  DFN_DELAY_SAMPLES,
  DFN_FREQ_SIZE,
  fftComplex,
  processDfnOffline,
  type DfnModelRunner,
} from '../flavors/standard/voiceIsolation/dfnDsp';

function noise(length: number, seed = 1): Float32Array {
  let s = seed;
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    s = (s * 1103515245 + 12345) % 2147483648;
    out[i] = (s / 2147483648 - 0.5) * 0.5;
  }
  return out;
}

/** フレームごとに決まる出力だけを返す（状態を持たない）モデル */
function statelessRunner(
  build: (t: number, featErb: Float32Array, frames: number) => { gain: number; centerTap: number; lsnr: number },
): DfnModelRunner {
  return async (featErb, _featSpec, frames) => {
    const mask = new Float32Array(frames * DFN_CONFIG.nbErb);
    const coefs = new Float32Array(frames * DFN_CONFIG.nbDf * DFN_CONFIG.dfOrder * 2);
    const lsnr = new Float32Array(frames);
    for (let t = 0; t < frames; t++) {
      const { gain, centerTap, lsnr: l } = build(t, featErb, frames);
      mask.fill(gain, t * DFN_CONFIG.nbErb, (t + 1) * DFN_CONFIG.nbErb);
      for (let f = 0; f < DFN_CONFIG.nbDf; f++) {
        coefs[((t * DFN_CONFIG.nbDf + f) * DFN_CONFIG.dfOrder + 2) * 2] = centerTap;
      }
      lsnr[t] = l;
    }
    return { mask, coefs, lsnr };
  };
}

const maxAbsDiff = (a: Float32Array, b: Float32Array, from = 0, to = a.length) => {
  let max = 0;
  for (let i = from; i < to; i++) max = Math.max(max, Math.abs(a[i] - b[i]));
  return max;
};

describe('FFT と ERB 帯', () => {
  it('960 点の混合基数 FFT は素直な DFT と一致する', () => {
    const n = 960;
    const plan = createFftPlan(n);
    const x = noise(n);
    const inRe = Float64Array.from(x);
    const inIm = new Float64Array(n);
    const outRe = new Float64Array(n);
    const outIm = new Float64Array(n);
    fftComplex(plan, inRe, inIm, outRe, outIm);
    for (const k of [0, 1, 7, 240, 479, 480, 959]) {
      let re = 0;
      let im = 0;
      for (let t = 0; t < n; t++) {
        re += x[t] * Math.cos((-2 * Math.PI * k * t) / n);
        im += x[t] * Math.sin((-2 * Math.PI * k * t) / n);
      }
      expect(outRe[k]).toBeCloseTo(re, 6);
      expect(outIm[k]).toBeCloseTo(im, 6);
    }
  });

  it('ERB 帯は 32 本・各 2 ビン以上・合計 481 ビン（fft/2+1）', () => {
    const widths = computeErbBandWidths();
    expect(widths).toHaveLength(32);
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(2);
    expect(widths.reduce((s, w) => s + w, 0)).toBe(DFN_FREQ_SIZE);
    // 高い帯ほど広い（低域は最小幅で詰まる）
    expect(widths[31]).toBeGreaterThan(widths[0]);
  });
});

describe('分析と合成', () => {
  it('分析→そのまま合成で、入力が 1 フレーム（480 サンプル）遅れて完全に戻る', () => {
    const input = noise(48000);
    const output = new Float32Array(input.length + 480);
    const ana = createDfnStft();
    const syn = createDfnStft();
    const re = new Float64Array(DFN_FREQ_SIZE);
    const im = new Float64Array(DFN_FREQ_SIZE);
    for (let n = 0; n * 480 < output.length; n++) {
      ana.analysis(input, n * 480, re, im);
      syn.synthesis(re, im, output, n * 480);
    }
    let max = 0;
    for (let i = 960; i < input.length; i++) max = Math.max(max, Math.abs(output[i + 480] - input[i]));
    expect(max).toBeLessThan(1e-5);
  });
});

describe('オフライン一括処理（ストリーミングと同じ並べ方）', () => {
  it('マスク 1・DF の中央タップ 1（= X[n−2]）なら、遅れを取り除いて入力がそのまま返る', async () => {
    const input = noise(48000 * 2);
    const output = await processDfnOffline(input, statelessRunner(() => ({ gain: 1, centerTap: 1, lsnr: 10 })));
    expect(output).toHaveLength(input.length);
    expect(maxAbsDiff(output, input, 960, input.length - 960)).toBeLessThan(1e-5);
    expect(DFN_DELAY_SAMPLES).toBe(1440);
  });

  it('マスクは高域、DF は低域を作る（低域だけ消すと高域が残る）', async () => {
    const input = noise(48000);
    // マスク 1・DF 係数 0 → 低域 96 ビン（〜4.8kHz）だけ 0 になる
    const output = await processDfnOffline(input, statelessRunner(() => ({ gain: 1, centerTap: 0, lsnr: 10 })));
    const energy = (a: Float32Array) => a.reduce((s, v) => s + v * v, 0);
    const ratio = energy(output) / energy(input);
    // 白色雑音なので 481 ビン中 96 ビン分（約 20%）が消える
    expect(ratio).toBeGreaterThan(0.7);
    expect(ratio).toBeLessThan(0.9);
  });

  it('LSNR が −15dB 未満は無音、35dB を超えると処理しない（CLI の既定）', async () => {
    const input = noise(48000);
    const silent = await processDfnOffline(input, statelessRunner(() => ({ gain: 1, centerTap: 1, lsnr: -20 })));
    expect(maxAbsDiff(silent, new Float32Array(input.length))).toBe(0);
    // マスク 0・係数 0 でも、LSNR が高ければ元の音がそのまま通る
    const passthrough = await processDfnOffline(input, statelessRunner(() => ({ gain: 0, centerTap: 0, lsnr: 40 })));
    expect(maxAbsDiff(passthrough, input, 960, input.length - 960)).toBeLessThan(1e-5);
  });

  it('無音が続く区間は 0 を返す', async () => {
    const input = new Float32Array(48000);
    input.set(noise(4800), 0);
    const output = await processDfnOffline(input, statelessRunner(() => ({ gain: 1, centerTap: 1, lsnr: 10 })));
    expect(maxAbsDiff(output, new Float32Array(input.length), 24000, 48000)).toBe(0);
  });

  it('区切って実行しても、各フレームに正しいモデル出力が対応する（区切りなしと同じ結果）', async () => {
    const input = noise(48000 * 3, 7);
    // そのフレームの特徴量で決まるゲイン（区切り位置がずれると結果が変わる）
    const runner = statelessRunner((t, featErb) => ({
      gain: 0.5 + 0.5 * Math.tanh(featErb[t * DFN_CONFIG.nbErb + 3]),
      centerTap: 1,
      lsnr: 10,
    }));
    const progress: number[] = [];
    const whole = await processDfnOffline(input, runner, { chunkFrames: 100000 });
    const chunked = await processDfnOffline(input, runner, {
      chunkFrames: 37,
      warmupFrames: 5,
      onProgress: (r) => progress.push(r),
    });
    expect(maxAbsDiff(chunked, whole)).toBeLessThan(1e-6);
    expect(progress[progress.length - 1]).toBe(1);
    expect(progress.length).toBeGreaterThan(5);
  });

  it('中断を求められたら途中で止める', async () => {
    const input = noise(48000 * 3);
    let calls = 0;
    await expect(processDfnOffline(input, statelessRunner(() => ({ gain: 1, centerTap: 1, lsnr: 10 })), {
      chunkFrames: 50,
      shouldAbort: () => ++calls > 2,
    })).rejects.toThrow('aborted');
  });
});
