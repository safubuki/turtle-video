/**
 * @file audioEffects.test.ts
 * @description 音声エフェクトの設定値（保存データの読み取り・個別と一括の優先順位・響きの残し方）とストア操作。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { AudioEffectLayer, AudioEffectPresetId, AudioEffectSettings, MediaItem, NarrationClip } from '../types';
import {
  AUDIO_EFFECT_GROUPS,
  AUDIO_EFFECT_PRESETS,
  buildAudioEffectKey,
  canVideoClipRingOut,
  createAudioEffectSettings,
  DEFAULT_BULK_AUDIO_EFFECT,
  describeAudioEffect,
  findAudioEffectLayer,
  getAudioEffectTailSec,
  normalizeAudioEffectSettings,
  normalizeBulkAudioEffect,
  replaceAudioEffectLayer,
  resolveAudioEffect,
  resolveAudioEffectTailGain,
} from '../utils/audioEffects';
import { useAudioStore } from '../stores/audioStore';
import { useMediaStore } from '../stores/mediaStore';

const layer = (preset: AudioEffectPresetId, strength = 0.7, noise = 0.4): AudioEffectLayer => ({ preset, strength, noise });
const radio: AudioEffectSettings = { layers: [layer('radio')] };
const stadium: AudioEffectSettings = { layers: [layer('stadium')] };
const NONE: AudioEffectSettings = { layers: [] };

function createVideo(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'v1', file: new File(['x'], 'v.mp4', { type: 'video/mp4' }), type: 'video', url: 'blob:v', volume: 1,
    isMuted: false, fadeIn: false, fadeOut: false, fadeInDuration: 1, fadeOutDuration: 1, duration: 5,
    originalDuration: 5, trimStart: 0, trimEnd: 5, scale: 1, positionX: 0, positionY: 0,
    isTransformOpen: false, isLocked: false, ...overrides,
  };
}

function createClip(id: string, overrides: Partial<NarrationClip> = {}): NarrationClip {
  return {
    id, sourceType: 'file', file: new File(['x'], `${id}.wav`, { type: 'audio/wav' }), url: `blob:${id}`,
    startTime: 0, volume: 1, isMuted: false, trimStart: 0, trimEnd: 4, duration: 4, isAiEditable: false, ...overrides,
  };
}

describe('音声エフェクトの一覧', () => {
  it('id は重複せず、すべてどれかの分類に入る', () => {
    const ids = AUDIO_EFFECT_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    const groups = new Set(AUDIO_EFFECT_GROUPS.map((group) => group.id));
    expect(AUDIO_EFFECT_PRESETS.every((preset) => groups.has(preset.group))).toBe(true);
  });

  it('選ぶ画面のタイル（「なし」と合わせて 3 列 × 3 段）に収まる数と、名前の長さにする', () => {
    for (const group of AUDIO_EFFECT_GROUPS) {
      const count = AUDIO_EFFECT_PRESETS.filter((preset) => preset.group === group.id).length;
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(8);
    }
    expect(AUDIO_EFFECT_PRESETS.filter((preset) => preset.shortLabel.length > 6)).toEqual([]);
  });
});

describe('重ね方', () => {
  it('選んだ順に関係なく、声 → 機器 → 場所 → 音質の順に並べる。同じ分類は 1 つだけ', () => {
    const presets = (settings: AudioEffectSettings) => settings.layers.map((item) => item.preset);
    expect(presets(createAudioEffectSettings('bass', 'stadium', 'voiceHigh', 'megaphone')))
      .toEqual(['voiceHigh', 'megaphone', 'stadium', 'bass']);
    expect(presets(createAudioEffectSettings('radio', 'phone'))).toEqual(['radio']);
  });

  it('1 つの分類だけを入れ替え・取り外しでき、ほかの分類の強さは変わらない', () => {
    const combo: AudioEffectSettings = { layers: [layer('voiceHigh', 0.3), layer('stadium', 0.5, 0.1)] };
    const added = replaceAudioEffectLayer(combo, 'device', layer('megaphone', 0.9));
    expect(added.layers).toEqual([layer('voiceHigh', 0.3), layer('megaphone', 0.9), layer('stadium', 0.5, 0.1)]);
    expect(replaceAudioEffectLayer(added, 'device', layer('phone')).layers[1]).toEqual(layer('phone'));
    expect(replaceAudioEffectLayer(added, 'voice', null).layers.map((item) => item.preset)).toEqual(['megaphone', 'stadium']);
    expect(replaceAudioEffectLayer(null, 'voice', null)).toEqual(NONE);
    expect(findAudioEffectLayer(added, 'space')).toEqual(layer('stadium', 0.5, 0.1));
    expect(findAudioEffectLayer(added, 'tone')).toBeNull();
  });

  it('名前は組み合わせを並べ、長いときは縮める', () => {
    const combo = createAudioEffectSettings('voiceHigh', 'megaphone', 'stadium');
    expect(describeAudioEffect(combo)).toBe('高い声＋拡声器＋スタジアム');
    expect(describeAudioEffect(combo, 8)).toBe('高い声＋ほか2');
    expect(describeAudioEffect(NONE)).toBeNull();
    expect(describeAudioEffect(undefined)).toBeNull();
  });
});

describe('保存データの読み取り', () => {
  it('1 種類だけを直接持つ以前の形式も読める', () => {
    expect(normalizeAudioEffectSettings({ preset: 'phone', strength: 0.5, noise: 0.2 })).toEqual({ layers: [layer('phone', 0.5, 0.2)] });
    expect(normalizeAudioEffectSettings({ preset: 'none', strength: 0.5, noise: 0.5 })).toEqual(NONE);
    expect(normalizeBulkAudioEffect({ enabled: true, effect: { preset: 'none', strength: 1, noise: 1 } })).toEqual({ enabled: true });
  });

  it('知らないエフェクト・壊れた値は除き、1 つも残らなければ未設定にする。強さは範囲に収める', () => {
    expect(normalizeAudioEffectSettings(undefined)).toBeUndefined();
    expect(normalizeAudioEffectSettings('radio')).toBeUndefined();
    expect(normalizeAudioEffectSettings({})).toBeUndefined();
    expect(normalizeAudioEffectSettings({ preset: 'future-effect', strength: 1, noise: 1 })).toBeUndefined();
    expect(normalizeAudioEffectSettings({ layers: [{ preset: 'future-effect' }, null] })).toBeUndefined();
    expect(normalizeAudioEffectSettings({ layers: [{ preset: 'future-effect' }, { preset: 'phone', strength: 9, noise: -3 }] }))
      .toEqual({ layers: [layer('phone', 1, 0)] });
    expect(normalizeAudioEffectSettings({ layers: [{ preset: 'phone' }] })).toEqual(createAudioEffectSettings('phone'));
    expect(normalizeAudioEffectSettings(NONE)).toEqual(NONE);
  });

  it('一括設定は OFF でも選んだ種類を覚え、「なし」は未選択として扱う', () => {
    expect(normalizeBulkAudioEffect(null)).toEqual({ enabled: false });
    expect(normalizeBulkAudioEffect({ enabled: false, effect: radio })).toEqual({ enabled: false, effect: radio });
    expect(normalizeBulkAudioEffect({ enabled: true, effect: NONE })).toEqual({ enabled: true });
  });
});

describe('どのエフェクトが掛かるか', () => {
  it('個別 → 一括の順に決め、個別の「なし」は一括を打ち消す（混ぜない）', () => {
    const bulk = { enabled: true, effect: stadium };
    expect(resolveAudioEffect(undefined, bulk)).toBe(stadium);
    expect(resolveAudioEffect(radio, bulk)).toBe(radio);
    expect(resolveAudioEffect(NONE, bulk)).toBeNull();
    expect(resolveAudioEffect(undefined, { ...bulk, enabled: false })).toBeNull();
    expect(resolveAudioEffect(undefined, { enabled: true })).toBeNull();
  });

  it('強さ 0% は元の音。ただし環境音のあるエフェクトは、環境音だけを足せる', () => {
    expect(resolveAudioEffect({ layers: [layer('hall')] }, null)).not.toBeNull();
    expect(resolveAudioEffect({ layers: [layer('hall', 0)] }, null)).toBeNull();
    expect(resolveAudioEffect({ layers: [layer('radio', 0, 0)] }, null)).toBeNull();
    expect(resolveAudioEffect({ layers: [layer('radio', 0)] }, null)).not.toBeNull();
    expect(resolveAudioEffect({ layers: [layer('radio', 0, 0), layer('hall')] }, null)).not.toBeNull();
  });
});

describe('音が終わったあとの響き', () => {
  it('響くエフェクトだけ、決まった秒数で直線的に 0 へ下がる', () => {
    const tail = getAudioEffectTailSec(stadium);
    expect(tail).toBeGreaterThan(1);
    expect(resolveAudioEffectTailGain(stadium, 0)).toBe(1);
    expect(resolveAudioEffectTailGain(stadium, tail / 2)).toBeCloseTo(0.5, 6);
    expect(resolveAudioEffectTailGain(stadium, tail)).toBe(0);
    expect(resolveAudioEffectTailGain(stadium, -0.1)).toBe(0);
    expect(resolveAudioEffectTailGain(radio, 0)).toBe(0);
    expect(resolveAudioEffectTailGain({ layers: [layer('stadium', 0)] }, 0)).toBe(0);
    expect(resolveAudioEffectTailGain(null, 0)).toBe(0);
  });

  it('重ねると余韻も延びるが、3 秒までにする', () => {
    const tailOf = (...presets: AudioEffectPresetId[]) => getAudioEffectTailSec(createAudioEffectSettings(...presets));
    expect(tailOf('megaphone', 'bath')).toBeCloseTo(tailOf('megaphone') + tailOf('bath'), 6);
    expect(tailOf('megaphone', 'cave')).toBe(3);
  });

  it('フェードアウト・ディゾルブ・2 画面表示・画像では、響きを次のカードへ残さない', () => {
    const next = createVideo({ id: 'v2' });
    expect(canVideoClipRingOut([createVideo(), next], 0)).toBe(true);
    expect(canVideoClipRingOut([createVideo({ fadeOut: true }), next], 0)).toBe(false);
    expect(canVideoClipRingOut([createVideo({ transitionToNext: { type: 'dissolve', duration: 1 } }), next], 0)).toBe(false);
    expect(canVideoClipRingOut([createVideo({ transitionToNext: { type: 'fade-black', duration: 1 } }), next], 0)).toBe(true);
    const compare = createVideo({
      splitCompareToNext: {
        layout: 'horizontal', divider: 'straight', fit: 'cover', lineColor: 'white',
        fadeIn: false, fadeOut: false, fadeInDuration: 1, fadeOutDuration: 1,
      },
    });
    expect(canVideoClipRingOut([compare, next], 0)).toBe(false);
    expect(canVideoClipRingOut([compare, next], 1)).toBe(false);
    expect(canVideoClipRingOut([createVideo({ type: 'image' })], 0)).toBe(false);
    expect(canVideoClipRingOut([], 0)).toBe(false);
  });
});

describe('変更検知のキー', () => {
  it('種類・強さ・環境音のどれが変わっても変わり、未設定は空', () => {
    const combo = createAudioEffectSettings('radio', 'stadium');
    const keys = [undefined, NONE, radio, { layers: [layer('radio', 0.5)] }, { layers: [layer('radio', 0.7, 0)] }, stadium, combo].map(buildAudioEffectKey);
    expect(keys[0]).toBe('');
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('ストア操作', () => {
  beforeEach(() => {
    useMediaStore.setState({
      mediaItems: [createVideo(), createVideo({ id: 'img', type: 'image' })],
      bulkVideoAudioEffect: DEFAULT_BULK_AUDIO_EFFECT,
    });
    useAudioStore.setState({
      bgmClips: [createClip('bgmclip_1')],
      narrations: [createClip('narration_1')],
      bulkBgmAudioEffect: DEFAULT_BULK_AUDIO_EFFECT,
      bulkNarrationAudioEffect: DEFAULT_BULK_AUDIO_EFFECT,
    });
  });

  it('動画だけに個別のエフェクトを付け、まとめて外せる', () => {
    useMediaStore.getState().updateAudioEffect('v1', radio);
    useMediaStore.getState().updateAudioEffect('img', radio);
    expect(useMediaStore.getState().mediaItems.map((item) => item.audioEffect)).toEqual([radio, undefined]);
    useMediaStore.getState().clearVideoAudioEffects();
    expect(useMediaStore.getState().mediaItems[0].audioEffect).toBeUndefined();
  });

  it('一括を ON/OFF してもカードの個別設定と、一括で選んだ種類は残る', () => {
    useMediaStore.getState().updateAudioEffect('v1', radio);
    useMediaStore.getState().setBulkVideoAudioEffect({ effect: stadium });
    useMediaStore.getState().setBulkVideoAudioEffect({ enabled: true });
    useMediaStore.getState().setBulkVideoAudioEffect({ enabled: false });
    expect(useMediaStore.getState().bulkVideoAudioEffect).toEqual({ enabled: false, effect: stadium });
    expect(useMediaStore.getState().mediaItems[0].audioEffect).toEqual(radio);
    useMediaStore.getState().setBulkVideoAudioEffect({ effect: undefined });
    expect(useMediaStore.getState().bulkVideoAudioEffect.effect).toBeUndefined();
  });

  it('BGM とナレーションは互いに影響しない', () => {
    const store = useAudioStore.getState();
    store.setBulkBgmAudioEffect({ enabled: true, effect: stadium });
    store.updateNarrationAudioEffect('narration_1', radio);
    let state = useAudioStore.getState();
    expect(state.bulkNarrationAudioEffect.enabled).toBe(false);
    expect(state.bgmClips[0].audioEffect).toBeUndefined();
    expect(state.narrations[0].audioEffect).toEqual(radio);

    store.updateBgmClipAudioEffect('bgmclip_1', radio);
    store.clearNarrationAudioEffects();
    state = useAudioStore.getState();
    expect(state.bgmClips[0].audioEffect).toEqual(radio);
    expect(state.narrations[0].audioEffect).toBeUndefined();
    store.clearBgmAudioEffects();
    expect(useAudioStore.getState().bgmClips[0].audioEffect).toBeUndefined();
  });

  it('ナレーションを分割すると、前半・後半とも同じエフェクトのまま', () => {
    useAudioStore.getState().updateNarrationAudioEffect('narration_1', radio);
    useAudioStore.getState().splitNarration('narration_1', 2);
    expect(useAudioStore.getState().narrations.map((clip) => clip.audioEffect)).toEqual([radio, radio]);
  });

  it('一括クリア用の初期化で、一括エフェクトも元へ戻る', () => {
    useMediaStore.getState().setBulkVideoAudioEffect({ enabled: true, effect: radio });
    useAudioStore.getState().setBulkBgmAudioEffect({ enabled: true, effect: radio });
    useAudioStore.getState().setBulkNarrationAudioEffect({ enabled: true, effect: radio });
    useMediaStore.getState().resetBulkVideoAudioSettings();
    useAudioStore.getState().resetBulkAudioSettings();
    expect(useMediaStore.getState().bulkVideoAudioEffect).toEqual(DEFAULT_BULK_AUDIO_EFFECT);
    expect(useAudioStore.getState().bulkBgmAudioEffect).toEqual(DEFAULT_BULK_AUDIO_EFFECT);
    expect(useAudioStore.getState().bulkNarrationAudioEffect).toEqual(DEFAULT_BULK_AUDIO_EFFECT);
  });
});
