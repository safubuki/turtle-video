/**
 * @file StableLabel.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 状態で文字が替わっても大きさが変わらないラベル。ボタンが動いて押し間違えるのを防ぐ。
 */
import React from 'react';

interface StableLabelProps {
  /** 出る可能性のある文字。このうち一番大きいものの場所を先に取っておく */
  reserve: readonly string[];
  /** 今出す文字 */
  children: React.ReactNode;
  /** 折り返しを許す（文の場合）。行数も、一番多いものに合わせる */
  wrap?: boolean;
  className?: string;
}

/**
 * 場所取りの文字は CSS（::before）で描く。DOM の文字にしないので、読み上げや検索には出ない。
 */
const StableLabel: React.FC<StableLabelProps> = ({ reserve, children, wrap = false, className = '' }) => (
  <span className={`grid ${wrap ? '' : 'whitespace-nowrap'} ${className}`}>
    {reserve.map((text) => (
      <span
        key={text}
        aria-hidden="true"
        data-reserve={text}
        className="invisible col-start-1 row-start-1 before:content-[attr(data-reserve)]"
      />
    ))}
    <span className="col-start-1 row-start-1">{children}</span>
  </span>
);

export default StableLabel;
