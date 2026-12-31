/**
 * @file exportAudioEffects.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 書き出しの音声（OfflineAudioContext）で、音源と音量の間へ音声エフェクトを挟む。
 */
import type { AudioEffectSettings } from '../../../types';
import { createAudioEffectGraph } from '../../../utils/audioEffectGraph';
import { findAudioEffectLayer, getAudioEffectTailSec, isAudibleAudioEffect } from '../../../utils/audioEffects';
import { changeVoiceInBuffer, resolveVoiceChangerParams } from '../../../utils/voiceChanger';

/** 響きを残さないときも、切れ目がプツッと鳴らない長さで閉じる */
const RELEASE_SEC = 0.03;

/**
 * ボイスチェンジャーを使うなら、鳴らす区間の声を変えた音源を返す（使わなければ元のまま）。
 * プレビューは AudioWorklet で少し遅れて鳴るが、書き出しはデータへ直接掛けて遅れを無くす。
 * 元の音源はほかのカードと共有しているので、書き換えずに複製する。
 */
export async function applyExportVoiceChanger(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  settings: AudioEffectSettings | null,
  range: { startSec: number; durationSec: number },
  signal: AbortSignal,
): Promise<AudioBuffer> {
  const voice = findAudioEffectLayer(settings, 'voice');
  const params = voice && voice.strength > 0 ? resolveVoiceChangerParams(voice.preset, voice.strength) : null;
  if (!params) return buffer;
  return changeVoiceInBuffer(buffer, params, range, {
    createBuffer: (channels, length, sampleRate) => ctx.createBuffer(channels, length, sampleRate),
    signal,
  });
}

export interface ConnectExportAudioSourceParams {
  ctx: BaseAudioContext;
  source: AudioNode;
  /** 音量・フェードの GainNode */
  gain: AudioNode;
  settings: AudioEffectSettings | null;
  /** 音源が鳴る区間（タイムライン秒） */
  startSec: number;
  endSec: number;
  /** 鳴り終わったあと、響きを残してよい最大の秒数（0 で残さない） */
  maxTailSec: number;
}

/**
 * エフェクトが無ければ従来どおり `source → gain`。
 * あれば `source → エフェクト → 閉じる gain → gain`。環境音は鳴る区間だけ重ね、終わりは
 * プレビューと同じ直線で響きを消す（音量の gain は区間の後も値が残るため、ここで必ず閉じる）。
 */
export function connectExportAudioSource({
  ctx,
  source,
  gain,
  settings,
  startSec,
  endSec,
  maxTailSec,
}: ConnectExportAudioSourceParams): void {
  if (!isAudibleAudioEffect(settings)) {
    source.connect(gain);
    return;
  }
  const graph = createAudioEffectGraph(ctx, settings, { isVoicePreprocessed: true });
  const gate = ctx.createGain();
  source.connect(graph.input);
  graph.output.connect(gate);
  gate.connect(gain);

  graph.startNoise(startSec);
  graph.stopNoise(endSec);
  const tailSec = Math.max(0, Math.min(getAudioEffectTailSec(settings), maxTailSec));
  gate.gain.setValueAtTime(1, endSec);
  gate.gain.linearRampToValueAtTime(0, endSec + Math.max(RELEASE_SEC, tailSec));
}
