/**
 * @file keepPressedPosition.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 押したボタンの上に表示が増減しても、押したボタンを画面の同じ位置に保つ。
 */
import type { MouseEvent } from 'react';

/**
 * スクロールする欄の onClickCapture に渡す。
 * 押した部品の位置を覚えておき、押した結果でずれたぶんだけ欄をスクロールする。
 * React はクリックの更新を次の描画より前に反映するので、描画前に直り、ちらつかない。
 */
export function keepPressedPosition(event: MouseEvent<HTMLElement>): void {
  const scroller = event.currentTarget;
  const pressed = event.target instanceof Element ? event.target.closest('button, label, input') : null;
  if (!pressed) return;
  const readOffset = () => pressed.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const before = readOffset();
  const settle = () => {
    // 押した結果で消えた・隠れた部品は追わない
    if (!pressed.isConnected || pressed.getBoundingClientRect().height === 0) return;
    const moved = readOffset() - before;
    if (Math.abs(moved) >= 1) scroller.scrollTop += moved;
  };
  // 2 回目は、原稿欄へのフォーカスの戻しなど、同じフレームで後から起きるスクロールのぶん
  requestAnimationFrame(() => {
    settle();
    requestAnimationFrame(settle);
  });
}
