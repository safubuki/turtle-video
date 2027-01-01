/**
 * @file scriptCaretPreview.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 原稿内の現在のカーソル位置（または選択範囲）を 1 行で把握できる抜粋文字列を作る純関数。
 * スマホで「間・息づかい」や「部分アクセント」を連続操作する際、どこへ挿入されるかを一目で確認できるようにする。
 */

export type ScriptCaretPreview =
  | {
      mode: 'caret';
      before: string;
      after: string;
      atStart: boolean;
      atEnd: boolean;
    }
  | {
      mode: 'selection';
      selected: string;
      selectedLength: number;
    };

function flattenLineBreaks(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\n/g, '↵');
}

/**
 * 原稿文字列と選択位置から、1 行の挿入位置プレビュー（または選択範囲プレビュー）を作る。
 */
export function buildScriptCaretPreview(
  script: string,
  selectionStart: number,
  selectionEnd: number,
  radius = 10,
): ScriptCaretPreview {
  const source = script ?? '';
  const safeRadius = Math.max(4, Math.floor(radius));
  const rawStart = Number.isFinite(selectionStart) ? selectionStart : source.length;
  const rawEnd = Number.isFinite(selectionEnd) ? selectionEnd : rawStart;
  const start = Math.max(0, Math.min(source.length, Math.min(rawStart, rawEnd)));
  const end = Math.max(0, Math.min(source.length, Math.max(rawStart, rawEnd)));

  if (end > start) {
    const selectedChars = Array.from(flattenLineBreaks(source.slice(start, end)));
    const maxSelectionChars = safeRadius * 2;
    const selected =
      selectedChars.length > maxSelectionChars
        ? `${selectedChars.slice(0, maxSelectionChars - 1).join('')}…`
        : selectedChars.join('');
    return {
      mode: 'selection',
      selected,
      selectedLength: Array.from(source.slice(start, end)).length,
    };
  }

  const beforeChars = Array.from(flattenLineBreaks(source.slice(0, start)));
  const afterChars = Array.from(flattenLineBreaks(source.slice(start)));

  const beforeTruncated = beforeChars.length > safeRadius;
  const afterTruncated = afterChars.length > safeRadius;

  const beforeText = beforeTruncated
    ? `…${beforeChars.slice(beforeChars.length - safeRadius).join('')}`
    : beforeChars.join('');
  const afterText = afterTruncated
    ? `${afterChars.slice(0, safeRadius).join('')}…`
    : afterChars.join('');

  return {
    mode: 'caret',
    before: beforeText,
    after: afterText,
    atStart: start === 0,
    atEnd: start === source.length,
  };
}
