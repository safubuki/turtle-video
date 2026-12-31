/**
 * @file aiNarrationNoticePreference.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AIナレーション初回利用時の外部送信・業務利用注意モーダルの確認状態を保持する。
 * - ユーザーが「OK」を押した場合のみ確認済みとして localStorage へ保存する。
 * - 「キャンセル」等で閉じた場合は保存せず、次回起動時に必ず再表示する。
 */
export const AI_EXTERNAL_NOTICE_ACK_KEY = 'turtle-video-ai-external-notice-ack';
const ACK_VALUE = 'acknowledged';

/** localStorage が使えない環境（制限付きプライベートブラウズ等）用のセッション内フォールバック */
let fallbackAcknowledged = false;

export function hasAcknowledgedAiExternalNotice(): boolean {
  try {
    return localStorage.getItem(AI_EXTERNAL_NOTICE_ACK_KEY) === ACK_VALUE;
  } catch {
    return fallbackAcknowledged;
  }
}

export function saveAiExternalNoticeAcknowledged(): void {
  try {
    localStorage.setItem(AI_EXTERNAL_NOTICE_ACK_KEY, ACK_VALUE);
  } catch {
    fallbackAcknowledged = true;
  }
}

export function resetAiExternalNoticeFallbackForTest(): void {
  fallbackAcknowledged = false;
}
