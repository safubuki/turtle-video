/**
 * @file audioEffectSelection.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description カードに今掛ける音声エフェクトを決める（個別設定 → 一括設定の順）。
 * プレビューと書き出しで同じ決め方を使う。一括設定はストアから直接読む（BGM の自動調整と同じ方式）。
 */
import type { AudioEffectSettings, MediaItem, NarrationClip } from '../../types';
import { isBgmClipId, useAudioStore } from '../../stores/audioStore';
import { useMediaStore } from '../../stores/mediaStore';
import { resolveAudioEffect } from '../../utils/audioEffects';

export function resolveMediaItemAudioEffect(item: MediaItem): AudioEffectSettings | null {
  if (item.type !== 'video') return null;
  return resolveAudioEffect(item.audioEffect, useMediaStore.getState().bulkVideoAudioEffect);
}

/** BGM クリップもナレーションと同じ経路で流れるため、id で一括設定を選び分ける */
export function resolvePipelineClipAudioEffect(clip: NarrationClip): AudioEffectSettings | null {
  const state = useAudioStore.getState();
  return resolveAudioEffect(
    clip.audioEffect,
    isBgmClipId(clip.id) ? state.bulkBgmAudioEffect : state.bulkNarrationAudioEffect,
  );
}
