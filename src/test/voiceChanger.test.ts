/**
 * @file voiceChanger.test.ts
 * @description ボイスチェンジャー: 声の高さと太さが別々に変わること、書き出し用の一括処理が元の時刻を保つこと。
 */
import { describe, expect, it, vi } from 'vitest';
import { createAudioEffectSettings } from '../utils/audioEffects';
import {
  changeVoiceInBuffer,
  isVoiceChangerPreset,
  resolveVoiceChangerParams,
  VOICE_CHANGER_MONOTONE_HZ,
} from '../utils/voiceChanger';
import { NEUTRAL_VOICE_PARAMS, VoiceChangerDsp, type VoiceChangerParams } from '../utils/voiceChangerDsp';
import { applyExportVoiceChanger } from '../flavors/standard/export/exportAudioEffects';

const SAMPLE_RATE = 24000;

/** 声に似せた音: 一定の高さのパルスを、口の響き（共鳴）に通す */
function createVoice(f0: number, resonanceHz: number, seconds = 1): Float32Array {
  const data = new Float32Array(Math.round(seconds * SAMPLE_RATE));
  const radius = Math.exp((-Math.PI * 120) / SAMPLE_RATE);
  const a1 = 2 * radius * Math.cos((2 * Math.PI * resonanceHz) / SAMPLE_RATE);
  const a2 = -radius * radius;
  let phase = 0;
  for (let i = 0; i < data.length; i += 1) {
    phase += f0 / SAMPLE_RATE;
    const pulse = phase >= 1 ? 1 : 0;
    phase %= 1;
    data[i] = pulse * 0.2 + a1 * (data[i - 1] ?? 0) + a2 * (data[i - 2] ?? 0);
  }
  return data;
}

/** 目当ての周波数の強さ */
function magnitude(data: Float32Array, hz: number): number {
  let re = 0;
  let im = 0;
  const from = Math.round(data.length * 0.3);
  const to = Math.round(data.length * 0.8);
  for (let i = from; i < to; i += 1) {
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i - from)) / (to - from));
    re += data[i] * window * Math.cos((2 * Math.PI * hz * i) / SAMPLE_RATE);
    im += data[i] * window * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE);
  }
  return Math.hypot(re, im) / (to - from);
}

function detectF0(data: Float32Array): number {
  const from = Math.round(data.length * 0.4);
  const length = 1200;
  let best = 0;
  let bestLag = 0;
  for (let lag = Math.floor(SAMPLE_RATE / 420); lag <= SAMPLE_RATE / 60; lag += 1) {
    let sum = 0;
    for (let i = 0; i < length; i += 1) sum += data[from + i] * data[from + i + lag];
    if (sum > best * 1.02) {
      best = sum;
      bestLag = lag;
    }
  }
  return SAMPLE_RATE / bestLag;
}

/** 一番強い倍音の周波数（＝口の響きの位置） */
function strongestHarmonic(data: Float32Array, f0: number): number {
  let best = 0;
  let bestHz = 0;
  for (let hz = f0; hz < 4000; hz += f0) {
    const value = magnitude(data, hz);
    if (value > best) {
      best = value;
      bestHz = hz;
    }
  }
  return bestHz;
}

function run(data: Float32Array, pitch: number, formant: number, more: Partial<VoiceChangerParams> = {}): Float32Array {
  const params = { ...NEUTRAL_VOICE_PARAMS, pitch, formant, ...more };
  const dsp = new VoiceChangerDsp(SAMPLE_RATE, 1);
  const input = new Float32Array(data.length + dsp.latencySamples);
  input.set(data);
  const output = new Float32Array(input.length);
  for (let i = 0; i < input.length; i += 128) {
    const count = Math.min(128, input.length - i);
    dsp.process([input.subarray(i, i + count)], [output.subarray(i, i + count)], count, params);
  }
  return output.slice(dsp.latencySamples);
}

function createBuffer(channels: number, length: number, sampleRate = SAMPLE_RATE): AudioBuffer {
  const data = Array.from({ length: channels }, () => new Float32Array(length));
  return {
    numberOfChannels: channels, length, sampleRate, duration: length / sampleRate,
    getChannelData: (channel: number) => data[channel],
  } as unknown as AudioBuffer;
}

describe('声の処理', () => {
  it('高さだけを変えると、口の響きの位置は変わらない', () => {
    const voice = createVoice(120, 1200);
    const higher = run(voice, 1.5, 1);
    expect(detectF0(higher) / 120).toBeCloseTo(1.5, 1);
    expect(Math.abs(strongestHarmonic(higher, 180) - 1200)).toBeLessThanOrEqual(180);

    const lower = run(createVoice(200, 1200), 0.6, 1);
    expect(detectF0(lower) / 200).toBeCloseTo(0.6, 1);
    expect(Math.abs(strongestHarmonic(lower, 120) - 1200)).toBeLessThanOrEqual(120);
  });

  it('太さだけを変えると、高さは変わらない', () => {
    const thinner = run(createVoice(120, 1200), 1, 1.4);
    expect(detectF0(thinner) / 120).toBeCloseTo(1, 1);
    expect(Math.abs(strongestHarmonic(thinner, 120) - 1680)).toBeLessThanOrEqual(180);
  });

  it('一本調子にすると、元の声の高さに関係なく同じ高さになる（ロボット）', () => {
    for (const f0 of [100, 150, 220, 400]) {
      expect(detectF0(run(createVoice(f0, 1200), 1, 1, { targetHz: VOICE_CHANGER_MONOTONE_HZ, approach: 1, intonation: 0 })) / VOICE_CHANGER_MONOTONE_HZ).toBeCloseTo(1, 1);
    }
  });

  /** 0.5 秒ずつ高さが変わる声。1 周期がちょうど整数サンプルになる高さを使う（端数の揺れを、倍の周期と読み違えないため） */
  const createMelody = (hzs: readonly number[]) => {
    const parts = hzs.map((hz) => createVoice(hz, 1000, 0.5));
    const result = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
    parts.forEach((part, index) => result.set(part, index * part.length));
    return result;
  };
  const pitchesOf = (data: Float32Array, count: number) => (
    Array.from({ length: count }, (_, i) => detectF0(data.slice(i * SAMPLE_RATE * 0.5, (i + 1) * SAMPLE_RATE * 0.5)))
  );

  it('抑揚を広げると、声の中心から離れた所ほど大きく上下し、中心の高さは変わらない（アニメ声）', () => {
    const melody = createMelody([160, 200, 125, 160]);
    const [center, high, low] = pitchesOf(run(melody, 1, 1, { intonation: 1.8 }), 3);
    expect(center / 160).toBeCloseTo(1, 1);
    expect(high).toBeGreaterThan(215);
    expect(low).toBeLessThan(115);
  });

  it('決めた声へ近づけると、元が低い声でも高い声でも同じ高さになる', () => {
    for (const f0 of [120, 240]) {
      expect(detectF0(run(createVoice(f0, 1200), 1, 1, { targetHz: 300, approach: 1 })) / 300).toBeCloseTo(1, 1);
    }
  });

  it('息の音に、一定の間隔のうなりを付けない（サ行が「ジー」と濁るのを防ぐ）', () => {
    let seed = 7;
    let previous = 0;
    // 高い音だけの雑音（サ行に近い音）
    const hiss = Float32Array.from({ length: SAMPLE_RATE }, () => {
      seed = (seed * 16807) % 2147483647;
      const white = (seed / 1073741824 - 1) * 0.2;
      const value = white - previous;
      previous = white;
      return value;
    });
    const envelopePeak = (data: Float32Array) => {
      const envelope = data.map(Math.abs);
      const mean = envelope.reduce((sum, value) => sum + value, 0) / envelope.length;
      let peak = 0;
      for (let hz = 120; hz <= 260; hz += 4) peak = Math.max(peak, magnitude(envelope, hz) / mean);
      return peak;
    };
    expect(envelopePeak(run(hiss, 0.7, 0.8))).toBeLessThan(envelopePeak(hiss) + 0.03);
  });

  it('無音は無音のまま、雑音や急な大きい音でも壊れた値を出さない', () => {
    expect(run(new Float32Array(SAMPLE_RATE / 2), 1.5, 1.2).every((value) => value === 0)).toBe(true);
    let seed = 1;
    const noise = Float32Array.from({ length: SAMPLE_RATE / 2 }, (_, i) => {
      seed = (seed * 16807) % 2147483647;
      return i % 5000 < 2500 ? (seed / 1073741824 - 1) : 0;
    });
    for (const [pitch, formant, intonation] of [[0.4, 0.65, 0], [2.5, 1.6, 2], [Number.MAX_VALUE, 0, 9]]) {
      expect(run(noise, pitch, formant, { intonation, targetHz: 340, targetTract: 1.2, approach: 1.2 }).every((value) => Number.isFinite(value) && Math.abs(value) < 4)).toBe(true);
    }
  });
});

describe('種類と強さ', () => {
  it('強さ 0 は元の声、強いほど元の声から離れる', () => {
    expect(resolveVoiceChangerParams('voiceLow', 0)).toEqual(NEUTRAL_VOICE_PARAMS);
    const half = resolveVoiceChangerParams('voiceLow', 0.5)!;
    const full = resolveVoiceChangerParams('voiceLow', 1)!;
    expect(full.pitch).toBeLessThan(half.pitch);
    expect(half.pitch).toBeLessThan(1);
    expect(full.formant).toBeLessThan(half.formant);
    const high = resolveVoiceChangerParams('voiceHigh', 0.7)!;
    expect(high.pitch).toBeGreaterThan(1);
    expect(high.formant).toBeGreaterThan(1);
  });

  it('声を変えない種類では使わない', () => {
    expect(resolveVoiceChangerParams('radio', 1)).toBeNull();
    expect(isVoiceChangerPreset('stadium')).toBe(false);
    expect(isVoiceChangerPreset('voiceChild')).toBe(true);
  });

  it('初期の強さ 70% で、実際の男女差（高さ約 1.6〜1.7 倍・太さ約 15%）になる', () => {
    const low = resolveVoiceChangerParams('voiceLow', 0.7)!;
    const high = resolveVoiceChangerParams('voiceHigh', 0.7)!;
    expect(high.pitch).toBeCloseTo(1.63, 1);
    expect(high.formant).toBeCloseTo(1.17, 2);
    expect(low.pitch).toBeCloseTo(1 / 1.63, 1);
    expect(low.formant).toBeCloseTo(0.86, 2);
  });

  it('ロボットは、初期の強さで完全に一本調子になる', () => {
    expect(resolveVoiceChangerParams('robot', 0)).toMatchObject({ intonation: 1, approach: 0 });
    expect(resolveVoiceChangerParams('robot', 0.7)).toMatchObject({ intonation: 0, approach: 1, targetHz: VOICE_CHANGER_MONOTONE_HZ });
  });

  it('アニメ声は子どもの声より抑揚が大きく、女性キャラは男性キャラより高い。強さ 0 では元の声のまま', () => {
    const [girl, boy, child] = (['voiceAnimeGirl', 'voiceAnimeBoy', 'voiceChild'] as const).map((id) => resolveVoiceChangerParams(id, 0.7)!);
    expect(Math.min(girl.intonation, boy.intonation)).toBeGreaterThan(child.intonation + 0.3);
    expect(girl.targetHz).toBeGreaterThan(boy.targetHz * 1.5);
    // 子どもは口の小ささ、アニメ女性は高さと抑揚で作る
    expect(child.targetTract).toBeGreaterThan(girl.targetTract + 0.1);
    for (const params of [girl, boy, child]) expect(params.approach).toBeCloseTo(1, 6);
    expect(resolveVoiceChangerParams('voiceAnimeGirl', 0)).toMatchObject({ pitch: 1, formant: 1, intonation: 1, approach: 0 });
  });
});

describe('書き出し用の一括処理', () => {
  it('音の始まりの時刻と長さを保ち、使わない範囲は計算しない。元の音源は書き換えない', async () => {
    const source = createBuffer(2, SAMPLE_RATE * 2);
    const voice = createVoice(150, 900, 0.8);
    // 0.6 秒から声が始まる。使うのは 0.5〜1.3 秒
    source.getChannelData(0).set(voice, SAMPLE_RATE * 0.6);
    source.getChannelData(1).set(voice, SAMPLE_RATE * 0.6);
    const original = source.getChannelData(0).slice();

    const result = await changeVoiceInBuffer(source, { ...NEUTRAL_VOICE_PARAMS, pitch: 1.5, formant: 1.2 }, { startSec: 0.5, durationSec: 0.8 }, { createBuffer });
    const data = result.getChannelData(0);
    expect(result.length).toBe(source.length);
    const onset = data.findIndex((value) => Math.abs(value) > 0.02);
    expect(Math.abs(onset / SAMPLE_RATE - 0.6)).toBeLessThan(0.02);
    expect(data.subarray(0, SAMPLE_RATE * 0.5).every((value) => value === 0)).toBe(true);
    expect(data.subarray(Math.ceil(SAMPLE_RATE * 1.3) + 1).every((value) => value === 0)).toBe(true);
    expect(result.getChannelData(1).every((value, i) => value === data[i])).toBe(true);
    expect(source.getChannelData(0).every((value, i) => value === original[i])).toBe(true);
  });

  it('ボイスチェンジャー以外・強さ 0 では、音源を複製せずそのまま使う', async () => {
    const buffer = createBuffer(1, 100);
    const ctx = { createBuffer: vi.fn(createBuffer) } as unknown as BaseAudioContext;
    const range = { startSec: 0, durationSec: 1 };
    const { signal } = new AbortController();
    expect(await applyExportVoiceChanger(ctx, buffer, null, range, signal)).toBe(buffer);
    expect(await applyExportVoiceChanger(ctx, buffer, createAudioEffectSettings('radio'), range, signal)).toBe(buffer);
    expect(await applyExportVoiceChanger(ctx, buffer, { layers: [{ preset: 'voiceLow', strength: 0, noise: 0 }] }, range, signal)).toBe(buffer);
    expect(await applyExportVoiceChanger(ctx, buffer, createAudioEffectSettings('voiceLow'), range, signal)).not.toBe(buffer);
    // 機器や場所と重ねていても、声の処理は音源へ掛ける
    expect(await applyExportVoiceChanger(ctx, buffer, createAudioEffectSettings('stadium', 'voiceLow'), range, signal)).not.toBe(buffer);
  });
});
