/**
 * @file captureOutputSize.test.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description キャプチャ画像を書き出し寸法で描くヘルパー（renderFrameToSizedCanvas）のテスト。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderFrameToSizedCanvas } from '../utils/canvas';

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('renderFrameToSizedCanvas', () => {
  it('描画の間だけ参照を差し替え、表示中の canvas の寸法と参照を変えない', () => {
    const display = makeCanvas(1280, 550);
    const canvasRef: { current: HTMLCanvasElement | null } = { current: display };
    const rendered: Array<{ isDisplay: boolean; width: number; height: number }> = [];

    const output = renderFrameToSizedCanvas(canvasRef, { width: 1920, height: 824 }, () => {
      const target = canvasRef.current!;
      rendered.push({ isDisplay: target === display, width: target.width, height: target.height });
    });

    expect(rendered).toEqual([{ isDisplay: false, width: 1920, height: 824 }]);
    expect([output?.width, output?.height]).toEqual([1920, 824]);
    expect(canvasRef.current).toBe(display);
    expect([display.width, display.height]).toEqual([1280, 550]);
  });

  it('エンジンが描かなくても黒にならないよう、描画の前に表示中の絵を全面へ敷く', () => {
    const display = makeCanvas(1280, 720);
    const calls: string[] = [];
    const base = display.getContext('2d')!;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      ...base,
      drawImage: (source: CanvasImageSource, ...rect: number[]) => {
        calls.push(`${source === display ? 'display' : 'other'}:${rect.join(',')}`);
      },
    } as unknown as CanvasRenderingContext2D);

    renderFrameToSizedCanvas({ current: display }, { width: 1920, height: 1080 }, () => { calls.push('render'); });
    expect(calls).toEqual(['display:0,0,1920,1080', 'render']);

    calls.length = 0;
    renderFrameToSizedCanvas({ current: display }, { width: 1920, height: 1080 }, null);
    expect(calls).toEqual(['display:0,0,1920,1080']);
  });

  it('描画が例外でも参照を表示中の canvas へ戻す', () => {
    const display = makeCanvas(1280, 720);
    const canvasRef: { current: HTMLCanvasElement | null } = { current: display };
    expect(() => renderFrameToSizedCanvas(canvasRef, { width: 1920, height: 1080 }, () => {
      throw new Error('render failed');
    })).toThrow('render failed');
    expect(canvasRef.current).toBe(display);
  });

  it('canvas を確保できなければ null を返し、描画しない', () => {
    expect(renderFrameToSizedCanvas({ current: null }, { width: 1920, height: 1080 }, vi.fn())).toBeNull();

    const display = makeCanvas(1280, 720);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const render = vi.fn();
    expect(renderFrameToSizedCanvas({ current: display }, { width: 1920, height: 1080 }, render)).toBeNull();
    expect(render).not.toHaveBeenCalled();
  });
});
