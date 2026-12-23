/**
 * @file voiceRemovalDsp.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 「人の声の除去」: 分けた声（モノラル）を使って、元の音の各チャンネルから声を取り除いた音を作る。AI は使わない。
 *
 * 単純な「元の音 − 声」だと、AI が声を少し小さく見積もった分と、左右で声の大きさが違う分が残り、声がうっすら聞こえる
 * （正解のある合成音で、話している所の声の残りが −10〜−17dB）。そこで周波数ごとに次の 2 段で消す。
 * 1. 合わせて引く: 近くの時間・周波数で、元の音に含まれる声の大きさと位相を相関で求め（倍率 H）、H × 声 を引く。
 * 2. 残りを抑える: 声が入っていた成分は、引き残しと部屋の響きが残っているとみなして強く抑える（全チャンネル共通の倍率 M。
 *    左右の定位を保つ）。部屋の響きは AI が声として拾わず 1 段目では引けないので、声のあとしばらく尾を引くとみなす。
 * 「声が聞こえないこと」を優先した強さにしてある。響きの無い声 4 例・響きのある声 4 例の合成音で、話している所の声の残りは
 * −20〜−35dB（平均 −29dB）。代わりに、話している最中は残した音も平均 5dB ほど小さくなる（声の無い所は平均 −1dB、
 * 声の無い音楽だけなら平均 −0.3dB）。弱めたいときは、画面の強さを下げて元の音を混ぜる。
 */

const FFT_SIZE = 2048;
const HOP_SIZE = FFT_SIZE / 4;
const FREQ_SIZE = FFT_SIZE / 2 + 1;
/** 倍率 H を求める時間の幅（前後のフレーム数。1 フレーム約 10.7ms） */
const GAIN_TIME_RADIUS = 4;
/** 倍率 H を求める周波数の幅（前後のビン数の下限と、周波数に対する割合） */
const GAIN_FREQ_RADIUS_MIN = 2;
const GAIN_FREQ_RADIUS_RATIO = 0.03;
/** 倍率 H の上限（AI の声の縮みと左右の差を足しても 2 倍に届かない） */
const GAIN_LIMIT = 2;
/** 引いた声のこの倍率（パワー）を、引き残しとみなして抑える。大きいほど声は消えるが、同時に鳴っている音も小さくなる */
const RESIDUAL_POWER_RATIO = 10;
/** 部屋の響き: 引いた声が 1 フレーム（約 10.7ms）ごとにこの割合（パワー）で減りながら残るとみなす（60dB 減るまで約 0.9 秒） */
const TAIL_DECAY = 0.85;
/** 響きの尾のこの倍率（パワー）も抑える */
const TAIL_POWER_RATIO = 10;
/** 無音での 0 割りを防ぐ値（窓を掛けた FFT のパワー。約 −100dBFS 相当） */
const POWER_FLOOR = 1e-7;

/** 2 のべき乗の複素 FFT（その場で計算・正規化なし） */
function createFft(size: number): (re: Float64Array, im: Float64Array) => void {
  const reversed = new Uint32Array(size);
  for (let i = 0, j = 0; i < size; i++) {
    reversed[i] = j;
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j |= bit;
  }
  const cos = new Float64Array(size / 2);
  const sin = new Float64Array(size / 2);
  for (let i = 0; i < size / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / size);
    sin[i] = -Math.sin((2 * Math.PI * i) / size);
  }
  return (re, im) => {
    for (let i = 0; i < size; i++) {
      const j = reversed[i];
      if (j <= i) continue;
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
    for (let length = 2; length <= size; length <<= 1) {
      const half = length >> 1;
      const stride = size / length;
      for (let start = 0; start < size; start += length) {
        for (let k = 0; k < half; k++) {
          const wr = cos[k * stride];
          const wi = sin[k * stride];
          const a = start + k;
          const b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
  };
}

interface FrameSlot {
  /** チャンネルごとの元の音のスペクトル。引いたあとは、声を引いた残り（D） */
  re: Float64Array[];
  im: Float64Array[];
  voiceRe: Float64Array;
  voiceIm: Float64Array;
  /** 声との相関（チャンネルごと）と、声のパワー */
  crossRe: Float64Array[];
  crossIm: Float64Array[];
  voicePower: Float64Array;
  /** 引いたあとの残りと、引いた声のパワー（全チャンネルの合計） */
  restPower: Float64Array;
  removedPower: Float64Array;
}

/**
 * 元の音の各チャンネルから声を取り除いた音（同じチャンネル数・同じ長さ）を作る。
 * voice は同じ時間軸のモノラルの声（短ければ残りは声なしとして扱う）。
 */
export function removeVoiceFromChannels(
  channels: readonly Float32Array[],
  voice: Float32Array,
): Float32Array[] {
  const channelCount = channels.length;
  const length = channels.reduce((max, ch) => Math.max(max, ch.length), 0);
  const outputs = channels.map((ch) => new Float32Array(ch.length));
  if (channelCount === 0 || length === 0) return outputs;

  const fft = createFft(FFT_SIZE);
  const window = new Float64Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) window[i] = Math.sin((Math.PI * (i + 0.5)) / FFT_SIZE);
  // 窓 2 回分（sin²）を 1/4 ずつずらして足すと 2 になる
  const synthesisScale = 1 / (FFT_SIZE * 2);
  const radius = new Uint16Array(FREQ_SIZE);
  for (let f = 0; f < FREQ_SIZE; f++) radius[f] = Math.max(GAIN_FREQ_RADIUS_MIN, Math.round(f * GAIN_FREQ_RADIUS_RATIO));

  const ringSize = GAIN_TIME_RADIUS * 2 + 4;
  const perChannel = () => Array.from({ length: channelCount }, () => new Float64Array(FREQ_SIZE));
  const ring: FrameSlot[] = Array.from({ length: ringSize }, () => ({
    re: perChannel(),
    im: perChannel(),
    voiceRe: new Float64Array(FREQ_SIZE),
    voiceIm: new Float64Array(FREQ_SIZE),
    crossRe: perChannel(),
    crossIm: perChannel(),
    voicePower: new Float64Array(FREQ_SIZE),
    restPower: new Float64Array(FREQ_SIZE),
    removedPower: new Float64Array(FREQ_SIZE),
  }));
  const slotOf = (frame: number) => ring[((frame % ringSize) + ringSize) % ringSize];

  const bufRe = new Float64Array(FFT_SIZE);
  const bufIm = new Float64Array(FFT_SIZE);
  const zero = new Float32Array(0);

  /** 実数の信号 2 本を 1 回の FFT で分析する */
  const analyzePair = (
    a: Float32Array, b: Float32Array, offset: number,
    aRe: Float64Array, aIm: Float64Array, bRe: Float64Array, bIm: Float64Array,
  ) => {
    for (let i = 0; i < FFT_SIZE; i++) {
      const k = offset + i;
      const w = window[i];
      bufRe[i] = k >= 0 && k < a.length ? a[k] * w : 0;
      bufIm[i] = k >= 0 && k < b.length ? b[k] * w : 0;
    }
    fft(bufRe, bufIm);
    for (let f = 0; f < FREQ_SIZE; f++) {
      const g = f === 0 ? 0 : FFT_SIZE - f;
      aRe[f] = (bufRe[f] + bufRe[g]) / 2;
      aIm[f] = (bufIm[f] - bufIm[g]) / 2;
      bRe[f] = (bufIm[f] + bufIm[g]) / 2;
      bIm[f] = (bufRe[g] - bufRe[f]) / 2;
    }
  };
  const scratchRe = new Float64Array(FREQ_SIZE);
  const scratchIm = new Float64Array(FREQ_SIZE);

  const analyzeFrame = (frame: number, offset: number) => {
    const slot = slotOf(frame);
    // 信号は 声・チャンネル 0・チャンネル 1… の順に 2 本ずつ
    for (let s = 0; s <= channelCount; s += 2) {
      const first = s === 0 ? voice : channels[s - 1];
      const second = s < channelCount ? channels[s] : zero;
      analyzePair(
        first, second, offset,
        s === 0 ? slot.voiceRe : slot.re[s - 1], s === 0 ? slot.voiceIm : slot.im[s - 1],
        s < channelCount ? slot.re[s] : scratchRe, s < channelCount ? slot.im[s] : scratchIm,
      );
    }
    const { voiceRe, voiceIm, voicePower } = slot;
    for (let f = 0; f < FREQ_SIZE; f++) voicePower[f] = voiceRe[f] * voiceRe[f] + voiceIm[f] * voiceIm[f];
    for (let c = 0; c < channelCount; c++) {
      const re = slot.re[c];
      const im = slot.im[c];
      const crossRe = slot.crossRe[c];
      const crossIm = slot.crossIm[c];
      for (let f = 0; f < FREQ_SIZE; f++) {
        crossRe[f] = re[f] * voiceRe[f] + im[f] * voiceIm[f];
        crossIm[f] = im[f] * voiceRe[f] - re[f] * voiceIm[f];
      }
    }
  };

  // 時間方向の和（前後 GAIN_TIME_RADIUS フレーム）を、周波数方向の累積和にしてから近くのビンの和を引き算で求める
  const cumulative = new Float64Array(FREQ_SIZE + 1);
  const smoothAround = (frame: number, firstFrame: number, lastFrame: number, pick: (slot: FrameSlot) => Float64Array, out: Float64Array) => {
    out.fill(0);
    for (let t = Math.max(firstFrame, frame - GAIN_TIME_RADIUS); t <= Math.min(lastFrame, frame + GAIN_TIME_RADIUS); t++) {
      const values = pick(slotOf(t));
      for (let f = 0; f < FREQ_SIZE; f++) out[f] += values[f];
    }
    for (let f = 0; f < FREQ_SIZE; f++) cumulative[f + 1] = cumulative[f] + out[f];
    for (let f = 0; f < FREQ_SIZE; f++) {
      const from = Math.max(0, f - radius[f]);
      const to = Math.min(FREQ_SIZE, f + radius[f] + 1);
      out[f] = cumulative[to] - cumulative[from];
    }
  };
  const powerSum = new Float64Array(FREQ_SIZE);
  const crossReSum = new Float64Array(FREQ_SIZE);
  const crossImSum = new Float64Array(FREQ_SIZE);

  /** 1 段目: 声に倍率 H を掛けて引く（スペクトルを残りで置き換える） */
  const subtractVoice = (frame: number, firstFrame: number, lastFrame: number) => {
    const slot = slotOf(frame);
    slot.restPower.fill(0);
    slot.removedPower.fill(0);
    smoothAround(frame, firstFrame, lastFrame, (s) => s.voicePower, powerSum);
    for (let c = 0; c < channelCount; c++) {
      smoothAround(frame, firstFrame, lastFrame, (s) => s.crossRe[c], crossReSum);
      smoothAround(frame, firstFrame, lastFrame, (s) => s.crossIm[c], crossImSum);
      const re = slot.re[c];
      const im = slot.im[c];
      for (let f = 0; f < FREQ_SIZE; f++) {
        let hr = crossReSum[f] / (powerSum[f] + POWER_FLOOR);
        let hi = crossImSum[f] / (powerSum[f] + POWER_FLOOR);
        const magnitude = Math.sqrt(hr * hr + hi * hi);
        if (magnitude > GAIN_LIMIT) {
          hr *= GAIN_LIMIT / magnitude;
          hi *= GAIN_LIMIT / magnitude;
        }
        const er = hr * slot.voiceRe[f] - hi * slot.voiceIm[f];
        const ei = hr * slot.voiceIm[f] + hi * slot.voiceRe[f];
        re[f] -= er;
        im[f] -= ei;
        slot.removedPower[f] += er * er + ei * ei;
        slot.restPower[f] += re[f] * re[f] + im[f] * im[f];
      }
    }
  };

  /** 2 段目: 引き残しと響きの尾を抑えて、時間の波形に戻して足し込む（尾を引き継ぐので、フレームの順に呼ぶ） */
  const mask = new Float64Array(FREQ_SIZE);
  const tailPower = new Float64Array(FREQ_SIZE);
  const synthesizeFrame = (frame: number, firstFrame: number, lastFrame: number, offset: number) => {
    const slot = slotOf(frame);
    const prev = slotOf(Math.max(firstFrame, frame - 1));
    const next = slotOf(Math.min(lastFrame, frame + 1));
    for (let f = 0; f < FREQ_SIZE; f++) {
      const rest = prev.restPower[f] + 2 * slot.restPower[f] + next.restPower[f];
      const removed = prev.removedPower[f] + 2 * slot.removedPower[f] + next.removedPower[f];
      tailPower[f] = Math.max(removed, tailPower[f] * TAIL_DECAY);
      mask[f] = (rest + 1e-12) / (rest + RESIDUAL_POWER_RATIO * removed + TAIL_POWER_RATIO * tailPower[f] + 1e-12);
    }
    for (let c = 0; c < channelCount; c += 2) {
      const aRe = slot.re[c];
      const aIm = slot.im[c];
      const bRe = c + 1 < channelCount ? slot.re[c + 1] : null;
      const bIm = c + 1 < channelCount ? slot.im[c + 1] : null;
      // 2 本の実数の信号 a + i·b をまとめて逆 FFT（ifft(X) = conj(fft(conj(X)))）
      for (let f = 0; f < FREQ_SIZE; f++) {
        const m = mask[f];
        const ar = aRe[f] * m;
        const ai = aIm[f] * m;
        const br = bRe ? bRe[f] * m : 0;
        const bi = bIm ? bIm[f] * m : 0;
        bufRe[f] = ar - bi;
        bufIm[f] = -(ai + br);
        if (f > 0 && f < FFT_SIZE / 2) {
          bufRe[FFT_SIZE - f] = ar + bi;
          bufIm[FFT_SIZE - f] = -(br - ai);
        }
      }
      fft(bufRe, bufIm);
      const outA = outputs[c];
      const outB = c + 1 < channelCount ? outputs[c + 1] : null;
      for (let i = 0; i < FFT_SIZE; i++) {
        const k = offset + i;
        if (k < 0) continue;
        const w = window[i] * synthesisScale;
        if (k < outA.length) outA[k] += bufRe[i] * w;
        if (outB && k < outB.length) outB[k] -= bufIm[i] * w;
      }
    }
  };

  // 窓が 4 回ずつ重なるよう、先頭の 3 フレーム手前から末尾まで
  const firstFrame = -3;
  const lastFrame = Math.ceil(length / HOP_SIZE) - 1;
  for (let frame = firstFrame; frame <= lastFrame + GAIN_TIME_RADIUS + 1; frame++) {
    if (frame <= lastFrame) analyzeFrame(frame, frame * HOP_SIZE);
    const subtracting = frame - GAIN_TIME_RADIUS;
    if (subtracting >= firstFrame && subtracting <= lastFrame) subtractVoice(subtracting, firstFrame, lastFrame);
    const synthesizing = subtracting - 1;
    if (synthesizing >= firstFrame && synthesizing <= lastFrame) {
      synthesizeFrame(synthesizing, firstFrame, lastFrame, synthesizing * HOP_SIZE);
    }
  }
  return outputs;
}
