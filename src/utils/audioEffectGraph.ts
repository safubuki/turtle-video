/**
 * @file audioEffectGraph.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 音声エフェクトの音作り。Web Audio の標準ノードと、自前の声の処理（voiceChangerDsp.ts）で組む。
 * AI・通信・外部ライブラリ・音声素材は使わない。
 *
 * プレビュー（AudioContext）と書き出し（OfflineAudioContext）で同じグラフを使い、聞こえ方をそろえる。
 * 音量・フェードの GainNode の**手前**へ入れる前提で、
 *   入力 → エフェクト → 音量合わせ（makeup）→ リミッター → 出力
 *            環境音（雑音・泡の音）────────↗
 * とする。環境音も後段の音量・フェードに従うので、ミュートやフェードで一緒に消える。
 *
 * - 響き（インパルス応答）と環境音は乱数から計算で作る。種を固定してあり、毎回同じ音になる。
 * - makeup は、強さを変えても体感の音量がほぼ変わらないよう実測で決めた補正表（下の LOUDNESS_MAKEUP_DB）。
 * - Biquad の lowpass / highpass の Q は dB 指定（Web Audio の仕様）。
 */
import type { AudioEffectSettings } from '../types';
import type { ActiveAudioEffectPresetId } from './audioEffects';
import { isVoiceChangerPreset, resolveVoiceChangerRatios, VOICE_CHANGER_PROCESSOR_NAME } from './voiceChanger';
import voiceChangerWorkletUrl from './voiceChanger.worklet.ts?worker&url';

export interface AudioEffectGraph {
  readonly input: AudioNode;
  readonly output: AudioNode;
  /** 強さ・環境音の量を変える（同じ種類のまま）。再生中でも途切れないよう短くなめらかに動かす */
  update: (settings: AudioEffectSettings) => void;
  /** 環境音を鳴らし始める／止める。環境音の無いエフェクトでは何もしない */
  startNoise: (when?: number) => void;
  stopNoise: (when?: number) => void;
  dispose: () => void;
}

/** 24dB/oct のバターワース特性にする 2 段分の Q（dB） */
const BUTTERWORTH_4TH_Q_DB = [-5.33, 2.32] as const;
const PARAM_SMOOTHING_SEC = 0.04;
const NOISE_EDGE_SEC = 0.03;
/** 環境音バッファの実効値。各エフェクトの音量はこれを基準に決める */
const NOISE_BUFFER_RMS = 0.1;
const DRIVE_RANGE = 10;
const LIMITER_RANGE = 4;
const LIMITER_KNEE = 0.8;

/**
 * 体感音量（K 特性の実効値）を元の音にそろえる補正（dB）。強さ 0 / 0.25 / 0.5 / 0.75 / 1 の値で、間は直線でつなぐ。
 * 読み上げの女声・それを低くした声（男声の代わり）・計算で作った音楽を、各エフェクトに通した実測の平均から決めた。
 */
const LOUDNESS_MAKEUP_DB: Record<ActiveAudioEffectPresetId, readonly [number, number, number, number, number]> = {
  radio: [0, 0.1, 2.1, 3.4, 3.3],
  phone: [0, 0.4, 3, 4.7, 4.9],
  transceiver: [0, 1.2, 3.9, 4, 1.5],
  megaphone: [0, 1, 4, 4.7, 2.2],
  record: [0, -0.2, -0.1, 0.5, 0.7],
  stadium: [0, 0.5, -0.5, -1.5, -1.3],
  hall: [0, 0.7, 0.8, 0.4, -0.3],
  bath: [0, 0.6, 1, 1.2, 1.1],
  cave: [0, 0.1, -2, -4.5, -6.5],
  underwater: [0, -0.3, -1.1, -2.2, -3.6],
  nextRoom: [0, 0.1, -0.2, -0.9, -2.2],
  clear: [0, 0.2, -1, -1.3, -0.1],
  warm: [0, -0.4, -0.9, -1.4, -1.9],
  bass: [0, -0.1, -0.3, -0.5, -0.7],
  robot: [0, 1.7, 2.4, 0.9, -1.9],
  voiceLow: [0, 0.2, 0.3, 0.2, -0.1],
  voiceHigh: [0, 0.3, 0.7, 1.4, 2],
  voiceChild: [0, 0.5, 1.4, 2.2, 3],
  voiceHelium: [0, 0.9, 1.5, 1.8, 1.8],
  voiceHidden: [0, 0.4, 0.7, 0.7, 0.7],
};

const lerp = (from: number, to: number, t: number) => from + (to - from) * t;
/** 周波数は聴こえ方に合わせて対数で補間する */
const lerpHz = (from: number, to: number, t: number) => from * (to / from) ** t;
/** 帯域の狭まり方。初期値の 70% で本物の機器に近い帯域（9 割がた）まで届かせ、残りは誇張に使う */
const easeOut = (t: number) => 1 - (1 - t) ** 2;
const dbToGain = (db: number) => 10 ** (db / 20);

function resolveMakeupGain(preset: ActiveAudioEffectPresetId, strength: number): number {
  const table = LOUDNESS_MAKEUP_DB[preset];
  const position = Math.max(0, Math.min(1, strength)) * (table.length - 1);
  const index = Math.min(table.length - 2, Math.floor(position));
  return dbToGain(lerp(table[index], table[index + 1], position - index));
}

// ---------------------------------------------------------------------------
// 計算で作る波形（響き・環境音・ひずみのカーブ）
// ---------------------------------------------------------------------------

/** 種を固定した乱数（mulberry32）。書き出すたびに雑音の形が変わらないようにする */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildCurve(length: number, range: number, shape: (x: number) => number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    curve[i] = shape(((i / (length - 1)) * 2 - 1) * range);
  }
  return curve;
}

let driveCurve: Float32Array<ArrayBuffer> | null = null;
let limiterCurve: Float32Array<ArrayBuffer> | null = null;

function getDriveCurve(): Float32Array<ArrayBuffer> {
  driveCurve ??= buildCurve(4097, DRIVE_RANGE, Math.tanh);
  return driveCurve;
}

/** 0.8 まではそのまま通し、そこから 1.0 へなめらかに頭打ちにする（音量 100% 以下なら単独では割れない） */
function getLimiterCurve(): Float32Array<ArrayBuffer> {
  limiterCurve ??= buildCurve(8193, LIMITER_RANGE, (x) => {
    const abs = Math.abs(x);
    if (abs <= LIMITER_KNEE) return x;
    const room = 1 - LIMITER_KNEE;
    return Math.sign(x) * (LIMITER_KNEE + room * Math.tanh((abs - LIMITER_KNEE) / room));
  });
  return limiterCurve;
}

interface ReverbSpec {
  seed: number;
  durationSec: number;
  /** 音が 60dB 小さくなるまでの秒数 */
  rt60Sec: number;
  /** 直接音から響き始めるまでの間 */
  preDelaySec: number;
  /** 響き始めの高域の上限と、終わりの高域の上限（壁や空気に吸われて暗くなる） */
  brightHz: number;
  darkHz: number;
  /** はっきり聞こえる跳ね返り（秒・大きさ）。左右で少しずらす */
  echoes: readonly { sec: number; gain: number }[];
}

type ReverbId = 'stadium' | 'hall' | 'bath' | 'cave' | 'nextRoom';

const REVERB_SPECS: Record<ReverbId, ReverbSpec> = {
  stadium: {
    seed: 11,
    durationSec: 3.2,
    rt60Sec: 3.4,
    preDelaySec: 0.07,
    brightHz: 5200,
    darkHz: 1100,
    echoes: [
      { sec: 0.13, gain: 9 },
      { sec: 0.24, gain: 7 },
      { sec: 0.37, gain: 5.5 },
      { sec: 0.53, gain: 4 },
      { sec: 0.74, gain: 2.6 },
    ],
  },
  hall: {
    seed: 23,
    durationSec: 2.6,
    rt60Sec: 2.4,
    preDelaySec: 0.024,
    brightHz: 7800,
    darkHz: 1900,
    echoes: [
      { sec: 0.031, gain: 2.4 },
      { sec: 0.047, gain: 2 },
      { sec: 0.068, gain: 1.6 },
    ],
  },
  bath: {
    seed: 37,
    durationSec: 1.3,
    rt60Sec: 1.25,
    preDelaySec: 0.003,
    brightHz: 11000,
    darkHz: 3600,
    echoes: [
      { sec: 0.006, gain: 5 },
      { sec: 0.0095, gain: 4.4 },
      { sec: 0.014, gain: 3.8 },
      { sec: 0.021, gain: 3 },
    ],
  },
  cave: {
    seed: 53,
    durationSec: 3.8,
    rt60Sec: 4,
    preDelaySec: 0.035,
    brightHz: 3000,
    darkHz: 650,
    echoes: [
      { sec: 0.19, gain: 8 },
      { sec: 0.41, gain: 6 },
      { sec: 0.68, gain: 4.2 },
      { sec: 1.02, gain: 2.8 },
    ],
  },
  nextRoom: {
    seed: 71,
    durationSec: 0.5,
    rt60Sec: 0.45,
    preDelaySec: 0.004,
    brightHz: 2600,
    darkHz: 700,
    echoes: [
      { sec: 0.011, gain: 3 },
      { sec: 0.019, gain: 2.2 },
    ],
  },
};

type NoiseId = 'radio' | 'line' | 'static' | 'crackle' | 'bubbles';

/** 1 次のローパスの係数 */
const onePole = (hz: number, sampleRate: number) => 1 - Math.exp((-2 * Math.PI * hz) / sampleRate);

export function buildReverbChannel(id: ReverbId, channel: number, sampleRate: number): Float32Array<ArrayBuffer> {
  const spec = REVERB_SPECS[id];
  const length = Math.max(1, Math.round(spec.durationSec * sampleRate));
  const data = new Float32Array(length);
  const random = createRandom(spec.seed * 1000 + channel);
  const start = Math.round(spec.preDelaySec * sampleRate);
  const decayPerSample = Math.log(1000) / (spec.rt60Sec * sampleRate);
  // 切れ目でプツッと鳴らないよう、最後の 15% で 0 へ落とす
  const fadeStart = Math.round(length * 0.85);

  for (let i = start; i < length; i += 1) {
    const envelope = Math.exp(-(i - start) * decayPerSample);
    const fade = i < fadeStart ? 1 : 1 - (i - fadeStart) / (length - fadeStart);
    data[i] = (random() * 2 - 1) * envelope * fade;
  }
  for (const echo of spec.echoes) {
    // 左右で最大 6% ずらすと、正面の 1 点ではなく周りから返ってくるように聞こえる
    const at = Math.round(echo.sec * (1 + (channel === 0 ? -0.5 : 0.5) * 0.12 * random()) * sampleRate);
    // 1 サンプルだけの反射は硬い音になるので、3 ミリ秒ほどに散らす
    const spread = Math.max(1, Math.round(0.003 * sampleRate));
    for (let i = 0; i < spread && at + i < length; i += 1) {
      data[at + i] += (random() * 2 - 1) * echo.gain * (1 - i / spread) * 0.35;
    }
    if (at < length) data[at] += echo.gain;
  }
  // 時間がたつほど暗くなるローパスを 2 回かける
  for (let pass = 0; pass < 2; pass += 1) {
    let state = 0;
    let coefficient = 0;
    for (let i = 0; i < length; i += 1) {
      if (i % 64 === 0) coefficient = onePole(lerpHz(spec.brightHz, spec.darkHz, i / length), sampleRate);
      state += coefficient * (data[i] - state);
      data[i] = state;
    }
  }
  return data;
}

function addPop(
  data: Float32Array,
  at: number,
  amplitude: number,
  decaySamples: number,
  random: () => number,
): void {
  const length = Math.round(decaySamples * 5);
  for (let i = 0; i < length; i += 1) {
    // ループの継ぎ目をまたいでも途切れないよう、先頭へ回り込ませる
    data[(at + i) % data.length] += (random() * 2 - 1) * amplitude * Math.exp(-i / decaySamples);
  }
}

/** ザーッという雑音。lowHz〜highHz の間だけを残す */
function fillHiss(
  data: Float32Array,
  sampleRate: number,
  random: () => number,
  lowHz: number,
  highHz: number,
  amplitude: number,
): void {
  const lowpass = onePole(highHz, sampleRate);
  const highpass = onePole(lowHz, sampleRate);
  let low = 0;
  let removed = 0;
  for (let i = 0; i < data.length; i += 1) {
    low += lowpass * (random() * 2 - 1 - low);
    removed += highpass * (low - removed);
    data[i] += (low - removed) * amplitude;
  }
}

const NOISE_DURATION_SEC: Record<NoiseId, number> = {
  radio: 9,
  line: 8,
  static: 7,
  // 33 回転のレコード 5 周ぶん（1 周 1.8 秒）。同じ傷が毎周鳴る
  crackle: 9,
  bubbles: 10,
};

export function buildNoiseData(id: NoiseId, sampleRate: number): Float32Array<ArrayBuffer> {
  const length = Math.max(1, Math.round(NOISE_DURATION_SEC[id] * sampleRate));
  const data = new Float32Array(length);
  const random = createRandom({ radio: 101, line: 211, static: 307, crackle: 401, bubbles: 503 }[id]);
  const at = (sec: number) => Math.round(sec * sampleRate) % length;

  if (id === 'radio') {
    fillHiss(data, sampleRate, random, 300, 5200, 1);
    for (let i = 0; i < 46; i += 1) {
      addPop(data, at(random() * NOISE_DURATION_SEC.radio), 0.5 + 2.4 * random() ** 3, sampleRate * lerp(0.0006, 0.003, random()), random);
    }
    // 選局がわずかにずれたときの、かすかな「ピュー」
    let phase = 0;
    for (let i = 0; i < length; i += 1) {
      const t = i / length;
      phase += (2 * Math.PI * (1150 + 420 * Math.sin(2 * Math.PI * t))) / sampleRate;
      data[i] += Math.sin(phase) * 0.045 * Math.sin(Math.PI * t) ** 2;
    }
  } else if (id === 'line') {
    fillHiss(data, sampleRate, random, 400, 3200, 1);
    // 電源まわりのうなり（ループの長さに整数回入る高さだけを使い、継ぎ目を作らない）
    for (let i = 0; i < length; i += 1) {
      const t = i / sampleRate;
      data[i] += 0.16 * Math.sin(2 * Math.PI * 200 * t)
        + 0.12 * Math.sin(2 * Math.PI * 300 * t)
        + 0.08 * Math.sin(2 * Math.PI * 400 * t);
    }
    for (let i = 0; i < 12; i += 1) {
      addPop(data, at(random() * NOISE_DURATION_SEC.line), 0.5 + random(), sampleRate * 0.001, random);
    }
  } else if (id === 'static') {
    fillHiss(data, sampleRate, random, 700, 4200, 1);
    // 電波が乱れたときの、ザッ・ザザッという強弱
    let level = 1;
    let target = 1;
    const step = Math.round(sampleRate * 0.03);
    for (let i = 0; i < length; i += 1) {
      if (i % step === 0) target = length - i < step * 4 ? 1 : lerp(0.45, 1.7, random() ** 2);
      level += (target - level) * 0.0012;
      data[i] *= level;
    }
    for (let i = 0; i < 60; i += 1) {
      addPop(data, at(random() * NOISE_DURATION_SEC.static), 0.4 + 1.8 * random() ** 2, sampleRate * 0.0015, random);
    }
  } else if (id === 'crackle') {
    fillHiss(data, sampleRate, random, 200, 6500, 0.35);
    for (let i = 0; i < 90; i += 1) {
      addPop(data, at(random() * NOISE_DURATION_SEC.crackle), 0.3 + 2.6 * random() ** 4, sampleRate * lerp(0.0002, 0.0011, random()), random);
    }
    for (let turn = 0; turn < 5; turn += 1) {
      addPop(data, at(turn * 1.8 + 0.42), 1.9, sampleRate * 0.0012, random);
      addPop(data, at(turn * 1.8 + 1.27), 1.2, sampleRate * 0.0008, random);
    }
  } else {
    fillHiss(data, sampleRate, random, 40, 260, 1.5);
    // 泡: 上がりながら短く鳴る丸い音を、いくつかまとめて出す
    for (let group = 0; group < 13; group += 1) {
      const groupAt = random() * NOISE_DURATION_SEC.bubbles;
      const count = 2 + Math.floor(random() * 6);
      for (let n = 0; n < count; n += 1) {
        const from = at(groupAt + n * lerp(0.05, 0.13, random()));
        const seconds = lerp(0.04, 0.11, random());
        const startHz = lerp(260, 720, random());
        const amplitude = lerp(0.25, 0.9, random());
        const samples = Math.round(seconds * sampleRate);
        let phase = 0;
        for (let i = 0; i < samples; i += 1) {
          const t = i / samples;
          phase += (2 * Math.PI * startHz * (1 + 0.9 * t * t)) / sampleRate;
          data[(from + i) % length] += Math.sin(phase) * amplitude * Math.sin(Math.PI * Math.min(1, t * 6) * 0.5) * Math.exp(-4 * t);
        }
      }
    }
  }

  let energy = 0;
  for (let i = 0; i < length; i += 1) energy += data[i] * data[i];
  const scale = NOISE_BUFFER_RMS / Math.sqrt(energy / length || 1);
  for (let i = 0; i < length; i += 1) data[i] *= scale;
  return data;
}

// ---------------------------------------------------------------------------
// ボイスチェンジャーの準備（AudioWorklet の読み込みは非同期）
// ---------------------------------------------------------------------------

const voiceChangerStates = new WeakMap<BaseAudioContext, 'loading' | 'ready' | 'failed'>();

/**
 * このエフェクトのグラフをすぐ作れるか。ボイスチェンジャーは読み込みが要るので、まだなら始めて false を返す
 * （毎フレーム呼んでよい）。使えない環境では false のまま（プレビューは元の音で鳴る）。
 */
export function prepareAudioEffect(ctx: BaseAudioContext, preset: ActiveAudioEffectPresetId): boolean {
  if (!isVoiceChangerPreset(preset)) return true;
  const state = voiceChangerStates.get(ctx);
  if (state) return state === 'ready';
  if (!ctx.audioWorklet) {
    voiceChangerStates.set(ctx, 'failed');
    console.warn('[audioEffect] AudioWorklet を使えないため、ボイスチェンジャーをプレビューできません');
    return false;
  }
  voiceChangerStates.set(ctx, 'loading');
  ctx.audioWorklet.addModule(voiceChangerWorkletUrl).then(
    () => { voiceChangerStates.set(ctx, 'ready'); },
    (error: unknown) => {
      voiceChangerStates.set(ctx, 'failed');
      console.warn('[audioEffect] ボイスチェンジャーを読み込めませんでした', error);
    },
  );
  return false;
}

/** 作った波形は AudioContext をまたいで使い回せる（書き出しと各カードで作り直さない） */
const bufferCache = new Map<string, AudioBuffer>();

function getCachedBuffer(
  ctx: BaseAudioContext,
  key: string,
  channels: number,
  build: (channel: number) => Float32Array<ArrayBuffer>,
): AudioBuffer {
  const cacheKey = `${key}@${ctx.sampleRate}`;
  const cached = bufferCache.get(cacheKey);
  if (cached) return cached;
  const first = build(0);
  const buffer = ctx.createBuffer(channels, first.length, ctx.sampleRate);
  buffer.copyToChannel(first, 0);
  for (let channel = 1; channel < channels; channel += 1) {
    buffer.copyToChannel(build(channel), channel);
  }
  bufferCache.set(cacheKey, buffer);
  return buffer;
}

// ---------------------------------------------------------------------------
// グラフの部品
// ---------------------------------------------------------------------------

interface Stage {
  entry: AudioNode;
  exit: AudioNode;
}

class GraphKit {
  private readonly nodes: AudioNode[] = [];
  private readonly oscillators: OscillatorNode[] = [];
  private readonly worklets: AudioWorkletNode[] = [];
  /** 組み立て中は値を直接入れ、鳴り始めてからはなめらかに動かす */
  private isBuilding = true;

  /**
   * @param isVoicePreprocessed 声を変える処理を、音源のデータに済ませてあるか（書き出し）
   */
  constructor(readonly ctx: BaseAudioContext, private readonly isVoicePreprocessed: boolean) {}

  finishBuilding(): void {
    this.isBuilding = false;
  }

  set(param: AudioParam, value: number): void {
    if (this.isBuilding) {
      param.value = value;
      return;
    }
    param.cancelScheduledValues(this.ctx.currentTime);
    param.setTargetAtTime(value, this.ctx.currentTime, PARAM_SMOOTHING_SEC);
  }

  private keep<T extends AudioNode>(node: T): T {
    this.nodes.push(node);
    return node;
  }

  gain(value = 1): GainNode {
    const node = this.keep(this.ctx.createGain());
    node.gain.value = value;
    return node;
  }

  filter(type: BiquadFilterType, hz: number, q = 0, gainDb = 0): BiquadFilterNode {
    const node = this.keep(this.ctx.createBiquadFilter());
    node.type = type;
    node.frequency.value = hz;
    node.Q.value = q;
    node.gain.value = gainDb;
    return node;
  }

  delay(sec: number, maxSec = 1): DelayNode {
    const node = this.keep(this.ctx.createDelay(maxSec));
    node.delayTime.value = sec;
    return node;
  }

  compressor(): DynamicsCompressorNode {
    return this.keep(this.ctx.createDynamicsCompressor());
  }

  chain(...nodes: AudioNode[]): Stage {
    for (let i = 1; i < nodes.length; i += 1) nodes[i - 1].connect(nodes[i]);
    return { entry: nodes[0], exit: nodes[nodes.length - 1] };
  }

  /** 揺れ（LFO）を AudioParam へ足す。戻り値の gain が揺れの深さ */
  wobble(target: AudioParam, hz: number): GainNode {
    const oscillator = this.keep(this.ctx.createOscillator());
    oscillator.frequency.value = hz;
    const depth = this.gain(0);
    oscillator.connect(depth);
    depth.connect(target);
    oscillator.start();
    this.oscillators.push(oscillator);
    return depth;
  }

  reverb(id: ReverbId): ConvolverNode {
    const node = this.keep(this.ctx.createConvolver());
    node.buffer = getCachedBuffer(this.ctx, `reverb:${id}`, 2, (channel) => buildReverbChannel(id, channel, this.ctx.sampleRate));
    return node;
  }

  /** 低音と高音を急に（24dB/oct）削る帯域制限 */
  band(): Stage & { apply: (lowHz: number, highHz: number) => void } {
    const highpasses = BUTTERWORTH_4TH_Q_DB.map((q) => this.filter('highpass', 20, q));
    const lowpasses = BUTTERWORTH_4TH_Q_DB.map((q) => this.filter('lowpass', 20000, q));
    const nyquist = this.ctx.sampleRate / 2;
    return {
      ...this.chain(...highpasses, ...lowpasses),
      apply: (lowHz, highHz) => {
        highpasses.forEach((node) => this.set(node.frequency, lowHz));
        lowpasses.forEach((node) => this.set(node.frequency, Math.min(highHz, nyquist * 0.98)));
      },
    };
  }

  /** ステレオを 1 本のスピーカーの音（モノラル）へ寄せる */
  mono(): Stage & { apply: (amount: number) => void } {
    const entry = this.gain();
    const exit = this.gain();
    const stereo = this.gain();
    const mono = this.gain(0);
    mono.channelCount = 1;
    mono.channelCountMode = 'explicit';
    entry.connect(stereo);
    entry.connect(mono);
    stereo.connect(exit);
    mono.connect(exit);
    return {
      entry,
      exit,
      apply: (amount) => {
        this.set(stereo.gain, 1 - amount);
        this.set(mono.gain, amount);
      },
    };
  }

  /** なめらかなひずみ。amount 1 はほぼそのまま、大きいほどつぶれる */
  drive(): Stage & { apply: (amount: number) => void } {
    const before = this.gain(1 / DRIVE_RANGE);
    const shaper = this.keep(this.ctx.createWaveShaper());
    shaper.curve = getDriveCurve();
    const after = this.gain();
    return {
      ...this.chain(before, shaper, after),
      apply: (amount) => {
        this.set(before.gain, amount / DRIVE_RANGE);
        // ふだんの声の振幅（0.3 前後）が同じ大きさで出るように戻す
        this.set(after.gain, 0.3 / Math.tanh(0.3 * amount));
      },
    };
  }

  limiter(): Stage {
    const before = this.gain(1 / LIMITER_RANGE);
    const shaper = this.keep(this.ctx.createWaveShaper());
    shaper.curve = getLimiterCurve();
    return this.chain(before, shaper);
  }

  /** 声の高さと太さを変える（ボイスチェンジャー） */
  voice(preset: ActiveAudioEffectPresetId): Stage & { apply: (strength: number) => void } {
    if (this.isVoicePreprocessed) {
      const through = this.gain();
      return { entry: through, exit: through, apply: () => {} };
    }
    const node = this.keep(new AudioWorkletNode(this.ctx, VOICE_CHANGER_PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
    }));
    this.worklets.push(node);
    return {
      entry: node,
      exit: node,
      apply: (strength) => {
        const ratios = resolveVoiceChangerRatios(preset, strength);
        if (!ratios) return;
        this.set(node.parameters.get('pitch')!, ratios.pitch);
        this.set(node.parameters.get('formant')!, ratios.formant);
      },
    };
  }

  /** 元の音と響きを混ぜる。wetEntry へ入れた音だけが響く */
  space(id: ReverbId, wetFilter?: Stage): Stage & { apply: (dry: number, wet: number) => void } {
    const entry = this.gain();
    const exit = this.gain();
    const dry = this.gain();
    const wet = this.gain(0);
    const reverb = this.reverb(id);
    entry.connect(dry);
    dry.connect(exit);
    if (wetFilter) {
      entry.connect(wetFilter.entry);
      wetFilter.exit.connect(reverb);
    } else {
      entry.connect(reverb);
    }
    reverb.connect(wet);
    wet.connect(exit);
    return {
      entry,
      exit,
      apply: (dryGain, wetGain) => {
        this.set(dry.gain, dryGain);
        this.set(wet.gain, wetGain);
      },
    };
  }

  dispose(): void {
    for (const oscillator of this.oscillators) {
      try {
        oscillator.stop();
      } catch {
        /* 停止済み */
      }
    }
    // 何か送ると処理を終える（voiceChanger.worklet.ts）
    for (const node of this.worklets) node.port.postMessage('stop');
    for (const node of this.nodes) node.disconnect();
  }
}

// ---------------------------------------------------------------------------
// エフェクトごとの組み立て
// ---------------------------------------------------------------------------

interface PresetGraph extends Stage {
  /** 強さ（0〜1）を反映する */
  apply: (strength: number) => void;
  noise?: {
    id: NoiseId;
    /** 量 100% のときの音量倍率（バッファの実効値 0.1 に掛ける） */
    maxGain: number;
    /** 環境音を通す先（無ければそのまま出力へ） */
    stage?: Stage;
  };
}

function joinStages(...stages: Stage[]): Stage {
  for (let i = 1; i < stages.length; i += 1) stages[i - 1].exit.connect(stages[i].entry);
  return { entry: stages[0].entry, exit: stages[stages.length - 1].exit };
}

const single = (node: AudioNode): Stage => ({ entry: node, exit: node });

/** 声を変えたあと、太い声・細い声らしく聞こえるように低音と高音を少し整える */
function buildVoicePreset(
  kit: GraphKit,
  preset: ActiveAudioEffectPresetId,
  tone: { lowDb: number; highDb: number },
): PresetGraph {
  const voice = kit.voice(preset);
  const low = kit.filter('lowshelf', 220);
  const high = kit.filter('highshelf', 4200);
  return {
    ...joinStages(voice, single(low), single(high)),
    apply: (s) => {
      voice.apply(s);
      kit.set(low.gain, tone.lowDb * s);
      kit.set(high.gain, tone.highDb * s);
    },
  };
}

const PRESET_BUILDERS: Record<ActiveAudioEffectPresetId, (kit: GraphKit) => PresetGraph> = {
  voiceLow: (kit) => buildVoicePreset(kit, 'voiceLow', { lowDb: 2, highDb: 1.5 }),
  voiceHigh: (kit) => buildVoicePreset(kit, 'voiceHigh', { lowDb: -3, highDb: 1 }),
  voiceChild: (kit) => buildVoicePreset(kit, 'voiceChild', { lowDb: -5, highDb: 0 }),
  voiceHelium: (kit) => buildVoicePreset(kit, 'voiceHelium', { lowDb: -6, highDb: 0 }),
  voiceHidden: (kit) => buildVoicePreset(kit, 'voiceHidden', { lowDb: 1, highDb: -9 }),

  radio: (kit) => {
    const mono = kit.mono();
    const band = kit.band();
    const body = kit.filter('peaking', 1500, 0.8);
    const drive = kit.drive();
    const smooth = kit.filter('lowpass', 18000, -3);
    // 電波の強さがゆっくり変わる感じ。声が弱まるときは雑音が強まる
    const fading = kit.gain();
    const fadingDepth = kit.wobble(fading.gain, 0.23);
    const swell = kit.gain();
    const swellDepth = kit.wobble(swell.gain, 0.23);
    return {
      ...joinStages(mono, band, single(body), drive, single(smooth), single(fading)),
      apply: (s) => {
        mono.apply(Math.min(1, s * 2.5));
        band.apply(lerpHz(30, 330, easeOut(s)), lerpHz(17000, 2600, easeOut(s)));
        kit.set(body.gain, 6 * s);
        drive.apply(lerp(1, 4.5, s));
        kit.set(smooth.frequency, lerpHz(18000, 3600, easeOut(s)));
        kit.set(fadingDepth.gain, 0.14 * s);
        kit.set(swellDepth.gain, -0.35 * s);
      },
      noise: { id: 'radio', maxGain: 0.62, stage: single(swell) },
    };
  },

  phone: (kit) => {
    const mono = kit.mono();
    const band = kit.band();
    const nasal = kit.filter('peaking', 1050, 1.1);
    const presence = kit.filter('peaking', 2300, 1.6);
    const drive = kit.drive();
    // ひずみで増えた高音も、受話器のスピーカーでは鳴らない
    const speaker = kit.band();
    return {
      ...joinStages(mono, band, single(nasal), single(presence), drive, speaker),
      apply: (s) => {
        mono.apply(Math.min(1, s * 2.5));
        band.apply(lerpHz(30, 400, easeOut(s)), lerpHz(17000, 2900, easeOut(s)));
        speaker.apply(lerpHz(30, 300, easeOut(s)), lerpHz(17000, 3400, easeOut(s)));
        kit.set(nasal.gain, 4 * s);
        kit.set(presence.gain, 7 * s);
        drive.apply(lerp(1, 3.2, s));
      },
      noise: { id: 'line', maxGain: 0.4 },
    };
  },

  transceiver: (kit) => {
    const mono = kit.mono();
    const band = kit.band();
    const bark = kit.filter('peaking', 1700, 1.2);
    const drive = kit.drive();
    const speaker = kit.band();
    return {
      ...joinStages(mono, band, single(bark), drive, speaker),
      apply: (s) => {
        mono.apply(Math.min(1, s * 2.5));
        band.apply(lerpHz(30, 700, easeOut(s)), lerpHz(17000, 2300, easeOut(s)));
        speaker.apply(lerpHz(30, 480, easeOut(s)), lerpHz(17000, 3000, easeOut(s)));
        kit.set(bark.gain, 10 * s);
        drive.apply(lerp(1, 14, s * s));
      },
      noise: { id: 'static', maxGain: 0.6 },
    };
  },

  megaphone: (kit) => {
    const mono = kit.mono();
    const band = kit.band();
    const horn = kit.filter('peaking', 1150, 1.8);
    const edge = kit.filter('peaking', 2600, 2);
    const drive = kit.drive();
    const speaker = kit.band();
    const dry = kit.gain();
    const slap = kit.delay(0.11);
    const slapTone = kit.filter('lowpass', 2600, -3);
    const slapLevel = kit.gain(0);
    const slapFeedback = kit.gain(0);
    const exit = kit.gain();
    const main = joinStages(mono, band, single(horn), single(edge), drive, speaker, single(dry));
    main.exit.connect(exit);
    kit.chain(dry, slap, slapTone, slapLevel, exit);
    kit.chain(slapTone, slapFeedback, slap);
    return {
      entry: main.entry,
      exit,
      apply: (s) => {
        mono.apply(Math.min(1, s * 2.5));
        band.apply(lerpHz(30, 620, easeOut(s)), lerpHz(17000, 4000, easeOut(s)));
        speaker.apply(lerpHz(30, 460, easeOut(s)), lerpHz(17000, 4800, easeOut(s)));
        kit.set(horn.gain, 9 * s);
        kit.set(edge.gain, 7 * s);
        drive.apply(lerp(1, 9, s * s));
        kit.set(slapLevel.gain, 0.34 * s);
        kit.set(slapFeedback.gain, 0.36 * s);
      },
    };
  },

  record: (kit) => {
    const band = kit.band();
    const body = kit.filter('peaking', 700, 0.7);
    const drive = kit.drive();
    // 回転むら: 33 回転（0.555Hz）の大きなうねりと、モーターの細かい震え
    const wow = kit.delay(0.012, 0.05);
    const wowDepth = kit.wobble(wow.delayTime, 0.555);
    const flutterDepth = kit.wobble(wow.delayTime, 6.3);
    return {
      ...joinStages(band, single(body), drive, single(wow)),
      apply: (s) => {
        band.apply(lerpHz(24, 140, easeOut(s)), lerpHz(18000, 4800, easeOut(s)));
        kit.set(body.gain, 3 * s);
        drive.apply(lerp(1, 2.2, s));
        kit.set(wowDepth.gain, 0.0022 * s);
        kit.set(flutterDepth.gain, 0.00007 * s);
      },
      noise: { id: 'crackle', maxGain: 0.62 },
    };
  },

  stadium: (kit) => {
    // 場内スピーカーを通した、少し細い音にしてから響かせる
    const low = kit.filter('highpass', 20, -3);
    const high = kit.filter('lowpass', 18000, -3);
    const voice = kit.filter('peaking', 1600, 0.8);
    const space = kit.space('stadium');
    return {
      ...joinStages(single(low), single(high), single(voice), space),
      apply: (s) => {
        kit.set(low.frequency, lerpHz(24, 230, s));
        kit.set(high.frequency, lerpHz(18000, 6000, s));
        kit.set(voice.gain, 3 * s);
        space.apply(lerp(1, 0.5, s), 1.5 * s);
      },
    };
  },

  hall: (kit) => {
    const space = kit.space('hall', kit.chain(kit.filter('highpass', 160, -3), kit.filter('lowpass', 9000, -3)));
    return { ...space, apply: (s) => space.apply(lerp(1, 0.62, s), 1.35 * s) };
  },

  bath: (kit) => {
    // 狭い浴室で特定の高さだけが鳴る「こもり」を少し足す
    const resonance = kit.filter('peaking', 420, 2.2);
    const space = kit.space('bath', single(kit.filter('highpass', 180, -3)));
    return {
      ...joinStages(single(resonance), space),
      apply: (s) => {
        kit.set(resonance.gain, 4 * s);
        space.apply(lerp(1, 0.6, s), 1.3 * s);
      },
    };
  },

  cave: (kit) => {
    const tone = kit.filter('highshelf', 3200);
    const space = kit.space('cave', single(kit.filter('highpass', 110, -3)));
    return {
      ...joinStages(single(tone), space),
      apply: (s) => {
        kit.set(tone.gain, -7 * s);
        space.apply(lerp(1, 0.5, s), 1.6 * s);
      },
    };
  },

  underwater: (kit) => {
    const band = kit.band();
    const pressure = kit.filter('peaking', 330, 1.4);
    // 水のゆらぎで音の高さと明るさがゆっくり揺れる
    const sway = kit.delay(0.014, 0.06);
    const slowDepth = kit.wobble(sway.delayTime, 0.7);
    const fastDepth = kit.wobble(sway.delayTime, 2.3);
    const shimmer = kit.filter('lowpass', 18000, 3);
    const shimmerDepth = kit.wobble(shimmer.frequency, 0.31);
    const space = kit.space('nextRoom');
    return {
      ...joinStages(band, single(pressure), single(shimmer), single(sway), space),
      apply: (s) => {
        band.apply(lerpHz(20, 70, s), lerpHz(17000, 700, easeOut(s)));
        kit.set(pressure.gain, 7 * s);
        kit.set(shimmer.frequency, lerpHz(17000, 1000, easeOut(s)));
        kit.set(shimmerDepth.gain, 330 * s);
        kit.set(slowDepth.gain, 0.0042 * s);
        kit.set(fastDepth.gain, 0.0009 * s);
        space.apply(lerp(1, 0.75, s), 0.9 * s);
      },
      noise: { id: 'bubbles', maxGain: 1.1 },
    };
  },

  nextRoom: (kit) => {
    const band = kit.band();
    const boom = kit.filter('peaking', 180, 1.1);
    const space = kit.space('nextRoom');
    return {
      ...joinStages(band, single(boom), space),
      apply: (s) => {
        band.apply(lerpHz(20, 75, s), lerpHz(17000, 480, easeOut(s)));
        kit.set(boom.gain, 5 * s);
        space.apply(lerp(1, 0.6, s), 1.1 * s);
      },
    };
  },

  clear: (kit) => {
    const rumble = kit.filter('highpass', 20, -3);
    const mud = kit.filter('peaking', 280, 0.9);
    const presence = kit.filter('peaking', 3300, 0.8);
    const air = kit.filter('highshelf', 8500);
    const leveler = kit.compressor();
    leveler.knee.value = 14;
    leveler.attack.value = 0.006;
    leveler.release.value = 0.18;
    return {
      ...joinStages(single(rumble), single(mud), single(leveler), single(presence), single(air)),
      apply: (s) => {
        kit.set(rumble.frequency, lerpHz(20, 110, s));
        kit.set(mud.gain, -5.5 * s);
        kit.set(presence.gain, 6.5 * s);
        kit.set(air.gain, 5 * s);
        kit.set(leveler.threshold, lerp(0, -32, s));
        kit.set(leveler.ratio, lerp(1, 4, s));
      },
    };
  },

  warm: (kit) => {
    const low = kit.filter('lowshelf', 230);
    const harsh = kit.filter('peaking', 3400, 0.8);
    const high = kit.filter('highshelf', 6500);
    const drive = kit.drive();
    return {
      ...joinStages(single(low), single(harsh), single(high), drive),
      apply: (s) => {
        kit.set(low.gain, 5 * s);
        kit.set(harsh.gain, -3.5 * s);
        kit.set(high.gain, -8 * s);
        drive.apply(lerp(1, 1.9, s));
      },
    };
  },

  bass: (kit) => {
    const sub = kit.filter('highpass', 26, -3);
    const shelf = kit.filter('lowshelf', 105);
    const punch = kit.filter('peaking', 68, 1);
    const mud = kit.filter('peaking', 330, 0.9);
    return {
      ...joinStages(single(sub), single(shelf), single(punch), single(mud)),
      apply: (s) => {
        kit.set(shelf.gain, 9 * s);
        kit.set(punch.gain, 3.5 * s);
        kit.set(mud.gain, -2.5 * s);
      },
    };
  },

  robot: (kit) => {
    const entry = kit.gain();
    const exit = kit.gain();
    const dry = kit.gain();
    // リング変調: 声に低い音の波を掛け合わせ、人の声の倍音の並びを崩す
    const ring = kit.gain(0);
    const ringDepth = kit.wobble(ring.gain, 52);
    ringDepth.gain.value = 1;
    const ringLevel = kit.gain(0);
    // ごく短いくり返しで、筒の中のような金属っぽい響きを足す
    const comb = kit.delay(0.0085, 0.05);
    const combFeedback = kit.gain(0);
    const combLevel = kit.gain(0);
    kit.chain(entry, dry, exit);
    kit.chain(entry, ring, ringLevel, exit);
    kit.chain(ringLevel, comb, combLevel, exit);
    kit.chain(comb, combFeedback, comb);
    return {
      entry,
      exit,
      apply: (s) => {
        kit.set(dry.gain, lerp(1, 0.12, s));
        kit.set(ringLevel.gain, 1.35 * s);
        kit.set(combFeedback.gain, 0.62 * s);
        kit.set(combLevel.gain, 0.7 * s);
      },
    };
  },
};

/**
 * エフェクトのグラフを作る。`input` へ音源をつなぎ、`output` を音量の GainNode へつなぐ。
 * 種類（preset）を変えるときは作り直す。強さ・環境音の量は `update` で変えられる。
 * ボイスチェンジャーは、先に `prepareAudioEffect` で読み込んでおく（音源に処理済みなら不要）。
 */
export function createAudioEffectGraph(
  ctx: BaseAudioContext,
  settings: AudioEffectSettings & { preset: ActiveAudioEffectPresetId },
  { isVoicePreprocessed = false }: { isVoicePreprocessed?: boolean } = {},
): AudioEffectGraph {
  const presetId = settings.preset;
  const kit = new GraphKit(ctx, isVoicePreprocessed);
  const preset = PRESET_BUILDERS[presetId](kit);
  const makeup = kit.gain();
  const limiter = kit.limiter();
  preset.exit.connect(makeup);
  makeup.connect(limiter.entry);

  const noise = preset.noise;
  const noiseLevel = noise ? kit.gain(0) : null;
  if (noise && noiseLevel) {
    if (noise.stage) {
      noiseLevel.connect(noise.stage.entry);
      noise.stage.exit.connect(limiter.entry);
    } else {
      noiseLevel.connect(limiter.entry);
    }
  }

  const apply = (next: AudioEffectSettings) => {
    preset.apply(next.strength);
    kit.set(makeup.gain, resolveMakeupGain(presetId, next.strength));
    // 小さい側を細かく選べるよう 2 乗のカーブにする
    if (noise && noiseLevel) kit.set(noiseLevel.gain, next.noise ** 2 * noise.maxGain);
  };
  apply(settings);
  kit.finishBuilding();

  let playingNoise: { source: AudioBufferSourceNode; edge: GainNode } | null = null;
  const stopNoise = (when = ctx.currentTime) => {
    if (!playingNoise) return;
    const { source, edge } = playingNoise;
    playingNoise = null;
    edge.gain.setValueAtTime(1, when);
    edge.gain.linearRampToValueAtTime(0, when + NOISE_EDGE_SEC);
    source.onended = () => {
      source.disconnect();
      edge.disconnect();
    };
    source.stop(when + NOISE_EDGE_SEC);
  };

  return {
    input: preset.entry,
    output: limiter.exit,
    update: apply,
    startNoise: (when = ctx.currentTime) => {
      if (!noise || !noiseLevel || playingNoise) return;
      const source = ctx.createBufferSource();
      source.buffer = getCachedBuffer(ctx, `noise:${noise.id}`, 1, () => buildNoiseData(noise.id, ctx.sampleRate));
      source.loop = true;
      const edge = ctx.createGain();
      edge.gain.setValueAtTime(0, when);
      edge.gain.linearRampToValueAtTime(1, when + NOISE_EDGE_SEC);
      source.connect(edge);
      edge.connect(noiseLevel);
      source.start(when);
      playingNoise = { source, edge };
    },
    stopNoise,
    dispose: () => {
      stopNoise();
      kit.dispose();
    },
  };
}
