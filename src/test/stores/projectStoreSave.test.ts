import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioEffectSettings, AudioTrack, CaptionSettings, MediaItem, NarrationClip } from '../../types';
import type { ProjectPersistenceHealthSnapshot } from '../../stores/projectPersistenceHealth';

const mocks = vi.hoisted(() => ({
  saveProject: vi.fn(),
  loadProject: vi.fn(),
  deleteProject: vi.fn(),
  deleteAllProjects: vi.fn(),
  resetProjectDatabase: vi.fn(),
  getAutoSaveSummary: vi.fn(),
  getManualProjectSummaries: vi.fn(),
  renameManualProject: vi.fn(),
  deleteManualProjects: vi.fn(),
  getStorageEstimate: vi.fn(),
  fileToArrayBuffer: vi.fn(),
  blobUrlToArrayBuffer: vi.fn(),
  arrayBufferToFile: vi.fn(),
}));

vi.mock('../../utils/indexedDB', () => ({
  saveProject: mocks.saveProject,
  loadProject: mocks.loadProject,
  deleteProject: mocks.deleteProject,
  deleteAllProjects: mocks.deleteAllProjects,
  resetProjectDatabase: mocks.resetProjectDatabase,
  getAutoSaveSummary: mocks.getAutoSaveSummary,
  getManualProjectSummaries: mocks.getManualProjectSummaries,
  renameManualProject: mocks.renameManualProject,
  deleteManualProjects: mocks.deleteManualProjects,
  getStorageEstimate: mocks.getStorageEstimate,
  fileToArrayBuffer: mocks.fileToArrayBuffer,
  blobUrlToArrayBuffer: mocks.blobUrlToArrayBuffer,
  arrayBufferToFile: mocks.arrayBufferToFile,
}));

import { useProjectStore, isStorageQuotaError } from '../../stores/projectStore';
import { useAudioStore } from '../../stores/audioStore';
import { useMediaStore } from '../../stores/mediaStore';
import { useCanvasStore } from '../../stores/canvasStore';
import { useOverlayStore } from '../../stores/overlayStore';
import { DEFAULT_WATERMARK_OVERLAY } from '../../utils/watermarkOverlay';
import { DEFAULT_ENDROLL_OVERLAY } from '../../utils/endrollOverlay';
import {
  createIndexedDbProjectPersistenceAdapter,
  setProjectPersistenceAdapter,
  type ProjectData,
  type ProjectPersistenceAdapter,
} from '../../stores/projectPersistence';
import { appleSafariSaveRuntime } from '../../flavors/apple-safari/appleSafariSaveRuntime';
import { standardSaveRuntime } from '../../flavors/standard/standardSaveRuntime';
import { resolveMediaPosition } from '../../utils/mediaPan';
import { resolveMediaStretchFactor } from '../../utils/mediaStretch';
import { createMediaZoomRangePatch, resolveMediaScaleFactor } from '../../utils/mediaZoom';

const defaultCaptionSettings: CaptionSettings = {
  enabled: true,
  fontSize: 'medium',
  fontStyle: 'gothic',
  fontColor: '#FFFFFF',
  strokeColor: '#000000',
  strokeWidth: 2,
  position: 'bottom',
  blur: 0,
  backgroundEnabled: false,
  backgroundColor: '#000000',
  backgroundOpacity: 0.45,
  backgroundRadius: 16,
  bulkFadeIn: false,
  bulkFadeOut: false,
  bulkFadeInDuration: 0.5,
  bulkFadeOutDuration: 0.5,
};

function createCaption(id = 'caption-1') {
  return {
    id,
    text: 'sample',
    startTime: 0,
    endTime: 1,
    fadeIn: false,
    fadeOut: false,
    fadeInDuration: 0.5,
    fadeOutDuration: 0.5,
  };
}

function createMediaItem(fileName: string, type: 'video' | 'image' = 'video'): MediaItem {
  const fileType = type === 'video' ? 'video/mp4' : 'image/png';
  return {
    id: `${type}-${fileName}`,
    file: new File(['dummy'], fileName, { type: fileType }),
    fileData: undefined,
    type,
    url: `blob:${fileName}`,
    volume: 1,
    isMuted: false,
    fadeIn: false,
    fadeOut: false,
    fadeInDuration: 1,
    fadeOutDuration: 1,
    duration: type === 'image' ? 5 : 10,
    originalDuration: type === 'image' ? 5 : 10,
    trimStart: 0,
    trimEnd: type === 'image' ? 5 : 10,
    scale: 1,
    positionX: 0,
    positionY: 0,
    isTransformOpen: false,
    isLocked: false,
  };
}

function createAudioTrack(fileName = 'bgm.mp3', overrides: Partial<AudioTrack> = {}): AudioTrack {
  return {
    file: overrides.file ?? new File(['bgm'], fileName, { type: 'audio/mpeg' }),
    url: overrides.url ?? `blob:${fileName}`,
    blobUrl: overrides.blobUrl,
    startPoint: overrides.startPoint ?? 0,
    delay: overrides.delay ?? 0,
    volume: overrides.volume ?? 1,
    fadeIn: overrides.fadeIn ?? false,
    fadeOut: overrides.fadeOut ?? false,
    fadeInDuration: overrides.fadeInDuration ?? 0.5,
    fadeOutDuration: overrides.fadeOutDuration ?? 0.5,
    duration: overrides.duration ?? 12,
    isAi: overrides.isAi ?? false,
  };
}

function createNarrationClip(id: string, overrides: Partial<NarrationClip> = {}): NarrationClip {
  const duration = overrides.duration ?? 4;
  return {
    id,
    sourceType: overrides.sourceType ?? 'file',
    file: overrides.file ?? new File(['narration'], `${id}.wav`, { type: 'audio/wav' }),
    url: overrides.url ?? `blob:${id}`,
    blobUrl: overrides.blobUrl,
    startTime: overrides.startTime ?? 0,
    volume: overrides.volume ?? 1,
    isMuted: overrides.isMuted ?? false,
    trimStart: overrides.trimStart ?? 0,
    trimEnd: overrides.trimEnd ?? duration,
    duration,
    isAiEditable: overrides.isAiEditable ?? false,
    aiScript: overrides.aiScript,
    aiScriptPrompt: overrides.aiScriptPrompt,
    aiVoice: overrides.aiVoice,
    aiVoiceStyle: overrides.aiVoiceStyle,
    aiTtsEngine: overrides.aiTtsEngine,
    aiTtsTone: overrides.aiTtsTone,
    aiTtsPace: overrides.aiTtsPace,
    aiTtsStyleDetail: overrides.aiTtsStyleDetail,
    aiSecondVoice: overrides.aiSecondVoice,
    aiSecondDelivery: overrides.aiSecondDelivery,
  };
}

describe('projectStore save behavior', () => {
  it('色合い（手動調整・自動補正）を手動保存/自動保存して復元し、未設定や壊れた値は補正なしで読む', async () => {
    const match = { matrix: [1.05, 0.01, 0, 0, 0.98, 0.02, 0, 0, 1.1], offset: [0.01, -0.02, 0.03], strength: 70 };
    const items = [
      {
        ...createMediaItem('graded.mp4'),
        colorAdjust: { brightness: 10, contrast: -5, saturation: 0, temperature: 20, tint: 0 },
        colorMatch: match,
      },
      createMediaItem('plain.png', 'image'),
      // 形の壊れた補正（旧版・手作業の改変など）は補正なしとして読む
      { ...createMediaItem('broken.png', 'image'), colorMatch: { matrix: [1, 2], offset: [0, 0, 0], strength: 100 } },
    ];
    for (const mode of ['manual', 'auto'] as const) {
      const save = mode === 'manual' ? useProjectStore.getState().saveProjectManual : useProjectStore.getState().saveProjectAuto;
      await save(items, false, null, false, [], false, [], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      expect(saved.mediaItems[0]).toMatchObject({ colorAdjust: items[0].colorAdjust, colorMatch: match });
      expect(saved.mediaItems[1].colorAdjust).toBeUndefined();
      expect(saved.mediaItems[1].colorMatch).toBeUndefined();
      expect(saved.mediaItems[2].colorMatch).toBeUndefined();
      mocks.loadProject.mockResolvedValueOnce(saved);
      const loaded = await useProjectStore.getState().loadProjectFromSlot(mode);
      expect(loaded!.mediaItems[0]).toMatchObject({ colorAdjust: items[0].colorAdjust, colorMatch: match });
      expect(loaded!.mediaItems[1].colorAdjust).toBeUndefined();
      expect(loaded!.mediaItems[1].colorMatch).toBeNull();
      expect(loaded!.mediaItems[2].colorMatch).toBeNull();
    }
  });

  it('キャプションとナレーションの紐づけを手動保存/自動保存して復元し、旧データは紐づけなしで読む', async () => {
    const caption = { id: 'c1', text: 'こんにちは', startTime: 1, endTime: 2, fadeIn: false, fadeOut: false, fadeInDuration: 0.5, fadeOutDuration: 0.5 };
    const items = [createMediaItem('scene.mp4')];
    for (const mode of ['manual', 'auto'] as const) {
      const save = mode === 'manual' ? useProjectStore.getState().saveProjectManual : useProjectStore.getState().saveProjectAuto;
      await save(items, false, null, false, [], false, [{ ...caption, narrationId: 'n1' }, { ...caption, id: 'c2' }], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      mocks.loadProject.mockResolvedValueOnce(saved);
      const loaded = await useProjectStore.getState().loadProjectFromSlot(mode);
      expect(loaded!.captions.map((item) => item.narrationId)).toEqual(['n1', undefined]);
    }
  });

  it('全体の色合い一括設定を手動保存/自動保存して復元し、旧データ未保存時は OFF で読む', async () => {
    const bulkAdjust = { brightness: -8, contrast: 22, saturation: -20, temperature: -30, tint: -65 };
    useMediaStore.setState({ bulkColorEnabled: true, bulkColorAdjust: bulkAdjust });
    const items = [createMediaItem('scene.mp4')];
    for (const mode of ['manual', 'auto'] as const) {
      const save = mode === 'manual' ? useProjectStore.getState().saveProjectManual : useProjectStore.getState().saveProjectAuto;
      await save(items, false, null, false, [], false, [], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      expect(saved.bulkColorEnabled).toBe(true);
      expect(saved.bulkColorAdjust).toEqual(bulkAdjust);

      mocks.loadProject.mockResolvedValueOnce(saved);
      const loaded = await useProjectStore.getState().loadProjectFromSlot(mode);
      expect(loaded!.bulkColorEnabled).toBe(true);
      expect(loaded!.bulkColorAdjust).toEqual(bulkAdjust);

      // 旧データ（フィールド無し）の後方互換
      const legacySaved = { ...saved };
      delete legacySaved.bulkColorEnabled;
      delete legacySaved.bulkColorAdjust;
      mocks.loadProject.mockResolvedValueOnce(legacySaved);
      const legacyLoaded = await useProjectStore.getState().loadProjectFromSlot(mode);
      expect(legacyLoaded!.bulkColorEnabled).toBe(false);
      expect(legacyLoaded!.bulkColorAdjust).toBeUndefined();
    }
    useMediaStore.getState().resetBulkColor();
  });

  it('出力アスペクト比 auto（素材に合わせる）を手動保存/自動保存して復元できる', async () => {
    useCanvasStore.getState().setAspectRatio('auto');
    useMediaStore.setState({ projectPosterAspectRatio: 'auto' });
    const items = [createMediaItem('square.png', 'image')];
    for (const mode of ['manual', 'auto'] as const) {
      const save = mode === 'manual' ? useProjectStore.getState().saveProjectManual : useProjectStore.getState().saveProjectAuto;
      await save(items, false, null, false, [], false, [], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      expect(saved.aspectRatio).toBe('auto');
      expect(saved.projectPosterAspectRatio).toBe('auto');

      mocks.loadProject.mockResolvedValueOnce(saved);
      useCanvasStore.getState().setAspectRatio('landscape');
      const loaded = await useProjectStore.getState().loadProjectFromSlot(mode);
      expect(useCanvasStore.getState().aspectRatio).toBe('auto');
      expect(loaded!.projectPosterAspectRatio).toBe('auto');
    }
    useCanvasStore.getState().setAspectRatio('landscape');
    useMediaStore.setState({ projectPosterAspectRatio: 'landscape' });
  });

  it('位置の移動（パン）の終了位置を手動保存/自動保存して復元し、固定は終了を保存しない', async () => {
    const items = [
      { ...createMediaItem('pan.mp4'), positionX: -100, positionY: 40, panEndPositionX: 200, panEndPositionY: -60 },
      { ...createMediaItem('fixed.png', 'image'), positionX: 30, positionY: 0 },
      // 片方だけの不正データは固定として読み込む
      { ...createMediaItem('broken.png', 'image'), positionX: 5, positionY: 5, panEndPositionX: 99 },
    ];
    for (const mode of ['manual', 'auto'] as const) {
      const save = mode === 'manual' ? useProjectStore.getState().saveProjectManual : useProjectStore.getState().saveProjectAuto;
      await save(items, false, null, false, [], false, [], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      expect(saved.mediaItems[0]).toMatchObject({ positionX: -100, positionY: 40, panEndPositionX: 200, panEndPositionY: -60 });
      expect(saved.mediaItems[1].panEndPositionX).toBeUndefined();
      expect(saved.mediaItems[2].panEndPositionX).toBeUndefined();
      mocks.loadProject.mockResolvedValueOnce(saved);
      const loaded = await useProjectStore.getState().loadProjectFromSlot(mode);
      for (const [i, original] of items.entries()) {
        for (const t of [0, original.duration / 2, original.duration]) {
          expect(resolveMediaPosition(loaded!.mediaItems[i], t)).toEqual(resolveMediaPosition(original, t));
        }
      }
    }
  });

  it('BGM の残し具合を手動保存/自動保存して復元し、1（元の音）・画像・不正値は保存しない', async () => {
    const items = [
      { ...createMediaItem('talk.mp4'), bgmKeepRatio: 0.3 },
      { ...createMediaItem('mute-bgm.mp4'), bgmKeepRatio: 0 },
      { ...createMediaItem('plain.mp4'), bgmKeepRatio: 1 },
      { ...createMediaItem('photo.png', 'image'), bgmKeepRatio: 0.2 },
    ];
    for (const mode of ['manual', 'auto'] as const) {
      const save = mode === 'manual' ? useProjectStore.getState().saveProjectManual : useProjectStore.getState().saveProjectAuto;
      await save(items, false, null, false, [], false, [], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      expect(saved.mediaItems.map((m) => m.bgmKeepRatio)).toEqual([0.3, 0, undefined, undefined]);
      expect('bgmKeepRatio' in saved.mediaItems[2]).toBe(false);
      // 壊れた値（範囲外）は読み込みで 0〜1 に収める
      const broken = { ...saved, mediaItems: saved.mediaItems.map((m, i) => (i === 0 ? { ...m, bgmKeepRatio: -5 } : m)) };
      mocks.loadProject.mockResolvedValueOnce(broken);
      const loaded = await useProjectStore.getState().loadProjectFromSlot(mode);
      expect(loaded!.mediaItems.map((m) => m.bgmKeepRatio)).toEqual([0, 0, undefined, undefined]);
    }
  });

  it('背景音の除去を時間で変える点を保存して復元し、点が無いカード・画像は保存しない。壊れた点は捨てる', async () => {
    const points = [{ sec: 1.5, keepRatio: 0.8 }, { sec: 4, keepRatio: 0.1 }];
    const items = [
      { ...createMediaItem('talk.mp4'), bgmKeepRatio: 0.3, bgmKeepCurve: points },
      { ...createMediaItem('plain.mp4') },
      { ...createMediaItem('photo.png', 'image'), bgmKeepCurve: points },
    ];
    for (const mode of ['manual', 'auto'] as const) {
      const save = mode === 'manual' ? useProjectStore.getState().saveProjectManual : useProjectStore.getState().saveProjectAuto;
      await save(items, false, null, false, [], false, [], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      expect(saved.mediaItems.map((m) => m.bgmKeepCurve)).toEqual([points, undefined, undefined]);
      expect('bgmKeepCurve' in saved.mediaItems[1]).toBe(false);
      expect(saved.mediaItems[0].bgmKeepRatio).toBe(0.3);
      mocks.loadProject.mockResolvedValueOnce(saved);
      const loaded = await useProjectStore.getState().loadProjectFromSlot(mode);
      expect(loaded!.mediaItems.map((m) => m.bgmKeepCurve)).toEqual([points, undefined, undefined]);
      expect(loaded!.mediaItems[0].bgmKeepRatio).toBe(0.3);
      // 壊れた点（数値でない・範囲外）は捨てるか範囲に収め、点が残らなければ一定に戻す
      const broken = {
        ...saved,
        mediaItems: saved.mediaItems.map((m, i) => (i === 0
          ? { ...m, bgmKeepCurve: [{ sec: 'x', keepRatio: 0.5 }, { sec: 2, keepRatio: -1 }] }
          : i === 1 ? { ...m, bgmKeepCurve: 'broken' } : m)),
      } as unknown as ProjectData;
      mocks.loadProject.mockResolvedValueOnce(broken);
      const repaired = await useProjectStore.getState().loadProjectFromSlot(mode);
      expect(repaired!.mediaItems.map((m) => m.bgmKeepCurve)).toEqual([[{ sec: 2, keepRatio: 0 }], undefined, undefined]);
    }
  });

  it('音声エフェクト（個別・一括）を保存して復元し、使っていないものは保存しない。知らない種類は元の音で読む', async () => {
    const effect: AudioEffectSettings = {
      layers: [{ preset: 'voiceHigh', strength: 0.6, noise: 0.4 }, { preset: 'radio', strength: 0.5, noise: 0.2 }],
    };
    const items = [
      { ...createMediaItem('talk.mp4'), audioEffect: effect },
      createMediaItem('plain.mp4'),
      { ...createMediaItem('photo.png', 'image'), audioEffect: effect },
    ];
    const narrations = [{ ...createNarrationClip('n1'), audioEffect: effect }, createNarrationClip('n2')];
    const bgmClips = [{ ...createNarrationClip('bgmclip_1'), audioEffect: { layers: [] } }];
    useMediaStore.setState({ bulkVideoAudioEffect: { enabled: true, effect } });
    useAudioStore.setState({
      bulkBgmAudioEffect: { enabled: false },
      bulkNarrationAudioEffect: { enabled: false, effect },
    });
    try {
      for (const mode of ['manual', 'auto'] as const) {
        const save = mode === 'manual' ? useProjectStore.getState().saveProjectManual : useProjectStore.getState().saveProjectAuto;
        await save(items, false, null, false, narrations, false, [], defaultCaptionSettings, false, bgmClips);
        const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
        expect(saved.mediaItems.map((m) => m.audioEffect)).toEqual([effect, undefined, undefined]);
        expect('audioEffect' in saved.mediaItems[1]).toBe(false);
        expect('audioEffect' in saved.narrations[1]).toBe(false);
        expect('bulkBgmAudioEffect' in saved).toBe(false);

        mocks.loadProject.mockResolvedValueOnce(saved);
        const loaded = await useProjectStore.getState().loadProjectFromSlot(mode);
        expect(loaded!.mediaItems.map((m) => m.audioEffect)).toEqual([effect, undefined, undefined]);
        expect(loaded!.narrations.map((n) => n.audioEffect)).toEqual([effect, undefined]);
        expect(loaded!.bgmClips[0].audioEffect).toEqual({ layers: [] });
        expect(loaded!.bulkVideoAudioEffect).toEqual({ enabled: true, effect });
        expect(loaded!.bulkBgmAudioEffect).toEqual({ enabled: false });
        expect(loaded!.bulkNarrationAudioEffect).toEqual({ enabled: false, effect });

        const unknown = { layers: [{ preset: 'future-effect', strength: 1, noise: 1 }] };
        // 1 種類だけを直接持つ、以前の形式
        const legacy = { preset: 'phone', strength: 0.4, noise: 0.1 };
        mocks.loadProject.mockResolvedValueOnce({
          ...saved,
          mediaItems: saved.mediaItems.map((m, i) => (i === 0 ? { ...m, audioEffect: unknown } : m)),
          narrations: saved.narrations.map((n, i) => (i === 0 ? { ...n, audioEffect: legacy } : n)),
          bulkVideoAudioEffect: { enabled: true, effect: unknown },
          bulkNarrationAudioEffect: { enabled: true, effect: legacy },
        } as ProjectData);
        const repaired = await useProjectStore.getState().loadProjectFromSlot(mode);
        expect(repaired!.mediaItems[0].audioEffect).toBeUndefined();
        expect(repaired!.bulkVideoAudioEffect).toEqual({ enabled: true });
        expect(repaired!.narrations[0].audioEffect).toEqual({ layers: [legacy] });
        expect(repaired!.bulkNarrationAudioEffect).toEqual({ enabled: true, effect: { layers: [legacy] } });
      }
    } finally {
      useMediaStore.setState({ bulkVideoAudioEffect: { enabled: false } });
      useAudioStore.setState({ bulkNarrationAudioEffect: { enabled: false } });
    }
  });

  it('人の声の除去（一定・時間で変える点）を保存して復元し、使っていないカード・画像は保存しない', async () => {
    const points = [{ sec: 1.5, keepRatio: 0 }, { sec: 4, keepRatio: 1, voiceKeepRatio: 0.1 }];
    const items = [
      { ...createMediaItem('talk.mp4'), voiceKeepRatio: 0.3, bgmKeepCurve: points },
      { ...createMediaItem('mute-voice.mp4'), bgmKeepRatio: 0.5, voiceKeepRatio: 0 },
      { ...createMediaItem('plain.mp4'), voiceKeepRatio: 1 },
      { ...createMediaItem('photo.png', 'image'), voiceKeepRatio: 0.2 },
    ];
    for (const mode of ['manual', 'auto'] as const) {
      const save = mode === 'manual' ? useProjectStore.getState().saveProjectManual : useProjectStore.getState().saveProjectAuto;
      await save(items, false, null, false, [], false, [], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      expect(saved.mediaItems.map((m) => m.voiceKeepRatio)).toEqual([0.3, 0, undefined, undefined]);
      expect('voiceKeepRatio' in saved.mediaItems[2]).toBe(false);
      expect(saved.mediaItems[0].bgmKeepCurve).toEqual(points);
      // 壊れた値（範囲外・数値でない）は 0〜1 に収めるか、声をそのまま残す
      const broken = {
        ...saved,
        mediaItems: saved.mediaItems.map((m, i) => (i === 0 ? { ...m, voiceKeepRatio: -5 } : i === 1 ? { ...m, voiceKeepRatio: 'x' } : m)),
      } as unknown as ProjectData;
      mocks.loadProject.mockResolvedValueOnce(broken);
      const loaded = await useProjectStore.getState().loadProjectFromSlot(mode);
      expect(loaded!.mediaItems.map((m) => m.voiceKeepRatio)).toEqual([0, undefined, undefined, undefined]);
      expect(loaded!.mediaItems[0].bgmKeepCurve).toEqual(points);
      expect(loaded!.mediaItems[1].bgmKeepRatio).toBe(0.5);
    }
  });

  it('縦横個別のサイズを手動保存/自動保存して復元し、縦横比そのまま・壊れた値は何も保存しない', async () => {
    const items = [
      { ...createMediaItem('stretch.mp4'), ...createMediaZoomRangePatch(1.2, 1.2), stretchX: 1.5, stretchY: 0.8 },
      // 縦横比が動く（開始 100%×100% → 終了 200%×100%）
      { ...createMediaItem('moving.mp4'), stretchEndX: 2, stretchEndY: 1 },
      { ...createMediaItem('plain.png', 'image'), ...createMediaZoomRangePatch(1.3, 1.3) },
      // 負の倍率・片方だけの終了は縦横比そのまま
      { ...createMediaItem('broken.png', 'image'), stretchX: -1, stretchEndX: 3 },
    ];
    for (const mode of ['manual', 'auto'] as const) {
      const save = mode === 'manual' ? useProjectStore.getState().saveProjectManual : useProjectStore.getState().saveProjectAuto;
      await save(items, false, null, false, [], false, [], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      expect(saved.mediaItems[0]).toMatchObject({ stretchX: 1.5, stretchY: 0.8 });
      expect(saved.mediaItems[0].stretchEndX).toBeUndefined();
      expect(saved.mediaItems[1]).toMatchObject({ stretchEndX: 2, stretchEndY: 1 });
      for (const key of ['stretchX', 'stretchY', 'stretchEndX', 'stretchEndY'] as const) {
        // 変えていないカードは旧データと同じ形（キー自体を持たない）
        expect(key in saved.mediaItems[2]).toBe(false);
        expect(key in saved.mediaItems[3]).toBe(false);
      }
      mocks.loadProject.mockResolvedValueOnce(saved);
      const loaded = await useProjectStore.getState().loadProjectFromSlot(mode);
      for (const [i, original] of items.entries()) {
        for (const t of [0, original.duration / 2, original.duration]) {
          expect(resolveMediaStretchFactor(loaded!.mediaItems[i], t)).toEqual(resolveMediaStretchFactor(original, t));
        }
      }
    }
  });

  it('旧小数倍率・実効端点・固定倍率を手動保存/自動保存して復元する', async () => {
    const items = [
      { ...createMediaItem('legacy.mp4'), scale: 1.4, zoomDirection: 'in' as const, zoomAmount: 1.3 },
      { ...createMediaItem('range.mp4'), ...createMediaZoomRangePatch(1.4, 1.7) },
      { ...createMediaItem('fixed.png', 'image'), ...createMediaZoomRangePatch(1.82, 1.82), scale: 0.8 },
      { ...createMediaItem('old.png', 'image'), scale: 1.3 },
    ];
    for (const mode of ['manual', 'auto'] as const) {
      const save = mode === 'manual' ? useProjectStore.getState().saveProjectManual : useProjectStore.getState().saveProjectAuto;
      await save(items, false, null, false, [], false, [], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      expect(saved.mediaItems[0]).toMatchObject({ scale: 1.4, zoomAmount: 1.3 });
      expect(saved.mediaItems[1]).toMatchObject({ zoomStartScale: 1.4, zoomEndScale: 1.7 });
      expect(saved.mediaItems[2]).toMatchObject({ scale: 1.82, zoomStartScale: 1.82, zoomEndScale: 1.82 });
      expect(saved.mediaItems[3].zoomStartScale).toBeUndefined();
      mocks.loadProject.mockResolvedValueOnce(saved);
      const loaded = await useProjectStore.getState().loadProjectFromSlot(mode);
      expect(loaded?.mediaItems).toHaveLength(4);
      for (const [i, original] of items.entries()) {
        for (const t of [0, original.duration / 2, original.duration]) {
          expect(resolveMediaScaleFactor(loaded!.mediaItems[i], t)).toBeCloseTo(resolveMediaScaleFactor(original, t));
        }
      }
    }
  });
  beforeEach(() => {
    setProjectPersistenceAdapter(createIndexedDbProjectPersistenceAdapter());

    mocks.saveProject.mockReset();
    mocks.loadProject.mockReset();
    mocks.deleteProject.mockReset();
    mocks.deleteAllProjects.mockReset();
    mocks.resetProjectDatabase.mockReset();
    mocks.getAutoSaveSummary.mockReset();
    mocks.getManualProjectSummaries.mockReset();
    mocks.renameManualProject.mockReset();
    mocks.deleteManualProjects.mockReset();
    mocks.getStorageEstimate.mockReset();
    mocks.fileToArrayBuffer.mockReset();
    mocks.blobUrlToArrayBuffer.mockReset();
    mocks.arrayBufferToFile.mockReset();

    mocks.getAutoSaveSummary.mockResolvedValue(null);
    mocks.getManualProjectSummaries.mockResolvedValue({ manual: null, 'manual-2': null, 'manual-3': null });
    mocks.renameManualProject.mockResolvedValue(undefined);
    mocks.deleteManualProjects.mockResolvedValue(undefined);
    mocks.getStorageEstimate.mockResolvedValue(null);
    mocks.fileToArrayBuffer.mockResolvedValue(new ArrayBuffer(0));
    mocks.blobUrlToArrayBuffer.mockResolvedValue(new ArrayBuffer(0));
    mocks.arrayBufferToFile.mockImplementation((buffer: ArrayBuffer, fileName: string, fileType: string) =>
      new File([buffer], fileName, { type: fileType })
    );

    useProjectStore.setState({
      isSaving: false,
      isLoading: false,
      lastAutoSave: '2026-02-17T00:00:00.000Z',
      autoThumbnailDataUrl: null,
      lastManualSave: null,
      manualProjects: { manual: null, 'manual-2': null, 'manual-3': null },
      autoSaveError: null,
      lastSaveFailure: null,
      saveHealth: null,
      saveHealthError: null,
    });
    useCanvasStore.getState().setAspectRatio('landscape');
    useMediaStore.setState({
      projectPosterMode: 'auto',
      projectPosterTimelineTime: 0.2,
      projectPosterDataUrl: null,
      projectPosterAspectRatio: 'landscape',
    });
    useOverlayStore.setState({
      watermark: { ...DEFAULT_WATERMARK_OVERLAY },
      endroll: { ...DEFAULT_ENDROLL_OVERLAY },
    });
  });

  it('手動保存で容量不足の場合は失敗を返し、自動保存は勝手に削除しない', async () => {
    mocks.saveProject.mockRejectedValueOnce(
      new Error('プロジェクトの保存に失敗しました (QuotaExceededError: storage full)')
    );

    await expect(
      useProjectStore.getState().saveProjectManual(
        [],
        false,
        null,
        false,
        [],
        false,
        [],
        defaultCaptionSettings,
        false
      )
    ).rejects.toThrow('QuotaExceededError');

    expect(mocks.saveProject).toHaveBeenCalledTimes(1);
    expect(mocks.deleteProject).not.toHaveBeenCalled();
    expect(useProjectStore.getState().lastAutoSave).toBe('2026-02-17T00:00:00.000Z');
    expect(useProjectStore.getState().lastSaveFailure?.category).toBe('storage-quota');
  });

  it('縦向きの手動ポスターを向き・モード込みで保存復元する', async () => {
    useCanvasStore.getState().setAspectRatio('portrait');
    useMediaStore.setState({
      projectPosterMode: 'manual',
      projectPosterTimelineTime: 3.25,
      projectPosterDataUrl: 'data:image/jpeg;base64,portrait',
      projectPosterAspectRatio: 'portrait',
    });
    mocks.saveProject.mockResolvedValueOnce(undefined);

    await useProjectStore.getState().saveProjectManual(
      [],
      false,
      null,
      false,
      [],
      false,
      [],
      defaultCaptionSettings,
      false,
    );

    const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1]?.[0] as ProjectData;
    expect(saved.aspectRatio).toBe('portrait');
    expect(saved.projectPosterMode).toBe('manual');
    expect(saved.projectPosterTimelineTime).toBeCloseTo(3.25);
    expect(saved.projectPosterDataUrl).toBe('data:image/jpeg;base64,portrait');
    expect(saved.projectPosterAspectRatio).toBe('portrait');

    mocks.loadProject.mockResolvedValueOnce(saved);
    const loaded = await useProjectStore.getState().loadProjectFromSlot('manual');

    expect(loaded?.projectPosterMode).toBe('manual');
    expect(loaded?.projectPosterTimelineTime).toBeCloseTo(3.25);
    expect(loaded?.projectPosterDataUrl).toBe('data:image/jpeg;base64,portrait');
    expect(loaded?.projectPosterAspectRatio).toBe('portrait');
  });

  it('ウォーターマーク画像と全調整値を手動保存・復元する', async () => {
    const file = new File(['brand'], 'brand.png', { type: 'image/png' });
    useOverlayStore.setState({
      watermark: {
        ...DEFAULT_WATERMARK_OVERLAY,
        file,
        url: 'blob:brand',
        enabled: false,
        startTime: 1.5,
        endTime: 9.5,
        positionX: 20,
        positionY: 80,
        size: 1.35,
        opacity: 0.42,
        rotation: -12,
        mask: 'circle',
        maskSize: 62,
        feather: 8,
      },
    });
    mocks.fileToArrayBuffer.mockResolvedValueOnce(new ArrayBuffer(5));
    mocks.saveProject.mockResolvedValueOnce(undefined);

    await useProjectStore.getState().saveProjectManual(
      [],
      false,
      null,
      false,
      [],
      false,
      [],
      defaultCaptionSettings,
      false,
    );

    const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1]?.[0] as ProjectData;
    expect(saved.watermarkOverlay).toMatchObject({
      fileName: 'brand.png',
      fileType: 'image/png',
      enabled: false,
      startTime: 1.5,
      endTime: 9.5,
      positionX: 20,
      positionY: 80,
      size: 1.35,
      opacity: 0.42,
      rotation: -12,
      mask: 'circle',
      maskSize: 62,
      feather: 8,
    });

    mocks.loadProject.mockResolvedValueOnce(saved);
    const loaded = await useProjectStore.getState().loadProjectFromSlot('manual');
    expect(loaded?.watermarkOverlay).toMatchObject({
      enabled: false,
      startTime: 1.5,
      endTime: 9.5,
      mask: 'circle',
      maskSize: 62,
      feather: 8,
    });
    expect(loaded?.watermarkOverlay.file?.name).toBe('brand.png');
    expect(loaded?.watermarkOverlay.url).toMatch(/^blob:/);
  });

  it('ロゴの fileData があるときは保存時に File を再読込しない', async () => {
    const fileData = new Uint8Array([1, 2, 3, 4]).buffer;
    const file = new File(['logo'], 'logo.png', { type: 'image/png' });
    useOverlayStore.setState({
      watermark: {
        ...DEFAULT_WATERMARK_OVERLAY,
        file,
        url: 'blob:logo',
        fileData,
        enabled: true,
      },
    });
    mocks.fileToArrayBuffer.mockRejectedValue(new Error('should not read file'));
    mocks.blobUrlToArrayBuffer.mockRejectedValue(new Error('should not read url'));
    mocks.saveProject.mockResolvedValueOnce(undefined);

    await useProjectStore.getState().saveProjectManual(
      [],
      false,
      null,
      false,
      [],
      false,
      [],
      defaultCaptionSettings,
      false,
    );

    const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1]?.[0] as ProjectData;
    expect(saved.watermarkOverlay?.fileName).toBe('logo.png');
    expect(saved.watermarkOverlay?.fileData).toBe(fileData);
    expect(mocks.fileToArrayBuffer).not.toHaveBeenCalled();
    expect(mocks.blobUrlToArrayBuffer).not.toHaveBeenCalled();
  });

  it('エンドロール画像だけでも自動保存をスキップしない', async () => {
    const file = new File(['endroll'], 'endroll.png', { type: 'image/png' });
    useOverlayStore.setState({
      watermark: { ...DEFAULT_WATERMARK_OVERLAY },
      endroll: {
        ...DEFAULT_ENDROLL_OVERLAY,
        file,
        url: 'blob:endroll',
        fileData: new ArrayBuffer(6),
        enabled: true,
      },
    });
    mocks.saveProject.mockResolvedValueOnce(undefined);

    const saved = await useProjectStore.getState().saveProjectAuto(
      [],
      false,
      null,
      false,
      [],
      false,
      [],
      defaultCaptionSettings,
      false,
    );

    expect(saved).toBe(true);
    const project = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1]?.[0] as ProjectData;
    expect(project.endrollOverlay?.fileName).toBe('endroll.png');
    expect(project.endrollOverlay?.enabled).toBe(true);
  });

  it('旧保存データではウォーターマークを画像なしの既定値へ補完する', async () => {
    const legacyProject: ProjectData = {
      slot: 'manual',
      savedAt: '2026-07-27T00:00:00.000Z',
      version: '5.3.0',
      mediaItems: [],
      isClipsLocked: false,
      bgm: null,
      isBgmLocked: false,
      narrations: [],
      isNarrationLocked: false,
      captions: [],
      captionSettings: defaultCaptionSettings,
      isCaptionsLocked: false,
    };
    mocks.loadProject.mockResolvedValueOnce(legacyProject);

    const loaded = await useProjectStore.getState().loadProjectFromSlot('manual');
    expect(loaded?.watermarkOverlay).toEqual(DEFAULT_WATERMARK_OVERLAY);
  });

  it('保存データ内の手動ポスター比率が動画形式と不一致なら読み込み時に自動へ戻す', async () => {
    const mismatchedProject: ProjectData = {
      slot: 'manual',
      savedAt: '2026-07-27T00:00:00.000Z',
      version: '5.3.0',
      mediaItems: [],
      isClipsLocked: false,
      bgm: null,
      isBgmLocked: false,
      narrations: [],
      isNarrationLocked: false,
      captions: [],
      captionSettings: defaultCaptionSettings,
      isCaptionsLocked: false,
      aspectRatio: 'portrait',
      projectPosterMode: 'manual',
      projectPosterTimelineTime: 4,
      projectPosterDataUrl: 'data:image/jpeg;base64,landscape',
      projectPosterAspectRatio: 'landscape',
    };
    mocks.loadProject.mockResolvedValueOnce(mismatchedProject);

    const loaded = await useProjectStore.getState().loadProjectFromSlot('manual');

    expect(loaded?.projectPosterMode).toBe('auto');
    expect(loaded?.projectPosterTimelineTime).toBeUndefined();
    expect(loaded?.projectPosterDataUrl).toBeNull();
    expect(loaded?.projectPosterAspectRatio).toBe('portrait');
  });

  it('容量不足以外の手動保存失敗では再試行しない', async () => {
    mocks.saveProject.mockRejectedValueOnce(new Error('保存に失敗'));

    await expect(
      useProjectStore.getState().saveProjectManual(
        [],
        false,
        null,
        false,
        [],
        false,
        [],
        defaultCaptionSettings,
        false
      )
    ).rejects.toThrow('保存に失敗');

    expect(mocks.saveProject).toHaveBeenCalledTimes(1);
    expect(mocks.deleteProject).not.toHaveBeenCalled();
  });

  it('容量不足判定ヘルパーがクォータ超過を検知する', () => {
    expect(isStorageQuotaError(new Error('QuotaExceededError'))).toBe(true);
    expect(isStorageQuotaError(new Error('storage is full'))).toBe(true);
    expect(isStorageQuotaError(new Error('network error'))).toBe(false);
  });

  it('deleteAutoSaveOnlyはautoだけ削除しmanualは保持する', async () => {
    mocks.deleteProject.mockResolvedValue(undefined);

    useProjectStore.setState({
      lastAutoSave: '2026-02-17T00:00:00.000Z',
      lastManualSave: '2026-02-17T01:00:00.000Z',
    });

    await useProjectStore.getState().deleteAutoSaveOnly();

    expect(mocks.deleteProject).toHaveBeenCalledWith('auto');
    expect(useProjectStore.getState().lastAutoSave).toBeNull();
    expect(useProjectStore.getState().lastManualSave).toBe('2026-02-17T01:00:00.000Z');
  });

  it('generic な IndexedDB 失敗でも auto save がある間は削除リカバリを提案する', async () => {
    mocks.saveProject.mockRejectedValueOnce(
      new Error('プロジェクトの保存に失敗しました (AbortError: transaction aborted)')
    );

    await expect(
      useProjectStore.getState().saveProjectManual(
        [],
        false,
        null,
        false,
        [],
        false,
        [],
        defaultCaptionSettings,
        false
      )
    ).rejects.toThrow('AbortError');

    expect(useProjectStore.getState().lastSaveFailure?.recoveryAction).toBe('delete-auto-and-retry');
  });

  it('メディアの File 読み込み失敗時は url フォールバックで保存を継続する', async () => {
    const mediaItems = [createMediaItem('clip-1.mp4', 'video')];

    mocks.fileToArrayBuffer.mockRejectedValueOnce(new Error('ファイルの読み込みに失敗しました'));
    mocks.blobUrlToArrayBuffer.mockResolvedValueOnce(new ArrayBuffer(8));

    await expect(
      useProjectStore.getState().saveProjectManual(
        mediaItems,
        false,
        null,
        false,
        [],
        false,
        [],
        defaultCaptionSettings,
        false
      )
    ).resolves.toBeUndefined();

    expect(mocks.blobUrlToArrayBuffer).toHaveBeenCalledWith(mediaItems[0].url);
    expect(mocks.saveProject).toHaveBeenCalledTimes(1);
    expect(useProjectStore.getState().lastSaveFailure).toBeNull();
  });

  it('旧データ互換で fileData がなければ File 読み込みを優先する', async () => {
    const mediaItems = [createMediaItem('file-first.mp4', 'video')];
    const fileData = new ArrayBuffer(12);
    mocks.fileToArrayBuffer.mockResolvedValueOnce(fileData);

    await expect(
      useProjectStore.getState().saveProjectManual(
        mediaItems,
        false,
        null,
        false,
        [],
        false,
        [],
        defaultCaptionSettings,
        false
      )
    ).resolves.toBeUndefined();

    expect(mocks.fileToArrayBuffer).toHaveBeenCalledWith(mediaItems[0].file);
    expect(mocks.blobUrlToArrayBuffer).not.toHaveBeenCalled();
    const savedProjectData = mocks.saveProject.mock.calls[0][0] as ProjectData;
    expect(savedProjectData.mediaItems[0].fileData).toBe(fileData);
  });

  it('メディアに fileData があれば File/url 再読み込みなしで保存する', async () => {
    const fileData = new TextEncoder().encode('stable-media').buffer as ArrayBuffer;
    const mediaItems = [{
      ...createMediaItem('stable.mp4', 'video'),
      fileData,
    }];

    mocks.fileToArrayBuffer.mockRejectedValue(new Error('should not read file'));
    mocks.blobUrlToArrayBuffer.mockRejectedValue(new Error('should not read url'));

    await expect(
      useProjectStore.getState().saveProjectManual(
        mediaItems,
        false,
        null,
        false,
        [],
        false,
        [],
        defaultCaptionSettings,
        false
      )
    ).resolves.toBeUndefined();

    expect(mocks.fileToArrayBuffer).not.toHaveBeenCalled();
    expect(mocks.blobUrlToArrayBuffer).not.toHaveBeenCalled();
    expect(mocks.saveProject).toHaveBeenCalledTimes(1);
    const savedProjectData = mocks.saveProject.mock.calls[0][0] as ProjectData;
    expect(savedProjectData.mediaItems[0].fileData).toBe(fileData);
  });

  it('素材名付きの読み込み失敗を保持して inspect-media を提案する', async () => {
    const mediaItems = [createMediaItem('broken.mp4', 'video')];

    mocks.fileToArrayBuffer.mockRejectedValueOnce(new Error('ファイルの読み込みに失敗しました'));
    mocks.blobUrlToArrayBuffer.mockRejectedValueOnce(new Error('Failed to fetch'));

    await expect(
      useProjectStore.getState().saveProjectManual(
        mediaItems,
        false,
        null,
        false,
        [],
        false,
        [],
        defaultCaptionSettings,
        false
      )
    ).rejects.toThrow('メディア「broken.mp4」');

    expect(mocks.saveProject).not.toHaveBeenCalled();
    expect(useProjectStore.getState().lastSaveFailure?.recoveryAction).toBe('inspect-media');
    expect(useProjectStore.getState().lastSaveFailure?.category).toBe('media-serialization');
    expect(useProjectStore.getState().lastSaveFailure?.reason).toContain('broken.mp4');
  });

  describe('2画面表示（並べて比較）のフェード（ペア設定）', () => {
    const pairBase = { layout: 'horizontal', divider: 'diagonal', fit: 'contain', lineColor: 'black' } as const;

    it('ペアのフェードを手動保存/自動保存して往復する（カードのフェードとは別に残る）', async () => {
      const items: MediaItem[] = [
        {
          ...createMediaItem('left.mp4'),
          // カード自身のフェード（ペア中は使わない）は別の値のまま保存する
          fadeOut: true,
          fadeOutDuration: 0.5,
          splitCompareToNext: { ...pairBase, fadeIn: true, fadeInDuration: 0.5, fadeOut: true, fadeOutDuration: 2 },
        },
        createMediaItem('right.png', 'image'),
      ];
      for (const mode of ['manual', 'auto'] as const) {
        const save = mode === 'manual' ? useProjectStore.getState().saveProjectManual : useProjectStore.getState().saveProjectAuto;
        await save(items, false, null, false, [], false, [], defaultCaptionSettings, false);
        const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
        expect(saved.mediaItems[0].splitCompareToNext).toEqual({
          ...pairBase, fadeIn: true, fadeInDuration: 0.5, fadeOut: true, fadeOutDuration: 2,
        });
        expect(saved.mediaItems[0]).toMatchObject({ fadeOut: true, fadeOutDuration: 0.5 });

        mocks.loadProject.mockResolvedValueOnce(saved);
        const loaded = await useProjectStore.getState().loadProjectFromSlot(mode);
        expect(loaded!.mediaItems[0].splitCompareToNext).toEqual(saved.mediaItems[0].splitCompareToNext);
        expect(loaded!.mediaItems[0]).toMatchObject({ fadeOut: true, fadeOutDuration: 0.5 });
      }
    });

    it('旧データ（ペアにフェードが無い）は、2 枚のカードのフェードから求めてペア設定へ入れ、次の保存で残る', async () => {
      const items: MediaItem[] = [
        { ...createMediaItem('left.mp4'), fadeOut: true, fadeOutDuration: 0.5, splitCompareToNext: { ...pairBase, fadeIn: false, fadeOut: false, fadeInDuration: 1, fadeOutDuration: 1 } },
        { ...createMediaItem('right.mp4'), fadeIn: true, fadeInDuration: 2, fadeOut: true, fadeOutDuration: 1 },
        createMediaItem('after.png', 'image'),
      ];
      await useProjectStore.getState().saveProjectManual(items, false, null, false, [], false, [], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      // 以前のバージョンが保存した形（ペアにフェードの項目が無い）にする
      const legacy: ProjectData = {
        ...saved,
        mediaItems: saved.mediaItems.map((item, index) => (index === 0
          ? { ...item, splitCompareToNext: { ...pairBase } as never }
          : item)),
      };

      mocks.loadProject.mockResolvedValueOnce(legacy);
      const loaded = await useProjectStore.getState().loadProjectFromSlot('manual');
      // どちらかのカードで ON なら ON・秒数は ON のカードのうち長いほう
      expect(loaded!.mediaItems[0].splitCompareToNext).toEqual({
        ...pairBase, fadeIn: true, fadeInDuration: 2, fadeOut: true, fadeOutDuration: 1,
      });
      // カード自身のフェードは変えない・ペアでないカードには何も足さない
      expect(loaded!.mediaItems[0]).toMatchObject({ fadeOut: true, fadeOutDuration: 0.5 });
      expect(loaded!.mediaItems[1].splitCompareToNext).toBeNull();
      expect(loaded!.mediaItems[2].splitCompareToNext).toBeNull();

      // 読み込んだ内容を保存し直すと、ペアのフェードとして残る（次回はカードから求め直さない）
      await useProjectStore.getState().saveProjectManual(
        loaded!.mediaItems, false, null, false, [], false, [], defaultCaptionSettings, false,
      );
      const resaved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      expect(resaved.mediaItems[0].splitCompareToNext).toEqual({
        ...pairBase, fadeIn: true, fadeInDuration: 2, fadeOut: true, fadeOutDuration: 1,
      });
    });

    it('ペアにフェードが保存されていれば、カードのフェードより優先する（オフもそのまま）', async () => {
      const items: MediaItem[] = [
        {
          ...createMediaItem('left.mp4'),
          fadeIn: true,
          fadeOut: true,
          splitCompareToNext: { ...pairBase, fadeIn: false, fadeInDuration: 1, fadeOut: false, fadeOutDuration: 1 },
        },
        { ...createMediaItem('right.mp4'), fadeIn: true, fadeOut: true, fadeOutDuration: 2 },
      ];
      await useProjectStore.getState().saveProjectAuto(items, false, null, false, [], false, [], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      mocks.loadProject.mockResolvedValueOnce(saved);
      const loaded = await useProjectStore.getState().loadProjectFromSlot('auto');
      expect(loaded!.mediaItems[0].splitCompareToNext).toMatchObject({ fadeIn: false, fadeOut: false });
    });

    it('ペアのフェードの値が壊れていても既定（オフ・1 秒）へ寄せて読み込む', async () => {
      const items: MediaItem[] = [
        { ...createMediaItem('left.mp4'), splitCompareToNext: { ...pairBase, fadeIn: false, fadeInDuration: 1, fadeOut: false, fadeOutDuration: 1 } },
        createMediaItem('right.mp4'),
      ];
      await useProjectStore.getState().saveProjectManual(items, false, null, false, [], false, [], defaultCaptionSettings, false);
      const saved = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1][0] as ProjectData;
      const broken: ProjectData = {
        ...saved,
        mediaItems: saved.mediaItems.map((item, index) => (index === 0
          ? { ...item, splitCompareToNext: { ...pairBase, fadeIn: 'yes', fadeOut: true, fadeInDuration: -3, fadeOutDuration: 'x' } as never }
          : item)),
      };
      mocks.loadProject.mockResolvedValueOnce(broken);
      const loaded = await useProjectStore.getState().loadProjectFromSlot('manual');
      expect(loaded!.mediaItems[0].splitCompareToNext).toEqual({
        ...pairBase, fadeIn: false, fadeInDuration: 1, fadeOut: true, fadeOutDuration: 1,
      });
    });
  });

  it('保存と読込の往復でメディアの元ファイル名を維持する', async () => {
    const mediaItems = [createMediaItem('original-name.mp4', 'video')];
    mocks.saveProject.mockResolvedValue(undefined);

    await useProjectStore.getState().saveProjectManual(
      mediaItems,
      false,
      null,
      false,
      [],
      false,
      [],
      defaultCaptionSettings,
      false
    );

    expect(mocks.saveProject).toHaveBeenCalledTimes(1);
    const savedProjectData = mocks.saveProject.mock.calls[0][0] as { mediaItems: Array<{ fileName: string; fileData: ArrayBuffer }> };
    expect(savedProjectData.mediaItems[0].fileName).toBe('original-name.mp4');

    mocks.loadProject.mockResolvedValue(savedProjectData);

    const loaded = await useProjectStore.getState().loadProjectFromSlot('manual');

    if (!loaded) {
      throw new Error('loaded project was null');
    }
    expect(loaded.mediaItems[0].file.name).toBe('original-name.mp4');
    expect(loaded.mediaItems[0].fileData).toBe(savedProjectData.mediaItems[0].fileData);
  });

  it('自動保存のポスター画像を一覧のサムネイルにも保存する', async () => {
    useMediaStore.setState({ projectPosterDataUrl: 'data:image/jpeg;base64,auto-poster' });
    mocks.saveProject.mockResolvedValueOnce(undefined);

    const saved = await useProjectStore.getState().saveProjectAuto(
      [], false, null, false, [], false, [createCaption()], defaultCaptionSettings, false,
    );

    expect(saved).toBe(true);
    expect(mocks.saveProject.mock.calls[0][0].thumbnailDataUrl).toBe('data:image/jpeg;base64,auto-poster');
    expect(useProjectStore.getState().autoThumbnailDataUrl).toBe('data:image/jpeg;base64,auto-poster');
  });

  it('保存画面の再表示時に自動保存サムネイルを軽量な一覧情報から復元する', async () => {
    mocks.getAutoSaveSummary.mockResolvedValueOnce({
      slot: 'auto', savedAt: '2026-09-24T01:00:00.000Z',
      thumbnailDataUrl: 'data:image/jpeg;base64,restored',
    });
    await useProjectStore.getState().refreshSaveInfo();
    expect(useProjectStore.getState().lastAutoSave).toBe('2026-09-24T01:00:00.000Z');
    expect(useProjectStore.getState().autoThumbnailDataUrl).toBe('data:image/jpeg;base64,restored');
  });

  it('②へ保存したタイトル・サムネイル・識別子を上書き時にも保持する', async () => {
    mocks.saveProject.mockResolvedValue(undefined);
    const empty = { manual: null, 'manual-2': null, 'manual-3': null };
    mocks.getManualProjectSummaries.mockResolvedValueOnce(empty);

    await useProjectStore.getState().saveProjectManual(
      [], false, null, false, [], false, [], defaultCaptionSettings, false, [],
      { slot: 'manual-2', title: ' 旅行 ', thumbnailDataUrl: 'data:image/jpeg;base64,abc', expectedSavedAt: null },
    );
    const first = mocks.saveProject.mock.calls[0][0] as ProjectData;
    expect(first).toMatchObject({ slot: 'manual-2', title: '旅行', thumbnailDataUrl: 'data:image/jpeg;base64,abc' });
    expect(first.projectId).toBeTruthy();

    mocks.getManualProjectSummaries.mockResolvedValueOnce({
      ...empty,
      'manual-2': {
        slot: 'manual-2', projectId: first.projectId, title: first.title,
        savedAt: first.savedAt, durationSec: 0, thumbnailDataUrl: first.thumbnailDataUrl,
      },
    });
    await useProjectStore.getState().saveProjectManual(
      [], false, null, false, [], false, [], defaultCaptionSettings, false, [],
      { slot: 'manual-2', expectedSavedAt: first.savedAt },
    );
    const second = mocks.saveProject.mock.calls[1][0] as ProjectData;
    expect(second.projectId).toBe(first.projectId);
    expect(second.title).toBe('旅行');
  });

  it('確認後に保存先が変わった場合は上書きを止める', async () => {
    mocks.getManualProjectSummaries.mockResolvedValue({
      manual: null, 'manual-2': null,
      'manual-3': { slot: 'manual-3', projectId: 'other', title: '', savedAt: 'newer', durationSec: 0, thumbnailDataUrl: null },
    });
    await expect(useProjectStore.getState().saveProjectManual(
      [], false, null, false, [], false, [], defaultCaptionSettings, false, [],
      { slot: 'manual-3', expectedSavedAt: null },
    )).rejects.toThrow('保存先が別の操作で変更されました');
    expect(mocks.saveProject).not.toHaveBeenCalled();
  });

  it('手動保存の一括削除は自動保存を残す', async () => {
    await useProjectStore.getState().deleteAllManualProjects();
    expect(mocks.deleteManualProjects).toHaveBeenCalledTimes(1);
    expect(mocks.deleteProject).not.toHaveBeenCalledWith('auto');
    expect(useProjectStore.getState().lastAutoSave).toBe('2026-02-17T00:00:00.000Z');
    expect(useProjectStore.getState().manualProjects['manual-2']).toBeNull();
  });

  it('resetSaveDatabase は保存情報と失敗状態を初期化する', async () => {
    mocks.resetProjectDatabase.mockResolvedValue(undefined);

    useProjectStore.setState({
      lastAutoSave: '2026-02-17T00:00:00.000Z',
      lastManualSave: '2026-02-17T01:00:00.000Z',
      autoSaveError: '保存失敗',
      lastSaveFailure: {
        operationId: 'manual-save-test-00001',
        operation: 'manual',
        category: 'indexeddb-transaction',
        reason: 'AbortError',
        occurredAt: '2026-03-17T00:00:00.000Z',
        recoveryAction: 'reset-database-and-retry',
        storageEstimate: null,
        persistenceMode: null,
        launchContext: null,
      },
    });

    await useProjectStore.getState().resetSaveDatabase();

    expect(mocks.resetProjectDatabase).toHaveBeenCalledTimes(1);
    expect(useProjectStore.getState().lastAutoSave).toBeNull();
    expect(useProjectStore.getState().lastManualSave).toBeNull();
    expect(useProjectStore.getState().autoSaveError).toBeNull();
    expect(useProjectStore.getState().lastSaveFailure).toBeNull();
  });

  it('注入した persistence adapter を通して保存処理を実行できる', async () => {
    const customSaveProject = vi.fn().mockResolvedValue(undefined);
    const customPersistence: ProjectPersistenceAdapter = {
      saveProject: customSaveProject,
      loadProject: vi.fn().mockResolvedValue(null),
      deleteProject: vi.fn().mockResolvedValue(undefined),
      deleteAllProjects: vi.fn().mockResolvedValue(undefined),
      resetProjectDatabase: vi.fn().mockResolvedValue(undefined),
      getAutoSaveSummary: vi.fn().mockResolvedValue(null),
      getManualProjectSummaries: vi.fn().mockResolvedValue({ manual: null, 'manual-2': null, 'manual-3': null }),
      renameManualProject: vi.fn().mockResolvedValue(undefined),
      deleteManualProjects: vi.fn().mockResolvedValue(undefined),
      getStorageEstimate: vi.fn().mockResolvedValue(null),
      fileToArrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
      blobUrlToArrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
      arrayBufferToFile: vi.fn().mockImplementation((buffer: ArrayBuffer, fileName: string, fileType: string) =>
        new File([buffer], fileName, { type: fileType })
      ),
    };

    setProjectPersistenceAdapter(customPersistence);

    await useProjectStore.getState().saveProjectManual(
      [createMediaItem('adapter-check.mp4')],
      false,
      null,
      false,
      [],
      false,
      [],
      defaultCaptionSettings,
      false,
    );

    expect(customSaveProject).toHaveBeenCalledTimes(1);
    expect(mocks.saveProject).not.toHaveBeenCalled();
  });

  it('refreshSaveHealth は loader の結果を保存する', async () => {
    const health: ProjectPersistenceHealthSnapshot = {
      checkedAt: '2026-04-14T00:00:00.000Z',
      persistenceMode: 'best-effort',
      launchContext: 'browser-tab',
      storageEstimate: {
        usage: 128,
        quota: 1024,
        usageRatio: 0.125,
      },
      supportsStorageEstimate: true,
      supportsPersistApi: true,
      warnings: ['Safari は best-effort 保存です。'],
      summary: '通常タブ起動で保存状態を確認しました。Safari は best-effort 保存として扱われます。',
    };

    await useProjectStore.getState().refreshSaveHealth(async () => health);

    expect(useProjectStore.getState().saveHealth).toEqual(health);
    expect(useProjectStore.getState().saveHealthError).toBeNull();
  });

  it('refreshSaveHealth は loader 失敗時にエラーを保持する', async () => {
    await useProjectStore.getState().refreshSaveHealth(async () => {
      throw new Error('health check failed');
    });

    expect(useProjectStore.getState().saveHealth).toBeNull();
    expect(useProjectStore.getState().saveHealthError).toContain('health check failed');
  });

  it('保存失敗に save health 文脈と operationId を残す', async () => {
    const health: ProjectPersistenceHealthSnapshot = {
      checkedAt: '2026-04-14T00:00:00.000Z',
      persistenceMode: 'best-effort',
      launchContext: 'browser-tab',
      storageEstimate: {
        usage: 256,
        quota: 1024,
        usageRatio: 0.25,
      },
      supportsStorageEstimate: true,
      supportsPersistApi: true,
      warnings: [],
      summary: '通常タブ起動で保存状態を確認しました。Safari は best-effort 保存として扱われます。',
    };
    useProjectStore.setState({ saveHealth: health });
    mocks.saveProject.mockRejectedValueOnce(new Error('保存に失敗しました'));

    await expect(
      useProjectStore.getState().saveProjectManual(
        [],
        false,
        null,
        false,
        [],
        false,
        [],
        defaultCaptionSettings,
        false,
      ),
    ).rejects.toThrow('保存に失敗しました');

    expect(useProjectStore.getState().lastSaveFailure).toMatchObject({
      operation: 'manual',
      category: 'unknown',
      persistenceMode: 'best-effort',
      launchContext: 'browser-tab',
    });
    expect(useProjectStore.getState().lastSaveFailure?.operationId).toMatch(/^manual-save-/);
  });

  it('standard save -> apple-safari load でも shared project schema を維持する', async () => {
    const mediaItems = [
      createMediaItem('standard-video.mp4', 'video'),
      createMediaItem('still.png', 'image'),
    ];
    mediaItems[0].blur = 12;
    const bgm = createAudioTrack('bgm.mp3', {
      delay: 1.25,
      volume: 0.65,
      fadeIn: true,
      fadeOut: true,
      fadeInDuration: 1.5,
      fadeOutDuration: 2,
      duration: 42,
    });
    const narrations = [
      createNarrationClip('narration-compat', {
        sourceType: 'ai',
        startTime: 2.5,
        volume: 0.8,
        trimStart: 0.25,
        trimEnd: 3.75,
        duration: 4,
        isAiEditable: true,
        aiScript: 'こんにちは、タートルビデオです。',
        aiVoice: 'voice_custom',
        aiVoiceStyle: 'calm',
        aiTtsEngine: 'gemini-3.8-flash-tts',
        aiTtsTone: 'warm',
        aiTtsPace: 'slow',
        aiTtsStyleDetail: 'gentle intonation',
        aiSecondVoice: 'Puck',
        aiSecondDelivery: { tone: 'warm', pace: 'slow', styleDetail: '声の高さ：低め' },
        aiScriptPrompt: { theme: '京都旅行', detail: '・朝の清水寺\n・抹茶パフェ', style: 'emotional', seconds: 30 },
      }),
    ];
    const captions = [{
      ...createCaption('caption-compat'),
      text: '互換テスト',
      startTime: 0.5,
      endTime: 3.5,
      overridePosition: 'center' as const,
      overrideFontStyle: 'mincho' as const,
      overrideTextAlign: 'right' as const,
      overrideFontSize: 'large' as const,
      overrideFontColor: '#123456',
      overrideStrokeColor: '#ABCDEF',
      overrideStrokeWidth: 6.5,
      overrideBlur: 2.5,
      overrideFadeIn: 'on' as const,
      overrideFadeOut: 'off' as const,
    }];
    const captionSettings = {
      ...defaultCaptionSettings,
      position: 'center' as const,
      textAlign: 'left' as const,
      blur: 2,
      backgroundEnabled: true,
      backgroundColor: '#000000',
      backgroundOpacity: 0.4,
      backgroundRadius: 8,
      bulkFadeIn: true,
      bulkFadeOut: true,
      bulkFadeInDuration: 1,
      bulkFadeOutDuration: 2,
    };

    standardSaveRuntime.configureProjectStore();
    mocks.saveProject.mockResolvedValueOnce(undefined);

    await useProjectStore.getState().saveProjectManual(
      mediaItems,
      true,
      bgm,
      true,
      narrations,
      true,
      captions,
      captionSettings,
      true,
    );

    const lastSaveCall = mocks.saveProject.mock.calls[mocks.saveProject.mock.calls.length - 1];
    const savedProjectData = lastSaveCall?.[0] as ProjectData;
    expect(savedProjectData.mediaItems).toHaveLength(2);
    expect(savedProjectData.mediaItems[0].blur).toBe(12);
    expect(savedProjectData.narrations[0].aiScript).toBe('こんにちは、タートルビデオです。');
    expect(savedProjectData.narrations[0].aiTtsEngine).toBe('gemini-3.8-flash-tts');
    expect(savedProjectData.captions[0].overrideFontStyle).toBe('mincho');
    expect(savedProjectData.captions[0].overrideTextAlign).toBe('right');
    expect(savedProjectData.captions[0].overrideFontColor).toBe('#123456');
    expect(savedProjectData.captions[0].overrideStrokeColor).toBe('#ABCDEF');
    expect(savedProjectData.captions[0].overrideStrokeWidth).toBe(6.5);
    expect(savedProjectData.captions[0].overrideBlur).toBe(2.5);
    expect(savedProjectData.captionSettings.position).toBe('center');
    expect(savedProjectData.captionSettings.textAlign).toBe('left');

    mocks.loadProject.mockResolvedValueOnce(savedProjectData);
    appleSafariSaveRuntime.configureProjectStore();

    const loaded = await useProjectStore.getState().loadProjectFromSlot('manual');

    if (!loaded) {
      throw new Error('loaded project was null');
    }

    expect(loaded.mediaItems.map((item) => item.file.name)).toEqual(['standard-video.mp4', 'still.png']);
    expect(loaded.mediaItems[0].blur).toBe(12);
    expect(loaded.mediaItems[1].blur).toBe(0);
    expect(loaded.isClipsLocked).toBe(true);
    expect(loaded.bgm?.file.name).toBe('bgm.mp3');
    expect(loaded.bgm?.delay).toBeCloseTo(1.25);
    expect(loaded.bgm?.volume).toBeCloseTo(0.65);
    expect(loaded.isBgmLocked).toBe(true);
    expect(loaded.narrations).toHaveLength(1);
    expect(loaded.narrations[0].sourceType).toBe('ai');
    expect(loaded.narrations[0].isAiEditable).toBe(true);
    expect(loaded.narrations[0].aiVoice).toBe('voice_custom');
    expect(loaded.narrations[0].aiTtsEngine).toBe('gemini-3.8-flash-tts');
    expect(loaded.narrations[0].aiTtsTone).toBe('warm');
    expect(loaded.narrations[0].aiTtsPace).toBe('slow');
    expect(loaded.narrations[0].aiTtsStyleDetail).toBe('gentle intonation');
    expect(loaded.narrations[0].aiSecondVoice).toBe('Puck');
    expect(loaded.narrations[0].aiSecondDelivery).toEqual({ tone: 'warm', pace: 'slow', styleDetail: '声の高さ：低め' });
    expect(loaded.narrations[0].aiScriptPrompt).toEqual({
      theme: '京都旅行', detail: '・朝の清水寺\n・抹茶パフェ', style: 'emotional', seconds: 30,
    });
    expect(loaded.narrations[0].trimStart).toBeCloseTo(0.25);
    expect(loaded.narrations[0].trimEnd).toBeCloseTo(3.75);
    expect(loaded.isNarrationLocked).toBe(true);
    expect(loaded.captionSettings.position).toBe('center');
    expect(loaded.captionSettings.textAlign).toBe('left');
    expect(loaded.captionSettings.blur).toBe(2);
    expect(loaded.isCaptionsLocked).toBe(true);
    expect(loaded.captions[0].overridePosition).toBe('center');
    expect(loaded.captions[0].overrideFontStyle).toBe('mincho');
    expect(loaded.captions[0].overrideTextAlign).toBe('right');
    expect(loaded.captions[0].overrideFontColor).toBe('#123456');
    expect(loaded.captions[0].overrideStrokeColor).toBe('#ABCDEF');
    expect(loaded.captions[0].overrideStrokeWidth).toBe(6.5);
    expect(loaded.captions[0].overrideBlur).toBe(2.5);
    expect(loaded.captions[0].overrideFadeIn).toBe('on');
  });

  it('legacy narration フィールドも runtime 切替後に narration clip へ復元できる', async () => {
    const legacyProjectData: ProjectData = {
      slot: 'manual',
      savedAt: '2026-04-12T00:00:00.000Z',
      version: '1.0.0',
      mediaItems: [],
      isClipsLocked: false,
      bgm: null,
      isBgmLocked: false,
      narrations: [],
      narration: {
        fileName: 'legacy-narration.wav',
        fileType: 'audio/wav',
        fileData: new ArrayBuffer(8),
        startPoint: 0,
        delay: 1.5,
        volume: 0.75,
        fadeIn: false,
        fadeOut: false,
        fadeInDuration: 0.5,
        fadeOutDuration: 0.5,
        duration: 5,
        isAi: true,
      },
      isNarrationLocked: false,
      captions: [],
      captionSettings: defaultCaptionSettings,
      isCaptionsLocked: false,
    };

    mocks.loadProject.mockResolvedValueOnce(legacyProjectData);
    appleSafariSaveRuntime.configureProjectStore();

    const loaded = await useProjectStore.getState().loadProjectFromSlot('manual');

    if (!loaded) {
      throw new Error('loaded project was null');
    }

    expect(loaded.narrations).toHaveLength(1);
    expect(loaded.narrations[0].sourceType).toBe('ai');
    expect(loaded.narrations[0].startTime).toBeCloseTo(1.5);
    expect(loaded.narrations[0].trimStart).toBe(0);
    expect(loaded.narrations[0].trimEnd).toBe(5);
    expect(loaded.narrations[0].duration).toBe(5);
    expect(loaded.narrations[0].isAiEditable).toBe(true);
  });

  it('自動保存が進行中でも手動保存は直列化され、復帰直後の競合で失敗しない', async () => {
    const captions = [createCaption()];
    let resolveAutoSave: (() => void) = () => {
      throw new Error('auto save resolver is not ready');
    };

    mocks.saveProject.mockImplementation((data: { slot: 'auto' | 'manual' }) => {
      if (data.slot === 'auto') {
        return new Promise<void>((resolve) => {
          resolveAutoSave = resolve;
        });
      }
      return Promise.resolve();
    });

    const autoSavePromise = useProjectStore.getState().saveProjectAuto(
      [],
      false,
      null,
      false,
      [],
      false,
      captions,
      defaultCaptionSettings,
      false,
    );

    await vi.waitFor(() => {
      expect(mocks.saveProject).toHaveBeenCalledTimes(1);
    });

    const manualSavePromise = useProjectStore.getState().saveProjectManual(
      [],
      false,
      null,
      false,
      [],
      false,
      captions,
      defaultCaptionSettings,
      false,
    );

    expect(mocks.saveProject.mock.calls[0][0].slot).toBe('auto');

    resolveAutoSave();

    await autoSavePromise;
    await manualSavePromise;

    expect(mocks.saveProject).toHaveBeenCalledTimes(2);
    expect(mocks.saveProject.mock.calls[1][0].slot).toBe('manual');
    expect(useProjectStore.getState().lastManualSave).not.toBeNull();
  });
});
