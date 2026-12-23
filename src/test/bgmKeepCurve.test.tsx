/**
 * @file bgmKeepCurve.test.tsx
 * @description 「背景音の除去」を時間で変える（点を S 字のカーブでつなぐ）: 点の整え方・カーブ・混ぜ直し・
 * グラフの集計・分離サービス・ストア・カードの操作
 */
import type { ComponentProps } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ClipItem from '../components/media/ClipItem';
import { useCanvasStore } from '../stores/canvasStore';
import { useMediaStore } from '../stores/mediaStore';
import type { MediaItem } from '../types';
import {
  BGM_KEEP_CURVE_MAX_POINTS,
  createBgmKeepRatioSampler,
  isBgmRemovalActive,
  normalizeBgmKeepCurve,
  remixVoiceWithBackground,
  resolveBgmKeepProfile,
  resolveBgmKeepRatioAt,
  resolveVoiceNoiseEnergies,
  summarizeVoiceNoise,
  toBgmKeepProfileKey,
  type BgmKeepProfile,
} from '../utils/voiceIsolationMix';
import {
  getMixedAudioKey,
  getMixedVoiceAudio,
  peekMixedVoiceAudio,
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

const curve = (points: Array<[number, number]>): BgmKeepProfile => ({
  kind: 'curve',
  points: points.map(([sec, keepRatio]) => ({ sec, keepRatio })),
});

describe('点の整え方', () => {
  it('時刻 0.01 秒・割合 1% に丸めて時刻順に並べ、不正な点は捨てる。点が無ければ undefined', () => {
    expect(normalizeBgmKeepCurve([
      { sec: 3.456, keepRatio: 0.123 },
      { sec: -1, keepRatio: 2 },
      { sec: Number.NaN, keepRatio: 0.5 },
      { sec: 1, keepRatio: 'x' },
      null,
    ])).toEqual([{ sec: 0, keepRatio: 1 }, { sec: 3.46, keepRatio: 0.12 }]);
    expect(normalizeBgmKeepCurve([])).toBeUndefined();
    expect(normalizeBgmKeepCurve('broken')).toBeUndefined();
    expect(normalizeBgmKeepCurve(undefined)).toBeUndefined();
  });

  it('0.05 秒未満の近い点は後ろに書かれたほうを残す（置いた点・移した点が勝つ）。最大 24 点', () => {
    expect(normalizeBgmKeepCurve([
      { sec: 2, keepRatio: 0.5 },
      { sec: 5, keepRatio: 0.2 },
      { sec: 2.03, keepRatio: 0.9 },
    ])).toEqual([{ sec: 2.03, keepRatio: 0.9 }, { sec: 5, keepRatio: 0.2 }]);
    // 0.05 秒ちょうど離れていれば別の点
    expect(normalizeBgmKeepCurve([{ sec: 2, keepRatio: 0.5 }, { sec: 2.05, keepRatio: 0.1 }])).toHaveLength(2);
    const many = Array.from({ length: 30 }, (_, i) => ({ sec: i, keepRatio: 0.5 }));
    expect(normalizeBgmKeepCurve(many)).toHaveLength(BGM_KEEP_CURVE_MAX_POINTS);
  });

  it('点があれば一定の値より優先し、どこかで 1 未満なら除去あり。キーは点ごとに変わる', () => {
    const settings = { bgmKeepRatio: 0.3, bgmKeepCurve: [{ sec: 0, keepRatio: 1 }, { sec: 4, keepRatio: 1 }] };
    expect(resolveBgmKeepProfile(settings).kind).toBe('curve');
    // 点がすべて 1（強さ 0%）なら、一定の値が 0.3 でも処理しない
    expect(isBgmRemovalActive({ type: 'video', ...settings })).toBe(false);
    expect(isBgmRemovalActive({ type: 'video', bgmKeepCurve: [{ sec: 0, keepRatio: 1 }, { sec: 4, keepRatio: 0.4 }] })).toBe(true);
    expect(isBgmRemovalActive({ type: 'image', bgmKeepCurve: [{ sec: 0, keepRatio: 0 }] })).toBe(false);
    // 一定のキーは従来と同じ（1% 単位の数）
    expect(toBgmKeepProfileKey(resolveBgmKeepProfile(0.3))).toBe('30');
    expect(toBgmKeepProfileKey(resolveBgmKeepProfile({ bgmKeepRatio: 0.3 }))).toBe('30');
    const keyA = toBgmKeepProfileKey(curve([[0, 1], [4, 0.4]]));
    expect(keyA).toBe('c0-100_400-40');
    expect(toBgmKeepProfileKey(curve([[0, 1], [4, 0.41]]))).not.toBe(keyA);
    expect(toBgmKeepProfileKey(curve([[0, 1], [4.01, 0.4]]))).not.toBe(keyA);
  });
});

describe('S 字のカーブ', () => {
  const profile = curve([[1, 1], [3, 0], [5, 0.5]]);

  it('最初の点より前・最後の点より後は端の値。点の上では点の値、中点では半分', () => {
    expect(resolveBgmKeepRatioAt(profile, 0)).toBe(1);
    expect(resolveBgmKeepRatioAt(profile, 1)).toBe(1);
    expect(resolveBgmKeepRatioAt(profile, 2)).toBeCloseTo(0.5, 10);
    expect(resolveBgmKeepRatioAt(profile, 3)).toBeCloseTo(0, 10);
    expect(resolveBgmKeepRatioAt(profile, 4)).toBeCloseTo(0.25, 10);
    expect(resolveBgmKeepRatioAt(profile, 5)).toBe(0.5);
    expect(resolveBgmKeepRatioAt(profile, 99)).toBe(0.5);
  });

  it('点の近くでは傾きがほぼ 0（急に変わらない）。区間の中では単調で、行き過ぎない', () => {
    // 区間の 5% の所では、変化量の 1% 未満しか動かない（直線なら 5%）
    expect(1 - resolveBgmKeepRatioAt(profile, 1.1)).toBeLessThan(0.01);
    expect(resolveBgmKeepRatioAt(profile, 2.9)).toBeLessThan(0.01);
    let previous = 1;
    for (let sec = 1; sec <= 3; sec += 0.01) {
      const value = resolveBgmKeepRatioAt(profile, sec);
      expect(value).toBeLessThanOrEqual(previous + 1e-12);
      expect(value).toBeGreaterThanOrEqual(0);
      previous = value;
    }
  });

  it('続けて呼ぶ用のサンプラーは、時刻が戻っても正しい値を返す', () => {
    const sampler = createBgmKeepRatioSampler(profile);
    const forward = [0.5, 2, 4, 6].map((sec) => sampler(sec));
    const backward = [6, 4, 2, 0.5].map((sec) => sampler(sec));
    expect(backward).toEqual([...forward].reverse());
    expect(forward.map((v, i) => v - resolveBgmKeepRatioAt(profile, [0.5, 2, 4, 6][i]))).toEqual([0, 0, 0, 0]);
  });
});

describe('混ぜ直しとグラフの集計', () => {
  it('標本ごとにカーブの値で 声 + k ×（元 − 声）を作る（チャンネルごと・ブロックの境目もまたぐ）', () => {
    const sampleRate = 4000;
    const length = 12000; // 3 秒（4096 標本のブロックを 2 回またぐ）
    const original = [new Float32Array(length).fill(0.6), new Float32Array(length).fill(-0.6)];
    const voice = new Float32Array(length).fill(0.2);
    const profile = curve([[0.5, 1], [2.5, 0]]);
    const [left, right] = remixVoiceWithBackground(original, voice, profile, sampleRate);
    for (const sample of [0, 2000, 4095, 4096, 6000, 8192, 10000, 11999]) {
      const k = resolveBgmKeepRatioAt(profile, sample / sampleRate);
      expect(left[sample]).toBeCloseTo(0.2 + k * 0.4, 5);
      expect(right[sample]).toBeCloseTo(0.2 + k * -0.8, 5);
    }
    // 1.5 秒（中点）は半分残す
    expect(left[6000]).toBeCloseTo(0.4, 5);
    // 一定の数を渡したときは従来どおり
    expect(remixVoiceWithBackground(original, voice, 0.5)[0][0]).toBeCloseTo(0.4, 6);
  });

  it('グラフのまとめは、区間ごとの強さで求めた成分の合計と一致する', () => {
    const levels = {
      bucketSec: 0.5,
      vv: new Float32Array([0.04, 0.04, 0, 0, 0.04, 0]),
      bb: new Float32Array([0.16, 0.16, 0.16, 0.16, 0.16, 0.16]),
      vb: new Float32Array(6),
    };
    const profile = curve([[0, 1], [3, 0]]);
    const summary = summarizeVoiceNoise(levels, profile, 0, 3);
    let noiseAfter = 0;
    for (let i = 0; i < 6; i++) {
      noiseAfter += resolveVoiceNoiseEnergies(levels, i, resolveBgmKeepRatioAt(profile, (i + 0.5) * 0.5)).noiseAfter;
    }
    expect(summary.noiseAfterDb).toBeCloseTo(10 * Math.log10(noiseAfter / 6), 6);
    // 一定より強い所と弱い所が混ざるので、処理前と「すべて 0」の間になる
    expect(summary.noiseAfterDb).toBeLessThan(summary.noiseBeforeDb);
    expect(summary.noiseAfterDb).toBeGreaterThan(summarizeVoiceNoise(levels, 0, 0, 3).noiseAfterDb);
  });
});

describe('分離サービス（時間で変える）', () => {
  const file = new File(['x'], 'talk.mp4', { lastModified: 1 });

  beforeEach(() => {
    resetVoiceIsolationForTests();
    let created = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:mix-${created++}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    // 元の音 0.6（声 0.2 ＋ 背景 0.4）、48kHz で 2 秒
    setVoiceIsolationAudioDecoder(async () => [new Float32Array(96000).fill(0.6)]);
    setVoiceSeparationEngineFactory(async () => ({ separate: async (mono: Float32Array) => new Float32Array(mono.length).fill(0.2) }));
  });

  afterEach(() => {
    resetVoiceIsolationForTests();
    vi.restoreAllMocks();
  });

  async function readSample(mixFile: File, index: number): Promise<number> {
    const buf = await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(mixFile);
    });
    return new DataView(buf).getInt16(44 + index * 2, true) / 32767;
  }

  it('カードの点で混ぜ直した WAV を作り、素材の秒どおりにカーブを焼き込む。点ごとに別のキー', async () => {
    const settings = { bgmKeepRatio: 0.9, bgmKeepCurve: [{ sec: 0.5, keepRatio: 1 }, { sec: 1.5, keepRatio: 0 }] };
    const mix = await getMixedVoiceAudio(file, settings);
    expect(mix).not.toBeNull();
    expect(mix!.key).toBe(getMixedAudioKey(file, settings));
    expect(mix!.key).not.toBe(getMixedAudioKey(file, 0.9));
    expect(peekMixedVoiceAudio(file, settings)).toBe(mix);
    expect(peekMixedVoiceAudio(file, 0.9)).toBeNull();
    // 0.25 秒は元の音、1 秒（中点）は背景を半分、1.75 秒は声だけ
    expect(await readSample(mix!.file, 12000)).toBeCloseTo(0.6, 3);
    expect(await readSample(mix!.file, 48000)).toBeCloseTo(0.4, 3);
    expect(await readSample(mix!.file, 84000)).toBeCloseTo(0.2, 3);
  });

  it('点がすべて強さ 0%（残す割合 1）なら処理しない（元の音）', async () => {
    const settings = { bgmKeepCurve: [{ sec: 0, keepRatio: 1 }, { sec: 2, keepRatio: 1 }] };
    expect(await getMixedVoiceAudio(file, settings)).toBeNull();
    expect(peekMixedVoiceAudio(file, settings)).toBeNull();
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
  it('updateBgmKeepCurve は動画だけに整えて入れ、undefined で一定へ戻す（一定の値は残る）', () => {
    useMediaStore.setState({
      mediaItems: [createVideo({ bgmKeepRatio: 0.4 }), createVideo({ id: 'image-1', type: 'image' })],
    });
    useMediaStore.getState().updateBgmKeepCurve('video-1', [{ sec: 4, keepRatio: 0.2 }, { sec: 2.004, keepRatio: 0.8 }]);
    useMediaStore.getState().updateBgmKeepCurve('image-1', [{ sec: 0, keepRatio: 0 }]);
    expect(useMediaStore.getState().mediaItems[0].bgmKeepCurve).toEqual([{ sec: 2, keepRatio: 0.8 }, { sec: 4, keepRatio: 0.2 }]);
    expect(useMediaStore.getState().mediaItems[1].bgmKeepCurve).toBeUndefined();
    useMediaStore.getState().updateBgmKeepCurve('video-1', undefined);
    expect(useMediaStore.getState().mediaItems[0].bgmKeepCurve).toBeUndefined();
    expect(useMediaStore.getState().mediaItems[0].bgmKeepRatio).toBe(0.4);
  });

  it('分割・コピーしたカードも同じ点を持つ（素材の秒なので、分割しても位置がずれない）', () => {
    const points = [{ sec: 3, keepRatio: 0.9 }, { sec: 5, keepRatio: 0.1 }];
    const source = createVideo({ bgmKeepCurve: points, duration: 4 });
    useMediaStore.setState({ mediaItems: [source], isClipsLocked: false });
    useMediaStore.getState().splitMediaItem('video-1', 2);
    const halves = useMediaStore.getState().mediaItems;
    expect(halves.map((m) => m.bgmKeepCurve)).toEqual([points, points]);
    expect(halves.map((m) => [m.trimStart, m.trimEnd])).toEqual([[2, 4], [4, 6]]);
    useMediaStore.setState({ mediaItems: [source] });
    useMediaStore.getState().duplicateMediaItem('video-1');
    expect(useMediaStore.getState().mediaItems[1].bgmKeepCurve).toEqual(points);
  });
});

describe('カードの操作（時間で変える）', () => {
  beforeEach(() => {
    useCanvasStore.setState({ width: 1280, height: 720 });
  });

  // 素材 2〜6 秒を等倍、タイムライン 0〜4 秒
  function renderItem(overrides: Partial<ComponentProps<typeof ClipItem>> = {}) {
    const props: ComponentProps<typeof ClipItem> = {
      item: createVideo(),
      timelineRange: { start: 0, end: 4 },
      currentTime: 1,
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
      onUpdateBgmKeepCurve: vi.fn(),
      onSeekToTime: vi.fn(),
      onRequestBgmAnalysis: vi.fn(),
      ...overrides,
    };
    const result = render(<ClipItem {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /音量/ }));
    fireEvent.click(screen.getByRole('button', { name: /の除去$/ }));
    return { ...result, props };
  }

  const field = () => screen.getByTestId('clip-bgm-removal-video-1');

  it('「時間で変える」に切り替えると、いまの一定の値で使う範囲の両端に点を置く', () => {
    const { props } = renderItem({ item: createVideo({ bgmKeepRatio: 0.3 }) });
    expect(within(field()).getByRole('button', { name: '一定' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(field()).getByRole('button', { name: '時間で変える' }));
    expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith([{ sec: 2, keepRatio: 0.3 }, { sec: 6, keepRatio: 0.3 }]);
  });

  it('点ごとに強さを変え、再生位置に点を追加・移動・削除できる。強さの段にカーブと点を出す', () => {
    const points = [{ sec: 2, keepRatio: 0.7 }, { sec: 6, keepRatio: 0.1 }];
    const { props } = renderItem({ item: createVideo({ bgmKeepCurve: points }), currentTime: 2 });
    expect(within(field()).getByRole('button', { name: '時間で変える' })).toHaveAttribute('aria-pressed', 'true');
    // 一定のスライダーは出さず、点ごとのスライダーを出す
    expect(within(field()).queryByRole('slider', { name: '背景音の除去' })).not.toBeInTheDocument();
    const slider2 = within(field()).getByRole('slider', { name: '点 2（0:06.0）の背景音の除去の強さ' });
    expect(slider2).toHaveValue('90');
    fireEvent.change(slider2, { target: { value: '60' } });
    expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith([{ sec: 2, keepRatio: 0.7 }, { sec: 6, keepRatio: 0.4 }]);
    // 再生位置（素材 4 秒＝中点）に、その位置のカーブの値（強さ 30%→90% の中間 60%）で追加する
    fireEvent.click(within(field()).getByRole('button', { name: '再生位置に点を追加' }));
    expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith([...points, { sec: 4, keepRatio: 0.4 }]);
    fireEvent.click(within(field()).getByRole('button', { name: '点 1（0:02.0）を再生位置へ移す' }));
    expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith([points[1], { sec: 4, keepRatio: 0.7 }]);
    fireEvent.click(within(field()).getByRole('button', { name: '点 2（0:06.0）を消す' }));
    expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith([points[0]]);
    // 強さの段（分離の前でも出す）と、範囲内の点
    expect(screen.getByTestId('clip-bgm-strength-lane-video-1')).toHaveTextContent('30〜90%');
    expect(parseFloat(screen.getByTestId('clip-bgm-strength-point-video-1-0').style.left)).toBe(0);
    expect(parseFloat(screen.getByTestId('clip-bgm-strength-point-video-1-1').style.left)).toBe(100);
  });

  it('再生位置がカードの外なら点を置けない。点が 1 つなら消せない', () => {
    renderItem({ item: createVideo({ bgmKeepCurve: [{ sec: 3, keepRatio: 0.5 }] }), currentTime: 9 });
    expect(within(field()).getByRole('button', { name: '再生位置に点を追加' })).toBeDisabled();
    // グラフのタップで位置を選べるときは、そちらを案内する
    expect(within(field()).getByText(/グラフをタップしてこのカードの中の位置を選ぶと/)).toBeInTheDocument();
    expect(within(field()).getByRole('button', { name: '点 1（0:03.0）を消す' })).toBeDisabled();
    expect(within(field()).getByRole('button', { name: '点 1（0:03.0）を再生位置へ移す' })).toBeDisabled();
  });

  it('「一定」に戻すと点を消し、同じ画面で「時間で変える」に戻すと点を戻す。リセットは両方を消す', () => {
    const points = [{ sec: 2, keepRatio: 0.7 }, { sec: 6, keepRatio: 0.1 }];
    const { props, rerender } = renderItem({ item: createVideo({ bgmKeepRatio: 0.5, bgmKeepCurve: points }) });
    fireEvent.click(within(field()).getByRole('button', { name: '一定' }));
    expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith(undefined);
    rerender(<ClipItem {...props} item={createVideo({ bgmKeepRatio: 0.5 })} />);
    expect(within(field()).getByRole('slider', { name: '背景音の除去' })).toHaveValue('50');
    fireEvent.click(within(field()).getByRole('button', { name: '時間で変える' }));
    expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith(points);
    rerender(<ClipItem {...props} item={createVideo({ bgmKeepRatio: 0.5, bgmKeepCurve: points })} />);
    fireEvent.click(within(field()).getByRole('button', { name: '点ごとの除去の強さをリセット' }));
    expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith(undefined);
    expect(props.onUpdateBgmKeepRatio).toHaveBeenLastCalledWith(1);
  });

  it('分離し終えたら、声・背景音の段は区間ごとの強さで描く（強さの段も重ねる）', () => {
    const levels = { bucketSec: 0.5, vv: new Float32Array(20).fill(0.01), bb: new Float32Array(20).fill(0.04), vb: new Float32Array(20) };
    renderItem({
      item: createVideo({ bgmKeepCurve: [{ sec: 2, keepRatio: 1 }, { sec: 6, keepRatio: 0 }] }),
      bgmRemovalStatus: { state: 'ready' },
      bgmRemovalLevels: levels,
    });
    expect(screen.getByTestId('clip-bgm-noise-lane-video-1')).toBeInTheDocument();
    expect(screen.getByTestId('clip-bgm-strength-lane-video-1')).toHaveTextContent('0〜100%');
    const expected = summarizeVoiceNoise(levels, curve([[2, 1], [6, 0]]), 2, 6);
    const change = Math.round(expected.noiseAfterDb - expected.noiseBeforeDb);
    expect(screen.getByTestId('clip-bgm-noise-lane-video-1')).toHaveTextContent(`変化 ${change}dB`);
  });

  // グラフの横幅を 400px とみなす（jsdom はレイアウトしないので getBoundingClientRect を置き換える）
  function tapChart(x: number) {
    const tap = screen.getByTestId('clip-bgm-level-tap-video-1');
    vi.spyOn(tap, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 100, right: 400, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.click(tap, { clientX: x });
  }

  it('グラフをタップすると、その位置（素材の秒 → タイムラインの時刻）へプレビューを動かす。点の近くなら点の位置へ', () => {
    // 素材 2〜6 秒を 2 倍速（タイムライン 10〜12 秒）
    const item = createVideo({
      bgmKeepCurve: [{ sec: 2, keepRatio: 1 }, { sec: 5, keepRatio: 0 }], playbackSpeed: 2, duration: 2,
    });
    const { props } = renderItem({ item, timelineRange: { start: 10, end: 12 }, currentTime: 10 });
    // 横 25% → 素材 3 秒 → カード内 0.5 秒 → 10.5 秒
    tapChart(100);
    expect(props.onSeekToTime).toHaveBeenLastCalledWith(10.5);
    // 点 2（素材 5 秒 = 横 75% = 300px）の 10px 横 → 点の位置（素材 5 秒 → 11.5 秒）
    tapChart(310);
    expect(props.onSeekToTime).toHaveBeenLastCalledWith(11.5);
    // 右端は次のカードの先頭にならないよう、わずかに手前
    tapChart(400);
    expect(props.onSeekToTime).toHaveBeenLastCalledWith(11.98);
  });

  describe('スマホ幅（767px 以下）', () => {
    beforeEach(() => {
      vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
        matches: query === '(max-width: 767px)',
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }));
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const points = [{ sec: 2, keepRatio: 0.7 }, { sec: 4, keepRatio: 0 }, { sec: 6, keepRatio: 0.1 }];

    it('点は 1 行のボタンで並べ、選んだ点 1 つだけにスライダーと操作ボタンを出す（最初は先頭の点）', () => {
      renderItem({ item: createVideo({ bgmKeepCurve: points }) });
      const chips = within(field()).getByRole('group', { name: '除去の強さの点（選んで編集）' });
      expect(within(chips).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
        '点 1（0:02.0）背景音 30%', '点 2（0:04.0）背景音 100%', '点 3（0:06.0）背景音 90%',
      ]);
      expect(within(chips).getByRole('button', { name: /点 1/ })).toHaveAttribute('aria-pressed', 'true');
      expect(within(field()).getAllByRole('slider')).toHaveLength(1);
      expect(within(field()).getByRole('slider', { name: '点 1（0:02.0）の背景音の除去の強さ' })).toBeInTheDocument();
      expect(within(field()).getByRole('button', { name: '点 1（0:02.0）を消す' })).toHaveTextContent('この点を消す');
      // グラフでも選んだ点を大きく出す
      expect(screen.getByTestId('clip-bgm-strength-point-video-1-0')).toHaveAttribute('data-selected', 'true');
    });

    it('点のボタンを押すとその点を選んでプレビューを点の位置へ動かし、その点の強さを変えられる', () => {
      const { props } = renderItem({ item: createVideo({ bgmKeepCurve: points }) });
      fireEvent.click(within(field()).getByRole('button', { name: '点 3（0:06.0）背景音 90%' }));
      expect(props.onSeekToTime).toHaveBeenLastCalledWith(3.98);
      expect(within(field()).getAllByRole('slider')).toHaveLength(1);
      fireEvent.change(within(field()).getByRole('slider', { name: '点 3（0:06.0）の背景音の除去の強さ' }), { target: { value: '40' } });
      expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith([points[0], points[1], { sec: 6, keepRatio: 0.6 }]);
      expect(screen.getByTestId('clip-bgm-strength-point-video-1-2')).toHaveAttribute('data-selected', 'true');
    });

    it('グラフの点の近くをタップしても、その点を選ぶ', () => {
      renderItem({ item: createVideo({ bgmKeepCurve: points }) });
      tapChart(205); // 点 2（素材 4 秒 = 200px）の近く
      expect(within(field()).getByRole('slider', { name: '点 2（0:04.0）の背景音の除去の強さ' })).toBeInTheDocument();
    });

    it('追加した点・移した点を選び、消したら隣の点を選ぶ', () => {
      const { props, rerender } = renderItem({ item: createVideo({ bgmKeepCurve: points }), currentTime: 1 });
      fireEvent.click(within(field()).getByRole('button', { name: '再生位置に点を追加' }));
      const added = [...points, { sec: 3, keepRatio: 0.35 }];
      expect(props.onUpdateBgmKeepCurve).toHaveBeenLastCalledWith(added);
      rerender(<ClipItem {...props} item={createVideo({ bgmKeepCurve: added })} />);
      expect(within(field()).getByRole('slider', { name: '点 2（0:03.0）の背景音の除去の強さ' })).toBeInTheDocument();
      fireEvent.click(within(field()).getByRole('button', { name: '点 2（0:03.0）を消す' }));
      rerender(<ClipItem {...props} item={createVideo({ bgmKeepCurve: points })} />);
      expect(within(field()).getByRole('slider', { name: '点 1（0:02.0）の背景音の除去の強さ' })).toBeInTheDocument();
    });
  });
});
