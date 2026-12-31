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
 *            環境音（雑音・ざわめき・水滴）──↗
 * とする。環境音も後段の音量・フェードに従うので、ミュートやフェードで一緒に消える。
 * 複数を重ねるときは、この 1 組を「声 → 機器 → 場所 → 音質」の順に直列でつなぐ。前の段の雑音も次の段を通るので、
 * スタジアムで鳴るラジオなら、ラジオの雑音も一緒に響く。
 *
 * - 響き（インパルス応答）と環境音は計算で作る（audioEffectWaves.ts）。種を固定してあり、毎回同じ音になる。
 * - makeup は、強さや重ね方を変えても体感の音量がほぼ変わらないよう、実測で決めた補正（audioEffectLoudness.ts）。
 * - Biquad の lowpass / highpass の Q は dB 指定（Web Audio の仕様）。
 */
import type { AudioEffectLayer, AudioEffectPresetId, AudioEffectSettings } from '../types';
import { findAudioEffectPreset, isAudibleAudioEffectLayer } from './audioEffects';
import { resolveMakeupDb } from './audioEffectLoudness';
import {
  buildNoiseData,
  buildReverbChannel,
  getNoiseChannels,
  RECORD_TURN_SEC,
  type NoiseId,
  type ReverbId,
} from './audioEffectWaves';
import {
  isVoiceChangerPreset,
  resolveVoiceChangerParams,
  VOICE_CHANGER_MONOTONE_HZ,
  VOICE_CHANGER_PROCESSOR_NAME,
} from './voiceChanger';
import voiceChangerWorkletUrl from './voiceChanger.worklet.ts?worker&url';

export interface AudioEffectGraph {
  readonly input: AudioNode;
  readonly output: AudioNode;
  /** 強さ・環境音の量を変える（重ねている種類は同じまま）。再生中でも途切れないよう短くなめらかに動かす */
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
const DRIVE_RANGE = 10;
const LIMITER_RANGE = 4;
const LIMITER_KNEE = 0.8;

const lerp = (from: number, to: number, t: number) => from + (to - from) * t;
/** 周波数は聴こえ方に合わせて対数で補間する */
const lerpHz = (from: number, to: number, t: number) => from * (to / from) ** t;
/** 帯域の狭まり方。初期値の 70% で本物の機器に近い帯域（9 割がた）まで届かせ、残りは誇張に使う */
const easeOut = (t: number) => 1 - (1 - t) ** 2;
const dbToGain = (db: number) => 10 ** (db / 20);

// ---------------------------------------------------------------------------
// ひずみのカーブ（響きと環境音の波形は audioEffectWaves.ts）
// ---------------------------------------------------------------------------

function buildCurve(length: number, range: number, shape: (x: number) => number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    curve[i] = shape(((i / (length - 1)) * 2 - 1) * range);
  }
  return curve;
}

let driveCurve: Float32Array<ArrayBuffer> | null = null;
let tubeCurve: Float32Array<ArrayBuffer> | null = null;
let limiterCurve: Float32Array<ArrayBuffer> | null = null;
let rectifierCurve: Float32Array<ArrayBuffer> | null = null;
let voiceDetectorCurve: Float32Array<ArrayBuffer> | null = null;
let clampCurve: Float32Array<ArrayBuffer> | null = null;

function getDriveCurve(): Float32Array<ArrayBuffer> {
  driveCurve ??= buildCurve(4097, DRIVE_RANGE, Math.tanh);
  return driveCurve;
}

/** 真空管や炭素マイクのように、波形の上と下で違うつぶれ方をする（偶数次の倍音が付き、丸く太い音になる） */
function getTubeCurve(): Float32Array<ArrayBuffer> {
  const bias = 0.45;
  tubeCurve ??= buildCurve(4097, DRIVE_RANGE, (x) => (Math.tanh(x + bias) - Math.tanh(bias)) / (1 - Math.tanh(bias) ** 2));
  return tubeCurve;
}

const smoothstep = (from: number, to: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
const getRectifierCurve = () => (rectifierCurve ??= buildCurve(4097, 1, Math.abs));
/** 声の平均の大きさ → 話しているか（0〜1） */
const getVoiceDetectorCurve = () => (voiceDetectorCurve ??= buildCurve(8193, 1, (x) => smoothstep(0.006, 0.02, x)));
/** 1 を超えた分を切り落とす（足し合わせた「話している」信号を 0〜1 に収める） */
const getClampCurve = () => (clampCurve ??= buildCurve(3, 1, (x) => x));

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

// ---------------------------------------------------------------------------
// ボイスチェンジャーの準備（AudioWorklet の読み込みは非同期）
// ---------------------------------------------------------------------------

const voiceChangerStates = new WeakMap<BaseAudioContext, 'loading' | 'ready' | 'failed'>();

/**
 * このエフェクトのグラフをすぐ作れるか。ボイスチェンジャーは読み込みが要るので、まだなら始めて false を返す
 * （毎フレーム呼んでよい）。使えない環境では、声のエフェクトだけなら false のまま（プレビューは元の音で鳴る）。
 */
export function prepareAudioEffect(ctx: BaseAudioContext, settings: AudioEffectSettings): boolean {
  const layers = settings.layers.filter(isAudibleAudioEffectLayer);
  const others = layers.filter((layer) => !isVoiceChangerPreset(layer.preset));
  if (others.length === layers.length || prepareVoiceChanger(ctx)) return true;
  // 声の処理を使えない環境でも、重ねた機器や場所の音は掛ける（声だけ元のまま）
  return others.length > 0 && voiceChangerStates.get(ctx) === 'failed';
}

/** ボイスチェンジャーの処理を読み込む。使えるようになっていれば true */
export function prepareVoiceChanger(ctx: BaseAudioContext): boolean {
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

  shaper(curve: Float32Array<ArrayBuffer>): WaveShaperNode {
    const node = this.keep(this.ctx.createWaveShaper());
    node.curve = curve;
    return node;
  }

  /** なめらかなひずみ。amount 1 はほぼそのまま、大きいほどつぶれる */
  drive(curve = getDriveCurve()): Stage & { apply: (amount: number) => void } {
    const before = this.gain(1 / DRIVE_RANGE);
    const shaper = this.shaper(curve);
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
    return this.chain(this.gain(1 / LIMITER_RANGE), this.shaper(getLimiterCurve()));
  }

  /** 声の高さと太さを変える（ボイスチェンジャー） */
  voice(preset: AudioEffectPresetId): Stage & { apply: (strength: number) => void } {
    if (this.isVoicePreprocessed || voiceChangerStates.get(this.ctx) !== 'ready') {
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
        const params = resolveVoiceChangerParams(preset, strength);
        if (!params) return;
        for (const [name, value] of Object.entries(params)) this.set(node.parameters.get(name)!, value);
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
    /** 環境音だけを通す部品（無ければそのまま出力へ） */
    stage?: Stage;
    /** 環境音を音源と同じ場所で鳴らすときの入口（洞窟の水滴も、洞窟の響きを通す）。stage とは一緒に使わない */
    into?: AudioNode;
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
  preset: AudioEffectPresetId,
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

const PRESET_BUILDERS: Record<AudioEffectPresetId, (kit: GraphKit) => PresetGraph> = {
  voiceLow: (kit) => buildVoicePreset(kit, 'voiceLow', { lowDb: 2, highDb: 1.5 }),
  voiceHigh: (kit) => buildVoicePreset(kit, 'voiceHigh', { lowDb: -3, highDb: 1 }),
  voiceChild: (kit) => buildVoicePreset(kit, 'voiceChild', { lowDb: -5, highDb: -2 }),
  voiceAnimeGirl: (kit) => {
    // のどを締めた張りのある響き（3kHz 前後）と、きらっとした高音。胸の低い響きは抜く
    const voice = kit.voice('voiceAnimeGirl');
    const chest = kit.filter('lowshelf', 330);
    const cute = kit.filter('peaking', 1500, 1);
    const ring = kit.filter('peaking', 3300, 1.1);
    const air = kit.filter('highshelf', 7000);
    const leveler = kit.compressor();
    leveler.knee.value = 12;
    leveler.attack.value = 0.005;
    leveler.release.value = 0.12;
    return {
      ...joinStages(voice, single(chest), single(cute), single(ring), single(air), single(leveler)),
      apply: (s) => {
        voice.apply(s);
        kit.set(chest.gain, -9 * s);
        kit.set(cute.gain, 3 * s);
        kit.set(ring.gain, 9 * s);
        kit.set(air.gain, 6 * s);
        kit.set(leveler.threshold, lerp(0, -26, s));
        kit.set(leveler.ratio, lerp(1, 3, s));
      },
    };
  },

  voiceAnimeBoy: (kit) => {
    // 鼻にかかった声: 1kHz 付近が張り出し、その下の 500Hz 付近がへこむ。熱のこもった軽いつぶれを足す
    const voice = kit.voice('voiceAnimeBoy');
    const chest = kit.filter('lowshelf', 200);
    const hollow = kit.filter('peaking', 520, 1.6);
    const nose = kit.filter('peaking', 1050, 2);
    const ring = kit.filter('peaking', 2700, 1.5);
    const heat = kit.drive(getTubeCurve());
    const settle = kit.filter('highpass', 20, -3);
    return {
      ...joinStages(voice, single(chest), single(hollow), single(nose), heat, single(settle), single(ring)),
      apply: (s) => {
        voice.apply(s);
        kit.set(chest.gain, -4 * s);
        kit.set(hollow.gain, -8 * s);
        kit.set(nose.gain, 9 * s);
        kit.set(ring.gain, 8 * s);
        heat.apply(lerp(1, 2.2, s));
        kit.set(settle.frequency, lerpHz(20, 80, s));
      },
    };
  },
  voiceHelium: (kit) => buildVoicePreset(kit, 'voiceHelium', { lowDb: -6, highDb: 0 }),
  voiceHidden: (kit) => buildVoicePreset(kit, 'voiceHidden', { lowDb: 1, highDb: -9 }),

  radio: (kit) => {
    // 木の箱に入った真空管ラジオ: 箱の「ボン」という低めの響きと、丸くつぶれた声。電話より低い音が残る
    const mono = kit.mono();
    const low = kit.filter('highpass', 20, -3);
    const cabinet = kit.filter('peaking', 185, 1.5);
    const box = kit.filter('peaking', 520, 1.6);
    const tube = kit.drive(getTubeCurve());
    const cone = kit.filter('peaking', 2100, 1.8);
    const detector = kit.filter('lowpass', 18000, -3);
    const speaker = kit.filter('lowpass', 18000, -1);
    // 電離層で跳ね返った電波が重なり、音のどこかがゆっくり抜けていく（選択性フェージング）
    const fading = kit.gain();
    const skip = kit.delay(0.0004, 0.01);
    const skipDepth = kit.wobble(skip.delayTime, 0.13);
    const skipLevel = kit.gain(0);
    const exit = kit.gain();
    const fadingDepth = kit.wobble(exit.gain, 0.23);
    // 雑音も同じスピーカーから出るので、声と同じように高い音を落とす。声が弱まるときは雑音が強まる
    const swell = kit.gain();
    const swellDepth = kit.wobble(swell.gain, 0.23);
    const noiseSpeaker = joinStages(single(swell), single(kit.filter('lowpass', 3400, -1)), single(kit.filter('lowpass', 4200, -3)));
    const main = joinStages(
      mono, single(low), single(cabinet), single(box), tube, single(cone), single(detector), single(speaker), single(fading), single(exit),
    );
    kit.chain(fading, skip, skipLevel, exit);
    return {
      ...main,
      apply: (s) => {
        mono.apply(Math.min(1, s * 2.5));
        kit.set(low.frequency, lerpHz(24, 135, easeOut(s)));
        kit.set(cabinet.gain, 8 * s);
        kit.set(box.gain, 4 * s);
        tube.apply(lerp(1, 4.2, s));
        kit.set(cone.gain, 6 * s);
        kit.set(detector.frequency, lerpHz(18000, 2700, easeOut(s)));
        kit.set(speaker.frequency, lerpHz(18000, 3300, easeOut(s)));
        kit.set(skipDepth.gain, 0.00022 * s);
        kit.set(skipLevel.gain, 0.6 * s);
        kit.set(fadingDepth.gain, 0.17 * s);
        kit.set(swellDepth.gain, -0.4 * s);
      },
      noise: { id: 'radio', maxGain: 0.6, stage: noiseSpeaker },
    };
  },

  phone: (kit) => {
    // 固定電話の受話器: 300〜3400Hz だけがくっきり残る、細くて近い声。炭素マイクの軽いにごりが付く
    const mono = kit.mono();
    const band = kit.band();
    const dip = kit.filter('peaking', 700, 1.1);
    const earpiece = kit.filter('peaking', 2350, 1.7);
    const carbon = kit.drive(getTubeCurve());
    // ひずみで増えた高音も、受話器のスピーカーでは鳴らない
    const speaker = kit.band();
    const noiseSpeaker = kit.chain(kit.filter('highpass', 300, -3), kit.filter('lowpass', 3400, -3), kit.filter('lowpass', 3800, -3));
    return {
      ...joinStages(mono, band, single(dip), carbon, single(earpiece), speaker),
      apply: (s) => {
        mono.apply(Math.min(1, s * 2.5));
        band.apply(lerpHz(30, 430, easeOut(s)), lerpHz(17000, 3300, easeOut(s)));
        speaker.apply(lerpHz(30, 330, easeOut(s)), lerpHz(17000, 3500, easeOut(s)));
        kit.set(dip.gain, -5 * s);
        kit.set(earpiece.gain, 11 * s);
        carbon.apply(lerp(1, 2.4, s));
      },
      noise: { id: 'line', maxGain: 0.3, stage: noiseSpeaker },
    };
  },

  transceiver: (kit) => {
    // 手持ちの無線機: 狭い帯域で大きくつぶれた声。話し終えて送信ボタンを離すと「ザッ」と鳴る
    const mono = kit.mono();
    const band = kit.band();
    const limiter = kit.drive();
    const bark = kit.filter('peaking', 1500, 1.5);
    const speaker = kit.band();
    const main = joinStages(mono, band, single(bark), limiter, speaker);

    // 話している間だけ 1 になる信号。言葉の間の短い途切れで切れないよう、0.18 秒前までの分を足して収める。
    // （数 Hz のローパスで伸ばすと、ブラウザの計算精度が足りず値が発散する。遅延だけで作る）
    const detector = kit.chain(
      kit.shaper(getRectifierCurve()), kit.filter('lowpass', 30, -3), kit.shaper(getVoiceDetectorCurve()),
    );
    mono.exit.connect(detector.entry);
    const talking = kit.shaper(getClampCurve());
    detector.exit.connect(talking);
    for (const sec of [0.045, 0.09, 0.135, 0.18]) kit.chain(detector.exit, kit.delay(sec), talking);

    // 送信中のかすかな「サー」と、送信ボタンを離した直後 0.16 秒の「ザッ」（直前まで話していて、今は話していない間）
    const noiseEntry = kit.gain();
    const noiseSpeaker = kit.chain(noiseEntry, kit.filter('highpass', 700, -3), kit.filter('lowpass', 4200, -3)).exit;
    const noiseExit = kit.gain();
    const carrier = kit.gain(0);
    kit.chain(talking, kit.gain(0.3)).exit.connect(carrier.gain);
    kit.chain(noiseSpeaker, carrier, noiseExit);
    const wasTalking = kit.gain(0);
    kit.chain(talking, kit.delay(0.16)).exit.connect(wasTalking.gain);
    const isSilent = kit.gain(1);
    kit.chain(talking, kit.gain(-1)).exit.connect(isSilent.gain);
    kit.chain(noiseSpeaker, wasTalking, isSilent, noiseExit);
    return {
      ...main,
      apply: (s) => {
        mono.apply(Math.min(1, s * 2.5));
        band.apply(lerpHz(30, 620, easeOut(s)), lerpHz(17000, 2700, easeOut(s)));
        speaker.apply(lerpHz(30, 560, easeOut(s)), lerpHz(17000, 3000, easeOut(s)));
        kit.set(bark.gain, 9 * s);
        limiter.apply(lerp(1, 16, s * s));
      },
      noise: { id: 'static', maxGain: 1.7, stage: { entry: noiseEntry, exit: noiseExit } },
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
    // 蓄音機で聞く SP 盤: 金属のラッパの響き（いくつかの高さだけが強く鳴る）と、1 周ごとの回転むら
    const mono = kit.mono();
    const band = kit.band();
    const horn = [
      { node: kit.filter('peaking', 430, 2.2), db: 4 },
      { node: kit.filter('peaking', 980, 3), db: 6 },
      { node: kit.filter('peaking', 1900, 3.2), db: 5 },
      { node: kit.filter('peaking', 3100, 3.5), db: 6 },
    ];
    const needle = kit.drive(getTubeCurve());
    const wow = kit.delay(0.012, 0.05);
    const wowDepth = kit.wobble(wow.delayTime, 1 / RECORD_TURN_SEC);
    const driftDepth = kit.wobble(wow.delayTime, 0.31);
    const flutterDepth = kit.wobble(wow.delayTime, 7.1);
    return {
      ...joinStages(mono, band, needle, ...horn.map(({ node }) => single(node)), single(wow)),
      apply: (s) => {
        mono.apply(Math.min(1, s * 1.3));
        band.apply(lerpHz(24, 215, easeOut(s)), lerpHz(18000, 4000, easeOut(s)));
        for (const { node, db } of horn) kit.set(node.gain, db * s);
        needle.apply(lerp(1, 2.6, s));
        kit.set(wowDepth.gain, 0.0009 * s);
        kit.set(driftDepth.gain, 0.0024 * s);
        kit.set(flutterDepth.gain, 0.00006 * s);
      },
      noise: { id: 'crackle', maxGain: 0.7 },
    };
  },

  stadium: (kit) => {
    // 場内放送: 大出力のスピーカー向けに音量差をつぶした太い声が、何十 m も離れた所から次々に届く
    const low = kit.filter('highpass', 20, -3);
    const body = kit.filter('peaking', 210, 0.9);
    const presence = kit.filter('peaking', 1900, 0.8);
    const air = kit.filter('lowpass', 18000, -3);
    const leveler = kit.compressor();
    leveler.knee.value = 10;
    leveler.attack.value = 0.004;
    leveler.release.value = 0.16;
    const amp = kit.drive();
    const space = kit.space('stadium');
    return {
      ...joinStages(single(low), single(leveler), single(body), single(presence), amp, single(air), space),
      apply: (s) => {
        kit.set(low.frequency, lerpHz(24, 95, s));
        kit.set(leveler.threshold, lerp(0, -30, s));
        kit.set(leveler.ratio, lerp(1, 6, s));
        kit.set(body.gain, 6 * s);
        kit.set(presence.gain, 5 * s);
        amp.apply(lerp(1, 3, s));
        kit.set(air.frequency, lerpHz(18000, 4600, easeOut(s)));
        space.apply(lerp(1, 0.62, easeOut(s)), 1.3 * s);
      },
      noise: { id: 'crowd', maxGain: 0.8 },
    };
  },

  hall: (kit) => {
    const space = kit.space('hall', kit.chain(kit.filter('highpass', 70, -3), kit.filter('lowpass', 9000, -3)));
    return { ...space, apply: (s) => space.apply(lerp(1, 0.72, s), 1.2 * s) };
  },

  bath: (kit) => {
    // 浴槽や壁に囲まれた狭い所で、声の低めの高さがこもって鳴る
    const boxy = kit.filter('peaking', 360, 1.6);
    const space = kit.space('bath', single(kit.filter('highpass', 95, -3)));
    return {
      ...joinStages(single(boxy), space),
      apply: (s) => {
        kit.set(boxy.gain, 4 * s);
        space.apply(lerp(1, 0.38, s), 1.6 * s);
      },
      noise: { id: 'bathWater', maxGain: 0.5, into: space.entry },
    };
  },

  cave: (kit) => {
    const tone = kit.filter('highshelf', 2200);
    const space = kit.space('cave', single(kit.filter('highpass', 60, -3)));
    return {
      ...joinStages(single(tone), space),
      apply: (s) => {
        kit.set(tone.gain, -12 * s);
        space.apply(lerp(1, 0.55, s), 1.5 * s);
      },
      noise: { id: 'drips', maxGain: 0.32, into: space.entry },
    };
  },

  underwater: (kit) => {
    // 水中では鼓膜がうまく働かず、骨を伝う低い音ばかりになる。高い音はほとんど消え、ゆっくり揺れる
    const band = kit.band();
    const pressure = kit.filter('peaking', 260, 2.4);
    const sway = kit.delay(0.016, 0.06);
    const slowDepth = kit.wobble(sway.delayTime, 0.55);
    const fastDepth = kit.wobble(sway.delayTime, 1.9);
    const shimmer = kit.filter('lowpass', 18000, 5);
    const shimmerDepth = kit.wobble(shimmer.frequency, 0.37);
    // 水の動きで近づいたり遠ざかったりする
    const surge = kit.gain();
    const surgeDepth = kit.wobble(surge.gain, 0.42);
    const noiseBand = kit.chain(kit.filter('lowpass', 1500, -3), kit.filter('lowpass', 1500, -3));
    return {
      ...joinStages(band, single(pressure), single(shimmer), single(sway), single(surge)),
      apply: (s) => {
        band.apply(lerpHz(20, 60, s), lerpHz(17000, 560, easeOut(s)));
        kit.set(pressure.gain, 10 * s);
        kit.set(shimmer.frequency, lerpHz(17000, 720, easeOut(s)));
        kit.set(shimmerDepth.gain, 260 * s);
        kit.set(slowDepth.gain, 0.0058 * s);
        kit.set(fastDepth.gain, 0.0011 * s);
        kit.set(surgeDepth.gain, 0.22 * s);
      },
      noise: { id: 'bubbles', maxGain: 1.1, stage: noiseBand },
    };
  },

  nextRoom: (kit) => {
    // 壁は高い音ほど通しにくい（1 オクターブごとに 6dB 以上）。急に切らず、なだらかに落とすと壁らしくなる
    const mass = kit.filter('lowpass', 18000, -5);
    const cavity = kit.filter('lowpass', 18000, -6);
    const boom = kit.filter('peaking', 170, 0.6);
    // 石こうボードは 2.5kHz あたりで少しだけ音を通す（コインシデンス効果）
    const leak = kit.filter('peaking', 2500, 1.6);
    const space = kit.space('nextRoom');
    return {
      ...joinStages(single(mass), single(cavity), single(boom), single(leak), space),
      apply: (s) => {
        kit.set(mass.frequency, lerpHz(18000, 320, easeOut(s)));
        kit.set(cavity.frequency, lerpHz(18000, 680, easeOut(s)));
        kit.set(boom.gain, 5 * s);
        kit.set(leak.gain, 9 * s);
        space.apply(lerp(1, 0.4, s), 1.25 * s);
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
    // 真空管アンプや録音テープのように、胸の響きをふくらませ、きつい高音を丸める
    const body = kit.filter('peaking', 290, 0.7);
    const harsh = kit.filter('peaking', 3200, 0.8);
    const high = kit.filter('highshelf', 5200);
    const tube = kit.drive(getTubeCurve());
    const settle = kit.filter('highpass', 20, -3);
    return {
      ...joinStages(single(body), tube, single(settle), single(harsh), single(high)),
      apply: (s) => {
        kit.set(body.gain, 5.5 * s);
        tube.apply(lerp(1, 2.4, s));
        kit.set(settle.frequency, lerpHz(20, 55, s));
        kit.set(harsh.gain, -5 * s);
        kit.set(high.gain, -11 * s);
      },
    };
  },

  bass: (kit) => {
    const entry = kit.gain();
    const sub = kit.filter('highpass', 26, -3);
    const shelf = kit.filter('lowshelf', 105);
    const punch = kit.filter('peaking', 68, 1);
    const mud = kit.filter('peaking', 330, 0.9);
    const exit = kit.gain();
    kit.chain(entry, sub, shelf, punch, mud, exit);
    // 低音から倍音を作って足す。スマホなど、低い音が出ないスピーカーでも低音の厚みを感じられる
    const harmonics = kit.drive(getTubeCurve());
    const level = kit.gain(0);
    joinStages(
      single(entry), single(kit.filter('lowpass', 120, -3)), harmonics,
      single(kit.filter('highpass', 110, -3)), single(kit.filter('lowpass', 420, -3)), single(level), single(exit),
    );
    return {
      entry,
      exit,
      apply: (s) => {
        kit.set(shelf.gain, 10 * s);
        kit.set(punch.gain, 4 * s);
        kit.set(mud.gain, -2.5 * s);
        harmonics.apply(lerp(1, 7, s));
        kit.set(level.gain, 1.5 * s);
      },
    };
  },

  robot: (kit) => {
    // 声を一定の高さにそろえ（voiceChangerDsp.ts）、同じ高さで鳴る短いくり返しを足して、金属の筒のような音にする
    const voice = kit.voice('robot');
    const thin = kit.filter('highpass', 20, -3);
    const edge = kit.filter('peaking', 2600, 1.2);
    const exit = kit.gain();
    const main = joinStages(voice, single(thin), single(edge), single(exit));
    const pipes = [1, 2.5].map((ratio) => {
      const pipe = kit.delay(1 / (VOICE_CHANGER_MONOTONE_HZ * ratio), 0.05);
      const feedback = kit.gain(0);
      const level = kit.gain(0);
      kit.chain(edge, pipe, level, exit);
      kit.chain(pipe, feedback, pipe);
      return { feedback, level };
    });
    return {
      ...main,
      apply: (s) => {
        voice.apply(s);
        kit.set(thin.frequency, lerpHz(20, 130, s));
        kit.set(edge.gain, 5 * s);
        pipes.forEach(({ feedback, level }, index) => {
          kit.set(feedback.gain, (index === 0 ? 0.72 : 0.55) * s);
          kit.set(level.gain, (index === 0 ? 0.75 : 0.4) * s);
        });
      },
    };
  },
};

/** エフェクト 1 種類ぶんのグラフ */
function createLayerGraph(
  ctx: BaseAudioContext,
  layer: AudioEffectLayer,
  previousLayer: AudioEffectLayer | null,
  isVoicePreprocessed: boolean,
) {
  const presetId = layer.preset;
  const kit = new GraphKit(ctx, isVoicePreprocessed);
  const preset = PRESET_BUILDERS[presetId](kit);
  const makeup = kit.gain();
  const limiter = kit.limiter();
  preset.exit.connect(makeup);
  makeup.connect(limiter.entry);

  const noise = preset.noise;
  const noiseLevel = noise ? kit.gain(0) : null;
  if (noise && noiseLevel) {
    if (noise.stage) noise.stage.exit.connect(limiter.entry);
    noiseLevel.connect(noise.into ?? noise.stage?.entry ?? limiter.entry);
  }

  const apply = (next: AudioEffectLayer, previous: AudioEffectLayer | null) => {
    preset.apply(next.strength);
    kit.set(makeup.gain, dbToGain(resolveMakeupDb(next, previous)));
    // 小さい側を細かく選べるよう 2 乗のカーブにする
    if (noise && noiseLevel) kit.set(noiseLevel.gain, next.noise ** 2 * noise.maxGain);
  };
  apply(layer, previousLayer);
  kit.finishBuilding();

  let playingNoise: { source: AudioBufferSourceNode; edge: GainNode } | null = null;
  const stopNoise = (when = ctx.currentTime) => {
    if (!playingNoise) return;
    const { source, edge } = playingNoise;
    // 響くエフェクトでは、観客や水滴も余韻と一緒に消えていく（音量は、余韻の側で下げる）
    const end = when + (findAudioEffectPreset(presetId)?.tailSec ?? 0);
    playingNoise = null;
    edge.gain.setValueAtTime(1, end);
    edge.gain.linearRampToValueAtTime(0, end + NOISE_EDGE_SEC);
    source.onended = () => {
      source.disconnect();
      edge.disconnect();
    };
    source.stop(end + NOISE_EDGE_SEC);
  };

  return {
    input: preset.entry,
    output: limiter.exit,
    update: apply,
    startNoise: (when = ctx.currentTime) => {
      if (!noise || !noiseLevel || playingNoise) return;
      const source = ctx.createBufferSource();
      source.buffer = getCachedBuffer(
        ctx, `noise:${noise.id}`, getNoiseChannels(noise.id), (channel) => buildNoiseData(noise.id, ctx.sampleRate, channel),
      );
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

/** グラフを作り直さずに `update` で済むか（重ねている種類が同じか）を見分けるキー */
export function getAudioEffectGraphKey(settings: AudioEffectSettings): string {
  return settings.layers.filter(isAudibleAudioEffectLayer).map((layer) => layer.preset).join('+');
}

/**
 * エフェクトのグラフを作る。`input` へ音源をつなぎ、`output` を音量の GainNode へつなぐ。
 * 重ねる種類（`getAudioEffectGraphKey`）が変わるときは作り直す。強さ・環境音の量は `update` で変えられる。
 * ボイスチェンジャーは、先に `prepareAudioEffect` で読み込んでおく（音源に処理済みなら不要）。
 */
export function createAudioEffectGraph(
  ctx: BaseAudioContext,
  settings: AudioEffectSettings,
  { isVoicePreprocessed = false }: { isVoicePreprocessed?: boolean } = {},
): AudioEffectGraph {
  const audibleLayers = (value: AudioEffectSettings) => value.layers.filter(isAudibleAudioEffectLayer);
  const graphs = audibleLayers(settings).map((layer, index, layers) => (
    createLayerGraph(ctx, layer, layers[index - 1] ?? null, isVoicePreprocessed)
  ));
  for (let i = 1; i < graphs.length; i += 1) graphs[i - 1].output.connect(graphs[i].input);
  return {
    input: graphs[0].input,
    output: graphs[graphs.length - 1].output,
    update: (next) => audibleLayers(next).forEach((layer, index, layers) => (
      graphs[index].update(layer, layers[index - 1] ?? null)
    )),
    startNoise: (when) => graphs.forEach((graph) => graph.startNoise(when)),
    stopNoise: (when) => graphs.forEach((graph) => graph.stopNoise(when)),
    dispose: () => graphs.forEach((graph) => graph.dispose()),
  };
}
