/**
 * @file audioEffectLoudness.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 音声エフェクトの音量合わせ。種類・強さ・重ね方を変えても、体感の音量がほぼ変わらないようにする補正（dB）。
 *
 * 数値はすべて実測（Edge の OfflineAudioContext に日本語の読み上げを通した K 特性の実効値）。
 * 帯域・ひずみ・響きを変えたら測り直す。
 */
import type { AudioEffectLayer, AudioEffectPresetId } from '../types';

/**
 * 体感音量（K 特性の実効値）を元の音にそろえる補正（dB）。強さ 0 / 0.25 / 0.5 / 0.75 / 1 の値で、間は直線でつなぐ。
 * 読み上げの女声・それを低くした声（男声の代わり）・計算で作った音楽を、各エフェクトに通した実測の平均から決めた。
 */
const LOUDNESS_MAKEUP_DB: Record<AudioEffectPresetId, readonly [number, number, number, number, number]> = {
  radio: [0, -2.2, -4.3, -6.4, -8.4],
  phone: [0, 0.6, 2.1, 5.7, 6.5],
  transceiver: [0, 0.3, 0.7, 0.2, -2],
  megaphone: [0, 1, 4, 4.7, 2.2],
  record: [0, -0.5, -0.7, -0.9, -1.5],
  stadium: [0, -2.1, -7.9, -11.7, -13.7],
  hall: [0, -0.2, -1.4, -3.1, -4.8],
  bath: [0, -0.4, -3, -6.1, -8.8],
  cave: [0, -1.2, -4, -6.7, -8.9],
  underwater: [0, -1.3, -2.9, -4.6, -6.3],
  nextRoom: [0, 1, 2.6, 4, 3.4],
  clear: [0, 0.2, -1, -1.3, -0.1],
  warm: [0, -0.9, -1.9, -3, -4.1],
  bass: [0, -0.6, -1.2, -2, -3],
  robot: [0, 0.7, -0.2, -3.4, -5],
  voiceLow: [0, 0.4, 0.4, 0.2, 0],
  voiceHigh: [0, 0.4, 0.9, 1.4, 1.8],
  voiceAnimeGirl: [0, 0.9, -0.2, -2, -2.5],
  voiceAnimeBoy: [0, 1.1, 1.7, 2.1, 1.9],
  voiceChild: [0, 0.5, 0.6, 0.6, 0.6],
  voiceHelium: [0, 0.8, 1, 0.9, 0.7],
  voiceHidden: [0, 0, 0, -0.1, -0.2],
};

/**
 * 2 つを続けて通したときの、上の表だけでは合わない分（強さはどちらも 70%）。
 * 前の段で低音などが削られていると、次の段の音量が見込みとずれる。1dB 未満の組は載せない。
 */
const PAIR_MAKEUP_DB: Partial<Record<AudioEffectPresetId, Partial<Record<AudioEffectPresetId, number>>>> = {
  voiceLow: { radio: -1.5, transceiver: 1, megaphone: -2, nextRoom: -2 },
  voiceHigh: {
    phone: -3.5, transceiver: -3, megaphone: -6, record: -2.5, hall: 1.5, bath: 2, cave: 1,
    nextRoom: 3.5, clear: -2, bass: 3,
  },
  voiceChild: { phone: -3, transceiver: -3, megaphone: -6, record: -2, hall: 1.5, nextRoom: 3.5, clear: -2, bass: 4 },
  voiceAnimeGirl: {
    phone: -5.5, transceiver: -3.5, megaphone: -7, record: -3, hall: 1.5, cave: 1.5, underwater: 2,
    nextRoom: 5, clear: -3, bass: 3,
  },
  voiceAnimeBoy: { radio: -1.5, phone: -2.5, transceiver: -2, megaphone: -5.5, nextRoom: -1, clear: -2, bass: 2 },
  voiceHelium: {
    phone: -4, transceiver: -3.5, megaphone: -7, record: -2, stadium: 1, hall: 1, bath: 2.5, cave: 1.5,
    underwater: 1.5, nextRoom: 3.5, clear: -2, bass: 2.5,
  },
  voiceHidden: { radio: -1.5, phone: 1.5, transceiver: 2, megaphone: -1, bath: -1, nextRoom: -3, clear: -1.5 },
  robot: { phone: -2.5, megaphone: -3.5, record: -1.5, stadium: 2, bath: 1, clear: -1.5, warm: -1 },
  radio: { stadium: -1, hall: -1, bath: -1.5, underwater: -1.5, nextRoom: -1.5, clear: -2, warm: -2.5 },
  phone: { underwater: 1, nextRoom: 5, clear: -4, bass: 2 },
  transceiver: { stadium: 1.5, hall: 1.5, bath: 6, cave: 2.5, underwater: 3.5, nextRoom: 10.5, clear: -4, bass: 1.5 },
  megaphone: { stadium: 1, hall: -1.5, bath: 2.5, nextRoom: 7.5, clear: -5.5, warm: -2, bass: -1.5 },
  record: { bath: -1.5, underwater: -1, nextRoom: 1, clear: -2, warm: -1.5, bass: 2.5 },
  stadium: { clear: -1.5, warm: -1, bass: 2 },
  hall: { clear: -1.5, bass: 1.5 },
  bath: { clear: -1, warm: -1.5, bass: 3.5 },
  cave: { clear: -1, bass: 2.5 },
  underwater: { clear: -1, warm: -2, bass: 3 },
  nextRoom: { warm: 4, bass: 2 },
};
const PAIR_STRENGTH = 0.7;
/** 強さを上げても、組み合わせの補正はこの倍率までにする */
const MAX_PAIR_SCALE = 1.4;

/** エフェクト 1 段ぶんの補正（dB）。previous は、すぐ前に通るエフェクト */
export function resolveMakeupDb(layer: AudioEffectLayer, previous: AudioEffectLayer | null): number {
  const table = LOUDNESS_MAKEUP_DB[layer.preset];
  const position = Math.max(0, Math.min(1, layer.strength)) * (table.length - 1);
  const index = Math.min(table.length - 2, Math.floor(position));
  const base = table[index] + (table[index + 1] - table[index]) * (position - index);
  const pair = previous ? PAIR_MAKEUP_DB[previous.preset]?.[layer.preset] ?? 0 : 0;
  const scale = Math.min(MAX_PAIR_SCALE, ((previous?.strength ?? 0) * layer.strength) / PAIR_STRENGTH ** 2);
  return base + pair * scale;
}
