/**
 * @file useMobileVisualViewport.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description モバイル表示（< 768px）のモーダルを visualViewport に追従させるフック。
 * ソフトウェアキーボード表示中や最下部スクロール時でも、モーダル全体を表示領域内に収め、
 * 上部の固定ヘッダーや切り替えタブが画面外へ押し出されるのを防ぐ。
 */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

const MOBILE_MEDIA_QUERY = '(max-width: 767px)';
/** アドレスバーの出入り（50〜80px 程度）と区別してソフトウェアキーボード表示を判定する閾値 */
const KEYBOARD_SHRINK_THRESHOLD_PX = 120;
/** 横向きスマホ＋キーボードなど極端に縦幅が狭い表示の閾値 */
const ULTRA_SHORT_VIEWPORT_HEIGHT_PX = 360;

export interface MobileVisualViewportState {
  /** モバイル幅でソフトウェアキーボードが開いていると判定されるか */
  isMobileKeyboardOpen: boolean;
  /** モバイル幅かつ表示高さが極端に狭い（横向き＋キーボード等）か */
  isUltraShortViewport: boolean;
}

const DEFAULT_STATE: MobileVisualViewportState = {
  isMobileKeyboardOpen: false,
  isUltraShortViewport: false,
};

function clearContainerViewportStyles(el: HTMLElement | null): void {
  if (!el) return;
  el.style.top = '';
  el.style.bottom = '';
  el.style.left = '';
  el.style.right = '';
  el.style.width = '';
  el.style.height = '';
}

function matchesMobileWidth(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

/**
 * モーダルの `fixed` オーバーレイをモバイル時の `window.visualViewport` に同期する。
 * DOM の座標・高さは直接 `containerRef.current.style` へ反映し、再描画コストを抑えながら
 * iOS Safari / Android Chrome 両方で 0 フレーム遅延に近い追従を行う。
 */
export function useMobileVisualViewport(
  isOpen: boolean,
  containerRef: RefObject<HTMLDivElement | null>,
): MobileVisualViewportState {
  const [state, setState] = useState<MobileVisualViewportState>(DEFAULT_STATE);
  const baseHeightRef = useRef(0);
  const lastWidthRef = useRef(0);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!isOpen || typeof window === 'undefined') {
      clearContainerViewportStyles(el);
      baseHeightRef.current = 0;
      lastWidthRef.current = 0;
      setState((prev) => (
        prev.isMobileKeyboardOpen || prev.isUltraShortViewport ? DEFAULT_STATE : prev
      ));
      return;
    }

    let rafId: number | null = null;

    const sync = () => {
      const target = containerRef.current;
      const vv = window.visualViewport;
      if (!target || !vv || !matchesMobileWidth()) {
        clearContainerViewportStyles(target);
        baseHeightRef.current = 0;
        lastWidthRef.current = 0;
        setState((prev) => (
          prev.isMobileKeyboardOpen || prev.isUltraShortViewport ? DEFAULT_STATE : prev
        ));
        return;
      }

      const rawWidth = Math.floor(vv.width);
      const rawHeight = Math.floor(vv.height);
      if (rawWidth <= 0 || rawHeight <= 0) return;

      // 画面回転などで幅が大きく変わったときは基準高さを取り直す
      if (baseHeightRef.current === 0 || Math.abs(rawWidth - lastWidthRef.current) > 40) {
        baseHeightRef.current = Math.max(window.innerHeight || 0, rawHeight);
        lastWidthRef.current = rawWidth;
      } else if (rawHeight > baseHeightRef.current) {
        baseHeightRef.current = rawHeight;
      }

      const top = Math.max(0, Math.round(vv.offsetTop));
      const left = Math.max(0, Math.round(vv.offsetLeft));
      const height = Math.max(160, rawHeight);

      target.style.top = `${top}px`;
      target.style.bottom = 'auto';
      target.style.left = `${left}px`;
      target.style.right = 'auto';
      target.style.width = `${rawWidth}px`;
      target.style.height = `${height}px`;

      const isMobileKeyboardOpen = baseHeightRef.current - rawHeight > KEYBOARD_SHRINK_THRESHOLD_PX;
      const isUltraShortViewport = height < ULTRA_SHORT_VIEWPORT_HEIGHT_PX;

      setState((prev) => (
        prev.isMobileKeyboardOpen === isMobileKeyboardOpen
        && prev.isUltraShortViewport === isUltraShortViewport
          ? prev
          : { isMobileKeyboardOpen, isUltraShortViewport }
      ));
    };

    const scheduleSync = () => {
      sync();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        sync();
      });
    };

    sync();

    const vv = window.visualViewport;
    vv?.addEventListener('resize', sync);
    vv?.addEventListener('scroll', sync);
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', scheduleSync);
    document.addEventListener('focusin', scheduleSync);
    document.addEventListener('focusout', scheduleSync);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      vv?.removeEventListener('resize', sync);
      vv?.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', scheduleSync);
      document.removeEventListener('focusin', scheduleSync);
      document.removeEventListener('focusout', scheduleSync);
      clearContainerViewportStyles(containerRef.current);
    };
  }, [isOpen, containerRef]);

  return state;
}
