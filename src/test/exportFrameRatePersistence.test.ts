import { afterEach, describe, expect, it } from 'vitest';
import { useCanvasStore } from '../stores/canvasStore';
import { useCaptionStore } from '../stores/captionStore';
import { useProjectStore } from '../stores/projectStore';
import {
  createIndexedDbProjectPersistenceAdapter,
  setProjectPersistenceAdapter,
} from '../stores/projectPersistence';
import type { ProjectData } from '../utils/indexedDB';
import type { Caption } from '../types';

function installMemoryPersistence() {
  const saved = new Map<string, ProjectData>();
  const adapter = createIndexedDbProjectPersistenceAdapter();
  setProjectPersistenceAdapter({
    ...adapter,
    saveProject: async (data: ProjectData) => {
      saved.set(data.slot, structuredClone(data));
    },
    loadProject: async (slot) => (saved.get(slot) ?? null) as Awaited<ReturnType<typeof adapter.loadProject>>,
  });
  return saved;
}

// 中身の無いプロジェクトは自動保存されないため、キャプションを 1 件だけ入れる
const caption: Caption = {
  id: 'caption-1',
  text: 'テスト',
  startTime: 0,
  endTime: 1,
  fadeIn: false,
  fadeOut: false,
  fadeInDuration: 0.5,
  fadeOutDuration: 0.5,
};

async function saveAuto() {
  const captionSettings = useCaptionStore.getState().settings;
  return useProjectStore.getState().saveProjectAuto(
    [], false, null, false, [], false, [caption], captionSettings, false, [],
  );
}

afterEach(() => {
  setProjectPersistenceAdapter(createIndexedDbProjectPersistenceAdapter());
  useCanvasStore.getState().setExportFrameRate(30);
  useCanvasStore.getState().setExportFrameInterpolation(true);
});

describe('書き出しフレームレートのプロジェクト保存', () => {
  it('60fps を保存し、読み込むと 60fps に戻る', async () => {
    const saved = installMemoryPersistence();
    useCanvasStore.getState().setExportFrameRate(60);
    await saveAuto();
    expect(saved.get('auto')?.exportFrameRate).toBe(60);

    useCanvasStore.getState().setExportFrameRate(30);
    await useProjectStore.getState().loadProjectFromSlot('auto');
    expect(useCanvasStore.getState().exportFrameRate).toBe(60);
  });

  it('フレームレートの無い旧データは 30fps で読み込む', async () => {
    const saved = installMemoryPersistence();
    useCanvasStore.getState().setExportFrameRate(30);
    await saveAuto();
    const legacy = { ...saved.get('auto')! };
    delete legacy.exportFrameRate;
    saved.set('auto', legacy);

    useCanvasStore.getState().setExportFrameRate(60);
    await useProjectStore.getState().loadProjectFromSlot('auto');
    expect(useCanvasStore.getState().exportFrameRate).toBe(30);
  });
});

describe('60fps のフレーム補間のプロジェクト保存', () => {
  it('OFF を保存し、読み込むと OFF に戻る', async () => {
    const saved = installMemoryPersistence();
    useCanvasStore.getState().setExportFrameRate(60);
    useCanvasStore.getState().setExportFrameInterpolation(false);
    await saveAuto();
    expect(saved.get('auto')?.exportFrameInterpolation).toBe(false);

    useCanvasStore.getState().setExportFrameInterpolation(true);
    await useProjectStore.getState().loadProjectFromSlot('auto');
    expect(useCanvasStore.getState().exportFrameInterpolation).toBe(false);
  });

  it('補間の設定が無い旧データは ON で読み込む', async () => {
    const saved = installMemoryPersistence();
    await saveAuto();
    const legacy = { ...saved.get('auto')! };
    delete legacy.exportFrameInterpolation;
    saved.set('auto', legacy);

    useCanvasStore.getState().setExportFrameInterpolation(false);
    await useProjectStore.getState().loadProjectFromSlot('auto');
    expect(useCanvasStore.getState().exportFrameInterpolation).toBe(true);
  });
});
