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
import { NEUTRAL_VOICE_PARAMS, VoiceChangerDsp, type VoiceChangerParams } from './voiceChangerDsp';

export const VOICE_CHANGER_PROCESSOR_NAME = 'turtle-voice-changer';

/** ロボットの声の高さ（一本調子） */
export const VOICE_CHANGER_MONOTONE_HZ = 120;

type VoiceChangerTarget =
  /** 元の声から、高さ（半音）と太さ（倍率）を動かす。強さ 100% の値 */
  | { kind: 'shift'; semitones: number; formant: number }
  /** 元の声の高さに関係なく、決めた声へ近づける。初期の強さ（70%）でちょうど届く値 */
  | { kind: 'character'; hz: number; tract: number; intonation: number }
  | { kind: 'monotone'; hz: number };

/**
 * 声の種類ごとの設定。初期値の 70% で、実際の声の違いとして知られる値になるように決めた。
 * - 男女の差: 高さは約 1.7 倍（9 半音）、太さ（フォルマント）は約 15% → 低い声・高い声は 70% で ±8.5 半音・0.86 / 1.17 倍
 * - 子ども: のどと口が大人の 7 割ほどの長さ（男声より 1.45 倍細い）、高さは 320Hz 前後
 * - アニメ声: 平均の高さが高く、抑揚の幅が広い。女性キャラは子どもほど口を小さくせず、高さと張りで作る。
 *   男性キャラは口の大きさを変えず、ふつうの男声より高めで大きく上下させる
 * - ヘリウム: 声帯の振動は変わらず、音の速さが上がった分だけ響きが上がる → 高さはほぼそのまま、70% で 1.5 倍
 * - インタビュー声: 高さと太さを同じだけ下げる（テープを遅く回したような声）
 */
const VOICE_CHANGER_TARGETS: Partial<Record<AudioEffectPresetId, VoiceChangerTarget>> = {
  voiceLow: { kind: 'shift', semitones: -12.1, formant: 0.806 },
  voiceHigh: { kind: 'shift', semitones: 12.1, formant: 1.251 },
  voiceChild: { kind: 'character', hz: 320, tract: 1.45, intonation: 1.1 },
  voiceAnimeGirl: { kind: 'character', hz: 340, tract: 1.24, intonation: 1.6 },
  voiceAnimeBoy: { kind: 'character', hz: 175, tract: 1.02, intonation: 1.8 },
  voiceHelium: { kind: 'shift', semitones: 0.8, formant: 1.785 },
  voiceHidden: { kind: 'shift', semitones: -7.1, formant: 0.676 },
  robot: { kind: 'monotone', hz: VOICE_CHANGER_MONOTONE_HZ },
};
/** 決めた声へ届く強さ */
const CHARACTER_STRENGTH = 0.7;
/** ロボットは、この強さで完全に一本調子になる（中途半端に抑揚が残ると、機械ではなく音痴に聞こえる） */
const FULL_MONOTONE_STRENGTH = 0.6;

export function isVoiceChangerPreset(preset: AudioEffectPresetId): boolean {
  return VOICE_CHANGER_TARGETS[preset] !== undefined;
}

export function resolveVoiceChangerParams(preset: AudioEffectPresetId, strength: number): VoiceChangerParams | null {
  const target = VOICE_CHANGER_TARGETS[preset];
  if (!target) return null;
  const amount = Math.max(0, Math.min(1, strength));
  if (target.kind === 'shift') {
    return {
      ...NEUTRAL_VOICE_PARAMS,
      pitch: 2 ** ((target.semitones * amount) / 12),
      formant: target.formant ** amount,
    };
  }
  if (target.kind === 'monotone') {
    const reach = Math.min(1, amount / FULL_MONOTONE_STRENGTH);
    return { ...NEUTRAL_VOICE_PARAMS, targetHz: target.hz, approach: reach, intonation: 1 - reach };
  }
  const reach = amount / CHARACTER_STRENGTH;
  return {
    ...NEUTRAL_VOICE_PARAMS,
    targetHz: target.hz,
    targetTract: target.tract,
    // 100% では狙いを少しだけ行き過ぎさせ、抑揚はさらに大げさにする
    approach: Math.min(1 + (reach - 1) * 0.4, reach),
    intonation: 1 + (target.intonation - 1) * reach,
  };
}

/** 声の中心の高さを調べる長さ。話す高さは数十秒でほぼ決まるので、長い素材でも全部は調べない */
const CENTER_LISTEN_SEC = 40;

/** 画面が固まらないよう、この秒数ぶん計算するごとに他の処理へ譲る */
const YIELD_EVERY_SEC = 4;

/**
 * 音声の一部（startSec から durationSec）の声を変えた複製を返す。長さと時刻は元のまま。
 * 処理の遅れは詰めてあるので、映像とずれない。範囲の外は無音（使わない部分まで計算しないため）。
 */
export async function changeVoiceInBuffer(
  buffer: AudioBuffer,
  params: VoiceChangerParams,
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

  if (params.targetHz > 0 || params.intonation !== 1) {
    const listener = new VoiceChangerDsp(sampleRate, channels);
    const count = Math.min(end - start, Math.round(CENTER_LISTEN_SEC * sampleRate));
    listener.listen(sources.map((source) => source.subarray(start, start + count)), count);
    dsp.setCenterHz(listener.centerHz);
  }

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
    dsp.process(inputs, outputs, count, params);
    for (let i = 0; i < count; i += 1) {
      const at = from + done + i - dsp.latencySamples;
      if (at < start || at >= end) continue;
      targets.forEach((target, channel) => { target[at] = outputs[channel][i]; });
    }
    if (turn % yieldEvery === yieldEvery - 1) await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
  return result;
}
