/**
 * @file voiceChangerDsp.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description ボイスチェンジャーの音声処理。声の高さ（ピッチ）と太さ（フォルマント＝のど・口の響き）を別々に変える。
 *
 * 方式は PSOLA（ピッチ同期の重ね合わせ）。長さは変えない。
 *   1. 声帯の振動の周期を自己相関（NSDF）で調べる
 *   2. 周期ごとに目印を置き、前後 1 周期ぶんの波形（粒）を切り出す
 *   3. 粒を並べる間隔を変えて「高さ」を、粒を伸び縮みさせて「太さ」を変える
 * 子音・無音・雑音は周期が無いので、短い粒をそのままの間隔で並べる（太さだけ変える）。
 *
 * 声 1 人分を想定した方式なので、音楽や大勢の声では荒れる。
 * DOM / Web Audio に触れない。AudioWorklet（プレビュー）と、書き出しの一括処理の両方から使う。
 */

/** 調べる声の高さの範囲（低い男声〜子どもの声） */
const MIN_F0_HZ = 70;
const MAX_F0_HZ = 500;
/** 周期を調べる間隔と、調べる長さ（最大の遅れに足す分） */
const PITCH_HOP_SEC = 0.01;
const PITCH_WINDOW_SEC = 0.022;
/** 自己相関はこの程度まで間引いて計算する（高さを知るには十分で、計算が軽い） */
const PITCH_SAMPLE_RATE = 12000;
/** これ以上はっきりした周期があれば声とみなす（0〜1） */
const VOICED_CLARITY = 0.55;
const SILENCE_RMS = 0.0008;
/** 周期の無い音に使う粒の間隔 */
const UNVOICED_PERIOD_SEC = 0.006;
/** 入力してから出力するまでの遅れ。粒の後ろ半分と周期の分析に必要な先読み */
const LATENCY_SEC = 0.055;

export const VOICE_CHANGER_PITCH_RANGE = { min: 0.4, max: 2.5 } as const;
export const VOICE_CHANGER_FORMANT_RANGE = { min: 0.65, max: 1.6 } as const;

interface GrainMark {
  /** 粒の中心（入力の通し番号） */
  at: number;
  period: number;
  voiced: boolean;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export class VoiceChangerDsp {
  /** 出力の遅れ（サンプル数）。書き出しではこの分を捨てて、映像とのずれを無くす */
  readonly latencySamples: number;

  private readonly mask: number;
  private readonly input: Float32Array[];
  private readonly output: Float32Array[];
  /** 目印を置くための、低い成分だけの波形 */
  private readonly lowpassed: Float32Array;
  private readonly lowpassState = [0, 0];
  private readonly lowpassCoefficient: number;

  private readonly decimation: number;
  private readonly decimated: Float32Array;
  private readonly decimatedMask: number;
  private decimatedCount = 0;
  private decimationSum = 0;
  private decimationFill = 0;

  private readonly minLag: number;
  private readonly maxLag: number;
  private readonly pitchWindow: number;
  private readonly nsdf: Float32Array;
  private readonly hop: number;
  private readonly unvoicedPeriod: number;

  private written = 0;
  private nextHopAt = 0;
  /** hop ごとの周期（サンプル）。0 は声ではない */
  private readonly periods = new Float32Array(64);
  private hopCount = 0;
  private marks: GrainMark[] = [];
  private nextGrainAt = 0;

  constructor(sampleRate: number, private readonly channels: number) {
    const size = 2 ** Math.ceil(Math.log2(sampleRate * 0.35));
    this.mask = size - 1;
    this.input = Array.from({ length: channels }, () => new Float32Array(size));
    this.output = Array.from({ length: channels }, () => new Float32Array(size));
    this.lowpassed = new Float32Array(size);
    this.lowpassCoefficient = 1 - Math.exp((-2 * Math.PI * 700) / sampleRate);
    this.latencySamples = Math.round(LATENCY_SEC * sampleRate);

    this.decimation = Math.max(1, Math.round(sampleRate / PITCH_SAMPLE_RATE));
    const decimatedRate = sampleRate / this.decimation;
    const decimatedSize = 2 ** Math.ceil(Math.log2(decimatedRate * 0.2));
    this.decimated = new Float32Array(decimatedSize);
    this.decimatedMask = decimatedSize - 1;
    this.minLag = Math.max(2, Math.floor(decimatedRate / MAX_F0_HZ));
    this.maxLag = Math.ceil(decimatedRate / MIN_F0_HZ);
    this.pitchWindow = Math.round(PITCH_WINDOW_SEC * decimatedRate);
    this.nsdf = new Float32Array(this.maxLag + 2);
    this.hop = Math.round(PITCH_HOP_SEC * sampleRate);
    this.unvoicedPeriod = UNVOICED_PERIOD_SEC * sampleRate;
  }

  /**
   * 入力と同じ数だけ出力する。出力は latencySamples だけ遅れる。
   * @param pitch 声の高さの倍率（2 で 1 オクターブ上）
   * @param formant 声の太さの倍率（1 より大きいと細く・若く、小さいと太く・大柄に聞こえる）
   */
  process(
    inputs: readonly Float32Array[],
    outputs: readonly Float32Array[],
    frames: number,
    pitch: number,
    formant: number,
  ): void {
    const safePitch = clamp(pitch, VOICE_CHANGER_PITCH_RANGE.min, VOICE_CHANGER_PITCH_RANGE.max);
    const safeFormant = clamp(formant, VOICE_CHANGER_FORMANT_RANGE.min, VOICE_CHANGER_FORMANT_RANGE.max);
    // 先読みの計算が崩れないよう、短く区切って進める
    const step = 256;
    for (let offset = 0; offset < frames; offset += step) {
      const count = Math.min(step, frames - offset);
      this.push(inputs, offset, count);
      this.analyze();
      this.placeMarks();
      this.synthesize(safePitch, safeFormant);
      this.pull(outputs, offset, count);
    }
  }

  private push(inputs: readonly Float32Array[], offset: number, count: number): void {
    for (let i = 0; i < count; i += 1) {
      const at = (this.written + i) & this.mask;
      let mono = 0;
      for (let channel = 0; channel < this.channels; channel += 1) {
        const source = inputs[channel] ?? inputs[0];
        const value = source ? source[offset + i] : 0;
        this.input[channel][at] = value;
        mono += value;
      }
      mono /= this.channels;
      this.lowpassState[0] += this.lowpassCoefficient * (mono - this.lowpassState[0]);
      this.lowpassState[1] += this.lowpassCoefficient * (this.lowpassState[0] - this.lowpassState[1]);
      this.lowpassed[at] = this.lowpassState[1];

      this.decimationSum += mono;
      this.decimationFill += 1;
      if (this.decimationFill === this.decimation) {
        this.decimated[this.decimatedCount & this.decimatedMask] = this.decimationSum / this.decimation;
        this.decimatedCount += 1;
        this.decimationSum = 0;
        this.decimationFill = 0;
      }
    }
    this.written += count;
  }

  /** hop の中心から前後半分ずつの区間で周期を調べる */
  private analyze(): void {
    const span = this.pitchWindow + this.maxLag;
    for (;;) {
      const first = Math.round(this.nextHopAt / this.decimation - span / 2);
      if (first + span > this.decimatedCount) return;
      this.periods[this.hopCount % this.periods.length] = first < 0 ? 0 : this.detectPeriod(first);
      this.hopCount += 1;
      this.nextHopAt += this.hop;
    }
  }

  private detectPeriod(first: number): number {
    const { decimated, decimatedMask, nsdf, minLag, maxLag, pitchWindow } = this;
    let energy = 0;
    for (let i = 0; i < pitchWindow; i += 1) {
      const value = decimated[(first + i) & decimatedMask];
      energy += value * value;
    }
    if (Math.sqrt(energy / pitchWindow) < SILENCE_RMS) return 0;

    let best = 0;
    let laggedEnergy = 0;
    for (let i = 0; i < pitchWindow; i += 1) {
      const value = decimated[(first + minLag - 1 + i) & decimatedMask];
      laggedEnergy += value * value;
    }
    for (let lag = minLag - 1; lag <= maxLag + 1; lag += 1) {
      let correlation = 0;
      for (let i = 0; i < pitchWindow; i += 1) {
        correlation += decimated[(first + i) & decimatedMask] * decimated[(first + lag + i) & decimatedMask];
      }
      nsdf[lag] = (2 * correlation) / (energy + laggedEnergy + 1e-9);
      if (lag >= minLag && lag <= maxLag && nsdf[lag] > best) best = nsdf[lag];
      const leaving = decimated[(first + lag) & decimatedMask];
      const entering = decimated[(first + lag + pitchWindow) & decimatedMask];
      laggedEnergy += entering * entering - leaving * leaving;
    }
    if (best < VOICED_CLARITY) return 0;

    // 直前の高さの近くに十分はっきりした山があれば続ける（1 オクターブ飛ぶ読み違いを防ぐ）
    const previous = this.periods[(this.hopCount + this.periods.length - 1) % this.periods.length] / this.decimation;
    let chosen = 0;
    let first90 = 0;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      const isPeak = nsdf[lag] >= nsdf[lag - 1] && nsdf[lag] > nsdf[lag + 1];
      if (!isPeak) continue;
      if (!first90 && nsdf[lag] >= best * 0.9) first90 = lag;
      if (previous > 0 && Math.abs(lag - previous) < previous * 0.2 && nsdf[lag] >= best * 0.85
        && (!chosen || nsdf[lag] > nsdf[chosen])) {
        chosen = lag;
      }
    }
    const lag = chosen || first90;
    if (!lag) return 0;
    const left = nsdf[lag - 1];
    const right = nsdf[lag + 1];
    const curve = left - 2 * nsdf[lag] + right;
    const refine = curve < 0 ? (0.5 * (left - right)) / curve : 0;
    return (lag + refine) * this.decimation;
  }

  private periodAt(position: number): number {
    const hop = Math.round(position / this.hop);
    const available = clamp(hop, Math.max(0, this.hopCount - this.periods.length), this.hopCount - 1);
    return available < 0 ? 0 : this.periods[available % this.periods.length];
  }

  /** 分析の済んだ所まで、粒の中心を置いていく */
  private placeMarks(): void {
    const analyzedUntil = (this.hopCount - 1) * this.hop;
    for (;;) {
      const last = this.marks[this.marks.length - 1];
      const from = last ? last.at + last.period : 0;
      if (from > analyzedUntil) return;
      const period = this.periodAt(from);
      if (period <= 0) {
        this.marks.push({ at: from, period: this.unvoicedPeriod, voiced: false });
        continue;
      }
      // 声の始まりは 1 周期ぶん、続きは予想位置の近くで、波形の山を探す
      const isContinuing = Boolean(last?.voiced);
      const searchFrom = Math.round(from - (isContinuing ? period * 0.2 : 0));
      const searchTo = Math.round(from + period * (isContinuing ? 0.2 : 1));
      if (searchTo >= this.written) return;
      let at = searchFrom;
      for (let i = searchFrom; i <= searchTo; i += 1) {
        if (this.lowpassed[i & this.mask] > this.lowpassed[at & this.mask]) at = i;
      }
      this.marks.push({ at, period, voiced: true });
    }
  }

  private synthesize(pitch: number, formant: number): void {
    const { mask } = this;
    const oldest = this.written - mask;
    for (;;) {
      const lastMark = this.marks[this.marks.length - 1];
      if (!lastMark || lastMark.at < this.nextGrainAt) break;

      // 並べる位置に一番近い粒を使う
      while (
        this.marks.length > 1
        && Math.abs(this.marks[1].at - this.nextGrainAt) <= Math.abs(this.marks[0].at - this.nextGrainAt)
      ) {
        this.marks.shift();
      }
      const mark = this.marks[0];
      const halfWidth = mark.voiced ? mark.period / formant : mark.period;
      if (mark.at + halfWidth * formant + 2 >= this.written) break;

      const spacing = mark.voiced ? mark.period / pitch : mark.period;
      // 重なりが増えても減っても、音の大きさがあまり変わらないようにする
      const level = Math.sqrt(spacing / halfWidth);
      const start = Math.ceil(this.nextGrainAt - halfWidth);
      const end = Math.floor(this.nextGrainAt + halfWidth);
      for (let i = start; i <= end; i += 1) {
        const distance = i - this.nextGrainAt;
        const readAt = mark.at + distance * formant;
        const base = Math.floor(readAt);
        if (base - 1 < oldest) continue;
        const t = readAt - base;
        const weight = level * (0.5 + 0.5 * Math.cos((Math.PI * distance) / halfWidth));
        for (let channel = 0; channel < this.channels; channel += 1) {
          const data = this.input[channel];
          const y0 = data[(base - 1) & mask];
          const y1 = data[base & mask];
          const y2 = data[(base + 1) & mask];
          const y3 = data[(base + 2) & mask];
          const value = y1 + 0.5 * t * (y2 - y0 + t * (2 * y0 - 5 * y1 + 4 * y2 - y3 + t * (3 * (y1 - y2) + y3 - y0)));
          this.output[channel][i & mask] += value * weight;
        }
      }
      this.nextGrainAt += spacing;
    }
  }

  private pull(outputs: readonly Float32Array[], offset: number, count: number): void {
    const from = this.written - count - this.latencySamples;
    for (let i = 0; i < count; i += 1) {
      const at = (from + i) & this.mask;
      for (let channel = 0; channel < this.channels; channel += 1) {
        const target = outputs[channel];
        if (target) target[offset + i] = from + i >= 0 ? this.output[channel][at] : 0;
        this.output[channel][at] = 0;
      }
    }
  }
}
