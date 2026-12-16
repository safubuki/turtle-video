/**
 * @file useVoiceIsolationVersion.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 声の分離（背景音の除去）の状態が変わったら描き直すためのフック。
 * 返り値の番号は状態が変わるたびに増える。各カードの状態は getVoiceIsolationStatus(file) で読む。
 */
import { useSyncExternalStore } from 'react';
import { getVoiceIsolationVersion, subscribeVoiceIsolation } from '../utils/voiceIsolationService';

export function useVoiceIsolationVersion(): number {
  return useSyncExternalStore(subscribeVoiceIsolation, getVoiceIsolationVersion, getVoiceIsolationVersion);
}
