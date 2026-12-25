/**
 * @file narrationCaptionPreference.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 「キャプションも付ける」の選択を端末に覚えておく（はじめは付ける）。
 */
const STORAGE_KEY = 'turtle-video-narration-captions';

export function getSavedCaptionsWithNarration(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function saveCaptionsWithNarration(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // localStorage が使えない環境では、開いている間だけ有効
  }
}
