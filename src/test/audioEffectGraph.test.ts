/**
 * @file audioEffectGraph.test.ts
 * @description 音声エフェクトの配線（プレビューへの差し込み・書き出し）と、計算で作る響き・環境音。
 * 音そのもの（帯域・残響・音量）は実ブラウザの OfflineAudioContext で測って調整した（13-365 の記録）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioEffectSettings } from '../types';
import { AUDIO_EFFECT_PRESETS, createAudioEffectSettings, getAudioEffectTailSec } from '../utils/audioEffects';
import { NEUTRAL_VOICE_PARAMS } from '../utils/voiceChangerDsp';
import { createAudioEffectGraph, getAudioEffectGraphKey } from '../utils/audioEffectGraph';
import { resolveMakeupDb } from '../utils/audioEffectLoudness';
import { buildNoiseData, buildReverbChannel, type ReverbId } from '../utils/audioEffectWaves';
import { releaseLiveAudioEffect, syncLiveAudioEffect } from '../utils/audioEffectLiveChain';
import { connectExportAudioSource } from '../flavors/standard/export/exportAudioEffects';

/** 接続を記録する偽のノード */
class FakeNode {
  readonly outputs = new Set<unknown>();
  readonly onlyInput: string;
  started: number[] = [];
  stopped: number[] = [];
  onended: (() => void) | null = null;
  [key: string]: unknown;

  constructor(kind: string) {
    this.onlyInput = kind;
    for (const name of ['gain', 'frequency', 'Q', 'delayTime', 'threshold', 'ratio', 'knee', 'attack', 'release']) {
      this[name] = {
        value: 0,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        setTargetAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
      };
    }
  }

  connect(target: unknown) { this.outputs.add(target); return target; }
  disconnect(target?: unknown) {
    if (target === undefined) this.outputs.clear();
    else if (!this.outputs.delete(target)) throw new Error('InvalidAccessError');
  }
  start(when = 0) { this.started.push(when); }
  stop(when = 0) { this.stopped.push(when); }
}

class FakeContext {
  readonly nodes: FakeNode[] = [];
  currentTime = 0;
  audioWorklet?: { addModule: (url: string) => Promise<void> };
  // 波形の計算を軽くするため、テストでは低いサンプルレートにする
  sampleRate = 8000;
  private create(kind: string) {
    const node = new FakeNode(kind);
    this.nodes.push(node);
    return node;
  }
  createGain() { return this.create('gain'); }
  createBiquadFilter() { return this.create('filter'); }
  createDelay() { return this.create('delay'); }
  createDynamicsCompressor() { return this.create('compressor'); }
  createOscillator() { return this.create('oscillator'); }
  createConvolver() { return this.create('convolver'); }
  createWaveShaper() { return this.create('shaper'); }
  createBufferSource() { return this.create('source'); }
  createBuffer(channels: number, length: number, sampleRate: number) {
    return { numberOfChannels: channels, length, sampleRate, copyToChannel: vi.fn() };
  }
  of(kind: string) { return this.nodes.filter((node) => node.onlyInput === kind); }
}

/** 偽の AudioWorkletNode（作られたノードを ctx に記録する） */
class FakeWorkletNode extends FakeNode {
  readonly port = { postMessage: vi.fn() };
  readonly parameters = new Map(Object.keys(NEUTRAL_VOICE_PARAMS).map((name) => [name, {
    value: 1, setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn(),
  }]));
  constructor(ctx: FakeContext) {
    super('worklet');
    ctx.nodes.push(this);
  }
}
vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);

const asContext = (ctx: FakeContext) => ctx as unknown as BaseAudioContext;
const asNode = (node: FakeNode) => node as unknown as AudioNode;

/** from から to まで、つながりをたどって音が届くか */
function reaches(from: unknown, to: unknown, seen = new Set<unknown>()): boolean {
  if (from === to) return true;
  if (!(from instanceof FakeNode) || seen.has(from)) return false;
  seen.add(from);
  return [...from.outputs].some((next) => reaches(next, to, seen));
}

describe('エフェクトのグラフ', () => {
  it.each(AUDIO_EFFECT_PRESETS.map((preset) => preset.id))('%s: 入力から出力まで音が通り、片付けるとノードが止まる', (id) => {
    const ctx = new FakeContext();
    const graph = createAudioEffectGraph(asContext(ctx), createAudioEffectSettings(id));
    expect(reaches(graph.input, graph.output)).toBe(true);

    const hasNoise = Boolean(AUDIO_EFFECT_PRESETS.find((preset) => preset.id === id)?.noiseLabel);
    graph.startNoise(1);
    graph.startNoise(1);
    expect(ctx.of('source')).toHaveLength(hasNoise ? 1 : 0);
    if (hasNoise) expect(reaches(ctx.of('source')[0], graph.output)).toBe(true);

    graph.dispose();
    expect(ctx.of('oscillator').every((node) => node.stopped.length === 1)).toBe(true);
    expect(ctx.of('source').every((node) => node.stopped.length === 1)).toBe(true);
    ctx.of('worklet').forEach((node) => {
      expect((node as unknown as FakeWorkletNode).port.postMessage).toHaveBeenCalledTimes(1);
    });
    expect(reaches(graph.input, graph.output)).toBe(false);
  });
});

describe('重ねたとき', () => {
  it('声 → 機器 → 場所の順に 1 本でつながり、機器の雑音も場所の響きを通る', () => {
    const ctx = new FakeContext();
    const graph = createAudioEffectGraph(asContext(ctx), createAudioEffectSettings('stadium', 'radio', 'voiceHigh'));
    graph.startNoise(0);
    const [reverb] = ctx.of('convolver');
    const [radioNoise, crowd] = ctx.of('source');
    expect(reaches(graph.input, reverb)).toBe(true);
    expect(reaches(radioNoise, reverb)).toBe(true);
    // 観客のざわめきは、場所の側で鳴る（響きをもう一度は通さない）
    expect(reaches(crowd, reverb)).toBe(false);
    expect(reaches(crowd, graph.output)).toBe(true);
    graph.dispose();
    expect(reaches(graph.input, graph.output)).toBe(false);
    expect(ctx.of('source').every((node) => node.stopped.length === 1)).toBe(true);
  });

  it('音が変わらない段（強さ 0 で環境音なし）は作らない', () => {
    const [phoneLayer] = createAudioEffectSettings('phone').layers;
    const settings = { layers: [phoneLayer, { preset: 'hall', strength: 0, noise: 0.4 }] } as const;
    expect(getAudioEffectGraphKey(settings)).toBe('phone');
    const ctx = new FakeContext();
    createAudioEffectGraph(asContext(ctx), settings);
    expect(ctx.of('convolver')).toHaveLength(0);
  });

  it('音量の補正は、前の段との組み合わせでも変わる', () => {
    const [transceiver, wall] = createAudioEffectSettings('transceiver', 'nextRoom').layers;
    const alone = resolveMakeupDb(wall, null);
    expect(resolveMakeupDb(wall, transceiver)).toBeGreaterThan(alone + 3);
    expect(resolveMakeupDb(wall, { ...transceiver, strength: 0 })).toBeCloseTo(alone, 6);
    expect(resolveMakeupDb({ ...wall, strength: 0 }, transceiver)).toBeCloseTo(0, 6);
  });
});

/** 長い波形の比較（toEqual は差分の表示の準備があり、長い配列では遅い） */
const isSameWave = (a: Float32Array, b: Float32Array) => (
  a.length === b.length && a.every((value, i) => value === b[i])
);

describe('計算で作る波形', () => {
  it('響きは毎回同じ・左右で別の波形で、最後は 0 まで消える', () => {
    const left = buildReverbChannel('hall', 0, 8000);
    expect(isSameWave(buildReverbChannel('hall', 0, 8000), left)).toBe(true);
    expect(isSameWave(buildReverbChannel('hall', 1, 8000), left)).toBe(false);
    expect(Math.abs(left[left.length - 1])).toBeLessThan(1e-3);
    expect(left.every(Number.isFinite)).toBe(true);
  });

  /** hz 付近の成分が、from 秒から to 秒までに弱まる量（dB） */
  const decayDb = (data: Float32Array, hz: number, from: number, to: number) => {
    const level = (sec: number) => {
      const start = Math.round(sec * 16000);
      const size = 3200;
      let energy = 0;
      // 雑音なので、近い高さをいくつか平均する
      for (let step = -4; step <= 4; step += 1) {
        const w = (2 * Math.PI * hz * (1 + step * 0.03)) / 16000;
        let re = 0;
        let im = 0;
        for (let i = 0; i < size; i += 1) {
          re += data[start + i] * Math.cos(w * i);
          im += data[start + i] * Math.sin(w * i);
        }
        energy += re * re + im * im;
      }
      return 10 * Math.log10(energy);
    };
    return level(from) - level(to);
  };

  it.each(['stadium', 'hall', 'cave'] as const satisfies readonly ReverbId[])('%s: 実際の広い場所と同じく、高い音ほど早く消える', (id) => {
    const data = buildReverbChannel(id, 0, 16000);
    expect(decayDb(data, 5000, 0.05, 1.6)).toBeGreaterThan(decayDb(data, 300, 0.05, 1.6) + 6);
  });

  it('お風呂はホールや洞窟よりずっと短く、数十ミリ秒で響きが埋まる', () => {
    const bath = buildReverbChannel('bath', 0, 16000);
    expect(decayDb(bath, 500, 0.1, 0.9)).toBeGreaterThan(decayDb(buildReverbChannel('hall', 0, 16000), 500, 0.1, 0.9) + 8);
    const filled = bath.subarray(160, 960).filter((value) => value !== 0).length;
    expect(filled).toBeGreaterThan(700);
  });

  it.each(['radio', 'line', 'static', 'crackle', 'bubbles', 'crowd', 'drips', 'bathWater'] as const)('環境音 %s は毎回同じで、音量の基準がそろっている', (id) => {
    const data = buildNoiseData(id, 8000);
    expect(isSameWave(buildNoiseData(id, 8000), data)).toBe(true);
    const rms = Math.sqrt(data.reduce((sum, value) => sum + value * value, 0) / data.length);
    expect(rms).toBeCloseTo(0.1, 3);
  });
});

describe('プレビューへの差し込み', () => {
  const setup = (paused = true) => {
    const ctx = new FakeContext();
    const source = new FakeNode('element');
    const gain = new FakeNode('volume');
    source.connect(gain);
    const element = document.createElement('audio');
    let isPaused = paused;
    Object.defineProperty(element, 'paused', { get: () => isPaused });
    const setPaused = (next: boolean) => {
      isPaused = next;
      element.dispatchEvent(new Event(next ? 'pause' : 'play'));
    };
    const sync = (settings: AudioEffectSettings | null) => syncLiveAudioEffect({
      ctx: asContext(ctx), source: asNode(source), gain: asNode(gain), element, settings,
    });
    const isDirect = () => source.outputs.has(gain);
    const noises = () => ctx.of('source');
    return { ctx, source, gain, sync, setPaused, isDirect, noises };
  };

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('エフェクトを使わない音源は、配線もノードも変えない', () => {
    const { ctx, source, gain, sync } = setup(false);
    sync(null);
    sync(createAudioEffectSettings());
    expect([...source.outputs]).toEqual([gain]);
    expect(ctx.nodes).toHaveLength(0);
  });

  it('停止中は直結のまま待ち、再生が始まるとエフェクトを通す（雑音も再生中だけ鳴る）', () => {
    const { source, gain, sync, setPaused, isDirect, noises } = setup();
    sync(createAudioEffectSettings('radio'));
    expect(isDirect()).toBe(true);
    expect(noises()).toHaveLength(0);

    setPaused(false);
    expect(isDirect()).toBe(false);
    expect(reaches(source, gain)).toBe(true);
    expect(noises()).toHaveLength(1);

    setPaused(true);
    expect(noises()[0].stopped).toHaveLength(1);
    vi.advanceTimersByTime(5000);
    expect(isDirect()).toBe(true);
  });

  it('再生開始のイベントが届かなくても、再生中の要素には差し込む', () => {
    const { sync, isDirect } = setup(false);
    sync(createAudioEffectSettings('phone'));
    expect(isDirect()).toBe(false);
  });

  it('止まっても響きが消えるまでは外さず、その間に再生が戻れば通したままにする', () => {
    const settings = createAudioEffectSettings('stadium');
    const { sync, setPaused, isDirect } = setup(false);
    sync(settings);
    setPaused(true);
    vi.advanceTimersByTime(getAudioEffectTailSec(settings) * 1000 - 100);
    expect(isDirect()).toBe(false);
    setPaused(false);
    vi.advanceTimersByTime(60_000);
    expect(isDirect()).toBe(false);
  });

  it('つなぎ替えの途中でも、音源の行き先が無くなる瞬間を作らない（動画の再生が止まるのを防ぐ）', () => {
    const { source, sync, setPaused } = setup();
    let minOutputs = Infinity;
    const original = source.disconnect.bind(source);
    source.disconnect = (target?: unknown) => {
      original(target);
      minOutputs = Math.min(minOutputs, source.outputs.size);
    };
    sync(createAudioEffectSettings('stadium'));
    setPaused(false);
    sync(createAudioEffectSettings('phone'));
    sync(null);
    sync(createAudioEffectSettings('hall'));
    setPaused(true);
    vi.advanceTimersByTime(10_000);
    expect(minOutputs).toBeGreaterThanOrEqual(1);
  });

  it('ボイスチェンジャーは読み込みが終わるまで今の音のまま待ち、終わったら差し込む', async () => {
    const { ctx, sync, isDirect } = setup(false);
    let finishLoading = () => {};
    const addModule = vi.fn(() => new Promise<void>((resolve) => { finishLoading = resolve; }));
    ctx.audioWorklet = { addModule };
    const settings = createAudioEffectSettings('voiceLow');
    sync(settings);
    sync(settings);
    expect(addModule).toHaveBeenCalledTimes(1);
    expect(isDirect()).toBe(true);

    finishLoading();
    await Promise.resolve();
    sync(settings);
    expect(isDirect()).toBe(false);
    expect(ctx.of('worklet')).toHaveLength(1);
  });

  it('ボイスチェンジャーを使えない環境でも、重ねた機器や場所の音は掛ける', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx, sync, isDirect } = setup(false);
    sync(createAudioEffectSettings('voiceHigh', 'stadium'));
    expect(isDirect()).toBe(false);
    expect(ctx.of('worklet')).toHaveLength(0);
    expect(ctx.of('convolver')).toHaveLength(1);
    warn.mockRestore();
  });

  it('ボイスチェンジャーを使えない環境でも、元の音で再生を続ける', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { sync, isDirect } = setup(false);
    sync(createAudioEffectSettings('voiceHigh'));
    sync(createAudioEffectSettings('voiceHigh'));
    expect(isDirect()).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('強さだけの変更ではグラフを作り直さず、種類の変更では作り直す', () => {
    const { ctx, sync } = setup(false);
    const settings = createAudioEffectSettings('hall');
    sync(settings);
    const count = ctx.nodes.length;
    sync({ layers: settings.layers.map((layer) => ({ ...layer, strength: 0.3 })) });
    expect(ctx.nodes).toHaveLength(count);
    sync(createAudioEffectSettings('bath'));
    expect(ctx.nodes.length).toBeGreaterThan(count);
  });

  it('外す・捨てるときは、揺れと雑音のノードを止め、以後のイベントに反応しない', () => {
    const { ctx, source, sync, setPaused, isDirect, noises } = setup(false);
    sync(createAudioEffectSettings('record'));
    sync(null);
    expect(isDirect()).toBe(true);
    expect(ctx.of('oscillator').every((node) => node.stopped.length === 1)).toBe(true);

    sync(createAudioEffectSettings('radio'));
    const count = noises().length;
    releaseLiveAudioEffect(asNode(source));
    expect(noises().every((node) => node.stopped.length === 1)).toBe(true);
    setPaused(true);
    setPaused(false);
    expect(noises()).toHaveLength(count);
    expect(() => releaseLiveAudioEffect(undefined)).not.toThrow();
  });
});

describe('書き出しの配線', () => {
  const connect = (settings: AudioEffectSettings | null, maxTailSec = Infinity) => {
    const ctx = new FakeContext();
    const source = new FakeNode('buffer');
    const gain = new FakeNode('volume');
    connectExportAudioSource({
      ctx: asContext(ctx), source: asNode(source), gain: asNode(gain), settings, startSec: 2, endSec: 6, maxTailSec,
    });
    // 音量の手前にある「閉じる gain」
    const gate = ctx.nodes.find((node) => node.outputs.has(gain));
    return { ctx, source, gain, gate };
  };
  const closeAt = (gate: FakeNode | undefined) => (
    (gate?.gain as { linearRampToValueAtTime: ReturnType<typeof vi.fn> }).linearRampToValueAtTime.mock.calls[0]
  );

  it('エフェクトが無ければ従来どおり直結する', () => {
    const { ctx, source, gain } = connect(null);
    expect([...source.outputs]).toEqual([gain]);
    expect(ctx.nodes).toHaveLength(0);
  });

  it('雑音は鳴る区間だけ重ね、終わりで音を閉じる', () => {
    const { ctx, source, gain, gate } = connect(createAudioEffectSettings('radio'));
    expect(reaches(source, gain)).toBe(true);
    const [noise] = ctx.of('source');
    expect(noise.started).toEqual([2]);
    expect(noise.stopped[0]).toBeCloseTo(6.03, 6);
    expect(closeAt(gate)).toEqual([0, 6.03]);
  });

  it('無線機は、話し終わりの「ザッ」を鳴らす分だけ、雑音を余韻の終わりまで続ける', () => {
    const { ctx, gate } = connect(createAudioEffectSettings('transceiver'));
    const tail = getAudioEffectTailSec(createAudioEffectSettings('transceiver'));
    expect(tail).toBeGreaterThan(0.34);
    expect(ctx.of('source')[0].stopped[0]).toBeCloseTo(6 + tail + 0.03, 6);
    expect(closeAt(gate)).toEqual([0, 6 + tail]);
  });

  it('洞窟の水滴は、洞窟の響きを通してから鳴る', () => {
    const { ctx } = connect(createAudioEffectSettings('cave'));
    expect(reaches(ctx.of('source')[0], ctx.of('convolver')[0])).toBe(true);
  });

  it('ボイスチェンジャーは音源のデータへ掛け済みなので、AudioWorklet を使わない', () => {
    const { ctx, source, gain } = connect(createAudioEffectSettings('voiceHidden'));
    expect(ctx.of('worklet')).toHaveLength(0);
    expect(reaches(source, gain)).toBe(true);
  });

  it('響くエフェクトは余韻の長さぶん残し、残せる長さの上限を超えない', () => {
    const settings = createAudioEffectSettings('stadium');
    expect(closeAt(connect(settings).gate)).toEqual([0, 6 + getAudioEffectTailSec(settings)]);
    expect(closeAt(connect(settings, 0.5).gate)).toEqual([0, 6.5]);
    expect(closeAt(connect(settings, 0).gate)).toEqual([0, 6.03]);
  });
});
