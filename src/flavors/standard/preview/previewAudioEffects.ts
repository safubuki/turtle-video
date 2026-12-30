/**
 * @file previewAudioEffects.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description プレビューの各音源（動画・BGM・ナレーション）へ、今の音声エフェクト設定を反映する。
 *
 * 描画ループから毎フレーム呼ぶ。エフェクトを使っていないカードは表を引くだけで終わる。
 */
import type { AudioEffectSettings, MediaElementsRef, MediaItem, NarrationClip } from '../../../types';
import { resolveAudioEffectTailGain } from '../../../utils/audioEffects';
import { syncLiveAudioEffect } from '../../../utils/audioEffectLiveChain';
import { resolveMediaItemAudioEffect, resolvePipelineClipAudioEffect } from '../audioEffectSelection';
import { getVoiceCompanionId } from './voiceCompanionAudio';

export interface SyncPreviewAudioEffectsParams {
  ctx: AudioContext | null;
  sourceNodes: Record<string, MediaElementAudioSourceNode>;
  gainNodes: Record<string, GainNode>;
  mediaElements: MediaElementsRef;
  mediaItems: readonly MediaItem[];
  clips: readonly NarrationClip[];
  /**
   * 「背景音・人の声の除去」で、混ぜ直した音を別の <audio> で鳴らすカードか。
   * そのカードでは <audio> だけに掛ける（音を 0 にしている動画要素の分まで計算しない）。
   */
  usesVoiceCompanion: (item: MediaItem) => boolean;
  /**
   * エフェクトを外して流す。書き出しの音はすべて事前レンダリング（OfflineAudioContext）で作るため、
   * ライブの音が使われないことが確かな場面で、余計な計算を止める。
   */
  bypass?: boolean;
}

export function syncPreviewAudioEffects({
  ctx,
  sourceNodes,
  gainNodes,
  mediaElements,
  mediaItems,
  clips,
  usesVoiceCompanion,
  bypass = false,
}: SyncPreviewAudioEffectsParams): void {
  if (!ctx) return;
  const sync = (id: string, settings: AudioEffectSettings | null) => {
    const source = sourceNodes[id];
    const gain = gainNodes[id];
    const element = mediaElements[id] as HTMLMediaElement | undefined;
    if (!source || !gain || !element) return;
    syncLiveAudioEffect({ ctx, source, gain, element, settings: bypass ? null : settings });
  };

  for (const item of mediaItems) {
    if (item.type !== 'video') continue;
    const settings = resolveMediaItemAudioEffect(item);
    const isCompanionAudible = usesVoiceCompanion(item);
    sync(item.id, isCompanionAudible ? null : settings);
    sync(getVoiceCompanionId(item.id), isCompanionAudible ? settings : null);
  }
  for (const clip of clips) {
    sync(`narration:${clip.id}`, resolvePipelineClipAudioEffect(clip));
  }
}

/**
 * 音源が終わったあと、響きだけを残すための音量（0 なら従来どおり無音）。
 * canRingOut が false を返すもの（フェードアウト・ディゾルブなど、終わりまでに無音になるもの）は響きも残さない。
 */
export function resolvePreviewEffectTailVolume(params: {
  settings: AudioEffectSettings | null;
  volume: number;
  /** 響きが残っている間だけ調べる（毎フレーム、全カードの並びを調べないように関数で渡す） */
  canRingOut: () => boolean;
  secondsSinceEnd: number;
}): number {
  const tailGain = resolveAudioEffectTailGain(params.settings, params.secondsSinceEnd);
  return tailGain > 0 && params.canRingOut() ? params.volume * tailGain : 0;
}
