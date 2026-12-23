/**
 * @file voiceRemovalDsp.test.ts
 * @description 「人の声の除去」の信号処理: 声だけを消し、BGM と声の無い所は残す（声の縮み・左右の差があっても）
 */
import { describe, expect, it } from 'vitest';
import { removeVoiceFromChannels } from '../flavors/standard/voiceIsolation/voiceRemovalDsp';

const SAMPLE_RATE = 48000;
const LENGTH = SAMPLE_RATE * 2;

/** 0〜1 秒だけ話している声（倍音のある音で、高さと大きさが変わる） */
function createVoice(): Float32Array {
  const out = new Float32Array(LENGTH);
  let phase = 0;
  for (let i = 0; i < SAMPLE_RATE; i++) {
    const t = i / SAMPLE_RATE;
    phase += (2 * Math.PI * (170 + 25 * Math.sin(2 * Math.PI * 2.3 * t))) / SAMPLE_RATE;
    let x = 0;
    for (let h = 1; h <= 12; h++) x += Math.sin(phase * h) / h;
    out[i] = 0.12 * x * (0.55 + 0.45 * Math.sin(2 * Math.PI * 3.1 * t));
  }
  return out;
}

/** 全体で鳴っている BGM（和音） */
function createMusic(detune = 0): Float32Array {
  return Float32Array.from({ length: LENGTH }, (_, i) => {
    const t = i / SAMPLE_RATE;
    return 0.04 * [523.25, 659.25, 783.99, 1046.5].reduce((sum, f) => sum + Math.sin(2 * Math.PI * (f + detune) * t), 0);
  });
}

function energy(x: Float32Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += x[i] * x[i];
  return sum / (to - from);
}
const ratioDb = (a: number, b: number) => 10 * Math.log10((a + 1e-15) / (b + 1e-15));
const add = (a: Float32Array, b: Float32Array, scale = 1) => a.map((x, i) => x + b[i] * scale);

// 話している所（窓の端の影響を避けて少し内側）と、声が終わったあと
const SPEECH: [number, number] = [4800, SAMPLE_RATE - 4800];
const QUIET: [number, number] = [SAMPLE_RATE + 9600, LENGTH - 4800];

describe('removeVoiceFromChannels', () => {
  it('声が無ければ元の音のまま（チャンネル数・長さも同じ）', () => {
    const left = createMusic();
    const right = createMusic(1.5).subarray(0, LENGTH - 777);
    const [outLeft, outRight] = removeVoiceFromChannels([left, right], new Float32Array(LENGTH));
    expect([outLeft.length, outRight.length]).toEqual([LENGTH, LENGTH - 777]);
    let maxDiff = 0;
    for (let i = 0; i < LENGTH; i++) maxDiff = Math.max(maxDiff, Math.abs(outLeft[i] - left[i]));
    for (let i = 0; i < outRight.length; i++) maxDiff = Math.max(maxDiff, Math.abs(outRight[i] - right[i]));
    expect(maxDiff).toBeLessThan(1e-5);
    expect(removeVoiceFromChannels([], new Float32Array(4))).toEqual([]);
  });

  it('AI が声を小さく見積もり、左右で声の大きさが違っても、単純な引き算よりずっと消える', () => {
    const voice = createVoice();
    const estimated = voice.map((x) => x * 0.7);
    const channels = [voice.map((x) => x * 1.2), voice.map((x) => x * 0.8)];
    const removed = removeVoiceFromChannels(channels, estimated);
    channels.forEach((channel, c) => {
      const before = energy(channel, ...SPEECH);
      expect(ratioDb(energy(removed[c], ...SPEECH), before)).toBeLessThan(-35);
      const simple = channel.map((x, i) => x - estimated[i]);
      expect(ratioDb(energy(simple, ...SPEECH), before)).toBeGreaterThan(-20);
    });
  });

  it('部屋の響きのように AI が拾わない声の尾も抑える（直接音だけを引いたときより 10dB 以上消える）', () => {
    const voice = createVoice();
    // 25〜145ms 遅れて、少しずつ小さくなりながら重なる響き
    const echoes = [[1200, 0.3], [2300, 0.22], [3700, 0.16], [5200, 0.1], [6960, 0.06]];
    const reverberant = Float32Array.from(voice);
    for (const [delay, gain] of echoes) for (let i = delay; i < LENGTH; i++) reverberant[i] += gain * voice[i - delay];
    const [out] = removeVoiceFromChannels([reverberant], voice);
    const before = energy(reverberant, ...SPEECH);
    const directOnly = ratioDb(energy(add(reverberant, voice, -1), ...SPEECH), before);
    expect(ratioDb(energy(out, ...SPEECH), before)).toBeLessThan(directOnly - 10);
  });

  it('BGM は残し、声が終わったあとは元の BGM のまま', () => {
    const voice = createVoice();
    const music = createMusic();
    const mixed = add(music, voice);
    // AI の声は少し小さく、BGM がわずかに混ざっている（−34dB。実際の AI の中央の値）
    const estimated = add(voice.map((x) => x * 0.85), music, 0.02);
    const [out] = removeVoiceFromChannels([mixed], estimated);
    const errorOf = (x: Float32Array, range: [number, number]) => ratioDb(energy(add(x, music, -1), ...range), energy(music, ...range));
    // 話している所: 混ざったままだと声のほうが大きい（誤差 0dB 超）→ BGM に近づく
    expect(errorOf(mixed, SPEECH)).toBeGreaterThan(0);
    expect(errorOf(out, SPEECH)).toBeLessThan(-5);
    // 声を強く抑えるぶん、話している最中の BGM は小さくなる。ただし 5dB まで
    expect(Math.abs(ratioDb(energy(out, ...SPEECH), energy(music, ...SPEECH)))).toBeLessThan(5);
    expect(Math.abs(ratioDb(energy(out, ...QUIET), energy(music, ...QUIET)))).toBeLessThan(1);
  });
});
