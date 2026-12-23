/**
 * @file voiceRemoval.test.tsx
 * @description 動画カードの「人の声の除去」（保存値は声を残す割合 voiceKeepRatio）: 混ぜ直し・キー・グラフの集計・
 * 分離サービス・ストア・カードの操作。「背景音の除去」とは独立で、両方を同時に使える
 */
import type { ComponentProps } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ClipItem from '../components/media/ClipItem';
import { useCanvasStore } from '../stores/canvasStore';
import { useMediaStore } from '../stores/mediaStore';
import type { MediaItem } from '../types';
import {
  isBgmRemovalActive,
  isVoiceRemovalActive,
  normalizeBgmKeepCurve,
  remixVoiceWithBackground,
  resolveBgmKeepProfile,
  resolveBgmKeepRatioAt,
  resolveVoiceNoiseEnergies,
  summarizeVoiceNoise,
  toBgmKeepProfileKey,
} from '../utils/voiceIsolationMix';
import {
  getMixedAudioKey,
  getMixedVoiceAudio,
  getVoiceIsolationFileKey,
  getVoiceIsolationStatus,
  releaseUnusedVoiceTracks,
  resetVoiceIsolationForTests,
  setVoiceIsolationAudioDecoder,
  setVoiceSeparationEngineFactory,
} from '../utils/voiceIsolationService';

vi.mock('../components/common/ClipThumbnail', () => ({
  default: () => <div data-testid="clip-thumbnail" />,
}));
vi.mock('../components/common/MiniPreview', () => ({
  default: () => <div data-testid="mini-preview" />,
}));

describe('混ぜ直し（人の声の除去）', () => {
  // 元の音 0.6 ＝ 声 0.2 ＋ 背景 0.4。声を消した音は 0.39（引き残し・傷みがあるので 0.4 ちょうどではない）
  const channels = [new Float32Array(4).fill(0.6)];
  const voice = new Float32Array(4).fill(0.2);
  const voiceFree = [new Float32Array(4).fill(0.39)];
  const mixAt = (bgmKeepRatio: number, voiceKeepRatio: number) => remixVoiceWithBackground(
    channels, voice, resolveBgmKeepProfile({ bgmKeepRatio, voiceKeepRatio }), 48000, voiceFree,
  )[0][0];

  it('声を残す割合 0 で「声を消した音」、途中はその割合で混ざる。1 なら背景音の除去だけのとき（従来）と同じ', () => {
    expect(mixAt(1, 0)).toBeCloseTo(0.39);
    expect(mixAt(1, 0.5)).toBeCloseTo((0.6 + 0.39) / 2);
    expect(mixAt(0.3, 1)).toBe(remixVoiceWithBackground(channels, voice, 0.3)[0][0]);
  });

  it('背景音の除去と同時に使える（両方 0 は無音）', () => {
    expect(mixAt(0.5, 0)).toBeCloseTo(0.195);
    expect(mixAt(0.5, 0.5)).toBeCloseTo(0.5 * 0.4 + 0.5 * 0.5 * 0.39);
    expect(mixAt(0, 0)).toBe(0);
  });

  it('「声を消した音」が無ければ、単純な「元の音 − 声」で代用する', () => {
    const [out] = remixVoiceWithBackground(channels, voice, resolveBgmKeepProfile({ voiceKeepRatio: 0 }));
    expect(out[0]).toBeCloseTo(0.4);
  });

  it('時間で変える: 前半は背景音、後半は人の声を消す。1 つの点が両方の強さを持つ', () => {
    const rate = 100;
    const profile = resolveBgmKeepProfile({
      bgmKeepCurve: [{ sec: 1, keepRatio: 0 }, { sec: 2, keepRatio: 1, voiceKeepRatio: 0 }],
    });
    const [out] = remixVoiceWithBackground(
      [new Float32Array(300).fill(0.6)], new Float32Array(300).fill(0.2), profile, rate, [new Float32Array(300).fill(0.39)],
    );
    expect(out[50]).toBeCloseTo(0.2); // 声だけ
    expect(out[250]).toBeCloseTo(0.39); // 声を消した音
    // 中点は両方とも半分
    expect(resolveBgmKeepRatioAt(profile, 1.5)).toBeCloseTo(0.5);
    expect(resolveBgmKeepRatioAt(profile, 1.5, 'voice')).toBeCloseTo(0.5);
    expect(out[150]).toBeCloseTo(0.5 * 0.4 + 0.5 * 0.5 * 0.39);
  });

  it('点の声を残す割合は 1% に丸め、1 と不正値は持たない（従来と同じ形）', () => {
    expect(normalizeBgmKeepCurve([
      { sec: 0, keepRatio: 1, voiceKeepRatio: 0.256 },
      { sec: 1, keepRatio: 0.5, voiceKeepRatio: 1 },
      { sec: 2, keepRatio: 0.5, voiceKeepRatio: 'x' },
      { sec: 3, keepRatio: 0.5, voiceKeepRatio: -1 },
    ])).toStrictEqual([
      { sec: 0, keepRatio: 1, voiceKeepRatio: 0.26 },
      { sec: 1, keepRatio: 0.5 },
      { sec: 2, keepRatio: 0.5 },
      { sec: 3, keepRatio: 0.5, voiceKeepRatio: 0 },
    ]);
  });

  it('使っているかの判定とキャッシュのキー（声を減らすところだけ v が付く）', () => {
    expect(isBgmRemovalActive({ type: 'video', voiceKeepRatio: 0.2 })).toBe(true);
    expect(isVoiceRemovalActive({ type: 'video', voiceKeepRatio: 0.2 })).toBe(true);
    expect(isVoiceRemovalActive({ type: 'video', bgmKeepRatio: 0.2 })).toBe(false);
    expect(isVoiceRemovalActive({ type: 'image', voiceKeepRatio: 0 })).toBe(false);
    // 点があれば点を優先する
    expect(isVoiceRemovalActive({ type: 'video', voiceKeepRatio: 0, bgmKeepCurve: [{ sec: 0, keepRatio: 0 }] })).toBe(false);
    const key = (settings: Parameters<typeof resolveBgmKeepProfile>[0]) => toBgmKeepProfileKey(resolveBgmKeepProfile(settings));
    expect(key({ bgmKeepRatio: 0.3 })).toBe('30');
    expect(key({ voiceKeepRatio: 0.2 })).toBe('100v20');
    expect(key({ bgmKeepCurve: [{ sec: 0, keepRatio: 1 }, { sec: 3.87, keepRatio: 0, voiceKeepRatio: 0.5 }] })).toBe('c0-100_387-0v50');
  });
});

describe('グラフの集計（人の声の除去）', () => {
  // 声 0.1（削れなし）・背景音 0.04
  const levels = { bucketSec: 0.5, vv: new Float32Array(8).fill(0.1), bb: new Float32Array(8).fill(0.04), vb: new Float32Array(8) };

  it('声だけが下がり、背景音は変わらない。消し切っても消え残りの目安（−28dB）は残す', () => {
    const half = resolveVoiceNoiseEnergies(levels, 0, 1, 0.5);
    expect(half.noiseAfter).toBeCloseTo(half.noiseBefore, 8);
    expect(10 * Math.log10(half.voiceAfter / half.voiceBefore)).toBeCloseTo(20 * Math.log10(0.52), 4);
    const summary = summarizeVoiceNoise(levels, resolveBgmKeepProfile({ voiceKeepRatio: 0 }), 0, 4);
    expect(summary.voiceChangeDb).toBeCloseTo(-28, 1);
    // わざと声を減らしているので「声も大きく下がった所」には数えない
    expect(summary.voiceBigDropSec).toBe(0);
  });
});

describe('分離サービス（人の声の除去）', () => {
  const file = new File(['x'], 'talk.mp4', { lastModified: 1 });
  const separate = vi.fn(async (mono: Float32Array) => new Float32Array(mono.length).fill(0.2));

  beforeEach(() => {
    resetVoiceIsolationForTests();
    separate.mockClear();
    let created = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:mix-${created++}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    setVoiceIsolationAudioDecoder(async () => [new Float32Array(8).fill(0.6), new Float32Array(8).fill(0.6)]);
  });

  afterEach(() => {
    resetVoiceIsolationForTests();
    vi.restoreAllMocks();
  });

  async function firstSample(mixFile: File): Promise<number> {
    const buf = await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(mixFile);
    });
    return new DataView(buf).getInt16(44, true) / 32767;
  }

  it('AI の分離は 1 回のまま。「声を消した音」は人の声を減らすときだけ、1 回だけ作る', async () => {
    const removeVoice = vi.fn(async (channels: readonly Float32Array[]) => channels.map((ch) => new Float32Array(ch.length).fill(0.39)));
    setVoiceSeparationEngineFactory(async () => ({ separate, removeVoice }));
    await getMixedVoiceAudio(file, { bgmKeepRatio: 0 });
    expect(removeVoice).not.toHaveBeenCalled();
    const settings = { voiceKeepRatio: 0 };
    const [none, half] = await Promise.all([getMixedVoiceAudio(file, settings), getMixedVoiceAudio(file, { voiceKeepRatio: 0.5 })]);
    expect(separate).toHaveBeenCalledTimes(1);
    expect(removeVoice).toHaveBeenCalledTimes(1);
    expect(none!.key).toBe(getMixedAudioKey(file, settings));
    expect(await firstSample(none!.file)).toBeCloseTo(0.39, 3);
    expect(await firstSample(half!.file)).toBeCloseTo((0.6 + 0.39) / 2, 3);
    // 人の声を減らすカードが無くなったら捨て、また使うときに作り直す（AI の分離はやり直さない）
    const active = new Set([getVoiceIsolationFileKey(file)]);
    releaseUnusedVoiceTracks(active, active);
    await getMixedVoiceAudio(file, { voiceKeepRatio: 0.4 });
    expect(removeVoice).toHaveBeenCalledTimes(1);
    releaseUnusedVoiceTracks(active, new Set());
    await getMixedVoiceAudio(file, { voiceKeepRatio: 0.3 });
    expect(removeVoice).toHaveBeenCalledTimes(2);
    expect(separate).toHaveBeenCalledTimes(1);
  });

  it('音の入っていない動画は、英語のエラー文のままではなく日本語で知らせる', async () => {
    setVoiceSeparationEngineFactory(async () => ({ separate }));
    setVoiceIsolationAudioDecoder(async () => {
      throw Object.assign(new Error('Unable to decode audio data'), { name: 'EncodingError' });
    });
    expect(await getMixedVoiceAudio(file, { voiceKeepRatio: 0 })).toBeNull();
    expect(getVoiceIsolationStatus(file)).toEqual({ state: 'error', message: '音声を読み取れませんでした（音の入っていない動画かもしれません）' });
  });

  it('「声を消した音」を作れなければ、単純な引き算で代用する', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setVoiceSeparationEngineFactory(async () => ({
      separate,
      removeVoice: async () => { throw new Error('失敗'); },
    }));
    const mix = await getMixedVoiceAudio(file, { voiceKeepRatio: 0 });
    expect(await firstSample(mix!.file)).toBeCloseTo(0.4, 3);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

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
    originalDuration: 10,
    trimStart: 2,
    trimEnd: 6,
    scale: 1,
    positionX: 0,
    positionY: 0,
    isTransformOpen: false,
    isLocked: false,
    ...overrides,
  };
}

describe('ストア', () => {
  it('updateVoiceKeepRatio は動画だけに入れ、1 は持たない。背景音の除去は変えない', () => {
    useMediaStore.setState({
      mediaItems: [createVideo({ bgmKeepRatio: 0.4 }), createVideo({ id: 'image-1', type: 'image' })],
    });
    const { updateVoiceKeepRatio } = useMediaStore.getState();
    updateVoiceKeepRatio('video-1', 0.2);
    updateVoiceKeepRatio('image-1', 0.2);
    expect(useMediaStore.getState().mediaItems.map((m) => [m.bgmKeepRatio, m.voiceKeepRatio])).toEqual([[0.4, 0.2], [undefined, undefined]]);
    updateVoiceKeepRatio('video-1', 1);
    expect(useMediaStore.getState().mediaItems[0].voiceKeepRatio).toBeUndefined();
    expect(useMediaStore.getState().mediaItems[0].bgmKeepRatio).toBe(0.4);
  });
});

describe('カードの「背景音・人の声の除去」', () => {
  beforeEach(() => {
    useCanvasStore.setState({ width: 1280, height: 720 });
  });

  function renderItem(overrides: Partial<ComponentProps<typeof ClipItem>> = {}) {
    const props: ComponentProps<typeof ClipItem> = {
      item: createVideo(),
      timelineRange: { start: 0, end: 4 },
      currentTime: 2,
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
      onUpdateVoiceKeepRatio: vi.fn(),
      onUpdateBgmKeepCurve: vi.fn(),
      onSeekToTime: vi.fn(),
      onRequestBgmAnalysis: vi.fn(),
      ...overrides,
    };
    const result = render(<ClipItem {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /^音量/ }));
    return { ...result, props };
  }
  const field = () => screen.getByTestId('clip-bgm-removal-video-1');
  const accordion = () => within(field()).getByRole('button', { name: '背景音・人の声の除去' });
  const open = () => fireEvent.click(accordion());

  it('ふだんは閉じていて音量だけが見え、押すと 2 本のスライダーが出る', () => {
    renderItem();
    expect(screen.getByRole('slider', { name: '音量' })).toBeInTheDocument();
    expect(accordion()).toHaveAttribute('aria-expanded', 'false');
    expect(within(field()).getByText('（開いて設定）')).toBeInTheDocument();
    expect(within(field()).queryByRole('slider')).not.toBeInTheDocument();
    expect(screen.queryByTestId('clip-bgm-removal-summary-video-1')).not.toBeInTheDocument();
    open();
    expect(accordion()).toHaveAttribute('aria-expanded', 'true');
    expect(within(field()).getAllByRole('slider').map((s) => s.getAttribute('aria-label'))).toEqual(['背景音の除去', '人の声の除去']);
    open();
    expect(within(field()).queryByRole('slider')).not.toBeInTheDocument();
  });

  it('閉じていても、使っている強さと、分離の進み具合・失敗（やり直し）が分かる', () => {
    const item = createVideo({ bgmKeepRatio: 0.2, voiceKeepRatio: 0.7 });
    const { props, rerender } = renderItem({ item, bgmRemovalStatus: { state: 'processing', progress: 0.42 } });
    expect(screen.getByTestId('clip-bgm-removal-summary-video-1')).toHaveTextContent('背景音 80%声 30%');
    // 使っているときは「（開いて設定）」を省く（スマホ幅で見出しが 2 行にならないように）
    expect(within(field()).queryByText('（開いて設定）')).not.toBeInTheDocument();
    expect(screen.getByTestId('clip-bgm-removal-status-video-1')).toHaveTextContent('42%');
    rerender(<ClipItem {...props} item={item} bgmRemovalStatus={{ state: 'error', message: '失敗' }} />);
    fireEvent.click(within(field()).getByRole('button', { name: /もう一度試す/ }));
    expect(props.onRequestBgmAnalysis).toHaveBeenCalledTimes(1);
    rerender(<ClipItem {...props} item={item} bgmRemovalStatus={{ state: 'ready' }} />);
    expect(screen.queryByTestId('clip-bgm-removal-status-video-1')).not.toBeInTheDocument();
    rerender(<ClipItem {...props} item={createVideo({ bgmKeepCurve: [{ sec: 2, keepRatio: 1, voiceKeepRatio: 0 }] })} />);
    expect(screen.getByTestId('clip-bgm-removal-summary-video-1')).toHaveTextContent(/^声時間で変える$/);
  });

  it('開いた時点で解析を始める（強さは 0% のまま）。閉じている・ミュート中・済んでいる・失敗後は始めない', () => {
    const { props, rerender } = renderItem();
    expect(props.onRequestBgmAnalysis).not.toHaveBeenCalled();
    open();
    expect(props.onRequestBgmAnalysis).toHaveBeenCalledTimes(1);
    expect(props.onUpdateBgmKeepRatio).not.toHaveBeenCalled();
    expect(props.onUpdateVoiceKeepRatio).not.toHaveBeenCalled();
    // 解析中 → 済み・失敗と進んでも、もう一度は頼まない（失敗のやり直しはボタンだけ）
    for (const status of [{ state: 'queued' }, { state: 'processing', progress: 0.3 }, { state: 'ready' }, { state: 'error', message: '失敗' }] as const) {
      rerender(<ClipItem {...props} bgmRemovalStatus={status} />);
    }
    expect(props.onRequestBgmAnalysis).toHaveBeenCalledTimes(1);
  });

  it('ミュート中に開いても解析を始めず、ミュートを外すと始める', () => {
    const { props, rerender } = renderItem({ item: createVideo({ isMuted: true }) });
    open();
    expect(props.onRequestBgmAnalysis).not.toHaveBeenCalled();
    expect(screen.getByTestId('clip-bgm-analysis-video-1')).toHaveTextContent('ミュートやロックを外すと');
    rerender(<ClipItem {...props} item={createVideo()} />);
    expect(props.onRequestBgmAnalysis).toHaveBeenCalledTimes(1);
  });

  it('グラフは「一定」「時間で変える」のどちらでもスライダーより上。解析中も同じ場所に進み具合を出す', () => {
    const levels = { bucketSec: 0.5, vv: new Float32Array(20).fill(0.1), bb: new Float32Array(20).fill(0.04), vb: new Float32Array(20) };
    const curve = [{ sec: 2, keepRatio: 1 }, { sec: 6, keepRatio: 1 }];
    const { props, rerender } = renderItem({ bgmRemovalStatus: { state: 'processing', progress: 0.42 } });
    open();
    const expectAboveSliders = (testId: string) => {
      const target = screen.getByTestId(testId);
      const sliders = within(field()).getAllByRole('slider');
      expect(sliders.length).toBeGreaterThan(0);
      for (const slider of sliders) {
        expect(target.compareDocumentPosition(slider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    };
    for (const item of [createVideo(), createVideo({ bgmKeepCurve: curve })]) {
      rerender(<ClipItem {...props} item={item} bgmRemovalStatus={{ state: 'processing', progress: 0.42 }} />);
      expectAboveSliders('clip-bgm-analysis-video-1');
      expect(screen.getByTestId('clip-bgm-analysis-video-1')).toHaveTextContent('42%');
      rerender(<ClipItem {...props} item={item} bgmRemovalStatus={{ state: 'ready' }} bgmRemovalLevels={levels} />);
      expect(screen.queryByTestId('clip-bgm-analysis-video-1')).not.toBeInTheDocument();
      expectAboveSliders('clip-bgm-voice-lane-video-1');
      expectAboveSliders('clip-bgm-noise-lane-video-1');
    }
  });

  it('2 本は独立して動かし、リセットもそれぞれ。両方 100% のときだけ無音になることを知らせる', () => {
    const { props, rerender } = renderItem({ item: createVideo({ bgmKeepRatio: 0.5 }) });
    open();
    fireEvent.change(within(field()).getByRole('slider', { name: '人の声の除去' }), { target: { value: '70' } });
    expect(props.onUpdateVoiceKeepRatio).toHaveBeenLastCalledWith(0.3);
    expect(props.onUpdateBgmKeepRatio).not.toHaveBeenCalled();
    expect(within(field()).getByRole('button', { name: '人の声の除去をリセット' })).toBeDisabled();
    rerender(<ClipItem {...props} item={createVideo({ bgmKeepRatio: 0, voiceKeepRatio: 0 })} />);
    expect(within(field()).getByText(/ほぼ無音になります/)).toBeInTheDocument();
    fireEvent.click(within(field()).getByRole('button', { name: '人の声の除去をリセット' }));
    expect(props.onUpdateVoiceKeepRatio).toHaveBeenLastCalledWith(1);
    expect(props.onUpdateBgmKeepRatio).not.toHaveBeenCalled();
    rerender(<ClipItem {...props} item={createVideo({ bgmKeepRatio: 0, voiceKeepRatio: 0.1 })} />);
    expect(within(field()).queryByText(/ほぼ無音になります/)).not.toBeInTheDocument();
  });

  it('時間で変える: 点ごとに背景音と人の声の強さを決め、切り替え・追加はいまの両方の値を引き継ぐ', () => {
    const { props, rerender } = renderItem({ item: createVideo({ bgmKeepRatio: 0.4, voiceKeepRatio: 0.8 }) });
    open();
    fireEvent.click(within(field()).getByRole('button', { name: '時間で変える' }));
    expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith([
      { sec: 2, keepRatio: 0.4, voiceKeepRatio: 0.8 }, { sec: 6, keepRatio: 0.4, voiceKeepRatio: 0.8 },
    ]);
    // 前半は背景音、後半は人の声を消す
    const points = [{ sec: 2, keepRatio: 0 }, { sec: 6, keepRatio: 1, voiceKeepRatio: 0 }];
    rerender(<ClipItem {...props} item={createVideo({ bgmKeepCurve: points })} />);
    expect(within(field()).getByRole('slider', { name: '点 1（0:02.0）の背景音の除去の強さ' })).toHaveValue('100');
    expect(within(field()).getByRole('slider', { name: '点 1（0:02.0）の人の声の除去の強さ' })).toHaveValue('0');
    expect(within(field()).getByRole('slider', { name: '点 2（0:06.0）の人の声の除去の強さ' })).toHaveValue('100');
    // 強さの段には 2 本のカーブと、それぞれの点を出す
    const lane = screen.getByTestId('clip-bgm-strength-lane-video-1');
    expect(lane).toHaveTextContent('背景音 0〜100%');
    expect(lane).toHaveTextContent('声 0〜100%');
    expect(lane.querySelectorAll('polyline')).toHaveLength(2);
    expect(screen.getByTestId('clip-voice-strength-point-video-1-1')).toBeInTheDocument();
    // 中点（素材 4 秒）に足すと、両方ともその位置のカーブの値
    fireEvent.click(within(field()).getByRole('button', { name: '再生位置に点を追加' }));
    expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith([...points, { sec: 4, keepRatio: 0.5, voiceKeepRatio: 0.5 }]);
    // 人の声だけ変えても背景音は変わらず、0% に戻すと値を持たない
    fireEvent.change(within(field()).getByRole('slider', { name: '点 1（0:02.0）の人の声の除去の強さ' }), { target: { value: '30' } });
    expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith([{ sec: 2, keepRatio: 0, voiceKeepRatio: 0.7 }, points[1]]);
    fireEvent.change(within(field()).getByRole('slider', { name: '点 2（0:06.0）の人の声の除去の強さ' }), { target: { value: '0' } });
    expect(vi.mocked(props.onUpdateBgmKeepCurve!).mock.lastCall![0]).toStrictEqual([points[0], { sec: 6, keepRatio: 1 }]);
    fireEvent.click(within(field()).getByRole('button', { name: '点ごとの除去の強さをリセット' }));
    expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith(undefined);
    expect(props.onUpdateBgmKeepRatio).toHaveBeenLastCalledWith(1);
    expect(props.onUpdateVoiceKeepRatio).toHaveBeenLastCalledWith(1);
  });

  it('グラフ: 人の声を除去しているときは、声の段の変化を注意の色にせず、注意の文も出さない', () => {
    const levels = { bucketSec: 0.5, vv: new Float32Array(20).fill(0.1), bb: new Float32Array(20).fill(0.04), vb: new Float32Array(20) };
    renderItem({ item: createVideo({ voiceKeepRatio: 0 }), bgmRemovalStatus: { state: 'ready' }, bgmRemovalLevels: levels });
    open();
    const voiceLane = screen.getByTestId('clip-bgm-voice-lane-video-1');
    expect(within(voiceLane).getByText('変化 -28dB')).toHaveClass('text-emerald-300');
    expect(screen.getByTestId('clip-bgm-noise-lane-video-1')).toHaveTextContent('変化 ±0dB');
    expect(screen.queryByTestId('clip-bgm-level-warning-video-1')).not.toBeInTheDocument();
  });
});
