/**
 * @file bgmRemoval.ui.test.tsx
 * @description 動画カードの「背景音の除去」（保存値は残す割合 bgmKeepRatio）: 欄の表示・操作・状態表示、ストア、保存・読込、プレビューの追従
 */
import type { ComponentProps } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ClipItem from '../components/media/ClipItem';
import { useCanvasStore } from '../stores/canvasStore';
import { useMediaStore } from '../stores/mediaStore';
import type { MediaItem, MediaElementsRef } from '../types';
import {
  ensureVoiceCompanionElement,
  followVideoElement,
  getVoiceCompanionId,
  pauseVoiceCompanionsExcept,
  removeVoiceCompanions,
} from '../flavors/standard/preview/voiceCompanionAudio';

vi.mock('../components/common/ClipThumbnail', () => ({
  default: () => <div data-testid="clip-thumbnail" />,
}));
vi.mock('../components/common/MiniPreview', () => ({
  default: () => <div data-testid="mini-preview" />,
}));

function createVideo(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'video-1',
    file: new File(['x'], 'talk.mp4', { type: 'video/mp4' }),
    type: 'video',
    url: 'blob:video-1',
    volume: 1,
    isMuted: false,
    fadeIn: false,
    fadeOut: false,
    fadeInDuration: 1,
    fadeOutDuration: 1,
    duration: 4,
    originalDuration: 4,
    trimStart: 0,
    trimEnd: 4,
    scale: 1,
    positionX: 0,
    positionY: 0,
    isTransformOpen: false,
    isLocked: false,
    ...overrides,
  };
}

function renderItem(overrides: Partial<ComponentProps<typeof ClipItem>> = {}, open = true) {
  const props: ComponentProps<typeof ClipItem> = {
    item: createVideo(),
    timelineRange: { start: 0, end: 4 },
    currentTime: 0,
    index: 0,
    totalItems: 1,
    isClipsLocked: false,
    mediaElement: null,
    onMoveUp: vi.fn(),
    onMoveDown: vi.fn(),
    onRemove: vi.fn(),
    onToggleLock: vi.fn(),
    onToggleTransformPanel: vi.fn(),
    onUpdateVideoTrim: vi.fn(),
    onUpdateImageDuration: vi.fn(),
    onUpdateScale: vi.fn(),
    onUpdatePosition: vi.fn(),
    onResetSetting: vi.fn(),
    onUpdateVolume: vi.fn(),
    onToggleMute: vi.fn(),
    onToggleFadeIn: vi.fn(),
    onToggleFadeOut: vi.fn(),
    onUpdateFadeInDuration: vi.fn(),
    onUpdateFadeOutDuration: vi.fn(),
    onUpdateBgmKeepRatio: vi.fn(),
    onRequestBgmAnalysis: vi.fn(),
    ...overrides,
  };
  const result = render(<ClipItem {...props} />);
  fireEvent.click(screen.getByRole('button', { name: /音量/ }));
  // 「背景音・人の声の除去」はふだん閉じているので開く（欄の無い画面では何もしない）
  const removal = screen.queryByRole('button', { name: /の除去$/ });
  if (removal && open) fireEvent.click(removal);
  return { ...result, props };
}

beforeEach(() => {
  useCanvasStore.setState({ width: 1280, height: 720 });
});

describe('カードの「背景音の除去」', () => {
  it('既定は 0%（除去しない＝元の音）で説明を出し、強さを上げると残す割合（1 − 強さ）で知らせる', () => {
    const { props } = renderItem();
    const field = screen.getByTestId('clip-bgm-removal-video-1');
    expect(within(field).getAllByText('背景音の除去').length).toBeGreaterThan(0);
    expect(within(field).getByRole('spinbutton', { name: '背景音の除去（数値）' })).toHaveValue(0);
    expect(within(field).getByText(/声を残して BGM・雑音を消します/)).toBeInTheDocument();
    expect(within(field).getByRole('button', { name: '背景音の除去をリセット' })).toBeDisabled();
    // 強さ 70% ＝ 背景音を 30% 残す
    fireEvent.change(within(field).getByRole('slider', { name: '背景音の除去' }), { target: { value: '70' } });
    expect(props.onUpdateBgmKeepRatio).toHaveBeenLastCalledWith(0.3);
  });

  it('下げているときは分離の進み具合・完了・失敗（やり直し）を出す', () => {
    const item = createVideo({ bgmKeepRatio: 0 });
    const { props, rerender } = renderItem({ item, bgmRemovalStatus: { state: 'processing', progress: 0.42 } });
    expect(screen.getByTestId('clip-bgm-removal-status-video-1')).toHaveTextContent('声と背景音を分けています… 42%');
    // 残す割合 0 ＝ 除去の強さ 100%
    expect(screen.getByRole('spinbutton', { name: '背景音の除去（数値）' })).toHaveValue(100);
    rerender(<ClipItem {...props} item={item} bgmRemovalStatus={{ state: 'ready' }} />);
    expect(screen.queryByTestId('clip-bgm-removal-status-video-1')).not.toBeInTheDocument();
    rerender(<ClipItem {...props} item={item} bgmRemovalStatus={{ state: 'error', message: 'モデルを読み込めませんでした' }} />);
    expect(screen.getByTestId('clip-bgm-removal-status-video-1')).toHaveTextContent('失敗しました（元の音のまま）');
    fireEvent.click(screen.getByRole('button', { name: /もう一度試す/ }));
    expect(props.onRequestBgmAnalysis).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '背景音の除去をリセット' }));
    expect(props.onUpdateBgmKeepRatio).toHaveBeenLastCalledWith(1);
  });

  it('分離し終えたら、人の声と背景音の 2 段のグラフを出し、見出しの右に変化量を出す（長い説明は出さない）', () => {
    // 区間 0〜19: AI の声 0.1・削った声なし・BGM 0.01、20〜39: BGM 0.01 だけ
    const vv = new Float32Array(40);
    const bb = new Float32Array(40).fill(0.01);
    const vb = new Float32Array(40);
    vv.fill(0.1, 0, 20);
    const levels = { bucketSec: 0.1, vv, bb, vb };
    const item = createVideo({ bgmKeepRatio: 0 });
    const { props, rerender } = renderItem({ item, bgmRemovalStatus: { state: 'ready' }, bgmRemovalLevels: levels });
    const voiceLane = () => screen.getByTestId('clip-bgm-voice-lane-video-1');
    const noiseLane = () => screen.getByTestId('clip-bgm-noise-lane-video-1');
    expect(voiceLane()).toHaveTextContent('人の声');
    expect(voiceLane()).toHaveTextContent('変化 ±0dB');
    expect(noiseLane()).toHaveTextContent('背景音');
    expect(noiseLane()).toHaveTextContent('ほぼ無音');
    expect(screen.getByText('灰＝処理前・色＝処理後（目安）')).toBeInTheDocument();
    // グラフがあるときは状態の文を出さない。声が下がっていなければ注意も出さない
    expect(screen.queryByTestId('clip-bgm-removal-status-video-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('clip-bgm-level-warning-video-1')).not.toBeInTheDocument();
    // 強さ 50%: 背景音は 6dB 減（除去を強めるほど下がる）
    rerender(<ClipItem {...props} item={createVideo({ bgmKeepRatio: 0.5 })} bgmRemovalStatus={{ state: 'ready' }} bgmRemovalLevels={levels} />);
    expect(noiseLane()).toHaveTextContent('変化 -6dB');
    // AI が声を削っていた（元 − 声 に声と同じ形が残る）なら、声の変化と 1 行の注意を出す
    const lossy = { bucketSec: 0.1, vv, bb: new Float32Array(40).fill(0.2), vb: new Float32Array(40).fill(0.12) };
    rerender(<ClipItem {...props} item={createVideo({ bgmKeepRatio: 0 })} bgmRemovalStatus={{ state: 'ready' }} bgmRemovalLevels={lossy} />);
    expect(voiceLane()).toHaveTextContent('変化 -6.8dB');
    expect(screen.getByTestId('clip-bgm-level-warning-video-1')).toHaveTextContent('声も大きく下がった所 2.0 秒（背景音の除去を弱めに）');
    // 分離中は、段の代わりに進み具合を出す。済んでいれば、強さが 0% でもグラフを出す
    rerender(<ClipItem {...props} item={createVideo({ bgmKeepRatio: 0.5 })} bgmRemovalStatus={{ state: 'processing', progress: 0.1 }} bgmRemovalLevels={levels} />);
    expect(screen.queryByTestId('clip-bgm-noise-lane-video-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('clip-bgm-analysis-video-1')).toHaveTextContent('10%');
    rerender(<ClipItem {...props} item={createVideo()} bgmRemovalStatus={{ state: 'ready' }} bgmRemovalLevels={levels} />);
    expect(voiceLane()).toHaveTextContent('変化 ±0dB');
    expect(noiseLane()).toHaveTextContent('変化 ±0dB');
  });

  it('プレビューの現在位置を縦線で出す（倍速・トリムを反映。カードの範囲外では出さない）', () => {
    const levels = { bucketSec: 0.1, vv: new Float32Array(100).fill(0.1), bb: new Float32Array(100).fill(0.01), vb: new Float32Array(100) };
    // 素材 2〜8 秒を 2 倍速（表示 3 秒）、タイムライン 10〜13 秒
    const item = createVideo({
      bgmKeepRatio: 0, trimStart: 2, trimEnd: 8, originalDuration: 10, duration: 3, playbackSpeed: 2,
    });
    const { props, rerender } = renderItem({
      item, timelineRange: { start: 10, end: 13 }, currentTime: 11.5,
      bgmRemovalStatus: { state: 'ready' }, bgmRemovalLevels: levels,
    });
    // カード内 1.5 秒 × 2 倍 → 素材 5 秒 → 範囲 2〜8 秒の 50%
    const cursorLeft = () => parseFloat(screen.getByTestId('clip-bgm-level-cursor-video-1').style.left);
    expect(cursorLeft()).toBeCloseTo(50, 1);
    rerender(<ClipItem {...props} currentTime={10} />);
    expect(cursorLeft()).toBeCloseTo(0, 1);
    rerender(<ClipItem {...props} currentTime={20} />);
    expect(screen.queryByTestId('clip-bgm-level-cursor-video-1')).not.toBeInTheDocument();
  });

  it('使えない画面（iPhone/iPad）では欄を出さない。ミュート中は操作できない', () => {
    const { unmount } = renderItem({ onUpdateBgmKeepRatio: undefined });
    expect(screen.queryByTestId('clip-bgm-removal-video-1')).not.toBeInTheDocument();
    unmount();
    renderItem({ item: createVideo({ isMuted: true }) });
    expect(screen.getByRole('slider', { name: '背景音の除去' })).toBeDisabled();
  });
});

describe('ストアと保存', () => {
  it('updateBgmKeepRatio は動画だけに 0〜1 で入れ、1 は未定義（元の音）に戻す', () => {
    useMediaStore.setState({
      mediaItems: [createVideo(), createVideo({ id: 'image-1', type: 'image' })],
    });
    useMediaStore.getState().updateBgmKeepRatio('video-1', 0.25);
    useMediaStore.getState().updateBgmKeepRatio('image-1', 0.25);
    expect(useMediaStore.getState().mediaItems[0].bgmKeepRatio).toBe(0.25);
    expect(useMediaStore.getState().mediaItems[1].bgmKeepRatio).toBeUndefined();
    useMediaStore.getState().updateBgmKeepRatio('video-1', -3);
    expect(useMediaStore.getState().mediaItems[0].bgmKeepRatio).toBe(0);
    useMediaStore.getState().updateBgmKeepRatio('video-1', 1);
    expect(useMediaStore.getState().mediaItems[0].bgmKeepRatio).toBeUndefined();
  });

  it('分割・コピーしたカードも残し具合を引き継ぐ', () => {
    const source = createVideo({ bgmKeepRatio: 0.2, duration: 10, originalDuration: 10, trimEnd: 10 });
    useMediaStore.setState({ mediaItems: [source], isClipsLocked: false });
    useMediaStore.getState().splitMediaItem('video-1', 4);
    expect(useMediaStore.getState().mediaItems.map((m) => m.bgmKeepRatio)).toEqual([0.2, 0.2]);
    useMediaStore.setState({ mediaItems: [source] });
    useMediaStore.getState().duplicateMediaItem('video-1');
    expect(useMediaStore.getState().mediaItems[1].bgmKeepRatio).toBe(0.2);
  });
});

describe('プレビューの追従用 <audio>', () => {
  function fakeVideo(state: Partial<{ currentTime: number; playbackRate: number; paused: boolean; seeking: boolean }>) {
    return { currentTime: 0, playbackRate: 1, paused: false, seeking: false, ...state } as unknown as HTMLVideoElement;
  }

  it('カードごとに 1 つ作って mediaElementsRef に登録し、URL が変わったら差し替える', () => {
    const ref = { current: {} as MediaElementsRef };
    const a = ensureVoiceCompanionElement(ref, 'video-1', 'blob:mix-0');
    expect(ref.current[getVoiceCompanionId('video-1')]).toBe(a);
    expect(a.src).toBe('blob:mix-0');
    const b = ensureVoiceCompanionElement(ref, 'video-1', 'blob:mix-1');
    expect(b).toBe(a);
    expect(a.src).toBe('blob:mix-1');
    removeVoiceCompanions(ref, new Set(['other']));
    expect(ref.current[getVoiceCompanionId('video-1')]).toBeUndefined();
  });

  it('動画要素の位置・速度・再生/停止を写す（ずれが小さいときは位置を動かさない）', () => {
    const audio = new Audio();
    const play = vi.spyOn(audio, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(audio, 'pause').mockImplementation(() => undefined);
    Object.defineProperty(audio, 'paused', { configurable: true, get: () => !play.mock.calls.length || pause.mock.calls.length > 0 });
    followVideoElement(audio, fakeVideo({ currentTime: 3, playbackRate: 1.5 }), true);
    expect(audio.playbackRate).toBe(1.5);
    expect(audio.currentTime).toBe(3);
    expect(play).toHaveBeenCalledTimes(1);
    audio.currentTime = 3.05;
    followVideoElement(audio, fakeVideo({ currentTime: 3.02, playbackRate: 1.5 }), true);
    expect(audio.currentTime).toBeCloseTo(3.05);
    // 動画が止まったら止める
    followVideoElement(audio, fakeVideo({ currentTime: 3.02, paused: true }), true);
    expect(pause).toHaveBeenCalled();
  });

  it('このフレームで使わなかった追従用 <audio> だけを止める', () => {
    const ref = { current: {} as MediaElementsRef };
    const used = ensureVoiceCompanionElement(ref, 'a', 'blob:a');
    const unused = ensureVoiceCompanionElement(ref, 'b', 'blob:b');
    for (const el of [used, unused]) Object.defineProperty(el, 'paused', { configurable: true, value: false });
    const pauseUsed = vi.spyOn(used, 'pause').mockImplementation(() => undefined);
    const pauseUnused = vi.spyOn(unused, 'pause').mockImplementation(() => undefined);
    pauseVoiceCompanionsExcept(ref, new Set([getVoiceCompanionId('a')]));
    expect(pauseUsed).not.toHaveBeenCalled();
    expect(pauseUnused).toHaveBeenCalledTimes(1);
  });
});
