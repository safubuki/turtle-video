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
import { prepareAudioEffect } from '../../../utils/audioEffectGraph';
import { isAudibleAudioEffect } from '../../../utils/audioEffects';
import { isVoiceChangerPreset } from '../../../utils/voiceChanger';
import { resolveMediaItemAudioEffect, resolvePipelineClipAudioEffect } from '../audioEffectSelection';

/** 使っているボイスチェンジャーの種類（無ければ null）。処理は種類によらず 1 つなので、どれか 1 つ分かればよい */
const toVoicePreset = (settings: AudioEffectSettings | null) => (
  isAudibleAudioEffect(settings) && isVoiceChangerPreset(settings.preset) ? settings.preset : null
);

export function useVoiceChangerPreload(getAudioContext: () => AudioContext): void {
  const videoPreset = useMediaStore((s) => (
    s.mediaItems.map((item) => toVoicePreset(resolveMediaItemAudioEffect(item))).find(Boolean) ?? null
  ));
  const clipPreset = useAudioStore((s) => (
    [...s.narrations, ...s.bgmClips].map((clip) => toVoicePreset(resolvePipelineClipAudioEffect(clip))).find(Boolean) ?? null
  ));
  const preset = videoPreset ?? clipPreset;
  useEffect(() => {
    if (preset) prepareAudioEffect(getAudioContext(), preset);
  }, [getAudioContext, preset]);
}
