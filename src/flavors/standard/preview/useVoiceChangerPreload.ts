/**
 * @file useVoiceChangerPreload.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description ボイスチェンジャーを使うカードがあれば、再生の前に処理（AudioWorklet）を読み込んでおく。
 * 再生が始まってから読み込むと、その間だけ元の声が聞こえてしまうため。
 */
import { useEffect } from 'react';
import type { AudioEffectSettings } from '../../../types';
import { useAudioStore } from '../../../stores/audioStore';
import { useMediaStore } from '../../../stores/mediaStore';
import { prepareVoiceChanger } from '../../../utils/audioEffectGraph';
import { findAudioEffectLayer } from '../../../utils/audioEffects';
import { resolveMediaItemAudioEffect, resolvePipelineClipAudioEffect } from '../audioEffectSelection';

/** 声を変える設定か。処理（AudioWorklet）は種類によらず 1 つなので、どれか 1 枚でも使っていれば読み込む */
const usesVoiceChanger = (settings: AudioEffectSettings | null) => findAudioEffectLayer(settings, 'voice') !== null;

export function useVoiceChangerPreload(getAudioContext: () => AudioContext): void {
  const isUsedByVideo = useMediaStore((s) => (
    s.mediaItems.some((item) => usesVoiceChanger(resolveMediaItemAudioEffect(item)))
  ));
  const isUsedByClip = useAudioStore((s) => (
    [...s.narrations, ...s.bgmClips].some((clip) => usesVoiceChanger(resolvePipelineClipAudioEffect(clip)))
  ));
  const isUsed = isUsedByVideo || isUsedByClip;
  useEffect(() => {
    if (isUsed) prepareVoiceChanger(getAudioContext());
  }, [getAudioContext, isUsed]);
}
