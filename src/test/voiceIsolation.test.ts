/**
 * @file voiceIsolation.test.ts
 * @description 「BGM の残し具合」: 混ぜ直し・WAV・分離サービス（1 回だけ分離・順番に処理・失敗時は元の音・ObjectURL の解放）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeVoiceIsolationLevels,
  encodeWav16,
  energyToDb,
  isBgmRemovalActive,
  resolveVoiceNoiseEnergies,
  summarizeVoiceNoise,
  mixDownToMono,
  normalizeBgmKeepRatio,
  remixVoiceWithBackground,
  toBgmKeepRatioKey,
} from '../utils/voiceIsolationMix';
import {
  getMixedVoiceAudio,
  getVoiceIsolationLevels,
  getVoiceIsolationStatus,
  peekMixedVoiceAudio,
  releaseUnusedMixedAudio,
  requestVoiceIsolation,
  resetVoiceIsolationForTests,
  setVoiceIsolationAudioDecoder,
  setVoiceSeparationEngineFactory,
  subscribeVoiceIsolation,
} from '../utils/voiceIsolationService';

describe('混ぜ直しと WAV', () => {
  it('残し具合は 0〜1 に収め、不正値は 1（処理しない）', () => {
    expect(normalizeBgmKeepRatio(0.3)).toBe(0.3);
    expect(normalizeBgmKeepRatio(-1)).toBe(0);
    expect(normalizeBgmKeepRatio(5)).toBe(1);
    expect(normalizeBgmKeepRatio(Number.NaN)).toBe(1);
    expect(normalizeBgmKeepRatio(undefined)).toBe(1);
    expect(isBgmRemovalActive({ type: 'video', bgmKeepRatio: 0.5 })).toBe(true);
    expect(isBgmRemovalActive({ type: 'video' })).toBe(false);
    expect(isBgmRemovalActive({ type: 'video', bgmKeepRatio: 1 })).toBe(false);
    expect(isBgmRemovalActive({ type: 'image', bgmKeepRatio: 0 })).toBe(false);
    expect(toBgmKeepRatioKey(0.304)).toBe('30');
  });

  it('声 + 残し具合 ×（元 − 声）。0 で声だけ、1 で元の音、チャンネルごと', () => {
    const left = Float32Array.from([1, 0.5, 0]);
    const right = Float32Array.from([0, 0.5, 1]);
    const voice = Float32Array.from([0.2, 0.2]);
    expect(Array.from(mixDownToMono([left, right]))).toEqual([0.5, 0.5, 0.5]);
    const none = remixVoiceWithBackground([left, right], voice, 0);
    expect(Array.from(none[0])).toEqual([0.2, 0.2, 0].map(Math.fround));
    const full = remixVoiceWithBackground([left, right], voice, 1);
    expect(Array.from(full[1])).toEqual(Array.from(right));
    const half = remixVoiceWithBackground([left], voice, 0.5);
    expect(half[0][0]).toBeCloseTo(0.6);
  });

  it('16bit WAV（ヘッダー・インターリーブ・クリップ）', () => {
    const wav = encodeWav16([Float32Array.from([0, 1, -2]), Float32Array.from([0.5, -0.5, 0])], 48000);
    const view = new DataView(wav);
    expect(String.fromCharCode(...new Uint8Array(wav, 0, 4))).toBe('RIFF');
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint32(40, true)).toBe(12);
    expect([0, 1, 2, 3, 4, 5].map((i) => view.getInt16(44 + i * 2, true))).toEqual([0, 16384, 32767, -16384, -32768, 0]);
  });
});

describe('声と BGM・雑音の成分の見える化（AI は使わない）', () => {
  /**
   * 0〜1 秒: 声 s ＋ BGM g、1〜2 秒: BGM だけ。AI の声は「本当の声の α 倍」（声を少し削った）とする。
   * 声と BGM は周波数の違う正弦波（区間ごとにほぼ直交）。
   */
  function scene(alpha: number) {
    const sr = 1000;
    const mono = new Float32Array(2 * sr);
    const voice = new Float32Array(2 * sr);
    for (let i = 0; i < 2 * sr; i++) {
      const s = i < sr ? 0.5 * Math.sin((2 * Math.PI * 50 * i) / sr) : 0;
      const g = 0.2 * Math.sin((2 * Math.PI * 130 * i) / sr + 0.3);
      mono[i] = s + g;
      voice[i] = alpha * s;
    }
    return { sr, mono, voice };
  }
  const meanSquare = (x: Float32Array, from: number, to: number) => {
    let e = 0;
    for (let i = from; i < to; i++) e += x[i] * x[i];
    return e / (to - from);
  };

  it('処理後の声と BGM・雑音を足すと、実際に混ぜ直した音の大きさになる', () => {
    const { sr, mono, voice } = scene(0.7);
    const levels = computeVoiceIsolationLevels(mono, voice, sr, 0.05);
    expect(levels.bb.length).toBe(40);
    for (const k of [0, 0.3, 1]) {
      const [mixed] = remixVoiceWithBackground([mono], voice, k);
      for (const index of [3, 25]) {
        const e = resolveVoiceNoiseEnergies(levels, index, k);
        expect(e.voiceAfter + e.noiseAfter).toBeCloseTo(meanSquare(mixed, index * 50, (index + 1) * 50), 6);
      }
    }
    expect(energyToDb(0)).toBe(-80);
  });

  it('AI が声を削った分を声の成分として数え、処理前の本当の声・BGM の大きさに近い値を出す', () => {
    const { sr, mono, voice } = scene(0.7);
    const levels = computeVoiceIsolationLevels(mono, voice, sr, 0.05);
    const speech = resolveVoiceNoiseEnergies(levels, 5, 0);
    // 本当の声 0.5 の正弦波（平均二乗 0.125）・BGM 0.2（0.02）
    expect(speech.voiceBefore).toBeCloseTo(0.125, 2);
    expect(speech.noiseBefore).toBeCloseTo(0.02, 2);
    // 0% では声は AI の声（0.7 倍 = -3.1dB）、BGM・雑音は 0
    expect(10 * Math.log10(speech.voiceAfter / speech.voiceBefore)).toBeCloseTo(20 * Math.log10(0.7), 1);
    expect(speech.noiseAfter).toBe(0);
    // 100% は元のまま
    const full = resolveVoiceNoiseEnergies(levels, 5, 1);
    expect(full.voiceAfter).toBeCloseTo(full.voiceBefore, 6);
    expect(full.noiseAfter).toBeCloseTo(full.noiseBefore, 6);
  });

  it('AI の声がとても小さい所（BGM のわずかな漏れ）は声と数えない', () => {
    const sr = 1000;
    const mono = new Float32Array(sr);
    const voice = new Float32Array(sr);
    for (let i = 0; i < sr; i++) {
      mono[i] = 0.2 * Math.sin((2 * Math.PI * 130 * i) / sr);
      voice[i] = 0.0005 * mono[i]; // -66dB の漏れ（元の BGM と同じ形）
    }
    const e = resolveVoiceNoiseEnergies(computeVoiceIsolationLevels(mono, voice, sr, 0.05), 3, 0);
    expect(energyToDb(e.voiceBefore)).toBeLessThan(-60);
    expect(e.noiseBefore).toBeCloseTo(0.02, 3);
  });

  it('まとめ: BGM・雑音は残し具合のぶん下がり、声の変化と大きく下がった所の長さを出す', () => {
    const { sr, mono, voice } = scene(0.4);
    const levels = computeVoiceIsolationLevels(mono, voice, sr, 0.05);
    const half = summarizeVoiceNoise(levels, 0.5, 0, 2);
    expect(half.noiseBeforeDb - half.noiseAfterDb).toBeCloseTo(6.02, 1);
    expect(half.speechSec).toBeCloseTo(1, 1);
    const none = summarizeVoiceNoise(levels, 0, 0, 2);
    expect(none.noiseAfterDb).toBe(-80);
    // 声は 0.4 倍（-8dB）→ 6dB 以上下がった所が話している 1 秒ぶん
    expect(none.voiceChangeDb!).toBeCloseTo(20 * Math.log10(0.4), 0);
    expect(none.voiceBigDropSec).toBeCloseTo(1, 1);
    // 話している所が無い範囲
    expect(summarizeVoiceNoise(levels, 0, 1.2, 2).voiceChangeDb).toBeNull();
  });
});

describe('分離サービス', () => {
  const file = (name: string) => new File(['x'], name, { lastModified: 1 });
  let created: string[];
  let revoked: string[];

  beforeEach(() => {
    resetVoiceIsolationForTests();
    created = [];
    revoked = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:mix-${created.length}`;
      created.push(url);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
      revoked.push(String(url));
    });
    // 元の音: 声 0.2 ＋ BGM 0.4 の 2 チャンネル
    setVoiceIsolationAudioDecoder(async () => [new Float32Array(8).fill(0.6), new Float32Array(8).fill(0.6)]);
  });

  afterEach(() => {
    resetVoiceIsolationForTests();
    vi.restoreAllMocks();
  });

  it('素材ごとに 1 回だけ分離し、残し具合ごとの WAV を作る。進み具合を通知する', async () => {
    const separate = vi.fn(async (mono: Float32Array, onProgress: (r: number) => void) => {
      onProgress(0.5);
      onProgress(1);
      return new Float32Array(mono.length).fill(0.2);
    });
    setVoiceSeparationEngineFactory(async () => ({ separate }));
    const seen: string[] = [];
    const a = file('a.mp4');
    subscribeVoiceIsolation(() => {
      const s = getVoiceIsolationStatus(a);
      seen.push(s.state === 'processing' ? `processing:${s.progress}` : s.state);
    });
    const [mix0, mix50] = await Promise.all([getMixedVoiceAudio(a, 0), getMixedVoiceAudio(a, 0.5)]);
    expect(separate).toHaveBeenCalledTimes(1);
    expect(mix0?.file.type).toBe('audio/wav');
    expect(mix0?.url).not.toBe(mix50?.url);
    expect(getVoiceIsolationStatus(a)).toEqual({ state: 'ready' });
    // 見える化用の大きさ（元 0.6・声 0.2 → BGM など 0.4）
    expect(getVoiceIsolationLevels(a)!.bb[0]).toBeCloseTo(0.16, 5);
    expect(getVoiceIsolationLevels(new File(['x'], 'other.mp4'))).toBeNull();
    expect(seen).toEqual(expect.arrayContaining(['queued', 'processing:0', 'processing:0.5', 'processing:1', 'ready']));
    // 同じ素材・同じ残し具合はキャッシュ。待たずに取り出せる
    expect(await getMixedVoiceAudio(new File(['x'], 'a.mp4', { lastModified: 1 }), 0)).toBe(mix0);
    expect(peekMixedVoiceAudio(a, 0.5)).toBe(mix50);
    expect(peekMixedVoiceAudio(a, 0.7)).toBeNull();
    // 中身: 声だけ（0.2）
    // jsdom の File には arrayBuffer() が無いので FileReader で読む
    const buf = await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(mix0!.file);
    });
    expect(new DataView(buf).getInt16(44, true)).toBe(Math.round(0.2 * 32767));
  });

  it('残し具合 1 は処理しない（元の音）', async () => {
    const separate = vi.fn();
    setVoiceSeparationEngineFactory(async () => ({ separate }));
    expect(await getMixedVoiceAudio(file('a.mp4'), 1)).toBeNull();
    expect(separate).not.toHaveBeenCalled();
  });

  it('1 本ずつ順番に処理する', async () => {
    let running = 0;
    let maxRunning = 0;
    setVoiceSeparationEngineFactory(async () => ({
      separate: async (mono) => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        return mono;
      },
    }));
    await Promise.all(['a', 'b', 'c'].map((n) => getMixedVoiceAudio(file(`${n}.mp4`), 0)));
    expect(maxRunning).toBe(1);
  });

  it('失敗したら null（元の音のまま）と error。次に求められたらやり直す', async () => {
    let fail = true;
    setVoiceSeparationEngineFactory(async () => ({
      separate: async (mono) => {
        if (fail) throw new Error('モデルを読み込めませんでした');
        return mono;
      },
    }));
    const a = file('a.mp4');
    expect(await getMixedVoiceAudio(a, 0)).toBeNull();
    expect(getVoiceIsolationStatus(a)).toEqual({ state: 'error', message: 'モデルを読み込めませんでした' });
    fail = false;
    requestVoiceIsolation(a);
    expect(await getMixedVoiceAudio(a, 0)).not.toBeNull();
    expect(getVoiceIsolationStatus(a)).toEqual({ state: 'ready' });
  });

  it('エンジンが無ければ error（元の音のまま）', async () => {
    const a = file('a.mp4');
    expect(await getMixedVoiceAudio(a, 0)).toBeNull();
    expect(getVoiceIsolationStatus(a).state).toBe('error');
  });

  it('使わなくなった混ぜ直しの ObjectURL を解放する', async () => {
    setVoiceSeparationEngineFactory(async () => ({ separate: async (mono) => mono }));
    const a = file('a.mp4');
    const keep = await getMixedVoiceAudio(a, 0);
    const drop = await getMixedVoiceAudio(a, 0.3);
    releaseUnusedMixedAudio(new Set([keep!.key]));
    expect(revoked).toEqual([drop!.url]);
    expect(peekMixedVoiceAudio(a, 0.3)).toBeNull();
    expect(peekMixedVoiceAudio(a, 0)).toBe(keep);
  });
});
