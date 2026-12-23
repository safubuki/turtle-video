/**
 * @file overlayPreviewRefresh.test.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description ウォーターマーク／エンドロールのパラメータ変更が停止中のプレビューへ
 * 即時反映されることを固定する。
 *
 * 【背景】これらは canvas へ焼き込まれるため、値を変えても再描画が走らないと
 * 見た目が変わらず「シークバーを一度触るまで反映されない」状態になる。
 * TurtleVideo の再描画 effect の依存配列から漏らすと再発するため、
 * 挙動としてここで固定する。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useCallback, useMemo } from 'react';
import TurtleVideo from '../components/TurtleVideo';
import type { ExportRuntime } from '../components/turtle-video/exportRuntime';
import type { PreviewRuntime } from '../components/turtle-video/previewRuntime';
import type { SaveRuntime } from '../components/turtle-video/saveRuntime';
import type { PlatformCapabilities } from '../utils/platform';
import { getPreviewPlatformPolicy } from '../utils/previewPlatform';
import {
  useAudioStore,
  useCanvasStore,
  useCaptionStore,
  useLogStore,
  useMediaStore,
  useOverlayStore,
  useUIStore,
} from '../stores';
import { DEFAULT_WATERMARK_OVERLAY } from '../utils/watermarkOverlay';
import { DEFAULT_ENDROLL_OVERLAY } from '../utils/endrollOverlay';
import type { MediaItem } from '../types';
import { usePreviewEngine } from '../flavors/standard/preview/usePreviewEngine';
import { usePreviewSeekController } from '../flavors/standard/preview/usePreviewSeekController';
import { usePreviewEngine as useAppleSafariPreviewEngine } from '../flavors/apple-safari/preview/usePreviewEngine';
import { usePreviewSeekController as useAppleSafariPreviewSeekController } from '../flavors/apple-safari/preview/usePreviewSeekController';
import * as titleOpeningFrameUtils from '../utils/titleOpeningFrame';
import { resolveMediaPosition } from '../utils/mediaPan';
import { MEDIA_SIZE_SLIDER_STOPS } from '../utils/mediaZoom';

/** サイズのスライダーは目盛り番号で動く（13-307）。その % の目盛り番号を返す */
const sizeStop = (percent: number) => {
  const index = MEDIA_SIZE_SLIDER_STOPS.indexOf(percent);
  if (index < 0) throw new Error(`サイズの目盛りに無い値: ${percent}`);
  return String(index);
};

/** 全レンダーで共有する renderFrame。呼び出し回数の増加＝再描画が走った証拠 */
const renderFrameSpy = vi.fn(() => true);

function createCapabilities(): PlatformCapabilities {
  return {
    userAgent: 'test-agent',
    platform: 'test-platform',
    maxTouchPoints: 0,
    isAndroid: true,
    isIOS: false,
    isSafari: false,
    isIosSafari: false,
    supportsShowSaveFilePicker: false,
    supportsShowOpenFilePicker: false,
    supportsTrackProcessor: true,
    supportsMp4MediaRecorder: false,
    audioContextMayInterrupt: false,
    supportedMediaRecorderProfile: null,
    trackProcessorCtor: undefined,
  } as unknown as PlatformCapabilities;
}

function createPreviewRuntime(capabilities: PlatformCapabilities): PreviewRuntime {
  const audioSession = {
    detachAudioNode: vi.fn(),
    ensureAudioNodeForElement: vi.fn(() => true),
    preparePreviewAudioNodesForTime: vi.fn(() => ({
      activeVideoId: null,
      audibleSourceCount: 0,
      requiresWebAudio: false,
    })),
    preparePreviewAudioNodesForUpcomingVideos: vi.fn(),
    primePreviewAudioOnlyTracksAtTime: vi.fn(),
    handleMediaRefAssign: vi.fn(),
  };
  return {
    getPlatformCapabilities: vi.fn(() => capabilities),
    getPreviewPlatformPolicy,
    shouldUsePreviewCache: vi.fn(() => false),
    createPreviewCacheKey: vi.fn(() => 'preview-cache-key-test'),
    useInactiveVideoManager: vi.fn(() => ({ resetInactiveVideos: vi.fn() })),
    usePreviewAudioSession: vi.fn(() => audioSession),
    usePreviewEngine: vi.fn(() => ({
      handleMediaElementLoaded: vi.fn(),
      handleSeeked: vi.fn(),
      handleVideoLoadedData: vi.fn(),
      renderFrame: renderFrameSpy,
      stopAll: vi.fn(),
      loop: vi.fn(),
      startEngine: vi.fn(() => Promise.resolve()),
    })),
    usePreviewSeekController: vi.fn(() => ({
      handleSeekStart: vi.fn(),
      handleSeekChange: vi.fn(),
      handleSeekEnd: vi.fn(),
    })),
    usePreviewVisibilityLifecycle: vi.fn(),
  } as unknown as PreviewRuntime;
}

function renderApp(previewRuntime?: PreviewRuntime) {
  const capabilities = previewRuntime?.getPlatformCapabilities() ?? createCapabilities();
  const exportRuntime: ExportRuntime = {
    useExport: vi.fn(() => ({
      isProcessing: false,
      progress: 0,
      exportUrl: null,
      exportExt: 'mp4' as const,
      recorderRef: { current: null },
      startExport: vi.fn(),
      stopExport: vi.fn(),
      clearExport: vi.fn(),
      setExportUrl: vi.fn(),
      setExportExt: vi.fn(),
    })) as unknown as ExportRuntime['useExport'],
  };
  const saveRuntime: SaveRuntime = {
    configureProjectStore: vi.fn(),
    getPlatformCapabilities: vi.fn(() => capabilities),
    getPersistenceHealth: vi.fn(() => Promise.resolve(null)),
    saveBlobWithClientFileStrategy: vi.fn(() =>
      Promise.resolve({ strategy: 'anchor-download' as const })),
  };

  return render(
    <TurtleVideo
      appFlavor={capabilities.isIosSafari ? 'apple-safari' : 'standard'}
      previewRuntime={previewRuntime ?? createPreviewRuntime(capabilities)}
      exportRuntime={exportRuntime}
      saveRuntime={saveRuntime}
    />,
  );
}

/** 直近の呼び出し数を基準に「再描画が追加で走ったか」を待つ */
async function expectRedraw(baseline: number) {
  await waitFor(() => {
    expect(renderFrameSpy.mock.calls.length).toBeGreaterThan(baseline);
  });
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  renderFrameSpy.mockClear();
  useOverlayStore.setState({
    watermark: { ...DEFAULT_WATERMARK_OVERLAY },
    endroll: { ...DEFAULT_ENDROLL_OVERLAY },
  });
});

afterEach(() => {
  cleanup();
  useMediaStore.getState().clearAllMedia();
  useAudioStore.getState().clearAllAudio();
  useCaptionStore.getState().resetCaptions();
  useUIStore.getState().resetUI();
  useLogStore.getState().clearLogs();
  useOverlayStore.setState({
    watermark: { ...DEFAULT_WATERMARK_OVERLAY },
    endroll: { ...DEFAULT_ENDROLL_OVERLAY },
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each([
  ['standard', usePreviewEngine, usePreviewSeekController, false],
  ['apple-safari', useAppleSafariPreviewEngine, useAppleSafariPreviewSeekController, true],
] as const)('%s: サイズ調整後も静止画の位置を調整できる', (_flavor, useEngine, useSeek, isIosSafari) => {
  it.each([
    ['none', false],
    ['start', true],
    ['end', true],
  ] as const)('編集する時点 %s・動き%s: 横縦の変更を描画し、確認位置と倍率を保持する', async (endpoint, animated) => {
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
    });
    const image = document.createElement('img');
    Object.defineProperties(image, {
      naturalWidth: { value: 1280 }, naturalHeight: { value: 720 }, complete: { value: true },
    });
    const contexts = new Map<HTMLCanvasElement, CanvasRenderingContext2D>();
    const baseContext = document.createElement('canvas').getContext('2d')!;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (!contexts.has(this)) {
        contexts.set(this, {
          ...baseContext, canvas: this, translate: vi.fn(), scale: vi.fn(), drawImage: vi.fn(),
          strokeRect: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) }),
        } as unknown as CanvasRenderingContext2D);
      }
      return contexts.get(this)!;
    });
    const capture = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,existing');
    const source: MediaItem = {
      id: 'image-position', type: 'image', file: new File(['x'], 'image.png'), url: 'blob:image-position',
      duration: 5, originalDuration: 5, trimStart: 0, trimEnd: 5, scale: 1,
      ...(animated ? { zoomDirection: 'in' as const, zoomStartScale: 1, zoomEndScale: 2.5 } : {}),
      positionX: 0, positionY: 0, volume: 1, isMuted: false, fadeIn: false, fadeOut: false,
      fadeInDuration: 1, fadeOutDuration: 1, isLocked: false, isTransformOpen: true,
    };
    useMediaStore.setState({
      mediaItems: [source], totalDuration: 5, isClipsLocked: false,
      projectPosterMode: 'manual', projectPosterDataUrl: 'data:image/jpeg;base64,existing',
    });
    useUIStore.setState({ currentTime: 2 });
    const capabilities = { ...createCapabilities(), isAndroid: !isIosSafari, isIosSafari };
    const runtime = createPreviewRuntime(capabilities);
    let getMainCanvas = (): HTMLCanvasElement | null => null;
    runtime.usePreviewEngine = (params) => {
      params.mediaElementsRef.current[source.id] = image;
      getMainCanvas = () => params.canvasRef.current;
      return useEngine(params);
    };
    runtime.usePreviewSeekController = useSeek;
    renderApp(runtime);
    // 動いているカードは開始を選んだ状態で開く。サイズは選んだ時点（開始）だけを変える。
    fireEvent.change(screen.getByRole('slider', { name: '拡大率' }), { target: { value: sizeStop(210) } });
    if (endpoint !== 'none') {
      fireEvent.click(screen.getByRole('button', { name: endpoint === 'end' ? '終了（末尾）' : '開始（先頭）' }));
    }
    // 本Canvasの2D contextは最初の描画で作られるため、できるまで待つ
    await waitFor(() => expect(contexts.get(getMainCanvas()!)).toBeDefined());
    const canvas = getMainCanvas()!;
    const context = contexts.get(canvas)!;
    const translate = vi.mocked(context.translate);
    const scale = vi.mocked(context.scale);
    const drawImage = vi.mocked(context.drawImage);
    const expectedScale = (endpoint === 'end' ? 2.5 : 2.1) * Math.min(canvas.width / 1280, canvas.height / 720);
    await waitFor(() => expect(scale).toHaveBeenLastCalledWith(expect.closeTo(expectedScale), expect.closeTo(expectedScale)));
    // 端点選択直後の描画と要素準備タイマーを終えてから、位置変更だけを検証する。
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
    const previewTime = useUIStore.getState().currentTime;
    capture.mockClear();
    for (const [label, value, change] of [
      ['横位置', -6, () => fireEvent.change(screen.getByRole('slider', { name: '横位置' }), { target: { value: '-6' } })],
      ['縦位置', -36, () => {
        const input = screen.getByRole('spinbutton', { name: '縦位置（数値）' });
        fireEvent.focus(input);
        fireEvent.change(input, { target: { value: '-36' } });
        fireEvent.blur(input);
      }],
      ['横位置', -5, () => fireEvent.click(screen.getByRole('button', { name: '横位置を1増やす' }))],
    ] as const) {
      const baseline = drawImage.mock.calls.length;
      change();
      expect(screen.getByRole('spinbutton', { name: `${label}（数値）` })).toHaveValue(value);
      const item = useMediaStore.getState().mediaItems[0];
      const dimensions = useCanvasStore.getState();
      await waitFor(() => expect(drawImage.mock.calls.length).toBeGreaterThan(baseline));
      expect(drawImage).toHaveBeenLastCalledWith(image, expect.any(Number), expect.any(Number), 1280, 720);
      // 動かすときは選んだ時点（開始＝先頭／終了＝末尾）の位置、動かさないときは全体の位置
      const position = resolveMediaPosition(item, endpoint === 'end' ? item.duration : 0);
      expect(translate).toHaveBeenLastCalledWith(
        expect.closeTo(canvas.width / 2 + position.x * canvas.width / dimensions.width),
        expect.closeTo(canvas.height / 2 + position.y * canvas.height / dimensions.height),
      );
      // 動かすときに終了を選んでいれば、開始の位置（positionX/Y）は変えない
      if (endpoint === 'end') expect(item).toMatchObject({ positionX: 0, positionY: 0 });
      expect(scale).toHaveBeenLastCalledWith(expect.closeTo(expectedScale), expect.closeTo(expectedScale));
      expect(useUIStore.getState().currentTime).toBe(previewTime);
      expect(item.zoomStartScale).toBe(2.1);
      expect(item.zoomEndScale).toBe(animated ? 2.5 : 2.1);
      expect(useUIStore.getState().isPlaying).toBe(false);
      expect(capture).not.toHaveBeenCalled();
    }
  });
});

describe.each([
  ['standard', usePreviewEngine, usePreviewSeekController, false],
  ['apple-safari', useAppleSafariPreviewEngine, useAppleSafariPreviewSeekController, true],
] as const)('%s: サイズ調整はプレビュー位置を保つ', (_flavor, useEngine, useSeek, isIosSafari) => {
  it('表示中のカードは現在位置で倍率を描き直し、別カードのサイズ変更だけ対象カードの先頭を確認する', async () => {
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
    });
    const createImageElement = () => {
      const element = document.createElement('img');
      Object.defineProperties(element, {
        naturalWidth: { value: 1280 }, naturalHeight: { value: 720 }, complete: { value: true },
      });
      return element;
    };
    const elements = { 'scale-a': createImageElement(), 'scale-b': createImageElement() };
    const contexts = new Map<HTMLCanvasElement, CanvasRenderingContext2D>();
    const baseContext = document.createElement('canvas').getContext('2d')!;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (!contexts.has(this)) {
        contexts.set(this, {
          ...baseContext, canvas: this, translate: vi.fn(), scale: vi.fn(), drawImage: vi.fn(),
          strokeRect: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) }),
        } as unknown as CanvasRenderingContext2D);
      }
      return contexts.get(this)!;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,existing');
    const createSource = (id: keyof typeof elements, overrides: Partial<MediaItem> = {}): MediaItem => ({
      id, type: 'image', file: new File(['x'], `${id}.png`), url: `blob:${id}`,
      duration: 5, originalDuration: 5, trimStart: 0, trimEnd: 5, scale: 1,
      positionX: 0, positionY: 0, volume: 1, isMuted: false, fadeIn: false, fadeOut: false,
      fadeInDuration: 1, fadeOutDuration: 1, isLocked: false, isTransformOpen: true,
      ...overrides,
    });
    useMediaStore.setState({
      mediaItems: [
        createSource('scale-a'),
        createSource('scale-b'),
      ],
      totalDuration: 10, isClipsLocked: false,
      projectPosterMode: 'manual', projectPosterDataUrl: 'data:image/jpeg;base64,existing',
    });
    const capabilities = { ...createCapabilities(), isAndroid: !isIosSafari, isIosSafari };
    const runtime = createPreviewRuntime(capabilities);
    let getMainCanvas = (): HTMLCanvasElement | null => null;
    runtime.usePreviewEngine = (params) => {
      Object.assign(params.mediaElementsRef.current, elements);
      getMainCanvas = () => params.canvasRef.current;
      return useEngine(params);
    };
    runtime.usePreviewSeekController = useSeek;
    renderApp(runtime);
    // 初回描画は100ms後にマウント時の時刻（0秒）を描くため、それを終えてから
    // 通常のシークバー操作で1枚目の途中（2秒）を表示する。
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
    const seekBar = screen.getByRole('slider', { name: 'プレビュー位置' });
    fireEvent.pointerDown(seekBar);
    fireEvent.change(seekBar, { target: { value: '2' } });
    fireEvent.pointerUp(seekBar);
    await waitFor(() => expect(useUIStore.getState().currentTime).toBe(2));

    const cardA = () => screen.getByTestId('clip-card-scale-a');
    const cardB = () => screen.getByTestId('clip-card-scale-b');
    const canvas = getMainCanvas()!;
    const fit = Math.min(canvas.width / 1280, canvas.height / 720);
    // 本Canvasの2D contextは最初の描画で作られるため、検証時に取り出す。
    const lastScale = () => vi.mocked(contexts.get(canvas)?.scale ?? vi.fn()).mock.lastCall;
    const expectLastScale = (value: number) => waitFor(() => expect(lastScale()).toEqual([
      expect.closeTo(value), expect.closeTo(value),
    ]));

    // 表示中のカード: スライダー・数値入力・黒帯除去のどれでも現在位置（2秒）を保つ。
    fireEvent.change(within(cardA()).getByRole('slider', { name: '拡大率' }), { target: { value: sizeStop(210) } });
    await expectLastScale(2.1 * fit);
    expect(useUIStore.getState().currentTime).toBe(2);
    expect(useMediaStore.getState().mediaItems[0]).toMatchObject({ zoomStartScale: 2.1, zoomEndScale: 2.1 });

    fireEvent.focus(within(cardA()).getByRole('spinbutton', { name: '拡大率（数値）' }));
    fireEvent.click(within(cardA()).getByRole('checkbox', { name: /黒帯除去/ }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(useUIStore.getState().currentTime).toBe(2);
    await expectLastScale(1.025 * fit);

    // 別カード: 調整結果が見えるよう、そのカードの先頭（5秒）を確認する。
    fireEvent.click(screen.getByRole('button', { name: 'すべて開く' }));
    fireEvent.change(within(cardB()).getByRole('slider', { name: '拡大率' }), { target: { value: sizeStop(150) } });
    await waitFor(() => expect(useUIStore.getState().currentTime).toBe(5));
    await expectLastScale(1.5 * fit);

    // 確認中のカードを続けて調整しても、確認位置は動かさない。
    fireEvent.change(within(cardB()).getByRole('slider', { name: '拡大率' }), { target: { value: sizeStop(160) } });
    await expectLastScale(1.6 * fit);
    expect(useUIStore.getState().currentTime).toBe(5);
    expect(useUIStore.getState().isPlaying).toBe(false);
  });
});

describe('ズーム端点確認中は背景撮影が動画の表示位置を変えない', () => {
  it.each([
    ['auto', 1.025],
    ['manual', 1.4],
  ] as const)('ポスター%s: トリム後の終了倍率を保ち、確認解除後に撮影を再開する', async (posterMode, startScale) => {
    // 「サイズ・位置・動き」を開くとミニプレビューが出る
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
    });
    const video = document.createElement('video');
    let readyState = 1;
    Object.defineProperties(video, {
      readyState: { get: () => readyState }, seeking: { value: false }, paused: { value: true },
      videoWidth: { value: 1280 }, videoHeight: { value: 720 },
    });
    const scale = vi.fn();
    const drawnSourceTimes: number[] = [];
    const baseContext = document.createElement('canvas').getContext('2d')!;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return {
        ...baseContext, canvas: this, scale,
        drawImage: (source: CanvasImageSource) => { if (source === video) drawnSourceTimes.push(video.currentTime); },
        getImageData: () => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) }),
      } as unknown as CanvasRenderingContext2D;
    });
    const capture = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,updated');
    const titleCaptureTarget = vi.spyOn(titleOpeningFrameUtils, 'resolveTitleMiniPreviewCaptureTarget');
    const source: MediaItem = {
      id: 'trim-zoom', type: 'video', file: new File(['x'], 'trim.mp4'), url: 'blob:trim',
      duration: 15.04, originalDuration: 15.04, trimStart: 0, trimEnd: 15.04,
      scale: startScale, zoomStartScale: startScale, zoomEndScale: 1.2, zoomDirection: startScale < 1.2 ? 'in' : 'out',
      positionX: 0, positionY: 0, volume: 1, isMuted: false,
      fadeIn: false, fadeOut: false, fadeInDuration: 1, fadeOutDuration: 1,
      isLocked: false, isTransformOpen: false,
    };
    useMediaStore.setState({
      mediaItems: [source], totalDuration: source.duration, isClipsLocked: false,
      projectPosterMode: posterMode, projectPosterDataUrl: 'data:image/jpeg;base64,existing',
    });
    const runtime = createPreviewRuntime(createCapabilities());
    runtime.usePreviewEngine = (params) => {
      params.mediaElementsRef.current[source.id] = video;
      return usePreviewEngine(params);
    };
    runtime.usePreviewSeekController = usePreviewSeekController;
    renderApp(runtime);
    act(() => {
      useMediaStore.getState().updateVideoTrim(source.id, 'start', 2.5);
      useMediaStore.getState().updateVideoTrim(source.id, 'end', 9.1);
    });
    // 背景撮影が先頭へシークしてデコードを待っている途中で端点確認を始める。
    await waitFor(() => {
      expect(video.currentTime).toBeGreaterThan(2.5);
      expect(video.currentTime).toBeLessThan(3);
    });
    readyState = 4;
    fireEvent.click(screen.getByRole('button', { name: 'サイズ・位置・動き' }));
    fireEvent.click(screen.getByRole('button', { name: '終了（末尾）' }));
    fireEvent.change(screen.getByRole('slider', { name: '拡大率' }), { target: { value: sizeStop(126) } });
    titleCaptureTarget.mockClear();
    await waitFor(() => expect(scale).toHaveBeenLastCalledWith(1.26, 1.26));
    expect(video.currentTime).toBeCloseTo(9.099);
    expect(useMediaStore.getState().mediaItems[0].duration).toBeCloseTo(6.6);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1000)); });
    expect(video.currentTime).toBeCloseTo(9.099);
    expect(drawnSourceTimes[drawnSourceTimes.length - 1]).toBeCloseTo(9.099);
    expect(scale).toHaveBeenLastCalledWith(1.26, 1.26);
    expect(useUIStore.getState().currentTime).toBeCloseTo(6.599);
    expect(capture).not.toHaveBeenCalled();
    expect(titleCaptureTarget).not.toHaveBeenCalled();

    // 同じ端点の再調整と先頭確認も背景撮影へ譲らない。
    fireEvent.change(screen.getByRole('slider', { name: '拡大率' }), { target: { value: sizeStop(131) } });
    expect(scale).toHaveBeenLastCalledWith(expect.closeTo(1.31), expect.closeTo(1.31));
    fireEvent.click(screen.getByRole('button', { name: '開始（先頭）' }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    expect(video.currentTime).toBe(2.5);
    expect(scale).toHaveBeenLastCalledWith(startScale, startScale);
    expect(capture).not.toHaveBeenCalled();

    fireEvent.pointerDown(screen.getByRole('slider', { name: 'プレビュー位置' }), { pointerType: 'mouse' });
    fireEvent.pointerUp(screen.getByRole('slider', { name: 'プレビュー位置' }), { pointerType: 'mouse' });
    if (posterMode === 'auto') {
      await waitFor(() => expect(capture).toHaveBeenCalled());
      expect(useMediaStore.getState().projectPosterDataUrl).toBe('data:image/jpeg;base64,updated');
    } else {
      await waitFor(() => expect(titleCaptureTarget).toHaveBeenCalled());
      expect(useMediaStore.getState().projectPosterDataUrl).toBe('data:image/jpeg;base64,existing');
    }
  });
});

describe('背景撮影中のシークは撮影完了後も保たれる', () => {
  it.each(['auto', 'manual'] as const)('ポスター%s: 撮影開始時の時刻へ表示や再生位置を戻さない', async (posterMode) => {
    const video = document.createElement('video');
    let readyState = 1;
    Object.defineProperties(video, {
      readyState: { get: () => readyState }, seeking: { value: false }, paused: { value: true },
      videoWidth: { value: 1280 }, videoHeight: { value: 720 },
    });
    const drawnSourceTimes: number[] = [];
    const baseContext = document.createElement('canvas').getContext('2d')!;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return {
        ...baseContext, canvas: this, scale: vi.fn(),
        drawImage: (source: CanvasImageSource) => { if (source === video) drawnSourceTimes.push(video.currentTime); },
        getImageData: () => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) }),
      } as unknown as CanvasRenderingContext2D;
    });
    const capture = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,updated');
    const titleCaptureTarget = vi.spyOn(titleOpeningFrameUtils, 'resolveTitleMiniPreviewCaptureTarget');
    const source: MediaItem = {
      id: 'capture-seek', type: 'video', file: new File(['x'], 'seek.mp4'), url: 'blob:seek',
      duration: 10, originalDuration: 10, trimStart: 0, trimEnd: 10, scale: 1,
      positionX: 0, positionY: 0, volume: 1, isMuted: false,
      fadeIn: false, fadeOut: false, fadeInDuration: 1, fadeOutDuration: 1,
      isLocked: false, isTransformOpen: false,
    };
    useMediaStore.setState({
      mediaItems: [source], totalDuration: source.duration, isClipsLocked: false,
      projectPosterMode: posterMode, projectPosterDataUrl: 'data:image/jpeg;base64,existing',
    });
    const runtime = createPreviewRuntime(createCapabilities());
    runtime.usePreviewEngine = (params) => {
      params.mediaElementsRef.current[source.id] = video;
      return usePreviewEngine(params);
    };
    runtime.usePreviewSeekController = usePreviewSeekController;
    renderApp(runtime);

    // 背景撮影が先頭付近へシークしてデコードを待っている途中で、通常のシークをする。
    await waitFor(() => expect(video.currentTime).toBeGreaterThan(0));
    await waitFor(() => expect(video.currentTime).toBeLessThan(1));
    const seekBar = screen.getByRole('slider', { name: 'プレビュー位置' });
    fireEvent.pointerDown(seekBar, { pointerType: 'mouse' });
    fireEvent.change(seekBar, { target: { value: '5' } });
    fireEvent.pointerUp(seekBar, { pointerType: 'mouse' });
    await waitFor(() => expect(useUIStore.getState().currentTime).toBe(5));

    readyState = 4;
    if (posterMode === 'auto') {
      await waitFor(() => expect(capture).toHaveBeenCalled());
    }
    await waitFor(() => expect(titleCaptureTarget).toHaveBeenCalled(), { timeout: 4000 });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });

    expect(useUIStore.getState().currentTime).toBe(5);
    expect(drawnSourceTimes[drawnSourceTimes.length - 1]).toBeCloseTo(5);

    // 停止中の再描画（現在位置の ref を使う）も、シーク後の位置を描く。
    act(() => { useMediaStore.getState().updatePosition(source.id, 'x', 10); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    expect(drawnSourceTimes[drawnSourceTimes.length - 1]).toBeCloseTo(5);
    expect(useUIStore.getState().currentTime).toBe(5);
  }, 10000);
});

describe('動画の途中でサイズを変えても撮影時刻の絵を見せない', () => {
  it.each(['auto', 'manual'] as const)('ポスター%s: 本プレビューとミニビューは表示位置の絵だけを描く', async (posterMode) => {
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe() { this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
      disconnect() {}
    });
    // 実ブラウザと同じく、currentTime の変更後に seeked を送る。
    const video = document.createElement('video');
    let sourceTime = 0;
    Object.defineProperties(video, {
      readyState: { value: 4 }, seeking: { value: false }, paused: { value: true },
      videoWidth: { value: 1280 }, videoHeight: { value: 720 },
      currentTime: {
        get: () => sourceTime,
        set: (value: number) => {
          sourceTime = value;
          setTimeout(() => {
            video.dispatchEvent(new Event('seeked'));
            document.querySelectorAll('video').forEach((element) => element.dispatchEvent(new Event('seeked')));
          }, 5);
        },
      },
    });
    let mainCanvas: HTMLCanvasElement | null = null;
    let renderingTime: number | null = null;
    const mainDraws: Array<{ time: number | null; source: number }> = [];
    const miniDraws: number[] = [];
    const baseContext = document.createElement('canvas').getContext('2d')!;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const canvas = this;
      return {
        ...baseContext, canvas, scale: vi.fn(), translate: vi.fn(), strokeRect: vi.fn(),
        drawImage: (drawn: CanvasImageSource) => {
          if (drawn !== video) return;
          if (canvas === mainCanvas) mainDraws.push({ time: renderingTime, source: video.currentTime });
          else if (canvas.closest('[id^="clip-transform-settings-"]')) miniDraws.push(video.currentTime);
        },
        getImageData: () => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) }),
      } as unknown as CanvasRenderingContext2D;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,updated');
    const titleCaptureTarget = vi.spyOn(titleOpeningFrameUtils, 'resolveTitleMiniPreviewCaptureTarget');
    const source: MediaItem = {
      id: 'scale-video', type: 'video', file: new File(['x'], 'scale.mp4'), url: 'blob:scale-video',
      duration: 10, originalDuration: 10, trimStart: 0, trimEnd: 10, scale: 1,
      positionX: 0, positionY: 0, volume: 1, isMuted: false,
      fadeIn: false, fadeOut: false, fadeInDuration: 1, fadeOutDuration: 1,
      isLocked: false, isTransformOpen: true,
    };
    useMediaStore.setState({
      mediaItems: [source], totalDuration: source.duration, isClipsLocked: false,
      projectPosterMode: posterMode, projectPosterDataUrl: 'data:image/jpeg;base64,existing',
    });
    const runtime = createPreviewRuntime(createCapabilities());
    runtime.usePreviewEngine = (params) => {
      params.mediaElementsRef.current[source.id] = video;
      mainCanvas = params.canvasRef.current;
      const engine = usePreviewEngine(params);
      const engineRenderFrame = engine.renderFrame;
      // 描画中の表示時刻を控える（関数の同一性は engine の renderFrame に合わせる）。
      const renderFrame = useCallback((time: number, ...rest: [boolean?, boolean?]) => {
        const previous = renderingTime;
        renderingTime = time;
        try { return engineRenderFrame(time, ...rest); } finally { renderingTime = previous; }
      }, [engineRenderFrame]);
      return useMemo(() => ({ ...engine, renderFrame }), [engine, renderFrame]);
    };
    runtime.usePreviewSeekController = usePreviewSeekController;
    renderApp(runtime);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
    const seekBar = screen.getByRole('slider', { name: 'プレビュー位置' });
    fireEvent.pointerDown(seekBar, { pointerType: 'mouse' });
    fireEvent.change(seekBar, { target: { value: '5' } });
    fireEvent.pointerUp(seekBar, { pointerType: 'mouse' });
    // 初回の背景撮影も終えて、表示位置の5秒に落ち着くまで待つ。
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 800)); });
    expect(sourceTime).toBeCloseTo(5);

    mainDraws.length = 0;
    miniDraws.length = 0;
    titleCaptureTarget.mockClear();
    fireEvent.change(screen.getByRole('slider', { name: '拡大率' }), { target: { value: sizeStop(150) } });
    await waitFor(() => expect(titleCaptureTarget).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });

    expect(useUIStore.getState().currentTime).toBe(5);
    expect(sourceTime).toBeCloseTo(5);
    // 本プレビューは各描画時刻どおりの video を描く（撮影時刻の絵を5秒として描かない）。
    // engine 内部の描き直し（seeked など）は時刻を控えられないため、表示位置の5秒と比べる。
    expect(mainDraws.filter((draw) => Math.abs(draw.source - (draw.time ?? 5)) > 0.05)).toEqual([]);
    expect(mainDraws.some((draw) => draw.time === 5)).toBe(true);
    // ミニビューも5秒の絵だけを描く。
    expect(miniDraws.length).toBeGreaterThan(0);
    expect(miniDraws.filter((time) => Math.abs(time - 5) > 0.05)).toEqual([]);
  }, 10000);
});

describe('ロゴ設定の変更は停止中のプレビューへ即時反映される', () => {
  it('ウォーターマークの位置・倍率・透過度の変更で再描画する', async () => {
    renderApp();
    await waitFor(() => expect(renderFrameSpy).toHaveBeenCalled());

    for (const updates of [
      { positionX: 20 },
      { size: 1.8 },
      { opacity: 0.4 },
      { rotation: 45 },
      { mask: 'circle' as const },
      { feather: 12 },
    ]) {
      const baseline = renderFrameSpy.mock.calls.length;
      act(() => {
        useOverlayStore.getState().updateWatermark(updates);
      });
      await expectRedraw(baseline);
    }
  });

  it('エンドロールの長さ・背景色・ロゴ調整の変更で再描画する', async () => {
    renderApp();
    await waitFor(() => expect(renderFrameSpy).toHaveBeenCalled());

    for (const updates of [
      { durationSec: 8 },
      { backgroundMode: 'white' as const },
      { backgroundColor: '#123456' },
      { positionY: 30 },
      { size: 0.6 },
      { fadeIn: true },
    ]) {
      const baseline = renderFrameSpy.mock.calls.length;
      act(() => {
        useOverlayStore.getState().updateEndroll(updates);
      });
      await expectRedraw(baseline);
    }
  });

  it('表示/非表示の切替でも再描画する', async () => {
    renderApp();
    await waitFor(() => expect(renderFrameSpy).toHaveBeenCalled());

    const baselineWatermark = renderFrameSpy.mock.calls.length;
    act(() => {
      useOverlayStore.getState().updateWatermark({ enabled: false });
    });
    await expectRedraw(baselineWatermark);

    const baselineEndroll = renderFrameSpy.mock.calls.length;
    act(() => {
      useOverlayStore.getState().updateEndroll({ enabled: true });
    });
    await expectRedraw(baselineEndroll);
  });
});

/**
 * 自動サムネイルのキャプチャがプレビューへ漏れないこと。
 *
 * 自動サムネは「先頭付近を描いて撮り、元の位置へ描き戻す」方式。
 * 描いた後に await を挟むとブラウザがその中間フレームを描画してしまい、
 * 拡大縮小などの調整中に別の時刻の映像が一瞬見える（チラつき）。
 *
 * ここでは「**最後に描かれたのが必ず表示中の位置**」であることを固定する。
 * これが保たれていれば、撮影用フレームは画面に出ない。
 */
describe('自動サムネイルのキャプチャはプレビューへ漏れない', () => {
  const clipsDuration = 4;

  /** 自動サムネの撮影時刻（先頭付近 0.2 秒）か */
  const isPosterCaptureTime = (time: unknown) =>
    typeof time === 'number' && time > 0 && time < 1;

  /**
   * 撮影用フレームを描いたあと、**同じ同期ブロック内で表示位置へ描き戻しているか**。
   *
   * renderFrame(撮影時刻) の直後が renderFrame(別の時刻) になっていれば、
   * ブラウザが描画する前に上書きされるので画面には出ない。
   * 撮影時刻が「呼び出し列の末尾」または「撮影時刻が連続」で終わっていると、
   * その時点でブラウザに描かれてチラつく。
   */
  const everLeftCaptureFrameVisible = () => {
    const times = renderFrameSpy.mock.calls.map(
      (call) => (call as unknown as [number?])[0],
    );
    return times.some((time, index) => {
      if (!isPosterCaptureTime(time)) return false;
      const next = times[index + 1];
      // 直後に別時刻へ描き戻していなければ、その撮影フレームが見えてしまう
      return next === undefined || isPosterCaptureTime(next);
    });
  };

  it('エンドロール位置のまま調整しても撮影用フレームを見せない', async () => {
    useMediaStore.setState({
      mediaItems: [
        {
          id: 'clip-1',
          type: 'image',
          file: new File(['x'], 'a.png', { type: 'image/png' }),
          url: 'blob:a',
          duration: clipsDuration,
          trimStart: 0,
          trimEnd: clipsDuration,
          volume: 1,
          isMuted: false,
          fadeIn: false,
          fadeOut: false,
          fadeInDuration: 1,
          fadeOutDuration: 1,
          scale: 1,
          positionX: 50,
          positionY: 50,
          rotation: 0,
          blur: 0,
        } as unknown as MediaItem,
      ],
      totalDuration: clipsDuration,
    } as never);
    useOverlayStore.setState({
      watermark: { ...DEFAULT_WATERMARK_OVERLAY },
      endroll: {
        ...DEFAULT_ENDROLL_OVERLAY,
        enabled: true,
        url: 'blob:endroll-logo',
        durationSec: 5,
      },
    });

    renderApp();
    await waitFor(() => expect(renderFrameSpy).toHaveBeenCalled());

    // プレビューをエンドロール区間へ移す（4秒クリップ + 5秒エンドロール → 6秒はエンドロール内）
    act(() => {
      useUIStore.getState().setCurrentTime(6);
    });
    await waitFor(() => expect(useUIStore.getState().currentTime).toBe(6));

    renderFrameSpy.mockClear();

    // ここでカードのサイズを変える（自動サムネの contentKey が変わる操作）
    act(() => {
      const target = useMediaStore.getState().mediaItems[0];
      useMediaStore.getState().updateScale(target.id, 1.6);
    });

    // 自動サムネのキャプチャ遅延を十分に過ぎるまで待つ
    await new Promise((resolve) => setTimeout(resolve, 600));

    // 撮影用に先頭付近を描くこと自体はあってよい。重要なのは、その直後に
    // 必ず表示中の位置へ描き戻していること（＝画面には出ない）。
    expect(everLeftCaptureFrameVisible()).toBe(false);
  });

  it('本編位置で拡大率を変えても撮影用フレームを見せない', async () => {
    useMediaStore.setState({
      mediaItems: [
        {
          id: 'clip-1',
          type: 'image',
          file: new File(['x'], 'a.png', { type: 'image/png' }),
          url: 'blob:a',
          duration: clipsDuration,
          trimStart: 0,
          trimEnd: clipsDuration,
          volume: 1,
          isMuted: false,
          fadeIn: false,
          fadeOut: false,
          fadeInDuration: 1,
          fadeOutDuration: 1,
          scale: 1,
          positionX: 50,
          positionY: 50,
          rotation: 0,
          blur: 0,
        } as unknown as MediaItem,
      ],
      totalDuration: clipsDuration,
    } as never);

    renderApp();
    await waitFor(() => expect(renderFrameSpy).toHaveBeenCalled());

    // 本編の途中（先頭付近ではない位置）を表示中にする
    act(() => {
      useUIStore.getState().setCurrentTime(3);
    });
    await waitFor(() => expect(useUIStore.getState().currentTime).toBe(3));

    renderFrameSpy.mockClear();

    act(() => {
      const target = useMediaStore.getState().mediaItems[0];
      useMediaStore.getState().updateScale(target.id, 2.5);
    });

    await new Promise((resolve) => setTimeout(resolve, 600));

    // 先頭(0.2秒付近)を描いたまま次の描画へ進むとチラつく
    expect(everLeftCaptureFrameVisible()).toBe(false);
  });
});

describe.each([
  ['standard', usePreviewEngine, usePreviewSeekController, false],
  ['apple-safari', useAppleSafariPreviewEngine, useAppleSafariPreviewSeekController, true],
] as const)('%s: 位置の移動（パン）を端点確認で描画する', (_flavor, useEngine, useSeek, isIosSafari) => {
  it('終了・開始の確認でその位置へ描き、終了位置の変更も末尾で描き直す（ズームと同時）', async () => {
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
    });
    const image = document.createElement('img');
    Object.defineProperties(image, {
      naturalWidth: { value: 1280 }, naturalHeight: { value: 720 }, complete: { value: true },
    });
    const contexts = new Map<HTMLCanvasElement, CanvasRenderingContext2D>();
    const baseContext = document.createElement('canvas').getContext('2d')!;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (!contexts.has(this)) {
        contexts.set(this, {
          ...baseContext, canvas: this, translate: vi.fn(), scale: vi.fn(), drawImage: vi.fn(),
          strokeRect: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) }),
        } as unknown as CanvasRenderingContext2D);
      }
      return contexts.get(this)!;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,existing');
    const source: MediaItem = {
      id: 'image-pan', type: 'image', file: new File(['x'], 'image.png'), url: 'blob:image-pan',
      duration: 5, originalDuration: 5, trimStart: 0, trimEnd: 5, scale: 1,
      zoomDirection: 'in', zoomStartScale: 1, zoomEndScale: 2,
      positionX: 0, positionY: 0, panEndPositionX: 256, panEndPositionY: -144,
      volume: 1, isMuted: false, fadeIn: false, fadeOut: false,
      fadeInDuration: 1, fadeOutDuration: 1, isLocked: false, isTransformOpen: false,
    };
    useMediaStore.setState({
      mediaItems: [source], totalDuration: 5, isClipsLocked: false,
      projectPosterMode: 'manual', projectPosterDataUrl: 'data:image/jpeg;base64,existing',
    });
    useUIStore.setState({ currentTime: 2 });
    const capabilities = { ...createCapabilities(), isAndroid: !isIosSafari, isIosSafari };
    const runtime = createPreviewRuntime(capabilities);
    let getMainCanvas = (): HTMLCanvasElement | null => null;
    runtime.usePreviewEngine = (params) => {
      params.mediaElementsRef.current[source.id] = image;
      getMainCanvas = () => params.canvasRef.current;
      return useEngine(params);
    };
    runtime.usePreviewSeekController = useSeek;
    renderApp(runtime);
    fireEvent.click(screen.getByRole('button', { name: 'サイズ・位置・動き' }));
    const dims = useCanvasStore.getState();
    const expectAt = async (x: number, y: number, zoom: number) => {
      await waitFor(() => {
        const canvas = getMainCanvas()!;
        const context = contexts.get(canvas);
        expect(context).toBeDefined();
        const translate = vi.mocked(context!.translate);
        const scale = vi.mocked(context!.scale);
        const fit = Math.min(canvas.width / 1280, canvas.height / 720);
        expect(translate).toHaveBeenLastCalledWith(
          expect.closeTo(canvas.width / 2 + x * canvas.width / dims.width),
          expect.closeTo(canvas.height / 2 + y * canvas.height / dims.height),
        );
        expect(scale).toHaveBeenLastCalledWith(expect.closeTo(zoom * fit), expect.closeTo(zoom * fit));
      });
    };

    fireEvent.click(screen.getByRole('button', { name: '終了（末尾）' }));
    await expectAt(256, -144, 2);
    fireEvent.click(screen.getByRole('button', { name: '開始（先頭）' }));
    await expectAt(0, 0, 1);

    // 終了を選び直し、横を 30%（= 384px）へ。末尾を確認しながら描き直す
    fireEvent.click(screen.getByRole('button', { name: '終了（末尾）' }));
    fireEvent.change(screen.getByRole('slider', { name: '横位置' }), { target: { value: '30' } });
    expect(useMediaStore.getState().mediaItems[0]).toMatchObject({ panEndPositionX: dims.width * 0.3, panEndPositionY: -144 });
    await expectAt(dims.width * 0.3, -144, 2);
    expect(useUIStore.getState().isPlaying).toBe(false);
  });
});

describe.each([
  ['standard', usePreviewEngine, usePreviewSeekController, false],
  ['apple-safari', useAppleSafariPreviewEngine, useAppleSafariPreviewSeekController, true],
] as const)('%s: 縦横個別のサイズを本プレビューへ描く', (_flavor, useEngine, useSeek, isIosSafari) => {
  it('画面の横・縦の倍率を回転より前に掛け、縦横比そのままの時点では余分な倍率を掛けない', async () => {
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
    });
    const image = document.createElement('img');
    Object.defineProperties(image, {
      naturalWidth: { value: 1280 }, naturalHeight: { value: 720 }, complete: { value: true },
    });
    const ops: string[] = [];
    let mainCanvasRef: { current: HTMLCanvasElement | null } | null = null;
    const contexts = new Map<HTMLCanvasElement, CanvasRenderingContext2D>();
    const baseContext = document.createElement('canvas').getContext('2d')!;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (!contexts.has(this)) {
        // アロー関数は this をそのまま使える（本プレビューの canvas だけを記録する）
        const isMain = () => this === mainCanvasRef?.current;
        contexts.set(this, {
          ...baseContext, canvas: this, strokeRect: vi.fn(),
          translate: vi.fn(() => { if (isMain()) ops.push('translate'); }),
          rotate: vi.fn((angle: number) => { if (isMain()) ops.push(`rotate:${angle.toFixed(3)}`); }),
          scale: vi.fn((x: number, y: number) => { if (isMain()) ops.push(`scale:${x.toFixed(4)},${y.toFixed(4)}`); }),
          drawImage: vi.fn((source: unknown) => { if (isMain() && source === image) ops.push('draw'); }),
          getImageData: () => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) }),
        } as unknown as CanvasRenderingContext2D);
      }
      return contexts.get(this)!;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,existing');
    // 開始 100%（縦横比そのまま）→ 終了 サイズ 200%・横 ×1.5（画面上 300%×200%）。90° 回転
    const source: MediaItem = {
      id: 'image-stretch', type: 'image', file: new File(['x'], 'image.png'), url: 'blob:image-stretch',
      duration: 5, originalDuration: 5, trimStart: 0, trimEnd: 5, scale: 1,
      zoomDirection: 'in', zoomStartScale: 1, zoomEndScale: 2,
      stretchEndX: 1.5, stretchEndY: 1, rotation: 90,
      positionX: 0, positionY: 0,
      volume: 1, isMuted: false, fadeIn: false, fadeOut: false,
      fadeInDuration: 1, fadeOutDuration: 1, isLocked: false, isTransformOpen: false,
    };
    useMediaStore.setState({
      mediaItems: [source], totalDuration: 5, isClipsLocked: false,
      projectPosterMode: 'manual', projectPosterDataUrl: 'data:image/jpeg;base64,existing',
    });
    useUIStore.setState({ currentTime: 2 });
    const capabilities = { ...createCapabilities(), isAndroid: !isIosSafari, isIosSafari };
    const runtime = createPreviewRuntime(capabilities);
    runtime.usePreviewEngine = (params) => {
      params.mediaElementsRef.current[source.id] = image;
      mainCanvasRef = params.canvasRef;
      return useEngine(params);
    };
    runtime.usePreviewSeekController = useSeek;
    renderApp(runtime);
    fireEvent.click(screen.getByRole('button', { name: 'サイズ・位置・動き' }));
    /** 最後に素材を描いたときの、位置合わせ（translate）から描画までの変形 */
    const lastDrawTransform = () => {
      const drawIndex = ops.lastIndexOf('draw');
      const translateIndex = ops.lastIndexOf('translate', drawIndex);
      return drawIndex < 0 || translateIndex < 0 ? [] : ops.slice(translateIndex + 1, drawIndex);
    };
    const expectTransform = async (stretch: [number, number] | null, zoom: number) => {
      await waitFor(() => {
        const canvas = mainCanvasRef!.current!;
        // 90° 回転なので fit は回転後の寸法（720×1280）で求める
        const fit = Math.min(canvas.width / 720, canvas.height / 1280);
        const uniform = `scale:${(zoom * fit).toFixed(4)},${(zoom * fit).toFixed(4)}`;
        expect(lastDrawTransform()).toEqual([
          ...(stretch ? [`scale:${stretch[0].toFixed(4)},${stretch[1].toFixed(4)}`] : []),
          `rotate:${(Math.PI / 2).toFixed(3)}`,
          uniform,
        ]);
      });
    };

    fireEvent.click(screen.getByRole('button', { name: '終了（末尾）' }));
    await expectTransform([1.5, 1], 2);
    fireEvent.click(screen.getByRole('button', { name: '開始（先頭）' }));
    await expectTransform(null, 1);

    // 開始の縦を 50% へ（縦横比の固定は外れている）。先頭を確認しながら描き直す
    fireEvent.change(screen.getByRole('spinbutton', { name: '縦の拡大率（数値）' }), { target: { value: '50' } });
    fireEvent.blur(screen.getByRole('spinbutton', { name: '縦の拡大率（数値）' }));
    expect(useMediaStore.getState().mediaItems[0]).toMatchObject({ stretchY: 0.5, stretchEndX: 1.5, stretchEndY: 1 });
    await expectTransform([1, 0.5], 1);
    expect(useUIStore.getState().isPlaying).toBe(false);
  });
});

describe.each([
  ['standard', usePreviewEngine, usePreviewSeekController, false],
  ['apple-safari', useAppleSafariPreviewEngine, useAppleSafariPreviewSeekController, true],
] as const)('%s: 動画の末尾確認で移動の終了位置を変えても前の絵を重ねない', (_flavor, useEngine, useSeek, isIosSafari) => {
  it('末尾の前フレーム保持中でも、描き直しは黒で塗ってから描く', async () => {
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
    });
    // 末尾付近で停止している動画（末尾の前フレーム保持＝shouldHoldVideoFrameAtClipEnd が働く状態）
    const video = document.createElement('video');
    let videoTime = 4.999;
    Object.defineProperties(video, {
      readyState: { get: () => 4 },
      videoWidth: { value: 1280 },
      videoHeight: { value: 720 },
      seeking: { get: () => false },
      ended: { get: () => false },
      paused: { get: () => true },
      duration: { value: 5 },
      currentTime: { get: () => videoTime, set: (value: number) => { videoTime = value; } },
    });
    const ops: string[] = [];
    let mainCanvasRef: { current: HTMLCanvasElement | null } | null = null;
    const contexts = new Map<HTMLCanvasElement, CanvasRenderingContext2D>();
    const baseContext = document.createElement('canvas').getContext('2d')!;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (!contexts.has(this)) {
        const canvas = this;
        contexts.set(this, {
          ...baseContext, canvas, translate: vi.fn(), scale: vi.fn(), strokeRect: vi.fn(),
          // 本プレビューの canvas だけを見る（フェード用スナップショット canvas への複製は除外）
          fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
            if (canvas === mainCanvasRef?.current && x === 0 && y === 0 && w === canvas.width && h === canvas.height) ops.push('clear');
          }),
          drawImage: vi.fn((source: unknown) => {
            if (canvas === mainCanvasRef?.current && source === video) ops.push('draw');
          }),
          getImageData: () => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) }),
        } as unknown as CanvasRenderingContext2D);
      }
      return contexts.get(this)!;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,existing');
    const source: MediaItem = {
      id: 'video-pan', type: 'video', file: new File(['x'], 'clip.mp4', { type: 'video/mp4' }), url: 'blob:video-pan',
      duration: 5, originalDuration: 5, trimStart: 0, trimEnd: 5, scale: 1,
      positionX: 0, positionY: 0, panEndPositionX: 256, panEndPositionY: 0,
      volume: 1, isMuted: false, fadeIn: false, fadeOut: false,
      fadeInDuration: 1, fadeOutDuration: 1, isLocked: false, isTransformOpen: false,
    };
    useMediaStore.setState({
      mediaItems: [source], totalDuration: 5, isClipsLocked: false,
      projectPosterMode: 'manual', projectPosterDataUrl: 'data:image/jpeg;base64,existing',
    });
    useUIStore.setState({ currentTime: 2 });
    const capabilities = { ...createCapabilities(), isAndroid: !isIosSafari, isIosSafari };
    const runtime = createPreviewRuntime(capabilities);
    runtime.usePreviewEngine = (params) => {
      params.mediaElementsRef.current[source.id] = video;
      mainCanvasRef = params.canvasRef;
      return useEngine(params);
    };
    runtime.usePreviewSeekController = useSeek;
    renderApp(runtime);
    fireEvent.click(screen.getByRole('button', { name: 'サイズ・位置・動き' }));
    fireEvent.click(screen.getByRole('button', { name: '終了（末尾）' }));
    await waitFor(() => expect(ops).toContain('draw'));

    for (const value of ['35', '50', '20']) {
      ops.length = 0;
      fireEvent.change(screen.getByRole('slider', { name: '横位置' }), { target: { value } });
      await waitFor(() => expect(ops).toContain('draw'));
      // 描くたびに直前で黒クリアしている（クリアなしで描くと前の位置の絵が残る）
      ops.forEach((op, i) => {
        if (op === 'draw') expect(ops[i - 1]).toBe('clear');
      });
    }
    expect(useUIStore.getState().isPlaying).toBe(false);
  });
});

describe.each([
  ['standard', usePreviewEngine, usePreviewSeekController, false],
  ['apple-safari', useAppleSafariPreviewEngine, useAppleSafariPreviewSeekController, true],
] as const)('%s: 書き出し寸法で描いたキャプチャは、寸法も構図も書き出す動画・プレビューと揃う', (_flavor, useEngine, useSeek, isIosSafari) => {
  it.each([
    // [出力の形, 出力品質, 素材, プレビュー, 書き出し（＝保存画像）]
    ['landscape', 'auto', [1920, 1080], [1280, 720], [1920, 1080]],
    ['landscape', 'hd', [1920, 1080], [1280, 720], [1280, 720]],
    ['portrait', 'fhd', [1080, 1920], [720, 1280], [1080, 1920]],
    // 21:9 は偶数丸めでプレビューと書き出しの縦横比もわずかに違う（1280×550 と 1920×824）
    ['auto', 'fhd', [2560, 1080], [1280, 550], [1920, 824]],
  ] as const)('%s / %s / 素材 %j', async (aspectRatio, quality, sourceSize, previewSize, exportSize) => {
    const image = document.createElement('img');
    Object.defineProperties(image, {
      naturalWidth: { value: sourceSize[0] }, naturalHeight: { value: sourceSize[1] }, complete: { value: true },
    });
    const contexts = new Map<HTMLCanvasElement, CanvasRenderingContext2D>();
    const baseContext = document.createElement('canvas').getContext('2d')!;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (!contexts.has(this)) {
        contexts.set(this, {
          ...baseContext, canvas: this, drawImage: vi.fn(), translate: vi.fn(),
          getImageData: () => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) }),
        } as unknown as CanvasRenderingContext2D);
      }
      return contexts.get(this)!;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,existing');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const saved: Array<{ size: number[]; drewSource: boolean; center: number[] }> = [];
    /** 素材の中心を置いた位置（画面に対する割合） */
    const mediaCenter = (target: HTMLCanvasElement) => {
      const calls = vi.mocked(contexts.get(target)!.translate).mock.calls;
      const [x, y] = calls[calls.length - 1];
      return [x / target.width, y / target.height];
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback) {
      saved.push({
        size: [this.width, this.height],
        // 表示中の絵の引き伸ばしだけでなく、素材をこの寸法で描き直していること
        drewSource: vi.mocked(contexts.get(this)!.drawImage).mock.calls.some((call) => call[0] === image),
        center: mediaCenter(this),
      });
      callback(new Blob(['png'], { type: 'image/png' }));
    });
    const source: MediaItem = {
      id: 'capture-source', type: 'image', file: new File(['x'], 'image.png'), url: 'blob:capture-source',
      sourceWidth: sourceSize[0], sourceHeight: sourceSize[1],
      duration: 5, originalDuration: 5, trimStart: 0, trimEnd: 5, scale: 1,
      // プレビューで右へ 10%・上へ 20% 動かしたカード
      positionX: previewSize[0] * 0.1, positionY: previewSize[1] * -0.2,
      volume: 1, isMuted: false, fadeIn: false, fadeOut: false,
      fadeInDuration: 1, fadeOutDuration: 1, isLocked: false, isTransformOpen: false,
    };
    useMediaStore.setState({
      mediaItems: [source], totalDuration: 5, isClipsLocked: false,
      projectPosterMode: 'manual', projectPosterDataUrl: 'data:image/jpeg;base64,existing',
    });
    useUIStore.setState({ currentTime: 2 });
    useCanvasStore.getState().setExportQuality(quality);
    useCanvasStore.getState().setAspectRatio(aspectRatio);
    try {
      const runtime = createPreviewRuntime({ ...createCapabilities(), isAndroid: !isIosSafari, isIosSafari });
      let getMainCanvas = (): HTMLCanvasElement | null => null;
      runtime.usePreviewEngine = (params) => {
        params.mediaElementsRef.current[source.id] = image;
        getMainCanvas = () => params.canvasRef.current;
        return useEngine(params);
      };
      runtime.usePreviewSeekController = useSeek;
      renderApp(runtime);
      const canvas = getMainCanvas()!;
      await waitFor(() => expect([canvas.width, canvas.height]).toEqual(previewSize));

      fireEvent.click(screen.getByRole('button', { name: 'プレビューをキャプチャ' }));
      await waitFor(() => expect(saved).toHaveLength(1), { timeout: 3000 });

      const { exportWidth, exportHeight } = useCanvasStore.getState();
      expect([exportWidth, exportHeight]).toEqual(exportSize);
      expect(saved[0]).toMatchObject({ size: [exportWidth, exportHeight], drewSource: true });
      for (const center of [saved[0].center, mediaCenter(canvas)]) {
        expect(center[0]).toBeCloseTo(0.6);
        expect(center[1]).toBeCloseTo(0.3);
      }
      // 表示中のプレビューは寸法も参照もそのまま
      expect(getMainCanvas()).toBe(canvas);
      expect([canvas.width, canvas.height]).toEqual(previewSize);
    } finally {
      act(() => {
        useCanvasStore.getState().setExportQuality('auto');
        useCanvasStore.getState().setAspectRatio('landscape');
      });
    }
  });
});
