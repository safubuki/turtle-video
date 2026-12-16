/**
 * @file dfnDsp.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description DeepFilterNet3（声の強調）の信号処理を、オフラインの一括処理として TypeScript で再現する。
 *
 * 上流 libDF（Rust・MIT / Apache-2.0、https://github.com/Rikorose/DeepFilterNet）の
 * `lib.rs`（STFT・ERB 特徴・正規化）と `tract.rs`（マスク・Deep Filtering・LSNR による段の切り替え）を、
 * ストリーミング（1 フレームずつ）と同じ結果になるよう並べ直したもの。ニューラルネット本体
 * （enc / erb_dec / df_dec の 3 つの ONNX）の実行は `DfnModelRunner` として外から渡す。
 *
 * ストリーミングとの対応（ステップ n = 入力フレーム n を読んだ時点）:
 * - 特徴量はステップ n のスペクトル X[n] から作る（正規化の状態は前のフレームから続く）。
 * - ステップ n のマスク・係数は X[n−2] に掛ける（conv_lookahead = 2）。
 * - Deep Filtering は低域 96 ビンを X[n−4..n]（雑音入り）から作り、高域はマスク後の X[n−2] を使う。
 * - 出力は入力より 1440 サンプル（先読み 2 フレーム＋合成 1 フレーム）遅れるので、取り除いて同じ長さで返す。
 */

/** DeepFilterNet3 の設定（公式モデルの config.ini と同じ値） */
export const DFN_CONFIG = {
  sampleRate: 48000,
  fftSize: 960,
  hopSize: 480,
  nbErb: 32,
  nbDf: 96,
  minNbErbFreqs: 2,
  dfOrder: 5,
  convLookahead: 2,
  /** calc_norm_alpha(48000, 480, tau=1) と同じ（exp(−0.01) を 3 桁に丸めた値） */
  normAlpha: 0.99,
  /** LSNR がこれ未満なら雑音だけとみなしてゼロのマスク（CLI の既定） */
  minDbThresh: -15,
  /** LSNR がこれより大きいならきれいな声とみなして何もしない（CLI の既定） */
  maxDbErbThresh: 35,
  /** LSNR がこれより大きいなら Deep Filtering を省く（CLI の既定） */
  maxDbDfThresh: 35,
} as const;

export const DFN_FREQ_SIZE = DFN_CONFIG.fftSize / 2 + 1;
/** 出力の遅れ（サンプル）: 先読み 2 フレーム＋合成の 1 フレーム */
export const DFN_DELAY_SAMPLES = DFN_CONFIG.convLookahead * DFN_CONFIG.hopSize
  + (DFN_CONFIG.fftSize - DFN_CONFIG.hopSize);

const MEAN_NORM_INIT: readonly [number, number] = [-60, -90];
const UNIT_NORM_INIT: readonly [number, number] = [0.001, 0.0001];

/** モデル 1 回分の出力（T フレーム分） */
export interface DfnModelOutputs {
  /** ERB 帯ごとのゲイン [T][32] */
  mask: Float32Array;
  /** Deep Filtering 係数 [T][96][5][re, im] */
  coefs: Float32Array;
  /** 局所 SNR の推定（dB）[T] */
  lsnr: Float32Array;
}

/**
 * ニューラルネットの実行。featErb は [T][32]、featSpec は [2][T][96]（実部の面の後に虚部の面）。
 * enc → erb_dec / df_dec を通して T フレーム分の出力を返す。
 *
 * `stateful` の実行は、区切りをまたいで GRU の状態と過去フレームを持ち越す（dfnStatefulRunner.ts）。
 * このときは区切って呼んでも通しの計算と同じになるので、慣らし区間を使わない。`reset` で新しい音の先頭へ戻す。
 * 状態を持たない実行（テストの偽物など）は、区切りごとに先頭から計算し直す前提で慣らし区間を付ける。
 */
export type DfnModelRunner = ((
  featErb: Float32Array,
  featSpec: Float32Array,
  frames: number,
) => Promise<DfnModelOutputs>) & {
  stateful?: boolean;
  reset?: () => void;
};

export interface DfnProcessOptions {
  /**
   * 1 回のモデル実行で出力を採用するフレーム数（既定 1000 = 10 秒）。メモリは区切りの長さで決まる。
   * 状態を持ち越す実行（stateful）なら、区切っても結果は通しの計算と同じ。
   */
  chunkFrames?: number;
  /**
   * 状態を持たない実行のとき、区切りの前に付けて捨てる慣らし区間（既定 500 = 5 秒）。
   * GRU は長い履歴に頼るので、慣らしでは通しの計算に近づくだけで同じにはならない。stateful では使わない。
   */
  warmupFrames?: number;
  /** 進み具合（0〜1） */
  onProgress?: (ratio: number) => void;
  /** true を返したら中断する */
  shouldAbort?: () => boolean;
}

// ---------------------------------------------------------------------------
// FFT（960 点。KissFFT と同じ混合基数の再帰。順方向は exp(−2πi kn/N)、正規化なし）

interface FftPlan {
  n: number;
  factors: number[];
  twRe: Float64Array;
  twIm: Float64Array;
}

function factorize(n: number): number[] {
  const factors: number[] = [];
  let p = 4;
  let rest = n;
  const floorSqrt = Math.floor(Math.sqrt(n));
  do {
    while (rest % p !== 0) {
      if (p === 4) p = 2;
      else if (p === 2) p = 3;
      else p += 2;
      if (p > floorSqrt) p = rest;
    }
    rest /= p;
    factors.push(p, rest);
  } while (rest > 1);
  return factors;
}

export function createFftPlan(n: number): FftPlan {
  const twRe = new Float64Array(n);
  const twIm = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const phase = (-2 * Math.PI * i) / n;
    twRe[i] = Math.cos(phase);
    twIm[i] = Math.sin(phase);
  }
  return { n, factors: factorize(n), twRe, twIm };
}

function fftWork(
  plan: FftPlan,
  outRe: Float64Array, outIm: Float64Array, outOff: number,
  inRe: Float64Array, inIm: Float64Array, inOff: number,
  fstride: number, factorIndex: number,
  scratchRe: Float64Array, scratchIm: Float64Array,
): void {
  const p = plan.factors[factorIndex];
  const m = plan.factors[factorIndex + 1];
  if (m === 1) {
    for (let q = 0; q < p; q++) {
      outRe[outOff + q] = inRe[inOff + q * fstride];
      outIm[outOff + q] = inIm[inOff + q * fstride];
    }
  } else {
    for (let q = 0; q < p; q++) {
      fftWork(plan, outRe, outIm, outOff + q * m, inRe, inIm, inOff + q * fstride, fstride * p, factorIndex + 2, scratchRe, scratchIm);
    }
  }
  // 汎用の基数 p のバタフライ
  const n = plan.n;
  for (let u = 0; u < m; u++) {
    for (let q1 = 0; q1 < p; q1++) {
      scratchRe[q1] = outRe[outOff + u + q1 * m];
      scratchIm[q1] = outIm[outOff + u + q1 * m];
    }
    for (let q1 = 0; q1 < p; q1++) {
      const k = u + q1 * m;
      let accRe = scratchRe[0];
      let accIm = scratchIm[0];
      let tw = 0;
      for (let q = 1; q < p; q++) {
        tw += fstride * k;
        tw %= n;
        const wr = plan.twRe[tw];
        const wi = plan.twIm[tw];
        accRe += scratchRe[q] * wr - scratchIm[q] * wi;
        accIm += scratchRe[q] * wi + scratchIm[q] * wr;
      }
      outRe[outOff + k] = accRe;
      outIm[outOff + k] = accIm;
    }
  }
}

/** 複素 FFT（順方向・正規化なし）。入力と出力は別の配列にする */
export function fftComplex(
  plan: FftPlan,
  inRe: Float64Array, inIm: Float64Array,
  outRe: Float64Array, outIm: Float64Array,
): void {
  const maxRadix = Math.max(...plan.factors.filter((_, i) => i % 2 === 0));
  const scratchRe = new Float64Array(maxRadix);
  const scratchIm = new Float64Array(maxRadix);
  fftWork(plan, outRe, outIm, 0, inRe, inIm, 0, 1, 0, scratchRe, scratchIm);
}

// ---------------------------------------------------------------------------
// ERB 帯・窓

function freq2erb(freqHz: number): number {
  return 9.265 * Math.log1p(freqHz / (24.7 * 9.265));
}

function erb2freq(nErb: number): number {
  return 24.7 * 9.265 * (Math.exp(nErb / 9.265) - 1);
}

/** ERB 帯ごとの周波数ビン数（libDF の erb_fb と同じ。合計は fftSize/2+1） */
export function computeErbBandWidths(
  sampleRate = DFN_CONFIG.sampleRate,
  fftSize = DFN_CONFIG.fftSize,
  nbBands = DFN_CONFIG.nbErb,
  minNbFreqs = DFN_CONFIG.minNbErbFreqs,
): number[] {
  const f32 = Math.fround;
  const nyq = Math.floor(sampleRate / 2);
  const freqWidth = f32(sampleRate / fftSize);
  const erbLow = f32(freq2erb(0));
  const erbHigh = f32(freq2erb(nyq));
  const step = f32((erbHigh - erbLow) / nbBands);
  const widths = new Array<number>(nbBands).fill(0);
  let prevFreq = 0;
  let freqOver = 0;
  for (let i = 1; i <= nbBands; i++) {
    const f = f32(erb2freq(f32(erbLow + f32(i * step))));
    const fb = Math.round(f32(f / freqWidth));
    let nbFreqs = fb - prevFreq - freqOver;
    if (nbFreqs < minNbFreqs) {
      freqOver = minNbFreqs - nbFreqs;
      nbFreqs = minNbFreqs;
    } else {
      freqOver = 0;
    }
    widths[i - 1] = nbFreqs;
    prevFreq = fb;
  }
  widths[nbBands - 1] += 1;
  const tooLarge = widths.reduce((s, w) => s + w, 0) - (fftSize / 2 + 1);
  if (tooLarge > 0) widths[nbBands - 1] -= tooLarge;
  return widths;
}

/** vorbis 窓 sin(π/2·sin²(π(n+0.5)/N))（libDF と同じ） */
export function createVorbisWindow(fftSize = DFN_CONFIG.fftSize): Float64Array {
  const half = fftSize / 2;
  const window = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    const s = Math.sin((0.5 * Math.PI * (i + 0.5)) / half);
    window[i] = Math.fround(Math.sin(0.5 * Math.PI * s * s));
  }
  return window;
}

// ---------------------------------------------------------------------------
// 分析・合成（1 フレームずつ。libDF の frame_analysis / frame_synthesis と同じ）

export interface DfnStft {
  analysis(input: Float32Array | Float64Array, inputOffset: number, outRe: Float64Array, outIm: Float64Array): void;
  synthesis(specRe: Float64Array, specIm: Float64Array, output: Float32Array, outputOffset: number): void;
}

export function createDfnStft(): DfnStft {
  const { fftSize, hopSize } = DFN_CONFIG;
  const plan = createFftPlan(fftSize);
  const window = createVorbisWindow(fftSize);
  const wnorm = 1 / ((fftSize * fftSize) / (2 * hopSize));
  const analysisMem = new Float64Array(fftSize - hopSize);
  const synthesisMem = new Float64Array(fftSize - hopSize);
  const bufRe = new Float64Array(fftSize);
  const bufIm = new Float64Array(fftSize);
  const fullRe = new Float64Array(fftSize);
  const fullIm = new Float64Array(fftSize);
  const memLen = fftSize - hopSize;

  return {
    analysis(input, inputOffset, outRe, outIm) {
      for (let i = 0; i < memLen; i++) {
        bufRe[i] = analysisMem[i] * window[i];
      }
      for (let i = 0; i < hopSize; i++) {
        const x = inputOffset + i < input.length ? input[inputOffset + i] : 0;
        bufRe[memLen + i] = x * window[memLen + i];
      }
      bufIm.fill(0);
      // 次のフレームのために今回の入力を覚える（hop = fft/2 なので丸ごと入れ替え）
      for (let i = 0; i < hopSize; i++) {
        analysisMem[memLen - hopSize + i] = inputOffset + i < input.length ? input[inputOffset + i] : 0;
      }
      fftComplex(plan, bufRe, bufIm, fullRe, fullIm);
      for (let k = 0; k < DFN_FREQ_SIZE; k++) {
        outRe[k] = fullRe[k] * wnorm;
        outIm[k] = fullIm[k] * wnorm;
      }
    },
    synthesis(specRe, specIm, output, outputOffset) {
      // エルミート対称に広げて逆 FFT（ifft(X) = conj(fft(conj(X)))・正規化なし）。DC とナイキストの虚部は使わない
      bufRe[0] = specRe[0];
      bufIm[0] = 0;
      const nyq = fftSize / 2;
      bufRe[nyq] = specRe[nyq];
      bufIm[nyq] = 0;
      for (let k = 1; k < nyq; k++) {
        bufRe[k] = specRe[k];
        bufIm[k] = -specIm[k];
        bufRe[fftSize - k] = specRe[k];
        bufIm[fftSize - k] = specIm[k];
      }
      fftComplex(plan, bufRe, bufIm, fullRe, fullIm);
      for (let i = 0; i < fftSize; i++) fullRe[i] *= window[i];
      for (let i = 0; i < hopSize; i++) {
        output[outputOffset + i] = fullRe[i] + synthesisMem[i];
      }
      for (let i = 0; i < memLen; i++) synthesisMem[i] = fullRe[hopSize + i];
    },
  };
}

// ---------------------------------------------------------------------------
// 特徴量（libDF の feat_erb / feat_cplx と同じ。正規化の状態はフレームをまたいで続く）

export interface DfnFeatureState {
  meanNorm: Float64Array;
  unitNorm: Float64Array;
}

function linspace(from: number, to: number, n: number): Float64Array {
  const out = new Float64Array(n);
  const step = (to - from) / (n - 1);
  for (let i = 0; i < n; i++) out[i] = from + i * step;
  return out;
}

export function createDfnFeatureState(): DfnFeatureState {
  return {
    meanNorm: linspace(MEAN_NORM_INIT[0], MEAN_NORM_INIT[1], DFN_CONFIG.nbErb),
    unitNorm: linspace(UNIT_NORM_INIT[0], UNIT_NORM_INIT[1], DFN_CONFIG.nbDf),
  };
}

export function computeDfnFeatures(
  specRe: Float64Array,
  specIm: Float64Array,
  erbWidths: readonly number[],
  state: DfnFeatureState,
  erbOut: Float32Array, erbOffset: number,
  specOutRe: Float32Array, specOutIm: Float32Array, specOffset: number,
  alpha = DFN_CONFIG.normAlpha,
): void {
  let bin = 0;
  for (let b = 0; b < erbWidths.length; b++) {
    const width = erbWidths[b];
    let power = 0;
    for (let j = 0; j < width; j++, bin++) {
      power += specRe[bin] * specRe[bin] + specIm[bin] * specIm[bin];
    }
    let db = Math.log10(power / width + 1e-10) * 10;
    state.meanNorm[b] = db * (1 - alpha) + state.meanNorm[b] * alpha;
    db = (db - state.meanNorm[b]) / 40;
    erbOut[erbOffset + b] = db;
  }
  for (let f = 0; f < DFN_CONFIG.nbDf; f++) {
    const re = specRe[f];
    const im = specIm[f];
    state.unitNorm[f] = Math.hypot(re, im) * (1 - alpha) + state.unitNorm[f] * alpha;
    const s = Math.sqrt(state.unitNorm[f]);
    specOutRe[specOffset + f] = re / s;
    specOutIm[specOffset + f] = im / s;
  }
}

// ---------------------------------------------------------------------------
// オフライン一括処理

/** 48kHz モノラルの音から、声だけを強調した音（同じ長さ）を作る */
export async function processDfnOffline(
  input: Float32Array,
  runModel: DfnModelRunner,
  options: DfnProcessOptions = {},
): Promise<Float32Array> {
  const { hopSize, nbErb, nbDf, dfOrder, convLookahead } = DFN_CONFIG;
  const chunkFrames = Math.max(1, options.chunkFrames ?? 1000);
  const stateful = runModel.stateful === true;
  const warmupFrames = stateful ? 0 : Math.max(0, options.warmupFrames ?? 500);
  if (stateful) runModel.reset?.();
  const length = input.length;
  const steps = Math.ceil((length + DFN_DELAY_SAMPLES) / hopSize);
  const erbWidths = computeErbBandWidths();

  // 1) 分析して特徴量を作る（全ステップ分。スペクトル自体は 2 回目の分析で作り直してメモリを抑える）
  const featErb = new Float32Array(steps * nbErb);
  const featRe = new Float32Array(steps * nbDf);
  const featIm = new Float32Array(steps * nbDf);
  const silent = new Uint8Array(steps);
  {
    const stft = createDfnStft();
    const state = createDfnFeatureState();
    const re = new Float64Array(DFN_FREQ_SIZE);
    const im = new Float64Array(DFN_FREQ_SIZE);
    let quietRun = 0;
    for (let n = 0; n < steps; n++) {
      const offset = n * hopSize;
      let energy = 0;
      for (let i = 0; i < hopSize; i++) {
        const x = offset + i < length ? input[offset + i] : 0;
        energy += x * x;
      }
      // libDF と同じ: 無音（平均二乗 < 1e-7）が 5 フレームを超えて続いたら出力を 0 にする
      quietRun = energy / hopSize < 1e-7 ? quietRun + 1 : 0;
      silent[n] = quietRun > 5 ? 1 : 0;
      stft.analysis(input, offset, re, im);
      computeDfnFeatures(re, im, erbWidths, state, featErb, n * nbErb, featRe, featIm, n * nbDf);
    }
  }

  // 2) 区切りごとにモデルを動かし、同じ分析をもう一度しながらマスクと Deep Filtering を掛けて合成する
  const output = new Float32Array(steps * hopSize);
  const stft = createDfnStft();
  const synth = createDfnStft();
  const ringRe: Float64Array[] = Array.from({ length: dfOrder }, () => new Float64Array(DFN_FREQ_SIZE));
  const ringIm: Float64Array[] = Array.from({ length: dfOrder }, () => new Float64Array(DFN_FREQ_SIZE));
  const outRe = new Float64Array(DFN_FREQ_SIZE);
  const outIm = new Float64Array(DFN_FREQ_SIZE);
  const gains = new Float64Array(DFN_FREQ_SIZE);
  // X[n−k] は ringRe[(n − k) mod dfOrder]（負の添え字は 0 のまま）
  const slot = (frame: number) => ((frame % dfOrder) + dfOrder) % dfOrder;

  for (let start = 0; start < steps; start += chunkFrames) {
    if (options.shouldAbort?.()) throw new Error('aborted');
    const end = Math.min(steps, start + chunkFrames);
    const runStart = Math.max(0, start - warmupFrames);
    const frames = end - runStart;
    const erbIn = featErb.subarray(runStart * nbErb, end * nbErb);
    const specIn = new Float32Array(2 * frames * nbDf);
    specIn.set(featRe.subarray(runStart * nbDf, end * nbDf), 0);
    specIn.set(featIm.subarray(runStart * nbDf, end * nbDf), frames * nbDf);
    const result = await runModel(Float32Array.from(erbIn), specIn, frames);

    for (let n = start; n < end; n++) {
      const t = n - runStart;
      const cur = slot(n);
      stft.analysis(input, n * hopSize, ringRe[cur], ringIm[cur]);
      if (silent[n]) {
        outRe.fill(0);
        outIm.fill(0);
        synth.synthesis(outRe, outIm, output, n * hopSize);
        continue;
      }
      const target = n - convLookahead;
      if (target >= 0) {
        outRe.set(ringRe[slot(target)]);
        outIm.set(ringIm[slot(target)]);
      } else {
        outRe.fill(0);
        outIm.fill(0);
      }
      const lsnr = result.lsnr[t];
      if (lsnr < DFN_CONFIG.minDbThresh) {
        outRe.fill(0);
        outIm.fill(0);
      } else if (lsnr <= DFN_CONFIG.maxDbErbThresh) {
        // ERB 帯のゲインを各ビンへ広げて掛ける
        let bin = 0;
        for (let b = 0; b < nbErb; b++) {
          const g = result.mask[t * nbErb + b];
          for (let j = 0; j < erbWidths[b]; j++, bin++) gains[bin] = g;
        }
        for (let k = 0; k < DFN_FREQ_SIZE; k++) {
          outRe[k] *= gains[k];
          outIm[k] *= gains[k];
        }
        if (lsnr <= DFN_CONFIG.maxDbDfThresh) {
          // 低域は雑音入りの X[n−4..n] から Deep Filtering で作り直す
          for (let f = 0; f < nbDf; f++) {
            let accRe = 0;
            let accIm = 0;
            for (let i = 0; i < dfOrder; i++) {
              const frame = n - (dfOrder - 1) + i;
              if (frame < 0) continue;
              const s = slot(frame);
              const c = ((t * nbDf + f) * dfOrder + i) * 2;
              const cr = result.coefs[c];
              const ci = result.coefs[c + 1];
              const xr = ringRe[s][f];
              const xi = ringIm[s][f];
              accRe += xr * cr - xi * ci;
              accIm += xr * ci + xi * cr;
            }
            outRe[f] = accRe;
            outIm[f] = accIm;
          }
        }
      }
      synth.synthesis(outRe, outIm, output, n * hopSize);
    }
    options.onProgress?.(end / steps);
  }

  // 遅れ（1440 サンプル）を取り除き、入力と同じ長さで返す
  return output.slice(DFN_DELAY_SAMPLES, DFN_DELAY_SAMPLES + length);
}
