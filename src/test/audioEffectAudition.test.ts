/**
 * @file audioEffectAudition.test.ts
 * @description 音声エフェクトの試聴: 鳴らす範囲・くり返し・種類の切り替え・片付け。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveAuditionRange, startAudioEffectAudition } from '../utils/audioEffectAudition';
import { prepareAudioEffect } from '../utils/audioEffectGraph';
import { releaseLiveAudioEffect, syncLiveAudioEffect } from '../utils/audioEffectLiveChain';
import { createAudioEffectSettings } from '../utils/audioEffects';

vi.mock('../utils/audioEffectLiveChain', () => ({ syncLiveAudioEffect: vi.fn(), releaseLiveAudioEffect: vi.fn() }));
vi.mock('../utils/audioEffectGraph', async (importOriginal) => ({
  ...await importOriginal<typeof import('../utils/audioEffectGraph')>(),
  prepareAudioEffect: vi.fn(() => true),
}));

class FakeAudio {
  static last: FakeAudio;
  static playResult: () => Promise<void> = () => Promise.resolve();
  currentTime = 0;
  paused = true;
  ended = false;
  preload = '';
  played: number[] = [];
  constructor(public src: string) { FakeAudio.last = this; }
  play() { this.paused = false; this.played.push(this.currentTime); return FakeAudio.playResult(); }
  pause() { this.paused = true; }
  load() {}
  removeAttribute() { this.src = ''; }
}
const closeContext = vi.fn(() => Promise.resolve());
class FakeContext {
  destination = {};
  resume = () => Promise.resolve();
  close = closeContext;
  createMediaElementSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  createGain = () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() });
}

const source = { url: 'blob:a', startSec: 3, endSec: 20, volume: 1 };
const phone = createAudioEffectSettings('phone');
const start = (settings: Parameters<typeof startAudioEffectAudition>[0]['settings'] = phone) => {
  const onStop = vi.fn();
  return { onStop, audition: startAudioEffectAudition({ source, settings, onStop }), element: FakeAudio.last };
};

describe('音声エフェクトの試聴', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.mocked(prepareAudioEffect).mockReturnValue(true);
    FakeAudio.playResult = () => Promise.resolve();
    vi.stubGlobal('Audio', FakeAudio);
    vi.spyOn(window, 'AudioContext').mockImplementation(FakeContext as unknown as typeof AudioContext);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('再生位置がカードの中ならそこから、終わり際や外なら先頭から鳴らす', () => {
    expect(resolveAuditionRange(8, 2, 20)).toEqual({ startSec: 8, endSec: 20 });
    expect(resolveAuditionRange(19.5, 2, 20)).toEqual({ startSec: 2, endSec: 20 });
    expect(resolveAuditionRange(null, 2, 20)).toEqual({ startSec: 2, endSec: 20 });
  });

  it('短い区間を、同じ所からくり返す', () => {
    const { audition, element } = start();
    expect(element.played).toEqual([3]);
    element.currentTime = 9.01;
    vi.advanceTimersByTime(60);
    expect(element.paused).toBe(true);
    vi.advanceTimersByTime(500);
    expect(element.played).toEqual([3, 3]);
    audition.stop();
  });

  it('種類を替えると同じ所から鳴らし直し、強さだけなら鳴らしたまま変える', () => {
    const { audition, element } = start();
    element.currentTime = 5;
    const stronger = { layers: phone.layers.map((layer) => ({ ...layer, strength: 1 })) };
    audition.update(stronger);
    expect(element.played).toEqual([3]);
    expect(syncLiveAudioEffect).toHaveBeenLastCalledWith(expect.objectContaining({ settings: stronger }));
    audition.update(createAudioEffectSettings('phone', 'stadium'));
    expect(element.played).toEqual([3, 3]);
    audition.stop();
  });

  it('ボイスチェンジャーの読み込みを待ってから鳴らし、読み込めなくても鳴らす', () => {
    vi.mocked(prepareAudioEffect).mockReturnValue(false);
    const { audition, element } = start(createAudioEffectSettings('voiceLow'));
    vi.advanceTimersByTime(500);
    expect(element.played).toEqual([]);
    vi.advanceTimersByTime(2000);
    expect(element.played).toEqual([3]);
    audition.stop();
  });

  it('止めると片付け、別の試聴を始めたら前のものは止まる', () => {
    const first = start();
    const second = start();
    expect(first.onStop).toHaveBeenCalledWith('ended');
    expect(first.element.paused).toBe(true);
    second.audition.stop();
    second.audition.stop();
    expect(second.onStop).toHaveBeenCalledTimes(1);
    expect(releaseLiveAudioEffect).toHaveBeenCalledTimes(2);
    expect(closeContext).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(5000);
    expect(second.element.played).toEqual([3]);
  });

  it('止め忘れても鳴り続けず、鳴らせない素材は失敗として知らせる', async () => {
    const forgotten = start();
    for (let i = 0; i < 20; i += 1) {
      forgotten.element.currentTime = 9.5;
      vi.advanceTimersByTime(1000);
    }
    expect(forgotten.onStop).toHaveBeenCalledWith('ended');

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    FakeAudio.playResult = () => Promise.reject(new DOMException('x', 'NotSupportedError'));
    const broken = start();
    await vi.advanceTimersByTimeAsync(10);
    expect(broken.onStop).toHaveBeenCalledWith('failed');
    warn.mockRestore();
  });
});
