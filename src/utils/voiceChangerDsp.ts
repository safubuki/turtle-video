/**
 * @file voiceChangerDsp.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description ボイスチェンジャーの音声処理。声の高さ（ピッチ）と太さ（フォルマント＝のど・口の響き）を別々に変える。
 *
 * 方式は PSOLA（ピッチ同期の重ね合わせ）。長さは変えない。声の出る部分と息の部分を別々に作り、なめらかに切り替える。
 *   1. 声帯の振動の周期を自己相関（NSDF）で調べ、前後の結果との多数決で読み違いを除く
 *   2. 1 つ前の周期と波形が一番よく重なる位置へ目印を置く（山の位置だけで決めると、目印が揺れて声がざらつく）
 *   3. 目印の前後 1 周期ぶんの波形（粒）を、並べる間隔で「高さ」、粒の伸び縮みで「太さ」を変えて重ねる。
 *      隣り合う 2 つの粒を混ぜて使い、同じ粒のくり返し（機械的なうなり）と雑音を減らす
 *   4. 話す人の声の中心の高さを追いかけ、そこからの上がり下がり（抑揚）を広げたり無くしたりする
 *      （アニメ声は大げさに、ロボットは一定に）。目標の高さと口の大きさを決めた声は、元が男性でも女性でも同じ声に近づく
 *   5. 子音・息・無音は周期が無いので、不規則な間隔の短い粒でつなぐ（等間隔だと「ジー」という音が付く）
 *
 * 声 1 人分を想定した方式なので、音楽や大勢の声では荒れる。
 * DOM / Web Audio に触れない。AudioWorklet（プレビュー）と、書き出しの一括処理の両方から使う。
 */

/** 調べる声の高さの範囲（低い男声〜子どもの声） */
const MIN_F0_HZ = 70;
const MAX_F0_HZ = 500;
/** 周期を調べる間隔と、調べる長さ（最大の遅れに足す分） */
const PITCH_HOP_SEC = 0.005;
const PITCH_WINDOW_SEC = 0.022;
/** 自己相関はこの程度まで間引いて計算する（700Hz までの成分だけを使うので十分で、計算が軽い） */
const PITCH_SAMPLE_RATE = 8000;
/** これ以上はっきりした周期があれば声とみなす（0〜1）。声の途中では、少し崩れても声のまま続ける */
const VOICED_CLARITY = 0.6;
const VOICED_CLARITY_CONTINUING = 0.45;
const SILENCE_RMS = 0.0008;
/** 低い成分がこの割合より少ない音は、サ行などの息の音とみなす（電力比） */
const MIN_LOW_ENERGY_RATIO = 0.03;
/** 前後この数ずつの結果と合わせて多数決を取る */
const VOTE_SIDE_HOPS = 2;
/** 周期の無い音に使う粒の間隔（この ±35% でばらつかせる） */
const UNVOICED_SPACING_SEC = 0.005;
/** 息の音の太さは控えめに変える（声と同じだけ動かすと「サ」が「シャ」「ファ」に聞こえる） */
const UNVOICED_FORMANT_AMOUNT = 0.5;
/** 入力してから出力するまでの遅れ。粒の後ろ半分と周期の分析に必要な先読み */
const LATENCY_SEC = 0.075;

/** 元の声に対する、できあがりの高さと太さの範囲（倍率） */
const PITCH_RATIO_RANGE = { min: 0.2, max: 3.6 } as const;
const FORMANT_RATIO_RANGE = { min: 0.6, max: 1.9 } as const;
/** 声の中心の高さを追いかける長さ。短いと、抑揚そのものを追いかけて平らにしてしまう */
const CENTER_AVERAGE_SEC = 4;
/** 抑揚として扱う高さは、前後この数ずつを平均する（1 周期ごとの細かい揺れまで広げると、声が震える） */
const CONTOUR_SIDE_HOPS = 4;
/** 広げる抑揚の頭打ち（自然対数。0.7 で約 1 オクターブ）。周期の読み違いを大きく広げないため */
const CONTOUR_LIMIT = 0.7;
/** 男声の代表的な高さと、女声（約 2 倍の高さ）で口やのどが何倍細いか。元の声の高さから、口の大きさを見積もる */
const REFERENCE_HZ = 115;
const TRACT_SCALE_PER_OCTAVE = 1.16;

export interface VoiceChangerParams {
  /** 声の高さの倍率（2 で 1 オクターブ上） */
  pitch: number;
  /** 声の太さの倍率（1 より大きいと細く・若く、小さいと太く・大柄に聞こえる） */
  formant: number;
  /** 抑揚の倍率（1 は元のまま、2 で上がり下がりが 2 倍、0 は一定の高さ） */
  intonation: number;
  /** 目標の声の高さ（Hz）と、口・のどの細さ（男声を 1 とした倍率）。0 なら目標なし */
  targetHz: number;
  targetTract: number;
  /** 目標へどれだけ近づけるか（0〜1。1 を超えると行き過ぎる） */
  approach: number;
}

export const NEUTRAL_VOICE_PARAMS: VoiceChangerParams = {
  pitch: 1, formant: 1, intonation: 1, targetHz: 0, targetTract: 0, approach: 0,
};

interface PitchMark {
  /** 粒の中心（入力の通し番号・小数あり） */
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
  private readonly voicedOutput: Float32Array[];
  private readonly unvoicedOutput: Float32Array[];
  private readonly mono: Float32Array;
  /** 周期を調べ、声の始まりの山を探すための低い成分（700Hz まで）と、波形の重なりを比べる成分（2.5kHz まで） */
  private readonly low: Float32Array;
  private readonly mid: Float32Array;
  private readonly filterState = [0, 0, 0, 0];
  private readonly lowCoefficient: number;
  private readonly midCoefficient: number;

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
  private readonly unvoicedSpacing: number;

  private written = 0;
  private pulled = 0;
  private nextHopAt = 0;
  /** hop ごとの周期（サンプル）。0 は声ではない。rawPeriods が調べたまま、periods が多数決のあと */
  private readonly rawPeriods = new Float32Array(128);
  private readonly periods = new Float32Array(128);
  private rawCount = 0;
  private periodCount = 0;
  private readonly votes: number[] = [];

  /** 話す人の声の中心の高さ（自然対数の Hz）と、平均に使った数 */
  private centerLog = 0;
  private centerCount = 0;
  private readonly centerSpan: number;

  private marks: PitchMark[] = [];
  private nextGrainAt = 0;
  private unvoicedAt = 0;
  private unvoicedLeft: number;
  private randomState = 1;

  constructor(private readonly sampleRate: number, private readonly channels: number) {
    const size = 2 ** Math.ceil(Math.log2(sampleRate * 0.35));
    this.mask = size - 1;
    const createRings = () => Array.from({ length: channels }, () => new Float32Array(size));
    this.input = createRings();
    this.voicedOutput = createRings();
    this.unvoicedOutput = createRings();
    this.mono = new Float32Array(size);
    this.low = new Float32Array(size);
    this.mid = new Float32Array(size);
    const onePole = (hz: number) => 1 - Math.exp((-2 * Math.PI * hz) / sampleRate);
    this.lowCoefficient = onePole(700);
    this.midCoefficient = onePole(2500);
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
    this.centerSpan = Math.round(CENTER_AVERAGE_SEC / PITCH_HOP_SEC);
    this.unvoicedSpacing = UNVOICED_SPACING_SEC * sampleRate;
    this.unvoicedLeft = this.unvoicedSpacing;
  }

  /** 調べた声の中心の高さ（Hz）。声がまだ見つかっていなければ 0 */
  get centerHz(): number {
    return this.centerCount > 0 ? Math.exp(this.centerLog) : 0;
  }

  /** 声の中心の高さが先に分かっているとき（書き出し）に渡す。出だしから狙いの高さになる */
  setCenterHz(hz: number): void {
    if (!(hz > 0)) return;
    this.centerLog = Math.log(hz);
    this.centerCount = this.centerSpan;
  }

  /** 音は作らず、声の中心の高さだけを調べる */
  listen(inputs: readonly Float32Array[], frames: number): void {
    const step = 256;
    for (let offset = 0; offset < frames; offset += step) {
      this.push(inputs, offset, Math.min(step, frames - offset));
      this.analyze();
    }
  }

  /** 入力と同じ数だけ出力する。出力は latencySamples だけ遅れる */
  process(
    inputs: readonly Float32Array[],
    outputs: readonly Float32Array[],
    frames: number,
    params: VoiceChangerParams,
  ): void {
    // 先読みの計算が崩れないよう、短く区切って進める
    const step = 256;
    for (let offset = 0; offset < frames; offset += step) {
      const count = Math.min(step, frames - offset);
      this.push(inputs, offset, count);
      this.analyze();
      this.placeMarks();
      const formant = this.resolveFormant(params);
      this.synthesizeVoiced(params, formant);
      this.synthesizeUnvoiced(formant ** UNVOICED_FORMANT_AMOUNT);
      this.pull(outputs, offset, count);
    }
  }

  private resolveFormant({ formant, targetTract, approach }: VoiceChangerParams): number {
    let result = Number.isFinite(formant) ? formant : 1;
    if (targetTract > 0 && this.centerCount > 0) {
      const octaves = clamp(Math.log2(this.centerHz / REFERENCE_HZ), -0.2, 1.3);
      result *= (targetTract / TRACT_SCALE_PER_OCTAVE ** octaves) ** approach;
    }
    return clamp(result, FORMANT_RATIO_RANGE.min, FORMANT_RATIO_RANGE.max);
  }

  /** 元の高さ（Hz）を、できあがりの高さへ */
  private resolveOutputHz(sourceHz: number, at: number, { pitch, intonation, targetHz, approach }: VoiceChangerParams): number {
    let result = sourceHz;
    if ((targetHz > 0 || intonation !== 1) && this.centerCount > 0) {
      const center = targetHz > 0
        ? this.centerLog + (Math.log(targetHz) - this.centerLog) * approach
        : this.centerLog;
      const contour = this.contourAt(at) || Math.log(sourceHz);
      const bend = CONTOUR_LIMIT * Math.tanh((contour - this.centerLog) / CONTOUR_LIMIT) * Math.max(0, intonation);
      // 1 周期ごとの細かい揺れは声の自然さなので、広げずに残す（一本調子に近づけるときだけ減らす）
      const flutter = (Math.log(sourceHz) - contour) * clamp(intonation, 0, 1);
      result = Math.exp(center + bend + flutter);
    }
    result *= Number.isFinite(pitch) ? pitch : 1;
    return clamp(result, sourceHz * PITCH_RATIO_RANGE.min, sourceHz * PITCH_RATIO_RANGE.max);
  }

  /** 前後をならした声の高さ（自然対数の Hz）。声でなければ 0 */
  private contourAt(position: number): number {
    const size = this.periods.length;
    const center = Math.round(position / this.hop);
    let sum = 0;
    let count = 0;
    for (let hop = center - CONTOUR_SIDE_HOPS; hop <= center + CONTOUR_SIDE_HOPS; hop += 1) {
      if (hop < 0 || hop >= this.periodCount || hop <= this.periodCount - size) continue;
      const period = this.periods[hop % size];
      if (period <= 0) continue;
      sum += Math.log(this.sampleRate / period);
      count += 1;
    }
    return count > 0 ? sum / count : 0;
  }

  private push(inputs: readonly Float32Array[], offset: number, count: number): void {
    const { mask, filterState, lowCoefficient, midCoefficient } = this;
    for (let i = 0; i < count; i += 1) {
      const at = (this.written + i) & mask;
      let mono = 0;
      for (let channel = 0; channel < this.channels; channel += 1) {
        const source = inputs[channel] ?? inputs[0];
        const value = source ? source[offset + i] : 0;
        this.input[channel][at] = value;
        mono += value;
      }
      mono /= this.channels;
      filterState[0] += lowCoefficient * (mono - filterState[0]);
      filterState[1] += lowCoefficient * (filterState[0] - filterState[1]);
      filterState[2] += midCoefficient * (mono - filterState[2]);
      filterState[3] += midCoefficient * (filterState[2] - filterState[3]);
      this.mono[at] = mono;
      this.low[at] = filterState[1];
      this.mid[at] = filterState[3];

      // 周期は低い成分で調べる。息の音や周りの雑音に惑わされにくい
      this.decimationSum += filterState[1];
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

  /** hop の中心から前後半分ずつの区間で周期を調べ、前後の結果と多数決を取る */
  private analyze(): void {
    const span = this.pitchWindow + this.maxLag;
    const size = this.periods.length;
    for (;;) {
      const first = Math.round(this.nextHopAt / this.decimation - span / 2);
      if (first + span > this.decimatedCount) return;
      this.rawPeriods[this.rawCount % size] = first < 0 ? 0 : this.detectPeriod(first);
      this.rawCount += 1;
      this.nextHopAt += this.hop;

      const center = this.rawCount - 1 - VOTE_SIDE_HOPS;
      if (center < 0) continue;
      this.votes.length = 0;
      for (let i = center - VOTE_SIDE_HOPS; i <= center + VOTE_SIDE_HOPS; i += 1) {
        const period = i < 0 ? 0 : this.rawPeriods[i % size];
        if (period > 0) this.votes.push(period);
      }
      const isVoiced = this.votes.length > VOTE_SIDE_HOPS;
      this.votes.sort((a, b) => a - b);
      this.periods[center % size] = isVoiced ? this.votes[this.votes.length >> 1] : 0;
      this.periodCount = center + 1;
      if (isVoiced) this.trackCenter(Math.log(this.sampleRate / this.periods[center % size]));
    }
  }

  /** 最初はそれまでの平均、長くなったら直近の重みを増やした平均 */
  private trackCenter(value: number): void {
    // 周期の読み違い（1 オクターブ飛び）は混ぜない
    if (this.centerCount > 40 && Math.abs(value - this.centerLog) > 0.6) return;
    this.centerCount = Math.min(this.centerSpan, this.centerCount + 1);
    this.centerLog += (value - this.centerLog) / this.centerCount;
  }

  private detectPeriod(first: number): number {
    const { decimated, decimatedMask, nsdf, minLag, maxLag, pitchWindow } = this;
    let energy = 0;
    for (let i = 0; i < pitchWindow; i += 1) {
      const value = decimated[(first + i) & decimatedMask];
      energy += value * value;
    }
    if (Math.sqrt(energy / pitchWindow) < SILENCE_RMS) return 0;
    let fullEnergy = 0;
    const fullFirst = first * this.decimation;
    for (let i = 0; i < pitchWindow; i += 1) {
      // 1 つ飛ばしに読むと高い成分が偏るので、間引きの中で読む位置をずらす
      const value = this.mono[(fullFirst + i * this.decimation + (i % this.decimation)) & this.mask];
      fullEnergy += value * value;
    }
    if (energy < fullEnergy * MIN_LOW_ENERGY_RATIO) return 0;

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
      const leaving = decimated[(first + lag) & decimatedMask];
      const entering = decimated[(first + lag + pitchWindow) & decimatedMask];
      laggedEnergy += entering * entering - leaving * leaving;
    }
    // 低い成分だけの波形は遅れ 0 の近くでも相関が高い。山になっている所だけを候補にする
    const isPeak = (lag: number) => nsdf[lag] >= nsdf[lag - 1] && nsdf[lag] > nsdf[lag + 1];
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      if (isPeak(lag) && nsdf[lag] > best) best = nsdf[lag];
    }
    const size = this.rawPeriods.length;
    const previous = this.rawPeriods[(this.rawCount + size - 1) % size] / this.decimation;
    if (best < (previous > 0 ? VOICED_CLARITY_CONTINUING : VOICED_CLARITY)) return 0;

    // 直前の高さの近くに十分はっきりした山があれば続ける（1 オクターブ飛ぶ読み違いを防ぐ）
    let chosen = 0;
    let first90 = 0;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      if (!isPeak(lag)) continue;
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
    if (this.periodCount === 0) return 0;
    const hop = clamp(Math.round(position / this.hop), Math.max(0, this.periodCount - this.periods.length), this.periodCount - 1);
    return this.periods[hop % this.periods.length];
  }

  /** 声の割合（0 = 息や無音、1 = 声）。hop の間は直線でつなぎ、切り替わりを目立たせない */
  private voicingAt(position: number): number {
    const hop = Math.floor(position / this.hop);
    if (hop < 0 || hop + 1 >= this.periodCount) return 0;
    const size = this.periods.length;
    const from = this.periods[hop % size] > 0 ? 1 : 0;
    const to = this.periods[(hop + 1) % size] > 0 ? 1 : 0;
    return from + (to - from) * (position / this.hop - hop);
  }

  /** 分析の済んだ所まで、粒の中心を置いていく */
  private placeMarks(): void {
    const analyzedUntil = (this.periodCount - 1) * this.hop;
    for (;;) {
      const last = this.marks[this.marks.length - 1];
      const from = last ? last.at + last.period : 0;
      if (from > analyzedUntil) return;
      const period = this.periodAt(from);
      if (period <= 0) {
        this.marks.push({ at: from, period: this.unvoicedSpacing, voiced: false });
        continue;
      }
      if (last?.voiced) {
        if (from + period * 0.7 + 2 >= this.written) return;
        this.marks.push({ at: this.findNextMark(last.at, period), period, voiced: true });
        continue;
      }
      // 声の始まりは、1 周期の中で一番高い山へ置く
      const searchFrom = Math.ceil(from);
      const searchTo = Math.floor(from + period);
      if (searchTo >= this.written) return;
      let at = searchFrom;
      for (let i = searchFrom; i <= searchTo; i += 1) {
        if (this.low[i & this.mask] > this.low[at & this.mask]) at = i;
      }
      this.marks.push({ at, period, voiced: true });
    }
  }

  /** 前の目印のまわりの波形と一番よく重なる位置を、1 周期先の近くで探す */
  private findNextMark(previous: number, period: number): number {
    const { mid, low, mask } = this;
    const base = Math.round(previous);
    const center = Math.round(previous + period);
    const reach = Math.max(2, Math.round(period * 0.15));
    const half = Math.round(period * 0.5);
    const stride = Math.max(1, Math.floor(period / 90));
    let peak = 1e-9;
    for (let i = center - half; i <= center + half; i += stride) peak = Math.max(peak, Math.abs(low[i & mask]));

    const score = (candidate: number) => {
      let correlation = 0;
      let energyA = 1e-9;
      let energyB = 1e-9;
      for (let i = -half; i <= half; i += stride) {
        const a = mid[(base + i) & mask];
        const b = mid[(candidate + i) & mask];
        correlation += a * b;
        energyA += a * a;
        energyB += b * b;
      }
      // 長い声で目印が少しずつ山からずれていかないよう、山の近くをわずかに優先する
      return correlation / Math.sqrt(energyA * energyB) + 0.08 * (low[candidate & mask] / peak);
    };

    const coarse = Math.max(1, Math.floor(period / 100));
    let best = center;
    let bestScore = -Infinity;
    for (let offset = -reach; offset <= reach; offset += coarse) {
      const value = score(center + offset);
      if (value > bestScore) {
        bestScore = value;
        best = center + offset;
      }
    }
    if (coarse > 1) {
      const around = best;
      for (let offset = 1 - coarse; offset < coarse; offset += 1) {
        const value = score(around + offset);
        if (value > bestScore) {
          bestScore = value;
          best = around + offset;
        }
      }
    }
    const left = score(best - 1);
    const right = score(best + 1);
    const curve = left - 2 * bestScore + right;
    const refine = curve < 0 ? clamp((0.5 * (left - right)) / curve, -0.5, 0.5) : 0;
    // 前の目印の端数を引き継ぐ（四捨五入の分だけ周期が揺れるのを防ぐ）
    return best + refine + (previous - base);
  }

  /** 入力の小数位置の値（4 点の 3 次補間） */
  private read(data: Float32Array, position: number): number {
    const base = Math.floor(position);
    const t = position - base;
    const { mask } = this;
    const y0 = data[(base - 1) & mask];
    const y1 = data[base & mask];
    const y2 = data[(base + 1) & mask];
    const y3 = data[(base + 2) & mask];
    return y1 + 0.5 * t * (y2 - y0 + t * (2 * y0 - 5 * y1 + 4 * y2 - y3 + t * (3 * (y1 - y2) + y3 - y0)));
  }

  private synthesizeVoiced(params: VoiceChangerParams, formant: number): void {
    const { mask } = this;
    const oldest = this.written - mask + 2;
    for (;;) {
      while (this.marks.length > 2 && this.marks[1].at <= this.nextGrainAt) this.marks.shift();
      const [before, after] = this.marks;
      if (!after || after.at < this.nextGrainAt) return;
      if (after.at + Math.max(before.period, after.period) + 3 >= this.written) return;

      const position = clamp((this.nextGrainAt - before.at) / Math.max(1, after.at - before.at), 0, 1);
      if (!before.voiced && !after.voiced) {
        this.nextGrainAt += after.period;
        continue;
      }
      // 隣り合う粒を混ぜる。声の端では、声のほうの粒だけを使う
      const mix = !before.voiced ? 1 : !after.voiced ? 0 : position;
      const period = before.period + (after.period - before.period) * mix;
      const sourceAt = before.at + (after.at - before.at) * position;
      const spacing = this.sampleRate / this.resolveOutputHz(this.sampleRate / period, sourceAt, params);
      const halfWidth = period / formant;
      // 重なりが増えても減っても、音の大きさがあまり変わらないようにする
      const level = Math.sqrt(spacing / halfWidth);
      const start = Math.max(this.pulled, Math.ceil(this.nextGrainAt - halfWidth));
      const end = Math.floor(this.nextGrainAt + halfWidth);
      for (let i = start; i <= end; i += 1) {
        const distance = i - this.nextGrainAt;
        const offset = distance * formant;
        if (before.at + offset < oldest) continue;
        const weight = level * (0.5 + 0.5 * Math.cos((Math.PI * distance) / halfWidth));
        for (let channel = 0; channel < this.channels; channel += 1) {
          const data = this.input[channel];
          let value = 0;
          if (mix < 1) value += (1 - mix) * this.read(data, before.at + offset);
          if (mix > 0) value += mix * this.read(data, after.at + offset);
          this.voicedOutput[channel][i & mask] += value * weight;
        }
      }
      this.nextGrainAt += spacing;
    }
  }

  /** この範囲がすべて声なら true（息の部分は鳴らないので、計算を省ける） */
  private isFullyVoiced(from: number, to: number): boolean {
    for (let hop = Math.floor(from / this.hop); hop <= Math.ceil(to / this.hop); hop += 1) {
      if (hop < 0 || !(this.periods[hop % this.periods.length] > 0)) return false;
    }
    return true;
  }

  private nextUnvoicedSpacing(): number {
    this.randomState = (this.randomState * 48271) % 2147483647;
    return this.unvoicedSpacing * (0.65 + (0.7 * this.randomState) / 2147483647);
  }

  /** 息の音・無音。元の場所の短い粒を、不規則な間隔で重ねる */
  private synthesizeUnvoiced(formant: number): void {
    const { mask } = this;
    // 粒を伸び縮みさせると、重なる粒どうしがそろわない。そろう度合いに合わせて、重ね方を変える（音量のむらを防ぐ）
    const incoherence = Math.min(1, Math.abs(formant - 1) * 12);
    const analyzedUntil = (this.periodCount - 1) * this.hop;
    const reach = this.unvoicedSpacing * 1.35;
    for (;;) {
      const at = this.unvoicedAt;
      if (at + reach > analyzedUntil || at + reach * Math.max(1, formant) + 3 >= this.written) return;
      const right = this.nextUnvoicedSpacing();
      if (this.isFullyVoiced(at - this.unvoicedLeft, at + right)) {
        this.unvoicedLeft = right;
        this.unvoicedAt += right;
        continue;
      }
      const start = Math.max(this.pulled, Math.ceil(at - this.unvoicedLeft));
      const end = Math.floor(at + right);
      for (let i = start; i <= end; i += 1) {
        const distance = i - at;
        const half = Math.cos((0.5 * Math.PI * distance) / (distance < 0 ? this.unvoicedLeft : right));
        const weight = half * (half + (1 - half) * incoherence);
        for (let channel = 0; channel < this.channels; channel += 1) {
          this.unvoicedOutput[channel][i & mask] += this.read(this.input[channel], at + distance * formant) * weight;
        }
      }
      this.unvoicedLeft = right;
      this.unvoicedAt += right;
    }
  }

  private pull(outputs: readonly Float32Array[], offset: number, count: number): void {
    const from = this.written - count - this.latencySamples;
    for (let i = 0; i < count; i += 1) {
      const position = from + i;
      const at = position & this.mask;
      const voicing = position < 0 ? 0 : this.voicingAt(position);
      const voicedGain = Math.sqrt(voicing);
      const unvoicedGain = Math.sqrt(1 - voicing);
      for (let channel = 0; channel < this.channels; channel += 1) {
        const voiced = this.voicedOutput[channel];
        const unvoiced = this.unvoicedOutput[channel];
        const target = outputs[channel];
        if (target) target[offset + i] = position < 0 ? 0 : voiced[at] * voicedGain + unvoiced[at] * unvoicedGain;
        voiced[at] = 0;
        unvoiced[at] = 0;
      }
    }
    this.pulled = Math.max(0, from + count);
  }
}
