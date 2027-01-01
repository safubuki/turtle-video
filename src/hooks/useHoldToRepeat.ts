/**
 * @file useHoldToRepeat.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description −/+ ボタンの長押しで値を徐々に加速して増減するフック。
 *
 * 単発の tap / click / キーボード操作は従来どおり onClick に任せる。
 * 長押しは INITIAL_DELAY 後から繰り返し、指を離す・上限到達・タブ非表示などで停止する。
 * ボタン側の `touch-none` とポインタ捕捉・タッチ追跡（touchend / touchcancel /
 * リピート中 touchmove の preventDefault）を組み合わせ、スマホで指がわずかに動いたり
 * Android Chrome の長押し由来 pointercancel が飛んでも途中で止まらないようにする。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  HOLD_REPEAT_INITIAL_DELAY_MS,
  HOLD_REPEAT_MOVE_CANCEL_PX,
  resolveHoldRepeatInterval,
} from '../utils/holdToRepeat';

export interface HoldToRepeatHandlers {
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerCancel: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onTouchStart: (event: React.TouchEvent<HTMLButtonElement>) => void;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onContextMenu: (event: React.MouseEvent<HTMLButtonElement>) => void;
  'data-holding'?: 'true';
}

function hasTouchIdentifier(list: TouchList, identifier: number): boolean {
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].identifier === identifier) return true;
  }
  return false;
}

/**
 * @param applyStep 現在値から 1 ステップ進めた値を返す。同じ値なら上限/下限到達として停止する
 * @param currentValue 長押し開始時点の確定値
 * @param disabled true のあいだは開始しない。途中で true になったら停止する
 */
export function useHoldToRepeat(
  applyStep: (current: number) => number,
  currentValue: number,
  disabled = false
): HoldToRepeatHandlers {
  const applyStepRef = useRef(applyStep);
  applyStepRef.current = applyStep;
  const currentValueRef = useRef(currentValue);
  currentValueRef.current = currentValue;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const [isHolding, setIsHolding] = useState(false);

  const delayTimerRef = useRef<number | null>(null);
  const repeatTimerRef = useRef<number | null>(null);
  const holdingRef = useRef(false);
  const repeatingRef = useRef(false);
  const suppressClickRef = useRef(false);
  const pointerIdRef = useRef<number | null>(null);
  const capturedTargetRef = useRef<HTMLButtonElement | null>(null);
  const activeTouchIdRef = useRef<number | null>(null);
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const sessionValueRef = useRef(currentValue);
  const repeatStartedAtRef = useRef(0);

  const clearTimers = useCallback(() => {
    if (delayTimerRef.current !== null) {
      window.clearTimeout(delayTimerRef.current);
      delayTimerRef.current = null;
    }
    if (repeatTimerRef.current !== null) {
      window.clearTimeout(repeatTimerRef.current);
      repeatTimerRef.current = null;
    }
  }, []);

  const removeWindowListenersRef = useRef<() => void>(() => {});

  const releaseCapture = useCallback(() => {
    const target = capturedTargetRef.current;
    const pointerId = pointerIdRef.current;
    capturedTargetRef.current = null;
    if (!target || pointerId === null) return;
    if (typeof target.releasePointerCapture !== 'function') return;
    try {
      if (typeof target.hasPointerCapture !== 'function' || target.hasPointerCapture(pointerId)) {
        target.releasePointerCapture(pointerId);
      }
    } catch {
      // すでに解放済み・切断済みの場合は無視
    }
  }, []);

  const stopHold = useCallback(() => {
    clearTimers();
    removeWindowListenersRef.current();
    releaseCapture();
    const wasHolding = holdingRef.current;
    holdingRef.current = false;
    repeatingRef.current = false;
    pointerIdRef.current = null;
    activeTouchIdRef.current = null;
    if (wasHolding) {
      setIsHolding(false);
    }
  }, [clearTimers, releaseCapture]);

  const applyOneStep = useCallback((): boolean => {
    const next = applyStepRef.current(sessionValueRef.current);
    if (next === sessionValueRef.current) {
      stopHold();
      return false;
    }
    sessionValueRef.current = next;
    return true;
  }, [stopHold]);

  const scheduleRepeatTick = useCallback(() => {
    const elapsed = performance.now() - repeatStartedAtRef.current;
    const interval = resolveHoldRepeatInterval(elapsed);
    repeatTimerRef.current = window.setTimeout(() => {
      if (!holdingRef.current || disabledRef.current) return;
      if (!applyOneStep()) return;
      scheduleRepeatTick();
    }, interval);
  }, [applyOneStep]);

  const startRepeating = useCallback(() => {
    if (!holdingRef.current || disabledRef.current) return;
    repeatingRef.current = true;
    suppressClickRef.current = true;
    if (!applyOneStep()) return;
    repeatStartedAtRef.current = performance.now();
    scheduleRepeatTick();
  }, [applyOneStep, scheduleRepeatTick]);

  const onWindowPointerMove = useCallback(
    (event: PointerEvent) => {
      if (event.pointerId !== pointerIdRef.current) return;
      if (repeatingRef.current) return;
      const dx = event.clientX - startXRef.current;
      const dy = event.clientY - startYRef.current;
      if (dx * dx + dy * dy >= HOLD_REPEAT_MOVE_CANCEL_PX * HOLD_REPEAT_MOVE_CANCEL_PX) {
        suppressClickRef.current = true;
        stopHold();
      }
    },
    [stopHold]
  );

  const onWindowPointerUp = useCallback(
    (event: PointerEvent) => {
      if (event.pointerId !== pointerIdRef.current) return;
      stopHold();
    },
    [stopHold]
  );

  const onWindowPointerCancel = useCallback(
    (event: PointerEvent) => {
      if (event.pointerId !== pointerIdRef.current) return;
      // リピート開始後に指が画面へ触れたまま（touchend/touchcancel 未発火）の状態で
      // Android Chrome 等が長押し由来の pointercancel を飛ばしても、指を離すまで継続する
      if (
        event.pointerType === 'touch'
        && repeatingRef.current
        && activeTouchIdRef.current !== null
      ) {
        releaseCapture();
        return;
      }
      stopHold();
    },
    [releaseCapture, stopHold]
  );

  const onWindowTouchMove = useCallback((event: TouchEvent) => {
    if (!holdingRef.current || !repeatingRef.current) return;
    if (event.cancelable) {
      event.preventDefault();
    }
  }, []);

  const onWindowTouchEnd = useCallback(
    (event: TouchEvent) => {
      const trackedId = activeTouchIdRef.current;
      if (trackedId === null) return;
      if (event.touches.length === 0 || hasTouchIdentifier(event.changedTouches, trackedId)) {
        activeTouchIdRef.current = null;
        if (holdingRef.current) stopHold();
      }
    },
    [stopHold]
  );

  const onWindowTouchCancel = useCallback(
    (event: TouchEvent) => {
      const trackedId = activeTouchIdRef.current;
      if (trackedId === null) return;
      if (event.touches.length === 0 || hasTouchIdentifier(event.changedTouches, trackedId)) {
        activeTouchIdRef.current = null;
        if (holdingRef.current) stopHold();
      }
    },
    [stopHold]
  );

  const onWindowBlurOrHidden = useCallback(() => {
    if (!holdingRef.current) return;
    suppressClickRef.current = true;
    stopHold();
  }, [stopHold]);

  const addWindowListeners = useCallback(() => {
    window.addEventListener('pointermove', onWindowPointerMove);
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowPointerCancel);
    window.addEventListener('touchmove', onWindowTouchMove, { passive: false });
    window.addEventListener('touchend', onWindowTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onWindowTouchCancel, { passive: true });
    window.addEventListener('blur', onWindowBlurOrHidden);
    document.addEventListener('visibilitychange', onWindowBlurOrHidden);
    removeWindowListenersRef.current = () => {
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerCancel);
      window.removeEventListener('touchmove', onWindowTouchMove);
      window.removeEventListener('touchend', onWindowTouchEnd);
      window.removeEventListener('touchcancel', onWindowTouchCancel);
      window.removeEventListener('blur', onWindowBlurOrHidden);
      document.removeEventListener('visibilitychange', onWindowBlurOrHidden);
      removeWindowListenersRef.current = () => {};
    };
  }, [
    onWindowBlurOrHidden,
    onWindowPointerCancel,
    onWindowPointerMove,
    onWindowPointerUp,
    onWindowTouchCancel,
    onWindowTouchEnd,
    onWindowTouchMove,
  ]);

  useEffect(() => {
    if (disabled) stopHold();
  }, [disabled, stopHold]);

  useEffect(() => () => stopHold(), [stopHold]);

  const onTouchStart = useCallback((event: React.TouchEvent<HTMLButtonElement>) => {
    if (disabledRef.current) return;
    if (activeTouchIdRef.current === null && event.changedTouches.length > 0) {
      activeTouchIdRef.current = event.changedTouches[0].identifier;
    }
  }, []);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (disabledRef.current) return;
      if (event.button !== 0) return;
      if (holdingRef.current && pointerIdRef.current !== null && event.pointerId !== pointerIdRef.current) {
        return;
      }
      const existingTouchId = event.pointerType === 'touch' ? activeTouchIdRef.current : null;
      stopHold();
      activeTouchIdRef.current = existingTouchId;
      holdingRef.current = true;
      repeatingRef.current = false;
      suppressClickRef.current = false;
      pointerIdRef.current = event.pointerId;
      startXRef.current = event.clientX;
      startYRef.current = event.clientY;
      sessionValueRef.current = currentValueRef.current;
      if (typeof event.currentTarget.setPointerCapture === 'function') {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
          capturedTargetRef.current = event.currentTarget;
        } catch {
          capturedTargetRef.current = null;
        }
      }
      setIsHolding(true);
      addWindowListeners();
      delayTimerRef.current = window.setTimeout(startRepeating, HOLD_REPEAT_INITIAL_DELAY_MS);
    },
    [addWindowListeners, startRepeating, stopHold]
  );

  const onPointerUp = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.pointerId !== pointerIdRef.current) return;
      stopHold();
    },
    [stopHold]
  );

  const onPointerCancel = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.pointerId !== pointerIdRef.current) return;
      if (
        event.pointerType === 'touch'
        && repeatingRef.current
        && activeTouchIdRef.current !== null
      ) {
        releaseCapture();
        return;
      }
      stopHold();
    },
    [releaseCapture, stopHold]
  );

  const onClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (suppressClickRef.current) {
        event.preventDefault();
        suppressClickRef.current = false;
        return;
      }
      if (disabledRef.current) return;
      applyStepRef.current(currentValueRef.current);
    },
    []
  );

  const onContextMenu = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  }, []);

  return {
    onPointerDown,
    onPointerUp,
    onPointerCancel,
    onTouchStart,
    onClick,
    onContextMenu,
    ...(isHolding ? { 'data-holding': 'true' as const } : {}),
  };
}
