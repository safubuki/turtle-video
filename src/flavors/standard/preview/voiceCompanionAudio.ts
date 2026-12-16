/**
 * @file voiceCompanionAudio.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 「背景音の除去」のプレビュー用: 混ぜ直した音（WAV）を鳴らす <audio> を、動画要素に追従させる。
 *
 * - 混ぜ直した音は元の音と同じ時間軸なので、動画要素の currentTime・playbackRate・再生/停止をそのまま写す。
 *   速度変更（preservesPitch）・なめらか接続・トリムは動画要素側の処理に任せられる。
 * - 要素は `mediaElementsRef` に `voice:<カード id>` で登録する。既存の「すべての media を止める」
 *   処理（停止・シーク・タブ切り替え・末尾）がそのまま効く。
 * - 音量・フェード・ディゾルブは呼び出し側（プレビューエンジン）が WebAudio のゲインで掛け、動画要素の音は 0 にする。
 */
import type { MutableRefObject } from 'react';
import type { MediaElementsRef } from '../../../types';

export const VOICE_COMPANION_ID_PREFIX = 'voice:';

/** 追従のずれがこれを超えたら位置を合わせ直す（再生中） */
const PLAYING_RESYNC_SEC = 0.08;
/** 停止中はこれを超えたら位置を合わせておく（再生開始の頭をそろえる） */
const PAUSED_RESYNC_SEC = 0.02;

export function getVoiceCompanionId(itemId: string): string {
  return `${VOICE_COMPANION_ID_PREFIX}${itemId}`;
}

export function isVoiceCompanionId(id: string): boolean {
  return id.startsWith(VOICE_COMPANION_ID_PREFIX);
}

/** カードの追従用 <audio> を用意し、鳴らす WAV（URL）を合わせる */
export function ensureVoiceCompanionElement(
  mediaElementsRef: MutableRefObject<MediaElementsRef>,
  itemId: string,
  url: string,
): HTMLAudioElement {
  const id = getVoiceCompanionId(itemId);
  let element = mediaElementsRef.current[id] as HTMLAudioElement | undefined;
  if (!element) {
    element = new Audio();
    element.preload = 'auto';
    element.preservesPitch = true;
    mediaElementsRef.current[id] = element;
  }
  if (element.dataset.voiceMixUrl !== url) {
    element.dataset.voiceMixUrl = url;
    element.src = url;
  }
  return element;
}

/** 動画要素の位置・速度・再生/停止を写す */
export function followVideoElement(
  element: HTMLAudioElement,
  video: HTMLVideoElement,
  shouldPlay: boolean,
): void {
  if (element.playbackRate !== video.playbackRate && Number.isFinite(video.playbackRate) && video.playbackRate > 0) {
    element.playbackRate = video.playbackRate;
  }
  const target = video.currentTime;
  const drift = Math.abs(element.currentTime - target);
  const playing = shouldPlay && !video.paused && !video.seeking;
  if (playing) {
    if (drift > PLAYING_RESYNC_SEC && !element.seeking) element.currentTime = target;
    if (element.paused) element.play().catch(() => { /* 自動再生の制限など。次のフレームでやり直す */ });
    return;
  }
  if (!element.paused) element.pause();
  if (drift > PAUSED_RESYNC_SEC && !element.seeking && element.readyState >= 1) element.currentTime = target;
}

/** このフレームで使わなかった追従用 <audio> を止める */
export function pauseVoiceCompanionsExcept(
  mediaElementsRef: MutableRefObject<MediaElementsRef>,
  usedIds: ReadonlySet<string>,
): void {
  for (const [id, element] of Object.entries(mediaElementsRef.current)) {
    if (!isVoiceCompanionId(id) || usedIds.has(id)) continue;
    const audio = element as HTMLAudioElement;
    if (!audio.paused) audio.pause();
  }
}

/** 追従用 <audio> を外す（カードが消えた・エンジンを閉じる）。keepItemIds に含むカードは残す */
export function removeVoiceCompanions(
  mediaElementsRef: MutableRefObject<MediaElementsRef>,
  keepItemIds?: ReadonlySet<string>,
): void {
  for (const [id, element] of Object.entries(mediaElementsRef.current)) {
    if (!isVoiceCompanionId(id)) continue;
    if (keepItemIds?.has(id.slice(VOICE_COMPANION_ID_PREFIX.length))) continue;
    const audio = element as HTMLAudioElement;
    try {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    } catch {
      /* ignore */
    }
    delete mediaElementsRef.current[id];
  }
}
