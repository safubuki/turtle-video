/**
 * @file useAutoExportFrameRate.test.tsx
 * @description 読み込んだ動画の fps に合わせた書き出しフレームレートの自動設定。
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAutoExportFrameRate } from '../hooks/useAutoExportFrameRate';
import { useCanvasStore } from '../stores/canvasStore';
import type { MediaItem } from '../types';
import { classifySourceFrameRates, needsFrameInterpolationForHighFrameRate } from '../utils/exportFrameRate';

const { frameRates } = vi.hoisted(() => ({ frameRates: new Map<unknown, number | null>() }));
vi.mock('../utils/videoFrameRateProbe', () => ({
  detectVideoFrameRateCached: (file: File) => Promise.resolve(frameRates.get(file) ?? null),
}));

function createItem(fps: number | null, type: MediaItem['type'] = 'video'): MediaItem {
  const file = new File(['x'], `${fps}.mp4`, { type: `${type}/mp4` });
  frameRates.set(file, fps);
  return { id: `${fps}-${Math.random()}`, type, file, volume: 1 } as MediaItem;
}

const setting = () => {
  const { exportFrameRate, exportFrameInterpolation } = useCanvasStore.getState();
  return [exportFrameRate, exportFrameInterpolation];
};

function setup(initial: MediaItem[] = [], enabled = true) {
  const onAutoEnabled = vi.fn();
  const hook = renderHook(
    (props: { mediaItems: MediaItem[]; restoreEpoch: number }) => useAutoExportFrameRate({ ...props, enabled, onAutoEnabled }),
    { initialProps: { mediaItems: initial, restoreEpoch: 0 } },
  );
  const show = async (mediaItems: MediaItem[], restoreEpoch = 0) => {
    hook.rerender({ mediaItems, restoreEpoch });
    await act(async () => { await Promise.resolve(); });
  };
  return { hook, show, onAutoEnabled };
}

beforeEach(() => {
  frameRates.clear();
  useCanvasStore.getState().setExportFrameRate(30);
  useCanvasStore.getState().setExportFrameInterpolation(true);
});

describe('動画素材の fps の内訳', () => {
  it('すべて 50fps 以上のときだけ high。調べられない素材は 60fps と決めつけない', () => {
    expect(classifySourceFrameRates([])).toBe('none');
    expect(classifySourceFrameRates([59.94, 60, 120])).toBe('high');
    expect(classifySourceFrameRates([60, 29.97])).toBe('mixed');
    expect(classifySourceFrameRates([60, null])).toBe('mixed');
    expect(classifySourceFrameRates([null])).toBe('standard');
  });

  it('50fps は 60fps の全コマを埋められないので、補間が要る', () => {
    expect(needsFrameInterpolationForHighFrameRate([59.94, 60])).toBe(false);
    expect(needsFrameInterpolationForHighFrameRate([60, 50])).toBe(true);
  });
});

describe('書き出しフレームレートの自動設定', () => {
  it('60fps の動画だけを読み込むと 60fps にして、コマの補間は外し、一度だけ知らせる', async () => {
    const { hook, show, onAutoEnabled } = setup();
    const clip = createItem(60);
    await show([clip]);
    await waitFor(() => expect(hook.result.current).toBe('high'));
    expect(setting()).toEqual([60, false]);
    // 音量の変更や、同じく 60fps の動画・画像の追加では何も起きない
    await show([{ ...clip, volume: 0.5 }, createItem(59.94), createItem(null, 'image')]);
    expect(setting()).toEqual([60, false]);
    expect(onAutoEnabled).toHaveBeenCalledTimes(1);
  });

  it('30fps の動画と、30fps・60fps が混ざる動画では変えない', async () => {
    const { hook, show, onAutoEnabled } = setup();
    const standard = createItem(30);
    await show([standard]);
    expect(setting()).toEqual([30, true]);
    await show([standard, createItem(60)]);
    expect(hook.result.current).toBe('mixed');
    expect(setting()).toEqual([30, true]);
    expect(onAutoEnabled).not.toHaveBeenCalled();
  });

  it('自動で 60fps にしたあと 30fps の動画を足しても、勝手に戻さない', async () => {
    const { show } = setup();
    const clip = createItem(60);
    await show([clip]);
    await show([clip, createItem(30)]);
    expect(setting()).toEqual([60, false]);
  });

  it('60fps の動画が無くなったら、自動で入れた設定は 30fps へ戻す', async () => {
    const { show } = setup();
    await show([createItem(60)]);
    await show([createItem(30)]);
    expect(setting()).toEqual([30, true]);
  });

  it('利用者が決めた設定は上書きしない', async () => {
    const { show } = setup();
    // 先に自分で 60fps を選んでいる（補間は入れたまま）
    useCanvasStore.getState().setExportFrameRate(60);
    await show([createItem(60)]);
    expect(setting()).toEqual([60, true]);
    await show([]);
    expect(setting()).toEqual([60, true]);
  });

  it('自動で 60fps になったあと自分で補間を入れたら、動画を入れ替えても戻さない', async () => {
    const { show } = setup();
    await show([createItem(60)]);
    useCanvasStore.getState().setExportFrameInterpolation(true);
    await show([createItem(30)]);
    expect(setting()).toEqual([60, true]);
  });

  it('保存したプロジェクトの読み込みでは、保存されている設定を使う', async () => {
    const { show, onAutoEnabled } = setup();
    const clip = createItem(60);
    await show([clip], 1);
    expect(setting()).toEqual([30, true]);
    expect(onAutoEnabled).not.toHaveBeenCalled();
    await show([clip, createItem(60)], 1);
    expect(setting()).toEqual([30, true]);
  });

  it('対応していない環境（iPhone / iPad 版）では調べず、変えない', async () => {
    const { hook, show } = setup([], false);
    await show([createItem(60)]);
    expect(hook.result.current).toBe('none');
    expect(setting()).toEqual([30, true]);
  });
});
