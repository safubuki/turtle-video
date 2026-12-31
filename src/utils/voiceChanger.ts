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
  /** 抑揚を無くす割合（1 は一定の高さ＝ロボットの声） */
  monotone: number;
}

interface VoiceChangerTarget {
  semitones: number;
  formant: number;
  isMonotone?: boolean;
}

/**
 * 強さ 100% のときの、高さ（半音）と太さ（倍率）。強さに応じて元の声との間を補間する。
 * 初期値の 70% で、実際の声の違いとして知られる値になるように決めた。
 * - 男女の差: 高さは約 1.7 倍（9 半音）、太さ（フォルマント）は約 15% → 低い声・高い声は 70% で ±8.5 半音・0.86 / 1.17 倍
 * - 子ども: のどと口が大人の 7〜8 割の長さ → 70% で 1.32 倍
 * - ヘリウム: 声帯の振動は変わらず、音の速さが上がった分だけ響きが上がる → 高さはほぼそのまま、70% で 1.5 倍
 * - 別人の声: 高さと太さを同じだけ下げる（テレビの匿名インタビューの、テープを遅く回したような声）
 */
const VOICE_CHANGER_TARGETS: Partial<Record<AudioEffectPresetId, VoiceChangerTarget>> = {
  voiceLow: { semitones: -12.1, formant: 0.806 },
  voiceHigh: { semitones: 12.1, formant: 1.251 },
  voiceChild: { semitones: 16.4, formant: 1.487 },
  voiceHelium: { semitones: 2.5, formant: 1.785 },
  voiceHidden: { semitones: -7.1, formant: 0.676 },
  robot: { semitones: 0, formant: 1, isMonotone: true },
};
/** ロボットは、この強さで完全に一本調子になる（中途半端に抑揚が残ると、機械ではなく音痴に聞こえる） */
const FULL_MONOTONE_STRENGTH = 0.6;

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
    monotone: target.isMonotone ? Math.min(1, amount / FULL_MONOTONE_STRENGTH) : 0,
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
    dsp.process(inputs, outputs, count, ratios.pitch, ratios.formant, ratios.monotone);
    for (let i = 0; i < count; i += 1) {
      const at = from + done + i - dsp.latencySamples;
      if (at < start || at >= end) continue;
      targets.forEach((target, channel) => { target[at] = outputs[channel][i]; });
    }
    if (turn % yieldEvery === yieldEvery - 1) await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
  return result;
}
