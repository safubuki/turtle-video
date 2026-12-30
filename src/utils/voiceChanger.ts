/**
 * @file voiceChanger.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description ボイスチェンジャーの種類ごとの設定と、書き出し用の一括処理。
 *
 * AudioWorklet の中からも読み込むので、ここでは DOM やストアに触れるものを読み込まない。
 */
import type { AudioEffectPresetId } from '../types';
import { VoiceChangerDsp } from './voiceChangerDsp';

export const VOICE_CHANGER_PROCESSOR_NAME = 'turtle-voice-changer';

export interface VoiceChangerRatios {
  /** 声の高さの倍率 */
  pitch: number;
  /** 声の太さの倍率（1 より大きいと細く・若く、小さいと太く・大柄に聞こえる） */
  formant: number;
}

/** 強さ 100% のときの、高さ（半音）と太さ（倍率）。強さに応じて元の声との間を補間する */
const VOICE_CHANGER_TARGETS: Partial<Record<AudioEffectPresetId, { semitones: number; formant: number }>> = {
  voiceLow: { semitones: -10, formant: 0.78 },
  voiceHigh: { semitones: 10, formant: 1.25 },
  voiceChild: { semitones: 15, formant: 1.42 },
  voiceHelium: { semitones: 3, formant: 1.6 },
  voiceHidden: { semitones: -12, formant: 0.68 },
};

export function isVoiceChangerPreset(preset: AudioEffectPresetId): boolean {
  return VOICE_CHANGER_TARGETS[preset] !== undefined;
}

export function resolveVoiceChangerRatios(preset: AudioEffectPresetId, strength: number): VoiceChangerRatios | null {
  const target = VOICE_CHANGER_TARGETS[preset];
  if (!target) return null;
  const amount = Math.max(0, Math.min(1, strength));
  return {
    pitch: 2 ** ((target.semitones * amount) / 12),
    formant: target.formant ** amount,
  };
}

/** 画面が固まらないよう、この秒数ぶん計算するごとに他の処理へ譲る */
const YIELD_EVERY_SEC = 4;

/**
 * 音声の一部（startSec から durationSec）の声を変えた複製を返す。長さと時刻は元のまま。
 * 処理の遅れは詰めてあるので、映像とずれない。範囲の外は無音（使わない部分まで計算しないため）。
 */
export async function changeVoiceInBuffer(
  buffer: AudioBuffer,
  ratios: VoiceChangerRatios,
  range: { startSec: number; durationSec: number },
  options: { createBuffer: (channels: number, length: number, sampleRate: number) => AudioBuffer; signal?: AbortSignal },
): Promise<AudioBuffer> {
  const { sampleRate, length } = buffer;
  const channels = Math.min(2, buffer.numberOfChannels);
  const start = Math.max(0, Math.min(length, Math.floor(range.startSec * sampleRate)));
  const end = Math.max(start, Math.min(length, Math.ceil((range.startSec + range.durationSec) * sampleRate)));
  const dsp = new VoiceChangerDsp(sampleRate, channels);
  // 冒頭の声の高さをすぐ読み取れるよう、少し手前から流し込む（手前の分の出力は捨てる）
  const lead = Math.min(start, Math.round(0.1 * sampleRate));
  const from = start - lead;
  const total = end - from + dsp.latencySamples;

  const sources = Array.from({ length: channels }, (_, channel) => buffer.getChannelData(channel));
  const result = options.createBuffer(channels, length, sampleRate);
  const targets = Array.from({ length: channels }, (_, channel) => result.getChannelData(channel));

  const chunk = 4096;
  const inputs = sources.map(() => new Float32Array(chunk));
  const outputs = sources.map(() => new Float32Array(chunk));
  const yieldEvery = Math.max(1, Math.round((YIELD_EVERY_SEC * sampleRate) / chunk));
  for (let done = 0, turn = 0; done < total; done += chunk, turn += 1) {
    if (options.signal?.aborted) break;
    const count = Math.min(chunk, total - done);
    inputs.forEach((input, channel) => {
      input.fill(0);
      const available = Math.max(0, Math.min(count, end - (from + done)));
      if (available > 0) input.set(sources[channel].subarray(from + done, from + done + available));
    });
    dsp.process(inputs, outputs, count, ratios.pitch, ratios.formant);
    for (let i = 0; i < count; i += 1) {
      const at = from + done + i - dsp.latencySamples;
      if (at < start || at >= end) continue;
      targets.forEach((target, channel) => { target[at] = outputs[channel][i]; });
    }
    if (turn % yieldEvery === yieldEvery - 1) await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
  return result;
}
